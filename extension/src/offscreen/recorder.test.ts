import { afterEach, describe, expect, it, vi } from 'vitest';

import { startCapture } from './capture.ts';
import { IdbFrameStore } from './frame-store.ts';
import { deleteSessionAudio, openMinutesDb } from './idb.ts';
import { startRecorder } from './recorder.ts';
import { StreamClient } from './stream-client.ts';

vi.mock('./capture.ts');
vi.mock('./idb.ts');

const sessionId = 'current-session';

async function mockRecorder(result = { unacked: 0, endSent: true }) {
  const db = { close: vi.fn() } as unknown as IDBDatabase;
  vi.mocked(openMinutesDb).mockResolvedValue(db);
  vi.mocked(startCapture).mockResolvedValue({
    lanes: { me: true, them: true },
    micError: null,
    attachMic: vi.fn(),
    video: null,
    mixedAudio: {} as MediaStreamTrack,
    nowMs: () => 400,
    setMicInMix: vi.fn(),
    stop: vi.fn(),
  });
  vi.stubGlobal('MediaRecorder', { isTypeSupported: () => false });
  vi.spyOn(StreamClient.prototype, 'start').mockImplementation(() => {});
  const frameWritten = vi.spyOn(StreamClient.prototype, 'frameWritten');
  vi.spyOn(StreamClient.prototype, 'stop').mockResolvedValue(result);
  const onError = vi.fn();
  const recorder = await startRecorder({
    streamId: 'test-stream',
    recordVideo: false,
    videoQuality: 'standard',
    session: {
      open: async () => ({ sessionId, streamUrl: 'ws://localhost:8787' }),
      token: vi.fn(),
    },
    preferredCodec: 'pcm16',
    workletUrl: 'test-worklet',
    events: {
      onTabEnded: vi.fn(),
      onMicLost: vi.fn(),
      onLevels: vi.fn(),
      onLink: vi.fn(),
      onVideo: vi.fn(),
      onVideoQuality: vi.fn(),
      onTranscript: vi.fn(),
      onVideoFragment: vi.fn(),
      onError,
    },
  });
  const [capture] = vi.mocked(startCapture).mock.calls;
  if (!capture) throw new Error('Expected to start capture');
  return { db, recorder, frameWritten, onError, onFrame: capture[0].callbacks.onFrame };
}

async function stopRecorder(result: { unacked: number; endSent: boolean }) {
  const { db, recorder } = await mockRecorder(result);
  return { db, ...(await recorder.stop()) };
}

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('live recorder audio writes', () => {
  const pcm = new Int16Array([0]);

  it('retries an aborted write before persisting the next frame on the same lane', async () => {
    const error = new DOMException('transaction aborted', 'AbortError');
    let rejectFirstWrite: (error: unknown) => void = () => undefined;
    const firstWrite = new Promise<void>((_, reject) => {
      rejectFirstWrite = reject;
    });
    const put = vi
      .spyOn(IdbFrameStore.prototype, 'put')
      .mockResolvedValue(undefined)
      .mockReturnValueOnce(firstWrite);
    const { recorder, frameWritten, onError, onFrame } = await mockRecorder();

    onFrame('me', pcm, 100);
    onFrame('me', pcm, 200);
    onFrame('them', pcm, 100);
    await vi.waitFor(() => expect(frameWritten).toHaveBeenCalledExactlyOnceWith('them', 0));
    expect(put).toHaveBeenCalledTimes(2);
    rejectFirstWrite(error);
    const { drained } = await recorder.stop();
    await expect(drained).resolves.toBe(true);

    expect(put.mock.calls.map(([{ lane, seq, captureMs }]) => [lane, seq, captureMs])).toEqual([
      ['me', 0, 100],
      ['them', 0, 100],
      ['me', 0, 100],
      ['me', 1, 200],
    ]);
    expect(onError).toHaveBeenCalledExactlyOnceWith('audio buffer write retry', error);
    expect(frameWritten.mock.calls).toEqual([
      ['them', 0],
      ['me', 0],
      ['me', 1],
    ]);
  });

  it('preserves the capture timeline and contiguous sequences after a frame is lost', async () => {
    const error = new DOMException('storage full', 'QuotaExceededError');
    const put = vi
      .spyOn(IdbFrameStore.prototype, 'put')
      .mockResolvedValue(undefined)
      .mockRejectedValueOnce(error);
    const { recorder, frameWritten, onError, onFrame } = await mockRecorder();

    onFrame('me', pcm, 100);
    onFrame('me', pcm, 200);
    onFrame('me', pcm, 300);
    const { drained } = await recorder.stop();
    await expect(drained).resolves.toBe(true);

    expect(put.mock.calls.map(([{ seq, captureMs }]) => [seq, captureMs])).toEqual([
      [0, 100],
      [0, 200],
      [1, 300],
    ]);
    expect(onError).toHaveBeenCalledExactlyOnceWith('audio buffer write failed', error);
    expect(frameWritten.mock.calls).toEqual([
      ['me', 0],
      ['me', 1],
    ]);
  });
});

describe('live recorder audio drain', () => {
  it('waits for session audio cleanup before reporting success and closing the database', async () => {
    let finishCleanup = (): void => {};
    const cleanup = new Promise<void>((resolve) => {
      finishCleanup = resolve;
    });
    vi.mocked(deleteSessionAudio).mockReturnValue(cleanup);

    const { db, drained } = await stopRecorder({ unacked: 0, endSent: true });

    expect(deleteSessionAudio).toHaveBeenCalledExactlyOnceWith(db, sessionId);
    expect(db.close).not.toHaveBeenCalled();
    finishCleanup();
    await expect(drained).resolves.toBe(true);
    expect(db.close).toHaveBeenCalledOnce();
  });

  it('rejects the drain when local cleanup fails so the worker can retain recovery', async () => {
    const error = new Error('audio cleanup failed');
    vi.mocked(deleteSessionAudio).mockRejectedValue(error);

    const { db, drained } = await stopRecorder({ unacked: 0, endSent: true });

    await expect(drained).rejects.toBe(error);
    expect(db.close).toHaveBeenCalledOnce();
  });

  it.each([
    { unacked: 1, endSent: true },
    { unacked: 0, endSent: false },
  ])('keeps local audio when upload is incomplete (%j)', async (result) => {
    const { db, drained } = await stopRecorder(result);

    await expect(drained).resolves.toBe(false);
    expect(deleteSessionAudio).not.toHaveBeenCalled();
    expect(db.close).toHaveBeenCalledOnce();
  });
});
