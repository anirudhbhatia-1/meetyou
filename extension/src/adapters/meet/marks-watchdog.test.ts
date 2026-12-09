import { afterEach, describe, expect, it, vi } from 'vitest';

import { MISSING_MARKS_AFTER_MS, watchMissingMarks, type MissingMarks } from './marks-watchdog.ts';

afterEach(() => {
  vi.useRealTimers();
});

describe('watchMissingMarks (remaining plan part A)', () => {
  it('reports once when two people are on screen for a minute and no one was marked', () => {
    vi.useFakeTimers();
    const reports: MissingMarks[] = [];
    watchMissingMarks({ remoteTiles: () => 3, onMissing: (info) => reports.push(info) });
    vi.advanceTimersByTime(MISSING_MARKS_AFTER_MS - 1);
    expect(reports).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(reports).toEqual([{ remoteTiles: 3, secondsInCall: 60 }]);
    vi.advanceTimersByTime(10 * MISSING_MARKS_AFTER_MS);
    expect(reports).toHaveLength(1);
  });

  it('stays quiet once any mark arrives, and after the call ends', () => {
    vi.useFakeTimers();
    const reports: MissingMarks[] = [];
    const marked = watchMissingMarks({ remoteTiles: () => 3, onMissing: (i) => reports.push(i) });
    vi.advanceTimersByTime(30_000);
    marked.mark();
    const left = watchMissingMarks({ remoteTiles: () => 3, onMissing: (i) => reports.push(i) });
    left.stop();
    vi.advanceTimersByTime(5 * MISSING_MARKS_AFTER_MS);
    expect(reports).toEqual([]);
  });

  it('waits while fewer than two others are on screen, then checks again', () => {
    vi.useFakeTimers();
    let tiles = 1;
    const reports: MissingMarks[] = [];
    watchMissingMarks({ remoteTiles: () => tiles, onMissing: (i) => reports.push(i) });
    vi.advanceTimersByTime(MISSING_MARKS_AFTER_MS);
    expect(reports).toEqual([]);
    tiles = 2;
    vi.advanceTimersByTime(MISSING_MARKS_AFTER_MS);
    expect(reports).toEqual([{ remoteTiles: 2, secondsInCall: 120 }]);
  });
});
