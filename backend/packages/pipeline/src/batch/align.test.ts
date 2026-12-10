import { describe, expect, it } from 'vitest';

import {
  attributeLines,
  carryNames,
  coversSpeech,
  mapSegmentIds,
  lineEvidence,
  nameCoverageFor,
  planRemoteReplacement,
  speakerTurns,
  splitAtSpeakerChanges,
  textSimilarity,
  transcriptChange,
} from './align.ts';

it('rejects a severely shortened turn even when surrounding speech keeps the lane total high', () => {
  const early = {
    startMs: 0,
    endMs: 4000,
    text: 'We agreed to review the launch plan after lunch today',
  };
  const late = {
    startMs: 620000,
    endMs: 624000,
    text: 'Please send the final budget to the team on Friday',
  };
  expect(coversSpeech([early, late], [early, { ...late, text: 'Friday' }])).toBe(false);
  expect(
    coversSpeech([early, late], [early, { ...late, text: 'Send the final budget on Friday' }]),
  ).toBe(true);
});

it('does not use words from other turns as evidence for a missing short reply', () => {
  const lines = Array.from({ length: 9 }, (_, i) => ({
    startMs: i * 1000,
    endMs: (i + 1) * 1000,
    text: `update ${i}`,
  }));
  const remaining = lines.filter((_, i) => i !== 4);
  expect(
    coversSpeech(lines, [
      { startMs: 0, endMs: 9000, text: remaining.map((s) => s.text).join(' '), words: remaining },
    ]),
  ).toBe(false);
  expect(
    coversSpeech(lines, [
      { startMs: 0, endMs: 9000, text: lines.map((s) => s.text).join(' '), words: lines },
    ]),
  ).toBe(true);
});

describe('mapSegmentIds', () => {
  it('maps each old segment to the most-overlapping new one on its lane', () => {
    const map = mapSegmentIds(
      [
        { id: 'o1', lane: 'them', startMs: 0, endMs: 3_000 },
        { id: 'o2', lane: 'them', startMs: 3_000, endMs: 6_000 },
        { id: 'o3', lane: 'me', startMs: 2_000, endMs: 4_000 },
        { id: 'o4', lane: 'them', startMs: 20_000, endMs: 21_000 },
      ],
      [
        { id: 'n1', lane: 'them', startMs: 0, endMs: 5_500 },
        { id: 'n2', lane: 'them', startMs: 5_500, endMs: 9_000 },
        { id: 'n3', lane: 'me', startMs: 1_000, endMs: 5_000 },
      ],
    );
    expect(Object.fromEntries(map)).toEqual({ o1: 'n1', o2: 'n1', o3: 'n3', o4: 'n2' });
  });

  it('leaves a segment unmapped when its lane has no new segments', () => {
    expect(mapSegmentIds([{ id: 'o', lane: 'me', startMs: 0, endMs: 1 }], []).size).toBe(0);
  });
});

describe('speakerTurns', () => {
  it('starts a turn just before its signal and ends it at the next signal or after 4 s', () => {
    expect(
      speakerTurns([
        { externalId: 'neha', atMs: 10_000 },
        { externalId: 'sameer', atMs: 12_000 },
        { externalId: 'neha', atMs: 30_000 },
      ]),
    ).toEqual([
      { externalId: 'neha', startMs: 9_500, endMs: 11_500 },
      { externalId: 'sameer', startMs: 11_500, endMs: 16_000 },
      { externalId: 'neha', startMs: 29_500, endMs: 34_000 },
    ]);
  });

  it('lets two signals at the same instant share the turn', () => {
    const turns = speakerTurns([
      { externalId: 'a', atMs: 1_000 },
      { externalId: 'b', atMs: 1_000 },
    ]);
    expect(turns.map((t) => [t.startMs, t.endMs])).toEqual([
      [500, 5_000],
      [500, 5_000],
    ]);
  });
});

