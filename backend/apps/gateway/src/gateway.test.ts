import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { encodeAudioFrame, packOpusFrame, ServerMessage, type Lane } from '@meetyou/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { LocalChunkStore, MemoryChunkStore, type ChunkStore } from './chunk-store.ts';
import { LaneChunker } from './lane-chunker.ts';
import { createGateway, SUBPROTOCOL, tokenFromProtocols, type Gateway } from './server.ts';
import { NO_MARKS_MIN_SEGMENTS } from './session.ts';
import { checkLane } from './session-check.ts';
import { EchoDetector, echoThreshold, echoTokens, wordSimilarity } from './echo.ts';
import {
  calendarKeyterms,
  DEEPGRAM_CAPABILITIES,
  deepgramStreamUrl,
  keytermsWithinBudget,
  MAX_KEYTERM_PEOPLE,
  nameKeyterms,
  sessionKeyterms,
} from '@meetyou/providers';
import { clusterId, splitBySpeaker } from './speakers.ts';
import type { SttInput, SttProvider, SttResult } from '@meetyou/providers';
import { StreamTimeline } from './timeline.ts';
import { DevTokenIssuer } from './tokens.ts';

const PCM = new Uint8Array(3200);

function frame(lane: Lane, seq: number) {
  return { lane, seq, captureMs: seq * 100, payload: PCM };
}

describe('LaneChunker', () => {
  it('chunks in order, ignores duplicates and reports gaps', () => {
    const c = new LaneChunker(-1, 3);
    expect(c.accept(frame('me', 0), 100)).toBe('accepted');
    expect(c.accept(frame('me', 0), 100)).toBe('duplicate');
    expect(c.accept(frame('me', 2), 100)).toBe('gap');
    c.accept(frame('me', 1), 100);
    expect(c.take()).toBeNull();
    c.accept(frame('me', 2), 100);
    const chunk = c.take();
    expect(chunk?.frames.map((f) => f.seq)).toEqual([0, 1, 2]);
    expect(chunk?.payloads.map((p) => p.byteLength)).toEqual([3200, 3200, 3200]);
    expect(chunk?.frames[0]?.durationMs).toBe(100);
  });

  it('drops pending frames on disconnect and resumes after the durable seq', () => {
    const c = new LaneChunker(-1, 3);
    for (const seq of [0, 1, 2, 3]) c.accept(frame('me', seq), 100);
    c.take();
    c.committed(2);
    c.dropPending();
    expect(c.durableUpTo).toBe(2);
    expect(c.take(true)).toBeNull();
    expect(c.accept(frame('me', 3), 100)).toBe('accepted');
  });
});

describe('StreamTimeline', () => {
  it('maps provider time to the session clock across a pause', () => {
    const t = new StreamTimeline();
    for (const ms of [0, 100, 200]) t.sent(ms, 100);
    for (const ms of [5000, 5100]) t.sent(ms, 100); // resumed after a pause
    expect(t.toSessionMs(150)).toBe(150);
    expect(t.toSessionMs(300, 'end')).toBe(300);
    expect(t.toSessionMs(300)).toBe(5000);
    expect(t.toSessionMs(450)).toBe(5150);
    expect(t.toSessionRange(150, 450)).toEqual({ startMs: 150, endMs: 5150 });
    expect(t.toSessionRange(300, 300)).toEqual({ startMs: 5000, endMs: 5000 });
  });
});

describe('DevTokenIssuer', () => {
  it('issues single-use tokens that expire', () => {
    let now = 0;
    const tokens = new DevTokenIssuer(() => now);
    const a = tokens.issue('s1');
    expect(tokens.consume(a)).toBe('s1');
    expect(tokens.consume(a)).toBeNull();
    const b = tokens.issue('s1');
    now = 11 * 60 * 1000;
    expect(tokens.consume(b)).toBeNull();
  });

  it('reads the token from the subprotocol header', () => {
    expect(tokenFromProtocols('minutes.v1, token.abc')).toBe('abc');
    expect(tokenFromProtocols('token.abc')).toBeNull();
    expect(tokenFromProtocols(undefined)).toBeNull();
  });
});

