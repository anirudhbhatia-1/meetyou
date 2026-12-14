import type { SummarySegment } from './input.ts';
import { segmentLine } from './prompt.ts';

/**
 * Rough token count for routing only (single pass vs chunks), never for billing: about three
 * characters per token is conservative for mixed Roman Hindi and English text.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3);
}

/**
 * Splits a long transcript into time-ordered windows of about `maxTokens` each (PRD AI-08). Each
 * window after the first can repeat the recent suffix of the previous window if it fits alongside
 * the next segment. At most half the budget is overlap so dense windows still advance. A source
 * segment larger than the budget gets its own window.
 */
export function chunkSegments(
  segments: readonly SummarySegment[],
  maxTokens: number,
  overlapMs: number,
): SummarySegment[][] {
  const visible = segments.filter((s) => !s.echo);
  const windows: SummarySegment[][] = [];
  let current: { segment: SummarySegment; cost: number }[] = [];
  let tokens = 0;
  for (const segment of visible) {
    const cost = estimateTokens(segmentLine(segment)) + 1;
    if (current.length > 0 && tokens + cost > maxTokens) {
      windows.push(current.map((entry) => entry.segment));
      const boundary = segment.startMs - overlapMs;
      const overlapTokens = Math.min(maxTokens - cost, Math.floor(maxTokens / 2));
      let overlapStart = current.length;
      tokens = 0;
      while (overlapStart > 0) {
        const prior = current[overlapStart - 1];
        if (
          prior === undefined ||
          prior.segment.endMs <= boundary ||
          tokens + prior.cost > overlapTokens
        ) {
          break;
        }
        overlapStart -= 1;
        tokens += prior.cost;
      }
      current = current.slice(overlapStart);
    }
    current.push({ segment, cost });
    tokens += cost;
  }
  if (current.length > 0) windows.push(current.map((entry) => entry.segment));
  return windows;
}
