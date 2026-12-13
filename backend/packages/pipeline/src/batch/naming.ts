import { newUlid, Word, type Segment } from '@meetyou/contracts';
import type { WorkspaceTx } from '@meetyou/db';
import { timedWordsCoverText } from '@meetyou/providers';
import { z } from 'zod';

import { attributeLines, lineEvidence, speakerTurns, splitAtSpeakerChanges } from './align.ts';
import { captionMarks, loadCaptions } from './captions.ts';

/** The capture adapter reserves this format for its synthetic name-derived participant IDs. */
const NAME_DERIVED_ID = /^p_[0-9a-f]{8}$/;

const nameKey = (name: string) => name.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Meet participant ID → participant row. A name-derived ID points to the row with Meet's stable ID
 * when exactly one other person has that name, so one person's signals are never split in two.
 * When several stable IDs share the name, the alias could be any of them, so it gets no row and
 * its signals name nobody.
 */
export function participantRowsByExternalId(
  participants: readonly {
    id: string;
    displayName: string;
    isSelf: boolean;
    externalId: string | null;
  }[],
): Map<string, string> {
  const rows = new Map<string, string>();
  const others = participants.filter((p) => !p.isSelf && p.externalId !== null);
  for (const p of others) {
    if (p.externalId === null) continue;
    let row = p.id;
    if (NAME_DERIVED_ID.test(p.externalId)) {
      const stable = others.filter(
        (o) =>
          o.id !== p.id &&
          !NAME_DERIVED_ID.test(o.externalId ?? '') &&
          nameKey(o.displayName) === nameKey(p.displayName),
      );
      if (stable.length > 1) continue;
      if (stable[0] !== undefined) row = stable[0].id;
    }
    rows.set(p.externalId, row);
  }
  return rows;
}

/** Load the meeting-local roster and signals in the same participant ID namespace. */
export async function loadSpeakerEvidence(tx: WorkspaceTx, meetingId: string) {
  const participants = await tx
    .selectFrom('participants')
    .select(['id', 'externalId', 'displayName', 'isSelf'])
    .where('meetingId', '=', meetingId)
    .execute();
  const rawSignals = (
    await tx
      .selectFrom('speakerSignals')
      .select(['externalId', 'atMs'])
      .where('meetingId', '=', meetingId)
      .execute()
  ).map((s) => ({ externalId: s.externalId, atMs: Number(s.atMs) }));
  // Meet captions name who spoke too (ADR-0015), including people with no tile on screen.
  const captions = await loadCaptions(tx, meetingId);
  rawSignals.push(...captionMarks(captions));
  const rowOf = participantRowsByExternalId(participants);
  // A signal from someone without a row is still evidence that another person spoke; its key
  // cannot be a row ID, so a line it wins stays unnamed.
  const signals = rawSignals.map((s) => ({
    externalId: rowOf.get(s.externalId) ?? `?${s.externalId}`,
    atMs: s.atMs,
  }));

  return { participants, turns: speakerTurns(signals), rowOf, captions };
}

/**
 * FR-SPK-03: names remote lines using timed speaker evidence and conservative batch inference.
 * Assignments already stored on clusters are preserved. Fresh batch voices can inform attribution
 * on existing rows; the stored provider labels still determine cluster identity.
 */
