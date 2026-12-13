import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ACCOUNT_KEY } from '../account-storage.ts';
import * as apiClient from '../api-client.ts';
import { listRecoveries, RECOVERY_PREFIX, rememberAudio } from '../audio-recovery.ts';
import { audioSessionIds, deleteSessionAudio, deleteSessionData } from '../offscreen/idb.ts';
import { CAPTURE_STATE_KEY, IDLE_CAPTURE, type CaptureState } from './capture-state.ts';

vi.mock('../build-config.ts', () => ({
  API_URL: 'https://example.test',
  GATEWAY_URL: '',
  GOOGLE_CLIENT_ID: '',
  WEB_URL: '',
}));
vi.mock('../offscreen/idb.ts', () => ({
  audioSessionIds: vi.fn(async () => []),
  deleteSessionAudio: vi.fn(),
  deleteSessionData: vi.fn(),
  openMinutesDb: async () => ({ close: vi.fn() }),
}));
vi.mock('../api-client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof apiClient>()),
  startApiSession: vi.fn(),
  discardApiMeeting: vi.fn(),
  postApiEvents: vi.fn(),
}));

const { accessToken, signOut } = vi.hoisted(() => ({
  accessToken: vi.fn<() => Promise<string | null>>(),
  signOut: vi.fn<() => Promise<undefined>>(),
}));
vi.mock('./auth.ts', () => ({
  ExtensionAuth: class {
    accessToken = accessToken;
    signOut = signOut;
  },
}));

const owner = 'owner@example.test';
const current = { sessionId: 'current', owner, codec: 'opus', startedAt: 20 } as const;
const earlier = { ...current, sessionId: 'earlier', startedAt: 10 };
const offscreenUrl = 'chrome-extension://test/offscreen/index.html';
type Listener = (
  message: unknown,
  sender: unknown,
  sendResponse: (response: unknown) => void,
) => boolean;

let state: CaptureState;
let local: Record<string, unknown>;
let offscreenOpen: boolean;
const sendToOffscreen = vi.fn<(message: { type: string }) => Promise<unknown>>();
const messageListener = vi.fn<(listener: Listener) => void>();
const closeDocument = vi.fn<() => Promise<void>>();
const writeLocal = vi.fn<(items: Record<string, unknown>) => Promise<void>>();
const notListening = { addListener: () => undefined };
const ignore = async () => undefined;

function message(
  type: string,
  fields = {},
  sender = {},
  respond: (response: unknown) => void = vi.fn(),
) {
  const [listener] = messageListener.mock.calls[0] ?? [];
  if (!listener) throw new Error('Missing worker message listener');
  listener({ target: 'background', type, ...fields }, sender, respond);
}

async function startWorker() {
  await import('./service-worker.ts');
}

