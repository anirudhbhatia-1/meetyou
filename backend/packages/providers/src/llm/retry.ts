import { setTimeout as sleep } from 'node:timers/promises';

import { LlmHttpError, type LlmProvider } from './types.ts';

export interface RetryPolicy {
  /** Calls in all, the first included. */
  attempts: number;
  /** Wait before the second call; doubles after each retry. */
  baseDelayMs: number;
  /** Longest single wait, Retry-After included. */
  maxDelayMs: number;
}

/**
 * Short waits keep "Ask this meeting" responsive. The summary job also has the queue's backoff
 * (8 attempts) behind this.
 */
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  attempts: 3,
  baseDelayMs: 1_000,
  maxDelayMs: 10_000,
};

/**
 * Retries the same model on rate limits and server errors (429/5xx) with exponential backoff and
 * jitter, honouring a numeric Retry-After (S5-H4). Every other failure is returned at once.
 */
export function withRetry(
  provider: LlmProvider,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  wait: (ms: number) => Promise<unknown> = sleep,
  random: () => number = Math.random,
): LlmProvider {
  return {
    name: provider.name,
    model: provider.model,
    async generateStructured(request) {
      for (let attempt = 1; ; attempt += 1) {
        try {
          return await provider.generateStructured(request);
        } catch (error) {
          if (!(error instanceof LlmHttpError) || !error.retryable) throw error;
          if (attempt >= policy.attempts) throw error;
          const backoff = policy.baseDelayMs * 2 ** (attempt - 1);
          // Up to 25% jitter, so replicas that failed together do not retry together.
          const jittered = backoff * (1 + random() * 0.25);
          await wait(Math.min(policy.maxDelayMs, Math.max(jittered, error.retryAfterMs ?? 0)));
        }
      }
    },
  };
}