export async function applySpeakerNames(
  tx: WorkspaceTx,
  meetingId: string,
  carried: ReadonlyMap<string, string> = new Map(),
  freshBatchVoices: ReadonlyMap<string, string> = new Map(),
  evidence?: Awaited<ReturnType<typeof loadSpeakerEvidence>>,
): Promise<number> {
  const { participants, turns } = evidence ?? (await loadSpeakerEvidence(tx, meetingId));
  const lines = (
    await tx
      .selectFrom('transcriptSegments as s')
      .leftJoin('speakerClusters as c', 'c.id', 's.speakerClusterId')
      .select([
        's.id',
        's.workspaceId',
        's.meetingId',
        's.startMs',
        's.endMs',
        's.source',
        's.text',
        's.rawText',
        's.language',
        's.words',
        's.flags',
        'c.id as clusterId',
        'c.providerLabel',
        'c.participantId',
      ])
      .where('s.meetingId', '=', meetingId)
      .where('s.lane', '=', 'them')
      .where('s.source', '!=', 'caption')
      .execute()
  ).map((s) => ({
    ...s,
    startMs: Number(s.startMs),
    endMs: Number(s.endMs),
    voice: s.providerLabel?.split('~')[0],
  }));
  let named = 0;
  if (lines.length === 0) return named;
  // A line in which Meet's mark moved from one person to another is cut where it moved.
  const splitPerson = new Map<string, string>();
  const isRow = new Set(participants.filter((p) => !p.isSelf).map((p) => p.id));
  for (const line of [...lines]) {
    if (line.participantId !== null) continue;
    if (lineEvidence(line, turns) !== 'mixed') continue;
    const parts = splitLine(line, turns);
    if (parts === undefined || parts.some((p) => !isRow.has(p.person))) continue;
    await replaceLine(tx, line, parts);
    lines.splice(lines.indexOf(line), 1, ...parts.map((p) => p.line));
    for (const p of parts) splitPerson.set(p.line.id, p.person);
  }

  const people = attributeLines(
    lines.map((l) => {
      const known = l.participantId ?? splitPerson.get(l.id);
      const previous = carried.get(l.id);
      return {
        id: l.id,
        voice: splitPerson.has(l.id) ? undefined : (freshBatchVoices.get(l.id) ?? l.voice),
        startMs: l.startMs,
        endMs: l.endMs,
        ...(known === undefined ? {} : { known }),
        ...(previous !== undefined && isRow.has(previous) ? { carried: previous } : {}),
      };
    }),
    turns,
    // Batch labels hold one voice for the whole file; live labels restart per provider stream.
    (voice) => voice.startsWith('batch_'),
  );

  // Only lines whose cluster has no name yet change.
  const open = lines.filter((l) => l.participantId === null);
  const byCluster = new Map<string | null, typeof open>();
  for (const line of open) {
    const members = byCluster.get(line.clusterId);
    if (members === undefined) byCluster.set(line.clusterId, [line]);
    else members.push(line);
  }
  for (const [clusterId, members] of byCluster) {
    const persons = members.map((l) => people.get(l.id));
    const first = persons[0];
    if (
      clusterId !== null &&
      first !== undefined &&
      isRow.has(first) &&
      persons.every((p) => p === first)
    ) {
      await tx
        .updateTable('speakerClusters')
        .set({ participantId: first })
        .where('id', '=', clusterId)
        .where('participantId', 'is', null)
        .execute();
      named += members.length;
      continue;
    }
    for (const person of new Set(persons)) {
      if (person === undefined || !isRow.has(person)) continue;
      const moving = members.filter((l) => people.get(l.id) === person);
      const sample = moving[0];
      if (sample === undefined) continue;
      const base =
        sample.voice ?? (sample.source === 'batch' ? 'batch_unclustered' : 'unclustered');
      const target = await personCluster(tx, sample, `${base}~${person}`, person);
      if (target === undefined) continue;
      await tx
        .updateTable('transcriptSegments')
        .set({ speakerClusterId: target })
        .where('meetingId', '=', meetingId)
        .where(
          'id',
          'in',
          moving.map((l) => l.id),
        )
        .execute();
      named += moving.length;
    }
  }
  return named;
}

/** The cluster of one voice's lines said by `person`; undefined if the user renamed it since. */
async function personCluster(
  tx: WorkspaceTx,
  line: { workspaceId: string; meetingId: string },
  label: string,
  person: string,
): Promise<string | undefined> {
  const row = await tx
    .insertInto('speakerClusters')
    .values({
      id: `spc_${newUlid()}`,
      workspaceId: line.workspaceId,
      meetingId: line.meetingId,
      lane: 'them',
      providerLabel: label,
      participantId: person,
    })
    // Touching the row makes RETURNING give the existing one on a conflict.
    .onConflict((oc) =>
      oc.columns(['meetingId', 'lane', 'providerLabel']).doUpdateSet({ updatedAt: new Date() }),
    )
    .returning(['id', 'participantId'])
    .executeTakeFirstOrThrow();
  return row.participantId === person ? row.id : undefined;
}

type StoredLine = {
  id: string;
  workspaceId: string;
  meetingId: string;
  startMs: number;
  endMs: number;
  source: Segment['source'];
  text: string;
  rawText: string;
  language: string;
  words: unknown;
  flags: Segment['flags'];
  clusterId: string | null;
  providerLabel: string | null;
  participantId: string | null;
  voice: string | undefined;
};

