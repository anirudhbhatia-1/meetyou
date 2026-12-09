import { newUlid } from '@meetyou/contracts';
import { createMeetingForSession, storeSegments } from '@meetyou/db';
import { createRealPgTestEnv } from '@meetyou/queue/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { lockMeeting } from '../store.ts';

/**
 * Plan B5 (TRANSCRIPTION_FIX_PLAN.md): a speaker rename and the batch pass's write must not
 * interleave. Both take the meeting row lock (`lockMeeting` in the worker; the same
 * `SELECT … FOR UPDATE` in `PATCH …/speakers/:cluster`). PGlite runs one session, so this needs a
 * real Postgres: set TEST_PG_URL to the `zeno-test` Supabase project (never staging).
 */
const url = process.env.TEST_PG_URL;

describe.runIf(url !== undefined && url !== '')('rename vs batch write on real Postgres', () => {
  let env: Awaited<ReturnType<typeof createRealPgTestEnv>>;
  let workspaceId = '';

  beforeAll(async () => {
    env = await createRealPgTestEnv(url ?? '');
    const account = await env.db.signInGoogleUser(
      { googleSub: 'race', email: 'race@example.com', displayName: 'Race' },
      {
        userId: `usr_${newUlid()}`,
        workspaceId: `ws_${newUlid()}`,
        membershipId: `mem_${newUlid()}`,
        settingsId: `set_${newUlid()}`,
      },
    );
    workspaceId = account.workspaceId ?? '';
  }, 120_000);

  afterAll(async () => {
    await env?.close();
  });

  /** A meeting with one remote line in one cluster, and two people to name it after. */
  async function meeting() {
    const meetingId = `mtg_${newUlid()}`;
    const people = { batch: `prt_${newUlid()}`, user: `prt_${newUlid()}` };
    await env.db.inWorkspace(workspaceId, async (tx) => {
      await createMeetingForSession(tx, {
        id: meetingId,
        workspaceId,
        sessionId: `ses_${newUlid()}`,
        externalMeetingCode: 'abc-defg-hij',
        title: 'Race',
        startedAt: new Date('2026-12-09T04:30:00Z'),
      });
      await storeSegments(
        tx,
        [
          {
            id: `seg_${newUlid()}`,
            workspaceId,
            meetingId,
            lane: 'them',
            speakerClusterId: 'spk_1_s1',
            startMs: 0,
            endMs: 2_000,
            text: 'synthetic line',
            rawText: 'synthetic line',
            language: 'en',
            source: 'live',
            flags: [],
          },
        ],
        () => `spc_${newUlid()}`,
      );
      for (const [key, id] of Object.entries(people)) {
        await tx
          .insertInto('participants')
          .values({
            id,
            workspaceId,
            meetingId,
            displayName: key,
            source: key === 'user' ? 'user_edit' : 'dom',
          })
          .execute();
      }
    });
    return { meetingId, people };
  }

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  /** What `PATCH /v1/meetings/:id/speakers/:cluster` does: meeting lock, then the cluster. */
  const rename = (meetingId: string, participantId: string) =>
    env.db.inWorkspace(workspaceId, async (tx) => {
      await tx
        .selectFrom('meetings')
        .select('id')
        .where('id', '=', meetingId)
        .where('deletedAt', 'is', null)
        .forUpdate()
        .executeTakeFirst();
      const lockedAt = Date.now();
      await tx
        .updateTable('speakerClusters')
        .set({ participantId })
        .where('meetingId', '=', meetingId)
        .execute();
      return lockedAt;
    });

  /** The batch pass's write: meeting lock, read the cluster, name it, hold the lock a while. */
  const batchWrite = (meetingId: string, participantId: string) =>
    env.db.inWorkspace(workspaceId, async (tx) => {
      await lockMeeting(tx, meetingId);
      const lockedAt = Date.now();
      const seen = await tx
        .selectFrom('speakerClusters')
        .select('participantId')
        .where('meetingId', '=', meetingId)
        .executeTakeFirstOrThrow();
      // The batch pass protects a name it finds; it names only an unnamed cluster.
      if (seen.participantId === null) {
        await tx
          .updateTable('speakerClusters')
          .set({ participantId })
          .where('meetingId', '=', meetingId)
          .execute();
      }
      await sleep(400);
      return { lockedAt, committedAt: Date.now(), seen: seen.participantId };
    });

  const finalName = (meetingId: string) =>
    env.db.inWorkspace(workspaceId, (tx) =>
      tx
        .selectFrom('speakerClusters')
        .select('participantId')
        .where('meetingId', '=', meetingId)
        .executeTakeFirstOrThrow(),
    );

  it('a rename during the batch write waits for it, then wins', async () => {
    const { meetingId, people } = await meeting();
    const job = batchWrite(meetingId, people.batch);
    await sleep(100);
    const renamedAt = await rename(meetingId, people.user);
    const done = await job;
    expect(renamedAt).toBeGreaterThanOrEqual(done.committedAt - 50);
    expect((await finalName(meetingId)).participantId).toBe(people.user);
  }, 60_000);

  it('a batch write during a rename waits, sees the rename and keeps it', async () => {
    const { meetingId, people } = await meeting();
    const renaming = env.db.inWorkspace(workspaceId, async (tx) => {
      await tx
        .selectFrom('meetings')
        .select('id')
        .where('id', '=', meetingId)
        .forUpdate()
        .executeTakeFirst();
      await tx
        .updateTable('speakerClusters')
        .set({ participantId: people.user })
        .where('meetingId', '=', meetingId)
        .execute();
      await sleep(400);
      return Date.now();
    });
    await sleep(100);
    const job = await batchWrite(meetingId, people.batch);
    const renameCommittedAt = await renaming;
    expect(job.lockedAt).toBeGreaterThanOrEqual(renameCommittedAt - 50);
    expect(job.seen).toBe(people.user);
    expect((await finalName(meetingId)).participantId).toBe(people.user);
  }, 60_000);
});
