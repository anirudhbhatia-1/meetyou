import type { SttResult } from '@meetyou/providers';
import { describe, expect, it } from 'vitest';

import { MAX_UTTERANCE_MS, UTTERANCE_GAP_MS, UtteranceBuffer } from './utterance.ts';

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
  it('joins the finals of one utterance across speech_final and releases it on flush', () => {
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
    expect(
      buffer.add(
        final('release Friday hai', 800, 2_100, true, {
          language: 'hi',
          words: [word('release', 800, 0), word('Friday', 1_200, 1)],
        }),
      ),
    ).toBeNull();
    const done = buffer.flush();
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

  it('keeps a sentence whole across short endpointing pauses (staging lines stopped under 5 s)', () => {
    const buffer = new UtteranceBuffer();
    expect(buffer.add(final('to main ye keh raha tha', 0, 1_800, true))).toBeNull();
    expect(buffer.add(final('ki release', 2_200, 3_000, true))).toBeNull();
    expect(buffer.add(final('Friday ko karte hain', 3_400, 5_600, true))).toBeNull();
    expect(buffer.flush()).toMatchObject({
      text: 'to main ye keh raha tha ki release Friday ko karte hain',
      startMs: 0,
      endMs: 5_600,
    });
  });

  it('starts a new line after a pause of UTTERANCE_GAP_MS and keeps the new final held', () => {
    const buffer = new UtteranceBuffer();
    expect(buffer.add(final('pehli baat', 0, 1_000, true))).toBeNull();
    expect(buffer.add(final('doosri baat', 1_000 + UTTERANCE_GAP_MS, 3_500, false))).toMatchObject({
      text: 'pehli baat',
      endMs: 1_000,
    });
    expect(buffer.peek()).toMatchObject({ text: 'doosri baat', startMs: 2_000 });
  });

  it('reuses the merged utterance until an append, a gap, or a flush', () => {
    const buffer = new UtteranceBuffer();
    buffer.add(final('first', 0, 800, false));
    const first = buffer.peek();
    expect(buffer.peek()).toBe(first);

    buffer.add(final('part', 900, 1_600, false));
    const joined = buffer.peek();
    expect(joined).toMatchObject({ text: 'first part', endMs: 1_600 });
    expect(buffer.peek()).toBe(joined);

    expect(buffer.add(final('next line', 1_600 + UTTERANCE_GAP_MS, 3_100, false))).toBe(joined);
    const next = buffer.peek();
    expect(next).toMatchObject({ text: 'next line', startMs: 2_600 });
    expect(buffer.flush()).toBe(next);
    expect(buffer.peek()).toBeNull();
  });
});