function mockCloudStart(sessionId: string) {
  state = IDLE_CAPTURE;
  accessToken.mockResolvedValue('synthetic-access-token');
  vi.mocked(apiClient.startApiSession).mockResolvedValue({
    sessionId,
    meetingId: 'new-meeting',
    streamUrl: 'wss://example.test/stream',
    streamToken: 'synthetic-stream-token',
    expiresAt: new Date().toISOString(),
    audioFormat: { codec: 'opus', sampleRate: 16_000, channels: 1, frameMs: 100 },
    video: null,
  });
}

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  accessToken.mockResolvedValue(null);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  state = {
    ...IDLE_CAPTURE,
    status: 'recording',
    sessionId: current.sessionId,
    startedAt: current.startedAt,
    link: 'online',
  };
  local = { [ACCOUNT_KEY]: { email: owner } };
  offscreenOpen = true;
  closeDocument.mockImplementation(async () => {
    offscreenOpen = false;
  });
  writeLocal.mockImplementation(async (values) => {
    Object.assign(local, values);
  });
  sendToOffscreen.mockImplementation(async ({ type }) =>
    type === 'capture.status' ? { active: true, busy: true } : undefined,
  );
  vi.stubGlobal('chrome', {
    runtime: {
      getURL: () => offscreenUrl,
      getManifest: () => ({ version: '1.0.0' }),
      getContexts: async () => (offscreenOpen ? [{}] : []),
      onMessage: { addListener: messageListener },
      onInstalled: notListening,
      onStartup: notListening,
      sendMessage: sendToOffscreen,
    },
    offscreen: { closeDocument },
    storage: {
      local: {
        get: async () => local,
        set: writeLocal,
        remove: ignore,
      },
      session: {
        get: async () => ({ [CAPTURE_STATE_KEY]: state }),
        set: async (items: Record<string, CaptureState>) => {
          state = items[CAPTURE_STATE_KEY] ?? state;
        },
      },
    },
    sidePanel: { setOptions: ignore, setPanelBehavior: ignore },
    tabs: {
      get: async () => ({ url: 'https://meet.google.com/abc-defg-hij' }),
      query: async () => [],
      sendMessage: ignore,
      onUpdated: notListening,
      onActivated: notListening,
      onRemoved: notListening,
    },
    tabCapture: { getMediaStreamId: async () => 'stream-id' },
    action: {
      onClicked: notListening,
      setTitle: ignore,
      setBadgeText: ignore,
      setBadgeBackgroundColor: ignore,
    },
    commands: { onCommand: notListening },
    alarms: { onAlarm: notListening },
    notifications: { onClicked: notListening },
  });
  // Starts checkpoint writes in lock-request order across message handlers, one queue per name.
  const locks = new Map<string, Promise<unknown>>();
  vi.stubGlobal('navigator', {
    locks: {
      request(key: string, ...args: unknown[]) {
        const callback = args.at(-1) as (lock: object) => Promise<unknown>;
        const next = (locks.get(key) ?? Promise.resolve()).then(() => callback({}));
        locks.set(key, next);
        return next;
      },
    },
  });
  await rememberAudio(current);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([undefined, { ok: false, uploading: true }, new Error('stop reply lost')])(
  'offers orphaned audio after the failed Stop closes the offscreen document (%s)',
  async (failure) => {
    const status = sendToOffscreen.getMockImplementation();
    sendToOffscreen.mockImplementation(async (request) => {
      if (request.type !== 'capture.stop') return status?.(request);
      if (failure instanceof Error) throw failure;
      return failure;
    });
    await startWorker();

    message('recording.stop');

    await vi.waitFor(() => expect(state.status).toBe('processing'));
    expect(closeDocument).toHaveBeenCalledOnce();
    expect(await listRecoveries()).toEqual([
      { sessionId: current.sessionId, startedAt: current.startedAt },
    ]);
  },
);

it('keeps checkpoints hidden when the offscreen document is still open', async () => {
  closeDocument.mockRejectedValue(new Error('close failed'));
  await startWorker();

  message('recording.stop');

  await vi.waitFor(() => expect(state.status).toBe('processing'));
  expect(closeDocument).toHaveBeenCalledOnce();
  expect(await listRecoveries()).toEqual([]);
});

it.each([true, false])(
  'forgets a completed drain without offering it even when the Stop reply was lost (%s)',
  async (replyLost) => {
    const status = sendToOffscreen.getMockImplementation();
    sendToOffscreen.mockImplementation(async (request) => {
      if (request.type !== 'capture.stop') return status?.(request);
      message(
        'capture.audio_drained',
        { complete: true, sessionId: current.sessionId },
        { url: offscreenUrl },
      );
      if (replyLost) throw new Error('stop reply lost');
      return { ok: true, uploading: false };
    });
    await startWorker();

    message('recording.stop');

    await vi.waitFor(() => expect(state.status).toBe('processing'));
    expect(await listRecoveries()).toEqual([]);
    expect(local[RECOVERY_PREFIX]).toEqual([]);
    expect(
      writeLocal.mock.calls.every(([values]) => {
        const entries = values[RECOVERY_PREFIX];
        return !Array.isArray(entries) || entries.every((entry) => entry?.ready === false);
      }),
    ).toBe(true);
  },
);

it('offers an earlier interrupted drain after Stop and delete removes the current recording', async () => {
  await rememberAudio(earlier);
  await startWorker();

  message('recording.stop_delete');

  await vi.waitFor(() => expect(state.status).toBe('idle'));
  expect(deleteSessionData).toHaveBeenCalledExactlyOnceWith(expect.anything(), current.sessionId);
  expect(await listRecoveries()).toEqual([
    { sessionId: earlier.sessionId, startedAt: earlier.startedAt },
  ]);
});

