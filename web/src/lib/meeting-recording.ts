import type { Meeting } from '@meetyou/contracts';

import { recordingLabel } from './format.ts';

type RecordingMeeting = Pick<Meeting, 'status' | 'video' | 'recordingExpiresAt'>;

export function recordingRetentionEnded(meeting: RecordingMeeting, now: Date): boolean {
  // The sweep preserves assets while notes are processing or failed (D-02).
  return (
    meeting.status !== 'processing' &&
    meeting.status !== 'failed' &&
    meeting.recordingExpiresAt !== null &&
    Date.parse(meeting.recordingExpiresAt) <= now.getTime()
  );
}

export function meetingRecordingLabel(meeting: RecordingMeeting, now: Date): string | null {
  if (recordingRetentionEnded(meeting, now)) return 'Recording expired';
  if (meeting.video?.status === 'expired') return 'Video deleted';
  const label = recordingLabel(meeting.recordingExpiresAt, now);
  return label === 'Recording deleted' ? null : label;
}
