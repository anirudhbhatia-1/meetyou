import { describe, expect, it } from 'vitest';

import { claimPlayback } from './audio.ts';

describe('one player at a time (DESIGN §6.19)', () => {
  it('pauses the other player, never the one that is starting again', () => {
    const paused: string[] = [];
    const video = { name: 'video' };
    const audio = { name: 'audio' };
    // Every play builds a fresh stop function, as the video player does on each onPlay.
    claimPlayback(video, () => paused.push('video'));
    claimPlayback(video, () => paused.push('video'));
    expect(paused).toEqual([]);
    claimPlayback(audio, () => paused.push('audio'));
    expect(paused).toEqual(['video']);
    claimPlayback(video, () => paused.push('video'));
    expect(paused).toEqual(['video', 'audio']);
  });
});
