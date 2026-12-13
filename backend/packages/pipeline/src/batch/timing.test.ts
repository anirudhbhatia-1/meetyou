import { expect, it } from 'vitest';

import { TimeMap } from './lane-audio.ts';
import { toSegments } from './task.ts';

it('ends a word at the pause and starts the next word after the pause', () => {
  const time = new TimeMap([
    { fileMs: 0, sessionMs: 0, durationMs: 1000 },
    { fileMs: 1000, sessionMs: 31000, durationMs: 1000 },
  ]);
  const words = [
    { text: 'Before', startMs: 500, endMs: 1000 },
    { text: 'After', startMs: 1000, endMs: 1500 },
  ];
  for (const lane of ['me', 'them'] as const) {
    const parts = toSegments(
      'ws',
      'mtg',
      lane,
      [{ text: 'Before After', startMs: 500, endMs: 1500, words }],
      time,
    );
    expect(parts.map((s) => [s.text, s.startMs, s.endMs])).toEqual([
      ['Before', 500, 1000],
      ['After', 31000, 31500],
    ]);
  }
});

it('keeps every word inside its own speaker range during overlap', () => {
  const parts = toSegments(
    'ws',
    'mtg',
    'them',
    [
      {
        text: 'First words. Yes.',
        startMs: 0,
        endMs: 900,
        words: [
          { text: 'First', speaker: 0, startMs: 100, endMs: 600 },
          { text: 'words.', speaker: 0, startMs: 0, endMs: 400 },
          { text: 'Yes.', speaker: 1, startMs: 350, endMs: 900 },
        ],
      },
    ],
    new TimeMap([]),
  );
  expect(parts.map((s) => [s.text, s.startMs, s.endMs])).toEqual([
    ['First words.', 0, 600],
    ['Yes.', 350, 900],
  ]);
});

it('expands an unsplit segment to enclose outlying word times', () => {
  const batch = [
    {
      text: 'Please do not ship today.',
      startMs: 3_750,
      endMs: 4_000,
      words: [
        { text: 'Please', startMs: 500, endMs: 800 },
        { text: 'ship', startMs: 3_900, endMs: 5_500 },
      ],
    },
  ];
  for (const lane of ['me', 'them'] as const) {
    const parts = toSegments('ws', 'mtg', lane, batch, new TimeMap([]));
    expect(parts).toMatchObject([
      { startMs: 500, endMs: 5_500, rawText: batch[0]?.text, words: batch[0]?.words },
    ]);
    expect(parts[0]?.spansPause).toBeUndefined();
  }
});

it('flags untimed text across a pause but keeps the text available for an empty lane', () => {
  const time = new TimeMap([
    { fileMs: 0, sessionMs: 0, durationMs: 1000 },
    { fileMs: 1000, sessionMs: 31000, durationMs: 1000 },
  ]);
  const parts = toSegments(
    'ws',
    'mtg',
    'them',
    [
      { text: 'Before', startMs: 500, endMs: 1000, words: [] },
      { text: 'Across the break', startMs: 500, endMs: 1500, words: [] },
      { text: 'After', startMs: 1000, endMs: 1000, words: [] },
    ],
    time,
  );
  expect(parts.map((s) => [s.text, s.startMs, s.endMs, s.spansPause])).toEqual([
    ['Before', 500, 1000, undefined],
    ['Across the break', 500, 31500, true],
    ['After', 31000, 31000, undefined],
  ]);
});

it('preserves partial word timing and the full unnamed text across a pause', () => {
  const time = new TimeMap([
    { fileMs: 0, sessionMs: 0, durationMs: 1000 },
    { fileMs: 1000, sessionMs: 31000, durationMs: 1000 },
  ]);
  const parts = toSegments(
    'ws',
    'mtg',
    'them',
    [
      {
        text: 'Before the break. After.',
        startMs: 500,
        endMs: 1500,
        speaker: 0,
        words: [
          { text: 'Before', speaker: 0, startMs: 500, endMs: 1000 },
          { text: 'After.', speaker: 1, startMs: 1000, endMs: 1500 },
        ],
      },
    ],
    time,
  );
  expect(parts.map((s) => [s.rawText, s.startMs, s.endMs, s.spansPause, s.cluster])).toEqual([
    ['Before the break. After.', 500, 31500, true, undefined],
  ]);
  expect(parts[0]?.speakerClusterId).toBeUndefined();
  expect(parts[0]?.words?.map((word) => [word.startMs, word.endMs])).toEqual([
    [500, 1000],
    [31000, 31500],
  ]);
});

