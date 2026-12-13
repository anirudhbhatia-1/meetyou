import type { AddressInfo } from 'node:net';
import process from 'node:process';

import { generateSigningJwk, loadKeyRing, TokenService } from '@meetyou/auth';
import { encodeAudioFrame, newUlid, ServerMessage, type Lane } from '@meetyou/contracts';
import { createMeetingForSession, meetParticipantNames } from '@meetyou/db';
import { createTestDb } from '@meetyou/db/testing';
import {
  DEEPGRAM_CAPABILITIES,
  type SttLanguageMode,
  type SttProvider,
  type SttResult,
} from '@meetyou/providers';
import { sql } from 'kysely';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { MemoryChunkStore } from './chunk-store.ts';
import {
  MemorySessionRegistry,
  RedisSessionRegistry,
  type SessionRecord,
  type SessionRegistry,
} from './registry.ts';
import { createGateway, SUBPROTOCOL, type Gateway } from './server.ts';
import { DevTokenIssuer } from './tokens.ts';

const PCM = new Uint8Array(3200);
const gateways: Gateway[] = [];

afterEach(async () => {
  await Promise.all(gateways.splice(0).map((g) => g.close()));
});

async function listen(gateway: Gateway): Promise<string> {
  gateways.push(gateway);
  await new Promise<void>((resolve) => gateway.server.listen(0, '127.0.0.1', resolve));
  const { port } = gateway.server.address() as AddressInfo;
  return `127.0.0.1:${port}`;
}

async function post(url: string): Promise<Record<string, string>> {
  return (await (await fetch(url, { method: 'POST' })).json()) as Record<string, string>;
}

class Client {
  readonly messages: ServerMessage[] = [];
  readonly socket: WebSocket;
  readonly opened: Promise<void>;
  readonly closed: Promise<number>;

  constructor(host: string, token: string) {
    this.socket = new WebSocket(`ws://${host}/v1/stream`, [SUBPROTOCOL, `token.${token}`]);
    this.socket.on('message', (d) =>
      this.messages.push(ServerMessage.parse(JSON.parse(String(d)))),
    );
    this.opened = new Promise((resolve, reject) => {
      this.socket.once('open', () => resolve());
      this.socket.once('error', reject);
    });
    this.closed = new Promise((resolve) => this.socket.once('close', (code) => resolve(code)));
  }

  hello(sessionId: string, resumeFrom = { me: -1, them: -1 }): void {
    this.socket.send(
      JSON.stringify({
        type: 'hello',
        protocolVersion: 1,
        sessionId,
        resumeFrom,
        format: { codec: 'pcm16', sampleRate: 16000, channels: 1, frameMs: 100 },
      }),
    );
  }

  send(lane: Lane, from: number, to: number): void {
    for (let seq = from; seq <= to; seq++) {
      this.socket.send(encodeAudioFrame({ lane, seq, captureMs: seq * 100, payload: PCM }));
    }
  }

  async until(predicate: (m: ServerMessage[]) => boolean): Promise<void> {
    for (let i = 0; i < 300 && !predicate(this.messages); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(predicate(this.messages)).toBe(true);
  }

  ack(lane: Lane): number {
    return this.messages.reduce(
      (n, m) => (m.type === 'ack' && m.lane === lane ? m.upToSeq : n),
      -1,
    );
  }
}

/** Emits one final per 10 frames received, like a provider that keeps up. */
function scriptedStt(): SttProvider {
  return {
    name: 'scripted',
    capabilities: DEEPGRAM_CAPABILITIES,
    usdPerMinute: 0.01,
    open(_input, handlers, options) {
      let frames = 0;
      return Promise.resolve({
        send: () => {
          frames += 1;
          if (frames % 10 === 0) {
            const text = `line ${frames / 10}`;
            const startMs = (frames - 10) * 100;
            const endMs = frames * 100 - 50;
            handlers.onResult({
              final: true,
              text,
              startMs,
              endMs,
              language: 'en',
              ...(options?.diarize ? { words: [{ text, startMs, endMs, speaker: 0 }] } : {}),
            } satisfies SttResult);
          }
        },
        close: () => Promise.resolve(),
      });
    },
  };
}

function record(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    sessionId: `ses_${newUlid()}`,
    workspaceId: 'ws_1',
    meetingId: 'mtg_1',
    codec: null,
    ended: false,
    endedAt: null,
    stt: 'ok',
    needsBatch: false,
    keyterms: [],
    createdAt: 1,
    owner: '',
    epoch: 0,
    ...overrides,
  };
}

