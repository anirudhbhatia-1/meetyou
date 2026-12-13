import type { ServerMessage } from '@meetyou/contracts';

import { apiSessionSource, signApiVideoFragments } from '../api-client.ts';
import { API_URL, AUDIO_CODEC, GATEWAY_URL } from '../build-config.ts';
import {
  parseAccessTokenReply,
  parseOffscreenMessage,
  type BackgroundMessage,
  type CaptureStartResult,
  type CaptureStatusReply,
  type CaptureStopReply,
  type MicReply,
  type SidePanelMessage,
  type StartedSession,
} from '../messages.ts';
import { CaptureStartError } from './capture.ts';
import { devSessionSource, putFragment, signDevVideoFragments } from './dev-gateway.ts';
import { openMinutesDb } from './idb.ts';
import { startRecorder, type Recorder, type SessionSource } from './recorder.ts';
import type { VideoQuality } from './video-recorder.ts';
import {
  IdbFragmentQueue,
  pruneStaleFragments,
  VideoUploader,
  VIDEO_RETENTION_MS,
  uploadableSession,
} from './video-uploader.ts';

let recorder: Recorder | null = null;
let starting: Promise<CaptureStartResult> | null = null;
let uploader: Promise<VideoUploader | null> | null = null;
/** Stopped recorders whose audio is still draining: video must wait for them too (audio first). */
const draining = new Set<Recorder>();
/** Stops in progress; until they register their drain, the document is not idle. */
let stopping = 0;
let videoIdle = true;
let idleReported = false;

/** Logs carry IDs, counts and error names only (AGENTS §7), never transcript text. */
function logError(context: string, error: unknown): void {
  const detail =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : typeof error === 'number' || typeof error === 'boolean'
        ? String(error)
        : '';
  console.error(`offscreen: ${context}`, detail);
}

function notifyBackground(message: BackgroundMessage): void {
  chrome.runtime.sendMessage(message).catch((error: unknown) => {
    logError(`notify background ${message.type}`, error);
  });
}

// Best effort: the side panel is a UI aid, and nothing listens while it is closed.
function notifySidePanel(message: SidePanelMessage): void {
  chrome.runtime.sendMessage(message).catch(() => undefined);
}

function forwardTranscript(message: ServerMessage, sessionId: string, speakerName?: string): void {
  if (message.type === 'health') {
    // Persisted by the service worker, so a panel opened later still shows "transcript delayed".
    notifyBackground({ target: 'background', type: 'capture.stt', stt: message.stt });
    return;
  }
  if (message.type === 'transcript.interim') {
    notifySidePanel({
      target: 'sidepanel',
      type: 'transcript',
      sessionId,
      final: false,
      lane: message.lane,
      text: message.text,
      startMs: message.startMs,
      speaker: null,
      language: null,
    });
  } else if (message.type === 'transcript.segment') {
    notifySidePanel({
      target: 'sidepanel',
      type: 'transcript',
      sessionId,
      final: true,
      lane: message.segment.lane,
      text: message.segment.text,
      startMs: message.segment.startMs,
      speaker: message.segment.speakerClusterId ?? null,
      ...(speakerName === undefined ? {} : { speakerName }),
      language: message.segment.language,
    });
  }
}

/** The service worker owns sign-in and token refresh; this document only borrows access tokens. */
async function apiAccessToken(): Promise<string> {
  const reply = parseAccessTokenReply(
    await chrome.runtime.sendMessage({ target: 'background', type: 'auth.token' }),
  );
  if (reply.token === null) {
    // DESIGN §9 "Signed out": tell the panel instead of reconnecting forever (2026-11-09 audit).
    notifyBackground({ target: 'background', type: 'capture.auth_lost' });
    throw new Error('signed out');
  }
  // A later successful borrow clears the banner (the user signed in again).
  notifyBackground({ target: 'background', type: 'capture.auth_restored' });
  return reply.token;
}

/** Cloud mode streams to the API's session; otherwise the dev gateway, or nothing. */
function sessionSource(session: StartedSession | undefined): SessionSource | null {
  if (API_URL !== '') {
    return session === undefined ? null : apiSessionSource(API_URL, session, apiAccessToken);
  }
  return GATEWAY_URL === '' ? null : devSessionSource(GATEWAY_URL, logError);
}

/**
 * One uploader for the document's lifetime: it outlives each recording, so video keeps uploading
 * after the meeting ends and leftovers of earlier recordings resume (ADR-0011 §3.3). Only gateway
 * sessions (`ses_…`) upload; `local_…` recordings were made without one.
 */
