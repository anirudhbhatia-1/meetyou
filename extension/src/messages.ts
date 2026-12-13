/**
 * Runtime messages between extension contexts (ARCHITECTURE §4.2). `chrome.runtime.sendMessage`
 * reaches every extension page, so each message names its `target` and receivers ignore the rest.
 */
export type Lane = 'me' | 'them';
export type LaneFlags = Record<Lane, boolean>;

export type CaptureFailure = 'tab_capture_failed' | 'audio_context_failed';

/** Connection to the gateway: `off` when this build or session does not stream. */
/** `slow`: connected, but audio waits to be sent (more than a few seconds behind, §8.6). */
export type StreamLink = 'off' | 'connecting' | 'online' | 'slow' | 'reconnecting';

export type VideoStatus = 'off' | 'recording' | 'unsupported' | 'failed';

/** Live transcription health from the gateway (ws-protocol `health`, ARCHITECTURE §6.3). */
export type SttHealth = 'ok' | 'degraded' | 'down';

/**
 * The consent step's answer (DESIGN §8.5, FR-CON-01): post this text in Meet chat, or skip. Absent
 * when recording starts from the Meet prompt or a shortcut; the account's consent mode decides.
 */
export interface ConsentChoice {
  post: boolean;
  text: string;
}

export type BackgroundMessage =
  /**
   * `tabId` is the side panel's own tab. Without it the worker falls back to the active tab of the
   * last focused window, which can be another tab when several windows are open (2026-11-13).
   */
  | { target: 'background'; type: 'recording.start'; consent?: ConsentChoice; tabId?: number }
  /** Processing → Ready (S4-05): the panel saw the meeting's notes settle. */
  | { target: 'background'; type: 'recording.processed' }
  /** Where the last recording's notes are; replies `MeetingProgressReply`. */
  | { target: 'background'; type: 'meeting.progress'; sessionId: string }
  /** The panel changed this recording's notes: send them to the meeting (S4-06). */
  | { target: 'background'; type: 'notes.sync'; sessionId: string }
  /** Onboarding preferences and the consent acknowledgement (DESIGN §7.3–§7.4); replies `AuthReply`. */
  | { target: 'background'; type: 'settings.patch'; patch: Record<string, unknown> }
  | { target: 'background'; type: 'recording.stop' }
  /** DESIGN §9 second Meet tab (FR-REC-07): stop the other tab's recording and start in this one. */
  | { target: 'background'; type: 'recording.switch' }
  /** §9 "Choose microphone" (FR-CAP-10); replies `MicReply`. */
  | { target: 'background'; type: 'recording.mic'; deviceId: string | null }
  /** DESIGN §9 Stop and delete (FR-CON-04): nothing from this call is kept. */
  | { target: 'background'; type: 'recording.stop_delete' }
  | { target: 'background'; type: 'recording.pause' }
  | { target: 'background'; type: 'recording.resume' }
  /** Side panel "Done": back to Ready after processing, notes ready, or an error. */
  | { target: 'background'; type: 'recording.dismiss' }
  | { target: 'background'; type: 'capture.tab_ended' }
  /** The session reached its length limit (FR-REC-08); stops like the Stop button. */
  | { target: 'background'; type: 'capture.limit_reached' }
  | { target: 'background'; type: 'capture.mic_lost' }
  | { target: 'background'; type: 'capture.link'; link: StreamLink }
  | { target: 'background'; type: 'capture.video'; video: VideoStatus }
  /** The recorder changed video quality on its own (backlog) or reports the chosen one. */
  | { target: 'background'; type: 'capture.video_quality'; quality: VideoQuality; auto: boolean }
  | { target: 'background'; type: 'capture.stt'; stt: SttHealth }
  /** Remote speech but nobody on Meet's roster (counts only); reported once per recording. */
  | {
      target: 'background';
      type: 'capture.no_participants';
      remoteLines: number;
      secondsInCall: number;
    }
  /** Every uploadable video fragment is uploaded; the offscreen document may close (ADR-0011). */
  | { target: 'background'; type: 'capture.upload_idle' }
  | {
      target: 'background';
      type: 'capture.audio_started';
      sessionId: string;
      codec: 'opus' | 'pcm16';
    }
  | { target: 'background'; type: 'capture.audio_drained'; sessionId: string; complete: boolean }
  /** The access-token borrow failed signed-out / succeeded again (DESIGN §9 "Signed out"). */
  | { target: 'background'; type: 'capture.auth_lost' }
  | { target: 'background'; type: 'capture.auth_restored' }
  /** Click on the Meet recording pill (DESIGN §8.4). */
  | { target: 'background'; type: 'pill.open-sidepanel' }
  /** Cloud mode sign-in from the side panel; replies `AuthReply`. */
  | { target: 'background'; type: 'auth.sign_in' }
  | { target: 'background'; type: 'auth.sign_out' }
  /** The offscreen document asks for an access token; replies `AccessTokenReply`. */
  | { target: 'background'; type: 'auth.token' };

