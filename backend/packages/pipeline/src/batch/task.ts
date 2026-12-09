import { newUlid, type Lane, type Segment } from '@meetyou/contracts';
import {
  calendarAttendees,
  glossaryTerms,
  storeSegments,
  transcriptLanguageMode,
  type Db,
  type WorkspaceTx,
} from '@meetyou/db';
import { createLogger, errorCode } from '@meetyou/log';
import {
  calendarKeyterms,
  sessionKeyterms,
  type BatchSegment,
  type SttBatchProvider,
} from '@meetyou/providers';
import { defineTask, enqueue, jobKey } from '@meetyou/queue';
import type { ObjectBucket } from '@meetyou/storage';
import { z } from 'zod';

import { lockMeeting } from '../store.ts';
import { summarizeJob, summarizeJobKey } from '../task.ts';
import {
  carryNames,
  coversSpeech,
  hasSpeech,
  MATERIAL_CHANGE,
  planRemoteReplacement,
  speakerTurns,
  mapSegmentIds,
  transcriptChange,
} from './align.ts';
import { joinLaneAudio, type TimeMap } from './lane-audio.ts';
import { addMissingCaptionLines } from './captions.ts';
import { applySpeakerNames, loadSpeakerEvidence, participantRowsByExternalId } from './naming.ts';

export const MEETING_RETRANSCRIBE = 'meeting.retranscribe';

const overlaps = (a: { startMs: number; endMs: number }, b: { startMs: number; endMs: number }) =>
  a.startMs < b.endMs && b.startMs < a.endMs;

/** IDs only (ADR-0005 §3.1). */
export const RetranscribePayload = z.object({
  workspaceId: z.string().min(1),
  meetingId: z.string().min(1),
});
export type RetranscribePayload = z.infer<typeof RetranscribePayload>;

export const retranscribeJob = {
  name: MEETING_RETRANSCRIBE,
  schema: RetranscribePayload,
  maxAttempts: 5,
} as const;

export function retranscribeJobKey(meetingId: string): string {
  return jobKey(MEETING_RETRANSCRIBE, meetingId, 1);
}

/**
 * Very short recordings gain little from a second pass (ARCHITECTURE §22 cost levers). Was 2 min;
 * lowered 2026-12-09 because tester calls of 1–2 minutes never got speaker names or the whole-
 * sentence pass. A 30 s pass costs well under a cent.
 */
export const MIN_BATCH_MS = 30 * 1000;

const LANES: readonly Lane[] = ['me', 'them'];
const log = createLogger('batch');

/** Provider HTTP errors that will not succeed on retry (bad request, auth, too large). */
function permanent(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 429;
}

interface NewSegment extends Segment {
  /** Batch diarization label on the `them` lane, before it becomes a cluster row. */
  cluster?: string;
}

/** Words further apart than this on the session clock (a pause, a reconnect) start a new segment. */
const SPLIT_GAP_MS = 2_000;

/**
 * Batch utterances on the session clock. The joined file has no silence for pauses, so the model
 * may run one utterance across one: it is split where its words jump across such a gap, so no
 * stored segment spans time that was never recorded.
 */
