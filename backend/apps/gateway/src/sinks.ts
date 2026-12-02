import { newUlid, type Lane, type Segment } from '@meetyou/contracts';
import {
  addRealtimeUsage,
  endMeeting,
  storeSegments,
  upsertVideoAsset,
  type Db,
  type WorkspaceTx,
} from '@meetyou/db';

import { summarizeJob, summarizeJobKey } from '@meetyou/pipeline';
import { enqueue } from '@meetyou/queue';
import { audioPrefix } from '@meetyou/storage';
import { traced } from '@meetyou/tracing';
import { videoFinalizeJob, videoFinalizeJobKey } from '@meetyou/video';
import { sql } from 'kysely';

import type { ChunkStore, VideoPartInfo } from './chunk-store.ts';
import type { SessionUsage } from './usage.ts';

/** Which meeting a session writes into (the meeting ID is the session ID without a database). */
export interface SessionTarget {
  workspaceId: string;
  sessionId: string;
  meetingId: string;
  /** Registry epoch of the copy writing (S5-H1); usage deltas are kept per copy. */
  epoch?: number;
}

/**
 * Where a session's results go (ARCHITECTURE §6.1 steps 4 and 7, §8.1 step 5). Calls for one
 * session arrive in order; implementations must be safe to retry (IDs are fixed upstream).
 */
export interface SessionSink {
  segments(target: SessionTarget, segments: readonly Segment[]): Promise<void>;
  /** This copy's running totals; a sink that adds must keep what it already added (S5-H3). */
  usage(target: SessionTarget, usage: SessionUsage): Promise<void>;
  /**
   * The lane's first durable chunk: the audio asset exists from now on, so retention (D-02) finds
   * the audio even if no usage is ever saved (instance killed mid-call, S5-H3).
   */
  audioStarted?(target: SessionTarget, lane: Lane, codec: 'pcm16' | 'opus'): Promise<void>;
  ended(target: SessionTarget, endedAt: Date): Promise<void>;
  /** Video part timing (ADR-0011 §3.4); `video.finalize` lines parts up on the session clock. */
  videoPart(
    target: SessionTarget,
    info: Partial<VideoPartInfo> & { partId: string },
  ): Promise<void>;
  /** Who is in the call and who is talking (S3-04 speaker naming); sinks may ignore them. */
  speaker?(target: SessionTarget, signal: SpeakerSignal): Promise<void>;
}

/** Meet adapter signals, Meet's IDs for this call (ARCHITECTURE §4 capture events). */
export type SpeakerSignal =
  | { kind: 'joined'; externalId: string; displayName: string; atMs: number }
  | { kind: 'active'; externalId: string; atMs: number };

/** Local dev without a database: next to the audio in the chunk store. */
export class FileSink implements SessionSink {
  readonly #store: ChunkStore;

  constructor(store: ChunkStore) {
    this.#store = store;
  }

  segments(target: SessionTarget, segments: readonly Segment[]): Promise<void> {
    return this.#store.appendSegments(target.workspaceId, target.meetingId, segments);
  }

  usage(target: SessionTarget, usage: SessionUsage): Promise<void> {
    return this.#store.putUsage(usage, target.meetingId);
  }

  ended(): Promise<void> {
    return Promise.resolve();
  }

  videoPart(
    target: SessionTarget,
    info: Partial<VideoPartInfo> & { partId: string },
  ): Promise<void> {
    return this.#store.putVideoPartInfo(target.workspaceId, target.meetingId, info);
  }
}

/**
 * Postgres (S2-05, S2-07): segments in `transcript_segments`, usage in `usage_records`, and the
 * meeting moves to processing when the recording ends. The usage file is still written for
 * `check-session`. The end of a recording enqueues its jobs in the same transaction (outbox).
 */
export class DbSink implements SessionSink {
  readonly #db: Db;
  readonly #store: ChunkStore;
  readonly #enqueueVideoFinalize: boolean;
  readonly #enqueueSummary: boolean;
  /** What each session copy already added to the shared rows (S5-H3), by session and epoch. */
  readonly #added = new Map<string, SessionUsage>();