async function registryContract(make: () => Promise<SessionRegistry>): Promise<void> {
  const registry = await make();
  try {
    const r = record({ keyterms: [], language: 'hinglish' });
    expect(await registry.get(r.sessionId)).toBeNull();
    await registry.create(r);
    expect(await registry.get(r.sessionId)).toEqual(r);
    // Patches from two instances touch different fields; neither is lost.
    await Promise.all([
      registry.update(r.sessionId, { codec: 'opus' }),
      registry.update(r.sessionId, { stt: 'degraded', needsBatch: true }),
    ]);
    expect(await registry.get(r.sessionId)).toEqual({
      ...r,
      codec: 'opus',
      stt: 'degraded',
      needsBatch: true,
    });
    await registry.update(r.sessionId, { ended: true, endedAt: 5 });
    expect(await registry.get(r.sessionId)).toMatchObject({ ended: true, endedAt: 5 });
    // An unknown session is not created by a patch.
    await registry.update('ses_unknown', { ended: true });
    expect(await registry.get('ses_unknown')).toBeNull();
    // Fencing (S5-H1): each claim names the holder and raises the epoch; a patch with an older
    // epoch is ignored; a missing session cannot be claimed.
    const c = record({ keyterms: [] });
    await registry.create(c);
    expect(await registry.claim(c.sessionId, 'gw_a')).toBe(1);
    expect(await registry.claim(c.sessionId, 'gw_b')).toBe(2);
    await registry.update(c.sessionId, { stt: 'down' }, 1);
    await registry.update(c.sessionId, { needsBatch: true }, 2);
    expect(await registry.get(c.sessionId)).toMatchObject({
      owner: 'gw_b',
      epoch: 2,
      stt: 'ok',
      needsBatch: true,
    });
    expect(await registry.claim('ses_unknown', 'gw_a')).toBeNull();
    const jti = `jti_${newUlid()}`;
    expect(await registry.spendTokenId(jti, 60_000)).toBe(true);
    expect(await registry.spendTokenId(jti, 60_000)).toBe(false);
  } finally {
    await registry.close();
  }
}

describe('session registry (S2-04, ARCHITECTURE §6.2)', () => {
  it('memory: stores, patches field by field and spends token IDs once', async () => {
    await registryContract(() => Promise.resolve(new MemorySessionRegistry()));
  });

  // Runs against a real Redis when REDIS_URL is set (local `redis-server`; Memorystore in staging).
  it.runIf(process.env.REDIS_URL !== undefined)('redis: same contract', async () => {
    await registryContract(async () => {
      const registry = new RedisSessionRegistry(process.env.REDIS_URL ?? '', `test:${newUlid()}:`);
      await registry.ready();
      return registry;
    });
  });
});

describe('gateway failover (S2-04 "kill an instance")', () => {
  it('another instance takes the session over and resumes with no loss', async () => {
    // Shared by both instances, as Cloud Storage and Redis are in staging.
    const store = new MemoryChunkStore();
    const registry = new MemorySessionRegistry();
    const tokens = new DevTokenIssuer();
    const shared = { store, registry, tokens, stt: scriptedStt(), devEndpoints: true };
    const hostA = await listen(createGateway(shared));
    const b = createGateway(shared);
    const hostB = await listen(b);

    const { sessionId = '' } = await post(`http://${hostA}/v1/dev/sessions`);
    const first = new Client(
      hostA,
      (await post(`http://${hostA}/v1/dev/sessions/${sessionId}/stream-token`)).streamToken ?? '',
    );
    await first.opened;
    first.hello(sessionId);
    await first.until((m) => m.some((x) => x.type === 'ready'));
    first.send('them', 0, 99);
    await first.until(() => first.ack('them') === 99);

    // Instance A dies (all its sockets drop); the client reconnects through the load balancer.
    await gateways.shift()?.close();
    await first.closed;
    expect(b.sessions.has(sessionId)).toBe(false);

    const token = (await post(`http://${hostB}/v1/dev/sessions/${sessionId}/stream-token`))
      .streamToken;
    const second = new Client(hostB, token ?? '');
    await second.opened;
    second.hello(sessionId, { me: -1, them: 99 });
    await second.until((m) => m.some((x) => x.type === 'ready'));
    const ready = second.messages.find((m) => m.type === 'ready');
    expect(ready?.type === 'ready' && ready.durableUpTo).toEqual({ me: -1, them: 99 });
    second.send('them', 100, 149);
    second.socket.send(JSON.stringify({ type: 'control', action: 'end', at: 15_000 }));
    expect(await second.closed).toBe(1000);

    const seqs = store.chunks.flatMap((c) => c.frames.map((f) => f.seq));
    expect(seqs).toEqual(Array.from({ length: 150 }, (_, i) => i));
    expect(await registry.get(sessionId)).toMatchObject({ codec: 'pcm16', ended: true });
    // An ended session is not taken over again.
    const late = await post(`http://${hostB}/v1/dev/sessions/${sessionId}/stream-token`);
    expect(late.streamToken).toBeDefined();
    const refused = new Client(hostB, late.streamToken ?? '');
    refused.socket.on('error', () => undefined);
    await refused.opened.catch(() => undefined);
    refused.hello(sessionId, { me: -1, them: 149 });
    await refused.until((m) => m.some((x) => x.type === 'error'));
    expect(refused.messages.find((m) => m.type === 'error')).toMatchObject({
      code: 'session_ended',
    });
  });
});

