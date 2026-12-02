import { describe, expect, it } from 'vitest';

import {
  EMPTY_REMOTE_ROSTER,
  metadataRemotes,
  observeRemoteParticipants,
  parseParticipants,
  parseRemoteObservation,
  soleRemoteName,
  speakerLabel,
} from './speaker-label.ts';

const self = { displayName: 'Anirudh Bhatia', isSelf: true };
const asha = { displayName: 'Asha Rao', isSelf: false };
const ravi = { displayName: 'Ravi Kumar', isSelf: false };

const metadataRoster = (participants = [self, asha]) =>
  observeRemoteParticipants(EMPTY_REMOTE_ROSTER, 'metadata', metadataRemotes(participants));

describe('live remote labels', () => {
  it('uses a sole named remote from metadata while the tile roster is unavailable', () => {
    const roster = metadataRoster([self, asha, { ...asha, displayName: 'ASHA  RAO' }]);
    expect(speakerLabel('spk_1', soleRemoteName(roster))).toBe('ASHA  RAO');
  });

  it('keeps group labels after someone leaves', () => {
    const group = metadataRoster([self, asha, ravi]);
    const later = observeRemoteParticipants(group, 'metadata', metadataRemotes([self, ravi]));
    expect(speakerLabel('spk_2', soleRemoteName(later))).toBe('Speaker 2');
    expect(speakerLabel(null, soleRemoteName(later))).toBe('Them');
  });

  it('keeps same-named remote participants with different IDs distinct', () => {
    const first = { participantId: '1', displayName: asha.displayName };
    const second = { ...first, participantId: '2' };
    const group = observeRemoteParticipants(metadataRoster(), 'identified', [first, second], true);
    const later = observeRemoteParticipants(group, 'identified', [second], true);
    expect(soleRemoteName(later)).toBeUndefined();
  });

  it('retains a real tile ID when a same-name fallback comes and goes', () => {
    const fallback = { participantId: 'p_0123abcd', displayName: 'ASHA  RAO' };
    const real = { participantId: 'meet-1', displayName: asha.displayName };
    let roster = observeRemoteParticipants(metadataRoster(), 'identified', [fallback], true);
    roster = observeRemoteParticipants(roster, 'identified', [real], true);
    roster = observeRemoteParticipants(roster, 'identified', [fallback], true);
    expect(soleRemoteName(roster)).toBe(asha.displayName);

    const other = { ...real, participantId: 'meet-2' };
    expect(
      soleRemoteName(observeRemoteParticipants(roster, 'identified', [other], true)),
    ).toBeUndefined();
    expect(
      soleRemoteName(
        observeRemoteParticipants(metadataRoster(), 'identified', [fallback, real], true),
      ),
    ).toBeUndefined();
  });

  it('uses a sole named tile when metadata is absent but does not use isolated speech as a roster', () => {
    const remote = { participantId: '1', displayName: asha.displayName };
    const activeOnly = observeRemoteParticipants(EMPTY_REMOTE_ROSTER, 'identified', [remote]);
    expect(soleRemoteName(activeOnly)).toBeUndefined();
    expect(
      soleRemoteName(observeRemoteParticipants(activeOnly, 'identified', [remote], true)),
    ).toBe(asha.displayName);
  });

  it('counts an unnamed active identity without clearing an observed name', () => {
    const first = { participantId: '1', displayName: asha.displayName };
    const roster = observeRemoteParticipants(metadataRoster(), 'identified', [first], true);
    const same = observeRemoteParticipants(roster, 'identified', [{ participantId: '1' }]);
    expect(soleRemoteName(same)).toBe(asha.displayName);
    const different = observeRemoteParticipants(same, 'identified', [{ participantId: '2' }]);
    expect(soleRemoteName(different)).toBeUndefined();
  });

  it('falls back when metadata and tile evidence disagree', () => {
    const remote = { participantId: '2', displayName: ravi.displayName };
    const roster = observeRemoteParticipants(metadataRoster(), 'identified', [remote], true);
    expect(speakerLabel('odd', soleRemoteName(roster))).toBe('Them');
  });
});

describe('parseRemoteObservation', () => {
  it('uses remote speaker signals and ignores the self tile', () => {
    const event = {
      type: 'meet.speaker-active',
      participantId: '1',
      displayName: asha.displayName,
      at: 1000,
    };
    expect(parseRemoteObservation({ ...event, isSelf: true })).toBeNull();
    expect(parseRemoteObservation({ ...event, isSelf: false })).toEqual({
      participants: [{ participantId: '1', displayName: asha.displayName }],
      at: 1000,
      hasNamedTileRoster: false,
    });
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
