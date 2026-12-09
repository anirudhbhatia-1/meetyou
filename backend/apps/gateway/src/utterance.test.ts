import type { SttResult } from '@meetyou/providers';
import { describe, expect, it } from 'vitest';

import { MAX_UTTERANCE_MS, UtteranceBuffer } from './utterance.ts';

const final = (
  text: string,
  startMs: number,
  endMs: number,
  speechFinal: boolean | undefined,
  extra: Partial<SttResult> = {},
): SttResult => ({
  final: true,
  text,
  startMs,
  endMs,
  ...(speechFinal === undefined ? {} : { speechFinal }),
  ...extra,
});

describe('UtteranceBuffer (scale plan step 1)', () => {
  it('joins the finals of one utterance and releases it at speech_final', () => {
    const buffer = new UtteranceBuffer();
    const word = (text: string, startMs: number, speaker: number) => ({
      text,
      startMs,
      endMs: startMs + 300,
      speaker,
    });
    expect(
      buffer.add(final('kal ka', 0, 700, false, { language: 'hi', words: [word('kal', 0, 0)] })),
    ).toBeNull();
    expect(buffer.peek()?.text).toBe('kal ka');
    const done = buffer.add(
      final('release Friday hai', 800, 2_100, true, {
        language: 'hi',
        words: [word('release', 800, 0), word('Friday', 1_200, 1)],
      }),
    );
    expect(done).toEqual({
      final: true,
      speechFinal: true,
      text: 'kal ka release Friday hai',
      startMs: 0,
      endMs: 2_100,
      language: 'hi',
      words: [word('kal', 0, 0), word('release', 800, 0), word('Friday', 1_200, 1)],
    });
    expect(buffer.peek()).toBeNull();
  });

  it('passes a final through at once when the provider does not mark utterance ends', () => {
    const buffer = new UtteranceBuffer();
    expect(buffer.add(final('haan theek hai', 200, 900, undefined))).toMatchObject({
      text: 'haan theek hai',
      startMs: 200,
      endMs: 900,
    });
    expect(buffer.flush()).toBeNull();
  });

  it('stores a monologue once it reaches the length limit, and flushes on demand', () => {
    const buffer = new UtteranceBuffer();
    expect(buffer.add(final('first part', 0, MAX_UTTERANCE_MS - 1_000, false))).toBeNull();
    expect(
      buffer.add(final('second part', MAX_UTTERANCE_MS - 1_000, MAX_UTTERANCE_MS, false)),
    ).toMatchObject({ text: 'first part second part', endMs: MAX_UTTERANCE_MS });
    expect(buffer.add(final('third', 16_000, 16_500, false))).toBeNull();
    expect(buffer.flush()).toMatchObject({ text: 'third', speechFinal: true });
    expect(buffer.flush()).toBeNull();
  });
});