  /**
   * `enqueueVideoFinalize` / `enqueueSummary`: the meeting's end also creates the `video.finalize`
   * and `meeting.summarize` (S3-03) jobs in the same transaction (the queue is the outbox,
   * ADR-0005); both need the worker's queue schema.
   */
  constructor(
    db: Db,
    store: ChunkStore,
    options: { enqueueVideoFinalize?: boolean; enqueueSummary?: boolean } = {},
  ) {
    this.#db = db;
    this.#store = store;
    this.#enqueueVideoFinalize = options.enqueueVideoFinalize ?? false;
    this.#enqueueSummary = options.enqueueSummary ?? false;
  }

  segments(target: SessionTarget, segments: readonly Segment[]): Promise<void> {
    return traced(
      'segment.store',
      target.meetingId,
      { sessionId: target.sessionId, count: segments.length },
      () =>
        this.#db.inWorkspace(target.workspaceId, (tx) =>
          storeSegments(tx, segments, () => `spc_${newUlid()}`),
        ),
    );
  }

  async usage(target: SessionTarget, usage: SessionUsage): Promise<void> {
    await traced('usage.save', target.meetingId, { sessionId: target.sessionId }, () =>
      this.#saveUsage(target, usage),
    );
  }

  async #saveUsage(target: SessionTarget, usage: SessionUsage): Promise<void> {
    await this.#store.putUsage(usage, target.meetingId);
    const key = copyKey(target);
    const delta = usageGrowth(usage, this.#added.get(key));
    await this.#db.inWorkspace(target.workspaceId, async (tx) => {
      for (const lane of ['me', 'them'] as const) {
        if (delta.audioMs[lane] === 0 && delta.bytesByLane[lane] === 0) continue;
        await addAudioAsset(tx, target, lane, usage.codec ?? 'opus', {
          bytes: delta.bytesByLane[lane],
          durationMs: delta.audioMs[lane],
        });
      }
      await addRealtimeUsage(tx, {
        workspaceId: target.workspaceId,
        meetingId: target.meetingId,
        sttProvider: usage.stt.provider,
        sttSecondsMe: delta.sttMs.me / 1000,
        sttSecondsThem: delta.sttMs.them / 1000,
        storageBytes: delta.bytesStored,
        estimatedCostUsd: delta.estimatedCostUsd,
      });
    });
    // Only after the commit: a failed save is added again, in full, by the next one.
    this.#added.set(key, usage);
  }

  async audioStarted(target: SessionTarget, lane: Lane, codec: 'pcm16' | 'opus'): Promise<void> {
    await this.#db.inWorkspace(target.workspaceId, (tx) =>
      addAudioAsset(tx, target, lane, codec, { bytes: 0, durationMs: 0 }),
    );
  }

  ended(target: SessionTarget, endedAt: Date): Promise<void> {
    return traced('session.end', target.meetingId, { sessionId: target.sessionId }, () =>
      this.#ended(target, endedAt),
    );
  }

  #ended(target: SessionTarget, endedAt: Date): Promise<void> {
    this.#added.delete(copyKey(target));
    return this.#db.inWorkspace(target.workspaceId, async (tx) => {
      await endMeeting(tx, target.meetingId, endedAt);
      if (this.#enqueueSummary) {
        await enqueue(
          tx,
          summarizeJob,
          { workspaceId: target.workspaceId, meetingId: target.meetingId, reason: 'session_end' },
          { jobKey: summarizeJobKey(target.meetingId, 'session_end') },
        );
      }
      if (this.#enqueueVideoFinalize) {
        // The task waits for late uploads itself (re-checks, 24 h cap, ADR-0011 §3.4).
        await enqueue(
          tx,
          videoFinalizeJob,
          { workspaceId: target.workspaceId, meetingId: target.meetingId },
          { jobKey: videoFinalizeJobKey(target.meetingId) },
        );
      }
    });
  }

  /**
   * A participant row per Meet participant (updated by later events unless the user renamed it,
   * FR-SPK-05) and one row per active-speaker signal; the batch pass aligns them with clusters.
   */
  async speaker(target: SessionTarget, signal: SpeakerSignal): Promise<void> {
    await this.#db.inWorkspace(target.workspaceId, async (tx) => {
      if (signal.kind === 'joined') {
        await tx
          .insertInto('participants')
          .values({
            id: `prt_${newUlid()}`,
            workspaceId: target.workspaceId,
            meetingId: target.meetingId,
            displayName: signal.displayName,
            source: 'dom',
            externalId: signal.externalId,
          })
          .onConflict((oc) =>
            oc
              .columns(['meetingId', 'externalId'])
              .where('externalId', 'is not', null)
              .doUpdateSet({ displayName: signal.displayName })
              .where('participants.source', '=', 'dom'),
          )
          .execute();
        return;
      }
      await tx
        .insertInto('speakerSignals')
        .values({
          id: `sps_${newUlid()}`,
          workspaceId: target.workspaceId,
          meetingId: target.meetingId,
          externalId: signal.externalId,
          atMs: signal.atMs,
        })
        .onConflict((oc) => oc.columns(['meetingId', 'externalId', 'atMs']).doNothing())
        .execute();
    });
  }

  /** Timing next to the fragments (finalize reads it there) and a `video_assets` row per part. */
  async videoPart(
    target: SessionTarget,
    info: Partial<VideoPartInfo> & { partId: string },
  ): Promise<void> {
    await this.#store.putVideoPartInfo(target.workspaceId, target.meetingId, info);
    const part = (await this.#store.listVideoPartInfo(target.workspaceId, target.meetingId)).find(
      (p) => p.partId === info.partId,
    );
    if (part === undefined) return;
    await this.#db.inWorkspace(target.workspaceId, (tx) =>
      upsertVideoAsset(tx, {
        id: `va_${part.partId}`,
        workspaceId: target.workspaceId,
        meetingId: target.meetingId,
        partId: part.partId,
        status: 'uploading',
        mimeType: part.mimeType,
        startMs: part.startMs,
        durationMs: null,
        fragments: part.fragments ?? null,
        storageKey: null,
        bytes: null,
        deleteAfter: null,
      }),
    );
  }
}

