import { newUlid, type Segment } from '@meetyou/contracts';
import { createMeetingForSession, storeSegments } from '@meetyou/db';
import { createQueueTestEnv } from '@meetyou/queue/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ensureSelfParticipant } from '../meeting-data.ts';
import { storeSummary } from '../store.ts';
import { applySpeakerNames, nameLiveClusters, participantRowsByExternalId } from './naming.ts';

describe('participantRowsByExternalId', () => {
  it("joins a name-derived ID to the one stable ID with that name, and nobody else's", () => {
    const rows = participantRowsByExternalId([
      { id: 'r1', displayName: 'Neha', isSelf: false, externalId: 'meet-1' },
      { id: 'r2', displayName: 'neha ', isSelf: false, externalId: 'p_0123abcd' },
      { id: 'r3', displayName: 'Rohan', isSelf: false, externalId: 'p_89abcdef' },
      { id: 'self', displayName: 'You', isSelf: true, externalId: null },
    ]);
    expect(Object.fromEntries(rows)).toEqual({
      'meet-1': 'r1',
      p_0123abcd: 'r1',
      p_89abcdef: 'r3',
    });
  });

  it('leaves a name-derived ID unresolved when two stable IDs share its name', () => {
    const rows = participantRowsByExternalId([
      { id: 'r1', displayName: 'Neha', isSelf: false, externalId: 'meet-1' },
      { id: 'r2', displayName: 'Neha', isSelf: false, externalId: 'meet-2' },
      { id: 'r3', displayName: 'Neha', isSelf: false, externalId: 'p_0123abcd' },
    ]);
    expect(Object.fromEntries(rows)).toEqual({ 'meet-1': 'r1', 'meet-2': 'r2' });
  });
});

