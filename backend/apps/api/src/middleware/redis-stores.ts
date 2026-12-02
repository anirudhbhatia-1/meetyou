import { Redis } from 'ioredis';

import type { CachedResponse, IdempotencyRecord, IdempotencyStore } from './idempotency.ts';
import { DEFAULT_IDEMPOTENCY_TTL_MS } from './idempotency.ts';
import type { RateLimitStore } from './rate-limit.ts';

/**
 * Shared API state on Redis (S5-H2): rate-limit windows and idempotency records, so every API
 * replica sees the same counts and the same cached replies. The gateway's session registry uses
 * the same Redis (ARCHITECTURE §6.2).
 */
export function connectRedis(url: string): Redis {
  // Commands fail fast instead of queueing forever while Redis is unreachable.
  return new Redis(url, { maxRetriesPerRequest: 2, lazyConnect: true });
}

/** INCR then the window's expiry on the first hit, in one round trip; returns [count, pttl]. */
const HIT_SCRIPT = `local c = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {c, ttl}`;

export class RedisRateLimitStore implements RateLimitStore {
  readonly #redis: Redis;
  readonly #prefix: string;
  readonly #now: () => number;

  constructor(redis: Redis, prefix = 'minutes:rl:', now: () => number = Date.now) {
    this.#redis = redis;
    this.#prefix = prefix;
    this.#now = now;
  }

  async hit(key: string, windowMs: number): Promise<{ count: number; resetAt: number }> {
    const result = (await this.#redis.eval(
      HIT_SCRIPT,
      1,
      `${this.#prefix}${key}`,
      String(Math.max(1, Math.ceil(windowMs))),
    )) as [number, number];
    const [count, ttl] = result;
    return { count, resetAt: this.#now() + ttl };
  }
}

export class RedisIdempotencyStore implements IdempotencyStore {
  readonly #redis: Redis;
  readonly #prefix: string;
  readonly #now: () => number;

  constructor(redis: Redis, prefix = 'minutes:idem:', now: () => number = Date.now) {
    this.#redis = redis;
    this.#prefix = prefix;
    this.#now = now;
  }

  async get(key: string): Promise<IdempotencyRecord | null> {
    const raw = await this.#redis.get(`${this.#prefix}${key}`);
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as IdempotencyRecord;
    } catch {
      return null;
    }
  }

  async setInFlight(key: string, ttlMs: number = DEFAULT_IDEMPOTENCY_TTL_MS): Promise<boolean> {
    const record: IdempotencyRecord = { status: 'in_flight', startedAt: this.#now() };
    const set = await this.#redis.set(
      `${this.#prefix}${key}`,
      JSON.stringify(record),
      'PX',
      Math.max(1, Math.ceil(ttlMs)),
      'NX',
    );
    return set === 'OK';
  }

  async setCompleted(
    key: string,
    response: CachedResponse,
    ttlMs: number = DEFAULT_IDEMPOTENCY_TTL_MS,
  ): Promise<void> {
    const record: IdempotencyRecord = { status: 'completed', completedAt: this.#now(), response };
    await this.#redis.set(
      `${this.#prefix}${key}`,
      JSON.stringify(record),
      'PX',
      Math.max(1, Math.ceil(ttlMs)),
    );
  }

  async clear(key: string): Promise<void> {
    await this.#redis.del(`${this.#prefix}${key}`);
  }
}