describe('gateway restart before a late replay', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('ends the meeting at its recorded audio, not when the replay reached a new instance', async () => {
    const ended: Date[] = [];
    const sink = {
      segments: () => Promise.resolve(),
      usage: () => Promise.resolve(),
      videoPart: () => Promise.resolve(),
      ended: (_target: unknown, endedAt: Date) => {
        ended.push(endedAt);
        return Promise.resolve();
      },
    };
    const shared = {
      store: new MemoryChunkStore(),
      registry: new MemorySessionRegistry(),
      tokens: new DevTokenIssuer(),
      stt: null,
      sink,
      devEndpoints: true,
    };
    const hostA = await listen(createGateway(shared));
    const startedAt = Date.now();
    const { sessionId = '' } = await post(`http://${hostA}/v1/dev/sessions`);
    const first = new Client(
      hostA,
      (await post(`http://${hostA}/v1/dev/sessions/${sessionId}/stream-token`)).streamToken ?? '',
    );
    await first.opened;
    first.hello(sessionId);
    await first.until((m) => m.some((x) => x.type === 'ready'));
    first.send('them', 0, 49);
    first.socket.send(JSON.stringify({ type: 'control', action: 'pause', at: 5_000 }));
    await first.until(() => first.ack('them') === 49);
    await gateways.shift()?.close();
    await first.closed;

    // The user recovers the rest of the audio 30 minutes later, served by a fresh instance.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 30 * 60_000);
    const hostB = await listen(createGateway(shared));
    const token = (await post(`http://${hostB}/v1/dev/sessions/${sessionId}/stream-token`))
      .streamToken;
    const second = new Client(hostB, token ?? '');
    await second.opened;
    second.hello(sessionId, { me: -1, them: 49 });
    await second.until((m) => m.some((x) => x.type === 'ready'));
    second.send('them', 50, 99);
    second.socket.send(JSON.stringify({ type: 'control', action: 'end', at: 10_000 }));
    expect(await second.closed).toBe(1000);

    expect(ended).toHaveLength(1);
    expect(ended[0]?.getTime()).toBeGreaterThanOrEqual(startedAt + 10_000);
    expect(ended[0]?.getTime()).toBeLessThan(startedAt + 2 * 60_000);
  });
});

describe('gateway fencing (S5-H1)', () => {
  it('a stale copy on a live instance is fenced and the next resume reads durable state', async () => {
    const store = new MemoryChunkStore();
    const registry = new MemorySessionRegistry();
    const tokens = new DevTokenIssuer();
    const shared = {
      store,
      registry,
      tokens,
      stt: scriptedStt(),
      devEndpoints: true,
      ownershipCheckMs: 20,
    };
    const a = createGateway({ ...shared, instanceId: 'gw_a' });
    const hostA = await listen(a);
    const hostB = await listen(createGateway({ ...shared, instanceId: 'gw_b' }));
    const token = async (host: string) =>
      (await post(`http://${host}/v1/dev/sessions/${sessionId}/stream-token`)).streamToken ?? '';

    const { sessionId = '' } = await post(`http://${hostA}/v1/dev/sessions`);
    const first = new Client(hostA, await token(hostA));
    await first.opened;
    first.hello(sessionId);
    await first.until((m) => m.some((x) => x.type === 'ready'));
    first.send('them', 0, 99);
    await first.until(() => first.ack('them') === 99);

    // The client also reaches B (A is alive): B claims, and A's attached copy is fenced.
    const second = new Client(hostB, await token(hostB));
    await second.opened;
    second.hello(sessionId, { me: -1, them: 99 });
    await second.until((m) => m.some((x) => x.type === 'ready'));
    await first.until((m) => m.some((x) => x.type === 'error'));
    expect(first.messages.find((m) => m.type === 'error')).toMatchObject({
      code: 'session_moved',
      retryable: true,
    });
    expect(a.sessions.has(sessionId)).toBe(false);
    second.send('them', 100, 199);
    await second.until(() => second.ack('them') === 199);
    second.socket.close();
    await second.closed;

    // Back on A: served from durable state (199), not from A's old copy (99).
    const third = new Client(hostA, await token(hostA));
    await third.opened;
    third.hello(sessionId, { me: -1, them: 199 });
    await third.until((m) => m.some((x) => x.type === 'ready'));
    const ready = third.messages.find((m) => m.type === 'ready');
    expect(ready?.type === 'ready' && ready.durableUpTo).toEqual({ me: -1, them: 199 });
    third.send('them', 200, 249);
    third.socket.send(JSON.stringify({ type: 'control', action: 'end', at: 25_000 }));
    expect(await third.closed).toBe(1000);

    const seqs = store.chunks.flatMap((c) => c.frames.map((f) => f.seq));
    expect(seqs).toEqual(Array.from({ length: 250 }, (_, i) => i));
    expect(await registry.get(sessionId)).toMatchObject({ owner: 'gw_a', epoch: 3, ended: true });
  });
});