/** FR-SPK-03 on PGlite with RLS: live lines of a three-person call. */
describe('applySpeakerNames', () => {
  let env: Awaited<ReturnType<typeof createQueueTestEnv>>;
  let workspaceId = '';

  beforeAll(async () => {
    env = await createQueueTestEnv();
    const account = await env.db.signInGoogleUser(
      { googleSub: 'naming', email: 'naming@example.com', displayName: 'Naming' },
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

  /** A meeting with `them` lines (cluster label, times), people and Meet's signals. */
  async function meeting(
    lines: {
      key: string;
      label?: string;
      startMs: number;
      endMs: number;
      words?: { text: string; startMs: number; endMs: number }[];
    }[],
    people: { name: string; externalId: string }[],
    signals: { externalId: string; atMs: number }[],
    source: 'live' | 'batch' = 'live',
  ) {
    const meetingId = `mtg_${newUlid()}`;
    const ids = new Map(lines.map((l) => [l.key, `seg_${newUlid()}`]));
    const segments: Segment[] = lines.map((l) => ({
      id: ids.get(l.key) ?? '',
      workspaceId,
      meetingId,
      lane: 'them',
      ...(l.label !== undefined ? { speakerClusterId: l.label } : {}),
      startMs: l.startMs,
      endMs: l.endMs,
      text: l.words?.map((w) => w.text).join(' ') ?? 'synthetic line',
      rawText: l.words?.map((w) => w.text).join(' ') ?? 'synthetic line',
      language: 'en',
      source,
      ...(l.words !== undefined ? { words: l.words } : {}),
      flags: [],
    }));
    await env.db.inWorkspace(workspaceId, async (tx) => {
      await createMeetingForSession(tx, {
        id: meetingId,
        workspaceId,
        sessionId: `ses_${newUlid()}`,
        externalMeetingCode: 'abc-defg-hij',
        title: 'Naming',
        startedAt: new Date('2026-12-04T04:30:00Z'),
      });
      await storeSegments(tx, segments, () => `spc_${newUlid()}`);
      await ensureSelfParticipant(tx, workspaceId, meetingId);
      for (const p of people) {
        await tx
          .insertInto('participants')
          .values({
            id: `prt_${newUlid()}`,
            workspaceId,
            meetingId,
            displayName: p.name,
            source: 'dom',
            externalId: p.externalId,
          })
          .execute();
      }
      if (signals.length > 0) {
        await tx
          .insertInto('speakerSignals')
          .values(signals.map((s) => ({ id: `sps_${newUlid()}`, workspaceId, meetingId, ...s })))
          .execute();
      }
    });
    return { meetingId, ids };
  }

  /** The name each line shows, as the segments API resolves it. */
  const names = (meetingId: string, ids: Map<string, string>) =>
    env.db.inWorkspace(workspaceId, async (tx) => {
      const rows = await tx
        .selectFrom('transcriptSegments as s')
        .leftJoin('speakerClusters as c', 'c.id', 's.speakerClusterId')
        .leftJoin('participants as p', 'p.id', 'c.participantId')
        .select(['s.id', 'p.displayName'])
        .where('s.meetingId', '=', meetingId)
        .execute();
      const byId = new Map(rows.map((r) => [r.id, r.displayName ?? null]));
      return Object.fromEntries([...ids].map(([key, id]) => [key, byId.get(id)]));
    });

  const talking = (externalId: string, fromMs: number, toMs: number) => {
    const out = [];
    for (let atMs = fromMs; atMs < toMs; atMs += 2_000) out.push({ externalId, atMs });
    return out;
  };

  const people = [
    { name: 'Gaurav Sankhla', externalId: 'meet-gaurav' },
    { name: 'Lakshya', externalId: 'meet-lakshya' },
  ];

  it('names each line after its own speaker when diarization merged two people', async () => {
    // Live diarization gave Gaurav and Lakshya one cluster; Meet marked each of them.
    const { meetingId, ids } = await meeting(
      [
        { key: 'gaurav1', label: 'spk_1', startMs: 0, endMs: 5_500 },
        { key: 'lakshya1', label: 'spk_1', startMs: 12_000, endMs: 15_500 },
        { key: 'switch', label: 'spk_1', startMs: 20_000, endMs: 26_500 },
        { key: 'gaurav2', label: 'spk_1', startMs: 30_000, endMs: 33_500 },
      ],
      people,
      [
        ...talking('meet-gaurav', 200, 5_500),
        ...talking('meet-lakshya', 12_200, 15_500),
        // A speaker switch inside one provider line.
        ...talking('meet-gaurav', 20_200, 23_000),
        ...talking('meet-lakshya', 23_500, 26_500),
        ...talking('meet-gaurav', 30_200, 33_500),
      ],
    );
    const named = await env.db.inWorkspace(workspaceId, (tx) => nameLiveClusters(tx, meetingId));
    expect(named).toBe(3);
    expect(await names(meetingId, ids)).toEqual({
      gaurav1: 'Gaurav Sankhla',
      lakshya1: 'Lakshya',
      switch: null,
      gaurav2: 'Gaurav Sankhla',
    });
    // Running again (the batch pass that keeps live lines) changes nothing.
    await env.db.inWorkspace(workspaceId, (tx) => nameLiveClusters(tx, meetingId));
    expect((await names(meetingId, ids)).switch).toBeNull();
  });

  it('leaves a reply without its own signal unnamed instead of naming the previous speaker', async () => {
    const { meetingId, ids } = await meeting(
      [
        { key: 'gaurav', label: 'spk_1', startMs: 0, endMs: 2_500 },
        { key: 'gaurav2', label: 'spk_1', startMs: 3_000, endMs: 5_000 },
        { key: 'reply', label: 'spk_1', startMs: 12_000, endMs: 14_000 },
      ],
      people,
      [{ externalId: 'meet-gaurav', atMs: 300 }],
    );
    await env.db.inWorkspace(workspaceId, (tx) => nameLiveClusters(tx, meetingId));
    expect(await names(meetingId, ids)).toEqual({
      gaurav: 'Gaurav Sankhla',
      gaurav2: null,
      reply: null,
    });
  });

  it('names a whole cluster when every line in it is one person, and keeps user names', async () => {
    const { meetingId, ids } = await meeting(
      [
        { key: 'a', label: 'spk_1', startMs: 0, endMs: 3_000 },
        { key: 'b', label: 'spk_1', startMs: 6_000, endMs: 9_000 },
        { key: 'c', label: 'spk_2', startMs: 12_000, endMs: 15_000 },
      ],
      people,
      [...talking('meet-lakshya', 0, 3_000), ...talking('meet-lakshya', 6_000, 9_000)],
    );
    // The user already named spk_2 (FR-SPK-05): a signal never overrides it.
    await env.db.inWorkspace(workspaceId, async (tx) => {
      const gaurav = await tx
        .selectFrom('participants')
        .select('id')
        .where('meetingId', '=', meetingId)
        .where('externalId', '=', 'meet-gaurav')
        .executeTakeFirstOrThrow();
      await tx
        .updateTable('speakerClusters')
        .set({ participantId: gaurav.id })
        .where('meetingId', '=', meetingId)
        .where('providerLabel', '=', 'spk_2')
        .execute();
      await applySpeakerNames(tx, meetingId);
      const clusters = await tx
        .selectFrom('speakerClusters')
        .select('providerLabel')
        .where('meetingId', '=', meetingId)
        .orderBy('providerLabel')
        .execute();
      expect(clusters.map((c) => c.providerLabel)).toEqual(['spk_1', 'spk_2']);
    });
    expect(await names(meetingId, ids)).toEqual({
      a: 'Lakshya',
      b: 'Lakshya',
      c: 'Gaurav Sankhla',
    });
  });

  it('does not use a partially observed roster to name remote lines', async () => {
    const { meetingId, ids } = await meeting(
      [
        { key: 'a', label: 'spk_1', startMs: 0, endMs: 3_000 },
        { key: 'b', label: 'spk_2', startMs: 20_000, endMs: 23_000 },
      ],
      [{ name: 'Neha Kapoor', externalId: 'meet-neha' }],
      [],
    );
    await env.db.inWorkspace(workspaceId, (tx) => nameLiveClusters(tx, meetingId));
    expect(await names(meetingId, ids)).toEqual({ a: null, b: null });
  });

  /** Meet caption lines (ADR-0015) for a meeting made by `meeting`. */
  const captions = (
    meetingId: string,
    lines: { externalId: string; atMs: number; text: string }[],
  ) =>
    env.db.inWorkspace(workspaceId, (tx) =>
      tx
        .insertInto('captionSignals')
        .values(lines.map((l) => ({ id: `cap_${newUlid()}`, workspaceId, meetingId, ...l })))
        .execute(),
    );

  it('names an off-screen speaker from Meet captions when no talking mark came (ADR-0015)', async () => {
    const { meetingId, ids } = await meeting(
      [
        { key: 'offscreen', label: 'spk_1', startMs: 1_000, endMs: 3_000 },
        { key: 'clash', label: 'spk_2', startMs: 10_000, endMs: 12_000 },
      ],
      people,
      // Gaurav's tile was marked every second through the second line only.
      [10_000, 11_000, 12_000].map((atMs) => ({ externalId: 'meet-gaurav', atMs })),
    );
    await captions(meetingId, [
      // Lakshya had no tile on screen; Meet's caption says it was him.
      { externalId: 'meet-lakshya', atMs: 1_000, text: 'main kal tak bhej dunga sab kuch' },
      // A caption from Lakshya inside Gaurav's marked line: two people, so no name.
      { externalId: 'meet-lakshya', atMs: 10_500, text: 'haan theek hai' },
    ]);
    await env.db.inWorkspace(workspaceId, (tx) => nameLiveClusters(tx, meetingId));
    expect(await names(meetingId, ids)).toEqual({ offscreen: 'Lakshya', clash: null });
  });

  it('splits a line where the speaker changed, keeping its citation and question', async () => {
    // Ten words, one every 400 ms: Gaurav says the first five, Lakshya the rest.
    const words = 'w1 w2 w3 w4 w5 w6 w7 w8 w9 w10'.split(' ').map((text, i) => ({
      text,
      startMs: 10_000 + i * 400,
      endMs: 10_000 + i * 400 + 350,
    }));
    const { meetingId, ids } = await meeting(
      [{ key: 'both', label: 'spk_1', startMs: 10_000, endMs: 13_950, words }],
      people,
      [
        { externalId: 'meet-gaurav', atMs: 10_100 },
        { externalId: 'meet-gaurav', atMs: 11_600 },
        { externalId: 'meet-lakshya', atMs: 12_500 },
        { externalId: 'meet-lakshya', atMs: 13_500 },
      ],
    );
    const old = ids.get('both') ?? '';
    await env.db.inWorkspace(workspaceId, async (tx) => {
      await storeSummary(tx, {
        workspaceId,
        meetingId,
        template: 'general',
        language: 'english',
        model: 'fake',
        accepted: true,
        usage: { inputTokens: 1, outputTokens: 1, thinkingTokens: 0 },
        summary: {
          title: 'Naming',
          overview: 'Synthetic.',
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
              text: 'Synthetic decision',
              anchorNoteId: null,
              ownerParticipantId: null,
              dueDate: null,
              duePhrase: null,
              segmentIds: [old],
              flagged: false,
              order: 0,
            },
          ],
        },
      });
      await tx
        .insertInto('meetingQuestions')
        .values({
          id: `qst_${newUlid()}`,
          workspaceId,
          meetingId,
          userId: (await tx.selectFrom('memberships').select('userId').executeTakeFirstOrThrow())
            .userId,
          question: 'Synthetic?',
          status: 'answered',
          answer: 'Yes.',
          segmentIds: [old],
          model: 'fake',
        })
        .execute();
    });

    const named = await env.db.inWorkspace(workspaceId, async (tx) => {
      const person = await tx
        .selectFrom('participants')
        .select('id')
        .where('meetingId', '=', meetingId)
        .where('externalId', '=', 'meet-gaurav')
        .executeTakeFirstOrThrow();
      return applySpeakerNames(tx, meetingId, new Map([[old, person.id]]));
    });
    expect(named).toBe(2);
    expect(await env.db.inWorkspace(workspaceId, (tx) => nameLiveClusters(tx, meetingId))).toBe(0);
    const after = await env.db.inWorkspace(workspaceId, async (tx) => ({
      lines: await tx
        .selectFrom('transcriptSegments as s')
        .leftJoin('speakerClusters as c', 'c.id', 's.speakerClusterId')
        .leftJoin('participants as p', 'p.id', 'c.participantId')
        .select(['s.id', 's.text', 's.rawText', 's.startMs', 's.endMs', 'p.displayName'])
        .where('s.meetingId', '=', meetingId)
        .orderBy('s.startMs')
        .execute(),
      citations: await tx
        .selectFrom('citations')
        .select('segmentId')
        .where('meetingId', '=', meetingId)
        .execute(),
      question: await tx
        .selectFrom('meetingQuestions')
        .select('segmentIds')
        .where('meetingId', '=', meetingId)
        .executeTakeFirstOrThrow(),
    }));
    expect(
      after.lines.map((l) => [
        l.text,
        l.rawText,
        Number(l.startMs),
        Number(l.endMs),
        l.displayName,
      ]),
    ).toEqual([
      ['w1 w2 w3 w4 w5', 'w1 w2 w3 w4 w5', 10_000, 11_950, 'Gaurav Sankhla'],
      ['w6 w7 w8 w9 w10', 'w6 w7 w8 w9 w10', 12_000, 13_950, 'Lakshya'],
    ]);
    const partIds = after.lines.map((l) => l.id);
    expect(partIds).not.toContain(old);
    expect(after.citations).toHaveLength(1);
    expect(partIds).toContain(after.citations[0]?.segmentId);
    expect(after.question.segmentIds).toEqual(partIds);
  });

  it.each([
    {
      reason: 'the display text merges two timed words',
      change: { text: 'w1 w2 w3 w4 w5 w6 w7 w8 w9w10' },
    },
    {
      reason: 'the original text disagrees with the timed words despite matching counts',
      change: { rawText: 'w1 w2 w3 w4 w5 different w7 w8 w9 w10' },
    },
  ])('does not split when $reason', async ({ change }) => {
    const words = 'w1 w2 w3 w4 w5 w6 w7 w8 w9 w10'.split(' ').map((text, i) => ({
      text,
      startMs: 10_000 + i * 400,
      endMs: 10_000 + i * 400 + 350,
    }));
    const { meetingId, ids } = await meeting(
      [{ key: 'both', label: 'spk_1', startMs: 10_000, endMs: 13_950, words }],
      people,
      [
        { externalId: 'meet-gaurav', atMs: 10_100 },
        { externalId: 'meet-gaurav', atMs: 11_600 },
        { externalId: 'meet-lakshya', atMs: 12_500 },
        { externalId: 'meet-lakshya', atMs: 13_500 },
      ],
    );
    await env.db.inWorkspace(workspaceId, (tx) =>
      tx
        .updateTable('transcriptSegments')
        .set(change)
        .where('id', '=', ids.get('both') ?? '')
        .execute(),
    );
    expect(await env.db.inWorkspace(workspaceId, (tx) => nameLiveClusters(tx, meetingId))).toBe(0);
    expect(await names(meetingId, ids)).toEqual({ both: null });
  });

  it('uses fresh batch voices to name existing rows without storing their provider labels', async () => {
    const { meetingId, ids } = await meeting(
      [
        { key: 'first', label: 'live_a', startMs: 200, endMs: 3_800 },
        { key: 'second', label: 'live_b', startMs: 6_200, endMs: 9_800 },
        { key: 'unknown', label: 'live_c', startMs: 30_000, endMs: 30_400 },
      ],
      people,
      [...talking('meet-lakshya', 0, 4_000), ...talking('meet-lakshya', 6_000, 10_000)],
    );
    await env.db.inWorkspace(workspaceId, (tx) => nameLiveClusters(tx, meetingId));
    expect((await names(meetingId, ids)).unknown).toBeNull();
    await env.db.inWorkspace(workspaceId, async (tx) => {
      const voices = new Map([...ids.values()].map((id) => [id, 'batch_spk_1']));
      expect(await applySpeakerNames(tx, meetingId, new Map(), voices)).toBe(1);
      const clusters = await tx
        .selectFrom('speakerClusters')
        .select('providerLabel')
        .where('meetingId', '=', meetingId)
        .orderBy('providerLabel')
        .execute();
      expect(clusters.map((c) => c.providerLabel)).toEqual(['live_a', 'live_b', 'live_c']);
    });
    expect(await names(meetingId, ids)).toEqual({
      first: 'Lakshya',
      second: 'Lakshya',
      unknown: 'Lakshya',
    });
  });

  it('names a short unmarked interjection in the batch pass after its learned voice', async () => {
    const { meetingId, ids } = await meeting(
      [
        { key: 'g1', label: 'batch_spk_1', startMs: 200, endMs: 3_800 },
        { key: 'l1', label: 'batch_spk_2', startMs: 6_200, endMs: 9_800 },
        { key: 'g2', label: 'batch_spk_1', startMs: 12_200, endMs: 15_800 },
        { key: 'l2', label: 'batch_spk_2', startMs: 18_200, endMs: 21_800 },
        // "haan" from Lakshya with no mark of its own.
        { key: 'haan', label: 'batch_spk_2', startMs: 30_000, endMs: 30_400 },
      ],
      people,
      [
        ...talking('meet-gaurav', 0, 4_000),
        ...talking('meet-lakshya', 6_000, 10_000),
        ...talking('meet-gaurav', 12_000, 16_000),
        ...talking('meet-lakshya', 18_000, 22_000),
      ],
      'batch',
    );
    await env.db.inWorkspace(workspaceId, (tx) => applySpeakerNames(tx, meetingId));
    expect(await names(meetingId, ids)).toEqual({
      g1: 'Gaurav Sankhla',
      l1: 'Lakshya',
      g2: 'Gaurav Sankhla',
      l2: 'Lakshya',
      haan: 'Lakshya',
    });
  });
});