export interface AuthReply {
  ok: boolean;
}

/** Reply to a microphone switch: `error` is the DOMException name when it could not be opened. */
export interface MicReply {
  ok: boolean;
  error?: string;
}

export type VideoQuality = 'standard' | 'data_saver';

export function isVideoQuality(value: unknown): value is VideoQuality {
  return value === 'standard' || value === 'data_saver';
}

/** `enumerateDevices` IDs are opaque strings; bounded so a message cannot carry a huge one. */
function isDeviceId(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length > 0 && value.length <= 256);
}

export interface AccessTokenReply {
  token: string | null;
}

/** A session the service worker started on the API, handed to the offscreen recorder. */
export interface StartedSession {
  sessionId: string;
  meetingId: string;
  streamUrl: string;
  streamToken: string;
}

export type OffscreenMessage =
  | {
      target: 'offscreen';
      type: 'capture.start';
      streamId: string;
      recordVideo: boolean;
      videoQuality: VideoQuality;
      /** Cloud mode: the API session to stream to (absent with the dev gateway). */
      session?: StartedSession;
    }
  | { target: 'offscreen'; type: 'capture.stop' }
  | { target: 'offscreen'; type: 'capture.pause' }
  | { target: 'offscreen'; type: 'capture.resume' }
  | { target: 'offscreen'; type: 'capture.status' }
  /** Meet's mic mute on the recorded tab (FR-CAP-11, D-10). */
  | { target: 'offscreen'; type: 'capture.mic_muted'; muted: boolean }
  /** Use this microphone (`null` = system default) for the `me` lane; replies `MicReply`. */
  | { target: 'offscreen'; type: 'capture.mic'; deviceId: string | null }
  /** Another participant became the active speaker on the recorded tab (S3-04 speaker naming). */
  | {
      target: 'offscreen';
      type: 'capture.speaker';
      participantId: string;
      displayName?: string;
      /** When Meet showed the change (wall clock, ms): the recorder maps it to the session clock. */
      at: number;
    }
  /** A settled Meet caption line on the recorded tab (ADR-0015): a signal, never the transcript. */
  | {
      target: 'offscreen';
      type: 'capture.caption';
      /** Meet's ID for the speaker when the name matched one person; absent when unknown. */
      participantId?: string;
      text: string;
      /** When the line first appeared (wall clock, ms). */
      at: number;
    }
  /** Everyone else Meet shows a tile for on the recorded tab (S3-04 speaker naming, FR-DET-04). */
  | {
      target: 'offscreen';
      type: 'capture.roster';
      participants: { participantId: string; displayName: string }[];
      /** When Meet showed this roster (wall clock, ms). */
      at: number;
    };

export type SidePanelMessage =
  /** Per-lane RMS level in dBFS; `me` is null when the microphone lane is not captured. */
  | { target: 'sidepanel'; type: 'capture.levels'; me: number | null; them: number }
  | {
      target: 'sidepanel';
      type: 'transcript';
      sessionId: string;
      final: boolean;
      lane: Lane;
      text: string;
      startMs: number;
      /** Diarized cluster of a `them` segment (e.g. "spk_2"), null when unknown. */
      speaker: string | null;
      speakerName?: string;
      /** The provider's language for a final segment; null for interim text. */
      language: string | null;
    }
  /** Video fragment upload (ADR-0011 §3.3): fragments left, and uploaded since the uploader started. */
  | { target: 'sidepanel'; type: 'video.upload'; pending: number; uploaded: number }
  /** 15 minutes before the session limit (FR-REC-08, DESIGN §9). */
  | { target: 'sidepanel'; type: 'capture.limit_warning' };

