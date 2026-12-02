import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';

import { MemoryFrameStore, type StoredFrame } from '../../extension/src/offscreen/frame-store.ts';
import {
  PCM16_FORMAT,
  StreamClient,
  type SocketLike,
} from '../../extension/src/offscreen/stream-client.ts';

const FRAME_BYTES = (PCM16_FORMAT.sampleRate * PCM16_FORMAT.frameMs * 2) / 1000;
const MAX_PENDING_FRAMES = 600;

export type StreamTarget = {
  sessionId: string;
  streamUrl: string;
  getToken(): Promise<string>;
  origin?: string;
};

export class PcmFramer {
  #partial = Buffer.alloc(0);
  #seq = 0;

  *push(bytes: Uint8Array): Iterable<StoredFrame> {
    const data = Buffer.concat([this.#partial, bytes]);
    let offset = 0;
    while (data.length - offset >= FRAME_BYTES) {
      const seq = this.#seq++;
      yield {
        lane: 'them',
        seq,
        captureMs: seq * PCM16_FORMAT.frameMs,
        payload: data.subarray(offset, offset + FRAME_BYTES),
      };
      offset += FRAME_BYTES;
    }
    this.#partial = Buffer.from(data.subarray(offset));
  }
}

export function startStream(target: StreamTarget, fail: () => void) {
  const store = new MemoryFrameStore();
  let segments = 0;
  let draining = false;
  let closeSocket: (() => void) | undefined;
  const remoteEnd = new AbortController();
  let frames = 0;
  const client = new StreamClient({
    ...target,
    store,
    openSocket: (url, protocols) => {
      // Node 24 accepts an Undici dispatcher, but a browser-style socket supplies no Origin.
      // The dependency already used by the gateway supports an explicit runner Origin.
      const created =
        target.origin === undefined
          ? new WebSocket(url, protocols)
          : openSocketWithOrigin(url, protocols, target.origin);
      closeSocket = () => created.close(1000);
      // Keep the gateway's close handshake intact while the stream client stops after its last ack.
      const transport: SocketLike = {
        get binaryType() {
          return created.binaryType;
        },
        set binaryType(value) {
          created.binaryType = value;
        },
        get bufferedAmount() {
          return created.bufferedAmount;
        },
        send: (data) => created.send(data),
        close: (code) => {
          if (!draining) created.close(code);
        },
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
      };
      created.onopen = (event) => transport.onopen?.(event);
      created.onmessage = (event) => transport.onmessage?.(event);
      created.onerror = (event) => transport.onerror?.(event);
      created.onclose = (event) => {
        if (event.code === 1000 && event.reason === 'ended') remoteEnd.abort();
        transport.onclose?.(event);
      };
      return transport;
    },
    onLink: (state) => console.info(JSON.stringify({ stream: state })),
    onServerMessage: (message) => {
      if (message.type === 'transcript.segment') segments++;
    },
    onError: (context, retryable) => {
      console.warn(JSON.stringify({ stream: context, retryable: retryable === true }));
      if (retryable === false) fail();
    },
  });
  client.start();
  return {
    client,
    async write(frame: StoredFrame) {
      if ((await store.count()) >= MAX_PENDING_FRAMES) throw new Error('buffer_limit');
      await store.put(frame);
      client.frameWritten(frame.lane, frame.seq);
      frames++;
    },
    async stop(at: number) {
      draining = true;
      try {
        const { unacked } = await client.stop(at);
        const finalized =
          unacked === 0 &&
          (remoteEnd.signal.aborted ||
            (await Promise.race([
              once(remoteEnd.signal, 'abort').then(() => true),
              sleep(7_000, false, { ref: false }),
            ])));
        return { frames, segments, unacked, finalized };
      } finally {
        closeSocket?.();
      }
    },
  };
}

function openSocketWithOrigin(url: string, protocols: string[], origin: string): WebSocket {
  const fromGateway = createRequire(
    new URL('../../backend/apps/gateway/package.json', import.meta.url),
  );
  const GatewaySocket = fromGateway('ws') as new (
    url: string,
    protocols: string[],
    options: { origin: string },
  ) => WebSocket;
  return new GatewaySocket(url, protocols, { origin });
}

export function pulseInput(sink: string): string[] {
  return [
    '-f',
    'pulse',
    '-sample_rate',
    '16000',
    '-channels',
    '1',
    '-fragment_size',
    '1600',
    '-i',
    `${sink}.monitor`,
  ];
}

export async function capturePcm(
  input: string[],
  write: (frame: StoredFrame) => Promise<void>,
  stop: AbortSignal,
): Promise<{ maxGapMs: number }> {
  const process = spawn(
    'ffmpeg',
    [
      '-nostdin',
      '-loglevel',
      'error',
      ...input,
      '-ar',
      '16000',
      '-ac',
      '1',
      '-f',
      's16le',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  let failure: string | undefined;
  const kill = () => process.kill('SIGKILL');
  const closed = new Promise<number | null>((resolve) => {
    process.once('error', () => {
      failure = 'ffmpeg_start_failed';
    });
    process.once('close', resolve);
  });
  stop.addEventListener('abort', kill, { once: true });
  if (stop.aborted) kill();
  const framer = new PcmFramer();
  let lastRead = performance.now();
  let maxGapMs = 0;
  const watchdog = setInterval(() => {
    if (performance.now() - lastRead < 5_000) return;
    failure = 'audio_stalled';
    kill();
  }, 500);
  try {
    for await (const data of process.stdout as AsyncIterable<Buffer>) {
      if (stop.aborted) break;
      const now = performance.now();
      maxGapMs = Math.max(maxGapMs, Math.round(now - lastRead));
      lastRead = now;
      for (const frame of framer.push(data)) {
        if (stop.aborted) break;
        await write(frame);
      }
    }
    const code = await closed;
    if (!stop.aborted && (failure !== undefined || code !== 0)) {
      throw new Error(failure ?? 'ffmpeg_capture_failed');
    }
    return { maxGapMs };
  } finally {
    clearInterval(watchdog);
    stop.removeEventListener('abort', kill);
    kill();
    await closed;
  }
}

async function post(url: URL): Promise<unknown> {
  const reply = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  });
  if (!reply.ok) throw new Error('local_gateway_request_failed');
  return reply.json();
}

export async function localTarget(base: string): Promise<StreamTarget> {
  const url = new URL(base);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.protocol !== 'http:') {
    throw new Error('local_gateway_requires_loopback');
  }
  const created = await post(new URL('/v1/dev/sessions', url));
  if (
    typeof created !== 'object' ||
    created === null ||
    !('sessionId' in created) ||
    typeof created.sessionId !== 'string' ||
    !/^[A-Za-z0-9_]+$/.test(created.sessionId)
  )
    throw new Error('invalid_local_session');
  const { sessionId } = created;
  const socket = new URL('/v1/stream', url);
  socket.protocol = 'ws:';
  return {
    sessionId,
    streamUrl: socket.href,
    async getToken() {
      const token = await post(new URL(`/v1/dev/sessions/${sessionId}/stream-token`, url));
      if (
        typeof token !== 'object' ||
        token === null ||
        !('streamToken' in token) ||
        typeof token.streamToken !== 'string'
      ) {
        throw new Error('invalid_local_token');
      }
      return token.streamToken;
    },
  };
}

export function stagingTarget(config: {
  sessionId: string;
  streamUrl: string;
  origin: string;
  tokenFile: string;
}): StreamTarget {
  const url = new URL(config.streamUrl);
  const origin = new URL(config.origin);
  if (
    url.protocol !== 'wss:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/v1/stream' ||
    url.search !== '' ||
    url.hash !== '' ||
    origin.protocol !== 'https:' ||
    origin.origin !== config.origin ||
    !/^ses_[A-Za-z0-9]+$/.test(config.sessionId)
  )
    throw new Error('invalid_staging_settings');

  const used = new Set<string>();
  return {
    sessionId: config.sessionId,
    streamUrl: url.href,
    origin: origin.origin,
    async getToken() {
      for (let attempt = 0; attempt < 10; attempt++) {
        const token = (await readFile(config.tokenFile, 'utf8')).trim();
        if (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token) && !used.has(token)) {
          used.add(token);
          return token;
        }
        await sleep(200);
      }
      throw new Error('fresh_stream_token_required');
    },
  };
}