describe('attributeLines', () => {
  // Signals repeat about every 2 s while someone keeps talking (the extension's heartbeat).
  const talking = (externalId: string, fromMs: number, toMs: number) => {
    const out = [];
    for (let at = fromMs; at < toMs; at += 2_000) out.push({ externalId, atMs: at });
    return out;
  };
  const line = (
    id: string,
    startMs: number,
    endMs: number,
    voice: string | undefined = 'spk_1',
  ) => ({
    id,
    voice,
    startMs,
    endMs,
  });

  it('names each line of a three-person call after its own speaker, even in one cluster', () => {
    // Live diarization put Gaurav and Lakshya in one cluster (spk_1), Rohan in another.
    const signals = [
      ...talking('gaurav', 0, 6_000),
      ...talking('lakshya', 8_000, 12_000),
      ...talking('rohan', 13_000, 17_000),
      ...talking('gaurav', 18_000, 22_000),
    ];
    const names = attributeLines(
      [
        line('g1', 200, 5_800),
        line('l1', 8_300, 11_700),
        line('r1', 13_200, 16_800, 'spk_2'),
        line('g2', 18_200, 21_500),
      ],
      signals,
    );
    expect(Object.fromEntries(names)).toEqual({
      g1: 'gaurav',
      l1: 'lakshya',
      r1: 'rohan',
      g2: 'gaurav',
    });
  });

  it("never gives one person's name to a reply that had no signal of its own", () => {
    // The 2026-12-04 call: Gaurav spoke, the user asked Lakshya a question (the `me` lane, no
    // signal), and Lakshya's reply was never marked in Meet. The old 15 s turn named it Gaurav.
    const names = attributeLines(
      [line('g1', 0, 2_500), line('reply', 9_000, 11_000)],
      [{ externalId: 'gaurav', atMs: 300 }],
    );
    expect(Object.fromEntries(names)).toEqual({ g1: 'gaurav' });
  });

  it('leaves a line unnamed when the speaker switches in the middle of it', () => {
    // One provider result, one diarized voice, but Meet marked Gaurav and then Lakshya.
    const signals = [...talking('gaurav', 0, 3_000), ...talking('lakshya', 3_500, 7_000)];
    const names = attributeLines(
      [line('switch', 200, 6_800), line('after', 7_000, 8_500)],
      [...signals, { externalId: 'lakshya', atMs: 7_200 }],
    );
    expect(names.get('switch')).toBeUndefined();
    expect(names.get('after')).toBe('lakshya');
  });

  it('abstains when a brief interruption clips the line', () => {
    // Lakshya's mark trails the end of Gaurav's line by a few hundred ms.
    const signals = [...talking('gaurav', 0, 6_000), { externalId: 'lakshya', atMs: 5_900 }];
    expect(attributeLines([line('g', 100, 5_700)], signals).get('g')).toBeUndefined();
  });

  it('leaves overlapping speech unnamed', () => {
    // Gaurav and Rohan talk over each other: both are marked, every ~2 s, for the same stretch.
    const signals = [
      ...talking('gaurav', 0, 8_000),
      ...talking('rohan', 1_000, 8_000),
      ...talking('lakshya', 10_000, 14_000),
    ];
    const names = attributeLines(
      [line('overlap', 500, 7_500), line('l', 10_200, 13_800, 'spk_2')],
      signals,
    );
    expect(Object.fromEntries(names)).toEqual({ l: 'lakshya' });
  });

  it('does not chain names through adjacent lines with the same live voice', () => {
    // One signal at the start (an older recording without the repeat), then the same voice
    // goes on in the next lines without a pause.
    const names = attributeLines(
      [
        line('start', 0, 3_000),
        line('cont', 3_200, 8_000),
        line('cont2', 8_100, 12_000),
        line('otherVoice', 12_300, 14_000, 'spk_2'),
        line('afterPause', 17_000, 19_000),
      ],
      [{ externalId: 'gaurav', atMs: 200 }],
    );
    expect(Object.fromEntries(names)).toEqual({ start: 'gaurav' });
  });

  it('does not pick a side between opposing anchors around an unmarked line', () => {
    expect(
      Object.fromEntries(
        attributeLines(
          [line('a', 0, 3_000), line('middle', 3_200, 8_000), line('b', 8_200, 11_000)],
          [
            { externalId: 'a', atMs: 100 },
            { externalId: 'b', atMs: 8_200 },
          ],
        ),
      ),
    ).toEqual({ a: 'a', b: 'b' });
  });

  it('uses direct evidence before carry and keeps an existing assignment', () => {
    const signals = [{ externalId: 'b', atMs: 200 }];
    const lines = [
      { ...line('new', 0, 3_000), carried: 'a' },
      { ...line('existing', 0, 3_000), known: 'a' },
      { ...line('sparse', 4_000, 7_000), carried: 'a' },
    ];
    expect(Object.fromEntries(attributeLines(lines, signals))).toEqual({ new: 'b', existing: 'a' });
  });

  it('does not carry a name into a line where someone else was marked', () => {
    const names = attributeLines(
      [line('g', 0, 3_000), line('mixed', 3_100, 7_000)],
      [
        { externalId: 'gaurav', atMs: 200 },
        { externalId: 'gaurav', atMs: 4_000 },
        { externalId: 'lakshya', atMs: 5_000 },
      ],
    );
    expect(Object.fromEntries(names)).toEqual({ g: 'gaurav' });
  });

  it('preserves an existing assignment without spreading it', () => {
    const names = attributeLines(
      [{ ...line('renamed', 0, 3_000), known: 'neha' }, line('next', 3_100, 5_000)],
      [{ externalId: 'sameer', atMs: 20_000 }],
    );
    expect(Object.fromEntries(names)).toEqual({ renamed: 'neha' });
  });
});