function videoUploader(): Promise<VideoUploader | null> {
  if (API_URL === '' && GATEWAY_URL === '') return Promise.resolve(null);
  uploader ??= openMinutesDb().then(
    (db) =>
      new VideoUploader({
        queue: new IdbFragmentQueue(db),
        sign: async (sessionId, partId, indices, contentType) =>
          API_URL !== ''
            ? signApiVideoFragments(
                API_URL,
                await apiAccessToken(),
                sessionId,
                partId,
                indices,
                contentType,
              )
            : signDevVideoFragments(GATEWAY_URL, sessionId, partId, indices, contentType),
        put: putFragment,
        canUpload: () =>
          (recorder === null || recorder.audioClear()) &&
          [...draining].every((r) => r.audioClear()),
        isUploadable: uploadableSession,
        onProgress: reportUpload,
        onIdle() {
          videoIdle = true;
          reportIdleIfDone();
        },
        onError: logError,
      }),
    (error: unknown) => {
      logError('video uploader unavailable', error);
      return null;
    },
  );
  return uploader;
}

/** Tells the service worker it may close the document: no recording, audio drain or video left. */
function isBusy(): boolean {
  return starting !== null || recorder !== null || stopping > 0 || draining.size > 0 || !videoIdle;
}

function reportIdleIfDone(): void {
  if (isBusy() || idleReported) return;
  idleReported = true;
  notifyBackground({ target: 'background', type: 'capture.upload_idle' });
}

/** Stops a recording and keeps its audio drain alive until the buffered frames are acknowledged. */
async function stopRecorder(current: Recorder): Promise<void> {
  // Counted before the first await: until the drain is registered, an uploader going idle must
  // not let the service worker close the document (it would kill the drain).
  stopping += 1;
  try {
    const { drained } = await current.stop();
    draining.add(current);
    void drained
      .catch((error: unknown) => {
        logError('audio drain failed', error);
        return false;
      })
      .then((complete) => {
        if (API_URL !== '')
          notifyBackground({
            target: 'background',
            type: 'capture.audio_drained',
            sessionId: current.sessionId,
            complete,
          });
        draining.delete(current);
        reportIdleIfDone();
      });
  } finally {
    stopping -= 1;
  }
}

function reportUpload(progress: { pending: number; uploaded: number }): void {
  recorder?.setUploadBacklog(progress.pending);
  notifySidePanel({ target: 'sidepanel', type: 'video.upload', ...progress });
}

/** A fragment was written: wake the uploader and re-check the data-saver backlog. */
async function onVideoFragment(): Promise<void> {
  idleReported = false;
  videoIdle = false;
  const current = await videoUploader();
  if (current === null) return;
  current.kick();
  reportUpload({ pending: await current.pending(), uploaded: current.uploaded });
}

/** FR-REC-08: a session closes cleanly at 4 hours, with a warning 15 minutes before. */
const SESSION_LIMIT_MS = 4 * 60 * 60 * 1000;
const LIMIT_WARNING_MS = SESSION_LIMIT_MS - 15 * 60 * 1000;
let limitTimers: ReturnType<typeof setTimeout>[] = [];

function clearLimitTimers(): void {
  for (const timer of limitTimers) clearTimeout(timer);
  limitTimers = [];
}

/** Counts wall-clock session length, pauses included: the limit bounds the gateway session. */
function armLimitTimers(): void {
  clearLimitTimers();
  limitTimers = [
    setTimeout(
      () => notifySidePanel({ target: 'sidepanel', type: 'capture.limit_warning' }),
      LIMIT_WARNING_MS,
    ),
    setTimeout(
      () => notifyBackground({ target: 'background', type: 'capture.limit_reached' }),
      SESSION_LIMIT_MS,
    ),
  ];
}

async function start(
  streamId: string,
  recordVideo: boolean,
  videoQuality: VideoQuality,
  session: StartedSession | undefined,
): Promise<CaptureStartResult> {
  if (recorder !== null) {
    const previous = recorder;
    recorder = null;
    await stopRecorder(previous);
  }
  try {
    recorder = await startRecorder({
      streamId,
      recordVideo,
      videoQuality,
      session: sessionSource(session),
      preferredCodec: AUDIO_CODEC,
      async checkpoint(codec) {
        if (!session) return;
        const stored = await chrome.runtime.sendMessage({
          target: 'background',
          type: 'capture.audio_started',
          sessionId: session.sessionId,
          codec,
        } satisfies BackgroundMessage);
        if (stored !== true) throw new Error('Audio checkpoint unavailable');
      },
      workletUrl: chrome.runtime.getURL('offscreen/pcm-worklet.js'),
      events: {
        onTabEnded: () => notifyBackground({ target: 'background', type: 'capture.tab_ended' }),
        onMicLost: () => notifyBackground({ target: 'background', type: 'capture.mic_lost' }),
        onLevels: (me, them) =>
          notifySidePanel({ target: 'sidepanel', type: 'capture.levels', me, them }),
        onLink: (link) => notifyBackground({ target: 'background', type: 'capture.link', link }),
        onVideo: (video) =>
          notifyBackground({ target: 'background', type: 'capture.video', video }),
        onVideoQuality: (quality, auto) =>
          notifyBackground({ target: 'background', type: 'capture.video_quality', quality, auto }),
        onTranscript: forwardTranscript,
        onNoParticipants: ({ remoteLines, secondsInCall }) =>
          notifyBackground({
            target: 'background',
            type: 'capture.no_participants',
            remoteLines,
            secondsInCall,
          }),
        onVideoFragment: () => {
          onVideoFragment().catch((error: unknown) => logError('video upload wake failed', error));
        },
        onError: logError,
      },
    });
    armLimitTimers();
    (await videoUploader())?.kick();
    return {
      ok: true,
      sessionId: recorder.sessionId,
      lanes: recorder.lanes,
      micError: recorder.micError,
      link: recorder.link,
      video: recorder.video,
    };
  } catch (error: unknown) {
    const reason = error instanceof CaptureStartError ? error.reason : 'audio_context_failed';
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    logError(`capture start failed (${reason})`, cause);
    return { ok: false, reason };
  }
}

