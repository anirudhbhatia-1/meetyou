import { MEET_CHAT_NOTICE_ENABLED } from '@meetyou/contracts';
/**
 * Google Meet adapter content script.
 *
 * Runs on meet.google.com, observes call state transitions (home, lobby, in_call, ended),
 * extracts meeting title and participant names, generates selector health telemetry,
 * and notifies extension components.
 *
 * Bundled as a classic IIFE script by esbuild (scripts/build.mjs).
 */
import { detectCallState, observeCallState } from '../adapters/meet/detector.ts';
import {
  generateSelectorHealthReport,
  type SelectorHealthReport,
} from '../adapters/meet/health.ts';
import {
  cleanParticipantName,
  extractMeetingMetadata,
  type MeetingMetadata,
} from '../adapters/meet/metadata.ts';
import { MEET_CAPTIONS_ENABLED, observeCaptions } from '../adapters/meet/captions.ts';
import { watchMissingMarks, type MarksWatchdog } from '../adapters/meet/marks-watchdog.ts';
import { detectMuteState, observeMuteState } from '../adapters/meet/mute-signal.ts';
import {
  detectParticipantTiles,
  nameHash,
  tileElementCount,
  observeActiveSpeakers,
} from '../adapters/meet/speaker-signal.ts';
import { PILL_LAYOUT_KEY } from './pill-model.ts';
import { PromptChip } from './prompt-chip.ts';
import { RecordingPill, type RecordingSnapshot } from './recording-pill.ts';
import { postChatMessage } from '../adapters/meet/chat.ts';
import { rightPanelInset } from '../adapters/meet/side-panel.ts';
import { ACCOUNT_KEY, parseAccount } from '../account-storage.ts';
import {
  ACCOUNT_SETTINGS_KEY,
  accountSettingsFrom,
  RECORD_VIDEO_KEY,
  recordVideoFrom,
  videoAllowed,
} from '../settings.ts';

let stopObserving: (() => void) | null = null;
let stopMuteObserving: (() => void) | null = null;
let stopSpeakerObserving: (() => void) | null = null;
let stopRosterWatching: (() => void) | null = null;
let healthRecheckTimer: ReturnType<typeof setTimeout> | null = null;
/** Reports a call where no one is ever marked as talking (Meet changed its page); null outside calls. */
let marksWatchdog: MarksWatchdog | null = null;
let stopCaptionObserving: (() => void) | null = null;
/** Caption speakers already added to the roster in this call (IDs only). */
const captionRoster = new Set<string>();

/**
 * Meet's ID for a caption speaker, as the talking marks use it (ADR-0015): the one roster entry
 * with that name, else the adapter's name-derived ID; none when two people share the name or it
 * is the user (their speech is the `me` lane).
 */
function captionSpeakerId(speaker: string): string | undefined | null {
  const name = speaker.replace(/\s+/g, ' ').trim().toLowerCase();
  const matches = detectParticipantTiles(document, { selfDisplayName }).filter(
    (p) => p.displayName?.replace(/\s+/g, ' ').trim().toLowerCase() === name,
  );
  if (matches.some((p) => p.isSelf) || name === 'you') return null;
  if (matches.length === 1) return matches[0]?.participantId;
  return matches.length === 0 ? `p_${nameHash(name)}` : undefined;
}
/** Sends the roster now (a recording just started); null while not in a call. */
let sendRosterNow: (() => void) | null = null;
let lastRecordingStatus: string | null = null;
let selfDisplayName: string | null = null;

/** How often the tile roster is read while in a call (cheap: one query per tile selector). */
const ROSTER_EVERY_MS = 5_000;
/** An unchanged roster is sent again after this many reads (30 s). */
const ROSTER_RESEND_TICKS = 6;
/** Delay before flagging broken health or zero participants after entering `in_call` (UI mount grace). */
const IN_CALL_SETTLE_MS = 2_000;
let tornDown = false;

/** After an extension reload or update this script's runtime is gone (`chrome.runtime.id`). */
function contextValid(): boolean {
  return chrome.runtime.id !== undefined;
}

/**
 * The orphaned script stops observing and removes its chip (its buttons would do nothing); the
 * Meet tab needs a reload to get the new script, whose chip then replaces any leftover.
 */
function teardown(): void {
  if (tornDown) return;
  tornDown = true;
  if (healthRecheckTimer !== null) {
    clearTimeout(healthRecheckTimer);
    healthRecheckTimer = null;
  }
  stopObserving?.();
  stopObserving = null;
  stopMuteObserving?.();
  stopMuteObserving = null;
  stopSpeakerObserving?.();
  stopSpeakerObserving = null;
  stopRosterWatching?.();
  stopRosterWatching = null;
  marksWatchdog?.stop();
  marksWatchdog = null;
  stopCaptionObserving?.();
  stopCaptionObserving = null;
  promptChip.unmount();
  recordingPill.unmount();
}