describe('lineEvidence', () => {
  it('requires 80% union coverage and ignores duplicate marks in the coverage total', () => {
    const line = { startMs: 0, endMs: 5_000 };
    const turn = { externalId: 'a', startMs: 0, endMs: 3_999 };
    expect(lineEvidence(line, [turn, turn])).toBe('sparse');
    expect(lineEvidence(line, [{ ...turn, endMs: 4_000 }])).toEqual({
      person: 'a',
      coveredMs: 4_000,
    });
  });

  it('lets a line over 6 s keep its name with one missed heartbeat (70%), never a short one', () => {
    const long = { startMs: 0, endMs: 10_000 };
    const turn = (endMs: number) => [{ externalId: 'a', startMs: 0, endMs }];
    expect(lineEvidence(long, turn(6_999))).toBe('sparse');
    expect(lineEvidence(long, turn(7_000))).toEqual({ person: 'a', coveredMs: 7_000 });
    const six = { startMs: 0, endMs: 6_000 };
    expect(lineEvidence(six, turn(4_799))).toBe('sparse');
    expect(lineEvidence(six, turn(4_800))).toEqual({ person: 'a', coveredMs: 4_800 });
    expect(nameCoverageFor(6_000)).toBe(0.8);
    expect(nameCoverageFor(6_001)).toBe(0.7);
    expect(
      lineEvidence(long, [...turn(7_000), { externalId: 'b', startMs: 9_000, endMs: 9_200 }]),
    ).toBe('mixed');
  });

  it('vetoes a name for a brief interruption or competing overlap', () => {
    const line = { startMs: 0, endMs: 10_000 };
    const long = { externalId: 'a', startMs: 0, endMs: 9_900 };
    expect(lineEvidence(line, [long, { externalId: 'b', startMs: 9_900, endMs: 10_000 }])).toBe(
      'mixed',
    );
    expect(lineEvidence(line, [long, { externalId: 'b', startMs: 5_000, endMs: 5_100 }])).toBe(
      'mixed',
    );
  });
});

