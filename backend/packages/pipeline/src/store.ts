import { newUlid } from '@meetyou/contracts';
import type { WorkspaceTx } from '@meetyou/db';
import type { LlmUsage } from '@meetyou/providers';
import type { TemplateId, ValidatedSummary } from '@meetyou/summarizer';

import { textSimilarity } from './batch/align.ts';

/**
 * Summary versions (ARCHITECTURE §10.2 step 7, FR-SUM-07): every run adds a version; a regenerated
 * version waits as a candidate until the user keeps it, so the notes they were reading never change
 * under them. Items, citations and the LLM usage row are written in the same transaction.
 */
export interface StoreSummaryInput {
  workspaceId: string;
  meetingId: string;
  template: TemplateId;
  language: string;
  model: string;
  /** False for regenerated versions (keep / go back); true for the first and the batch pass. */
  accepted: boolean;
  summary: ValidatedSummary;
  usage: LlmUsage;
}

/**
 * One writer per meeting at a time: a rewrite, the batch pass and its re-summary may finish
 * together, and versions, citations and the self participant must not race (row lock until commit).
 */
export async function lockMeeting(tx: WorkspaceTx, meetingId: string): Promise<boolean> {
  const row = await tx
    .selectFrom('meetings')
    .select('id')
    .where('id', '=', meetingId)
    .where('deletedAt', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  return row !== undefined;
}

async function nextVersion(tx: WorkspaceTx, meetingId: string): Promise<number> {
  if (!(await lockMeeting(tx, meetingId))) throw new Error('Summary meeting is unavailable');
  const row = await tx
    .selectFrom('summaries')
    .select((eb) => eb.fn.max('version').as('max'))
    .where('meetingId', '=', meetingId)
    .executeTakeFirst();
  return Number(row?.max ?? 0) + 1;
}

export async function storeSummary(
  tx: WorkspaceTx,
  input: StoreSummaryInput,
): Promise<{ summaryId: string; version: number; droppedAnchorItemCount: number }> {
  const summaryId = `sum_${newUlid()}`;
  const version = await nextVersion(tx, input.meetingId);
  // Inserted unaccepted; `acceptSummary` below switches over once its items exist.
  await tx
    .insertInto('summaries')
    .values({
      id: summaryId,
      workspaceId: input.workspaceId,
      meetingId: input.meetingId,
      version,
      template: input.template,
      language: input.language,
      model: input.model,
      status: 'ready',
      overview: input.summary.overview,
      accepted: false,
    })
    .execute();
  // The batch pass may have replaced the segments since this run read them: cite only what exists.
  const cited = [...new Set(input.summary.items.flatMap((i) => i.segmentIds))];
  const existing = new Set(
    cited.length === 0
      ? []
      : (
          await tx
            .selectFrom('transcriptSegments')
            .select('id')
            .where('meetingId', '=', input.meetingId)
            .where('id', 'in', cited)
            .execute()
        ).map((r) => r.id),
  );
  // Notes may also have been removed while the model was working.
  const anchors = [...new Set(input.summary.items.flatMap((item) => item.anchorNoteId ?? []))];
  const existingAnchors = new Set(
    anchors.length === 0
      ? []
      : (
          await tx
            .selectFrom('notes')
            .select('id')
            .where('meetingId', '=', input.meetingId)
            .where('id', 'in', anchors)
            .execute()
        ).map((row) => row.id),
  );
  let droppedAnchorItemCount = 0;
  for (const item of input.summary.items) {
    if (item.anchorNoteId !== null && !existingAnchors.has(item.anchorNoteId)) {
      droppedAnchorItemCount += 1;
      continue;
    }
    const itemId = `sit_${newUlid()}`;
    const segmentIds = item.segmentIds.filter((id) => existing.has(id));
    await tx
      .insertInto('summaryItems')
      .values({
        id: itemId,
        workspaceId: input.workspaceId,
        meetingId: input.meetingId,
        summaryId,
        kind: item.kind,
        text: item.text,
        anchorNoteId: item.anchorNoteId,
        ownerParticipantId: item.ownerParticipantId,
        dueDate: item.dueDate,
        duePhrase: item.duePhrase,
        status: item.kind === 'action_item' ? 'open' : null,
        flagged: item.flagged || segmentIds.length !== item.segmentIds.length,
        order: item.order,
      })
      .execute();
    for (const segmentId of segmentIds) {
      await tx
        .insertInto('citations')
        .values({
          id: `cit_${newUlid()}`,
          workspaceId: input.workspaceId,
          meetingId: input.meetingId,
          summaryItemId: itemId,
          segmentId,
        })
        .execute();
    }
  }
  if (input.accepted) await acceptSummary(tx, input.meetingId, summaryId);
  // Cost per meeting (AGENTS §3 rule 10): one row per summary version; thinking is billed as output.
  await tx
    .insertInto('usageRecords')
    .values({
      id: `use_sum_${summaryId}`,
      workspaceId: input.workspaceId,
      meetingId: input.meetingId,
      sttProvider: null,
      llmModel: input.model,
      inputTokens: input.usage.inputTokens,
      outputTokens: input.usage.outputTokens + input.usage.thinkingTokens,
    })
    .execute();
  return { summaryId, version, droppedAnchorItemCount };
}

/**
 * A run that produced nothing usable: recorded as a failed version, so the UI can say so. Tokens
 * the failed calls used are still billed, so they get a usage row like a stored version (S5-H3).
 */
export async function storeFailedSummary(
  tx: WorkspaceTx,
  input: Pick<
    StoreSummaryInput,
    'workspaceId' | 'meetingId' | 'template' | 'language' | 'model'
  > & {
    usage?: StoreSummaryInput['usage'];
  },
): Promise<void> {
  const summaryId = `sum_${newUlid()}`;
  await tx
    .insertInto('summaries')
    .values({
      id: summaryId,
      workspaceId: input.workspaceId,
      meetingId: input.meetingId,
      version: await nextVersion(tx, input.meetingId),
      template: input.template,
      language: input.language,
      model: input.model,
      status: 'failed',
      overview: null,
      accepted: false,
    })
    .execute();
  const usage = input.usage;
  if (usage === undefined || usage.inputTokens + usage.outputTokens + usage.thinkingTokens === 0) {
    return;
  }
  await tx
    .insertInto('usageRecords')
    .values({
      id: `use_sum_${summaryId}`,
      workspaceId: input.workspaceId,
      meetingId: input.meetingId,
      sttProvider: null,
      llmModel: input.model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens + usage.thinkingTokens,
    })
    .execute();
}

/** Reworded action items still count as the same task at this similarity (and a compatible owner). */
const SAME_TASK = 0.6;

interface ItemMatch {
  id: string | null;
  score: number;
  sharedEvidence: boolean;
}

function recordBest(matches: Map<string, ItemMatch>, id: string, match: ItemMatch) {
  const current = matches.get(id);
  if (current === undefined || match.score > current.score) {
    matches.set(id, match);
  } else if (match.score === current.score && match.id !== current.id) {
    // Retain the tied score so weaker matches do not take its place.
    matches.set(id, { ...match, id: null });
  }
}

/**
 * Makes `summaryId` the notes the user reads (first run, batch pass, or Keep after a rewrite) and
 * carries action progress and supported edits from the version it replaces (ARCHITECTURE §9.3,
 * FR-SUM-08). The caller holds the meeting lock while selecting and accepting a version.
 */
export async function acceptSummary(
  tx: WorkspaceTx,
  meetingId: string,
  summaryId: string,
): Promise<void> {
  const previous = await tx
    .selectFrom('summaries')
    .select('id')
    .where('meetingId', '=', meetingId)
    .where('accepted', '=', true)
    .where('id', '<>', summaryId)
    .executeTakeFirst();
  await tx
    .updateTable('summaries')
    .set({ accepted: false })
    .where('meetingId', '=', meetingId)
    .execute();
  await tx.updateTable('summaries').set({ accepted: true }).where('id', '=', summaryId).execute();
  // The meeting's template is the one of the notes the user reads: filters and later re-runs
  // (batch pass) follow a kept rewrite, e.g. to MoM.
  const kept = await tx
    .selectFrom('summaries')
    .select('template')
    .where('id', '=', summaryId)
    .executeTakeFirstOrThrow();
  await tx
    .updateTable('meetings')
    .set({ template: kept.template })
    .where('id', '=', meetingId)
    .where('template', '<>', kept.template)
    .execute();
  if (previous === undefined) return;

  const items = (id: string) =>
    tx
      .selectFrom('summaryItems')
      .select([
        'id',
        'kind',
        'text',
        'anchorNoteId',
        'ownerParticipantId',
        'dueDate',
        'duePhrase',
        'status',
        'completedAt',
        'userEdited',
      ])
      .where('summaryId', '=', id)
      .where('kind', 'in', ['action_item', 'decision', 'question', 'anchor_detail'])
      .orderBy('order')
      .execute();
  const before = await items(previous.id);
  const after = await items(summaryId);
  if (before.length === 0 || after.length === 0) return;
  const citations = await tx
    .selectFrom('citations')
    .select(['summaryItemId', 'segmentId'])
    .where('meetingId', '=', meetingId)
    .where(
      'summaryItemId',
      'in',
      [...before, ...after].map((item) => item.id),
    )
    .execute();
  const evidence = new Map<string, Set<string>>();
  for (const citation of citations) {
    const segments = evidence.get(citation.summaryItemId) ?? new Set<string>();
    segments.add(citation.segmentId);
    evidence.set(citation.summaryItemId, segments);
  }

  const oldMatches = new Map<string, ItemMatch>();
  const newMatches = new Map<string, ItemMatch>();
  for (const item of after) {
    const newEvidence = evidence.get(item.id);
    for (const old of before) {
      if (old.kind !== item.kind || old.anchorNoteId !== item.anchorNoteId) continue;
      const oldEvidence = evidence.get(old.id);
      const exactEvidence =
        oldEvidence !== undefined &&
        oldEvidence.size === newEvidence?.size &&
        [...oldEvidence].every((id) => newEvidence.has(id));
      const sharedEvidence =
        oldEvidence !== undefined &&
        newEvidence !== undefined &&
        [...oldEvidence].some((id) => newEvidence.has(id));
      if (oldEvidence !== undefined && newEvidence !== undefined && !sharedEvidence) continue;
      if (item.kind !== 'action_item') {
        if (exactEvidence) {
          recordBest(oldMatches, old.id, { id: item.id, score: 1, sharedEvidence });
          recordBest(newMatches, item.id, { id: old.id, score: 1, sharedEvidence });
        }
        continue;
      }
      const owners =
        old.ownerParticipantId === null ||
        item.ownerParticipantId === null ||
        old.ownerParticipantId === item.ownerParticipantId;
      const similarity = textSimilarity(old.text, item.text);
      if (similarity < SAME_TASK || (!owners && !(old.userEdited && exactEvidence))) continue;
      const sameOwner =
        old.ownerParticipantId !== null && old.ownerParticipantId === item.ownerParticipantId;
      const score = similarity + Number(sharedEvidence) + Number(sameOwner) * 0.01;
      recordBest(oldMatches, old.id, { id: item.id, score, sharedEvidence });
      recordBest(newMatches, item.id, { id: old.id, score, sharedEvidence });
    }
  }
  const oldById = new Map(before.map((item) => [item.id, item]));
  for (const item of after) {
    const match = newMatches.get(item.id);
    if (match === undefined || match.id === null) continue;
    const old = oldById.get(match.id);
    if (old === undefined || oldMatches.get(old.id)?.id !== item.id || item.userEdited) continue;
    const keepEdits = old.userEdited && match.sharedEvidence;
    const status = old.status ?? 'open';
    const completedAt = status === 'done' ? old.completedAt : null;
    const action = item.kind === 'action_item';
    const progressChanged =
      action && (status !== item.status || completedAt?.getTime() !== item.completedAt?.getTime());
    if (!keepEdits && !progressChanged) continue;
    await tx
      .updateTable('summaryItems')
      .set({
        ...(progressChanged ? { status, completedAt } : {}),
        ...(keepEdits ? { text: old.text, userEdited: true } : {}),
        ...(keepEdits && action
          ? {
              ownerParticipantId: old.ownerParticipantId,
              dueDate: old.dueDate,
              duePhrase: old.duePhrase,
            }
          : {}),
      })
      .where('id', '=', item.id)
      .execute();
  }
}
