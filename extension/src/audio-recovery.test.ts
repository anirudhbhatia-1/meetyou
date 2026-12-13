import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_KEY } from './account-storage.ts';
import {
  forgetAudio,
  listRecoveries,
  offerInterruptedAudio,
  pruneLocalAudio,
  RECOVERY_PREFIX,
  rememberAudio,
  resolveRecovery,
} from './audio-recovery.ts';
import { audioSessionIds, deleteSessionAudio } from './offscreen/idb.ts';
import { replayAudio } from './offscreen/audio-replay.ts';

vi.mock('./offscreen/idb.ts', () => ({
  openMinutesDb: () => Promise.resolve({ close: vi.fn() }),
  deleteSessionAudio: vi.fn(),
  audioSessionIds: vi.fn(),
}));
vi.mock('./offscreen/audio-replay.ts', () => ({ replayAudio: vi.fn() }));
vi.mock('./build-config.ts', () => ({ API_URL: 'https://example.test' }));

const entry = {
  sessionId: 'one',
  codec: 'pcm16',
  owner: 'owner@example.test',
  startedAt: 10,
} as const;
let local: Record<string, unknown>;
beforeEach(async () => {
  local = { [ACCOUNT_KEY]: { email: entry.owner } };
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async () => local,
        set: async (values: Record<string, unknown>) => Object.assign(local, values),
      },
    },
    runtime: { sendMessage: async () => ({ token: 'fake' }) },
  });
  vi.stubGlobal('navigator', {
    locks: { request: (_key: string, ...args: ((lock: object) => unknown)[]) => args.at(-1)?.({}) },
  });
  await rememberAudio(entry);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('offers a timed-out drain separately from the active recording and forgets a clean stop', async () => {
  await rememberAudio({ ...entry, sessionId: 'two' });
  expect(await listRecoveries()).toEqual([]);
  await offerInterruptedAudio({ sessionId: 'one' });
  expect(await listRecoveries()).toEqual([{ sessionId: 'one', startedAt: 10 }]);
  await forgetAudio('two');
  await offerInterruptedAudio();
  expect(await listRecoveries()).toHaveLength(1);
});

it('rejects recovery and discard for a different account after restart', async () => {
  await offerInterruptedAudio();
  local[ACCOUNT_KEY] = { email: 'other@example.test' };
  expect(await listRecoveries()).toEqual([]);
  expect(await resolveRecovery('one', 'discard')).toBe('retry');
  expect(await resolveRecovery('one', 'recover')).toBe('retry');
  expect(deleteSessionAudio).not.toHaveBeenCalled();
  expect(replayAudio).not.toHaveBeenCalled();
});

it('keeps the checkpoint through an interrupted replay and clears it after durable success', async () => {
  await offerInterruptedAudio();
  vi.stubGlobal('fetch', async () =>
    Response.json({
      state: 'resumable',
      streamUrl: 'wss://example.test/stream',
      streamToken: 'fake',
      expiresAt: '2026-12-13T12:00:00Z',
    }),
  );
  vi.mocked(replayAudio).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  expect(await resolveRecovery('one', 'recover')).toBe('retry');
  expect(deleteSessionAudio).not.toHaveBeenCalled();
  expect(await listRecoveries()).toHaveLength(1);
  expect(await resolveRecovery('one', 'recover')).toBe('recovered');
  expect(replayAudio).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ codec: 'pcm16', sessionId: 'one' }),
  );
  expect(await listRecoveries()).toEqual([]);
});

it('retains a closed session until explicit local discard', async () => {
  await offerInterruptedAudio();
  vi.stubGlobal('fetch', async () => Response.json({ state: 'ended', meetingId: 'mtg_1' }));
  expect(await resolveRecovery('one', 'recover')).toBe('ended');
  expect(deleteSessionAudio).not.toHaveBeenCalled();
  expect(await resolveRecovery('one', 'discard')).toBe('discarded');
  expect(deleteSessionAudio).toHaveBeenCalledWith(expect.anything(), 'one');
  expect(await listRecoveries()).toEqual([]);
});

it('keeps valid checkpoints and drops malformed ones instead of blocking new recordings', async () => {
  local[RECOVERY_PREFIX] = [
    { ...entry, ready: false },
    { sessionId: '', owner: 7 },
    'not an entry',
  ];
  await rememberAudio({ ...entry, sessionId: 'two' });
  expect(local[RECOVERY_PREFIX]).toEqual([
    { ...entry, ready: false },
    { ...entry, sessionId: 'two', ready: false },
  ]);

  local[RECOVERY_PREFIX] = { not: 'an array' };
  await rememberAudio({ ...entry, sessionId: 'three' });
  expect(local[RECOVERY_PREFIX]).toEqual([{ ...entry, sessionId: 'three', ready: false }]);
});

describe('pruneLocalAudio', () => {
  const db = {} as IDBDatabase;
  const cutoff = 1_000;

  it('removes expired checkpoints of any account with their audio and keeps live ones', async () => {
    local[RECOVERY_PREFIX] = [];
    await rememberAudio({ ...entry, sessionId: 'old', startedAt: cutoff - 1 });
    await rememberAudio({ ...entry, sessionId: 'other', owner: 'b@example.test', startedAt: 5 });
    await rememberAudio({ ...entry, sessionId: 'live', startedAt: cutoff });
    vi.mocked(audioSessionIds).mockResolvedValue(['old', 'live']);

    expect(await pruneLocalAudio(db, cutoff)).toBe(2);

    expect(vi.mocked(deleteSessionAudio).mock.calls.map(([, id]) => id)).toEqual(['old', 'other']);
    expect(local[RECOVERY_PREFIX]).toEqual([
      { ...entry, sessionId: 'live', startedAt: cutoff, ready: false },
    ]);
  });

  it('removes audio of sessions that have no checkpoint', async () => {
    vi.mocked(audioSessionIds).mockResolvedValue(['dev-gateway', 'one']);
    expect(await pruneLocalAudio(db, 0)).toBe(1);
    expect(deleteSessionAudio).toHaveBeenCalledExactlyOnceWith(db, 'dev-gateway');
    expect(await listRecoveries()).toEqual([]);
    expect(local[RECOVERY_PREFIX]).toEqual([{ ...entry, ready: false }]);
  });

  it('skips a session whose replay holds the recovery lock', async () => {
    vi.mocked(audioSessionIds).mockResolvedValue(['one', 'orphan']);
    vi.stubGlobal('navigator', {
      locks: {
        request: (key: string, ...args: ((lock: object | null) => unknown)[]) =>
          args.at(-1)?.(key === RECOVERY_PREFIX + 'one' ? null : {}),
      },
    });
    expect(await pruneLocalAudio(db, cutoff)).toBe(1);
    expect(deleteSessionAudio).toHaveBeenCalledExactlyOnceWith(db, 'orphan');
    expect(local[RECOVERY_PREFIX]).toEqual([{ ...entry, ready: false }]);
  });
});