describe('splitAtSpeakerChanges', () => {
  // Words every 400 ms (350 ms long) from `fromMs`.
  const words = (fromMs: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      startMs: fromMs + i * 400,
      endMs: fromMs + i * 400 + 350,
    }));
  const turn = (externalId: string, startMs: number, endMs: number) => ({
    externalId,
    startMs,
    endMs,
  });

  it('cuts a line where the mark moves from one person to the next', () => {
    expect(
      splitAtSpeakerChanges(words(0, 10), [
        turn('gaurav', 0, 2_000),
        turn('lakshya', 2_000, 6_000),
      ]),
    ).toEqual([
      { from: 0, to: 5, person: 'gaurav' },
      { from: 5, to: 10, person: 'lakshya' },
    ]);
  });

  it('leaves the line intact when leading or trailing words lack support', () => {
    expect(
      splitAtSpeakerChanges(words(0, 10), [
        turn('gaurav', 500, 2_000),
        turn('lakshya', 2_000, 3_300),
      ]),
    ).toBeUndefined();
  });

  it('three people in one line become three parts', () => {
    const parts = splitAtSpeakerChanges(words(0, 12), [
      turn('gaurav', 0, 1_600),
      turn('lakshya', 1_600, 3_200),
      turn('rohan', 3_200, 5_000),
    ]);
    expect(parts?.map((p) => p.person)).toEqual(['gaurav', 'lakshya', 'rohan']);
  });

  it('leaves the line whole for overlap, an unmarked gap at the switch, or a tiny part', () => {
    // Both marked at once.
    expect(
      splitAtSpeakerChanges(words(0, 10), [
        turn('gaurav', 0, 3_000),
        turn('lakshya', 1_500, 4_000),
      ]),
    ).toBeUndefined();
    // Nobody marked between the two people.
    expect(
      splitAtSpeakerChanges(words(0, 10), [
        turn('gaurav', 0, 1_500),
        turn('lakshya', 2_500, 4_000),
      ]),
    ).toBeUndefined();
    // Lakshya's part would be one 350 ms word.
    expect(
      splitAtSpeakerChanges(words(0, 10), [
        turn('gaurav', 0, 3_600),
        turn('lakshya', 3_600, 4_000),
      ]),
    ).toBeUndefined();
    // One person only: nothing to cut.
    expect(splitAtSpeakerChanges(words(0, 10), [turn('gaurav', 0, 4_000)])).toBeUndefined();
  });
});

