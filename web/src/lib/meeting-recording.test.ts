import { describe, expect, it } from 'vitest';

import { meetingRecordingLabel, recordingRetentionEnded } from './meeting-recording.ts';

describe('recording retention', () => {
  const now = new Date('2026-12-07T12:00:00Z');
  const expired = { recordingExpiresAt: '2026-12-07T12:00:00Z', video: null };

  it.each(['processing', 'failed'] as const)('keeps audio playable for %s notes', (status) => {
    expect(recordingRetentionEnded({ ...expired, status }, now)).toBe(false);
    expect(meetingRecordingLabel({ ...expired, status }, now)).toBeNull();
  });

  it('distinguishes ended retention from an unknown deadline or a video-only expiry', () => {
    expect(meetingRecordingLabel({ ...expired, status: 'ready' }, now)).toBe('Recording expired');
    const meeting = { status: 'ready', recordingExpiresAt: null, video: null } as const;
    expect(meetingRecordingLabel(meeting, now)).toBeNull();
    expect(
      meetingRecordingLabel({ ...meeting, video: { status: 'expired', durationMs: null } }, now),
    ).toBe('Video deleted');
  });
});
