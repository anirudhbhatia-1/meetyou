import { ASK_LIMITS, DEFAULT_USER_SETTINGS, MAX_FOLDERS, type Meeting } from '@meetyou/contracts';

import {
  calendarEvents,
  folders,
  ME,
  meetings,
  participants,
  segments,
  summaries,
} from './fixtures.ts';
import {
  SummaryConflictError,
  type ActionItemRow,
  type ExportView,
  type FolderSaveResult,
  type LibraryApi,
  type MeetingFilter,
  type MeetingQuestion,
  type MeetingSummary,
  type UserSettings,
} from './types.ts';

/**
 * In-memory API for building the UI before the real endpoints exist (S4-01; "mocks over waiting",
 * IMPLEMENTATION_PLAN §2). Same shapes as `shared/contracts`. `http.ts` is the real client.
 */
export function createMockApi(options: { latencyMs?: number } = {}): LibraryApi {
  const latency = options.latencyMs ?? 250;
  const wait = <T>(value: T): Promise<T> =>
    new Promise((resolve) => setTimeout(() => resolve(structuredClone(value)), latency));

  /** Soft-deleted in this session (undo brings them back). */
  const deleted = new Set<string>();
  const glossary: string[] = ['Razorpay', 'Sameer'];
  const settings: UserSettings = { ...DEFAULT_USER_SETTINGS, consentAcknowledgedAt: null };
  let exportRun: ExportView | null = null;
  const mockExport = (createdAt: string, ready: boolean): ExportView => ({
    id: 'exp_mock',
    status: ready ? 'ready' : 'preparing',
    createdAt,
    readyAt: ready ? new Date().toISOString() : null,
    expiresAt: ready ? new Date(Date.now() + 24 * 3600_000).toISOString() : null,
    sizeBytes: ready ? 48_213 : null,
    meetingCount: ready ? meetings.length : null,
    // An empty zip.
    downloadUrl: ready ? 'data:application/zip;base64,UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==' : null,
  });
  /** Regenerated versions waiting for Keep / Go back (DESIGN §12.2). */
  const candidates = new Map<string, MeetingSummary>();
  /** Asked in this session, per meeting (DESIGN §12.7). */
  const asked = new Map<string, MeetingQuestion[]>();
  const usage = () => {
    const all = [...asked.values()].flat();
    const hourAgo = Date.now() - 60 * 60 * 1000;
    return {
      usedLastHour: all.filter((q) => Date.parse(q.createdAt) >= hourAgo).length,
      usedLastDay: all.length,
      perHour: ASK_LIMITS.perHour,
      perDay: ASK_LIMITS.perDay,
    };
  };

  const calendar = { connected: true, syncedAt: new Date().toISOString() };
  const eventNotes = new Map<string, string[]>([['cev_pricing', ['Discount for annual plan']]]);
  const calendarStatus = () =>
    calendar.connected
      ? {
          connected: true,
          accountEmail: ME.email,
          status: 'active' as const,
          lastSyncedAt: calendar.syncedAt,
        }
      : { connected: false, accountEmail: null, status: null, lastSyncedAt: null };
  const folderList = () =>
    [...folders]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((f) => ({
        ...f,
        meetingCount: meetings.filter((m) => m.folderId === f.id && !deleted.has(m.id)).length,
      }));
  const saveFolder = (id: string | null, raw: string): FolderSaveResult => {
    const name = raw.trim();
    if (name.length < 1 || name.length > 60) return { ok: false, error: 'invalid' };
    if (folders.some((f) => f.id !== id && f.name.toLowerCase() === name.toLowerCase())) {
      return { ok: false, error: 'exists' };
    }
    if (id === null) {
      if (folders.length >= MAX_FOLDERS) return { ok: false, error: 'too_many' };
      const folder = { id: `fld_mock_${Date.now()}`, name };
      folders.push(folder);
      return { ok: true, folder: { ...folder, meetingCount: 0 } };
    }
    const folder = folders.find((f) => f.id === id);
    if (folder === undefined) return { ok: false, error: 'failed' };
    folder.name = name;
    return {
      ok: true,
      folder: folderList().find((f) => f.id === id) ?? { ...folder, meetingCount: 0 },
    };
  };

  const matches = (meeting: Meeting, filter: MeetingFilter): boolean => {
    if (deleted.has(meeting.id)) return false;
    if (filter.template !== 'all' && meeting.template !== filter.template) return false;
    if (filter.folder === 'none' && meeting.folderId !== null) return false;
    if (
      filter.folder !== undefined &&
      filter.folder !== 'all' &&
      filter.folder !== 'none' &&
      meeting.folderId !== filter.folder
    ) {
      return false;
    }
    const q = filter.query.trim().toLowerCase();
    if (q === '') return true;
    const haystack = [
      meeting.title,
      ...meeting.participantNames,
      summaries[meeting.id]?.overview ?? '',
      ...(segments[meeting.id] ?? []).map((s) => s.text),
    ]
      .join(' ')
      .toLowerCase();
    return q.split(/\s+/).every((word) => haystack.includes(word));
  };

  const ownerName = (meetingId: string, ownerId: string | null) => {
    if (ownerId === null) return { name: null, self: false };
    const p = participants[meetingId]?.find((x) => x.id === ownerId);
    return {
      name: p?.displayName ?? null,
      self: p?.isSelf ?? false,
    };
  };

  return {
    me: () => wait(ME),
    getSettings: () => wait({ ...settings }),
    patchSettings: (patch) => {
      const { consentAcknowledged, ...rest } = patch;
      Object.assign(settings, rest);
      if (consentAcknowledged === true) settings.consentAcknowledgedAt = new Date().toISOString();
      return wait({ ...settings });
    },
    listMeetings: (filter, count = 50) => {
      const all = meetings
        .filter((m) => !deleted.has(m.id) && matches(m, filter))
        .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
      return wait({ meetings: all.slice(0, count), more: all.length > count });
    },
    renameMeeting: (id, title) => {
      const m = meetings.find((x) => x.id === id);
      if (m !== undefined) m.title = title;
      return wait(undefined);
    },
    getCalendar: () => wait(calendarStatus()),
    startCalendarConnect: () => {
      // No Google in the mock: connecting succeeds at once.
      calendar.connected = true;
      return wait(undefined);
    },
    connectCalendar: () => {
      calendar.connected = true;
      return wait({ ok: true as const, calendar: calendarStatus() });
    },
    disconnectCalendar: () => {
      calendar.connected = false;
      eventNotes.clear();
      return wait(undefined);
    },
    upcoming: (from, to) =>
      wait({
        calendar: calendarStatus(),
        meetings: calendar.connected
          ? calendarEvents
              .filter(
                (e) =>
                  Date.parse(e.endsAt) > from.getTime() && Date.parse(e.startsAt) < to.getTime(),
              )
              .map((e) => ({ ...e, noteCount: eventNotes.get(e.id)?.length ?? 0 }))
          : [],
      }),
    getEventNotes: (id) => wait(eventNotes.get(id) ?? []),
    saveEventNotes: (id, notes) => {
      eventNotes.set(id, notes);
      return wait(undefined);
    },
    listFolders: () => wait(folderList()),
    createFolder: (name) => wait(saveFolder(null, name)),
    renameFolder: (id, name) => wait(saveFolder(id, name)),
    deleteFolder: (id) => {
      const i = folders.findIndex((f) => f.id === id);
      if (i >= 0) folders.splice(i, 1);
      for (const m of meetings) {
        if (m.folderId === id) m.folderId = null;
        if (m.suggestedFolderId === id) m.suggestedFolderId = null;
      }
      return wait(undefined);
    },
    moveMeeting: (id, folderId) => {
      const m = meetings.find((x) => x.id === id);
      if (m !== undefined) {
        m.folderId = folderId;
        m.suggestedFolderId = null;
      }
      return wait(undefined);
    },
    dismissFolderSuggestion: (id) => {
      const m = meetings.find((x) => x.id === id);
      if (m !== undefined) m.suggestedFolderId = null;
      return wait(undefined);
    },
    editSummaryItem: (id, patch) => {
      const item = Object.values(summaries)
        .flatMap((s) => [
          ...s.sections.flatMap((x) => x.items),
          ...s.decisions,
          ...s.questions,
          ...s.actionItems,
        ])
        .find((i) => i.id === id);
      if (item === undefined) return Promise.reject(new Error('no such item'));
      Object.assign(item, patch, { userEdited: true });
      return wait({ ...item });
    },
    sendItemFeedback: () => wait(undefined),
    sendEvents: () => Promise.resolve(),
    renameSpeaker: (meetingId, clusterId, to) => {
      const list = participants[meetingId] ?? [];
      let person = 'participantId' in to ? list.find((p) => p.id === to.participantId) : undefined;
      if (person === undefined) {
        const name = 'name' in to ? to.name : 'Speaker';
        person = { id: `prt_mock_${list.length + 1}`, displayName: name, isSelf: false };
        list.push(person);
        participants[meetingId] = list;
      }
      for (const s of segments[meetingId] ?? []) {
        if (s.speakerClusterId === clusterId) s.speakerName = person.displayName;
      }
      return wait({ participantId: person.id, displayName: person.displayName });
    },
    // The mock has no recordings: playback shows its "not available" state.
    getAudio: () => wait(null),
    getConsentLog: (meetingId) =>
      wait([
        {
          id: `con_${meetingId}`,
          mode: 'one_click' as const,
          outcome: 'posted' as const,
          noticeText:
            "Hi all — I'm using Zeno to record this call (audio and screen) and take notes. Batayein agar aap comfortable nahi hain.",
          sentAt: meetings.find((m) => m.id === meetingId)?.startedAt ?? null,
          createdAt:
            meetings.find((m) => m.id === meetingId)?.startedAt ?? new Date().toISOString(),
        },
      ]),
    getMeeting: (id) => wait(deleted.has(id) ? null : (meetings.find((m) => m.id === id) ?? null)),
    getSummary: (id) => wait(summaries[id] ?? null),
    getSegments: (id) => wait(segments[id] ?? []),
    getParticipants: (id) => wait(participants[id] ?? []),
    listActionItems: (status, ownerFilter) => {
      const rows: ActionItemRow[] = [];
      for (const meeting of meetings) {
        if (deleted.has(meeting.id)) continue;
        for (const item of summaries[meeting.id]?.actionItems ?? []) {
          if (status !== 'all' && item.status !== status) continue;
          const owner = ownerName(meeting.id, item.ownerParticipantId);
          if (ownerFilter === 'me' && !owner.self) continue;
          rows.push({
            item,
            meetingId: meeting.id,
            meetingTitle: meeting.title,
            ownerName: owner.name,
            ownedBySelf: owner.self,
          });
        }
      }
      return wait(rows);
    },
    setActionItemStatus: (id, status) => {
      for (const summary of Object.values(summaries)) {
        const item = summary.actionItems.find((i) => i.id === id);
        if (item !== undefined) item.status = status;
      }
      return wait(undefined);
    },
    regenerateSummary: (id, template) => {
      // Mock rule: the "rewrite" is the same notes under another template, ready at once.
      const current = summaries[id];
      // Like the API: one rewrite at a time, until the user keeps it or goes back.
      if (current?.candidate != null) {
        return Promise.reject(new SummaryConflictError('pending_summary'));
      }
      if (current !== undefined) {
        candidates.set(id, {
          ...structuredClone(current),
          template,
          version: (current.version ?? 1) + 1,
        });
        current.candidate = { version: (current.version ?? 1) + 1, template };
      }
      return wait(undefined);
    },
    keepSummary: (id) => {
      const next = candidates.get(id);
      if (next !== undefined) summaries[id] = { ...next, candidate: null };
      // Like the API: the kept template becomes the meeting's.
      const kept = meetings.find((x) => x.id === id);
      if (kept !== undefined && next?.template !== undefined) kept.template = next.template;
      candidates.delete(id);
      return wait(undefined);
    },
    discardSummary: (id) => {
      const current = summaries[id];
      if (current !== undefined) current.candidate = null;
      candidates.delete(id);
      return wait(undefined);
    },
    sendFeedback: () => wait(undefined),
    watchProgress: (id, onProgress) => {
      const m = meetings.find((x) => x.id === id);
      if (m !== undefined) onProgress({ status: m.status, processingStep: m.processingStep });
      return () => undefined;
    },
    getGlossary: () => wait({ terms: [...glossary], maxTerms: 50 }),
    saveGlossary: (terms) => {
      if (terms.length > 50 || terms.some((t) => t.includes(','))) {
        return wait({ ok: false as const, error: 'invalid' as const });
      }
      glossary.splice(0, glossary.length, ...terms);
      return wait({ ok: true as const, terms: [...glossary] });
    },
    listQuestions: (id) => wait({ items: asked.get(id) ?? [], usage: usage() }),
    askQuestion: (id, question) => {
      // Mock rule: a question mentioning a word from the transcript is answered from that line;
      // "poem", "code" or "weather" is off-topic; anything else is not in the meeting.
      if (usage().usedLastHour >= ASK_LIMITS.perHour) {
        return wait({ ok: false as const, error: 'rate_limited' as const });
      }
      const words = question.toLowerCase().match(/[a-z]{5,}/g) ?? [];
      const hit = (segments[id] ?? []).find((s) =>
        words.some((w) => s.text.toLowerCase().includes(w)),
      );
      const offTopic = /poem|code|weather/i.test(question);
      const q: MeetingQuestion = {
        id: `qst_mock_${Date.now()}`,
        question,
        status: offTopic ? 'off_topic' : hit === undefined ? 'not_in_meeting' : 'answered',
        answer: offTopic || hit === undefined ? null : hit.text,
        citations:
          offTopic || hit === undefined ? [] : [{ segmentId: hit.id, startMs: hit.startMs }],
        createdAt: new Date().toISOString(),
      };
      asked.set(id, [...(asked.get(id) ?? []), q]);
      return wait({ ok: true as const, question: q, usage: usage() });
    },
    // Fixtures have no video file to play; the player shows only against the real API.
    getVideo: () => wait(null),
    startExport: () => {
      // The mock "finishes" an export a few seconds after it starts.
      if (exportRun === null || exportRun.status !== 'preparing') {
        const createdAt = new Date().toISOString();
        exportRun = mockExport(createdAt, false);
        const started = exportRun;
        setTimeout(() => {
          if (exportRun === started) exportRun = mockExport(createdAt, true);
        }, 4_000);
      }
      return wait({ ...exportRun });
    },
    latestExport: () => wait(exportRun === null ? null : { ...exportRun }),
    getExport: (id) => wait(exportRun?.id === id ? { ...exportRun } : null),
    signOut: () => wait(undefined),
    deleteAccount: () => wait(undefined),
    deleteMeeting: (id) => {
      deleted.add(id);
      return wait(undefined);
    },
    restoreMeeting: (id) => {
      deleted.delete(id);
      return wait(undefined);
    },
  };
}
