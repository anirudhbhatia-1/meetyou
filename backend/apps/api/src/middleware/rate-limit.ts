import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';

import { AppError } from '../errors.ts';

/**
 * Small fixed-window rate limiter (2026-11-09 audit: auth, sessions, exports, search and
 * regenerate were unmetered). Counts live in a `RateLimitStore`: Redis when deployed, so every API
 * replica shares one budget (S5-H2), and memory in local dev and tests.
 */
export interface RateRule {
  /** Separate buckets per rule name. */
  name: string;
  limit: number;
  windowMs: number;
  /** `workspace` needs requireAuth before this hook; it falls back to the IP. */
  by: 'ip' | 'workspace';
}

type Hook = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

/** One fixed window per key: the hit count so far (this hit included) and when it resets. */
export interface RateLimitStore {
  hit(key: string, windowMs: number): Promise<{ count: number; resetAt: number }>;
}

/** Above this many live buckets, expired ones are swept on the next hit. */
const SWEEP_AT = 10_000;

/** Per process: right for one instance, local dev and tests. */
export class MemoryRateLimitStore implements RateLimitStore {
  readonly #windows = new Map<string, { count: number; resetAt: number }>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  hit(key: string, windowMs: number): Promise<{ count: number; resetAt: number }> {
    const at = this.#now();
    if (this.#windows.size > SWEEP_AT) {
      for (const [k, w] of this.#windows) if (w.resetAt <= at) this.#windows.delete(k);
    }
    const current = this.#windows.get(key);
    if (current === undefined || current.resetAt <= at) {
      const fresh = { count: 1, resetAt: at + windowMs };
      this.#windows.set(key, fresh);
      return Promise.resolve({ ...fresh });
    }
    current.count += 1;
    return Promise.resolve({ ...current });
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    rateLimit: (rule: RateRule) => Hook;
  }
}

class TooManyRequestsError extends AppError {
  constructor(retryAfterS: number) {
    super(429, 'rate_limited', `rate limited, retry in ${retryAfterS}s`, true);
  }
}

const rateLimitPluginAsync: FastifyPluginAsync<{
  now?: () => number;
  store?: RateLimitStore;
}> = async (fastify, options) => {
  const now = options.now ?? Date.now;
  const store = options.store ?? new MemoryRateLimitStore(now);

  fastify.decorate('rateLimit', (rule: RateRule): Hook => {
    return async (request, reply) => {
      const scope = rule.by === 'workspace' ? (request.workspaceId ?? request.ip) : request.ip;
      let current: { count: number; resetAt: number };
      try {
        current = await store.hit(`${rule.name}:${scope}`, rule.windowMs);
      } catch (error: unknown) {
        // Fail open: a Redis outage must not take the whole API down with it.
        request.log.warn(
          { rule: rule.name, code: error instanceof Error ? error.name : 'unknown' },
          'rate_limit.store_failed',
        );
        return;
      }
      if (current.count > rule.limit) {
        const retryAfterS = Math.max(1, Math.ceil((current.resetAt - now()) / 1000));
        reply.header('retry-after', String(retryAfterS));
        throw new TooManyRequestsError(retryAfterS);
      }
    };
  });
};

export const rateLimitPlugin = fp(rateLimitPluginAsync, { name: 'rate-limit' });