describe('gateway failover keeps live names in the keyterms', () => {
  it('reloads the names Meet showed before the takeover', async () => {
    const env = await createTestDb();
    try {
      const signIn = await env.db.signInGoogleUser(
        { googleSub: 'sub-1', email: 'a@example.com', displayName: 'A' },
        {
          userId: `usr_${newUlid()}`,
          workspaceId: `ws_${newUlid()}`,
          membershipId: `mem_${newUlid()}`,
          settingsId: `set_${newUlid()}`,
        },
      );
      const workspaceId = signIn.workspaceId ?? '';
      const sessionId = `ses_${newUlid()}`;
      const meetingId = `mtg_${newUlid()}`;
      await env.db.inWorkspace(workspaceId, async (tx) => {
        await createMeetingForSession(tx, {
          id: meetingId,
          workspaceId,
          sessionId,
          externalMeetingCode: 'abc-defg-hij',
          startedAt: new Date(),
        });
        await sql`insert into glossary_terms (id, workspace_id, term)
                  values (${`gt_${newUlid()}`}, ${workspaceId}, 'Minutes')`.execute(tx);
      });
      const streamTokens = new TokenService(await loadKeyRing([await generateSigningJwk('k1')]));
      const issue = async () =>
        (await streamTokens.issueStreamToken({ sessionId, workspaceId, lanes: ['me', 'them'] }))
          .token;
      const opened: (readonly string[] | undefined)[] = [];
      const stt = scriptedStt();
      const recordingStt: SttProvider = {
        ...stt,
        open: (input, handlers, options) => {
          opened.push(options?.keyterms);
          return stt.open(input, handlers, options);
        },
      };
      // Shared by both instances, as storage, Redis and Postgres are in staging.
      const shared = {
        store: new MemoryChunkStore(),
        registry: new MemorySessionRegistry(),
        stt: recordingStt,
        devEndpoints: false,
        db: env.db,
        streamTokens,
        videoFinalize: 'off' as const,
      };
      const hostA = await listen(createGateway(shared));
      const hostB = await listen(createGateway(shared));

      const first = new Client(hostA, await issue());
      await first.opened;
      first.hello(sessionId);
      await first.until((m) => m.some((x) => x.type === 'ready'));
      first.send('them', 0, 99);
      await first.until(() => first.ack('them') === 99);
      first.socket.send(
        JSON.stringify({
          type: 'event',
          seq: 0,
          event: {
            type: 'participant.joined',
            sessionId,
            participantId: 'meet-1',
            displayName: 'Neha',
            at: 100,
          },
        }),
      );
      await vi.waitFor(async () => {
        const names = await env.db.inWorkspace(workspaceId, (tx) =>
          meetParticipantNames(tx, meetingId),
        );
        expect(names).toEqual(['Neha']);
      }, 5_000);
      // The audio asset exists from the first durable chunk, before any usage save (S5-H3).
      await vi.waitFor(async () => {
        const assets = await env.db.inWorkspace(workspaceId, (tx) =>
          tx.selectFrom('audioAssets').select('lane').where('meetingId', '=', meetingId).execute(),
        );
        expect(assets).toEqual([{ lane: 'them' }]);
      }, 5_000);

      // Instance A dies; B takes the session over and opens new STT streams.
      await gateways.shift()?.close();
      await first.closed;
      opened.length = 0;
      const second = new Client(hostB, await issue());
      await second.opened;
      second.hello(sessionId, { me: -1, them: 99 });
      await second.until((m) => m.some((x) => x.type === 'ready'));
      second.send('them', 100, 199);
      await second.until(() => second.ack('them') === 199);
      expect(opened[0]).toEqual(['Neha', 'Minutes']);
      second.socket.close();
      // Each instance adds its own part: A on its graceful drain, B on disconnect (S5-H3).
      await vi.waitFor(async () => {
        const usage = await env.db.inWorkspace(workspaceId, (tx) =>
          tx
            .selectFrom('usageRecords')
            .select('sttSecondsThem')
            .where('meetingId', '=', meetingId)
            .execute(),
        );
        expect(usage).toEqual([{ sttSecondsThem: '20.000' }]);
      }, 5_000);
    } finally {
      await env.close();
    }
  }, 15_000);
});