function notifyExtension(message: unknown): void {
  if (!contextValid()) {
    teardown();
    return;
  }
  try {
    chrome.runtime.sendMessage(message).catch(() => undefined);
  } catch {
    // Extension context invalidated between the check and the call.
  }
}

const promptChip = new PromptChip(document, {
  onDismiss: () => {
    console.log('[Zeno] Prompt chip: dismissed by user');
  },
  rightInset: () => rightPanelInset(document),
});

const recordingPill = new RecordingPill(document, {
  onOpenPanel: () => notifyExtension({ target: 'background', type: 'pill.open-sidepanel' }),
  loadLayout: async () => {
    if (!contextValid()) return null;
    return (await chrome.storage.local.get(PILL_LAYOUT_KEY))[PILL_LAYOUT_KEY];
  },
  saveLayout: (layout) => {
    if (!contextValid()) return;
    chrome.storage.local.set({ [PILL_LAYOUT_KEY]: layout }).catch(() => undefined);
  },
});

// The prompt's reminder line says whether the screen will be recorded (DESIGN §8.2).
// The account settings (S4-12) decide whether the prompt is offered at all, and "Delete after
// notes" means audio only.
if (contextValid()) {
  const apply = (items: Record<string, unknown>) => {
    const account = accountSettingsFrom(items);
    promptChip.setOffered(account.offerPrompt);
    promptChip.setPostsNotice(MEET_CHAT_NOTICE_ENABLED && account.consentMode !== 'off');
    promptChip.setRecordVideo(recordVideoFrom(items) && videoAllowed(account));

    const nextSelfName = parseAccount(items)?.displayName ?? null;
    if (nextSelfName !== selfDisplayName) {
      selfDisplayName = nextSelfName;
      sendRosterNow?.();
      const current = detectCallState(document, window.location.href);
      if (current.state === 'in_call') {
        notifyExtension({
          type: 'meet.state-changed',
          snapshot: current,
          metadata: extractMeetingMetadata(document, window.location.href, { selfDisplayName }),
          healthReport: generateSelectorHealthReport(document, current.state),
        });
      }
    }
  };
  let latest: Record<string, unknown> = {};
  chrome.storage.local
    .get([RECORD_VIDEO_KEY, ACCOUNT_SETTINGS_KEY, ACCOUNT_KEY])
    .then((items) => {
      latest = items;
      apply(items);
    })
    .catch(() => undefined);
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    const video = changes[RECORD_VIDEO_KEY];
    const account = changes[ACCOUNT_SETTINGS_KEY];
    const profile = changes[ACCOUNT_KEY];
    if (video === undefined && account === undefined && profile === undefined) return;
    latest = {
      ...latest,
      ...(video !== undefined ? { [RECORD_VIDEO_KEY]: video.newValue } : {}),
      ...(account !== undefined ? { [ACCOUNT_SETTINGS_KEY]: account.newValue } : {}),
      ...(profile !== undefined ? { [ACCOUNT_KEY]: profile.newValue } : {}),
    };
    apply(latest);
  });
}

/** `recording.state` from the service worker, or its reply to `meet.page-ready`. */
function parseRecordingSnapshot(value: unknown): RecordingSnapshot | null {
  if (!isRecord(value) || typeof value.status !== 'string') return null;
  return {
    status: value.status,
    startedAt: typeof value.startedAt === 'number' ? value.startedAt : null,
    video: typeof value.video === 'string' ? value.video : 'off',
  };
}

function applyRecordingState(value: unknown): void {
  const snapshot = parseRecordingSnapshot(value);
  if (snapshot === null) return;
  // Everyone on screen when the recording starts, not up to 30 s later: someone who leaves early
  // would otherwise be missing, and a three-person call would look like a two-person one.
  if (snapshot.status === 'recording' && lastRecordingStatus !== 'recording') {
    // Caption speakers seen before the recording were not kept by anyone: send them again.
    captionRoster.clear();
    setTimeout(() => sendRosterNow?.(), 1_000);
  }
  lastRecordingStatus = snapshot.status;
  promptChip.updateRecordingStatus(snapshot.status);
  recordingPill.update(snapshot);
}

/**
 * Sends the other participants' tiles whenever they change (S3-04): the pipeline can then name a
 * two-person call even when Meet's talking mark is not read. Names never reach the logs.
 */