it('keeps the voice of an unsplittable line cut only by a pause', () => {
  const time = new TimeMap([
    { fileMs: 0, sessionMs: 0, durationMs: 1000 },
    { fileMs: 1000, sessionMs: 31000, durationMs: 1000 },
  ]);
  const parts = toSegments(
    'ws',
    'mtg',
    'them',
    [
      {
        text: 'Before the break. After.',
        startMs: 500,
        endMs: 1500,
        speaker: 0,
        words: [
          { text: 'Before', speaker: 0, startMs: 500, endMs: 1000 },
          { text: 'After.', speaker: 0, startMs: 1000, endMs: 1500 },
        ],
      },
    ],
    time,
  );
  expect(parts).toHaveLength(1);
  expect(parts[0]?.rawText).toBe('Before the break. After.');
  expect(parts[0]?.spansPause).toBe(true);
  expect(parts[0]?.cluster).toMatch(/^batch_.+_spk_1$/);
  expect(parts[0]?.speakerClusterId).toBe(parts[0]?.cluster);
});

it('flags an unsplittable pause when only the first word has timing', () => {
  const time = new TimeMap([
    { fileMs: 0, sessionMs: 0, durationMs: 1000 },
    { fileMs: 1000, sessionMs: 31000, durationMs: 1000 },
  ]);
  const parts = toSegments(
    'ws',
    'mtg',
    'them',
    [
      {
        text: 'Before the break. After.',
        startMs: 500,
        endMs: 1500,
        words: [{ text: 'Before', speaker: 0, startMs: 500, endMs: 1000 }],
      },
    ],
    time,
  );
  expect(parts.map((s) => [s.rawText, s.startMs, s.endMs, s.spansPause, s.cluster])).toEqual([
    ['Before the break. After.', 500, 31500, true, undefined],
  ]);
});

it('splits complete multilingual turns despite formatting differences in timed words', () => {
  const parts = toSegments(
    'ws',
    'mtg',
    'them',
    [
      {
        text: 'कल, फ़ाइल भेजना।\u00a0“FOLLOW-UP!”',
        startMs: 0,
        endMs: 900,
        words: [
          { text: 'कल', speaker: 0, startMs: 0, endMs: 200 },
          { text: 'फ़ाइल', speaker: 0, startMs: 200, endMs: 400 },
          { text: 'भेजना', speaker: 0, startMs: 400, endMs: 600 },
          { text: 'follow up', speaker: 1, startMs: 600, endMs: 900 },
        ],
      },
    ],
    new TimeMap([]),
  );
  expect(parts.map((s) => s.rawText)).toEqual(['कल फ़ाइल भेजना', 'follow up']);
  expect(parts[0]?.cluster).toMatch(/_spk_1$/);
  expect(parts[1]?.cluster).toMatch(/_spk_2$/);
});

it('uses the timed speaker for a complete single run and the provider turn speaker otherwise', () => {
  const parts = toSegments(
    'ws',
    'mtg',
    'them',
    ['Agreed.', 'Agreed before lunch.'].map((text) => ({
      text,
      startMs: 0,
      endMs: 900,
      speaker: 0,
      words: [{ text: 'Agreed.', speaker: 2, startMs: 0, endMs: 900 }],
    })),
    new TimeMap([]),
  );
  expect(parts.map((s) => s.rawText)).toEqual(['Agreed.', 'Agreed before lunch.']);
  expect(parts[0]?.cluster).toMatch(/_spk_3$/);
  expect(parts[1]?.cluster).toMatch(/_spk_1$/);
});
