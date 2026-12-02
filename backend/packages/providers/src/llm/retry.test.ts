import { describe, expect, it } from 'vitest';

import { withRetry } from './retry.ts';
import { LlmHttpError, LlmRefusedError, type LlmProvider } from './types.ts';

const request = { system: 's', input: 'i', jsonSchema: {}, temperature: 0, maxTokens: 10 };
const ok = {
  json: { ok: true },
  usage: { inputTokens: 1, outputTokens: 1, thinkingTokens: 0 },
  model: 'm',
};

function scripted(outcomes: (Error | 'ok')[]): LlmProvider & { calls: number } {
  const provider = {
    name: 'fake',
    model: 'm',
    calls: 0,
    generateStructured() {
      const next = outcomes[provider.calls] ?? 'ok';
      provider.calls += 1;
      return next === 'ok' ? Promise.resolve(ok) : Promise.reject(next);
    },
  };
  return provider;
}

describe('withRetry (S5-H4)', () => {
  const policy = { attempts: 3, baseDelayMs: 1_000, maxDelayMs: 10_000 };

  it('retries 429/5xx with doubling waits, honouring Retry-After, then answers', async () => {
    const waits: number[] = [];
    const inner = scripted([new LlmHttpError(503), new LlmHttpError(429, 4_000), 'ok']);
    const llm = withRetry(
      inner,
      policy,
      (ms) => Promise.resolve(waits.push(ms)),
      () => 0,
    );
    await expect(llm.generateStructured(request)).resolves.toEqual(ok);
    expect(inner.calls).toBe(3);
    expect(waits).toEqual([1_000, 4_000]);
  });

  it('gives up after the last attempt and caps each wait', async () => {
    const waits: number[] = [];
    const inner = scripted([
      new LlmHttpError(503, 60_000),
      new LlmHttpError(503),
      new LlmHttpError(503),
    ]);
    const llm = withRetry(
      inner,
      policy,
      (ms) => Promise.resolve(waits.push(ms)),
      () => 0,
    );
    await expect(llm.generateStructured(request)).rejects.toMatchObject({ status: 503 });
    expect(inner.calls).toBe(3);
    expect(waits).toEqual([10_000, 2_000]);
  });

  it('does not retry a bad request or a refusal', async () => {
    for (const error of [new LlmHttpError(400), new LlmRefusedError('SAFETY')]) {
      const inner = scripted([error]);
      const llm = withRetry(
        inner,
        policy,
        () => Promise.resolve(),
        () => 0,
      );
      await expect(llm.generateStructured(request)).rejects.toBe(error);
      expect(inner.calls).toBe(1);
    }
  });
});