export function toSegments(
  workspaceId: string,
  meetingId: string,
  lane: Lane,
  batch: readonly BatchSegment[],
  time: TimeMap,
): NewSegment[] {
  const passId = newUlid();
  return batch.flatMap((b) => {
    const words = b.words.map((w) => ({
      text: w.text,
      startMs: time.toSession(w.startMs),
      endMs: time.toSession(w.endMs),
    }));
    const runs: { speaker: number | undefined; words: typeof words }[] = [];
    for (const [index, word] of words.entries()) {
      const speaker = lane === 'them' ? (b.words[index]?.speaker ?? b.speaker) : undefined;
      const run = runs.at(-1);
      const last = run?.words.at(-1);
      if (run && last && run.speaker === speaker && word.startMs - last.endMs <= SPLIT_GAP_MS) {
        run.words.push(word);
      } else {
        runs.push({ speaker, words: [word] });
      }
    }
    const pieces =
      runs.length <= 1
        ? [
            {
              text: b.text,
              startMs: time.toSession(b.startMs),
              endMs: time.toSession(b.endMs),
              words,
              speaker: runs[0]?.speaker ?? b.speaker,
            },
          ]
        : runs.map(({ words, speaker }) => ({
            text: words.map((w) => w.text).join(' '),
            startMs: words[0]?.startMs ?? 0,
            endMs: words.at(-1)?.endMs ?? 0,
            words,
            speaker,
          }));
    return pieces.map((piece) => {
      const cluster =
        lane === 'them' && piece.speaker !== undefined
          ? `batch_${passId}_spk_${piece.speaker + 1}`
          : undefined;
      return {
        id: `seg_${newUlid()}`,
        workspaceId,
        meetingId,
        lane,
        ...(cluster !== undefined ? { speakerClusterId: cluster, cluster } : {}),
        startMs: piece.startMs,
        endMs: Math.max(piece.startMs, piece.endMs),
        text: piece.text,
        rawText: piece.text,
        language: b.language ?? 'und',
        source: 'batch' as const,
        flags: [],
        words: piece.words,
      };
    });
  });
}

/**
 * The batch pass (S3-04, ARCHITECTURE §9.2 steps 6–8, FR-PROC-02): re-transcribe the stored audio
 * of each lane with the batch model, name `them` clusters from Meet's active-speaker signal, and —
 * when the words changed materially — replace the live segments, re-point citations and answers to
 * the new segments, and rewrite the notes (reason `batch`, status `updated`). Otherwise only the
 * speaker names are applied. Runs after the first notes, never instead of them.
 */
