import { newUlid, type Segment } from '@meetyou/contracts';
import { createMeetingForSession, endMeeting, storeSegments } from '@meetyou/db';
import type { BatchResult, SttBatchProvider } from '@meetyou/providers';
import { createQueueTestEnv } from '@meetyou/queue/testing';
import { audioChunkBase, MemoryBucket, oggOpusFile, readOggOpusPackets } from '@meetyou/storage';
import type { JobHelpers } from 'graphile-worker';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ensureSelfParticipant } from '../meeting-data.ts';
import { acceptSummary, storeSummary } from '../store.ts';
import { joinLaneAudio, TimeMap } from './lane-audio.ts';
import { nameLiveClusters } from './naming.ts';
import { retranscribeTask, toSegments } from './task.ts';

/** A 20 ms Opus silence frame (CELT, mono); content does not matter to the fake provider. */
const SILENCE = new Uint8Array([0xf8, 0xff, 0xfe]);

describe('joinLaneAudio', () => {
  it('joins chunks into one Ogg stream and maps file time back to the session clock', async () => {
    const bucket = new MemoryBucket();
    // Two 1 s chunks with a 30 s gap (paused) between them.
    for (const [startMs, firstSeq] of [
      [1_000, 0],
      [32_000, 50],
    ] as const) {
      const base = audioChunkBase('ws1', 'm1', 'them', startMs);
      const frames = Array.from({ length: 50 }, (_, i) => ({
        seq: firstSeq + i,
        captureMs: startMs + i * 20,
        durationMs: 20,
      }));
      await bucket.save(
        `${base}.opus`,
        oggOpusFile(
          Array.from({ length: 50 }, () => SILENCE),
          { serial: 1 },
        ),
        'audio/ogg',
      );
      await bucket.save(
        `${base}.json`,
        new TextEncoder().encode(
          JSON.stringify({ codec: 'opus', firstSeq, lastSeq: firstSeq + 49, frames }),
        ),
        'application/json',
      );
    }
    const joined = await joinLaneAudio(bucket, 'ws1', 'm1', 'them');
    expect(readOggOpusPackets(joined?.ogg ?? new Uint8Array())).toHaveLength(100);
    expect(joined?.timeMap.durationMs).toBe(2_000);
    expect(joined?.timeMap.toSession(0)).toBe(1_000);
    expect(joined?.timeMap.toSession(990)).toBe(1_990);
    expect(joined?.timeMap.toSession(1_010)).toBe(32_010);
    expect(await joinLaneAudio(bucket, 'ws1', 'm1', 'me')).toBeNull();
  });
});

describe('toSegments', () => {
  it('keeps each remote speaker’s words when the provider groups several turns together', () => {
    const batch = [
      {
        text: 'Ready? Yes. Great.',
        startMs: 0,
        endMs: 900,
        speaker: 0,
        words: ['Ready?', 'Yes.', 'Great.'].map((text, i) => ({
          text,
          startMs: i * 300,
          endMs: (i + 1) * 300,
          speaker: i % 2,
        })),
      },
    ];
    const time = new TimeMap([]);
    const them = toSegments('ws', 'mtg', 'them', batch, time);
    expect(them.map((s) => [s.text, s.startMs, s.endMs])).toEqual([
      ['Ready?', 0, 300],
      ['Yes.', 300, 600],
      ['Great.', 600, 900],
    ]);
    expect(them[0]?.cluster).toBeDefined();
    expect(them[0]?.cluster).toBe(them[2]?.cluster);
    expect(them[1]?.cluster).toMatch(/_spk_2$/);
    expect(toSegments('ws', 'mtg', 'me', batch, time)).toMatchObject([{ text: batch[0]?.text }]);
  });
  it('splits an utterance that runs across a pause in the recording', () => {
    // File 0–2 s is session 1–3 s; file 2–4 s is session 33–35 s (a 30 s pause between).
    const time = new TimeMap([
      { fileMs: 0, sessionMs: 1_000, durationMs: 2_000 },
      { fileMs: 2_000, sessionMs: 33_000, durationMs: 2_000 },
    ]);
    const segments = toSegments(
      'ws',
      'mtg',
      'them',
      [
        {
          startMs: 500,
          endMs: 3_500,
          speaker: 1,
          text: 'Release Friday. Okay done.',
          words: [
            { text: 'Release', startMs: 500, endMs: 900 },
            { text: 'Friday.', startMs: 1_000, endMs: 1_800 },
            { text: 'Okay', startMs: 2_200, endMs: 2_600 },
            { text: 'done.', startMs: 2_700, endMs: 3_500 },
          ],
        },
      ],
      time,
    );
    expect(segments.map((s) => [s.text, s.startMs, s.endMs, s.speakerClusterId])).toEqual([
      ['Release Friday.', 1_500, 2_800, expect.stringMatching(/^batch_.*_spk_2$/)],
      ['Okay done.', 33_200, 34_500, segments[0]?.speakerClusterId],
    ]);
  });
});

