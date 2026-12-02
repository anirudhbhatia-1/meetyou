import process from 'node:process';

import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import { IN_FLIGHT_TTL_MS, MemoryIdempotencyStore } from './middleware/idempotency.ts';
import {
  MemoryRateLimitStore,
  rateLimitPlugin,
  type RateLimitStore,
} from './middleware/rate-limit.ts';
import {
  connectRedis,
  RedisIdempotencyStore,
  RedisRateLimitStore,
} from './middleware/redis-stores.ts';
import type { IdempotencyStore } from './middleware/idempotency.ts';

async function rateLimitContract(
  store: RateLimitStore,
  key: string,
  now: () => number = Date.now,
): Promise<void> {
  expect((await store.hit(key, 60_000)).count).toBe(1);
  expect((await store.hit(key, 60_000)).count).toBe(2);
  const third = await store.hit(key, 60_000);
  expect(third.count).toBe(3);
  expect(third.resetAt).toBeGreaterThan(now());
  // Separate keys, separate windows.
  expect((await store.hit(`${key}:other`, 60_000)).count).toBe(1);
}

async function idempotencyContract(store: IdempotencyStore, key: string): Promise<void> {
  expect(await store.get(key)).toBeNull();
  expect(await store.setInFlight(key, IN_FLIGHT_TTL_MS)).toBe(true);
  // A second request with the same key does not get the lock.
  expect(await store.setInFlight(key, IN_FLIGHT_TTL_MS)).toBe(false);
  expect(await store.get(key)).toMatchObject({ status: 'in_flight' });
  const response = {
    statusCode: 201,
    headers: { 'content-type': 'application/json' },
    payload: '{}',
  };
  await store.setCompleted(key, response);
  expect(await store.get(key)).toMatchObject({ status: 'completed', response });
  await store.clear(key);
  expect(await store.get(key)).toBeNull();
}

describe('shared API state (S5-H2)', () => {
  it('memory stores: fixed windows and idempotency locks', async () => {
    let now = 1_000;
    const rates = new MemoryRateLimitStore(() => now);
    await rateLimitContract(rates, 'rule:ws_1', () => now);
    now += 60_001;
    expect((await rates.hit('rule:ws_1', 60_000)).count).toBe(1);
    await idempotencyContract(new MemoryIdempotencyStore(), 'ws_1:key');
  });

  it('a failing store lets requests through instead of failing them', async () => {
    const app = Fastify();
    const broken: RateLimitStore = { hit: () => Promise.reject(new Error('redis down')) };
    await app.register(rateLimitPlugin, { store: broken });
    app.get(
      '/limited',
      { preHandler: app.rateLimit({ name: 'x', limit: 1, windowMs: 60_000, by: 'ip' }) },
      () => ({ ok: true }),
    );
    expect((await app.inject({ url: '/limited' })).statusCode).toBe(200);
    expect((await app.inject({ url: '/limited' })).statusCode).toBe(200);
    await app.close();
  });

  it('limits across instances that share one store', async () => {
    const store = new MemoryRateLimitStore();
    const make = async () => {
      const app = Fastify();
      await app.register(rateLimitPlugin, { store });
      app.get(
        '/limited',
        { preHandler: app.rateLimit({ name: 'y', limit: 2, windowMs: 60_000, by: 'ip' }) },
        () => ({ ok: true }),
      );
      return app;
    };
    const [a, b] = await Promise.all([make(), make()]);
    expect((await a.inject({ url: '/limited' })).statusCode).toBe(200);
    expect((await b.inject({ url: '/limited' })).statusCode).toBe(200);
    const third = await a.inject({ url: '/limited' });
    expect(third.statusCode).toBe(429);
    expect(third.headers['retry-after']).toBeDefined();
    await Promise.all([a.close(), b.close()]);
  });

  // Runs against a real Redis when REDIS_URL is set (local `redis-server`; Managed Redis in staging).
  it.runIf(process.env.REDIS_URL !== undefined)('redis stores: same contracts', async () => {
    const redis = connectRedis(process.env.REDIS_URL ?? '');
    await redis.connect();
    try {
      const prefix = `test:${Date.now()}:`;
      await rateLimitContract(new RedisRateLimitStore(redis, `${prefix}rl:`), 'rule:ws_1');
      await idempotencyContract(new RedisIdempotencyStore(redis, `${prefix}idem:`), 'ws_1:key');
    } finally {
      await redis.quit();
    }
  });
});