function copyKey(target: SessionTarget): string {
  return `${target.sessionId}:${target.epoch ?? 0}`;
}

/** Growth since what this copy already added; a copy's meter only grows, so nothing is negative. */
export function usageGrowth(
  usage: SessionUsage,
  added: SessionUsage | undefined,
): {
  audioMs: Record<Lane, number>;
  bytesByLane: Record<Lane, number>;
  sttMs: Record<Lane, number>;
  bytesStored: number;
  estimatedCostUsd: number;
} {
  const grow = (now: number, before: number | undefined) => Math.max(0, now - (before ?? 0));
  return {
    audioMs: {
      me: grow(usage.audioMs.me, added?.audioMs.me),
      them: grow(usage.audioMs.them, added?.audioMs.them),
    },
    bytesByLane: {
      me: grow(usage.bytesByLane.me, added?.bytesByLane.me),
      them: grow(usage.bytesByLane.them, added?.bytesByLane.them),
    },
    sttMs: {
      me: grow(usage.stt.audioMs.me, added?.stt.audioMs.me),
      them: grow(usage.stt.audioMs.them, added?.stt.audioMs.them),
    },
    bytesStored: grow(usage.bytesStored, added?.bytesStored),
    estimatedCostUsd: grow(usage.estimatedCostUsd, added?.estimatedCostUsd),
  };
}

/**
 * One audio asset per lane (the lane's chunk prefix): retention deletes it (D-02, S2-10) and the
 * pipeline sets `delete_after` once the notes exist. Bytes and duration are added per save.
 */
async function addAudioAsset(
  tx: WorkspaceTx,
  target: SessionTarget,
  lane: Lane,
  codec: 'pcm16' | 'opus',
  growth: { bytes: number; durationMs: number },
): Promise<void> {
  await tx
    .insertInto('audioAssets')
    .values({
      id: `aud_${target.meetingId}_${lane}`,
      workspaceId: target.workspaceId,
      meetingId: target.meetingId,
      lane,
      storageKey: audioPrefix(target.workspaceId, target.meetingId, lane),
      codec,
      bytes: growth.bytes,
      durationMs: growth.durationMs,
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
