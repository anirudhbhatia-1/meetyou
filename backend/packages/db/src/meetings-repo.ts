import type { Lane, Segment } from '@meetyou/contracts';
import { sql } from 'kysely';

import type { WorkspaceTx } from './db.ts';

/**
 * Realtime-path writes (S2-04, S2-05, S2-07, S2-14). Every function takes a transaction from
 * `Db.inWorkspace`, so row-level security scopes it; callers pass the IDs (prefixed ULIDs).
 * Writes are idempotent where a retry can repeat them (segments, usage, video assets).
 */

export interface NewMeeting {
  id: string;
  workspaceId: string;
  sessionId: string;
  externalMeetingCode: string | null;
  title?: string;
  startedAt: Date;
}

/** The meeting a capture session records into (the API's `POST /sessions`, S2-09, calls this). */
export async function createMeetingForSession(tx: WorkspaceTx, meeting: NewMeeting): Promise<void> {
  await tx
    .insertInto('meetings')
    .values({
      id: meeting.id,
      workspaceId: meeting.workspaceId,
      sessionId: meeting.sessionId,
      platform: 'google_meet',
      externalMeetingCode: meeting.externalMeetingCode,
      ...(meeting.title !== undefined ? { title: meeting.title.slice(0, 200) } : {}),
      startedAt: meeting.startedAt,
    })
    .execute();
}

export async function meetingForSession(
  tx: WorkspaceTx,
  sessionId: string,
): Promise<{ id: string; endedAt: Date | null } | undefined> {
  return (
    tx
      .selectFrom('meetings')
      .select(['id', 'endedAt'])
      .where('sessionId', '=', sessionId)
      // A soft-deleted meeting is gone for every session-scoped caller (recover, video sign).
      .where('deletedAt', 'is', null)
      .executeTakeFirst()
  );
}

/**
 * Stores final segments (ARCHITECTURE §8.1 step 5). A segment's `speakerClusterId` is the
 * provider's label within the meeting ("spk_2"); it becomes a `speaker_clusters` row, created on
 * first use. A segment stored before (a retry) is left as it is.
 */
export async function storeSegments(
  tx: WorkspaceTx,
  segments: readonly Segment[],
  newClusterId: () => string,
): Promise<void> {
  const clusters = new Map<string, string>();
  for (const segment of segments) {
    const label = segment.speakerClusterId;
    if (label === undefined) continue;
    const key = `${segment.meetingId}|${segment.lane}|${label}`;
    if (clusters.has(key)) continue;
    clusters.set(
      key,
      await clusterRowId(
        tx,
        segment.workspaceId,
        segment.meetingId,
        segment.lane,
        label,
        newClusterId,
      ),
    );
  }
  // 13 parameters a row: chunks keep a long batch pass under Postgres's 65,535 bind limit.
  for (let i = 0; i < segments.length; i += SEGMENT_INSERT_ROWS) {
    await insertSegments(tx, segments.slice(i, i + SEGMENT_INSERT_ROWS), clusters);
  }
}

const SEGMENT_INSERT_ROWS = 1000;

async function insertSegments(
  tx: WorkspaceTx,
  segments: readonly Segment[],
  clusters: ReadonlyMap<string, string>,
): Promise<void> {
  await tx
    .insertInto('transcriptSegments')
    .values(
      segments.map((s) => ({
        id: s.id,
        workspaceId: s.workspaceId,
        meetingId: s.meetingId,
        lane: s.lane,
        speakerClusterId:
          s.speakerClusterId === undefined
            ? null
            : (clusters.get(`${s.meetingId}|${s.lane}|${s.speakerClusterId}`) ?? null),
        startMs: s.startMs,
        endMs: s.endMs,
        text: s.text,
        rawText: s.rawText,
        language: s.language,
        source: s.source,
        words: s.words === undefined ? null : JSON.stringify(s.words),
        flags: s.flags,
      })),
    )
    .onConflict((oc) => oc.column('id').doNothing())
    .execute();
}

