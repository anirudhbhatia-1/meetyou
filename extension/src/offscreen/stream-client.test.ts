import { decodeAudioFrame, type ClientMessage, type Lane } from '@meetyou/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { StreamLink } from '../messages.ts';
import { replayAudio, replayDeadlineMs } from './audio-replay.ts';
import { IdbFrameStore, MemoryFrameStore, type StoredFrame } from './frame-store.ts';
import {
  StreamClient,
  OPUS_FORMAT,
  PCM16_FORMAT,
  SUBPROTOCOL,
  TOKEN_PROTOCOL_PREFIX,
  type SocketLike,
  type Timers,
} from './stream-client.ts';

const LANES: Lane[] = ['me', 'them'];
const CHUNK = 10;

/** Manual timers: tests decide when pending callbacks fire. */
class FakeTimers implements Timers {
  pending = new Map<number, () => void>();
  #next = 1;
  setTimeout(callback: () => void): unknown {
    const id = this.#next++;
    this.pending.set(id, callback);
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.pending.delete(handle as number);
  }
  runPending(): void {
    const due = [...this.pending.entries()];
    this.pending.clear();
    for (const [, cb] of due) cb();
  }
}

/**
 * Gateway double with the real durability rule: frames become durable (and acked) in chunks of
 * 10; a dropped connection loses whatever was received but not yet durable.
 */
class FakeGateway {
  durable: Record<Lane, number[]> = { me: [], them: [] };
  pending: Record<Lane, number[]> = { me: [], them: [] };
  protocols: string[][] = [];
  socket: FakeSocket | null = null;
  autoReady = true;
  /** Text messages received, as `type` or `control:<action>`. */
  received: string[] = [];

  open(protocols: string[]): FakeSocket {
    this.protocols.push(protocols);
    this.socket = new FakeSocket(this);
    const socket = this.socket;
    queueMicrotask(() => socket.onopen?.({} as Event));
    return socket;
  }

  lastDurable(lane: Lane): number {
    return this.durable[lane].at(-1) ?? -1;
  }

  receiveText(socket: FakeSocket, text: string): void {
    const msg = JSON.parse(text) as ClientMessage;
    this.received.push(msg.type === 'control' ? `control:${msg.action}` : msg.type);
    if (msg.type === 'hello' && this.autoReady) {
      socket.reply({
        type: 'ready',
        sessionId: msg.sessionId,
        acceptedFormat: msg.format,
        durableUpTo: { me: this.lastDurable('me'), them: this.lastDurable('them') },
      });
    }
  }

  receiveBinary(socket: FakeSocket, bytes: Uint8Array): void {
    const frame = decodeAudioFrame(bytes);
    const expected = Math.max(this.lastDurable(frame.lane), this.pending[frame.lane].at(-1) ?? -1);
    if (frame.seq <= expected) return; // duplicate
    expect(frame.seq).toBe(expected + 1); // no gaps
    this.pending[frame.lane].push(frame.seq);
    if (this.pending[frame.lane].length === CHUNK) this.flush(socket, frame.lane);
  }

  flush(socket: FakeSocket, lane: Lane): void {
    if (this.pending[lane].length === 0) return;
    this.durable[lane].push(...this.pending[lane]);
    this.pending[lane] = [];
    socket.reply({ type: 'ack', lane, upToSeq: this.lastDurable(lane) });
  }

  drop(): void {
    const socket = this.socket;
    this.socket = null;
    this.pending = { me: [], them: [] };
    socket?.onclose?.({} as CloseEvent);
  }
}

class FakeSocket implements SocketLike {
  binaryType: BinaryType = 'blob';
  bufferedAmount = 0;
  readyState = 1;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readonly #gateway: FakeGateway;

  constructor(gateway: FakeGateway) {
    this.#gateway = gateway;
  }

