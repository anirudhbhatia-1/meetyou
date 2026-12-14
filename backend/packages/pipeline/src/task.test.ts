import { newUlid, type Segment, type SummaryOutput } from '@meetyou/contracts';
import { createMeetingForSession, endMeeting, storeSegments } from '@meetyou/db';
import { createTestDb } from '@meetyou/db/testing';
import { LlmHttpError, LlmRefusedError, type LlmProvider } from '@meetyou/providers';
import type { JobHelpers } from 'graphile-worker';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { acceptSummary } from './store.ts';
import { summarizeTask } from './task.ts';

/** The fast path end to end on PGlite with RLS (S3-03). */
describe('meeting.summarize', () => {
  let env: Awaited<ReturnType<typeof createTestDb>>;
  let workspaceId = '';
  const helpers = { job: { attempts: 1, max_attempts: 8 } } as unknown as JobHelpers;
  const lastAttempt = { job: { attempts: 8, max_attempts: 8 } } as unknown as JobHelpers;

  beforeAll(async () => {
    env = await createTestDb();
    const account = await env.db.signInGoogleUser(
      { googleSub: 'pipe', email: 'pipe@example.com', displayName: 'Anirudh Bhatia' },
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

  async function recorded(texts: string[]): Promise<{ meetingId: string; segs: Segment[] }> {
    const meetingId = `mtg_${newUlid()}`;
    const segs: Segment[] = texts.map((text, i) => ({
      id: `seg_${newUlid()}`,
      workspaceId,
      meetingId,
      lane: i % 2 === 0 ? 'them' : 'me',
      startMs: i * 4_000,
      endMs: i * 4_000 + 3_000,
      text,
      rawText: text,
      language: 'hi',
      source: 'live',
      flags: [],
    }));
    await env.db.inWorkspace(workspaceId, async (tx) => {
      await createMeetingForSession(tx, {
        id: meetingId,
        workspaceId,
        sessionId: `ses_${newUlid()}`,
        externalMeetingCode: 'abc-defg-hij',
        startedAt: new Date('2026-11-07T04:30:00Z'), // 10:00 in India
      });
      await storeSegments(tx, segs, () => `spc_${newUlid()}`);
      await endMeeting(tx, meetingId, new Date('2026-11-07T04:40:00Z'));
    });
    return { meetingId, segs };
  }

  function llm(
    answer: (selfId: string) => SummaryOutput | Error,
    calls: string[] = [],
  ): LlmProvider {
    return {
      name: 'fake',
      model: 'fake-model',
      async generateStructured(request) {
        calls.push(request.input);
        const self = /(prt_[0-9A-Z]+) \| You \| the user/.exec(request.input)?.[1] ?? 'missing';
        const next = answer(self);
        if (next instanceof Error) throw next;
        return {
          json: next,
          usage: { inputTokens: 1000, outputTokens: 300, thinkingTokens: 200 },
          model: 'fake-model-001',
        };
      },
    };
  }

  const row = (meetingId: string) =>
    env.db.inWorkspace(workspaceId, async (tx) => ({
      meeting: await tx
        .selectFrom('meetings')
        .select(['status', 'processingStep', 'title'])
        .where('id', '=', meetingId)
        .executeTakeFirstOrThrow(),
      summaries: await tx
        .selectFrom('summaries')
        .select(['id', 'version', 'status', 'accepted', 'overview', 'template'])
        .where('meetingId', '=', meetingId)
        .orderBy('version')
        .execute(),
      items: await tx
        .selectFrom('summaryItems')
        .select(['kind', 'ownerParticipantId', 'dueDate', 'status', 'flagged', 'summaryId'])
        .where('meetingId', '=', meetingId)
        .orderBy('order')
        .execute(),
      citations: await tx
        .selectFrom('citations')
        .select(['segmentId'])
        .where('meetingId', '=', meetingId)
        .execute(),
      usage: await tx
        .selectFrom('usageRecords')
        .select(['llmModel', 'inputTokens', 'outputTokens'])
        .where('meetingId', '=', meetingId)
        .execute(),
    }));

  it('summarizes, validates and stores the first version; the meeting becomes ready', async () => {
    const { meetingId, segs } = await recorded([
      'Decision: release Friday tak move karte hain.',
      'Theek hai, main kal tak release notes bhej dunga.',
    ]);
    const task = summarizeTask({
      db: env.db,
      llm: llm((self) => ({
        title: 'Release sync',
        overview: 'Release moved to Friday.',
        anchored_sections: [],
        decisions: [{ text: 'Release moves to Friday', segment_ids: [segs[0]?.id ?? ''] }],
        action_items: [
          {
            task: 'Send release notes',
            owner_participant_id: self,
            due_date: null,
            due_phrase: 'kal tak',
            segment_ids: [segs[1]?.id ?? ''],
          },
        ],
        open_questions: [],
        topics: ['release'],
      })),
    });
    await task.handle({ workspaceId, meetingId, reason: 'session_end' }, helpers);
    const r = await row(meetingId);
    expect(r.meeting).toEqual({ status: 'ready', processingStep: 'done', title: 'Release sync' });
    expect(r.summaries).toMatchObject([{ version: 1, status: 'ready', accepted: true }]);
    const action = r.items.find((i) => i.kind === 'action_item');
    expect(action).toMatchObject({ dueDate: '2026-11-08', status: 'open', flagged: false });
    expect(action?.ownerParticipantId).toMatch(/^prt_/);
    expect(r.citations).toHaveLength(2);
    expect(r.usage).toEqual([{ llmModel: 'fake-model-001', inputTokens: 1000, outputTokens: 500 }]);
  });

  it('routes direct requests to the addressee without sending the profile name to the model', async () => {
    const { meetingId, segs } = await recorded([
      'Anirudh, please prepare the invoice.',
      'Gaurav, please send the deck.',
    ]);
    const remote = `prt_${newUlid()}`;
    await env.db.inWorkspace(workspaceId, (tx) =>
      tx
        .insertInto('participants')
        .values({
          id: remote,
          workspaceId,
          meetingId,
          displayName: 'Gaurav Sharma',
          isSelf: false,
          source: 'dom',
        })
        .execute(),
    );
    const calls: string[] = [];
    const task = summarizeTask({
      db: env.db,
      llm: llm(
        (self) => ({
          title: 'Launch',
          overview: 'Two tasks',
          topics: [],
          anchored_sections: [],
          decisions: [],
          open_questions: [],
          action_items: ['Prepare the invoice', 'Send the deck'].map((task, i) => ({
            task,
            owner_participant_id: i === 0 ? 'unassigned' : self,
            due_phrase: null,
            due_date: null,
            segment_ids: [segs[i]?.id ?? ''],
          })),
        }),
        calls,
      ),
    });
    await task.handle({ workspaceId, meetingId, reason: 'session_end' }, helpers);
    const self = await env.db.inWorkspace(workspaceId, (tx) =>
      tx
        .selectFrom('participants')
        .select('id')
        .where('meetingId', '=', meetingId)
        .where('isSelf', '=', true)
        .executeTakeFirstOrThrow(),
    );
    expect((await row(meetingId)).items.map((i) => i.ownerParticipantId)).toEqual([
      self.id,
      remote,
    ]);
    expect(calls[0]).not.toContain('Anirudh Bhatia');
  });

  it("recognises the user by their current profile name, not the workspace's first name", async () => {
    const signIn = (displayName: string) =>
      env.db.signInGoogleUser(
        { googleSub: 'pipe', email: 'pipe@example.com', displayName },
        {
          userId: `usr_${newUlid()}`,
          workspaceId: `ws_${newUlid()}`,
          membershipId: `mem_${newUlid()}`,
          settingsId: `set_${newUlid()}`,
        },
      );
    // A later sign-in updates the profile; the workspace keeps the name of the first one.
    await signIn('Ravi Kumar');
    try {
      const { meetingId, segs } = await recorded(['Ravi, please prepare the invoice.']);
      await summarizeTask({
        db: env.db,
        llm: llm(() => ({
          title: 'Invoice',
          overview: 'One task',
          topics: [],
          anchored_sections: [],
          decisions: [],
          open_questions: [],
          action_items: [
            {
              task: 'Prepare the invoice',
              owner_participant_id: 'unassigned',
              due_phrase: null,
              due_date: null,
              segment_ids: [segs[0]?.id ?? ''],
            },
          ],
        })),
      }).handle({ workspaceId, meetingId, reason: 'session_end' }, helpers);
      const self = await env.db.inWorkspace(workspaceId, (tx) =>
        tx
          .selectFrom('participants')
          .select('id')
          .where('meetingId', '=', meetingId)
          .where('isSelf', '=', true)
          .executeTakeFirstOrThrow(),
      );
      expect((await row(meetingId)).items.map((i) => i.ownerParticipantId)).toEqual([self.id]);
    } finally {
      await signIn('Anirudh Bhatia');
    }
  });

  it('adds a regenerated version as a candidate, leaving the meeting and accepted notes alone', async () => {
    const { meetingId, segs } = await recorded([
      'Standup shuru karte hain.',
      'Kal maine fix kiya.',
    ]);
    const out = (): SummaryOutput => ({
      title: 'Standup',
      overview: 'Updates.',
      anchored_sections: [],
      decisions: [],
      action_items: [],
      open_questions: [],
      topics: [],
    });
    const task = summarizeTask({ db: env.db, llm: llm(out) });
    await task.handle({ workspaceId, meetingId, reason: 'session_end' }, helpers);
    await task.handle(
      { workspaceId, meetingId, reason: 'regenerate', template: 'standup' },
      helpers,
    );
    const r = await row(meetingId);
    expect(r.summaries).toMatchObject([
      { version: 1, accepted: true, template: 'general' },
      { version: 2, accepted: false, template: 'standup' },
    ]);
    expect(r.meeting.status).toBe('ready');
    expect(segs).toHaveLength(2);
  });

  it('carries edited and completed actions to their unique evidence matches on Keep', async () => {
    const { meetingId, segs } = await recorded([
      'I will send the release notes.',
      'I will send a separate deck.',
    ]);
    const output = (
      self: string,
      actions: { task: string; segmentIndex: number; extraCitation?: boolean }[],
    ): SummaryOutput => ({
      title: 'Release',
      overview: 'Release updates.',
      anchored_sections: [],
      decisions: [{ text: 'Send the release notes', segment_ids: [segs[0]?.id ?? ''] }],
      action_items: actions.map(({ task, segmentIndex, extraCitation }) => ({
        task,
        owner_participant_id: self,
        due_date: null,
        due_phrase: null,
        segment_ids: extraCitation
          ? segs.map((segment) => segment.id)
          : [segs[segmentIndex]?.id ?? ''],
      })),
      open_questions: [],
      topics: [],
    });
    await summarizeTask({
      db: env.db,
      llm: llm((self) => output(self, [{ task: 'Send the release notes', segmentIndex: 0 }])),
    }).handle({ workspaceId, meetingId, reason: 'session_end' }, helpers);
    const completedAt = new Date('2026-11-08T00:00:00Z');
    await env.db.inWorkspace(workspaceId, async (tx) => {
      await tx
        .updateTable('summaryItems')
        .set({
          text: 'Send the final release notes',
          ownerParticipantId: null,
          dueDate: '2026-11-09',
          userEdited: true,
          status: 'done',
          completedAt,
        })
        .where('meetingId', '=', meetingId)
        .where('kind', '=', 'action_item')
        .execute();
      await tx
        .updateTable('summaryItems')
        .set({ text: 'Confirm distribution of the final notes', userEdited: true })
        .where('meetingId', '=', meetingId)
        .where('kind', '=', 'decision')
        .execute();
    });
    await summarizeTask({
      db: env.db,
      llm: llm((self) =>
        output(self, [
          { task: 'Send the release notes', segmentIndex: 0 },
          { task: 'Send the final release notes', segmentIndex: 1 },
          { task: 'Send the final release notes', segmentIndex: 0, extraCitation: true },
        ]),
      ),
    }).handle({ workspaceId, meetingId, reason: 'regenerate' }, helpers);
    const candidate = (await row(meetingId)).summaries.find((version) => !version.accepted);
    expect(candidate).toBeDefined();
    const items = await env.db.inWorkspace(workspaceId, async (tx) => {
      const summaryId = candidate?.id ?? '';
      await acceptSummary(tx, meetingId, summaryId);
      const decision = await tx
        .selectFrom('summaryItems')
        .select(['text', 'userEdited', 'status'])
        .where('summaryId', '=', summaryId)
        .where('kind', '=', 'decision')
        .executeTakeFirstOrThrow();
      expect(decision).toEqual({
        text: 'Confirm distribution of the final notes',
        userEdited: true,
        status: null,
      });
      const actions = await tx
        .selectFrom('summaryItems')
        .select([
          'id',
          'status',
          'completedAt',
          'userEdited',
          'text',
          'dueDate',
          'ownerParticipantId',
        ])
        .where('summaryId', '=', summaryId)
        .where('kind', '=', 'action_item')
        .orderBy('order')
        .execute();
      const citations = await tx
        .selectFrom('citations')
        .select('segmentId')
        .where('summaryItemId', '=', actions[2]?.id ?? '')
        .execute();
      expect(citations.map((citation) => citation.segmentId).sort()).toEqual(
        segs.map(({ id }) => id).sort(),
      );
      return actions;
    });
    expect(items).toMatchObject([
      { status: 'open', userEdited: false, text: 'Send the release notes' },
      { status: 'open', userEdited: false, text: 'Send the final release notes' },
      {
        status: 'done',
        completedAt,
        userEdited: true,
        text: 'Send the final release notes',
        ownerParticipantId: null,
        dueDate: '2026-11-09',
      },
    ]);
  });

  it('records a failed regeneration when no model is configured', async () => {
    const { meetingId } = await recorded(['Kuch baat hui.']);
    const task = summarizeTask({ db: env.db, llm: null });
    await task.handle({ workspaceId, meetingId, reason: 'session_end' }, helpers);
    await task.handle({ workspaceId, meetingId, reason: 'regenerate' }, helpers);
    const r = await row(meetingId);
    expect(r.meeting.status).toBe('ready');
    expect(r.summaries).toMatchObject([{ version: 1, status: 'failed', accepted: false }]);
  });

  it('stores surviving items when a note and cited segment disappear during generation', async () => {
    const { meetingId, segs } = await recorded(['Send the release notes.', 'Send them to Asha.']);
    const noteId = `note_${newUlid()}`;
    await env.db.inWorkspace(workspaceId, (tx) =>
      tx
        .insertInto('notes')
        .values({
          id: noteId,
          workspaceId,
          meetingId,
          text: 'Release notes',
          sessionMs: 0,
          marker: null,
        })
        .execute(),
    );
    const provider = llm(() => ({
      title: 'Release',
      overview: 'Release updates.',
      anchored_sections: [
        {
          note_id: noteId,
          details: [{ text: 'Send the release notes', segment_ids: [segs[0]?.id ?? ''] }],
        },
      ],
      decisions: [
        { text: 'Send the release notes to Asha', segment_ids: segs.map(({ id }) => id) },
      ],
      action_items: [],
      open_questions: [],
      topics: [],
    }));
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    try {
      await summarizeTask({
        db: env.db,
        llm: {
          ...provider,
          async generateStructured(request) {
            await env.db.inWorkspace(workspaceId, async (tx) => {
              await tx.deleteFrom('notes').where('id', '=', noteId).execute();
              await tx
                .deleteFrom('transcriptSegments')
                .where('id', '=', segs[1]?.id ?? '')
                .execute();
            });
            return provider.generateStructured(request);
          },
        },
      }).handle({ workspaceId, meetingId, reason: 'session_end' }, helpers);
    } finally {
      spy.mockRestore();
    }
    const r = await row(meetingId);
    expect(r.summaries).toMatchObject([{ status: 'ready', accepted: true }]);
    expect(r.items).toMatchObject([{ kind: 'decision', flagged: true }]);
    expect(r.citations).toEqual([{ segmentId: segs[0]?.id }]);
    // The dropped detail is counted, without its content.
    const stored = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(stored.find((line) => line.message === 'summary.stored')).toMatchObject({
      meetingId,
      droppedAnchorItemCount: 1,
    });
  });

  it('marks the meeting failed (no retry) when the model output stays invalid or is refused', async () => {
    const { meetingId } = await recorded(['Kuch baat hui.']);
    const task = summarizeTask({ db: env.db, llm: llm(() => new LlmRefusedError('SAFETY')) });
    await task.handle({ workspaceId, meetingId, reason: 'session_end' }, helpers);
    const r = await row(meetingId);
    expect(r.meeting.status).toBe('failed');
    expect(r.summaries).toMatchObject([{ status: 'failed', accepted: false }]);
  });

  it('records the tokens of a run whose output stayed invalid (S5-H3)', async () => {
    const { meetingId } = await recorded(['Kuch baat hui.']);
    // Valid JSON that never matches the schema: both attempts are billed, nothing is stored.
    const task = summarizeTask({ db: env.db, llm: llm(() => ({}) as SummaryOutput) });
    await task.handle({ workspaceId, meetingId, reason: 'session_end' }, helpers);
    const r = await row(meetingId);
    expect(r.meeting.status).toBe('failed');
    expect(r.summaries).toMatchObject([{ status: 'failed' }]);
    expect(r.usage).toEqual([
      { llmModel: 'fake-model-001', inputTokens: 2000, outputTokens: 1000 },
    ]);
  });

  it('leaves readable notes alone when the batch re-summary fails or finds no speech', async () => {
    const { meetingId } = await recorded(['Kuch baat hui.']);
    await env.db.inWorkspace(workspaceId, (tx) =>
      tx.updateTable('meetings').set({ status: 'ready' }).where('id', '=', meetingId).execute(),
    );
    const refusing = summarizeTask({ db: env.db, llm: llm(() => new LlmRefusedError('SAFETY')) });
    await refusing.handle({ workspaceId, meetingId, reason: 'batch' }, helpers);
    expect((await row(meetingId)).meeting).toMatchObject({
      status: 'ready',
      processingStep: 'done',
    });
    const silent = await recorded([]);
    await env.db.inWorkspace(workspaceId, (tx) =>
      tx
        .updateTable('meetings')
        .set({ status: 'ready' })
        .where('id', '=', silent.meetingId)
        .execute(),
    );
    await summarizeTask({ db: env.db, llm: null }).handle(
      { workspaceId, meetingId: silent.meetingId, reason: 'batch' },
      helpers,
    );
    expect((await row(silent.meetingId)).meeting.status).toBe('ready');
  });

  it('turns a rewrite after a failed first run into the notes', async () => {
    const { meetingId, segs } = await recorded([
      'Decision: release Friday tak.',
      'Main notes bhejunga.',
    ]);
    await summarizeTask({ db: env.db, llm: llm(() => new LlmRefusedError('SAFETY')) }).handle(
      { workspaceId, meetingId, reason: 'session_end' },
      helpers,
    );
    expect((await row(meetingId)).meeting.status).toBe('failed');
    await summarizeTask({
      db: env.db,
      llm: llm(() => ({
        title: 'Release',
        overview: 'Release moves.',
        anchored_sections: [],
        decisions: [{ text: 'Release Friday', segment_ids: [segs[0]?.id ?? ''] }],
        action_items: [],
        open_questions: [],
        topics: [],
      })),
    }).handle({ workspaceId, meetingId, reason: 'regenerate' }, helpers);
    const r = await row(meetingId);
    expect(r.meeting.status).toBe('ready');
    expect(r.summaries.filter((s) => s.accepted)).toHaveLength(1);
  });

  it('lets the queue retry vendor outages', async () => {
    const { meetingId } = await recorded(['Kuch baat hui.']);
    const task = summarizeTask({ db: env.db, llm: llm(() => new LlmHttpError(503)) });
    await expect(
      task.handle({ workspaceId, meetingId, reason: 'session_end' }, helpers),
    ).rejects.toBeInstanceOf(LlmHttpError);
    expect((await row(meetingId)).meeting).toMatchObject({
      status: 'processing',
      processingStep: 'summarizing',
    });
  });

  it('fails visibly when an outage outlasts the last attempt (2026-11-13: stuck forever)', async () => {
    const { meetingId } = await recorded(['Kuch baat hui.']);
    const task = summarizeTask({ db: env.db, llm: llm(() => new LlmHttpError(503)) });
    await task.handle({ workspaceId, meetingId, reason: 'session_end' }, lastAttempt);
    const r = await row(meetingId);
    expect(r.meeting.status).toBe('failed');
    expect(r.summaries.map((x) => x.status)).toEqual(['failed']);
  });

  it('does nothing for a meeting deleted before its job ran', async () => {
    const { meetingId } = await recorded(['Smoke test line.']);
    await env.db.inWorkspace(workspaceId, (tx) =>
      tx
        .updateTable('meetings')
        .set({ deletedAt: new Date() })
        .where('id', '=', meetingId)
        .execute(),
    );
    const calls: string[] = [];
    await summarizeTask({ db: env.db, llm: llm(() => new Error('unused'), calls) }).handle(
      { workspaceId, meetingId, reason: 'session_end' },
      helpers,
    );
    expect(calls).toHaveLength(0);
    expect((await row(meetingId)).summaries).toEqual([]);
  });

  it('marks silent recordings too short, and finishes without notes when no model is set', async () => {
    const silent = await recorded([]);
    const calls: string[] = [];
    await summarizeTask({ db: env.db, llm: llm(() => new Error('unused'), calls) }).handle(
      { workspaceId, meetingId: silent.meetingId, reason: 'session_end' },
      helpers,
    );
    expect((await row(silent.meetingId)).meeting.status).toBe('too_short');
    expect(calls).toHaveLength(0);

    const spoken = await recorded(['Hello sab.']);
    await summarizeTask({ db: env.db, llm: null }).handle(
      { workspaceId, meetingId: spoken.meetingId, reason: 'session_end' },
      helpers,
    );
    const r = await row(spoken.meetingId);
    expect(r.meeting.status).toBe('ready');
    expect(r.summaries).toEqual([]);
  });
});