/** Offscreen reply to `capture.start`. `micError` is the DOMException name when the mic failed. */
export type CaptureStartResult =
  | {
      ok: true;
      sessionId: string;
      lanes: LaneFlags;
      micError: string | null;
      link: StreamLink;
      video: VideoStatus;
    }
  | { ok: false; reason: CaptureFailure };

/** Offscreen reply to `capture.stop`: `uploading` keeps the document open for the video upload. */
export interface CaptureStopReply {
  ok: boolean;
  uploading: boolean;
}

/** Offscreen reply to `capture.status`, used to reconcile after a service-worker restart. */
export interface CaptureStatusReply {
  active: boolean;
  /** Recording, stopping, draining audio or uploading video: the document must stay open. */
  busy: boolean;
}

/**
 * Call state from the Meet adapter's content script (S1-07 `meet.state-changed`). Only the state is
 * read here; metadata in the same message (title, names) is not used by the service worker.
 */
export type MeetCallState = 'not_meet' | 'home' | 'lobby' | 'in_call' | 'ended';

const CALL_STATES = new Set<string>(['not_meet', 'home', 'lobby', 'in_call', 'ended']);

export function parseMeetCallState(message: unknown): MeetCallState | null {
  if (!isRecord(message) || message.type !== 'meet.state-changed') return null;
  return parseMeetStateReply(message);
}

/** State from the content script's reply to `meet.get-state` (`{ snapshot, … }`). */
export function parseMeetStateReply(reply: unknown): MeetCallState | null {
  if (!isRecord(reply)) return null;
  const snapshot = reply.snapshot;
  if (!isRecord(snapshot) || typeof snapshot.state !== 'string') return null;
  return CALL_STATES.has(snapshot.state) ? (snapshot.state as MeetCallState) : null;
}

/** The Meet title from a `meet.get-state` reply; null when Meet shows none. */
export function parseMeetTitle(reply: unknown): string | null {
  if (!isRecord(reply) || !isRecord(reply.metadata)) return null;
  const title = reply.metadata.title;
  if (typeof title !== 'string') return null;
  const trimmed = title.trim().slice(0, 200);
  // The adapter's placeholder is not a real title; the web app names untitled meetings itself.
  return trimmed === '' || trimmed === 'Untitled Meeting' ? null : trimmed;
}

/** Meet's mic mute from a `meet.get-state` reply; null when the mic button was not found. */
export function parseMeetMuteReply(reply: unknown): boolean | null {
  if (!isRecord(reply) || !isRecord(reply.muteState)) return null;
  const muted = reply.muteState.isMuted;
  return typeof muted === 'boolean' ? muted : null;
}

