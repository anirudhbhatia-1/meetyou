import type { Segment } from '@meetyou/contracts';
import { describe, expect, it } from 'vitest';

import { labelTranscriptVoices } from './MeetingDetail.tsx';

function line(id: string, fields: Partial<Segment> = {}): Segment {
  return {
    id,
    workspaceId: 'ws_test',
    meetingId: 'mtg_test',
    lane: 'them',
    startMs: 0,
    endMs: 500,
    text: 'Agreed.',
    rawText: 'Agreed.',
    language: 'en',
    source: 'live',
    flags: [],
    ...fields,
  };
}

describe('transcript voice labels', () => {
  it('numbers remote clusters in transcript order and keeps the source rows intact', () => {
    const local = Object.freeze(line('local', { lane: 'me', speakerClusterId: 'local-cluster' }));
    const unclustered = Object.freeze(line('unclustered'));
    const named = Object.freeze(
      line('named', { speakerClusterId: 'spk_1_stream-a', speakerName: 'Asha' }),
    );
    const other = Object.freeze(line('other', { speakerClusterId: 'spk_1_stream-b' }));
    const repeat = Object.freeze(line('repeat', { speakerClusterId: 'spk_1_stream-b' }));
    const rows = Object.freeze([local, unclustered, named, other, repeat]);

    const labeled = labelTranscriptVoices(rows);

    expect(labeled.map((row) => row.speakerName)).toEqual([
      undefined,
      undefined,
      'Asha',
      'Speaker 2',
      'Speaker 2',
    ]);
    expect(labeled[0]).toBe(local);
    expect(labeled[1]).toBe(unclustered);
    expect(labeled[2]).toBe(named);
    expect(labeled[3]).toEqual({ ...other, speakerName: 'Speaker 2' });
    expect(other.speakerName).toBeUndefined();
  });

  it('keeps the surrounding voice numbers when a cluster is renamed', () => {
    const first = line('first', { speakerClusterId: 'spk_1_stream-a' });
    const second = line('second', { speakerClusterId: 'spk_2_stream-a' });
    const third = line('third', { speakerClusterId: 'spk_3_stream-a' });
    expect(labelTranscriptVoices([first, second, third]).map((row) => row.speakerName)).toEqual([
      'Speaker 1',
      'Speaker 2',
      'Speaker 3',
    ]);
    expect(
      labelTranscriptVoices([first, { ...second, speakerName: 'Mira' }, third]).map(
        (row) => row.speakerName,
      ),
    ).toEqual(['Speaker 1', 'Mira', 'Speaker 3']);
  });
});