/**
 * The parts of a line cut at its word times where Meet's mark changed person (fix for "the speaker
 * changes halfway"). Each timed word must match its original token, with a corresponding display
 * token, so the cut can preserve the text and keep each word with its speaker.
 */
function splitLine(
  line: StoredLine,
  turns: ReturnType<typeof speakerTurns>,
): { line: StoredLine; person: string }[] | undefined {
  let raw: unknown = line.words;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  const parsed = z.array(Word).safeParse(raw);
  if (!parsed.success || parsed.data.length < 2) return undefined;
  const words = parsed.data;
  const tokens = (text: string) => text.split(/\s+/).filter((t) => t !== '');
  const text = tokens(line.text);
  const rawText = tokens(line.rawText);
  if (text.length !== words.length || rawText.length !== words.length) return undefined;
  if (
    words.some(
      (word, i) =>
        word.startMs < line.startMs ||
        word.endMs > line.endMs ||
        !timedWordsCoverText(rawText[i] ?? '', [word]),
    )
  ) {
    return undefined;
  }
  const parts = splitAtSpeakerChanges(words, turns);
  if (parts === undefined) return undefined;
  return parts.map((part) => ({
    person: part.person,
    line: {
      ...line,
      id: `seg_${newUlid()}`,
      startMs: words[part.from]?.startMs ?? line.startMs,
      endMs: words[part.to - 1]?.endMs ?? line.endMs,
      text: text.slice(part.from, part.to).join(' '),
      rawText: rawText.slice(part.from, part.to).join(' '),
      words: words.slice(part.from, part.to),
    },
  }));
}

/** Stores the parts in place of the line; its citations go to the longest part, questions to all. */
async function replaceLine(
  tx: WorkspaceTx,
  line: StoredLine,
  parts: readonly { line: StoredLine }[],
): Promise<void> {
  await tx
    .insertInto('transcriptSegments')
    .values(
      parts.map(({ line: p }) => ({
        id: p.id,
        workspaceId: p.workspaceId,
        meetingId: p.meetingId,
        lane: 'them' as const,
        speakerClusterId: p.clusterId,
        startMs: p.startMs,
        endMs: p.endMs,
        text: p.text,
        rawText: p.rawText,
        language: p.language,
        source: p.source,
        words: JSON.stringify(p.words),
        flags: p.flags,
      })),
    )
    .execute();
  const longest = [...parts].sort(
    (a, b) => b.line.endMs - b.line.startMs - (a.line.endMs - a.line.startMs),
  )[0];
  if (longest === undefined) return;
  const cites = await tx
    .selectFrom('citations')
    .select(['id', 'summaryItemId'])
    .where('segmentId', '=', line.id)
    .execute();
  for (const c of cites) {
    const taken = await tx
      .selectFrom('citations')
      .select('id')
      .where('summaryItemId', '=', c.summaryItemId)
      .where('segmentId', '=', longest.line.id)
      .executeTakeFirst();
    if (taken !== undefined) {
      await tx.deleteFrom('citations').where('id', '=', c.id).execute();
    } else {
      await tx
        .updateTable('citations')
        .set({ segmentId: longest.line.id })
        .where('id', '=', c.id)
        .execute();
    }
  }
  const questions = await tx
    .selectFrom('meetingQuestions')
    .select(['id', 'segmentIds'])
    .where('meetingId', '=', line.meetingId)
    .execute();
  for (const q of questions) {
    if (!q.segmentIds.includes(line.id)) continue;
    const ids = q.segmentIds.flatMap((id) => (id === line.id ? parts.map((p) => p.line.id) : [id]));
    await tx
      .updateTable('meetingQuestions')
      .set({ segmentIds: [...new Set(ids)] })
      .where('id', '=', q.id)
      .execute();
  }
  await tx.deleteFrom('transcriptSegments').where('id', '=', line.id).execute();
}

/** Names the live (streaming) lines, before the first notes are written (S3-03 → S3-04). */
export function nameLiveClusters(tx: WorkspaceTx, meetingId: string): Promise<number> {
  return applySpeakerNames(tx, meetingId);
}
