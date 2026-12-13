import { romanRulesPolicy } from '@meetyou/hinglish';
import { describe, expect, it } from 'vitest';

import { TranscriptAssembler } from './assembler.ts';
import { StreamTimeline } from './timeline.ts';
import { UtteranceBuffer } from './utterance.ts';

let n = 0;
const ids = () => `seg_01J0000000000000000000${String(n++).padStart(4, '0')}`;

function timeline(): StreamTimeline {
  const t = new StreamTimeline();
  for (let ms = 0; ms < 3000; ms += 100) t.sent(10_000 + ms, 100);
  return t;
}

describe('TranscriptAssembler (S2-05, ARCHITECTURE §8.1)', () => {
  it('maps times to the session clock, keeps raw text and shows text as provided by default', () => {
    const a = new TranscriptAssembler({ workspaceId: 'ws_1', meetingId: 'mtg_1', newId: ids });
    const { segments, invalid } = a.finalSegments('them', timeline(), 'stream-a', {
      final: true,
      text: 'कल तक भेज देना, nahin?',
      startMs: 200,
      endMs: 1500,
      language: 'hi',
    });
    expect(invalid).toBe(0);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({
      meetingId: 'mtg_1',
      startMs: 10_200,
      endMs: 11_500,
      // Spelling variants are unified on display text only.
      text: 'कल तक भेज देना, nahi?',
      rawText: 'कल तक भेज देना, nahin?',
      language: 'hi',
      source: 'live',
      flags: [],
    });
  });

  it('turns Devanagari into Roman with the roman_rules policy, interim included', () => {
    const a = new TranscriptAssembler({
      workspaceId: 'ws_1',
      meetingId: 'mtg_1',
      display: romanRulesPolicy(),
      newId: ids,
    });
    expect(a.interimText('कल deployment')).toBe('kal deployment');
    const { segments } = a.finalSegments('me', timeline(), 'stream-a', {
      final: true,
      text: 'कल deployment करते हैं',
      startMs: 0,
      endMs: 900,
    });
    expect(segments[0]).toMatchObject({ text: 'kal deployment karte hain', language: 'und' });
  });

  it('gives each diarized speaker run its own segment and cluster label', () => {
    const a = new TranscriptAssembler({ workspaceId: 'ws_1', meetingId: 'mtg_1', newId: ids });
    const { segments } = a.finalSegments('them', timeline(), 'stream-a', {
      final: true,
      text: 'haan theek hai',
      startMs: 0,
      endMs: 900,
      words: [
        { text: 'haan', startMs: 0, endMs: 300, speaker: 0 },
        { text: 'theek', startMs: 300, endMs: 600, speaker: 1 },
        { text: 'hai', startMs: 600, endMs: 900, speaker: 1 },
      ],
    });
    expect(segments.map((s) => [s.text, s.speakerClusterId])).toEqual([
      ['haan', 'spk_1_stream-a'],
      ['theek hai', 'spk_2_stream-a'],
    ]);
    expect(new Set(segments.map((s) => s.id)).size).toBe(2);
  });

  it('keeps the full provider transcript unnamed when two speakers have partial word timing', () => {
    const assembler = new TranscriptAssembler({
      workspaceId: 'ws_1',
      meetingId: 'mtg_1',
      newId: ids,
    });
    const { segments, invalid } = assembler.finalSegments('them', timeline(), 'stream-a', {
      final: true,
      text: 'कल तक भेज देना. Okay.',
      startMs: 0,
      endMs: 900,
      words: [
        { text: 'कल', startMs: 0, endMs: 100, speaker: 0 },
        { text: 'Okay.', startMs: 750, endMs: 900, speaker: 1 },
      ],
    });
    expect(invalid).toBe(0);
    expect(segments.map((segment) => [segment.rawText, segment.speakerClusterId])).toEqual([
      ['कल तक भेज देना. Okay.', undefined],
    ]);
    expect(segments[0]?.words).toHaveLength(2);
  });

  it.each([
    { text: 'Wait now here.', timed: ['Wait', 'nowhere.'], speakers: [0, 1] },
    { text: 'Wait now here.', timed: ['Wait', 'here.'], speakers: [0, 0] },
  ])('leaves an incomplete timed transcript unnamed ($timed)', ({ text, timed, speakers }) => {
    const assembler = new TranscriptAssembler({
      workspaceId: 'ws_1',
      meetingId: 'mtg_1',
      newId: ids,
    });
    const { segments } = assembler.finalSegments('them', timeline(), 'stream-a', {
      final: true,
      text,
      startMs: 0,
      endMs: 900,
      words: timed.map((word, i) => ({
        text: word,
        startMs: i * 450,
        endMs: (i + 1) * 450,
        ...(speakers[i] === undefined ? {} : { speaker: speakers[i] }),
      })),
    });
    expect(segments.map((segment) => [segment.rawText, segment.speakerClusterId])).toEqual([
      [text, undefined],
    ]);
  });

  it('preserves ten participants’ supplied words across both lanes, including overlapping speech', () => {
    const assembler = new TranscriptAssembler({
      workspaceId: 'ws_1',
      meetingId: 'mtg_1',
      newId: ids,
    });
    const turns = Array.from({ length: 10 }, (_, i) => ({
      speaker: i % 9,
      text: `Statement ${i}.`,
      startMs: i * 220,
      endMs: i * 220 + 280,
    }));
    const remote = assembler.finalSegments('them', timeline(), 'stream-a', {
      final: true,
      startMs: 0,
      endMs: 2260,
      text: turns.map((t) => t.text).join(' '),
      words: turns.flatMap((t) => [
        { ...t, text: 'Statement', endMs: t.startMs + 120 },
        { ...t, text: t.text.slice('Statement '.length), startMs: t.startMs + 120 },
      ]),
    });
    expect(remote.invalid).toBe(0);
    expect(remote.segments.map((s) => [s.rawText, s.speakerClusterId])).toEqual(
      turns.map((t) => [t.text, `spk_${t.speaker + 1}_stream-a`]),
    );
    const local = assembler.finalSegments('me', timeline(), 'stream-b', {
      final: true,
      startMs: 0,
      endMs: 900,
      text: 'I have a question.',
    });
    expect(local.segments).toMatchObject([
      { rawText: 'I have a question.', lane: 'me', flags: [] },
    ]);
  });

  it.each([false, true])('keeps text-only and diarized finals (reverse: %s)', (reverse) => {
    const assembler = new TranscriptAssembler({
      workspaceId: 'ws_1',
      meetingId: 'mtg_1',
      newId: ids,
    });
    const buffer = new UtteranceBuffer();
    const stream = timeline();
    const textOnly = {
      final: true,
      text: 'Missing timestamps.',
      startMs: 0,
      endMs: 500,
    };
    const diarized = {
      final: true,
      text: 'Yes. Agreed.',
      startMs: 600,
      endMs: 950,
      words: [
        { text: 'Yes.', startMs: 600, endMs: 700, speaker: 0 },
        { text: 'Agreed.', startMs: 750, endMs: 950, speaker: 1 },
      ],
    };
    const [first, second] = reverse ? [diarized, textOnly] : [textOnly, diarized];
    const results = [
      buffer.add({ ...first, speechFinal: false }),
      buffer.add(second),
      buffer.add({
        final: true,
        text: 'Follow-up.',
        startMs: 960,
        endMs: 1_170,
        words: reverse ? [] : [{ text: 'Follow-up.', startMs: 960, endMs: 1_170, speaker: 1 }],
      }),
      buffer.flush(),
    ];
    const segments = results.flatMap((result) =>
      result === null ? [] : assembler.finalSegments('them', stream, 'stream-a', result).segments,
    );
    const untimed = [['Missing timestamps.', undefined]];
    const speakers = [
      ['Yes.', 'spk_1_stream-a'],
      ['Agreed.', 'spk_2_stream-a'],
    ];
    expect(segments.map((segment) => [segment.rawText, segment.speakerClusterId])).toEqual([
      ...(reverse ? [...speakers, ...untimed] : [...untimed, ...speakers]),
      ['Follow-up.', reverse ? undefined : 'spk_2_stream-a'],
    ]);
  });

  it('uses the entire timing range of a speaker run with overlapping words', () => {
    const assembler = new TranscriptAssembler({
      workspaceId: 'ws_1',
      meetingId: 'mtg_1',
      newId: ids,
    });
    const { segments } = assembler.finalSegments('them', timeline(), 'stream-a', {
      final: true,
      text: 'First words. Next.',
      startMs: 0,
      endMs: 900,
      words: [
        { text: 'First', startMs: 100, endMs: 600, speaker: 0 },
        { text: 'words.', startMs: 0, endMs: 400, speaker: 0 },
        { text: 'Next.', startMs: 350, endMs: 900, speaker: 1 },
      ],
    });
    expect(segments.map((segment) => [segment.rawText, segment.startMs, segment.endMs])).toEqual([
      ['First words.', 10_000, 10_600],
      ['Next.', 10_350, 10_900],
    ]);
  });

  it('places segment and word boundaries on the corresponding side of a pause', () => {
    const assembler = new TranscriptAssembler({
      workspaceId: 'ws_1',
      meetingId: 'mtg_1',
      newId: ids,
    });
    const stream = new StreamTimeline();
    stream.sent(1000, 300);
    stream.sent(5000, 300);
    const { segments, invalid } = assembler.finalSegments('them', stream, 'stream-a', {
      final: true,
      text: 'Before. Okay. After.',
      startMs: 100,
      endMs: 500,
      words: [
        { text: 'Before.', startMs: 100, endMs: 300, speaker: 0 },
        { text: 'Okay.', startMs: 300, endMs: 300, speaker: 1 },
        { text: 'After.', startMs: 300, endMs: 500, speaker: 2 },
      ],
    });
    expect(invalid).toBe(0);
    expect(segments).toMatchObject([
      { startMs: 1100, endMs: 1300, words: [{ text: 'Before.', startMs: 1100, endMs: 1300 }] },
      { startMs: 5000, endMs: 5000, words: [{ text: 'Okay.', startMs: 5000, endMs: 5000 }] },
      { startMs: 5000, endMs: 5200, words: [{ text: 'After.', startMs: 5000, endMs: 5200 }] },
    ]);
  });

  it('keeps the original single-speaker text and covers words outside the result range', () => {
    const assembler = new TranscriptAssembler({
      workspaceId: 'ws_1',
      meetingId: 'mtg_1',
      newId: ids,
    });
    const { segments, invalid } = assembler.finalSegments('them', timeline(), 'stream-a', {
      final: true,
      text: 'Check, the data.',
      startMs: 180,
      endMs: 440,
      words: [
        { text: 'CHECK', startMs: 120, endMs: 250, speaker: 0 },
        { text: 'the', startMs: 210, endMs: 530, speaker: 0 },
        { text: 'data', startMs: 350, endMs: 410, speaker: 0 },
      ],
    });
    expect(invalid).toBe(0);
    expect(segments).toMatchObject([
      {
        rawText: 'Check, the data.',
        speakerClusterId: 'spk_1_stream-a',
        startMs: 10_120,
        endMs: 10_530,
        words: [
          { text: 'CHECK', startMs: 10_120, endMs: 10_250 },
          { text: 'the', startMs: 10_210, endMs: 10_530 },
          { text: 'data', startMs: 10_350, endMs: 10_410 },
        ],
      },
    ]);
  });

  it('flags a me segment that repeats the other lane (echo), without dropping it', () => {
    const a = new TranscriptAssembler({ workspaceId: 'ws_1', meetingId: 'mtg_1', newId: ids });
    const result = {
      final: true,
      text: 'the release moves to Friday',
      startMs: 0,
      endMs: 1500,
    } as const;
    a.finalSegments('them', timeline(), 'stream-a', result);
    const echo = a.finalSegments('me', timeline(), 'stream-a', result);
    expect(echo.segments[0]?.flags).toEqual(['echo']);
    expect(echo.echoFlags[0]?.flag).toBe(true);
  });
});
