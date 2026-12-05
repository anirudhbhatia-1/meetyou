import { describe, expect, it } from 'vitest';

import { lineLang } from '../format.ts';
import {
  applyTranscript,
  EMPTY_TRANSCRIPT,
  MAX_LIVE_LINES,
  visibleLines,
} from './transcript-model.ts';

const base = { lane: 'them' as const, speaker: 'spk_1', startMs: 1000 };

describe('live transcript (FR-LIV-02)', () => {
  it('replaces a lane interim in place with its final', () => {
    let view = applyTranscript(EMPTY_TRANSCRIPT, { ...base, final: false, text: 'kal tak' });
    view = applyTranscript(view, { ...base, final: false, text: 'kal tak bhej' });
    expect(visibleLines(view).map((l) => [l.text, l.final])).toEqual([['kal tak bhej', false]]);
    view = applyTranscript(view, { ...base, final: true, text: 'Kal tak bhej dena.' });
    expect(visibleLines(view).map((l) => [l.text, l.final])).toEqual([
      ['Kal tak bhej dena.', true],
    ]);
  });

  it('keeps the other lane interim when one lane finalizes', () => {
    let view = applyTranscript(EMPTY_TRANSCRIPT, {
      lane: 'me',
      speaker: null,
      startMs: 2000,
      final: false,
      text: 'theek hai',
    });
    view = applyTranscript(view, { ...base, final: true, text: 'Deck ready hai.' });
    expect(visibleLines(view).map((l) => [l.lane, l.final])).toEqual([
      ['them', true],
      ['me', false],
    ]);
  });

  it("gives interim lines their lane's last final language, for the lang attribute", () => {
    let view = applyTranscript(EMPTY_TRANSCRIPT, {
      final: true,
      lane: 'them',
      text: 'Kal milte hain',
      startMs: 0,
      speaker: null,
      language: 'hi',
    });
    view = applyTranscript(view, {
      final: false,
      lane: 'them',
      text: 'Theek',
      startMs: 2_000,
      speaker: null,
      language: null,
    });
    expect(view.interim.them?.language).toBe('hi');
    expect(lineLang('hi', 'Kal milte hain')).toBe('hi-Latn');
    expect(lineLang('hi', 'कल मिलते हैं')).toBe('hi');
    expect(lineLang(null, 'Hello')).toBeUndefined();
  });

  it('keeps a supported name on its own final rather than reusing it on another line', () => {
    let view = applyTranscript(EMPTY_TRANSCRIPT, {
      ...base,
      final: true,
      text: 'First turn.',
      speakerName: 'Asha',
    });
    view = applyTranscript(view, { ...base, final: true, text: 'Second turn.', startMs: 2500 });
    expect(visibleLines(view).map((line) => line.speakerName)).toEqual(['Asha', undefined]);
  });

  it('keeps only the live tail', () => {
    let view = EMPTY_TRANSCRIPT;
    for (let i = 0; i < MAX_LIVE_LINES + 5; i++) {
      view = applyTranscript(view, { ...base, startMs: i, final: true, text: `line ${i}` });
    }
    expect(view.finals).toHaveLength(MAX_LIVE_LINES);
    expect(view.finals[0]?.text).toBe('line 5');
    expect(new Set(view.finals.map((l) => l.key)).size).toBe(MAX_LIVE_LINES);
  });
});