  send(data: string | Uint8Array<ArrayBuffer>): void {
    if (this.#gateway.socket !== this) return;
    if (typeof data === 'string') this.#gateway.receiveText(this, data);
    else this.#gateway.receiveBinary(this, data);
  }

  close(): void {
    if (this.#gateway.socket === this) {
      this.#gateway.socket = null;
      this.#gateway.pending = { me: [], them: [] };
    }
  }

  reply(message: unknown): void {
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent));
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

function setup() {
  const store = new MemoryFrameStore();
  const gateway = new FakeGateway();
  const timers = new FakeTimers();
  const links: StreamLink[] = [];
  let tokens = 0;
  const client = new StreamClient({
    sessionId: 's1',
    streamUrl: 'ws://localhost:8787/v1/stream',
    getToken: () => Promise.resolve(`t${tokens++}`),
    store,
    openSocket: (_url, protocols) => gateway.open(protocols),
    onLink: (link) => links.push(link),
    onServerMessage: () => undefined,
    timers,
    random: () => 0.5,
  });
  const next: Record<Lane, number> = { me: 0, them: 0 };
  const write = async (count: number) => {
    for (let i = 0; i < count; i++) {
      for (const lane of LANES) {
        const seq = next[lane]++;
        await store.put({ lane, seq, captureMs: seq * 100, payload: new Uint8Array(4) });
        client.frameWritten(lane, seq);
      }
    }
    await settle();
  };
  return { store, gateway, timers, links, client, write };
}

describe('StreamClient', () => {
  it('sends the token as a subprotocol and asks for a fresh one per connection', async () => {
    const { gateway, timers, client } = setup();
    client.start();
    await settle();
    gateway.drop();
    timers.runPending();
    await settle();
    expect(gateway.protocols).toEqual([
      [SUBPROTOCOL, `${TOKEN_PROTOCOL_PREFIX}t0`],
      [SUBPROTOCOL, `${TOKEN_PROTOCOL_PREFIX}t1`],
    ]);
  });

  it('loses no frames across a network drop and prunes the buffer on ack', async () => {
    const { store, gateway, timers, links, client, write } = setup();
    client.start();
    await settle();
    expect(links.at(-1)).toBe('online');

    await write(25); // durable 0..19, 20..24 only received
    expect(gateway.lastDurable('me')).toBe(19);
    expect(client.acked).toEqual({ me: 19, them: 19 });

    gateway.drop(); // 20..24 are lost on the gateway side
    expect(links.at(-1)).toBe('reconnecting');
    await write(25); // 25..49 recorded while offline
    expect(await store.count()).toBe(60); // 20..49 per lane still buffered

    timers.runPending(); // reconnect
    await settle();
    expect(links.at(-1)).toBe('online');
    for (const lane of LANES) {
      gateway.flush(gateway.socket as FakeSocket, lane);
    }
    await settle();

    for (const lane of LANES) {
      expect(gateway.durable[lane]).toEqual(Array.from({ length: 50 }, (_, i) => i));
    }
    expect(client.acked).toEqual({ me: 49, them: 49 });
    expect(await store.count()).toBe(0);

    const { unacked } = await client.stop(5000, 0);
    expect(unacked).toBe(0);
    expect(links.at(-1)).toBe('off');
  });

  it('reports unsent audio as backlog, which holds back video uploads', async () => {
    const { gateway, timers, client, write } = setup();
    client.start();
    await settle();
    await write(3);
    expect(client.backlogMs()).toBe(0);
    gateway.drop();
    await write(60); // 6 s recorded while offline
    expect(client.backlogMs()).toBe(6000);
    timers.runPending();
    await settle();
    expect(client.backlogMs()).toBe(0);
  });

  it('sends capture events, queued while offline (video part timing, ADR-0011 §3.4)', async () => {
    const { gateway, timers, client } = setup();
    client.start();
    await settle();
    const part = {
      type: 'video.part_started',
      sessionId: 's1',
      partId: 'vp_01J00000000000000000000PRT',
      source: 'tab',
      mimeType: 'video/mp4',
      width: 1280,
      height: 720,
      fps: 15,
      at: 0,
    } as const;
    client.event(part);
    expect(gateway.received.filter((m) => m === 'event')).toHaveLength(1);
    gateway.drop();
    client.event({ ...part, at: 5000 });
    expect(gateway.received.filter((m) => m === 'event')).toHaveLength(1);
    const [reconnect] = [...timers.pending.entries()];
    if (reconnect !== undefined) {
      timers.pending.delete(reconnect[0]);
      reconnect[1]();
    }
    await settle();
    expect(gateway.received.filter((m) => m === 'event')).toHaveLength(2);
  });

  it('keeps reconnecting after Stop while offline and delivers the buffered audio', async () => {
    const { store, gateway, timers, client, write } = setup();
    client.start();
    await settle();
    await write(5);
    gateway.drop(); // network lost; a reconnect timer is pending
    await write(20); // recorded while offline
    client.control('pause', 2000); // sent once the link is back (ARCHITECTURE §5.5)

    const stopped = client.stop(2500, 600_000);
    await settle();
    const [reconnect] = [...timers.pending.entries()];
    if (reconnect !== undefined) {
      timers.pending.delete(reconnect[0]);
      reconnect[1]();
    }
    await settle();
    expect(gateway.received).toContain('control:pause');
    expect(gateway.received).toContain('control:end');
    for (const lane of LANES) gateway.flush(gateway.socket as FakeSocket, lane);
    await settle();

    expect((await stopped).unacked).toBe(0);
    for (const lane of LANES) {
      expect(gateway.durable[lane]).toEqual(Array.from({ length: 25 }, (_, i) => i));
    }
    expect(await store.count()).toBe(0);
  });

  it('sends end even when everything is already acknowledged (stopped while paused)', async () => {
    const { gateway, client, write } = setup();
    client.start();
    await settle();
    await write(10); // one full chunk: durable and acked on both lanes
    expect(client.acked).toEqual({ me: 9, them: 9 });
    const stopped = client.stop(1000, 5000);
    await settle();
    expect(gateway.received).toContain('control:end');
    expect((await stopped).unacked).toBe(0);
  });

  it('keeps unacknowledged frames when the stream ends without acks', async () => {
    const { store, gateway, timers, client, write } = setup();
    client.start();
    await settle();
    await write(5);
    gateway.drop();
    const stopped = client.stop(500, 0);
    await settle();
    timers.runPending(); // reconnect attempt and the stop timeout
    await settle();
    expect((await stopped).unacked).toBe(10);
    expect(await store.count()).toBe(10);
  });

  it('resumes pumping when a new socket becomes ready during a buffer read', async () => {
    const { store, gateway, timers, client } = setup();
    const frame = { lane: 'me', seq: 0, captureMs: 0, payload: new Uint8Array(4) } as const;
    let finishRead: (frames: StoredFrame[]) => void = () => undefined;
    vi.spyOn(store, 'after').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = resolve;
        }),
    );
    await store.put(frame);
    client.frameWritten('me', frame.seq);
    client.start();
    await settle();
    gateway.drop();
    timers.runPending();
    await settle();
    expect(gateway.pending.me).toEqual([]);
    finishRead([frame]);
    await settle();
    expect(gateway.pending.me).toEqual([0]);
  });

  it('sends end after ready wakes a stop with no stored frames', async () => {
    const { gateway, client } = setup();
    client.start();
    const stopped = client.stop(0);
    await expect(stopped).resolves.toEqual({ endSent: true, unacked: 0 });
    expect(gateway.received).toEqual(['hello', 'control:end']);
  });

  it('does not count a closing socket as having sent end', async () => {
    const { gateway, timers, client } = setup();
    client.start();
    await settle();
    (gateway.socket as FakeSocket).readyState = 2;
    const stopped = client.stop(0, 0);
    await settle();
    timers.runPending();
    await expect(stopped).resolves.toEqual({ endSent: false, unacked: 0 });
    expect(gateway.received).toEqual(['hello']);
  });

  it.each([
    { sessionId: 'wrong-session', acceptedFormat: PCM16_FORMAT, durableUpTo: { me: 1, them: 1 } },
    { sessionId: 's1', acceptedFormat: OPUS_FORMAT, durableUpTo: { me: 1, them: 1 } },
    { sessionId: 's1', acceptedFormat: PCM16_FORMAT, durableUpTo: { me: 2, them: 1 } },
  ])('keeps buffered audio and retries after a mismatched ready (%j)', async (ready) => {
    const { store, gateway, timers, links, client, write } = setup();
    gateway.autoReady = false;
    await write(2);
    client.start();
    await settle();

    gateway.socket?.reply({ type: 'ready', ...ready });
    await settle();
    expect(links.at(-1)).toBe('reconnecting');
    expect(client.acked).toEqual({ me: -1, them: -1 });
    expect(await store.count()).toBe(4);

    gateway.autoReady = true;
    timers.runPending();
    await settle();
    expect(gateway.pending).toEqual({ me: [0, 1], them: [0, 1] });
  });

  it('ignores pre-ready, out-of-range and late acknowledgments and duplicate ready', async () => {
    const { store, gateway, client, write } = setup();
    gateway.autoReady = false;
    await write(2);
    client.start();
    await settle();
    const socket = gateway.socket as FakeSocket;
    socket.reply({ type: 'ack', lane: 'me', upToSeq: 0 });
    await settle();
    expect(await store.count()).toBe(4);

    const ready = {
      type: 'ready',
      sessionId: 's1',
      acceptedFormat: PCM16_FORMAT,
      durableUpTo: { me: -1, them: -1 },
    };
    socket.reply(ready);
    await settle();
    const sent = vi.spyOn(gateway, 'receiveBinary');
    socket.reply(ready);
    socket.reply({ type: 'ack', lane: 'me', upToSeq: 2 });
    await settle();
    expect(sent).not.toHaveBeenCalled();
    expect(await store.count()).toBe(4);

    gateway.flush(socket, 'me');
    socket.reply({ type: 'ack', lane: 'me', upToSeq: 0 });
    socket.reply({ type: 'ack', lane: 'me', upToSeq: 1 });
    await settle();
    expect(client.acked).toEqual({ me: 1, them: -1 });
    expect(await store.count()).toBe(2);
  });

  it('recovers a failed buffer read during stop without waiting for another frame', async () => {
    const { store, gateway, timers, links, client, write } = setup();
    await write(2);
    vi.spyOn(store, 'after').mockRejectedValueOnce(new Error('read failed'));
    client.start();
    await settle();
    expect(links.at(-1)).toBe('reconnecting');
    expect(await store.count()).toBe(4);

    timers.runPending();
    const stopped = client.stop(200);
    await settle();
    expect(gateway.received).toContain('control:end');
    for (const lane of LANES) gateway.flush(gateway.socket as FakeSocket, lane);
    await expect(stopped).resolves.toEqual({ unacked: 0, endSent: true });
  });

  it.each(['throwing', 'closing'])(
    'retries audio after a %s socket interrupts a batch',
    async (mode) => {
      const { store, gateway, timers, links, client, write } = setup();
      await write(2);
      client.start();
      // The first store read yields after ready, leaving time for a state change before binary send.
      const originalAfter = store.after.bind(store);
      vi.spyOn(store, 'after').mockImplementationOnce(async (lane, afterSeq, limit) => {
        const socket = gateway.socket as FakeSocket;
        if (mode === 'closing') socket.readyState = 2;
        else
          vi.spyOn(socket, 'send').mockImplementationOnce(() => {
            throw new Error('send failed');
          });
        return originalAfter(lane, afterSeq, limit);
      });
      await settle();
      expect(links.at(-1)).toBe('reconnecting');
      expect(client.backlogMs()).toBe(200);
      expect(await store.count()).toBe(4);

      timers.runPending();
      await settle();
      expect(gateway.pending).toEqual({ me: [0, 1], them: [0, 1] });
      expect(client.backlogMs()).toBe(0);
    },
  );
});

