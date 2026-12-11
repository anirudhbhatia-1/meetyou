import { describe, expect, it } from 'vitest';

import {
  CaptionTracker,
  MEET_CAPTIONS_ENABLED,
  readCaptionTurns,
  resolveCaptionSpeaker,
} from './captions.ts';
import { idFromName } from './metadata.ts';

describe('CaptionTracker (ADR-0015)', () => {
  it('sends a caption turn once its text settles, from when it first appeared', () => {
    const tracker = new CaptionTracker(1_500);
    const turn = {};
    expect(tracker.update([{ key: turn, speaker: 'Neha', text: 'kal' }], 0)).toEqual([]);
    expect(tracker.update([{ key: turn, speaker: 'Neha', text: 'kal release' }], 800)).toEqual([]);
    expect(tracker.update([{ key: turn, speaker: 'Neha', text: 'kal release' }], 2_000)).toEqual(
      [],
    );
    expect(tracker.update([{ key: turn, speaker: 'Neha', text: 'kal release' }], 2_300)).toEqual([
      { speaker: 'Neha', text: 'kal release', at: 0 },
    ]);
    expect(tracker.update([{ key: turn, speaker: 'Neha', text: 'kal release' }], 9_000)).toEqual(
      [],
    );
  });

  it('sends only the new words when a sent turn keeps growing', () => {
    const tracker = new CaptionTracker(1_000);
    const turn = {};
    tracker.update([{ key: turn, speaker: 'Neha', text: 'kal release' }], 0);
    tracker.update([{ key: turn, speaker: 'Neha', text: 'kal release' }], 1_000);
    tracker.update([{ key: turn, speaker: 'Neha', text: 'kal release hai sab ready' }], 4_000);
    expect(
      tracker.update([{ key: turn, speaker: 'Neha', text: 'kal release hai sab ready' }], 5_000),
    ).toEqual([{ speaker: 'Neha', text: 'hai sab ready', at: 4_000 }]);
  });

  it('settles a turn that scrolled away at once, and keeps speakers apart', () => {
    const tracker = new CaptionTracker(1_500);
    const a = {};
    const b = {};
    tracker.update([{ key: a, speaker: 'Neha', text: 'pehla point' }], 0);
    expect(tracker.update([{ key: b, speaker: 'Rohan', text: 'haan' }], 300)).toEqual([
      { speaker: 'Neha', text: 'pehla point', at: 0 },
    ]);
  });
});

describe('readCaptionTurns', () => {
  /** A minimal element: matches selectors by exact string, has text and children. */
  const el = (selectorsMatched: Record<string, unknown[]>, text = ''): ParentNode =>
    ({
      textContent: text,
      querySelector: (sel: string) => (selectorsMatched[sel]?.[0] as Element | undefined) ?? null,
      querySelectorAll: (sel: string) => (selectorsMatched[sel] ?? []) as Element[],
    }) as unknown as ParentNode;

  it('reads speaker and text per turn, and nothing when captions are off', () => {
    const line = el({
      'div.KcIKyf': [el({}, ' Neha  Kapoor ')],
      'div.bh44bd': [el({}, 'kal  release')],
    });
    const empty = el({ 'div.KcIKyf': [el({}, 'Rohan')] });
    const region = el({ 'div.nMcdL': [line, empty] });
    const page = el({ '[role="region"][aria-label*="Captions" i]': [region] });
    expect(readCaptionTurns(page).map(({ speaker, text }) => ({ speaker, text }))).toEqual([
      { speaker: 'Neha Kapoor', text: 'kal release' },
    ]);
    expect(readCaptionTurns(el({}))).toEqual([]);
  });

  it('reads the selectors confirmed in a live Meet on 2026-12-04 first', () => {
    const line = el({
      '.NWpY1d': [el({}, 'Gaurav')],
      '.ygicle': [el({}, 'haan main sun raha hoon')],
    });
    const region = el({ 'div.nMcdL': [line] });
    const page = el({ 'div[jsname="tgaKEf"]': [region] });
    expect(readCaptionTurns(page).map(({ speaker, text }) => ({ speaker, text }))).toEqual([
      { speaker: 'Gaurav', text: 'haan main sun raha hoon' },
    ]);
    expect(MEET_CAPTIONS_ENABLED).toBe(true);
  });
});

describe('resolveCaptionSpeaker', () => {
  const roster = [
    { participantId: 'spaces/x/neha', displayName: 'Neha Kapoor', isSelf: false },
    { participantId: 'spaces/x/alice1', displayName: 'Alice', isSelf: false },
    { participantId: 'spaces/x/alice2', displayName: 'Alice', isSelf: false },
  ];

  it('skips self captions including "(You)", localized "You", and account selfDisplayName', () => {
    expect(resolveCaptionSpeaker('Gaurav (You)', roster)).toEqual({
      participantId: null,
      rosterEntry: null,
    });
    expect(resolveCaptionSpeaker('You', roster)).toEqual({
      participantId: null,
      rosterEntry: null,
    });
    expect(resolveCaptionSpeaker('Gaurav Sankhla', roster, '  gaurav   sankhla ')).toEqual({
      participantId: null,
      rosterEntry: null,
    });
  });

  it('strips "(Presenting)" before matching the tile roster or building an off-screen hash', () => {
    expect(resolveCaptionSpeaker('Neha Kapoor (Presenting)', roster)).toEqual({
      participantId: 'spaces/x/neha',
      rosterEntry: null,
    });
    const offscreenId = idFromName('Rohan Sharma');
    expect(resolveCaptionSpeaker('Rohan Sharma (Presenting)', roster)).toEqual({
      participantId: offscreenId,
      rosterEntry: { participantId: offscreenId, displayName: 'Rohan Sharma' },
    });
  });

  it('leaves ambiguous or rejected names undefined without inventing roster entries', () => {
    expect(resolveCaptionSpeaker('Alice', roster)).toEqual({
      participantId: undefined,
      rosterEntry: null,
    });
    expect(resolveCaptionSpeaker('alice@example.com', roster)).toEqual({
      participantId: undefined,
      rosterEntry: null,
    });
  });
});