/** Tab ID of a runtime message sender, when it came from a content script. */
export function senderTabId(sender: unknown): number | null {
  if (!isRecord(sender) || !isRecord(sender.tab) || typeof sender.tab.id !== 'number') return null;
  return sender.tab.id;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const LINKS = new Set<string>(['off', 'connecting', 'online', 'slow', 'reconnecting']);
const VIDEO = new Set<string>(['off', 'recording', 'unsupported', 'failed']);
const LANES = new Set<string>(['me', 'them']);

function isLink(value: unknown): value is StreamLink {
  return typeof value === 'string' && LINKS.has(value);
}

const STT_HEALTH = new Set<string>(['ok', 'degraded', 'down']);

function isSttHealth(value: unknown): value is SttHealth {
  return typeof value === 'string' && STT_HEALTH.has(value);
}

function isVideo(value: unknown): value is VideoStatus {
  return typeof value === 'string' && VIDEO.has(value);
}

const SIMPLE_BACKGROUND = new Set<string>([
  'recording.stop_delete',
  'recording.processed',
  'recording.stop',
  'recording.switch',
  'recording.pause',
  'recording.resume',
  'recording.dismiss',
  'capture.tab_ended',
  'capture.limit_reached',
  'capture.mic_lost',
  'capture.upload_idle',
  'capture.auth_lost',
  'capture.auth_restored',
  'pill.open-sidepanel',
  'auth.sign_in',
  'auth.sign_out',
  'auth.token',
]);

export function parseBackgroundMessage(message: unknown): BackgroundMessage | null {
  if (!isRecord(message) || message.target !== 'background') return null;
  if (typeof message.type !== 'string') return null;
  if (
    message.type === 'capture.audio_started' &&
    typeof message.sessionId === 'string' &&
    message.sessionId !== '' &&
    (message.codec === 'opus' || message.codec === 'pcm16')
  ) {
    return {
      target: 'background',
      type: message.type,
      sessionId: message.sessionId,
      codec: message.codec,
    };
  }
  if (
    message.type === 'capture.audio_drained' &&
    typeof message.sessionId === 'string' &&
    message.sessionId !== '' &&
    typeof message.complete === 'boolean'
  ) {
    return {
      target: 'background',
      type: message.type,
      sessionId: message.sessionId,
      complete: message.complete,
    };
  }
  if (SIMPLE_BACKGROUND.has(message.type)) {
    return { target: 'background', type: message.type } as BackgroundMessage;
  }
  if (
    message.type === 'capture.video_quality' &&
    isVideoQuality(message.quality) &&
    typeof message.auto === 'boolean'
  ) {
    return {
      target: 'background',
      type: 'capture.video_quality',
      quality: message.quality,
      auto: message.auto,
    };
  }
  if (message.type === 'recording.mic' && isDeviceId(message.deviceId)) {
    return { target: 'background', type: 'recording.mic', deviceId: message.deviceId };
  }
  if (message.type === 'recording.start') {
    const consent = message.consent;
    const tabId =
      Number.isSafeInteger(message.tabId) && (message.tabId as number) >= 0
        ? { tabId: message.tabId as number }
        : {};
    if (
      isRecord(consent) &&
      typeof consent.post === 'boolean' &&
      typeof consent.text === 'string' &&
      consent.text.length <= 1000
    ) {
      return {
        target: 'background',
        type: 'recording.start',
        consent: { post: consent.post, text: consent.text },
        ...tabId,
      };
    }
    return { target: 'background', type: 'recording.start', ...tabId };
  }
  if (message.type === 'meeting.progress' && typeof message.sessionId === 'string') {
    return { target: 'background', type: 'meeting.progress', sessionId: message.sessionId };
  }
  if (message.type === 'notes.sync' && typeof message.sessionId === 'string') {
    return { target: 'background', type: 'notes.sync', sessionId: message.sessionId };
  }
  if (message.type === 'settings.patch' && isRecord(message.patch)) {
    return { target: 'background', type: 'settings.patch', patch: message.patch };
  }
  if (message.type === 'capture.link' && isLink(message.link)) {
    return { target: 'background', type: 'capture.link', link: message.link };
  }
  if (message.type === 'capture.video' && isVideo(message.video)) {
    return { target: 'background', type: 'capture.video', video: message.video };
  }
  if (message.type === 'capture.stt' && isSttHealth(message.stt)) {
    return { target: 'background', type: 'capture.stt', stt: message.stt };
  }
  if (
    message.type === 'capture.no_participants' &&
    isCount(message.remoteLines) &&
    isCount(message.secondsInCall)
  ) {
    return {
      target: 'background',
      type: 'capture.no_participants',
      remoteLines: message.remoteLines,
      secondsInCall: message.secondsInCall,
    };
  }
  return null;
}

const SIMPLE_OFFSCREEN = new Set<string>([
  'capture.stop',
  'capture.pause',
  'capture.resume',
  'capture.status',
]);

export function parseOffscreenMessage(message: unknown): OffscreenMessage | null {
  if (!isRecord(message) || message.target !== 'offscreen') return null;
  if (typeof message.type !== 'string') return null;
  if (SIMPLE_OFFSCREEN.has(message.type)) {
    return { target: 'offscreen', type: message.type } as OffscreenMessage;
  }
  if (message.type === 'capture.mic' && isDeviceId(message.deviceId)) {
    return { target: 'offscreen', type: 'capture.mic', deviceId: message.deviceId };
  }
  if (message.type === 'capture.mic_muted' && typeof message.muted === 'boolean') {
    return { target: 'offscreen', type: 'capture.mic_muted', muted: message.muted };
  }
  if (message.type === 'capture.speaker') {
    return parseSpeakerSignal(message);
  }
  if (message.type === 'capture.roster') {
    return parseRoster(message);
  }
  if (message.type === 'capture.caption') {
    return parseCaption(message);
  }
  if (
    message.type === 'capture.start' &&
    typeof message.streamId === 'string' &&
    message.streamId.length > 0 &&
    typeof message.recordVideo === 'boolean' &&
    isVideoQuality(message.videoQuality)
  ) {
    const session = parseStartedSession(message.session);
    return {
      target: 'offscreen',
      type: 'capture.start',
      streamId: message.streamId,
      recordVideo: message.recordVideo,
      videoQuality: message.videoQuality,
      ...(session !== null ? { session } : {}),
    };
  }
  return null;
}

function isLevel(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function parseSidePanelMessage(message: unknown): SidePanelMessage | null {
  if (!isRecord(message) || message.target !== 'sidepanel') return null;
  if (message.type === 'capture.levels') {
    if (!isLevel(message.them) || (message.me !== null && !isLevel(message.me))) return null;
    return { target: 'sidepanel', type: 'capture.levels', me: message.me, them: message.them };
  }
  if (
    message.type === 'transcript' &&
    typeof message.sessionId === 'string' &&
    message.sessionId.length > 0 &&
    typeof message.final === 'boolean' &&
    typeof message.lane === 'string' &&
    LANES.has(message.lane) &&
    typeof message.text === 'string' &&
    isLevel(message.startMs) &&
    (message.speaker === null || typeof message.speaker === 'string') &&
    (message.language === null || typeof message.language === 'string')
  ) {
    return {
      target: 'sidepanel',
      type: 'transcript',
      sessionId: message.sessionId,
      final: message.final,
      lane: message.lane as Lane,
      text: message.text,
      startMs: message.startMs,
      speaker: message.speaker,
      ...(message.final &&
      message.lane === 'them' &&
      typeof message.speakerName === 'string' &&
      message.speakerName.trim().length > 0 &&
      message.speakerName.length <= 200
        ? { speakerName: message.speakerName.trim() }
        : {}),
      language: message.language,
    };
  }
  if (message.type === 'capture.limit_warning') {
    return { target: 'sidepanel', type: 'capture.limit_warning' };
  }
  if (message.type === 'video.upload' && isCount(message.pending) && isCount(message.uploaded)) {
    return {
      target: 'sidepanel',
      type: 'video.upload',
      pending: message.pending,
      uploaded: message.uploaded,
    };
  }
  return null;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

export function parseCaptureStopReply(value: unknown): CaptureStopReply | null {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return null;
  return { ok: value.ok, uploading: value.uploading === true };
}

export function isLaneFlags(value: unknown): value is LaneFlags {
  return isRecord(value) && typeof value.me === 'boolean' && typeof value.them === 'boolean';
}

export function parseCaptureStartResult(value: unknown): CaptureStartResult | null {
  if (!isRecord(value)) return null;
  if (
    value.ok === true &&
    typeof value.sessionId === 'string' &&
    isLaneFlags(value.lanes) &&
    isLink(value.link) &&
    isVideo(value.video)
  ) {
    return {
      ok: true,
      sessionId: value.sessionId,
      lanes: { me: value.lanes.me, them: value.lanes.them },
      micError: typeof value.micError === 'string' ? value.micError : null,
      link: value.link,
      video: value.video,
    };
  }
  if (
    value.ok === false &&
    (value.reason === 'tab_capture_failed' || value.reason === 'audio_context_failed')
  ) {
    return { ok: false, reason: value.reason };
  }
  return null;
}

export function parseCaptureStatusReply(value: unknown): CaptureStatusReply | null {
  if (!isRecord(value) || typeof value.active !== 'boolean') return null;
  return { active: value.active, busy: value.busy === true };
}

function parseStartedSession(value: unknown): StartedSession | null {
  if (!isRecord(value)) return null;
  const { sessionId, meetingId, streamUrl, streamToken } = value;
  if (
    typeof sessionId !== 'string' ||
    typeof meetingId !== 'string' ||
    typeof streamUrl !== 'string' ||
    !/^wss:\/\//.test(streamUrl) ||
    typeof streamToken !== 'string'
  ) {
    return null;
  }
  return { sessionId, meetingId, streamUrl, streamToken };
}

export function parseAccessTokenReply(value: unknown): AccessTokenReply {
  return isRecord(value) && typeof value.token === 'string'
    ? { token: value.token }
    : { token: null };
}

/**
 * Meet's active-speaker signal for the recorder. The roster can supply the name separately.
 */
export function parseSpeakerSignal(
  message: Record<string, unknown>,
): Extract<OffscreenMessage, { type: 'capture.speaker' }> | null {
  const id = typeof message.participantId === 'string' ? message.participantId.trim() : '';
  const name = typeof message.displayName === 'string' ? message.displayName.trim() : '';
  const at = typeof message.at === 'number' && Number.isFinite(message.at) ? message.at : null;
  if (id === '' || id.length > 200 || at === null) return null;
  return {
    target: 'offscreen',
    type: 'capture.speaker',
    participantId: id,
    ...(name === '' ? {} : { displayName: name.slice(0, 200) }),
    at,
  };
}

/**
 * `meet.signal-missing` from the content script (remaining plan part A): counts only, clamped,
 * so nothing but two small numbers reaches the analytics event.
 */
export function parseSignalMissing(
  message: Record<string, unknown>,
): { remoteTiles: number; secondsInCall: number } | null {
  const count = (value: unknown): number | null =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0
      ? Math.min(value, 1_000_000)
      : null;
  const remoteTiles = count(message.remoteTiles);
  const secondsInCall = count(message.secondsInCall);
  if (remoteTiles === null || secondsInCall === null) return null;
  return { remoteTiles, secondsInCall };
}

/** `meet.caption` (content script) or `capture.caption` (to the recorder), ADR-0015. */
export function parseCaption(
  message: Record<string, unknown>,
): Extract<OffscreenMessage, { type: 'capture.caption' }> | null {
  const id = typeof message.participantId === 'string' ? message.participantId.trim() : '';
  const text = typeof message.text === 'string' ? message.text.trim().slice(0, 2_000) : '';
  const at = typeof message.at === 'number' && Number.isFinite(message.at) ? message.at : null;
  if (text === '' || at === null || id.length > 200) return null;
  return {
    target: 'offscreen',
    type: 'capture.caption',
    ...(id === '' ? {} : { participantId: id }),
    text,
    at,
  };
}

/** A Meet tab can show a few hundred people; more than this is not a call we name from tiles. */
export const MAX_ROSTER = 100;

/**
 * `meet.roster` from the content script (or `capture.roster` to the offscreen document): the
 * other participants Meet shows. Entries without an ID or a name are dropped, not the whole list.
 */
export function parseRoster(
  message: Record<string, unknown>,
): Extract<OffscreenMessage, { type: 'capture.roster' }> | null {
  const at = typeof message.at === 'number' && Number.isFinite(message.at) ? message.at : null;
  if (at === null || !Array.isArray(message.participants)) return null;
  const participants: { participantId: string; displayName: string }[] = [];
  for (const entry of message.participants.slice(0, MAX_ROSTER)) {
    if (!isRecord(entry)) continue;
    const id = typeof entry.participantId === 'string' ? entry.participantId.trim() : '';
    const name = typeof entry.displayName === 'string' ? entry.displayName.trim() : '';
    if (id === '' || id.length > 200 || name === '') continue;
    participants.push({ participantId: id, displayName: name.slice(0, 200) });
  }
  return { target: 'offscreen', type: 'capture.roster', participants, at };
}

/** The last recording's consent notice, for the side panel (DESIGN §8.5 toast or copy banner). */
export const CONSENT_RESULT_KEY = 'consent.last';

export interface ConsentResult {
  sessionId: string;
  outcome: 'posted' | 'skipped' | 'failed';
  text: string;
}

export function parseConsentResult(value: unknown): ConsentResult | null {
  if (!isRecord(value)) return null;
  const { sessionId, outcome, text } = value;
  if (typeof sessionId !== 'string' || typeof text !== 'string') return null;
  if (outcome !== 'posted' && outcome !== 'skipped' && outcome !== 'failed') return null;
  return { sessionId, outcome, text };
}