describe('replayAudio', () => {
  it.each([1, 3])(
    'replays only beyond the durable position (%i) and ends the session',
    async (me) => {
      const gateway = new FakeGateway();
      gateway.durable.me = Array.from({ length: me + 1 }, (_, seq) => seq);
      const store = new MemoryFrameStore();
      await store.put({ lane: 'me', seq: 2, captureMs: 200, payload: new Uint8Array(4) });
      await store.put({ lane: 'them', seq: 0, captureMs: 0, payload: new Uint8Array(4) });
      vi.stubGlobal('WebSocket', function openReplaySocket(_url: string, protocols: string[]) {
        return gateway.open(protocols);
      });
      vi.spyOn(IdbFrameStore.prototype, 'highestSeq').mockImplementation((lane) =>
        Promise.resolve(lane === 'me' ? 2 : 0),
      );
      vi.spyOn(IdbFrameStore.prototype, 'after').mockImplementation(store.after.bind(store));
      vi.spyOn(IdbFrameStore.prototype, 'prune').mockImplementation(store.prune.bind(store));
      vi.spyOn(IdbFrameStore.prototype, 'count').mockImplementation(store.count.bind(store));
      try {
        const replayed = replayAudio({} as IDBDatabase, {
          sessionId: 's1',
          codec: 'opus',
          streamUrl: 'ws://localhost:8787/v1/stream',
          getToken: () => Promise.resolve('replay-token'),
        });
        await settle();
        expect(gateway.received).toEqual(['hello', 'control:end']);
        expect(gateway.pending).toEqual({ me: me < 2 ? [2] : [], them: [0] });
        expect(await store.count()).toBe(me < 2 ? 2 : 1);
        for (const lane of LANES) gateway.flush(gateway.socket as FakeSocket, lane);
        await expect(replayed).resolves.toBe(true);
        expect(await store.count()).toBe(0);
      } finally {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
      }
    },
  );

  it('ends at the recorded audio and allows a backlog-sized deadline', async () => {
    const gateway = new FakeGateway();
    const store = new MemoryFrameStore();
    const frames = 36_000;
    await store.put({ lane: 'me', seq: 7, captureMs: 700, payload: new Uint8Array(4) });
    await store.put({
      lane: 'them',
      seq: 35_999,
      captureMs: 3_599_900,
      payload: new Uint8Array(4),
    });
    vi.stubGlobal('WebSocket', function openReplaySocket(_url: string, protocols: string[]) {
      return gateway.open(protocols);
    });
    vi.spyOn(IdbFrameStore.prototype, 'highestSeq').mockImplementation((lane) =>
      Promise.resolve(lane === 'me' ? 7 : 35_999),
    );
    vi.spyOn(IdbFrameStore.prototype, 'after').mockImplementation(store.after.bind(store));
    vi.spyOn(IdbFrameStore.prototype, 'prune').mockImplementation(store.prune.bind(store));
    vi.spyOn(IdbFrameStore.prototype, 'count').mockResolvedValue(frames);
    const stop = vi
      .spyOn(StreamClient.prototype, 'stop')
      .mockResolvedValue({ endSent: true, unacked: 0 });
    try {
      await replayAudio({} as IDBDatabase, {
        sessionId: 's1',
        codec: 'pcm16',
        streamUrl: 'ws://localhost:8787/v1/stream',
        getToken: () => Promise.resolve('replay-token'),
      });
      expect(stop).toHaveBeenCalledExactlyOnceWith(3_600_000, replayDeadlineMs(frames));
      expect(replayDeadlineMs(frames)).toBeGreaterThan(5 * 60_000);
      expect(replayDeadlineMs(10)).toBeLessThan(15_000);
      expect(replayDeadlineMs(10_000_000)).toBe(10 * 60_000);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
});