export function retranscribeTask(deps: {
  db: Db;
  bucket: ObjectBucket;
  stt: SttBatchProvider | null;
  /**
   * ADR-0015: add Meet caption lines where the audio lost the words. Off until the web and side
   * panel mark such lines as "from captions" (DESIGN addition pending).
   */
  captionCompleteness?: boolean;
}) {
  return defineTask(
    MEETING_RETRANSCRIBE,
    RetranscribePayload,
    async ({ workspaceId, meetingId }) => {
      if (deps.stt === null) return;
      const meeting = await deps.db.inWorkspace(workspaceId, (tx) =>
        tx
          .selectFrom('meetings')
          .select(['status', 'startedAt', 'endedAt', 'deletedAt'])
          .where('id', '=', meetingId)
          .executeTakeFirst(),
      );
      if (meeting === undefined || meeting.deletedAt !== null) return;
      // `too_short`: the live transcript failed or was empty; the stored audio may still have speech.
      if (!['ready', 'updated', 'too_short'].includes(meeting.status)) return;

      // The glossary and the names Meet showed, so the batch model spells them right too.
      const keyterms = await deps.db.inWorkspace(workspaceId, async (tx) => {
        const names = await tx
          .selectFrom('participants')
          .select('displayName')
          .where('meetingId', '=', meetingId)
          .where('isSelf', '=', false)
          .orderBy('createdAt')
          .execute();
        // The people Meet showed first, then the invite's people and companies, then the
        // glossary: the provider trims from the end (ADR-0013, scale plan step 6).
        return sessionKeyterms(
          calendarKeyterms(await glossaryTerms(tx), await calendarAttendees(tx, meetingId)),
          names.map((n) => n.displayName),
        );
      });

      // "What people speak": the batch model transcribes only those languages (PRD ML-01).
      const language = await deps.db.inWorkspace(workspaceId, transcriptLanguageMode);

      const candidates: NewSegment[] = [];
      const reread: Lane[] = [];
      for (const lane of LANES) {
        const audio = await joinLaneAudio(deps.bucket, workspaceId, meetingId, lane);
        if (audio === null) continue;
        let result;
        try {
          result = await deps.stt.transcribe(
            { kind: 'bytes', bytes: audio.ogg, contentType: 'audio/ogg' },
            { diarize: lane === 'them', keyterms, language },
          );
        } catch (error) {
          if (!permanent(error)) throw error; // outage: the queue retries with backoff
          log.error('batch.failed', { meetingId, lane, code: errorCode(error) });
          continue; // this lane keeps its live transcript
        }
        // Every call is billed, retries included (AGENTS §3 rule 10): one usage row per call.
        const seconds = audio.timeMap.durationMs / 1000;
        await deps.db.inWorkspace(workspaceId, (tx) =>
          tx
            .insertInto('usageRecords')
            .values({
              id: `use_batch_${newUlid()}`,
              workspaceId,
              meetingId,
              sttProvider: `${deps.stt?.name ?? 'unknown'}:batch`,
              sttSecondsMe: lane === 'me' ? seconds.toFixed(3) : '0',
              sttSecondsThem: lane === 'them' ? seconds.toFixed(3) : '0',
              estimatedCostUsd: ((seconds / 60) * (deps.stt?.usdPerMinute ?? 0)).toFixed(6),
            })
            .execute(),
        );
        reread.push(lane);
        candidates.push(
          ...toSegments(workspaceId, meetingId, lane, result.segments, audio.timeMap).filter(
            (segment) => hasSpeech(segment.text),
          ),
        );
      }
      if (reread.length === 0) {
        log.log('batch.skipped', { meetingId, reason: 'no_audio' });
        return;
      }

      const outcome = await deps.db.inWorkspace(workspaceId, async (tx) => {
        // Serialized with summary writes; the meeting may have been deleted during the STT calls.
        if (!(await lockMeeting(tx, meetingId))) return null;
        /** ADR-0015 §3.3: caption lines where the audio lost the words, when switched on. */
        const addCaptionLines = async (t: WorkspaceTx): Promise<number> => {
          if (deps.captionCompleteness !== true) return 0;
          const { participants } = await loadSpeakerEvidence(t, meetingId);
          return addMissingCaptionLines(t, meetingId, participantRowsByExternalId(participants));
        };
        const existing = await tx
          .selectFrom('transcriptSegments as s')
          .leftJoin('speakerClusters as c', 'c.id', 's.speakerClusterId')
          .select([
            's.id',
            's.lane',
            's.startMs',
            's.endMs',
            's.text',
            's.flags',
            'c.providerLabel',
            'c.participantId',
          ])
          .where('s.meetingId', '=', meetingId)
          .where('s.lane', 'in', reread)
          .orderBy('s.startMs')
          .execute();
        const timed = existing.map((s) => ({
          ...s,
          startMs: Number(s.startMs),
          endMs: Number(s.endMs),
        }));
        // Echo (the other lane heard through the mic) stays echo: a new `me` segment mostly
        // inside live echo is flagged too, so it never becomes a citation.
        const echo = timed.filter((s) => s.lane === 'me' && (s.flags ?? []).includes('echo'));
        for (const s of candidates) {
          if (s.lane !== 'me') continue;
          const covered = echo.reduce(
            (n, e) => n + Math.max(0, Math.min(e.endMs, s.endMs) - Math.max(e.startMs, s.startMs)),
            0,
          );
          if (covered * 2 > s.endMs - s.startMs) s.flags = ['echo'];
        }
        // A successful call may return only part of the lane's speech. The microphone lane is
        // kept whole when any of its speech is not covered; the remote lane is planned line by
        // line below (docs/TRANSCRIPTION_SCALE_PLAN.md step 3).
        let lanes = reread.filter((lane) => {
          if (lane === 'them') return true;
          const before = timed.filter(
            (s) => s.lane === lane && !(s.flags ?? []).includes('echo') && hasSpeech(s.text),
          );
          const after = candidates.filter((s) => s.lane === lane && !s.flags.includes('echo'));
          return coversSpeech(before, after);
        });
        const remote = timed.filter((s) => s.lane === 'them');
        const remoteBatch = candidates.filter((s) => s.lane === 'them');
        let carried = new Map<string, string>();
        let keptRemote = new Set<string>();
        let remoteFresh = remoteBatch;
        const reasons = { coverage: 0, voices: 0, names: 0 };
        if (lanes.includes('them')) {
          const { participants, signals } = await loadSpeakerEvidence(tx, meetingId);
          const plan = planRemoteReplacement(
            remote,
            remoteBatch,
            speakerTurns(signals),
            new Set(participants.filter((p) => p.isSelf).map((p) => p.id)),
          );
          const replacesSomething =
            plan !== null && (plan.fresh.length > 0 || remote.some((s) => !plan.keep.has(s.id)));
          if (plan === null || !replacesSomething) {
            lanes = lanes.filter((lane) => lane !== 'them');
          } else {
            carried = plan.carried;
            keptRemote = plan.keep;
            remoteFresh = plan.fresh;
            Object.assign(reasons, plan.reasons);
          }
        }
        const freshIds = new Set(remoteFresh.map((s) => s.id));
        let live = timed.filter((s) => lanes.includes(s.lane) && !keptRemote.has(s.id));
        let fresh = candidates.filter(
          (s) => lanes.includes(s.lane) && (s.lane !== 'them' || freshIds.has(s.id)),
        );
        const spoken = (texts: { text: string; echo: boolean; startMs: number }[]) =>
          texts
            .filter((t) => !t.echo)
            .sort((a, b) => a.startMs - b.startMs)
            .map((t) => t.text);
        const asText = (s: { text: string; flags?: string[] | null; startMs: number }) => ({
          text: s.text,
          echo: (s.flags ?? []).includes('echo'),
          startMs: s.startMs,
        });
        // Measured over the whole re-read lanes: lines kept live count on both sides.
        const keptLive = timed.filter((s) => keptRemote.has(s.id) && lanes.includes(s.lane));
        const change = transcriptChange(
          spoken(timed.filter((s) => lanes.includes(s.lane)).map(asText)),
          spoken([...keptLive, ...fresh].map(asText)),
        );

        // A second voice can be the only correction. Keep the microphone lane intact when
        // the batch pass recovers distinct turns within the same live text.
        const recoveredTurns =
          change < MATERIAL_CHANGE &&
          lanes.includes('them') &&
          remote.some((old) => {
            if (old.participantId !== null) return false;
            const pieces = remoteBatch.filter((s) => overlaps(s, old));
            if (
              pieces.length < 2 ||
              pieces.some((s) => !s.cluster || s.startMs < old.startMs || s.endMs > old.endMs)
            )
              return false;
            return (
              new Set(pieces.map((s) => s.cluster)).size > 1 &&
              transcriptChange(
                [old.text],
                pieces.map((s) => s.text),
              ) === 0
            );
          });
        if (recoveredTurns) {
          lanes = ['them'];
          live = remote.filter((s) => !keptRemote.has(s.id));
          fresh = remoteBatch.filter((s) => freshIds.has(s.id));
        } else if (change < MATERIAL_CHANGE) {
          // Align this pass's diarization to retained rows using the same coverage and
          // conflict rules as names. The temporary voices never replace live cluster IDs.
          const voices = carryNames(
            remoteBatch.map((s) => ({ ...s, person: s.cluster })),
            remote,
          );
          const named = lanes.includes('them')
            ? await applySpeakerNames(tx, meetingId, undefined, voices)
            : 0;
          const captionLines = await addCaptionLines(tx);
          // Lines added from captions change what the notes can cite: rewrite them.
          if (captionLines > 0) {
            await enqueue(
              tx,
              summarizeJob,
              { workspaceId, meetingId, reason: 'batch' },
              { jobKey: summarizeJobKey(meetingId, 'batch') },
            );
          }
          return {
            replaced: false,
            change,
            named,
            laneCount: lanes.length,
            segmentCount: fresh.length,
            captionLines,
          };
        }

        await storeSegments(tx, fresh, () => `spc_${newUlid()}`);
        const ids = mapSegmentIds(live, fresh);
        // Citations first (NO ACTION foreign key): each old ID points to its new segment.
        const cites = await tx
          .selectFrom('citations')
          .select(['id', 'summaryItemId', 'segmentId'])
          .where('meetingId', '=', meetingId)
          .execute();
        const replaced = new Set(live.map((s) => s.id));
        // Citations of lanes that were not re-read stay as they are.
        const kept = new Set(
          cites
            .filter((c) => !replaced.has(c.segmentId))
            .map((c) => `${c.summaryItemId}|${c.segmentId}`),
        );
        for (const c of cites) {
          if (!replaced.has(c.segmentId)) continue;
          const target = ids.get(c.segmentId);
          const key = `${c.summaryItemId}|${target}`;
          if (target === undefined || kept.has(key)) {
            await tx.deleteFrom('citations').where('id', '=', c.id).execute();
            continue;
          }
          kept.add(key);
          await tx
            .updateTable('citations')
            .set({ segmentId: target })
            .where('id', '=', c.id)
            .execute();
        }
        const questions = await tx
          .selectFrom('meetingQuestions')
          .select(['id', 'segmentIds'])
          .where('meetingId', '=', meetingId)
          .execute();
        for (const q of questions) {
          const mapped = [
            ...new Set(
              q.segmentIds
                .map((id) => (replaced.has(id) ? ids.get(id) : id))
                .filter((id) => id !== undefined),
            ),
          ];
          await tx
            .updateTable('meetingQuestions')
            .set({ segmentIds: mapped })
            .where('id', '=', q.id)
            .execute();
        }
        if (live.length > 0) {
          await tx
            .deleteFrom('transcriptSegments')
            .where('meetingId', '=', meetingId)
            .where(
              'id',
              'in',
              live.map((s) => s.id),
            )
            .execute();
        }

        await tx
          .deleteFrom('speakerClusters')
          .where('meetingId', '=', meetingId)
          .where('lane', 'in', lanes)
          .where((eb) =>
            eb.not(
              eb.exists(
                eb
                  .selectFrom('transcriptSegments as s')
                  .select('s.id')
                  .whereRef('s.speakerClusterId', '=', 'speakerClusters.id'),
              ),
            ),
          )
          .execute();
        const count = lanes.includes('them') ? await applySpeakerNames(tx, meetingId, carried) : 0;
        const captionLines = await addCaptionLines(tx);
        await enqueue(
          tx,
          summarizeJob,
          { workspaceId, meetingId, reason: 'batch' },
          { jobKey: summarizeJobKey(meetingId, 'batch') },
        );
        return {
          replaced: true,
          change,
          named: count,
          laneCount: lanes.length,
          segmentCount: fresh.length,
          reasons,
          keptCount: keptRemote.size,
          captionLines,
        };
      });
      if (outcome === null) return;
      log.log('batch.done', {
        meetingId,
        status: outcome.replaced ? 'replaced' : 'kept',
        // Per mille of words that changed (log fields are numbers and allow-listed names).
        changeCount: Math.round(outcome.change * 1000),
        laneCount: outcome.laneCount,
        segmentCount: outcome.segmentCount,
        namedCount: outcome.named,
        captionLineCount: outcome.captionLines,
        ...(outcome.reasons !== undefined
          ? {
              keptCount: outcome.keptCount,
              keptForCoverageCount: outcome.reasons.coverage,
              keptForVoicesCount: outcome.reasons.voices,
              keptForNameCount: outcome.reasons.names,
            }
          : {}),
      });
    },
    { maxAttempts: retranscribeJob.maxAttempts },
  );
}
