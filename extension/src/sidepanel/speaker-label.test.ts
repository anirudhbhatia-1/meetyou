import { describe, expect, it } from 'vitest';

import { LiveSpeakerEvidence } from '../offscreen/live-speaker-evidence.ts';
import { parseParticipants, speakerLabel } from './speaker-label.ts';

const self = { displayName: 'Anirudh Bhatia', isSelf: true };
const asha = { displayName: 'Asha Rao', isSelf: false };
const ravi = { displayName: 'Ravi Kumar', isSelf: false };
const FIRST_STREAM = 'spk_1_03e453bf-c87d-4d9d-a015-662f7e8934cf';
const SECOND_STREAM = 'spk_1_7304232e-2cd0-44b8-b412-298a6c60475f';

describe('live remote labels', () => {
  it('requires spoken evidence even when the visible roster has one person', () => {
    const evidence = new LiveSpeakerEvidence();
    evidence.observeName('a', asha.displayName);
    expect(speakerLabel(FIRST_STREAM, evidence.nameFor(1000, 1700))).toBe('Speaker 1');
    evidence.observeSpeaker('a', 1200);
    expect(speakerLabel(FIRST_STREAM, evidence.nameFor(1000, 1700))).toBe(asha.displayName);
    expect(speakerLabel(FIRST_STREAM, evidence.nameFor(1450, 1730))).toBe('Speaker 1');
    expect(speakerLabel(null, evidence.nameFor(3000, 3500))).toBe('Them');
  });

  it('labels separate clean turns independently, even under the same cluster', () => {
    const evidence = new LiveSpeakerEvidence();
    evidence.observeName('a', asha.displayName);
    evidence.observeName('r', ravi.displayName);
    evidence.observeSpeaker('a', 1200);
    evidence.observeSpeaker('r', 2600);
    expect(speakerLabel(FIRST_STREAM, evidence.nameFor(1100, 1700))).toBe(asha.displayName);
    expect(speakerLabel(FIRST_STREAM, evidence.nameFor(2450, 3050))).toBe(ravi.displayName);
    expect(speakerLabel(FIRST_STREAM, evidence.nameFor(1100, 3050))).toBe('Speaker 1');
  });

  it('keeps unknown overlapping identities and previously observed duplicate names ambiguous', () => {
    const evidence = new LiveSpeakerEvidence();
    evidence.observeName('a', asha.displayName);
    evidence.observeSpeaker('a', 1200);
    evidence.observeSpeaker('unknown', 1300);
    expect(evidence.nameFor(1100, 1700)).toBeUndefined();

    evidence.observeName('a2', 'ASHA  RAO');
    evidence.observeName('a', asha.displayName); // A smaller roster cannot erase a duplicate.
    evidence.observeSpeaker('a', 3000);
    expect(evidence.nameFor(2900, 3400)).toBeUndefined();
  });

  it('requires marks through a longer line and refuses an uncovered interior gap', () => {
    const evidence = new LiveSpeakerEvidence();
    evidence.observeName('a', asha.displayName);
    evidence.observeSpeaker('a', 1200);
    expect(evidence.nameFor(1100, 3800)).toBeUndefined();
    evidence.observeSpeaker('a', 3500);
    expect(evidence.nameFor(1100, 3800)).toBe(asha.displayName);
    // One missed heartbeat (marks 4.4 s apart) keeps the name; more than 4.5 s does not.
    evidence.observeSpeaker('a', 7900);
    expect(evidence.nameFor(1100, 8200)).toBe(asha.displayName);
    evidence.observeSpeaker('a', 12_500);
    expect(evidence.nameFor(1100, 12_800)).toBeUndefined();
    // A second person marked inside the line still removes the name.
    evidence.observeName('r', ravi.displayName);
    evidence.observeSpeaker('r', 2_000);
    expect(evidence.nameFor(1100, 8200)).toBeUndefined();
  });

  it('names a first line whose mark came late, unless someone else was just marked', () => {
    const evidence = new LiveSpeakerEvidence();
    evidence.observeName('a', asha.displayName);
    evidence.observeName('r', ravi.displayName);
    // The line starts at 10.0 s; Meet lit Asha's tile from 12.8 s on.
    for (const at of [12_800, 13_800, 14_800]) evidence.observeSpeaker('a', at);
    expect(evidence.nameFor(10_000, 15_000)).toBe(asha.displayName);
    // Too late to be the same speech.
    expect(evidence.nameFor(8_000, 15_000)).toBeUndefined();
    // Ravi was marked just before the line: its start may be his.
    evidence.observeSpeaker('r', 9_000);
    expect(evidence.nameFor(10_000, 15_000)).toBeUndefined();
  });

  it('displays reused numbers without carrying names across a reconnect', () => {
    const evidence = new LiveSpeakerEvidence();
    evidence.observeName('a', asha.displayName);
    evidence.observeName('r', ravi.displayName);
    evidence.observeSpeaker('a', 1200);
    expect(speakerLabel(FIRST_STREAM, evidence.nameFor(1000, 1500))).toBe(asha.displayName);
    evidence.clearMarks();
    expect(speakerLabel(SECOND_STREAM, evidence.nameFor(1100, 1700))).toBe('Speaker 1');
    evidence.observeSpeaker('r', 1450);
    expect(speakerLabel(SECOND_STREAM, evidence.nameFor(1300, 1800))).toBe(ravi.displayName);
    expect(speakerLabel('spk_2', undefined)).toBe('Speaker 2');
    expect(speakerLabel('spk_2_bad-stream', undefined)).toBe('Them');
  });
});

describe('parseParticipants', () => {
  it('reads names from the adapter message and drops malformed entries', () => {
    const message = {
      type: 'meet.state-changed',
      metadata: {
        participants: [self, { displayName: '  ', isSelf: false }, { displayName: 5 }, asha],
      },
    };
    expect(parseParticipants(message)).toEqual([self, asha]);
    expect(parseParticipants({ metadata: {} })).toBeNull();
    expect(parseParticipants(null)).toBeNull();
  });
});