function watchRoster(): () => void {
  let last = '';
  let unchanged = 0;
  sendRosterNow = () => {
    last = '';
    read();
  };
  const read = (): void => {
    const others = detectParticipantTiles(document, { selfDisplayName })
      .filter((p) => !p.isSelf && p.displayName !== undefined)
      .map((p) => ({ participantId: p.participantId, displayName: p.displayName ?? '' }));
    const key = JSON.stringify(others);
    const changed = key !== last;
    // Also resent now and then: a recording started after the last change still needs it (the
    // recorder ignores names it already has).
    if (!changed && ++unchanged < ROSTER_RESEND_TICKS) return;
    last = key;
    unchanged = 0;
    if (changed) {
      console.log(
        `[Zeno] Roster updated (remote=${others.length}, selfProfile=${selfDisplayName !== null})`,
      );
    }
    notifyExtension({ type: 'meet.roster', participants: others, at: Date.now() });
  };
  read();
  const timer = setInterval(read, ROSTER_EVERY_MS);
  return () => {
    clearInterval(timer);
    sendRosterNow = null;
  };
}

function updateSignalObservers(state: string): void {
  if (state === 'in_call') {
    if (stopMuteObserving === null) {
      stopMuteObserving = observeMuteState(document, (event) => {
        console.log(`[Zeno] Mic mute changed: muted=${event.muted}`);
        notifyExtension({ type: 'meet.mute-changed', muted: event.muted, at: event.at });
      });
    }
    marksWatchdog ??= watchMissingMarks({
      remoteTiles: () =>
        detectParticipantTiles(document, { selfDisplayName }).filter((p) => !p.isSelf).length,
      onMissing: ({ remoteTiles, secondsInCall }) => {
        console.warn(
          `[Zeno] No speaking marks after ${secondsInCall} s with ${remoteTiles} others`,
        );
        notifyExtension({
          type: 'meet.signal-missing',
          remoteTiles,
          secondsInCall,
          at: Date.now(),
        });
      },
    });
    if (stopSpeakerObserving === null) {
      stopSpeakerObserving = observeActiveSpeakers(
        document,
        (event) => {
          marksWatchdog?.mark();
          // AGENTS §7: no names in logs; Meet's own participant IDs are not logged either.
          console.log(`[Zeno] Active speaker changed (self=${event.speaker.isSelf})`);
          notifyExtension({
            type: 'meet.speaker-active',
            participantId: event.speaker.participantId,
            displayName: event.speaker.displayName,
            isSelf: event.speaker.isSelf,
            at: event.at,
          });
        },
        { selfDisplayName: () => selfDisplayName },
      );
    }
    stopRosterWatching ??= watchRoster();
    if (MEET_CAPTIONS_ENABLED && stopCaptionObserving === null) {
      stopCaptionObserving = observeCaptions(document, ({ speaker, text, at }) => {
        const participantId = captionSpeakerId(speaker);
        if (participantId === null) return;
        // A caption speaker the tiles did not show (off screen, or tiles not read at all) still
        // joins the roster under the same name-derived ID, so their lines can be named.
        const named = cleanParticipantName(speaker, { tileLabel: true });
        if (
          participantId === `p_${nameHash(speaker.replace(/\s+/g, ' ').trim().toLowerCase())}` &&
          named !== null &&
          !named.isSelf &&
          !captionRoster.has(participantId)
        ) {
          captionRoster.add(participantId);
          notifyExtension({
            type: 'meet.roster',
            participants: [{ participantId, displayName: named.name }],
            at,
          });
        }
        // AGENTS §7: caption text and names are never logged.
        notifyExtension({
          type: 'meet.caption',
          ...(participantId === undefined ? {} : { participantId }),
          text,
          at,
        });
      });
    }
  } else {
    stopMuteObserving?.();
    stopMuteObserving = null;
    stopSpeakerObserving?.();
    stopSpeakerObserving = null;
    stopRosterWatching?.();
    stopRosterWatching = null;
    marksWatchdog?.stop();
    marksWatchdog = null;
    stopCaptionObserving?.();
    stopCaptionObserving = null;
    captionRoster.clear();
  }
}

function logSelectorHealth(healthReport: SelectorHealthReport): void {
  if (healthReport.overallStatus === 'degraded') {
    console.warn('[Zeno] Selector health is DEGRADED (fallback matched):', healthReport);
  } else if (healthReport.overallStatus === 'broken') {
    const unmatched = healthReport.entries
      .filter((entry) => entry.required && !entry.matched)
      .map((entry) => entry.descriptorId);
    console.error('[Zeno] Selector health is BROKEN:', { unmatched, report: healthReport });
  }
}