describe('gateway language during reconnect and takeover', () => {
  it.each([
    { state: 'intact', expected: 'english' },
    { state: 'legacy', expected: 'auto' },
    { state: 'missing', expected: 'hinglish' },
  ])(
    'opens both lanes with $expected after takeover of a $state record',
    async ({ state, expected }) => {
      const env = await createTestDb();
      const prefix = `test:${newUlid()}:`;
      const redisUrl = process.env.REDIS_URL;
      const makeRegistry = (keyPrefix: string) =>
        redisUrl === undefined
          ? new MemorySessionRegistry()
          : new RedisSessionRegistry(redisUrl, keyPrefix);
      const registryA = makeRegistry(prefix);
      // A fresh namespace models disappearance of the registry record while durable state remains.
      const registryB = state === 'missing' ? makeRegistry(`${prefix}empty:`) : registryA;
      try {
        if (registryA instanceof RedisSessionRegistry) await registryA.ready();
        if (registryB !== registryA && registryB instanceof RedisSessionRegistry) {
          await registryB.ready();
        }
        const workspaceId = `ws_${newUlid()}`;
        await env.db.signInGoogleUser(
          { googleSub: 'language-test', email: 'language@example.com', displayName: 'Test' },
          {
            userId: `usr_${newUlid()}`,
            workspaceId,
            membershipId: `mem_${newUlid()}`,
            settingsId: `set_${newUlid()}`,
          },
        );
        const sessionId = `ses_${newUlid()}`;
        const meetingId = `mtg_${newUlid()}`;
        const setLanguage = (language: SttLanguageMode) =>
          env.db.inWorkspace(workspaceId, (tx) =>
            tx.updateTable('userSettings').set({ transcriptLanguageMode: language }).execute(),
          );
        await env.db.inWorkspace(workspaceId, (tx) =>
          createMeetingForSession(tx, {
            id: meetingId,
            workspaceId,
            sessionId,
            externalMeetingCode: 'abc-defg-hij',
            startedAt: new Date(),
          }),
        );
        await setLanguage('english');
        const streamTokens = new TokenService(await loadKeyRing([await generateSigningJwk('k1')]));
        const opened: { diarize?: boolean; language?: SttLanguageMode }[] = [];
        const stt = scriptedStt();
        const shared = {
          db: env.db,
          streamTokens,
          devEndpoints: false,
          stt: {
            ...stt,
            open: ((input, handlers, options) => {
              opened.push(options ?? {});
              return stt.open(input, handlers, options);
            }) satisfies SttProvider['open'],
          },
          store: new MemoryChunkStore(),
          videoFinalize: 'off' as const,
        };
        const hostA = await listen(createGateway({ ...shared, registry: registryA }));
        const hostB = await listen(createGateway({ ...shared, registry: registryB }));
        const connect = async (host: string, upTo: number) => {
          const { token } = await streamTokens.issueStreamToken({
            sessionId,
            workspaceId,
            lanes: ['me', 'them'],
          });
          const client = new Client(host, token);
          await client.opened;
          client.hello(sessionId, { me: upTo, them: upTo });
          await client.until((messages) => messages.some((m) => m.type === 'ready'));
          return client;
        };
        const first = await connect(hostA, -1);
        first.send('me', 0, 9);
        first.send('them', 0, 9);
        const remoteSegment = (m: ServerMessage) =>
          m.type === 'transcript.segment' && m.segment.lane === 'them' ? m.segment : undefined;
        await first.until((messages) => messages.some(remoteSegment));
        expect(opened).toEqual([
          expect.objectContaining({ diarize: false, language: 'english' }),
          expect.objectContaining({ diarize: true, language: 'english' }),
        ]);
        const oldCluster = first.messages.map(remoteSegment).find(Boolean)?.speakerClusterId;
        expect(oldCluster).toMatch(/^spk_1_[\da-f-]+$/);

        await setLanguage('hinglish');
        first.socket.close();
        await first.closed;
        const reconnect = await connect(hostA, -1);
        reconnect.send('me', 0, 99);
        reconnect.send('them', 0, 99);
        await reconnect.until(() => reconnect.ack('me') === 99 && reconnect.ack('them') === 99);
        expect(opened).toHaveLength(2);
        const reconnectedSegments = reconnect.messages
          .map(remoteSegment)
          .filter((segment) => segment !== undefined);
        expect(reconnectedSegments).toHaveLength(9);
        expect(new Set(reconnectedSegments.map((s) => s.speakerClusterId))).toEqual(
          new Set([oldCluster]),
        );
        await gateways.shift()?.close();
        await reconnect.closed;
        const persisted = await registryA.get(sessionId);
        expect(persisted).toMatchObject({ language: 'english' });
        if (state === 'legacy' && persisted !== null) {
          const legacy = { ...persisted };
          delete legacy.language;
          await registryA.create(legacy);
          expect(await registryB.get(sessionId)).not.toHaveProperty('language');
        }
        if (state === 'missing') expect(await registryB.get(sessionId)).toBeNull();

        const takeover = await connect(hostB, 99);
        takeover.send('me', 100, 119);
        takeover.send('them', 100, 119);
        await takeover.until((messages) => messages.filter(remoteSegment).length === 2);
        expect(opened.slice(2)).toEqual([
          expect.objectContaining({ diarize: false, language: expected }),
          expect.objectContaining({ diarize: true, language: expected }),
        ]);
        const nextSegments = takeover.messages
          .map(remoteSegment)
          .filter((segment) => segment !== undefined);
        const newCluster = nextSegments[0]?.speakerClusterId;
        expect(nextSegments[0]?.startMs).toBe(10_000);
        expect(newCluster).toMatch(/^spk_1_[\da-f-]+$/);
        expect(newCluster).not.toBe(oldCluster);
        expect(nextSegments[1]?.speakerClusterId).toBe(newCluster);
        await vi.waitFor(async () => {
          const clusters = await env.db.inWorkspace(workspaceId, (tx) =>
            tx
              .selectFrom('speakerClusters')
              .select(['id', 'providerLabel'])
              .where('meetingId', '=', meetingId)
              .execute(),
          );
          expect(clusters.map((cluster) => cluster.providerLabel)).toEqual(
            expect.arrayContaining([oldCluster, newCluster]),
          );
          expect(clusters).toHaveLength(2);
        });
      } finally {
        await Promise.all(gateways.splice(0).map((g) => g.close()));
        if (registryB !== registryA) await registryB.close();
        await registryA.close();
        await env.close();
      }
    },
  );
});