it.each(['stable account', 'changed account', 'sign-out pending', 'unknown session'])(
  'binds checkpoint creation to the account and session that began the recording (%s)',
  async (scenario) => {
    const sessionId = 'new';
    mockCloudStart(sessionId);
    const status = sendToOffscreen.getMockImplementation();
    let finishSignOut = (): void => undefined;
    signOut.mockReturnValue(
      new Promise<undefined>((resolve) => {
        finishSignOut = () => resolve(undefined);
      }),
    );
    const checkpointReply = vi.fn();
    sendToOffscreen.mockImplementation(async (request) => {
      if (request.type !== 'capture.start') return status?.(request);
      if (scenario === 'changed account') local[ACCOUNT_KEY] = { email: 'other@example.test' };
      if (scenario === 'sign-out pending') message('auth.sign_out');
      const saved = await new Promise<unknown>((resolve) => {
        message(
          'capture.audio_started',
          { sessionId: scenario === 'unknown session' ? 'unexpected' : sessionId, codec: 'opus' },
          { url: offscreenUrl },
          resolve,
        );
      });
      checkpointReply(saved);
      if (saved) {
        return {
          ok: true,
          sessionId,
          lanes: { me: false, them: true },
          micError: null,
          link: 'online',
          video: 'off',
        };
      }
      return { ok: false, reason: 'audio_context_failed' };
    });
    await startWorker();

    message('recording.start', { tabId: 1 });

    const accepted = scenario === 'stable account';
    await vi.waitFor(() => expect(state.status).toBe(accepted ? 'recording' : 'error'));
    expect(checkpointReply).toHaveBeenCalledExactlyOnceWith(accepted);
    const entry = expect.objectContaining({ sessionId, owner });
    const hidden = { ...current, ready: false };
    expect(local[RECOVERY_PREFIX]).toEqual(accepted ? [hidden, entry] : [hidden]);
    finishSignOut();
  },
);

it.each([
  { stopReplyLost: false, priorDrainBusy: true },
  { stopReplyLost: true, priorDrainBusy: true },
  { stopReplyLost: true, priorDrainBusy: false },
])(
  'stops capture after losing the start reply and preserves interrupted audio (%j)',
  async ({ stopReplyLost, priorDrainBusy }) => {
    const sessionId = 'orphan';
    mockCloudStart(sessionId);
    sendToOffscreen.mockImplementation(async ({ type }) => {
      if (type === 'capture.start') {
        const saved = await new Promise<unknown>((resolve) => {
          message(
            'capture.audio_started',
            { sessionId, codec: 'opus' },
            { url: offscreenUrl },
            resolve,
          );
        });
        expect(saved).toBe(true);
        throw new Error('start reply lost');
      }
      if (type === 'capture.stop') {
        if (stopReplyLost) throw new Error('stop reply lost');
        return { ok: true, uploading: true };
      }
      return { active: false, busy: priorDrainBusy };
    });
    await startWorker();

    message('recording.start', { tabId: 1 });

    await vi.waitFor(() => expect(state.status).toBe('error'));
    expect(sendToOffscreen).toHaveBeenCalledWith({ target: 'offscreen', type: 'capture.stop' });
    expect(closeDocument).toHaveBeenCalledTimes(priorDrainBusy ? 0 : 1);
    expect(apiClient.discardApiMeeting).not.toHaveBeenCalled();
    expect((await listRecoveries()).map((entry) => entry.sessionId)).toEqual(
      priorDrainBusy ? [] : [current.sessionId, sessionId],
    );
  },
);

it.each([true, false])(
  'prunes stale and unclaimed local audio at worker start only without an offscreen document (open: %s)',
  async (open) => {
    offscreenOpen = open;
    const fresh = { ...current, sessionId: 'fresh', startedAt: Date.now() };
    await rememberAudio(fresh);
    vi.mocked(audioSessionIds).mockResolvedValue(['fresh', 'stray']);
    await startWorker();

    if (open) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(deleteSessionAudio).not.toHaveBeenCalled();
      return;
    }
    await vi.waitFor(() => expect(deleteSessionAudio).toHaveBeenCalledTimes(2));
    expect(
      vi
        .mocked(deleteSessionAudio)
        .mock.calls.map(([, id]) => id)
        .sort(),
    ).toEqual([current.sessionId, 'stray']);
    await vi.waitFor(() => expect(local[RECOVERY_PREFIX]).toEqual([{ ...fresh, ready: true }]));
  },
);