function broadcastState(
  snapshot: ReturnType<typeof detectCallState>,
  metadata: MeetingMetadata,
  healthReport: SelectorHealthReport,
): void {
  if (!contextValid()) {
    teardown();
    return;
  }
  if (healthRecheckTimer !== null) {
    clearTimeout(healthRecheckTimer);
    healthRecheckTimer = null;
  }
  // AGENTS §7: Never log participant names or meeting titles. Log IDs and counts only.
  console.log(
    `[Zeno] Call state: ${snapshot.state} | Participants: ${metadata.participants.length} | Health: ${healthReport.overallStatus}`,
  );

  const shouldSettleInCall =
    snapshot.state === 'in_call' &&
    (healthReport.overallStatus === 'broken' || metadata.participants.length === 0);

  if (shouldSettleInCall) {
    // Meet often renders `Leave call` slightly before control bar and tiles finish mounting.
    healthRecheckTimer = setTimeout(() => {
      healthRecheckTimer = null;
      if (tornDown || !contextValid()) return;
      const current = detectCallState(document, window.location.href);
      if (current.state !== 'in_call') return;
      const settledMetadata = extractMeetingMetadata(document, window.location.href, {
        selfDisplayName,
      });
      const settledHealth = generateSelectorHealthReport(document, current.state);
      console.log(
        `[Zeno] Call state settled: ${current.state} | Participants: ${settledMetadata.participants.length} | Health: ${settledHealth.overallStatus}`,
      );
      logSelectorHealth(settledHealth);
      notifyExtension({
        type: 'meet.state-changed',
        snapshot: current,
        metadata: settledMetadata,
        healthReport: settledHealth,
      });
    }, IN_CALL_SETTLE_MS);
  } else if (snapshot.state === 'in_call' || healthReport.overallStatus === 'degraded') {
    logSelectorHealth(healthReport);
  }

  // Update prompt chip visibility based on call state (DESIGN §8.2)
  promptChip.updateCallState(snapshot.state, snapshot.meetingCode);

  // Activate or teardown DOM signal observers for mute and active speaker (S1-08)
  updateSignalObservers(snapshot.state);

  notifyExtension({ type: 'meet.state-changed', snapshot, metadata, healthReport });
}

// Content scripts cannot read the recording state, so ask once: a reloaded Meet tab must not show
// the chip over a recording that is already running, and must show its recording pill.
if (contextValid()) {
  chrome.runtime
    .sendMessage({ type: 'meet.page-ready' })
    .then(applyRecordingState)
    .catch(() => undefined);
}

// Detection on load and on every change: `observeCallState` evaluates immediately, so the first
// state is broadcast exactly once.
stopObserving = observeCallState(document, (snapshot) => {
  const metadata = extractMeetingMetadata(document, window.location.href, { selfDisplayName });
  const healthReport = generateSelectorHealthReport(document, snapshot.state);
  broadcastState(snapshot, metadata, healthReport);
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// 3. Respond to runtime messages
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!isRecord(message)) return;

  if (message.type === 'meet.get-state') {
    const current = detectCallState(document, window.location.href);
    const metadata = extractMeetingMetadata(document, window.location.href, { selfDisplayName });
    const healthReport = generateSelectorHealthReport(document, current.state);
    const muteState = detectMuteState(document);
    // Counts only, for the participants-missing report: which step of reading tiles failed.
    const tiles = detectParticipantTiles(document, { selfDisplayName });
    const rosterCounts = {
      tileCount: tileElementCount(document),
      namedCount: tiles.length,
      selfCount: tiles.filter((p) => p.isSelf).length,
    };
    sendResponse({ snapshot: current, metadata, healthReport, muteState, rosterCounts });
  } else if (message.target === 'content' && message.type === 'recording.state') {
    applyRecordingState(message);
  } else if (
    message.target === 'content' &&
    message.type === 'meet.post-chat' &&
    typeof message.text === 'string'
  ) {
    // S4-07 consent notice; the text is the user's message and is never logged.
    postChatMessage(document, message.text.slice(0, 1000)).then(
      (ok) => sendResponse({ ok }),
      () => sendResponse({ ok: false }),
    );
    return true;
  }
  return undefined;
});

window.addEventListener('beforeunload', () => {
  promptChip.unmount();
  recordingPill.unmount();
  stopMuteObserving?.();
  stopSpeakerObserving?.();
  stopRosterWatching?.();
  marksWatchdog?.stop();
  stopCaptionObserving?.();
  stopObserving?.();
});
