import { describe, expect, it } from 'vitest';

import { captionMarks, captionSpan, missingCaptionLines } from './captions.ts';

describe('Meet captions as a signal (ADR-0015)', () => {
  it('estimates a span from the word count, capped at 8 s', () => {
    expect(captionSpan({ externalId: 'a', atMs: 1_000, text: 'kal release hai' })).toEqual({
      startMs: 1_000,
      endMs: 2_050,
    });
    const long = Array.from({ length: 60 }, () => 'word').join(' ');
    expect(captionSpan({ externalId: 'a', atMs: 0, text: long }).endMs).toBe(8_000);
  });

  it('turns a caption with a speaker into marks every second; none without a speaker', () => {
    const marks = captionMarks([
      { externalId: 'meet-1', atMs: 0, text: 'one two three four five six seven' },
      { externalId: null, atMs: 9_000, text: 'nobody knows who said this' },
    ]);
    expect(marks).toEqual([
      { externalId: 'meet-1', atMs: 0 },
      { externalId: 'meet-1', atMs: 1_000 },
      { externalId: 'meet-1', atMs: 2_000 },
    ]);
  });

  it('finds caption lines the stored transcript mostly lacks, across scripts', () => {
    const stored = [
      { startMs: 0, endMs: 3_000, text: 'Razorpay ka payment flow theek hai' },
      { startMs: 10_000, endMs: 12_000, text: 'कल रिलीज़ है' },
    ];
    const missing = missingCaptionLines(
      [
        // Mostly in the transcript: not missing.
        { externalId: 'a', atMs: 500, text: 'payment flow theek hai' },
        // Lost to overlap: nothing like it nearby.
        { externalId: 'b', atMs: 1_000, text: 'refund wala bug bhi dekhna padega' },
        // Same words in Devanagari in the transcript: present.
        { externalId: 'c', atMs: 10_200, text: 'kal release hai' },
        // Too short to judge.
        { externalId: 'd', atMs: 20_000, text: 'haan ok' },
      ],
      stored,
    );
    expect(missing.map((line) => line.externalId)).toEqual(['b']);
  });
});