/**
 * Stops capture. The reply says whether buffered audio or video is still going to the gateway, in
 * which case the document must stay open until `capture.upload_idle`.
 */
async function stop(): Promise<CaptureStopReply> {
  clearLimitTimers();
  const current = recorder;
  recorder = null;
  idleReported = false;
  if (current !== null) await stopRecorder(current);
  const videos = await videoUploader();
  let videoPending = 0;
  if (videos !== null) {
    videoIdle = false;
    videos.kick();
    videoPending = await videos.pending();
  }
  return { ok: true, uploading: draining.size > 0 || videoPending > 0 };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const parsed = parseOffscreenMessage(message);
  if (parsed === null) return false;

  const reply = (task: Promise<unknown>): true => {
    task.then(sendResponse, (error: unknown) => {
      logError(`${parsed.type} failed`, error);
      sendResponse({ ok: false });
    });
    // Keeps the message channel open for the async reply.
    return true;
  };

  switch (parsed.type) {
    case 'capture.start': {
      const task = start(
        parsed.streamId,
        parsed.recordVideo,
        parsed.videoQuality,
        parsed.session,
      ).finally(() => {
        if (starting === task) starting = null;
      });
      starting = task;
      return reply(task);
    }
    case 'capture.stop':
      // A lost start reply can send Stop while the previous request is still opening capture.
      return reply(starting === null ? stop() : starting.then(stop, stop));
    case 'capture.pause':
      return reply((recorder?.pause() ?? Promise.resolve()).then(() => ({ ok: true })));
    case 'capture.mic_muted':
      recorder?.setMicMuted(parsed.muted);
      sendResponse({ ok: true });
      return false;
    case 'capture.mic': {
      const current = recorder;
      if (current === null) {
        sendResponse({ ok: false } satisfies MicReply);
        return false;
      }
      return reply(
        current
          .attachMic(parsed.deviceId)
          .then((error): MicReply => (error === null ? { ok: true } : { ok: false, error })),
      );
    }
    case 'capture.speaker':
      recorder?.noteSpeaker(parsed.participantId, parsed.displayName, parsed.at);
      sendResponse({ ok: true });
      return false;
    case 'capture.roster':
      recorder?.noteParticipants(parsed.participants, parsed.at);
      sendResponse({ ok: true });
      return false;
    case 'capture.caption':
      recorder?.noteCaption(parsed.participantId, parsed.text, parsed.at);
      sendResponse({ ok: true });
      return false;
    case 'capture.resume':
      recorder?.resume();
      sendResponse({ ok: true });
      return false;
    case 'capture.status': {
      const status: CaptureStatusReply = { active: recorder !== null, busy: isBusy() };
      sendResponse(status);
      return false;
    }
  }
});

// Resume fragments left by an earlier recording (e.g. the browser closed mid-upload). This runs
// when the document opens: at a recording start, or at browser startup when the service worker
// finds fragments waiting (ADR-0011 §3.3). Busy until they are sent, so it is not closed early.
void videoUploader().then(async (current) => {
  if (current === null) return;
  if ((await current.pending()) > 0) {
    idleReported = false;
    videoIdle = false;
  }
  current.kick();
});

// Video that never uploads (no gateway, or a session the gateway lost) is kept no longer than
// recordings are retained by default (D-02), so `video_buffer` cannot grow without bound.
void openMinutesDb()
  .then(async (db) => {
    try {
      return await pruneStaleFragments(db, Date.now() - VIDEO_RETENTION_MS);
    } finally {
      db.close();
    }
  })
  .then((pruned) => {
    if (pruned > 0) console.info('offscreen: stale video fragments deleted', pruned);
  })
  .catch((error: unknown) => logError('video prune failed', error));
