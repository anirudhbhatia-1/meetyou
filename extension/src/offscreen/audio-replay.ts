import type { Lane } from '../messages.ts';
import { IdbFrameStore } from './frame-store.ts';
import { OPUS_FORMAT, PCM16_FORMAT, StreamClient } from './stream-client.ts';

/** Replay time allowed per buffered frame (100 ms of audio): a 1 Mbit/s uplink keeps up with PCM. */
const REPLAY_MS_PER_FRAME = 10;
const REPLAY_MIN_MS = 10_000;
/** The live drain's limit (recorder.ts DRAIN_TIMEOUT_MS), not imported to keep the panel bundle small. */
const REPLAY_MAX_MS = 10 * 60_000;

/**
 * An hour of backlog is ~72,000 frames: StreamClient's 10 s default would fail every attempt on a
 * slow uplink although each one made progress. Capped like the live drain (FR-CAP-07).
 */
export function replayDeadlineMs(frames: number): number {
  return Math.min(REPLAY_MAX_MS, REPLAY_MIN_MS + frames * REPLAY_MS_PER_FRAME);
}

export async function replayAudio(
  db: IDBDatabase,
  options: {
    sessionId: string;
    codec: 'opus' | 'pcm16';
    streamUrl: string;
    getToken: () => Promise<string>;
  },
): Promise<boolean> {
  const store = new IdbFrameStore(db, options.sessionId);
  const format = options.codec === 'opus' ? OPUS_FORMAT : PCM16_FORMAT;
  const [me, them, frames] = await Promise.all([
    store.highestSeq('me'),
    store.highestSeq('them'),
    store.count(),
  ]);
  // `end` carries when the recorded audio ended, not when the replay runs. Without local frames
  // the gateway's own audio decides (it never takes an end later than now).
  const at = Math.max(
    await audioEndMs(store, 'me', me, format.frameMs),
    await audioEndMs(store, 'them', them, format.frameMs),
  );
  const client = new StreamClient({
    sessionId: options.sessionId,
    streamUrl: options.streamUrl,
    getToken: options.getToken,
    format,
    replay: true,
    store,
    openSocket: (url, protocols) => new WebSocket(url, protocols),
    onLink: () => undefined,
    onServerMessage: () => undefined,
    onError: (context) => console.warn('offscreen replay:', context),
  });
  client.frameWritten('me', me);
  client.frameWritten('them', them);
  client.start();
  const { endSent, unacked } = await client.stop(at, replayDeadlineMs(frames));
  return endSent && unacked === 0;
}

async function audioEndMs(store: IdbFrameStore, lane: Lane, seq: number, frameMs: number) {
  if (seq < 0) return 0;
  const [frame] = await store.after(lane, seq - 1, 1);
  return frame === undefined ? 0 : frame.captureMs + frameMs;
}