describe('attributeLines with learned voices', () => {
  const batch = (voice: string) => voice.startsWith('batch_');
  const talking = (externalId: string, fromMs: number, toMs: number) => {
    const out = [];
    for (let at = fromMs; at < toMs; at += 2_000) out.push({ externalId, atMs: at });
    return out;
  };
  const line = (id: string, voice: string, startMs: number, endMs: number) => ({
    id,
    voice,
    startMs,
    endMs,
  });
  // Gaurav (batch_spk_1) and Lakshya (batch_spk_2) each had two clearly marked lines.
  const marked = [
    ...talking('gaurav', 0, 4_000),
    ...talking('lakshya', 6_000, 10_000),
    ...talking('gaurav', 12_000, 16_000),
    ...talking('lakshya', 18_000, 22_000),
  ];
  const clear = [
    line('g1', 'batch_spk_1', 200, 3_800),
    line('l1', 'batch_spk_2', 6_200, 9_800),
    line('g2', 'batch_spk_1', 12_200, 15_800),
    line('l2', 'batch_spk_2', 18_200, 21_800),
  ];

  it('names a short unmarked interjection after its voice', () => {
    // "haan" from Lakshya at 30 s: nobody was marked.
    const names = attributeLines(
      [...clear, line('haan', 'batch_spk_2', 30_000, 30_400)],
      marked,
      batch,
    );
    expect(names.get('haan')).toBe('lakshya');
  });

  it('learns nothing from a voice with even one line of someone else (scale plan step 4)', () => {
    // batch_spk_1 is 92% Gaurav, but one short line was clearly Lakshya: diarization merged them.
    const names = attributeLines(
      [
        ...clear,
        line('merged', 'batch_spk_1', 24_100, 24_700),
        line('haan', 'batch_spk_1', 30_000, 30_400),
      ],
      [...marked, { externalId: 'lakshya', atMs: 24_000 }],
      batch,
    );
    expect(names.get('merged')).toBe('lakshya');
    expect(names.get('haan')).toBeUndefined();
    expect(names.get('g1')).toBe('gaurav');
  });

  it('gives a learned name to a short unmarked line only, not a long unmarked turn', () => {
    const names = attributeLines(
      [
        ...clear,
        line('short', 'batch_spk_2', 30_000, 32_400),
        line('long', 'batch_spk_2', 40_000, 46_000),
      ],
      marked,
      batch,
    );
    expect(names.get('short')).toBe('lakshya');
    expect(names.get('long')).toBeUndefined();
  });

  it('does not name overlapping speech from learned voices', () => {
    const overlap = [...talking('gaurav', 40_000, 46_000), ...talking('lakshya', 40_500, 46_000)];
    const names = attributeLines(
      [
        ...clear,
        line('gOver', 'batch_spk_1', 40_100, 45_500),
        line('lOver', 'batch_spk_2', 40_600, 45_800),
      ],
      [...marked, ...overlap],
      batch,
    );
    expect(names.has('gOver')).toBe(false);
    expect(names.has('lOver')).toBe(false);
  });

  it('does not name a mixed line when its voice was not among the people marked', () => {
    const others = [...talking('rohan', 40_000, 46_000), ...talking('neha', 40_500, 46_000)];
    const names = attributeLines(
      [...clear, line('x', 'batch_spk_1', 40_100, 45_500)],
      [...marked, ...others],
      batch,
    );
    expect(names.has('x')).toBe(false);
  });

  it('learns nothing from a voice that held two people, or from live labels', () => {
    const merged = clear.map((l) => ({ ...l, voice: 'batch_spk_1' }));
    expect(
      attributeLines([...merged, line('haan', 'batch_spk_1', 30_000, 30_400)], marked, batch).has(
        'haan',
      ),
    ).toBe(false);
    const live = clear.map((l) => ({ ...l, voice: l.voice.replace('batch_', '') }));
    expect(
      attributeLines([...live, line('haan', 'spk_2', 30_000, 30_400)], marked, batch).has('haan'),
    ).toBe(false);
  });

  it('learns no voice from carry or preserved names without direct corroboration', () => {
    const names = attributeLines(
      [
        { ...line('carry', 'batch_spk_1', 0, 3_000), carried: 'a' },
        { ...line('known', 'batch_spk_1', 4_000, 7_000), known: 'a' },
        line('unmarked', 'batch_spk_1', 8_000, 10_000),
      ],
      [],
      batch,
    );
    expect(Object.fromEntries(names)).toEqual({ carry: 'a', known: 'a' });
  });

  it('keeps a clearly marked line with its own person even if its voice was learned as another', () => {
    const names = attributeLines(
      [...clear, line('rohan', 'batch_spk_1', 50_200, 53_000)],
      [...marked, ...talking('rohan', 50_000, 53_000)],
      batch,
    );
    expect(names.get('rohan')).toBe('rohan');
  });
});

describe('carryNames', () => {
  it('requires 80% of the full target with no unknown or competing speech', () => {
    const target = { id: 'new', startMs: 0, endMs: 9_500 };
    const sparse = { startMs: 0, endMs: 800, person: 'a' };
    expect(carryNames([sparse, sparse], [target]).size).toBe(0);
    expect(carryNames([{ ...sparse, endMs: 7_599 }], [target]).size).toBe(0);
    const covered = { ...sparse, endMs: 7_600 };
    expect(carryNames([covered], [target]).get('new')).toBe('a');
    expect(carryNames([covered, { startMs: 7_600, endMs: 7_700 }], [target]).size).toBe(0);
    expect(
      carryNames([covered, { startMs: 7_600, endMs: 7_700, person: 'b' }], [target]).size,
    ).toBe(0);
  });

  it('carries a live name to the batch line that repeats it, unless others were in it', () => {
    const carried = carryNames(
      [
        { startMs: 0, endMs: 4_000, person: 'gaurav' },
        { startMs: 4_000, endMs: 8_000, person: 'lakshya' },
        { startMs: 8_000, endMs: 10_000, person: undefined },
        { startMs: 10_000, endMs: 14_000, person: 'gaurav' },
      ],
      [
        { id: 'a', startMs: 100, endMs: 3_900 },
        // Spans Gaurav and Lakshya: batch diarization kept them together.
        { id: 'b', startMs: 2_000, endMs: 7_000 },
        // Mostly unnamed live speech.
        { id: 'c', startMs: 8_000, endMs: 10_500 },
        { id: 'd', startMs: 10_100, endMs: 13_900 },
      ],
    );
    expect(Object.fromEntries(carried)).toEqual({ a: 'gaurav', d: 'gaurav' });
  });
});

