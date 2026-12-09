import { newUlid } from '@meetyou/contracts';
import type { WorkspaceTx } from '@meetyou/db';
import { transliterate } from '@meetyou/hinglish';

import type { SpeakerSignal } from './align.ts';

/**
 * Meet live captions as a signal (ADR-0015). A caption line names the person Meet heard, for
 * overlapping and off-screen speakers alike; its text can show words the single mixed audio track
 * lost. Captions are never the transcript source (AGENTS §2): audio-derived text is never replaced.
 */

export interface CaptionLine {
  externalId: string | null;
  atMs: number;
  text: string;
}

/** Estimated speaking time per caption word, and the longest span one line is taken to cover. */
export const CAPTION_MS_PER_WORD = 350;
export const CAPTION_MAX_MS = 8_000;
/** Speaker marks are repeated this often across a caption's span, like the adapter's heartbeat. */
const CAPTION_MARK_EVERY_MS = 1_000;

const tokens = (text: string): string[] =>
  transliterate(text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t !== '');

export function captionSpan(line: CaptionLine): { startMs: number; endMs: number } {
  const words = Math.max(1, tokens(line.text).length);
  return {
    startMs: line.atMs,
    endMs: line.atMs + Math.min(CAPTION_MAX_MS, words * CAPTION_MS_PER_WORD),
  };
}

/**
 * Speaker marks across each caption line's span, so every naming rule applies to captions as to
 * Meet's talking marks (a second person's caption inside a line makes it mixed). Lines without a
 * speaker give no marks.
 */
export function captionMarks(lines: readonly CaptionLine[]): SpeakerSignal[] {
  const marks: SpeakerSignal[] = [];
  for (const line of lines) {
    if (line.externalId === null) continue;
    const { startMs, endMs } = captionSpan(line);
    for (let atMs = startMs; atMs < endMs; atMs += CAPTION_MARK_EVERY_MS) {
      marks.push({ externalId: line.externalId, atMs });
    }
  }
  return marks;
}

/** A caption line is missing from the transcript when under this share of its words is there. */
export const MISSING_WORD_SHARE = 0.4;
/** Words that far around the caption's span still count as present (timing drift). */
const NEARBY_MS = 2_000;
/** Shorter lines ("haan", "ok") are too short to judge. */
const MIN_CAPTION_WORDS = 3;

/**
 * Caption lines whose words the stored remote transcript around them mostly lacks: speech the
 * mixed track lost, usually to overlap. Both sides are compared in Roman script, since captions and
 * the STT provider may write Hindi differently.
 */
export function missingCaptionLines(
  lines: readonly CaptionLine[],
  stored: readonly { startMs: number; endMs: number; text: string }[],
): (CaptionLine & { startMs: number; endMs: number })[] {
  const out: (CaptionLine & { startMs: number; endMs: number })[] = [];
  for (const line of lines) {
    const words = tokens(line.text);
    if (words.length < MIN_CAPTION_WORDS) continue;
    const span = captionSpan(line);
    const nearby = new Map<string, number>();
    for (const s of stored) {
      if (s.endMs < span.startMs - NEARBY_MS || s.startMs > span.endMs + NEARBY_MS) continue;
      for (const t of tokens(s.text)) nearby.set(t, (nearby.get(t) ?? 0) + 1);
    }
    let present = 0;
    for (const t of words) {
      const n = nearby.get(t) ?? 0;
      if (n > 0) {
        present += 1;
        nearby.set(t, n - 1);
      }
    }
    if (present / words.length < MISSING_WORD_SHARE) out.push({ ...line, ...span });
  }
  return out;
}

export async function loadCaptions(tx: WorkspaceTx, meetingId: string): Promise<CaptionLine[]> {
  return (
    await tx
      .selectFrom('captionSignals')
      .select(['externalId', 'atMs', 'text'])
      .where('meetingId', '=', meetingId)
      .orderBy('atMs')
      .execute()
  ).map((c) => ({ externalId: c.externalId, atMs: Number(c.atMs), text: c.text }));
}

/**
 * Adds missing caption lines to the remote lane as `source: 'caption'` segments (ADR-0015 §3.3),
 * named after the caption's speaker when Meet named a known participant. Lines added before
 * count as stored text, so running again adds nothing. Returns how many were added.
 */
export async function addMissingCaptionLines(
  tx: WorkspaceTx,
  meetingId: string,
  rowOf: ReadonlyMap<string, string>,
): Promise<number> {
  const captions = await loadCaptions(tx, meetingId);
  if (captions.length === 0) return 0;
  const stored = (
    await tx
      .selectFrom('transcriptSegments')
      .select(['startMs', 'endMs', 'text', 'workspaceId'])
      .where('meetingId', '=', meetingId)
      .where('lane', '=', 'them')
      .execute()
  ).map((s) => ({ ...s, startMs: Number(s.startMs), endMs: Number(s.endMs) }));
  const workspace = await tx
    .selectFrom('meetings')
    .select('workspaceId')
    .where('id', '=', meetingId)
    .executeTakeFirst();
  if (workspace === undefined) return 0;
  const workspaceId = workspace.workspaceId;
  let added = 0;
  for (const line of missingCaptionLines(captions, stored)) {
    const person = line.externalId === null ? undefined : rowOf.get(line.externalId);
    let clusterId: string | null = null;
    if (person !== undefined) {
      const cluster = await tx
        .insertInto('speakerClusters')
        .values({
          id: `spc_${newUlid()}`,
          workspaceId,
          meetingId,
          lane: 'them',
          providerLabel: `caption~${person}`,
          participantId: person,
        })
        .onConflict((oc) =>
          oc.columns(['meetingId', 'lane', 'providerLabel']).doUpdateSet({ updatedAt: new Date() }),
        )
        .returning('id')
        .executeTakeFirstOrThrow();
      clusterId = cluster.id;
    }
    await tx
      .insertInto('transcriptSegments')
      .values({
        id: `seg_${newUlid()}`,
        workspaceId,
        meetingId,
        lane: 'them',
        speakerClusterId: clusterId,
        startMs: line.startMs,
        endMs: line.endMs,
        text: line.text,
        rawText: line.text,
        language: 'und',
        source: 'caption',
      })
      .execute();
    added += 1;
  }
  return added;
}