describe('STT outage handling (S2-04, ARCHITECTURE §6.3)', () => {
  it('reports degraded health and marks the meeting for the batch pass, audio still stored', async () => {
    const store = new MemoryChunkStore();
    const registry = new MemorySessionRegistry();
    const failing: SttProvider = {
      name: 'down',
      capabilities: DEEPGRAM_CAPABILITIES,
      usdPerMinute: null,
      open: () => Promise.reject(new Error('provider unavailable')),
    };
    const host = await listen(createGateway({ store, registry, stt: failing, devEndpoints: true }));
    const { sessionId = '' } = await post(`http://${host}/v1/dev/sessions`);
    const { streamToken = '' } = await post(
      `http://${host}/v1/dev/sessions/${sessionId}/stream-token`,
    );
    const client = new Client(host, streamToken);
    await client.opened;
    client.hello(sessionId);
    await client.until((m) => m.some((x) => x.type === 'ready'));
    client.send('me', 0, 99);
    await client.until((m) => m.some((x) => x.type === 'health'));
    expect(client.messages.find((m) => m.type === 'health')).toEqual({
      type: 'health',
      stt: 'degraded',
      lanes: { me: { receiving: true }, them: { receiving: false } },
    });
    await client.until(() => client.ack('me') === 99);
    expect(await registry.get(sessionId)).toMatchObject({ stt: 'degraded', needsBatch: true });
    client.socket.close();
  });
});