describe('transcriptChange', () => {
  it('is 0 for the same words and grows with corrections', () => {
    expect(transcriptChange(['Release Friday tak'], ['release, Friday tak!'])).toBe(0);
    const changed = transcriptChange(
      ['razor pay ka payment flow mein do bug hain'],
      ['Razorpay ka payment flow mein do bugs hain'],
    );
    expect(changed).toBeGreaterThan(0.2);
    expect(transcriptChange([], [])).toBe(0);
  });
});

describe('textSimilarity', () => {
  it('scores reworded action items', () => {
    expect(textSimilarity('Fix the refund bug', 'fix the refund bug.')).toBe(1);
    expect(textSimilarity('Fix the refund bug', 'Fix the refund bug by Friday')).toBeGreaterThan(
      0.6,
    );
    expect(textSimilarity('Fix the refund bug', 'Send the deck')).toBeLessThan(0.2);
  });
});

describe('planRemoteReplacement (scale plan step 3)', () => {
  const live = (id: string, startMs: number, endMs: number, extra: object = {}) => ({
    id,
    startMs,
    endMs,
    text: `${id} said several words here`,
    providerLabel: 'spk_1_s1' as string | null,
    participantId: null as string | null,
    ...extra,
  });
  const batch = (id: string, startMs: number, endMs: number) => ({
    id,
    startMs,
    endMs,
    text: `${id} said several words here`,
  });
  const none = new Set<string>();

  it('replaces covered lines and keeps only the one the batch model missed', () => {
    const plan = planRemoteReplacement(
      [live('a', 0, 2_000), live('b', 3_000, 5_000), live('c', 6_000, 8_000)],
      [batch('x', 0, 2_000), batch('z', 6_000, 8_000)],
      [],
      none,
    );
    expect(plan?.keep).toEqual(new Set(['b']));
    expect(plan?.fresh.map((line) => line.id)).toEqual(['x', 'z']);
    expect(plan?.reasons).toEqual({ coverage: 1, voices: 0, names: 0 });
  });

  it('drops a batch line over a kept line, and keeps any neighbour it then uncovers', () => {
    // Batch line `y` spans live `b` and `c`; `b` must stay (a manual name), so `y` goes, and `c`
    // (covered only by `y`) stays live too. A 200 ms drift overlap with `x` is tolerated.
    const plan = planRemoteReplacement(
      [
        live('a', 0, 2_000),
        live('b', 3_000, 5_000, { participantId: 'prt_manual' }),
        live('c', 5_000, 7_000),
      ],
      [batch('x', 0, 3_200), batch('y', 3_000, 7_000)],
      [],
      none,
    );
    expect(plan?.keep).toEqual(new Set(['b', 'c']));
    expect(plan?.fresh.map((line) => line.id)).toEqual(['x']);
    expect(plan?.reasons).toEqual({ coverage: 1, voices: 0, names: 1 });
  });

  it('keeps the lines of two live voices that one batch line would merge', () => {
    const plan = planRemoteReplacement(
      [
        live('a', 0, 2_000, { providerLabel: 'spk_1_s1' }),
        live('b', 2_000, 4_000, { providerLabel: 'spk_2_s1' }),
        live('c', 5_000, 7_000),
      ],
      [batch('x', 0, 4_000), batch('z', 5_000, 7_000)],
      [],
      none,
    );
    expect(plan?.keep).toEqual(new Set(['a', 'b']));
    expect(plan?.fresh.map((line) => line.id)).toEqual(['z']);
  });

  it('replaces a named line the marks explain, and vetoes a result missing most words', () => {
    const turns = [{ externalId: 'prt_neha', startMs: 0, endMs: 2_000 }];
    const plan = planRemoteReplacement(
      [live('a', 0, 2_000, { participantId: 'prt_neha' })],
      [batch('x', 0, 2_000)],
      turns,
      none,
    );
    expect(plan?.keep.size).toBe(0);
    expect(plan?.carried.get('x')).toBe('prt_neha');
    expect(
      planRemoteReplacement(
        [live('a', 0, 2_000), live('b', 3_000, 5_000)],
        [{ id: 'x', startMs: 0, endMs: 5_000, text: 'two words' }],
        [],
        none,
      ),
    ).toBeNull();
  });
});