/** S3-04 end to end on PGlite with RLS. */
describe('meeting.retranscribe', () => {
  let env: Awaited<ReturnType<typeof createQueueTestEnv>>;
  let workspaceId = '';
  const helpers = {} as JobHelpers;

  beforeAll(async () => {
    env = await createQueueTestEnv();
    const account = await env.db.signInGoogleUser(
      { googleSub: 'batch', email: 'batch@example.com', displayName: 'Batch' },
      {
        userId: `usr_${newUlid()}`,
        workspaceId: `ws_${newUlid()}`,
        membershipId: `mem_${newUlid()}`,
        settingsId: `set_${newUlid()}`,
      },
    );
    workspaceId = account.workspaceId ?? '';
  }, 60_000);

  afterAll(async () => {
    await env.close();
  });

  /** A finished meeting: live segments, notes citing them, a question, Meet signals, audio. */
  async function finished(bucket: MemoryBucket) {
    const meetingId = `mtg_${newUlid()}`;
    const live: Segment[] = [
      {
        lane: 'them',
        startMs: 0,
        endMs: 4_000,
        text: 'razor pay ka payment flow mein do bug hain',
        label: 'spk_1',
      },
      {
        lane: 'me',
        startMs: 5_000,
        endMs: 8_000,
        text: 'Main refund bug kal tak fix kar dunga',
        label: undefined,
      },
    ].map((s) => ({
      id: `seg_${newUlid()}`,
      workspaceId,
      meetingId,
      lane: s.lane as Segment['lane'],
      ...(s.label !== undefined ? { speakerClusterId: s.label } : {}),
      startMs: s.startMs,
      endMs: s.endMs,
      text: s.text,
      rawText: s.text,
      language: 'hi',
      source: 'live' as const,
      flags: [],
    }));
    let summaryId = '';
    await env.db.inWorkspace(workspaceId, async (tx) => {
      await createMeetingForSession(tx, {
        id: meetingId,
        workspaceId,
        sessionId: `ses_${newUlid()}`,
        externalMeetingCode: 'abc-defg-hij',
        title: 'Payments',
        startedAt: new Date('2026-11-07T04:30:00Z'),
      });
      await storeSegments(tx, live, () => `spc_${newUlid()}`);
      await endMeeting(tx, meetingId, new Date('2026-11-07T04:40:00Z'));
      await tx
        .updateTable('meetings')
        .set({ status: 'ready' })
        .where('id', '=', meetingId)
        .execute();
      await ensureSelfParticipant(tx, workspaceId, meetingId);
      await tx
        .insertInto('participants')
        .values({
          id: `prt_${newUlid()}`,
          workspaceId,
          meetingId,
          displayName: 'Neha Kapoor',
          source: 'dom',
          externalId: 'meet-neha',
        })
        .execute();
      await tx
        .insertInto('speakerSignals')
        .values(
          [0, 2_000].map((atMs) => ({
            id: `sps_${newUlid()}`,
            workspaceId,
            meetingId,
            externalId: 'meet-neha',
            atMs,
          })),
        )
        .execute();
      ({ summaryId } = await storeSummary(tx, {
        workspaceId,
        meetingId,
        template: 'general',
        language: 'hinglish',
        model: 'fake',
        accepted: true,
        usage: { inputTokens: 1, outputTokens: 1, thinkingTokens: 0 },
        summary: {
          title: 'Payments',
          overview: 'Two bugs.',
          report: {
            citationsDropped: 0,
            unverified: 0,
            ownersUnassigned: 0,
            datesResolved: 0,
            unknownNotes: 0,
          },
          items: [
            {
              kind: 'decision',
              text: 'Fix both bugs first',
              anchorNoteId: null,
              ownerParticipantId: null,
              dueDate: null,
              duePhrase: null,
              segmentIds: [live[0]?.id ?? '', live[1]?.id ?? ''],
              flagged: false,
              order: 0,
            },
          ],
        },
      }));
      await tx
        .insertInto('meetingQuestions')
        .values({
          id: `qst_${newUlid()}`,
          workspaceId,
          meetingId,
          userId: (await tx.selectFrom('memberships').select('userId').executeTakeFirstOrThrow())
            .userId,
          question: 'Kitne bugs?',
          status: 'answered',
          answer: 'Do.',
          segmentIds: [live[0]?.id ?? ''],
          model: 'fake',
        })
        .execute();
    });
    for (const lane of ['me', 'them'] as const) {
      const base = audioChunkBase(workspaceId, meetingId, lane, 0);
      const frames = Array.from({ length: 500 }, (_, i) => ({
        seq: i,
        captureMs: i * 20,
        durationMs: 20,
      }));
      await bucket.save(
        `${base}.opus`,
        oggOpusFile(
          frames.map(() => SILENCE),
          { serial: 2 },
        ),
        'audio/ogg',
      );
      await bucket.save(
        `${base}.json`,
        new TextEncoder().encode(
          JSON.stringify({ codec: 'opus', firstSeq: 0, lastSeq: 499, frames }),
        ),
        'application/json',
      );
    }
    return { meetingId, live, summaryId };
  }

  function stt(
    byLane: Record<'me' | 'them', BatchResult['segments']>,
    calls: boolean[] = [],
    keyterms: (readonly string[] | undefined)[] = [],
    languages: (string | undefined)[] = [],
  ): SttBatchProvider {
    return {
      name: 'fake',
      usdPerMinute: 0.01,
      async transcribe(_audio, options) {
        calls.push(options?.diarize === true);
        keyterms.push(options?.keyterms);
        languages.push(options?.language);
        return {
          segments: options?.diarize === true ? byLane.them : byLane.me,
          durationMs: 10_000,
          provider: 'fake',
          model: 'fake-batch',
          requestId: null,
        };
      },
    };
  }

  const state = (meetingId: string) =>
    env.db.inWorkspace(workspaceId, async (tx) => ({
      segments: await tx
        .selectFrom('transcriptSegments')
        .select(['id', 'lane', 'source', 'text', 'speakerClusterId'])
        .where('meetingId', '=', meetingId)
        .orderBy('startMs')
        .execute(),
      citations: await tx
        .selectFrom('citations')
        .select('segmentId')
        .where('meetingId', '=', meetingId)
        .execute(),
      clusters: await tx
        .selectFrom('speakerClusters as c')
        .leftJoin('participants as p', 'p.id', 'c.participantId')
        .select(['c.id', 'c.providerLabel', 'p.displayName'])
        .where('c.meetingId', '=', meetingId)
        .execute(),
      question: await tx
        .selectFrom('meetingQuestions')
        .select('segmentIds')
        .where('meetingId', '=', meetingId)
        .executeTakeFirstOrThrow(),
      usage: await tx
        .selectFrom('usageRecords')
        .select(['sttProvider', 'sttSecondsMe', 'sttSecondsThem'])
        .where('meetingId', '=', meetingId)
        .where('sttProvider', '=', 'fake:batch')
        .orderBy('sttSecondsThem')
        .execute(),
    }));

  it('reads the preference at batch execution and reads it again after a transient failure', async () => {
    const bucket = new MemoryBucket();
    const { meetingId } = await finished(bucket);
    const languages: (string | undefined)[] = [];
    const setMode = (transcriptLanguageMode: 'english' | 'hindi' | 'auto') =>
      env.db.inWorkspace(workspaceId, (tx) =>
        tx.updateTable('userSettings').set({ transcriptLanguageMode }).execute(),
      );
    const provider = stt({ them: [], me: [] }, [], [], languages);
    const transcribe = provider.transcribe.bind(provider);
    let fail = true;
    provider.transcribe = async (audio, opts) => {
      const result = await transcribe(audio, opts);
      if (fail && opts?.diarize) {
        fail = false;
        throw new Error('temporary outage');
      }
      return result;
    };
    const job = retranscribeTask({ db: env.db, bucket, stt: provider });
    try {
      await setMode('english');
      await expect(job.handle({ workspaceId, meetingId }, helpers)).rejects.toThrow(
        'temporary outage',
      );
      await setMode('hindi');
      await job.handle({ workspaceId, meetingId }, helpers);
      expect(languages).toEqual(['english', 'english', 'hindi', 'hindi']);
    } finally {
      await setMode('auto');
    }
  });

  it('replaces a materially different transcript, keeps citations, names speakers and rewrites the notes', async () => {
    const bucket = new MemoryBucket();
    const { meetingId, live } = await finished(bucket);
    const calls: boolean[] = [];
    const keyterms: (readonly string[] | undefined)[] = [];
    await retranscribeTask({
      db: env.db,
      bucket,
      stt: stt(
        {
          them: [
            {
              startMs: 0,
              endMs: 4_100,
              speaker: 0,
              text: 'Razorpay ka payment flow mein do bugs hain.',
              words: [],
            },
          ],
          me: [
            {
              startMs: 5_000,
              endMs: 8_000,
              text: 'Main refund bug kal tak fix kar dunga.',
              words: [],
            },
          ],
        },
        calls,
        keyterms,
      ),
    }).handle({ workspaceId, meetingId }, helpers);
    // The participant's name goes to the batch model as a keyterm; "You" (the user) does not.
    expect(keyterms[0]).toEqual(expect.arrayContaining(['Neha Kapoor', 'Neha']));
    expect(keyterms[0]).not.toContain('You');
    expect(calls).toEqual([false, true]); // diarization on the `them` lane only

    const after = await state(meetingId);
    expect(after.segments.map((s) => [s.lane, s.source, s.text])).toEqual([
      ['them', 'batch', 'Razorpay ka payment flow mein do bugs hain.'],
      ['me', 'batch', 'Main refund bug kal tak fix kar dunga.'],
    ]);
    const ids = after.segments.map((s) => s.id);
    expect(after.citations.map((c) => c.segmentId).sort()).toEqual([...ids].sort());
    expect(after.question.segmentIds).toEqual([ids[0]]);
    expect(live.some((s) => ids.includes(s.id))).toBe(false);
    expect(after.clusters).toEqual([
      expect.objectContaining({
        providerLabel: expect.stringMatching(/^batch_.*_spk_1$/),
        displayName: 'Neha Kapoor',
      }),
    ]);
    expect(after.segments[0]?.speakerClusterId).toBe(after.clusters[0]?.id);
    // One usage row per billed call.
    expect(after.usage.map((u) => [u.sttSecondsMe, u.sttSecondsThem])).toEqual([
      ['10.000', '0.000'],
      ['0.000', '10.000'],
    ]);
    const jobs = await env.pool.query<{ key: string }>(
      `select key from graphile_worker.jobs where key = $1`,
      [`meeting.summarize:${meetingId}:batch`],
    );
    expect(jobs.rows).toHaveLength(1);
  });

  it('stores nine distinct remote voices, a returning speaker and the local microphone', async () => {
    const bucket = new MemoryBucket();
    const { meetingId, live } = await finished(bucket);
    const turns = Array.from({ length: 10 }, (_, i) => ({
      speaker: i % 9,
      text: `Update number ${i} is ready.`,
      startMs: i * 900,
      endMs: (i + 1) * 900,
    }));
    await env.db.inWorkspace(workspaceId, async (tx) => {
      await tx.deleteFrom('speakerSignals').where('meetingId', '=', meetingId).execute();
      await tx
        .insertInto('participants')
        .values(
          turns.slice(0, 9).map((t) => ({
            id: `prt_${newUlid()}`,
            workspaceId,
            meetingId,
            displayName: `Guest ${t.speaker}`,
            source: 'dom' as const,
            externalId: `guest-${t.speaker}`,
          })),
        )
        .execute();
      await tx
        .insertInto('speakerSignals')
        .values(
          turns.map((t) => ({
            id: `sps_${newUlid()}`,
            workspaceId,
            meetingId,
            externalId: `guest-${t.speaker}`,
            atMs: t.startMs + 500,
          })),
        )
        .execute();
    });
    const words = turns.flatMap((turn) =>
      turn.text.split(' ').map((text, i) => ({
        speaker: turn.speaker,
        text,
        startMs: turn.startMs + i * 150,
        endMs: turn.startMs + (i + 1) * 150,
      })),
    );
    await retranscribeTask({
      db: env.db,
      bucket,
      stt: stt({
        them: [{ startMs: 0, endMs: 9000, text: turns.map((t) => t.text).join(' '), words }],
        me: [],
      }),
    }).handle({ workspaceId, meetingId }, helpers);
    const after = await state(meetingId);
    const remote = after.segments.filter((s) => s.lane === 'them');
    expect(remote.map((s) => s.text)).toEqual(turns.map((t) => t.text));
    expect(
      remote.map((s) => after.clusters.find((c) => c.id === s.speakerClusterId)?.displayName),
    ).toEqual(turns.map((t) => `Guest ${t.speaker}`));
    expect(new Set(remote.map((s) => s.speakerClusterId)).size).toBe(9);
    expect(remote[0]?.speakerClusterId).toBe(remote.at(-1)?.speakerClusterId);
    expect(after.segments.find((s) => s.lane === 'me')).toMatchObject({
      id: live[1]?.id,
      text: live[1]?.text,
    });
  });

  it('retains all nine live remote voices if the batch response collapses them into one turn', async () => {
    const bucket = new MemoryBucket();
    const { meetingId, live } = await finished(bucket);
    const first = live[0];
    if (!first) throw new Error('missing fixture');
    const extra = Array.from({ length: 8 }, (_, i) => ({
      ...first,
      id: `seg_${newUlid()}`,
      speakerClusterId: `spk_${i + 2}`,
      startMs: 4000 + i * 600,
      endMs: 4500 + i * 600,
      text: `My update number ${i}`,
      rawText: `My update number ${i}`,
    }));
    await env.db.inWorkspace(workspaceId, (tx) =>
      storeSegments(tx, extra, () => `spc_${newUlid()}`),
    );
    const text =
      [first, ...extra].map((s) => s.text).join(' ') +
      ' with corrections to all of those estimates and dates';
    await retranscribeTask({
      db: env.db,
      bucket,
      stt: stt({ them: [{ startMs: 0, endMs: 9500, text, speaker: 0, words: [] }], me: [] }),
    }).handle({ workspaceId, meetingId }, helpers);
    const after = await state(meetingId);
    expect(after.segments.filter((s) => s.lane === 'them').map((s) => s.id)).toEqual(
      [first, ...extra].map((s) => s.id),
    );
  });

  it('stores recovered remote speaker turns even when every word stayed the same', async () => {
    const bucket = new MemoryBucket();
    const { meetingId, live } = await finished(bucket);
    const text = 'razor pay ka payment flow mein do bug hain';
    const words = text
      .split(' ')
      .map((text, i) => ({ text, startMs: i * 440, endMs: (i + 1) * 440, speaker: i < 5 ? 0 : 1 }));
    await retranscribeTask({
      db: env.db,
      bucket,
      stt: stt({
        them: [{ startMs: 0, endMs: 4000, text, speaker: 0, words }],
        me: [
          { startMs: 5000, endMs: 8000, text: 'Main refund bug kal tak fix kar dunga', words: [] },
          { startMs: 8800, endMs: 9100, text: 'Wait!', words: [] },
        ],
      }),
    }).handle({ workspaceId, meetingId }, helpers);
    const after = await state(meetingId);
    const remote = after.segments.filter((s) => s.lane === 'them');
    expect(remote.map((s) => s.text)).toEqual(['razor pay ka payment flow', 'mein do bug hain']);
    expect(new Set(remote.map((s) => s.speakerClusterId)).size).toBe(2);
    expect(after.segments.filter((s) => s.lane === 'me').map((s) => s.text)).toEqual([
      live[1]?.text,
      'Wait!',
    ]);
    expect(after.segments.find((s) => s.lane === 'me')?.id).toBe(live[1]?.id);
  });

  it.each([false, true])(
    'replaces only the recovered split when an unrelated turn changes = %s',
    async (missingWord) => {
      const bucket = new MemoryBucket();
      const { meetingId, live } = await finished(bucket);
      const first = live[0];
      const self = live[1];
      if (first === undefined || self === undefined) throw new Error('missing live fixture');
      const other = {
        startMs: 6_000,
        endMs: 8_500,
        text: 'We must not enable the payment flag until the review is fully complete',
      };
      const otherId = await addRemoteLine(live, { ...other, speakerClusterId: 'spk_2' });
      await env.db.inWorkspace(workspaceId, async (tx) => {
        const { summaryItemId } = await tx
          .selectFrom('citations')
          .select('summaryItemId')
          .where('meetingId', '=', meetingId)
          .limit(1)
          .executeTakeFirstOrThrow();
        await tx
          .insertInto('citations')
          .values({
            id: `cit_${newUlid()}`,
            workspaceId,
            meetingId,
            segmentId: otherId,
            summaryItemId,
          })
          .execute();
        await tx
          .updateTable('meetingQuestions')
          .set({ segmentIds: [first.id, otherId] })
          .where('meetingId', '=', meetingId)
          .execute();
      });
      const words = first.text.split(' ').map((text, i) => ({
        text,
        startMs: i * 440,
        endMs: (i + 1) * 440,
        speaker: i < 5 ? 0 : 1,
      }));
      const job = retranscribeTask({
        db: env.db,
        bucket,
        stt: stt({
          them: [
            { startMs: 0, endMs: 4000, text: first.text, speaker: 0, words },
            {
              ...other,
              text: missingWord ? other.text.replace(' not', '') : other.text,
              words: [],
            },
            { startMs: 9_100, endMs: 9_400, text: 'Wait!', words: [] },
          ],
          me: [{ startMs: self.startMs, endMs: self.endMs, text: self.text, words: [] }],
        }),
      });

      await job.handle({ workspaceId, meetingId }, helpers);
      const after = await state(meetingId);
      const remote = after.segments.filter((s) => s.lane === 'them');
      expect(remote.map((s) => s.text)).toEqual([
        'razor pay ka payment flow',
        'mein do bug hain',
        other.text,
        ...(missingWord ? [] : ['Wait!']),
      ]);
      expect(remote[2]).toMatchObject({ id: otherId, source: 'live' });
      expect(after.segments.find((s) => s.lane === 'me')?.id).toBe(self.id);
      const splitId = remote[0]?.id;
      expect(after.question.segmentIds).toEqual([splitId, otherId]);
      expect(after.citations.map((citation) => citation.segmentId)).toEqual(
        expect.arrayContaining([splitId, otherId, self.id]),
      );
      expect(after.citations).toHaveLength(3);

      await job.handle({ workspaceId, meetingId }, helpers);
      const retry = await state(meetingId);
      expect(retry.segments).toEqual(after.segments);
      expect(retry.citations).toEqual(after.citations);
      expect(retry.question).toEqual(after.question);
    },
  );

  it.each([8500, 3950, 3800])(
    'adds a brief missing turn at %i ms without replacing live evidence',
    async (startMs) => {
      const bucket = new MemoryBucket();
      const { meetingId, live } = await finished(bucket);
      const before = await state(meetingId);
      const job = retranscribeTask({
        db: env.db,
        bucket,
        stt: stt({
          them: [
            {
              startMs: 0,
              endMs: 4000,
              speaker: 0,
              text: 'razor pay ka payment flow mein do bug hain',
              words: [],
            },
            { startMs, endMs: startMs + 500, speaker: 1, text: 'No.', words: [] },
          ],
          me: [
            {
              startMs: 5000,
              endMs: 8000,
              text: 'Main refund bug kal tak fix kar dunga',
              words: [],
            },
          ],
        }),
      });
      await job.handle({ workspaceId, meetingId }, helpers);
      await job.handle({ workspaceId, meetingId }, helpers);
      const after = await state(meetingId);
      expect(after.segments.filter((s) => s.text === 'No.')).toHaveLength(1);
      expect(after.segments.filter((s) => s.source === 'live').map((s) => s.id)).toEqual(
        live.map((s) => s.id),
      );
      expect(after.citations).toEqual(before.citations);
      expect(after.question).toEqual(before.question);
    },
  );

  it('keeps the live segments when the words barely changed, but still names the speakers', async () => {
    const bucket = new MemoryBucket();
    const { meetingId, live } = await finished(bucket);
    await retranscribeTask({
      db: env.db,
      bucket,
      stt: stt({
        them: [
          {
            startMs: 0,
            endMs: 4_000,
            speaker: 0,
            text: 'razor pay ka payment flow mein do bug hain',
            words: [],
          },
        ],
        me: [
          {
            startMs: 5_000,
            endMs: 8_000,
            text: 'Main refund bug kal tak fix kar dunga',
            words: [],
          },
        ],
      }),
    }).handle({ workspaceId, meetingId }, helpers);
    const after = await state(meetingId);
    expect(after.segments.map((s) => s.id)).toEqual(live.map((s) => s.id));
    expect(after.clusters).toEqual([
      expect.objectContaining({ providerLabel: 'spk_1', displayName: 'Neha Kapoor' }),
    ]);
    const jobs = await env.pool.query(`select 1 from graphile_worker.jobs where key = $1`, [
      `meeting.summarize:${meetingId}:batch`,
    ]);
    expect(jobs.rows).toHaveLength(0);
  });

  it('uses new diarization for an unmarked live line without rewriting its words or references', async () => {
    const bucket = new MemoryBucket();
    const { meetingId, live } = await finished(bucket);
    const first = live[0];
    if (first === undefined) throw new Error('fixture has no live segments');
    const short = {
      ...first,
      id: `seg_${newUlid()}`,
      startMs: 7_000,
      endMs: 7_500,
      text: 'okay',
      rawText: 'okay',
    };
    const second = {
      ...first,
      id: `seg_${newUlid()}`,
      startMs: 4_000,
      endMs: 5_500,
      text: 'agreed',
      rawText: 'agreed',
    };
    await env.db.inWorkspace(workspaceId, async (tx) => {
      await storeSegments(tx, [second, short], () => `spc_${newUlid()}`);
    });
    const job = retranscribeTask({
      db: env.db,
      bucket,
      stt: stt({
        them: [first, second, short].map(({ startMs, endMs, text }) => ({
          startMs,
          endMs,
          text,
          speaker: 0,
          words: [],
        })),
        me: [],
      }),
    });
    const before = await state(meetingId);
    for (let pass = 0; pass < 2; pass++) {
      await job.handle({ workspaceId, meetingId }, helpers);
      const after = await state(meetingId);
      expect(after.segments.map((s) => s.id)).toEqual(before.segments.map((s) => s.id));
      expect(after.question).toEqual(before.question);
      expect(after.citations).toEqual(before.citations);
      const cluster = after.segments.find((s) => s.id === short.id)?.speakerClusterId;
      expect(after.clusters.find((c) => c.id === cluster)?.displayName).toBe('Neha Kapoor');
    }
  });

  it('preserves a conflicting rename committed while the provider is transcribing', async () => {
    const bucket = new MemoryBucket();
    const { meetingId, live } = await finished(bucket);
    const before = await state(meetingId);
    const clusterId = before.segments.find((s) => s.lane === 'them')?.speakerClusterId;
    if (clusterId == null) throw new Error('fixture has no remote cluster');
    const provider = stt({
      me: [],
      them: [
        {
          startMs: 0,
          endMs: 4_000,
          text: 'Replacement words in a corrected line',
          speaker: 0,
          words: [],
        },
      ],
    });
    const transcribe = provider.transcribe.bind(provider);
    provider.transcribe = async (audio, opts) => {
      if (opts?.diarize) {
        await env.db.inWorkspace(workspaceId, async (tx) => {
          const person = await tx
            .insertInto('participants')
            .values({
              id: `prt_${newUlid()}`,
              workspaceId,
              meetingId,
              displayName: 'Corrected name',
              source: 'user_edit',
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          await tx
            .updateTable('speakerClusters')
            .set({ participantId: person.id })
            .where('id', '=', clusterId)
            .execute();
        });
      }
      return transcribe(audio, opts);
    };
    await retranscribeTask({ db: env.db, bucket, stt: provider }).handle(
      { workspaceId, meetingId },
      helpers,
    );
    const after = await state(meetingId);
    expect(after.segments.find((s) => s.id === live[0]?.id)?.speakerClusterId).toBe(clusterId);
    expect(after.clusters.find((c) => c.id === clusterId)?.displayName).toBe('Corrected name');
    expect(after.question).toEqual(before.question);
    expect(after.citations).toEqual(before.citations);
  });

  /** A second live `them` line in the same live cluster, as the gateway stores it. */
  async function addRemoteLine(
    live: Segment[],
    line: { startMs: number; endMs: number; text: string; speakerClusterId?: string },
  ): Promise<string> {
    const first = live[0];
    if (first === undefined) throw new Error('fixture has no live segments');
    const id = `seg_${newUlid()}`;
    await env.db.inWorkspace(workspaceId, (tx) =>
      storeSegments(tx, [{ ...first, id, ...line, rawText: line.text }], () => `spc_${newUlid()}`),
    );
    return id;
  }

  const remoteNames = async (meetingId: string) => {
    const after = await state(meetingId);
    return after.segments
      .filter((seg) => seg.lane === 'them')
      .map((seg) => [
        seg.source,
        seg.text,
        after.clusters.find((c) => c.id === seg.speakerClusterId)?.displayName ?? null,
      ]);
  };

  const sameMe = {
    startMs: 5_000,
    endMs: 8_000,
    text: 'Main refund bug kal tak fix kar dunga',
    words: [],
  };

  it('replaces a named remote lane when Meet marks still explain its names', async () => {
    const bucket = new MemoryBucket();
    const { meetingId, live } = await finished(bucket);
    // Neha's marks cover the first line; the second runs past them and stays unnamed live.
    await addRemoteLine(live, {
      startMs: 4_000,
      endMs: 7_000,
      text: 'aur checkout mein ek aur',
    });
    // As in production: live names are written at session end, before the batch pass.
    await env.db.inWorkspace(workspaceId, (tx) => nameLiveClusters(tx, meetingId));
    expect(await remoteNames(meetingId)).toEqual([
      ['live', 'razor pay ka payment flow mein do bug hain', 'Neha Kapoor'],
      ['live', 'aur checkout mein ek aur', null],
    ]);

    // The batch provider hears both live lines as one utterance with corrected words.
    await retranscribeTask({
      db: env.db,
      bucket,
      stt: stt({
        them: [
          {
            startMs: 0,
            endMs: 7_000,
            speaker: 0,
            text: 'Razorpay ke payment flow mein do bugs hain aur checkout mein ek aur.',
            words: [],
          },
        ],
        me: [sameMe],
      }),
    }).handle({ workspaceId, meetingId }, helpers);

    // Neha's marks cover 6 of the 7 seconds (80% or more), so the merged line is hers.
    expect(await remoteNames(meetingId)).toEqual([
      [
        'batch',
        'Razorpay ke payment flow mein do bugs hain aur checkout mein ek aur.',
        'Neha Kapoor',
      ],
    ]);
  });

  it('replaces a remote lane and carries a manual name that the new lines repeat exactly', async () => {
    const bucket = new MemoryBucket();
    const { meetingId, live } = await finished(bucket);
    // No Meet mark reaches this line; the user names its speaker by hand.
    const unmarked = await addRemoteLine(live, {
      startMs: 6_500,
      endMs: 9_000,
      text: 'theek hai main dekh leta',
    });
    await env.db.inWorkspace(workspaceId, async (tx) => {
      await nameLiveClusters(tx, meetingId);
      const person = await tx
        .insertInto('participants')
        .values({
          id: `prt_${newUlid()}`,
          workspaceId,
          meetingId,
          displayName: 'Arjun (dial-in)',
          source: 'user_edit',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const segment = await tx
        .selectFrom('transcriptSegments')
        .select('speakerClusterId')
        .where('id', '=', unmarked)
        .executeTakeFirstOrThrow();
      await tx
        .updateTable('speakerClusters')
        .set({ participantId: person.id })
        .where('id', '=', segment.speakerClusterId ?? '')
        .execute();
    });

    await retranscribeTask({
      db: env.db,
      bucket,
      stt: stt({
        them: [
          {
            startMs: 0,
            endMs: 4_000,
            speaker: 0,
            text: 'Razorpay ke payment flow mein do bugs hain.',
            words: [],
          },
          {
            startMs: 6_500,
            endMs: 9_000,
            speaker: 1,
            text: 'Theek hai, main dekh leta hoon.',
            words: [],
          },
        ],
        me: [sameMe],
      }),
    }).handle({ workspaceId, meetingId }, helpers);

    expect(await remoteNames(meetingId)).toEqual([
      ['batch', 'Razorpay ke payment flow mein do bugs hain.', 'Neha Kapoor'],
      ['batch', 'Theek hai, main dekh leta hoon.', 'Arjun (dial-in)'],
    ]);
  });

  it('replaces remote lines one by one, keeping a missed line and a protected manual name', async () => {
    const bucket = new MemoryBucket();
    const { meetingId, live } = await finished(bucket);
    const first = live[0]?.id ?? '';
    // Five remote lines. Neha's marks cover 0–6 s. The third line carries a name the user typed
    // that her marks half-cover (so they contradict it); nothing in the batch result covers the
    // fourth.
    const second = await addRemoteLine(live, {
      startMs: 4_200,
      endMs: 5_200,
      text: 'dusra point yeh hai',
    });
    const third = await addRemoteLine(live, {
      startMs: 5_400,
      endMs: 6_600,
      text: 'main check karta hoon',
      speakerClusterId: 'spk_3',
    });
    const fourth = await addRemoteLine(live, {
      startMs: 6_800,
      endMs: 7_800,
      text: 'aur ek baat bhi',
      speakerClusterId: 'spk_4',
    });
    const fifth = await addRemoteLine(live, {
      startMs: 8_000,
      endMs: 9_500,
      text: 'theek hai phir milte',
      speakerClusterId: 'spk_5',
    });
    await env.db.inWorkspace(workspaceId, async (tx) => {
      await nameLiveClusters(tx, meetingId);
      const person = await tx
        .insertInto('participants')
        .values({
          id: `prt_${newUlid()}`,
          workspaceId,
          meetingId,
          displayName: 'Arjun (typed)',
          source: 'user_edit',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const row = await tx
        .selectFrom('transcriptSegments')
        .select('speakerClusterId')
        .where('id', '=', third)
        .executeTakeFirstOrThrow();
      await tx
        .updateTable('speakerClusters')
        .set({ participantId: person.id })
        .where('id', '=', row.speakerClusterId ?? '')
        .execute();
      // The saved question cites a line that will be replaced and one that will stay.
      await tx
        .updateTable('meetingQuestions')
        .set({ segmentIds: [first, third] })
        .where('meetingId', '=', meetingId)
        .execute();
    });

    await retranscribeTask({
      db: env.db,
      bucket,
      stt: stt({
        them: [
          ['Razorpay ke payment flow mein do bugs hain.', 0, 4_100, 0],
          ['Dusra point yeh hai.', 4_200, 5_200, 0],
          ['Main check karta hoon.', 5_400, 6_600, 1],
          ['Theek hai, phir milte hain.', 8_000, 9_500, 2],
        ].map(([text, startMs, endMs, speaker]) => ({
          text: text as string,
          startMs: startMs as number,
          endMs: endMs as number,
          speaker: speaker as number,
          words: [],
        })),
        me: [sameMe],
      }),
    }).handle({ workspaceId, meetingId }, helpers);

    const after = await state(meetingId);
    expect(await remoteNames(meetingId)).toEqual([
      ['batch', 'Razorpay ke payment flow mein do bugs hain.', 'Neha Kapoor'],
      ['batch', 'Dusra point yeh hai.', 'Neha Kapoor'],
      ['live', 'main check karta hoon', 'Arjun (typed)'],
      ['live', 'aur ek baat bhi', null],
      ['batch', 'Theek hai, phir milte hain.', null],
    ]);
    const ids = after.segments.map((seg) => seg.id);
    expect(ids).toContain(third);
    expect(ids).toContain(fourth);
    expect(ids).not.toContain(first);
    expect(ids).not.toContain(second);
    expect(ids).not.toContain(fifth);
    // References resolve: the replaced line maps to its batch line, the kept one is unchanged.
    const firstBatch = after.segments.find((seg) => seg.text.startsWith('Razorpay'))?.id;
    expect(after.question.segmentIds).toEqual([firstBatch, third]);
    for (const c of after.citations) expect(ids).toContain(c.segmentId);
    const jobs = await env.pool.query(`select 1 from graphile_worker.jobs where key = $1`, [
      `meeting.summarize:${meetingId}:batch`,
    ]);
    expect(jobs.rows).toHaveLength(1);
  });

  it('keeps distinct speakers and adds duplicate caption signals only once (ADR-0015)', async () => {
    const bucket = new MemoryBucket();
    const { meetingId, live } = await finished(bucket);
    const words = 'refund wala bug bhi dekhna padega';
    await env.db.inWorkspace(workspaceId, async (tx) => {
      await tx
        .insertInto('participants')
        .values(
          [
            { displayName: 'Neha Kapoor', externalId: 'p_12345678' },
            { displayName: 'Ravi', externalId: 'meet-ravi' },
          ].map((person) => ({
            id: `prt_${newUlid()}`,
            workspaceId,
            meetingId,
            source: 'dom' as const,
            ...person,
          })),
        )
        .execute();
      await tx
        .insertInto('captionSignals')
        .values(
          ['meet-neha', 'p_12345678', 'meet-ravi', 'unmatched-1', 'unmatched-2'].map(
            (externalId) => ({
              id: `cap_${newUlid()}`,
              workspaceId,
              meetingId,
              externalId,
              atMs: 2_000,
              text: words,
            }),
          ),
        )
        .execute();
    });
    const same = {
      them: [
        {
          startMs: 0,
          endMs: 4_000,
          speaker: 0,
          text: 'razor pay ka payment flow mein do bug hain',
          words: [],
        },
      ],
      me: [sameMe],
    };
    const captionRows = async () =>
      (await state(meetingId)).segments.filter((seg) => seg.source === 'caption');

    await retranscribeTask({ db: env.db, bucket, stt: stt(same) }).handle(
      { workspaceId, meetingId },
      helpers,
    );
    expect(await captionRows()).toEqual([]);

    const job = retranscribeTask({ db: env.db, bucket, stt: stt(same), captionCompleteness: true });
    await job.handle({ workspaceId, meetingId }, helpers);
    const added = await captionRows();
    expect(added).toHaveLength(4);
    expect(await remoteNames(meetingId)).toEqual(
      expect.arrayContaining([
        ['caption', words, 'Neha Kapoor'],
        ['caption', words, 'Ravi'],
      ]),
    );
    const captionIds = added.map((seg) => seg.id);
    const segmentIds = [live[0]?.id ?? '', ...captionIds];
    await env.db.inWorkspace(workspaceId, async (tx) => {
      await tx
        .updateTable('meetingQuestions')
        .set({ segmentIds })
        .where('meetingId', '=', meetingId)
        .execute();
      const { summaryItemId } = await tx
        .selectFrom('citations')
        .select('summaryItemId')
        .where('meetingId', '=', meetingId)
        .executeTakeFirstOrThrow();
      await tx
        .insertInto('citations')
        .values(
          added.map((seg) => ({
            id: `cit_${newUlid()}`,
            workspaceId,
            meetingId,
            segmentId: seg.id,
            summaryItemId,
          })),
        )
        .execute();
    });
    await job.handle({ workspaceId, meetingId }, helpers);
    const after = await state(meetingId);
    expect((await captionRows()).map((seg) => seg.id).sort()).toEqual([...captionIds].sort());
    expect(after.question.segmentIds).toEqual(segmentIds);
    expect(after.citations.map((citation) => citation.segmentId)).toEqual(
      expect.arrayContaining(segmentIds),
    );
    const jobs = await env.pool.query(`select 1 from graphile_worker.jobs where key = $1`, [
      `meeting.summarize:${meetingId}:batch`,
    ]);
    expect(jobs.rows).toHaveLength(1);

    const extra = {
      startMs: 8_000,
      endMs: 9_000,
      text: 'Teesra refund bhi check karna hai',
      words: [],
    };
    for (const captionCompleteness of [false, true]) {
      const addition = captionCompleteness
        ? { ...extra, startMs: 9_000, endMs: 10_000, text: 'Uska naya receipt milega' }
        : extra;
      await retranscribeTask({
        db: env.db,
        bucket,
        stt: stt({ ...same, me: [...same.me, ...(captionCompleteness ? [extra] : []), addition] }),
        captionCompleteness,
      }).handle({ workspaceId, meetingId }, helpers);
      const material = await state(meetingId);
      expect(material.segments).toContainEqual(
        expect.objectContaining({ source: 'batch', text: addition.text }),
      );
      expect((await captionRows()).map((seg) => seg.id).sort()).toEqual([...captionIds].sort());
      expect(material.question.segmentIds).toEqual(expect.arrayContaining(captionIds));
      expect(material.citations.map((c) => c.segmentId)).toEqual(
        expect.arrayContaining(captionIds),
      );
    }
  });

  it.each([false, true])(
    'requires audio-derived speech before adding captions (has mic speech: %s)',
    async (hasMicSpeech) => {
      const bucket = new MemoryBucket();
      const { meetingId } = await finished(bucket);
      await env.db.inWorkspace(workspaceId, async (tx) => {
        await tx
          .updateTable('transcriptSegments')
          .set({ text: '…', rawText: '…' })
          .where('meetingId', '=', meetingId)
          .where('lane', '=', 'them')
          .execute();
        if (!hasMicSpeech) {
          await tx
            .updateTable('transcriptSegments')
            .set({ flags: ['echo'] })
            .where('meetingId', '=', meetingId)
            .where('lane', '=', 'me')
            .execute();
        }
        await tx
          .insertInto('captionSignals')
          .values({
            id: `cap_${newUlid()}`,
            workspaceId,
            meetingId,
            externalId: 'meet-neha',
            atMs: 2_000,
            text: 'refund wala bug bhi dekhna padega',
          })
          .execute();
      });
      const job = retranscribeTask({
        db: env.db,
        bucket,
        stt: stt({ them: [], me: [sameMe] }),
        captionCompleteness: true,
      });
      await job.handle({ workspaceId, meetingId }, helpers);
      const after = await state(meetingId);
      expect(after.segments.filter((seg) => seg.source === 'caption')).toHaveLength(
        hasMicSpeech ? 1 : 0,
      );
    },
  );

  it('a repeated job keeps an earlier split and a later rename as they are', async () => {
    const bucket = new MemoryBucket();
    const { meetingId } = await finished(bucket);
    // Ravi takes over from Neha at 4.5 s inside one diarized batch utterance.
    await env.db.inWorkspace(workspaceId, async (tx) => {
      await tx
        .insertInto('participants')
        .values({
          id: `prt_${newUlid()}`,
          workspaceId,
          meetingId,
          displayName: 'Ravi Kumar',
          source: 'dom',
          externalId: 'meet-ravi',
        })
        .execute();
      await tx
        .insertInto('speakerSignals')
        .values(
          [5_000, 7_500].map((atMs) => ({
            id: `sps_${newUlid()}`,
            workspaceId,
            meetingId,
            externalId: 'meet-ravi',
            atMs,
          })),
        )
        .execute();
    });
    const text = 'w1 w2 w3 w4 w5 w6 w7 w8 w9 w10';
    const job = retranscribeTask({
      db: env.db,
      bucket,
      stt: stt({
        them: [
          {
            startMs: 0,
            endMs: 9_000,
            speaker: 0,
            text,
            words: text
              .split(' ')
              .map((w, i) => ({ text: w, startMs: i * 900, endMs: (i + 1) * 900 })),
          },
        ],
        me: [
          {
            startMs: 5_000,
            endMs: 8_000,
            text: 'Main refund bug kal tak fix kar dunga',
            words: [],
          },
        ],
      }),
    });
    const named = async (meetingId: string) => {
      const after = await state(meetingId);
      return after.segments
        .filter((seg) => seg.lane === 'them')
        .map((seg) => [
          seg.text,
          after.clusters.find((c) => c.id === seg.speakerClusterId)?.displayName,
        ]);
    };

    await job.handle({ workspaceId, meetingId }, helpers);
    expect(await named(meetingId)).toEqual([
      ['w1 w2 w3 w4 w5', 'Neha Kapoor'],
      ['w6 w7 w8 w9 w10', 'Ravi Kumar'],
    ]);
    const split = await state(meetingId);
    const raviCluster = split.segments.find(
      (seg) => seg.text === 'w6 w7 w8 w9 w10',
    )?.speakerClusterId;
    if (raviCluster == null) throw new Error('the split part has no cluster');
    // The user corrects the second part's name after the first pass.
    await env.db.inWorkspace(workspaceId, async (tx) => {
      const person = await tx
        .insertInto('participants')
        .values({
          id: `prt_${newUlid()}`,
          workspaceId,
          meetingId,
          displayName: 'Ravi K.',
          source: 'user_edit',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await tx
        .updateTable('speakerClusters')
        .set({ participantId: person.id })
        .where('id', '=', raviCluster)
        .execute();
    });
    const renamed = await state(meetingId);

    await job.handle({ workspaceId, meetingId }, helpers);
    const again = await state(meetingId);
    expect(again.segments.map((seg) => seg.id)).toEqual(renamed.segments.map((seg) => seg.id));
    expect(again.citations).toEqual(renamed.citations);
    expect(again.question).toEqual(renamed.question);
    expect(new Set(again.question.segmentIds).size).toBe(again.question.segmentIds.length);
    expect(await named(meetingId)).toEqual([
      ['w1 w2 w3 w4 w5', 'Neha Kapoor'],
      ['w6 w7 w8 w9 w10', 'Ravi K.'],
    ]);
  });

  it('replaces only the lanes it re-read: a failed lane keeps its live transcript', async () => {
    const bucket = new MemoryBucket();
    const { meetingId, live } = await finished(bucket);
    const failing: SttBatchProvider = {
      name: 'fake',
      usdPerMinute: 0.01,
      async transcribe(_audio, options) {
        if (options?.diarize !== true) {
          throw Object.assign(new Error('bad audio'), { status: 400 });
        }
        return {
          segments: [
            {
              startMs: 0,
              endMs: 4_100,
              speaker: 0,
              text: 'Razorpay ka payment flow mein do bugs hain.',
              words: [],
            },
          ],
          durationMs: 10_000,
          provider: 'fake',
          model: 'fake-batch',
          requestId: null,
        };
      },
    };
    await retranscribeTask({ db: env.db, bucket, stt: failing }).handle(
      { workspaceId, meetingId },
      helpers,
    );
    const after = await state(meetingId);
    expect(after.segments.map((s) => [s.lane, s.source])).toEqual([
      ['them', 'batch'],
      ['me', 'live'],
    ]);
    // The `me` line is still cited: only `them` citations moved.
    expect(after.citations.map((c) => c.segmentId)).toContain(live[1]?.id);
    expect(after.usage).toHaveLength(1);
  });

  it.each([
    { label: 'empty', them: [] },
    {
      label: 'truncated',
      them: [{ startMs: 0, endMs: 900, text: 'Razorpay payment', speaker: 0, words: [] }],
    },
    {
      label: 'one-word',
      them: [{ startMs: 0, endMs: 4_000, text: 'Razorpay', speaker: 0, words: [] }],
    },
    {
      label: 'punctuation-only',
      them: [{ startMs: 0, endMs: 4_000, text: '…?!', speaker: 0, words: [] }],
    },
  ])('preserves the $label lane when the other lane is updated', async ({ them }) => {
    const bucket = new MemoryBucket();
    const { meetingId, live } = await finished(bucket);
    await retranscribeTask({
      db: env.db,
      bucket,
      stt: stt({
        them,
        me: [
          {
            startMs: 5_000,
            endMs: 8_000,
            text: 'I will add a regression test for failed refunds tomorrow.',
            words: [],
          },
        ],
      }),
    }).handle({ workspaceId, meetingId }, helpers);

    const after = await state(meetingId);
    const [remote, local] = after.segments;
    expect(remote).toMatchObject({ id: live[0]?.id, lane: 'them', source: 'live' });
    expect(local).toMatchObject({ lane: 'me', source: 'batch' });
    expect(local?.id).not.toBe(live[1]?.id);
    expect(after.citations.map((c) => c.segmentId).sort()).toEqual([remote?.id, local?.id].sort());
    expect(after.question.segmentIds).toEqual([remote?.id]);
    expect(after.clusters.map((c) => c.providerLabel)).toEqual(['spk_1']);
    expect(after.usage).toHaveLength(2);
  });

  it('carries done action items over to the rewritten notes', async () => {
    const bucket = new MemoryBucket();
    const { meetingId, summaryId } = await finished(bucket);
    await env.db.inWorkspace(workspaceId, async (tx) => {
      const { summaryId: withAction } = await storeSummary(tx, {
        workspaceId,
        meetingId,
        template: 'general',
        language: 'hinglish',
        model: 'fake',
        accepted: true,
        usage: { inputTokens: 1, outputTokens: 1, thinkingTokens: 0 },
        summary: {
          title: 'Payments',
          overview: '',
          report: {
            citationsDropped: 0,
            unverified: 0,
            ownersUnassigned: 0,
            datesResolved: 0,
            unknownNotes: 0,
          },
          items: [
            {
              kind: 'action_item',
              text: 'Fix the refund bug',
              anchorNoteId: null,
              ownerParticipantId: null,
              dueDate: null,
              duePhrase: null,
              segmentIds: [],
              flagged: false,
              order: 0,
            },
            {
              kind: 'action_item',
              text: 'Send the deck',
              anchorNoteId: null,
              ownerParticipantId: null,
              dueDate: null,
              duePhrase: null,
              segmentIds: [],
              flagged: false,
              order: 1,
            },
          ],
        },
      });
      expect(withAction).not.toBe(summaryId);
      await tx
        .updateTable('summaryItems')
        .set({ status: 'done', completedAt: new Date('2026-11-08T00:00:00Z') })
        .where('summaryId', '=', withAction)
        .where('text', '=', 'Fix the refund bug')
        .execute();
      const { summaryId: rewritten } = await storeSummary(tx, {
        workspaceId,
        meetingId,
        template: 'general',
        language: 'hinglish',
        model: 'fake',
        accepted: false,
        usage: { inputTokens: 1, outputTokens: 1, thinkingTokens: 0 },
        summary: {
          title: 'Payments',
          overview: '',
          report: {
            citationsDropped: 0,
            unverified: 0,
            ownersUnassigned: 0,
            datesResolved: 0,
            unknownNotes: 0,
          },
          items: [
            {
              kind: 'action_item',
              text: 'Fix the refund bug by Friday',
              anchorNoteId: null,
              ownerParticipantId: null,
              dueDate: null,
              duePhrase: null,
              segmentIds: [],
              flagged: false,
              order: 0,
            },
            {
              kind: 'action_item',
              text: 'Share the pricing deck',
              anchorNoteId: null,
              ownerParticipantId: null,
              dueDate: null,
              duePhrase: null,
              segmentIds: [],
              flagged: false,
              order: 1,
            },
          ],
        },
      });
      await acceptSummary(tx, meetingId, rewritten);
      const items = await tx
        .selectFrom('summaryItems')
        .select(['text', 'status', 'completedAt'])
        .where('summaryId', '=', rewritten)
        .orderBy('order')
        .execute();
      expect(items.map((i) => [i.text, i.status])).toEqual([
        ['Fix the refund bug by Friday', 'done'],
        ['Share the pricing deck', 'open'],
      ]);
      expect(items[0]?.completedAt?.toISOString()).toBe('2026-11-08T00:00:00.000Z');
      const accepted = await tx
        .selectFrom('summaries')
        .select('id')
        .where('meetingId', '=', meetingId)
        .where('accepted', '=', true)
        .execute();
      expect(accepted.map((a) => a.id)).toEqual([rewritten]);
    });
  });
});