describe('production stream path (JWT + Postgres, S2-04/S2-05/S2-07)', () => {
  it('admits an API-issued token once, stores segments and usage, ends the meeting', async () => {
    const env = await createTestDb();
    try {
      const signIn = await env.db.signInGoogleUser(
        { googleSub: 'sub-1', email: 'a@example.com', displayName: 'A' },
        {
          userId: `usr_${newUlid()}`,
          workspaceId: `ws_${newUlid()}`,
          membershipId: `mem_${newUlid()}`,
          settingsId: `set_${newUlid()}`,
        },
      );
      const workspaceId = signIn.workspaceId ?? '';
      const sessionId = `ses_${newUlid()}`;
      const meetingId = `mtg_${newUlid()}`;
      // What the API's POST /sessions does (S2-09).
      await env.db.inWorkspace(workspaceId, async (tx) => {
        await createMeetingForSession(tx, {
          id: meetingId,
          workspaceId,
          sessionId,
          externalMeetingCode: 'abc-defg-hij',
          startedAt: new Date(),
        });
        await sql`insert into glossary_terms (id, workspace_id, term)
                  values (${`gt_${newUlid()}`}, ${workspaceId}, 'Minutes')`.execute(tx);
        // "What people speak" reaches the live STT stream (2026-12-04).
        await tx.updateTable('userSettings').set({ transcriptLanguageMode: 'english' }).execute();
      });
      const streamTokens = new TokenService(await loadKeyRing([await generateSigningJwk('k1')]));
      const opened: { keyterms?: readonly string[]; language?: string }[] = [];
      const updates: (readonly string[])[] = [];
      const stt = scriptedStt();
      const recordingStt: SttProvider = {
        ...stt,
        open: async (input, handlers, options) => {
          opened.push(options ?? {});
          const stream = await stt.open(input, handlers, options);
          return { ...stream, updateKeyterms: (terms) => updates.push(terms) };
        },
      };
      const store = new MemoryChunkStore();
      const host = await listen(
        // No worker queue schema in this test database, so finalize is not enqueued here.
        createGateway({
          store,
          stt: recordingStt,
          devEndpoints: false,
          db: env.db,
          streamTokens,
          videoFinalize: 'off',
        }),
      );
      const { token } = await streamTokens.issueStreamToken({
        sessionId,
        workspaceId,
        lanes: ['me', 'them'],
      });

      const client = new Client(host, token);
      await client.opened;
      client.hello(sessionId);
      await client.until((m) => m.some((x) => x.type === 'ready'));
      client.send('them', 0, 29);
      await client.until((m) => m.filter((x) => x.type === 'transcript.segment').length === 3);
      // Meet adapter signals for speaker naming (S3-04); a resend after a reconnect is a no-op.
      const events = [
        {
          type: 'participant.joined',
          sessionId,
          participantId: 'meet-1',
          displayName: 'Neha',
          at: 100,
        },
        { type: 'speaker.active', sessionId, participantId: 'meet-1', at: 200 },
        { type: 'speaker.active', sessionId, participantId: 'meet-1', at: 200 },
        // ADR-0015: caption lines are stored as signals; a resend is the same line.
        { type: 'caption.observed', sessionId, participantId: 'meet-1', text: 'haan', at: 250 },
        { type: 'caption.observed', sessionId, participantId: 'meet-1', text: 'haan', at: 250 },
        { type: 'caption.observed', sessionId, text: 'kaun bola', at: 260 },
        { type: 'caption.observed', sessionId, text: '   ', at: 270 },
        {
          type: 'participant.joined',
          sessionId,
          participantId: 'meet-1',
          displayName: 'Neha K',
          at: 300,
        },
      ];
      for (const [seq, event] of events.entries()) {
        client.socket.send(JSON.stringify({ type: 'event', seq, event }));
      }
      const logged = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      client.socket.send(JSON.stringify({ type: 'control', action: 'end', at: 3000 }));
      expect(await client.closed).toBe(1000);
      // §20 latency fields on the session-end line (log-based metrics read them).
      const ended = logged.mock.calls
        .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
        .find((line) => line.message === 'stream.ended');
      logged.mockRestore();
      expect(ended).toMatchObject({ sttFinalCount: 3, remoteSegmentCount: 3 });
      expect(ended?.speakerMarkCount).toBeGreaterThanOrEqual(1);
      expect(ended?.speakerNameCount).toBe(2);
      expect(ended?.sttFinalP95Ms).toEqual(expect.any(Number));
      expect(ended?.ackLagP95Ms).toEqual(expect.any(Number));

      // The same token cannot be used twice (single use, ADR-0004 §4.4).
      const replay = new Client(host, token);
      await expect(replay.opened).rejects.toThrow('401');

      expect(opened[0]?.keyterms).toEqual(['Minutes']);
      expect(opened[0]?.language).toBe('english');
      // Names seen in the call reach the open stream as vocabulary updates (names first, the
      // glossary last: providers trim from the end, scale plan step 6).
      expect(updates.at(-1)).toEqual(['Neha', 'Neha K', 'Minutes']);
      const rows = await env.db.inWorkspace(workspaceId, async (tx) => ({
        segments: await tx
          .selectFrom('transcriptSegments')
          .select(['text', 'meetingId', 'lane'])
          .orderBy('startMs')
          .execute(),
        meeting: await tx
          .selectFrom('meetings')
          .select(['status', 'endedAt'])
          .where('id', '=', meetingId)
          .executeTakeFirstOrThrow(),
        usage: await tx.selectFrom('usageRecords').select(['sttSecondsThem']).execute(),
        participants: await tx
          .selectFrom('participants')
          .select(['displayName', 'externalId'])
          .execute(),
        signals: await tx.selectFrom('speakerSignals').select(['externalId', 'atMs']).execute(),
        captions: await tx
          .selectFrom('captionSignals')
          .select(['externalId', 'atMs', 'text'])
          .orderBy('atMs')
          .execute(),
        audio: await tx
          .selectFrom('audioAssets')
          .select(['lane', 'storageKey', 'durationMs', 'deleteAfter'])
          .execute(),
      }));
      // Retention (D-02) works on these rows; the pipeline sets delete_after after the notes.
      expect(rows.audio).toEqual([
        {
          lane: 'them',
          storageKey: `ws/${workspaceId}/meetings/${meetingId}/audio/them/`,
          durationMs: expect.any(Number),
          deleteAfter: null,
        },
      ]);
      expect(rows.participants).toEqual([{ displayName: 'Neha K', externalId: 'meet-1' }]);
      expect(rows.signals).toEqual([{ externalId: 'meet-1', atMs: 200 }]);
      expect(rows.captions).toEqual([
        { externalId: 'meet-1', atMs: 250, text: 'haan' },
        { externalId: null, atMs: 260, text: 'kaun bola' },
      ]);
      expect(rows.segments).toEqual([
        { text: 'line 1', meetingId, lane: 'them' },
        { text: 'line 2', meetingId, lane: 'them' },
        { text: 'line 3', meetingId, lane: 'them' },
      ]);
      expect(rows.meeting.status).toBe('processing');
      expect(rows.meeting.endedAt).not.toBeNull();
      expect(rows.usage).toEqual([{ sttSecondsThem: '3.000' }]);
    } finally {
      await env.close();
    }
  });

  it('admits only the pinned extension origin when an allow-list is set (deployed)', async () => {
    const streamTokens = new TokenService(await loadKeyRing([await generateSigningJwk('k1')]));
    const registry = new MemorySessionRegistry();
    const r = record();
    await registry.create(r);
    const pinned = 'chrome-extension://hjimcofnjnikbeepahmclaniopbnhbbe';
    const host = await listen(
      createGateway({
        store: new MemoryChunkStore(),
        stt: null,
        devEndpoints: false,
        registry,
        streamTokens,
        allowedOrigins: [pinned],
      }),
    );
    const token = async () =>
      (
        await streamTokens.issueStreamToken({
          sessionId: r.sessionId,
          workspaceId: r.workspaceId,
          lanes: ['me'],
        })
      ).token;
    const open = (origin: string | undefined, t: string) =>
      new Promise<number>((resolve) => {
        const ws = new WebSocket(`ws://${host}/v1/stream`, [SUBPROTOCOL, `token.${t}`], {
          ...(origin === undefined ? {} : { origin }),
        });
        ws.once('open', () => {
          ws.close();
          resolve(101);
        });
        ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        ws.once('error', () => undefined);
      });
    expect(await open('chrome-extension://otherextensionidotherextensionid', await token())).toBe(
      403,
    );
    expect(await open(undefined, await token())).toBe(403);
    expect(await open(pinned, await token())).toBe(101);
  });

  it('refuses dev tokens when dev endpoints are off, and tokens for another workspace', async () => {
    const streamTokens = new TokenService(await loadKeyRing([await generateSigningJwk('k1')]));
    const registry = new MemorySessionRegistry();
    const r = record();
    await registry.create(r);
    const host = await listen(
      createGateway({
        store: new MemoryChunkStore(),
        stt: null,
        devEndpoints: false,
        registry,
        streamTokens,
      }),
    );
    const wrong = await streamTokens.issueStreamToken({
      sessionId: r.sessionId,
      workspaceId: 'ws_other',
      lanes: ['me'],
    });
    await expect(new Client(host, wrong.token).opened).rejects.toThrow('401');
    await expect(new Client(host, 'dev-token').opened).rejects.toThrow('401');
    const right = await streamTokens.issueStreamToken({
      sessionId: r.sessionId,
      workspaceId: r.workspaceId,
      lanes: ['me'],
    });
    const ok = new Client(host, right.token);
    await ok.opened;
    ok.socket.close();
  });
});