describe('names from the 2026-12-10 five-person staging call', () => {
  const batch = (voice: string) => voice.startsWith('batch_');
  const every = (externalId: string, fromMs: number, toMs: number) => {
    const out = [];
    for (let at = fromMs; at <= toMs; at += 1_000) out.push({ externalId, atMs: at });
    return out;
  };
  const line = (id: string, voice: string, startMs: number, endMs: number) => ({
    id,
    voice,
    startMs,
    endMs,
  });

  it("names a person's first line when Meet's mark came a few seconds late", () => {
    // As measured: the line ran 87.9–92.9 s and the only marks came from 2.8 s in.
    const names = attributeLines(
      [line('first', 'live_0', 87_910, 92_880), line('short', 'live_0', 291_630, 294_140)],
      [...every('neha', 90_733, 93_004), ...every('rohan', 292_724, 296_004)],
    );
    expect(Object.fromEntries(names)).toEqual({ first: 'neha', short: 'rohan' });
  });

  it('does not use a late mark when someone else was marked just before, or the gap is long', () => {
    const names = attributeLines(
      [line('after-other', 'live_0', 10_000, 15_000), line('long-gap', 'live_0', 40_000, 50_000)],
      [
        ...every('rohan', 7_000, 8_000),
        ...every('neha', 12_800, 15_000),
        ...every('neha', 45_000, 50_000),
      ],
    );
    expect(names.size).toBe(0);
  });

  it('names a voice by elimination when two people are always marked together', () => {
    // Asha had her own clearly marked voice. Later Asha and Garvit were lit together on every
    // line of a second voice: that voice is Garvit's.
    const lines = [
      line('a1', 'batch_1', 115_475, 117_075),
      line('a2', 'batch_1', 117_235, 119_475),
      line('g1', 'batch_2', 677_970, 679_010),
      line('g2', 'batch_2', 685_250, 690_530),
      line('g3', 'batch_2', 871_170, 890_130),
    ];
    const signals = [
      ...every('asha', 113_000, 120_000),
      ...every('asha', 675_000, 692_000),
      ...every('garvit', 675_000, 692_000),
      ...every('asha', 869_000, 892_000),
      ...every('garvit', 869_000, 892_000),
    ];
    const names = attributeLines(lines, signals, batch);
    expect(Object.fromEntries(names)).toEqual({
      a1: 'asha',
      a2: 'asha',
      g1: 'garvit',
      g2: 'garvit',
      g3: 'garvit',
    });
  });

  it('leaves tied lines unnamed when nobody in the tie has a voice of their own', () => {
    const names = attributeLines(
      [line('t1', 'batch_2', 10_000, 13_000), line('t2', 'batch_2', 20_000, 24_000)],
      [
        ...every('asha', 9_000, 14_000),
        ...every('garvit', 9_000, 14_000),
        ...every('asha', 19_000, 25_000),
        ...every('garvit', 19_000, 25_000),
      ],
      batch,
    );
    expect(names.size).toBe(0);
  });

  it('does not eliminate on live voices or on a single tied line', () => {
    const own = [line('a1', 'batch_1', 0, 2_000), line('a2', 'batch_1', 2_200, 4_400)];
    const marks = [
      ...every('asha', 0, 5_000),
      ...every('asha', 19_000, 25_000),
      ...every('garvit', 19_000, 25_000),
    ];
    expect(
      attributeLines([...own, line('one', 'batch_2', 20_000, 24_000)], marks, batch).get('one'),
    ).toBeUndefined();
    const live = [line('l1', 'live_2', 20_000, 22_000), line('l2', 'live_2', 22_100, 24_000)];
    expect(attributeLines([...own, ...live], marks, batch).get('l1')).toBeUndefined();
  });
});
