import { describe, expect, it } from 'vitest';

import { ProductEvent, ProductEventsRequest } from './analytics.ts';

const at = '2026-11-09T10:00:00.000Z';

describe('product analytics events (PRD §19.6)', () => {
  it('accepts typed IDs, counts and enums', () => {
    expect(
      ProductEvent.safeParse({ name: 'summary_opened', at, props: { meetingId: 'mtg_01ABC' } })
        .success,
    ).toBe(true);
    expect(
      ProductEvent.safeParse({ name: 'recording_stopped', at, props: { durationMs: 60_000 } })
        .success,
    ).toBe(true);
    expect(
      ProductEvent.safeParse({
        name: 'speaker_marks_missing',
        at,
        props: { remoteTiles: 3, secondsInCall: 60 },
      }).success,
    ).toBe(true);
  });

  it('keeps names and IDs out of the missing-marks event', () => {
    for (const props of [
      { remoteTiles: 3, secondsInCall: 60, participantId: 'spaces/abc' },
      { remoteTiles: 'Neha, Rohan', secondsInCall: 60 },
      { remoteTiles: -1, secondsInCall: 60 },
    ]) {
      expect(ProductEvent.safeParse({ name: 'speaker_marks_missing', at, props }).success).toBe(
        false,
      );
    }
  });

  it('accepts the participants-missing event with counts only', () => {
    expect(
      ProductEvent.safeParse({
        name: 'participants_missing',
        at,
        props: { remoteLines: 6, secondsInCall: 72 },
      }).success,
    ).toBe(true);
    expect(
      ProductEvent.safeParse({
        name: 'participants_missing',
        at,
        props: { remoteLines: 6, secondsInCall: 72, displayName: 'Neha' },
      }).success,
    ).toBe(false);
  });

  it('rejects free text, extra fields and unknown events', () => {
    const bad = [
      { name: 'summary_opened', at, props: { meetingId: 'Weekly sync with Rahul' } },
      { name: 'summary_opened', at, props: { meetingId: 'mtg_1', title: 'Weekly sync' } },
      { name: 'summary_opened', at, props: { meetingId: 'mtg_1' }, text: 'hi' },
      { name: 'notes_shared', at, props: { meetingId: 'mtg_1', action: 'email', format: 'plain' } },
      { name: 'transcript_typed', at, props: {} },
      { name: 'export_started', at: 'yesterday', props: {} },
    ];
    for (const value of bad) expect(ProductEvent.safeParse(value).success).toBe(false);
  });

  it('bounds a batch', () => {
    const one = { name: 'export_started', at, props: {} };
    expect(ProductEventsRequest.safeParse({ client: 'web', events: [one] }).success).toBe(true);
    expect(ProductEventsRequest.safeParse({ client: 'web', events: [] }).success).toBe(false);
    const many = Array.from({ length: 26 }, () => one);
    expect(ProductEventsRequest.safeParse({ client: 'web', events: many }).success).toBe(false);
  });
});