async function clusterRowId(
  tx: WorkspaceTx,
  workspaceId: string,
  meetingId: string,
  lane: Lane,
  providerLabel: string,
  newClusterId: () => string,
): Promise<string> {
  const row = await tx
    .insertInto('speakerClusters')
    .values({
      id: newClusterId(),
      workspaceId,
      meetingId,
      lane,
      providerLabel,
      participantId: null,
    })
    // Touching the row makes RETURNING give the existing ID on a conflict.
    .onConflict((oc) =>
      oc.columns(['meetingId', 'lane', 'providerLabel']).doUpdateSet({ updatedAt: new Date() }),
    )
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/** Recording ended: the meeting moves to processing (the pipeline takes it from there, S3-03). */
export async function endMeeting(tx: WorkspaceTx, meetingId: string, endedAt: Date): Promise<void> {
  await tx
    .updateTable('meetings')
    .set({ endedAt, status: 'processing', processingStep: 'finalizing' })
    .where('id', '=', meetingId)
    .where('endedAt', 'is', null)
    .execute();
}

export interface UsageRecord {
  workspaceId: string;
  meetingId: string;
  sttProvider: string | null;
  sttSecondsMe: number;
  sttSecondsThem: number;
  storageBytes: number;
  estimatedCostUsd: number;
}

/** One row per meeting for the realtime path (S2-07); every save adds to it. */
export function realtimeUsageId(meetingId: string): string {
  return `use_rt_${meetingId}`;
}

/**
 * Adds one save's growth to the meeting's realtime usage row (S5-H3). Gateway instances that held
 * the session one after another (failover, S5-H1) each add their own part, so none overwrites
 * another's counts.
 */
export async function addRealtimeUsage(tx: WorkspaceTx, usage: UsageRecord): Promise<void> {
  await tx
    .insertInto('usageRecords')
    .values({
      id: realtimeUsageId(usage.meetingId),
      workspaceId: usage.workspaceId,
      meetingId: usage.meetingId,
      llmModel: null,
      sttProvider: usage.sttProvider,
      sttSecondsMe: usage.sttSecondsMe.toFixed(3),
      sttSecondsThem: usage.sttSecondsThem.toFixed(3),
      storageBytes: usage.storageBytes,
      estimatedCostUsd: usage.estimatedCostUsd.toFixed(6),
    })
    .onConflict((oc) =>
      oc.column('id').doUpdateSet({
        sttProvider: sql<
          string | null
        >`coalesce(excluded.stt_provider, usage_records.stt_provider)`,
        sttSecondsMe: sql<string>`usage_records.stt_seconds_me + excluded.stt_seconds_me`,
        sttSecondsThem: sql<string>`usage_records.stt_seconds_them + excluded.stt_seconds_them`,
        storageBytes: sql<number>`usage_records.storage_bytes + excluded.storage_bytes`,
        estimatedCostUsd: sql<string>`usage_records.estimated_cost_usd + excluded.estimated_cost_usd`,
        updatedAt: new Date(),
      }),
    )
    .execute();
}

/**
 * One audio asset per lane (the lane's chunk prefix): retention deletes it (D-02, S2-10) and the
 * pipeline sets `delete_after` once the notes exist. Bytes and duration are added per save, so
 * gateway instances that held a session in turn each add their part (S5-H3).
 */
export async function addAudioAsset(
  tx: WorkspaceTx,
  asset: {
    workspaceId: string;
    meetingId: string;
    lane: Lane;
    storageKey: string;
    codec: 'pcm16' | 'opus';
    bytes: number;
    durationMs: number;
  },
): Promise<void> {
  await tx
    .insertInto('audioAssets')
    .values({
      id: `aud_${asset.meetingId}_${asset.lane}`,
      ...asset,
      deleteAfter: null,
    })
    .onConflict((oc) =>
      oc.column('id').doUpdateSet({
        bytes: sql<number>`audio_assets.bytes + excluded.bytes`,
        durationMs: sql<number>`audio_assets.duration_ms + excluded.duration_ms`,
      }),
    )
    .execute();
}

export interface VideoAssetRow {
  id: string;
  workspaceId: string;
  meetingId: string;
  /** Null for the finalized playback file of the meeting. */
  partId: string | null;
  status: 'uploading' | 'processing' | 'ready' | 'failed' | 'expired';
  mimeType: 'video/mp4' | 'video/webm';
  startMs: number;
  durationMs: number | null;
  fragments: number | null;
  storageKey: string | null;
  bytes: number | null;
  deleteAfter: Date | null;
}

/** One row per part, and one for the finalized file (S2-14); a re-run updates it. */
export async function upsertVideoAsset(tx: WorkspaceTx, row: VideoAssetRow): Promise<void> {
  const { id, workspaceId, meetingId, partId, ...rest } = row;
  await tx
    .insertInto('videoAssets')
    .values({ id, workspaceId, meetingId, partId, ...rest })
    .onConflict((oc) =>
      oc.columns(['meetingId', 'partId']).doUpdateSet({ ...rest, updatedAt: new Date() }),
    )
    .execute();
}

/**
 * "What people speak" (PRD ML-01) for the STT language: the first user's setting, since Phase 1
 * has one user per workspace; `auto` when the user has no settings row yet.
 */
export async function transcriptLanguageMode(
  tx: WorkspaceTx,
): Promise<'auto' | 'english' | 'hindi' | 'hinglish'> {
  const row = await tx
    .selectFrom('userSettings')
    .select('transcriptLanguageMode')
    .orderBy('createdAt')
    .limit(1)
    .executeTakeFirst();
  return row?.transcriptLanguageMode ?? 'auto';
}

/** Workspace glossary for STT key terms (S2-04, ARCHITECTURE §6.1). */
export async function glossaryTerms(tx: WorkspaceTx): Promise<string[]> {
  const rows = await tx.selectFrom('glossaryTerms').select('term').orderBy('term').execute();
  return rows.map((r) => r.term);
}

/**
 * Names Meet showed in a recording, oldest first: the gateway reloads them when it takes a live
 * session over from a failed instance, so they stay in the STT keyterms.
 */
export async function meetParticipantNames(tx: WorkspaceTx, meetingId: string): Promise<string[]> {
  const rows = await tx
    .selectFrom('participants')
    .select('displayName')
    .where('meetingId', '=', meetingId)
    .where('source', '=', 'dom')
    .orderBy('createdAt')
    .execute();
  return rows.map((r) => r.displayName);
}

/** A recording starts this close to its calendar event's times (ADR-0013). */
const EVENT_MATCH_MS = 30 * 60 * 1000;

/**
 * ADR-0013: links a new recording to the user's calendar event with the same Meet code that is on
 * now (or within 30 minutes), takes the event's title, and copies the notes written before the
 * call into the meeting's notes (session time 0). Returns those notes, or null without a match.
 */
export async function linkCalendarEvent(
  tx: WorkspaceTx,
  input: {
    meetingId: string;
    workspaceId: string;
    userId: string;
    meetCode: string | null;
    at: Date;
    newId: () => string;
  },
): Promise<{ eventId: string; notes: { id: string; text: string }[] } | null> {
  if (input.meetCode === null) return null;
  const event = await tx
    .selectFrom('calendarEvents as e')
    .innerJoin('calendarConnections as c', 'c.id', 'e.connectionId')
    .select(['e.id', 'e.title', 'e.startsAt'])
    .where('c.userId', '=', input.userId)
    .where('e.meetCode', '=', input.meetCode)
    // Only events the latest poll still saw: a moved or cancelled instance of a recurring series
    // shares the Meet code and must not give its title or notes.
    .whereRef('e.syncedAt', '>=', 'c.lastSyncedAt')
    .where('e.startsAt', '<=', new Date(input.at.getTime() + EVENT_MATCH_MS))
    .where('e.endsAt', '>=', new Date(input.at.getTime() - EVENT_MATCH_MS))
    .orderBy(sql`abs(extract(epoch from (e.starts_at - ${input.at.toISOString()}::timestamptz)))`)
    .limit(1)
    .executeTakeFirst();
  if (event === undefined) return null;
  await tx
    .updateTable('meetings')
    .set({
      calendarEventId: event.id,
      // The event's name wins over what Meet shows; the AI title never replaces either.
      ...(event.title.trim() !== '' ? { title: event.title.slice(0, 200) } : {}),
    })
    .where('id', '=', input.meetingId)
    .execute();
  const pre = await tx
    .selectFrom('calendarEventNotes')
    .select('text')
    .where('eventId', '=', event.id)
    .orderBy('order')
    .execute();
  const notes = pre.map((n) => ({ id: input.newId(), text: n.text }));
  for (const [order, note] of notes.entries()) {
    await tx
      .insertInto('notes')
      .values({
        id: note.id,
        workspaceId: input.workspaceId,
        meetingId: input.meetingId,
        text: note.text,
        sessionMs: 0,
        marker: null,
        order,
      })
      .execute();
  }
  return { eventId: event.id, notes };
}

/** The other attendees of the recording's calendar event, for keyterms and naming (ADR-0013). */
export async function calendarAttendees(
  tx: WorkspaceTx,
  meetingId: string,
): Promise<{ name: string | null; email: string | null }[]> {
  const row = await tx
    .selectFrom('meetings as m')
    .innerJoin('calendarEvents as e', 'e.id', 'm.calendarEventId')
    .select('e.attendees')
    .where('m.id', '=', meetingId)
    .executeTakeFirst();
  return (row?.attendees ?? [])
    .filter((a) => !a.self)
    .map((a) => ({ name: a.name, email: a.email }));
}