describe('LocalChunkStore', () => {
  it('recovers durableUpTo from manifests after a restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gateway-'));
    try {
      const store = new LocalChunkStore(dir);
      await store.put({
        workspaceId: 'dev',
        meetingId: 'ses_1',
        lane: 'them',
        frames: [
          { seq: 0, captureMs: 0, durationMs: 100 },
          { seq: 1, captureMs: 100, durationMs: 100 },
        ],
        audio: new Uint8Array(6400),
        codec: 'pcm16',
      });
      const reopened = new LocalChunkStore(dir);
      expect(await reopened.durableUpTo('dev', 'ses_1')).toEqual({ me: -1, them: 1 });
      await expect(reopened.durableUpTo('dev', '../etc')).rejects.toThrow('invalid storage id');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

// ---------- end to end over a real socket ----------

class FakeStt implements SttProvider {
  readonly name = 'fake';
  readonly capabilities = DEEPGRAM_CAPABILITIES;
  readonly usdPerMinute = 0.01;
  frames = 0;
  inputs: SttInput[] = [];
  firstBytes: Uint8Array[] = [];
  open(input: SttInput, handlers: { onResult(result: SttResult): void }) {
    this.inputs.push(input);
    return Promise.resolve({
      send: (bytes: Uint8Array) => {
        if (this.firstBytes.length < 2) this.firstBytes.push(bytes);
        this.frames += 1;
        if (this.frames === 10) {
          handlers.onResult({ final: true, text: 'haan theek hai', startMs: 200, endMs: 900 });
        }
      },
      close: () => Promise.resolve(),
    });
  }
}

let gateway: Gateway | null = null;

afterEach(async () => {
  await gateway?.close();
  gateway = null;
});

async function start(store: ChunkStore, stt: SttProvider | null) {
  gateway = createGateway({ store, stt, devEndpoints: true });
  await new Promise<void>((resolve) => gateway?.server.listen(0, '127.0.0.1', resolve));
  const { port } = gateway.server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

async function post(url: string): Promise<Record<string, string>> {
  const res = await fetch(url, { method: 'POST' });
  return (await res.json()) as Record<string, string>;
}

class Client {
  readonly messages: ServerMessage[] = [];
  readonly socket: WebSocket;
  readonly opened: Promise<void>;
  readonly closed: Promise<number>;

  constructor(url: string, token: string) {
    this.socket = new WebSocket(url, [SUBPROTOCOL, `token.${token}`]);
    this.socket.on('message', (data) =>
      this.messages.push(ServerMessage.parse(JSON.parse(String(data)))),
    );
    this.opened = new Promise((resolve, reject) => {
      this.socket.once('open', () => resolve());
      this.socket.once('error', reject);
    });
    this.closed = new Promise((resolve) => this.socket.once('close', (code) => resolve(code)));
  }

  hello(
    sessionId: string,
    resumeFrom = { me: -1, them: -1 },
    codec: 'pcm16' | 'opus' = 'pcm16',
  ): void {
    this.socket.send(
      JSON.stringify({
        type: 'hello',
        protocolVersion: 1,
        sessionId,
        resumeFrom,
        format: { codec, sampleRate: 16000, channels: 1, frameMs: 100 },
      }),
    );
  }

  sendFrames(lane: Lane, from: number, to: number): void {
    for (let seq = from; seq <= to; seq++) this.socket.send(encodeAudioFrame(frame(lane, seq)));
  }

  async until(predicate: (m: ServerMessage[]) => boolean): Promise<void> {
    for (let i = 0; i < 200 && !predicate(this.messages); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(predicate(this.messages)).toBe(true);
  }
}

function lastAck(messages: ServerMessage[], lane: Lane): number {
  return messages.reduce((n, m) => (m.type === 'ack' && m.lane === lane ? m.upToSeq : n), -1);
}

describe('gateway end to end', () => {
  it('rejects a connection without a valid token', async () => {
    const base = await start(new MemoryChunkStore(), null);
    const client = new Client(base.replace('http', 'ws') + '/v1/stream', 'nope');
    await expect(client.opened).rejects.toThrow('401');
  });

  it('acks only durable chunks, resumes after a drop, and forwards each frame to STT once', async () => {
    const store = new MemoryChunkStore();
    const stt = new FakeStt();
    const base = await start(store, stt);
    const { sessionId, streamUrl } = await post(`${base}/v1/dev/sessions`);
    expect(sessionId).toMatch(/^ses_/);
    const token = async () =>
      (await post(`${base}/v1/dev/sessions/${sessionId}/stream-token`)).streamToken ?? '';

    const first = new Client(streamUrl ?? '', await token());
    await first.opened;
    first.hello(sessionId ?? '');
    await first.until((m) => m.some((x) => x.type === 'ready'));
    first.sendFrames('them', 0, 149);
    await first.until((m) => lastAck(m, 'them') === 99);
    await first.until((m) => m.some((x) => x.type === 'transcript.segment'));
    const segment = first.messages.find((m) => m.type === 'transcript.segment');
    expect(segment?.type === 'transcript.segment' && segment.segment).toMatchObject({
      lane: 'them',
      startMs: 200,
      endMs: 900,
      source: 'live',
    });
    first.socket.terminate(); // 100..149 were only pending: lost on the gateway side
    await first.closed;

    const second = new Client(streamUrl ?? '', await token());
    await second.opened;
    second.hello(sessionId ?? '', { me: -1, them: 99 });
    await second.until((m) => m.some((x) => x.type === 'ready'));
    const ready = second.messages.find((m) => m.type === 'ready');
    expect(ready?.type === 'ready' && ready.durableUpTo).toEqual({ me: -1, them: 99 });
    second.sendFrames('them', 100, 159);
    second.socket.send(JSON.stringify({ type: 'control', action: 'end', at: 16000 }));
    await second.until((m) => lastAck(m, 'them') === 159);
    expect(await second.closed).toBe(1000);

    const seqs = store.chunks.flatMap((c) => c.frames.map((f) => f.seq));
    expect(seqs).toEqual(Array.from({ length: 160 }, (_, i) => i));
    expect(stt.frames).toBe(160);
    expect(stt.inputs).toEqual(['pcm16']);

    const usage = store.usage.get(sessionId ?? '');
    expect(usage).toMatchObject({
      codec: 'pcm16',
      connections: 2,
      audioMs: { me: 0, them: 16_000 },
      stt: { provider: 'fake', audioMs: { me: 0, them: 16_000 }, streamsOpened: 1 },
      estimatedCostUsd: 0.0027,
    });
  });

  it('stores final segments even when no client is attached (§8.1 step 5)', async () => {
    const store = new MemoryChunkStore();
    let emit: ((result: SttResult) => void) | null = null;
    const stt: SttProvider = {
      name: 'manual',
      capabilities: DEEPGRAM_CAPABILITIES,
      usdPerMinute: null,
      open(_input, handlers) {
        emit = (result) => handlers.onResult(result);
        return Promise.resolve({ send: () => undefined, close: () => Promise.resolve() });
      },
    };
    const base = await start(store, stt);
    const { sessionId, streamUrl } = await post(`${base}/v1/dev/sessions`);
    const { streamToken } = await post(`${base}/v1/dev/sessions/${sessionId}/stream-token`);
    const client = new Client(streamUrl ?? '', streamToken ?? '');
    await client.opened;
    client.hello(sessionId ?? '');
    await client.until((m) => m.some((x) => x.type === 'ready'));
    client.sendFrames('them', 0, 4);
    for (let i = 0; i < 100 && emit === null; i++) await new Promise((r) => setTimeout(r, 10));
    client.socket.terminate();
    await client.closed;
    await new Promise((r) => setTimeout(r, 20));

    // The provider's final arrives after the client went away (a late result, or a dropped tab).
    (emit as ((result: SttResult) => void) | null)?.({
      final: true,
      text: 'haan theek hai',
      startMs: 100,
      endMs: 400,
    });
    for (let i = 0; i < 100 && store.segments.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(gateway?.sessions.get(sessionId ?? '')?.connected).toBe(false);
    expect(store.segments).toHaveLength(1);
    expect(store.segments[0]).toMatchObject({
      meetingId: sessionId,
      lane: 'them',
      text: 'haan theek hai',
      rawText: 'haan theek hai',
    });
  });

  it('stores the finals of one utterance as one line, shown live until the pause', async () => {
    const store = new MemoryChunkStore();
    let handlers: Parameters<SttProvider['open']>[1] | null = null;
    const stt: SttProvider = {
      name: 'manual',
      capabilities: DEEPGRAM_CAPABILITIES,
      usdPerMinute: null,
      open(_input, h) {
        handlers = h;
        return Promise.resolve({ send: () => undefined, close: () => Promise.resolve() });
      },
    };
    const base = await start(store, stt);
    const { sessionId, streamUrl } = await post(`${base}/v1/dev/sessions`);
    const { streamToken } = await post(`${base}/v1/dev/sessions/${sessionId}/stream-token`);
    const client = new Client(streamUrl ?? '', streamToken ?? '');
    await client.opened;
    client.hello(sessionId ?? '');
    await client.until((m) => m.some((x) => x.type === 'ready'));
    client.sendFrames('them', 0, 4);
    for (let i = 0; i < 100 && handlers === null; i++) await new Promise((r) => setTimeout(r, 10));
    const h = handlers as Parameters<SttProvider['open']>[1] | null;
    if (h === null) throw new Error('provider never opened');

    h.onResult({ final: true, speechFinal: false, text: 'kal ka', startMs: 100, endMs: 600 });
    await client.until((m) =>
      m.some((x) => x.type === 'transcript.interim' && x.text === 'kal ka'),
    );
    h.onResult({ final: false, text: 'release', startMs: 700, endMs: 900 });
    await client.until((m) =>
      m.some((x) => x.type === 'transcript.interim' && x.text === 'kal ka release'),
    );
    h.onResult({
      final: true,
      speechFinal: false,
      text: 'release Friday hai',
      startMs: 700,
      endMs: 1_500,
    });
    expect(store.segments).toHaveLength(0);
    h.onUtteranceEnd?.();
    for (let i = 0; i < 100 && store.segments.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(store.segments.map((s) => [s.text, s.startMs, s.endMs])).toEqual([
      ['kal ka release Friday hai', 100, 1_500],
    ]);
    // speech_final alone does not end a line (300 ms pauses split sentences); UtteranceEnd does.
    h.onResult({ final: true, speechFinal: true, text: 'theek hai', startMs: 2_000, endMs: 2_600 });
    await new Promise((r) => setTimeout(r, 30));
    expect(store.segments).toHaveLength(1);
    h.onUtteranceEnd?.();
    for (let i = 0; i < 100 && store.segments.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(store.segments.map((s) => s.text)).toEqual(['kal ka release Friday hai', 'theek hai']);
    client.socket.terminate();
    await client.closed;
  });

  it('logs a likely Meet DOM change when many remote lines arrive with no speaking mark', async () => {
    const store = new MemoryChunkStore();
    let handlers: Parameters<SttProvider['open']>[1] | null = null;
    const stt: SttProvider = {
      name: 'manual',
      capabilities: DEEPGRAM_CAPABILITIES,
      usdPerMinute: null,
      open(_input, h) {
        handlers = h;
        return Promise.resolve({ send: () => undefined, close: () => Promise.resolve() });
      },
    };
    const base = await start(store, stt);
    const { sessionId, streamUrl } = await post(`${base}/v1/dev/sessions`);
    const { streamToken } = await post(`${base}/v1/dev/sessions/${sessionId}/stream-token`);
    const client = new Client(streamUrl ?? '', streamToken ?? '');
    await client.opened;
    client.hello(sessionId ?? '');
    await client.until((m) => m.some((x) => x.type === 'ready'));
    client.sendFrames('them', 0, 4);
    for (let i = 0; i < 100 && handlers === null; i++) await new Promise((r) => setTimeout(r, 10));
    const h = handlers as Parameters<SttProvider['open']>[1] | null;
    if (h === null) throw new Error('provider never opened');
    for (let i = 0; i < NO_MARKS_MIN_SEGMENTS; i++) {
      h.onResult({ final: true, text: `line ${i}`, startMs: i * 1_000, endMs: i * 1_000 + 500 });
    }
    await client.until(
      (m) => m.filter((x) => x.type === 'transcript.segment').length === NO_MARKS_MIN_SEGMENTS,
    );
    const logged = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    client.socket.send(JSON.stringify({ type: 'control', action: 'end', at: 30_000 }));
    await client.closed;
    const lines = logged.mock.calls.map(
      ([line]) => JSON.parse(String(line)) as Record<string, unknown>,
    );
    logged.mockRestore();
    expect(lines.find((line) => line.message === 'speakers.no_marks')).toMatchObject({
      remoteSegmentCount: NO_MARKS_MIN_SEGMENTS,
    });
    // No participant name reached the gateway either: the roster is missing too.
    expect(lines.find((line) => line.message === 'speakers.no_participants')).toMatchObject({
      remoteSegmentCount: NO_MARKS_MIN_SEGMENTS,
    });
    expect(lines.find((line) => line.message === 'stream.ended')).toMatchObject({
      speakerMarkCount: 0,
    });
  });

  it('stores Opus as Ogg files and streams Ogg (headers first) to STT without decoding', async () => {
    const store = new MemoryChunkStore();
    const stt = new FakeStt();
    const base = await start(store, stt);
    const { sessionId, streamUrl } = await post(`${base}/v1/dev/sessions`);
    const { streamToken } = await post(`${base}/v1/dev/sessions/${sessionId}/stream-token`);
    const client = new Client(streamUrl ?? '', streamToken ?? '');
    await client.opened;
    client.hello(sessionId ?? '', { me: -1, them: -1 }, 'opus');
    await client.until((m) => m.some((x) => x.type === 'ready'));
    const ready = client.messages.find((m) => m.type === 'ready');
    expect(ready?.type === 'ready' && ready.acceptedFormat.codec).toBe('opus');

    const packet = new Uint8Array(60).fill(9);
    for (let seq = 0; seq < 3; seq++) {
      const payload = packOpusFrame([packet, packet, packet, packet, packet]);
      client.socket.send(encodeAudioFrame({ lane: 'me', seq, captureMs: seq * 100, payload }));
    }
    client.socket.send(JSON.stringify({ type: 'control', action: 'end', at: 300 }));
    await client.until((m) => lastAck(m, 'me') === 2);

    const [chunk] = store.chunks;
    expect(chunk?.codec).toBe('opus');
    expect(Buffer.from(chunk?.audio.subarray(0, 4) ?? []).toString()).toBe('OggS');
    expect(chunk?.frames.map((f) => f.durationMs)).toEqual([100, 100, 100]);
    expect(stt.inputs).toEqual(['ogg_opus']);
    expect(Buffer.from(stt.firstBytes[0]?.subarray(28, 36) ?? []).toString()).toBe('OpusHead');
    expect(store.usage.get(sessionId ?? '')?.audioMs.me).toBe(300);
  });

  it('rejects a codec change within a session', async () => {
    const base = await start(new MemoryChunkStore(), null);
    const { sessionId, streamUrl } = await post(`${base}/v1/dev/sessions`);
    const token = async () =>
      (await post(`${base}/v1/dev/sessions/${sessionId}/stream-token`)).streamToken ?? '';
    const first = new Client(streamUrl ?? '', await token());
    await first.opened;
    first.hello(sessionId ?? '');
    await first.until((m) => m.some((x) => x.type === 'ready'));
    first.socket.terminate();
    const second = new Client(streamUrl ?? '', await token());
    await second.opened;
    second.hello(sessionId ?? '', { me: -1, them: -1 }, 'opus');
    await second.until((m) => m.some((x) => x.type === 'error'));
    expect(second.messages.find((m) => m.type === 'error')).toMatchObject({
      code: 'format_changed',
    });
  });

  it('asks the client to reconnect on a sequence gap', async () => {
    const base = await start(new MemoryChunkStore(), null);
    const { sessionId, streamUrl } = await post(`${base}/v1/dev/sessions`);
    const { streamToken } = await post(`${base}/v1/dev/sessions/${sessionId}/stream-token`);
    const client = new Client(streamUrl ?? '', streamToken ?? '');
    await client.opened;
    client.hello(sessionId ?? '');
    await client.until((m) => m.some((x) => x.type === 'ready'));
    client.sendFrames('me', 5, 5);
    await client.until((m) => m.some((x) => x.type === 'error'));
    expect(client.messages.find((m) => m.type === 'error')).toMatchObject({
      code: 'sequence_gap',
      retryable: true,
    });
  });
});

describe('checkLane', () => {
  it('reports missing frames as loss and captureMs jumps as gaps', () => {
    const frames = [0, 1, 2, 4, 5].map((seq) => ({
      seq,
      captureMs: seq < 4 ? seq * 100 : seq * 100 + 5000,
      durationMs: 100,
    }));
    const r = checkLane(frames);
    expect(r.missingSeqs).toEqual([3]);
    expect(r.gaps).toEqual([{ atMs: 300, lengthMs: 5100 }]);
    expect(r.audioMs).toBe(500);
  });

  it('passes a contiguous lane', () => {
    const frames = Array.from({ length: 10 }, (_, seq) => ({
      seq,
      captureMs: seq * 100,
      durationMs: 100,
    }));
    const r = checkLane(frames);
    expect([r.missingSeqs, r.duplicateSeqs, r.gaps]).toEqual([[], [], []]);
    expect(r.spanMs).toBe(1000);
  });
});

describe('EchoDetector', () => {
  it('flags a me segment that repeats a recent them segment', () => {
    const d = new EchoDetector();
    expect(d.check('them', 1000, 3000, 'Kal ki meeting cancel hai.')).toEqual({
      flag: false,
      late: false,
    });
    expect(d.check('me', 1200, 3100, 'kal ki meeting cancel hai')).toEqual({
      flag: true,
      late: false,
    });
  });

  it('counts a late echo when the them copy arrives second', () => {
    const d = new EchoDetector();
    d.check('me', 1000, 2000, 'हाँ ठीक है भेज दो');
    expect(d.check('them', 1100, 2100, 'हाँ ठीक है भेज दो')).toEqual({ flag: false, late: true });
  });

  it('ignores different words, far-apart times and one-word replies', () => {
    const d = new EchoDetector();
    d.check('them', 1000, 2000, 'please send the report today');
    expect(d.check('me', 1500, 2500, 'I will check with finance').flag).toBe(false);
    expect(d.check('me', 30_000, 31_000, 'please send the report today').flag).toBe(false);
    d.check('them', 40_000, 40_500, 'okay');
    expect(d.check('me', 40_100, 40_600, 'okay').flag).toBe(false);
  });

  it("does not flag the user's short reply that shares a few of their words", () => {
    const d = new EchoDetector();
    d.check('them', 1000, 2500, 'can you send it today');
    expect(d.check('me', 2600, 3500, 'yes I can send it').flag).toBe(false);
  });

  it('needs a closer copy for shorter lines', () => {
    expect(echoThreshold(12)).toBe(0.6);
    expect(echoThreshold(7)).toBe(0.75);
    expect(echoThreshold(3)).toBe(0.9);
    const d = new EchoDetector();
    d.check('them', 1000, 6000, 'we will ship the new pricing page to all users next monday');
    expect(
      d.check('me', 1200, 6100, 'will ship the new pricing page to users next monday morning').flag,
    ).toBe(true);
  });

  it('scores word overlap', () => {
    expect(wordSimilarity(echoTokens('a b c d'), echoTokens('a b c d'))).toBe(1);
    expect(wordSimilarity(echoTokens('a b'), echoTokens('c d'))).toBe(0);
  });
});

describe('splitBySpeaker', () => {
  const w = (text: string, startMs: number, speaker?: number) => ({
    text,
    startMs,
    endMs: startMs + 200,
    ...(speaker !== undefined ? { speaker } : {}),
  });

  it('splits a final into one run per consecutive speaker', () => {
    const runs = splitBySpeaker({
      final: true,
      text: 'haan theek hai kal milte',
      startMs: 0,
      endMs: 1000,
      words: [
        w('haan', 0, 0),
        w('theek', 200, 0),
        w('hai', 400, 0),
        w('kal', 600, 1),
        w('milte', 800, 1),
      ],
    });
    expect(runs.map((r) => [r.speaker, r.text, r.startMs, r.endMs])).toEqual([
      [0, 'haan theek hai', 0, 600],
      [1, 'kal milte', 600, 1000],
    ]);
    expect(runs.map((r) => clusterId(r.speaker, 'stream-a'))).toEqual([
      'spk_1_stream-a',
      'spk_2_stream-a',
    ]);
  });

  it('keeps the provider text when there is one speaker or no labels', () => {
    const partial = {
      final: true,
      text: 'Haan, theek hai.',
      startMs: 0,
      endMs: 400,
      words: [w('Haan,', 0, 2), w('theek', 200, 2)],
    };
    expect(splitBySpeaker(partial)).toMatchObject([{ text: partial.text, speaker: undefined }]);
    const one = splitBySpeaker({
      ...partial,
      endMs: 600,
      words: [...partial.words, w('hai.', 400, 2)],
    });
    expect(one).toHaveLength(1);
    expect(one[0]?.text).toBe('Haan, theek hai.');
    expect(clusterId(one[0]?.speaker, 'stream-a')).toBe('spk_3_stream-a');
    expect(
      clusterId(
        splitBySpeaker({ final: true, text: 'ok', startMs: 0, endMs: 1 })[0]?.speaker,
        'stream-a',
      ),
    ).toBeUndefined();
  });

  it('asks Deepgram for streaming diarization only when requested', () => {
    expect(deepgramStreamUrl('pcm16', true)).toContain('diarize_model=latest');
    expect(deepgramStreamUrl('pcm16')).not.toContain('diarize');
  });
});

describe('participant names as keyterms', () => {
  it('uses the full name and a first name of three letters or more', () => {
    expect(nameKeyterms('Neha Kapoor')).toEqual(['Neha Kapoor', 'Neha']);
    expect(nameKeyterms('Om Prakash')).toEqual(['Om Prakash']);
    expect(nameKeyterms('Rohan (Presenting)')).toEqual(['Rohan']);
    expect(nameKeyterms('  ')).toEqual([]);
    expect(nameKeyterms('Dr. Ramesh Kumar')).toEqual(['Dr. Ramesh Kumar', 'Ramesh']);
    expect(nameKeyterms('Sri Lakshmi N')).toEqual(['Sri Lakshmi N', 'Lakshmi']);
  });

  it('puts the people in the call first and drops repeats (scale plan step 6)', () => {
    expect(sessionKeyterms(['Minutes', 'neha'], ['Neha Kapoor', 'Rohan'])).toEqual([
      'Neha Kapoor',
      'Neha',
      'Rohan',
      'Minutes',
    ]);
  });

  it('keeps every call name when 12 people, a big invite and a glossary exceed the budget', () => {
    const people = Array.from({ length: 12 }, (_, i) => `Person${i} Surname${i}`);
    const invite = Array.from({ length: 12 }, (_, i) => ({
      name: `Invitee${i} Family${i}`,
      email: null,
    }));
    const glossary = Array.from({ length: 40 }, (_, i) => `term${i}`);
    const sent = keytermsWithinBudget(sessionKeyterms(calendarKeyterms(glossary, invite), people));
    // Every call participant's full and first name survives; the glossary is trimmed first.
    for (const name of people) {
      expect(sent).toContain(name);
      expect(sent).toContain(name.split(' ')[0]);
    }
    expect(sent.indexOf('Person11 Surname11')).toBeLessThan(sent.indexOf('Invitee0 Family0'));
    expect(sent).not.toContain('term39');
    // Past 25 people, the most recently seen are kept.
    const crowd = Array.from({ length: 30 }, (_, i) => `Guest${i}`);
    const terms = sessionKeyterms([], crowd);
    expect(terms).toHaveLength(MAX_KEYTERM_PEOPLE);
    expect(terms[0]).toBe('Guest5');
  });
});
