import {
  ActionItemList,
  AskQuestionResponse,
  PatchSettingsRequest,
  GlossaryResponse,
  Meeting,
  MeetingList,
  MeetingProgress,
  MeetingQuestionsResponse,
  MeetingSummaryResponse,
  MeResponse,
  SearchResponse,
  Segment,
  SummaryItem,
  type SummaryVersion,
  UserSettings,
  VideoPlaybackResponse,
  ExportListResponse,
  ExportResponse,
  AudioSpans,
  ConsentLogResponse,
  RenameSpeakerResponse,
  Folder,
  FolderListResponse,
  CALENDAR_CALLBACK_PATH,
  CALENDAR_SCOPE,
  CalendarStatus,
  ErrorBody,
  EventNotes,
  UpcomingResponse,
} from '@meetyou/contracts';

import { startCalendarConnect } from './auth.ts';

import type { WebAuth } from './auth.ts';
import {
  SummaryConflictError,
  type FolderSaveResult,
  type LibraryApi,
  type MeetingFilter,
  type MeetingSummary,
} from './types.ts';

/** POST/PATCH folder answers mapped to the sheet's errors (DESIGN §11.1). */
async function folderResult(res: Response): Promise<FolderSaveResult> {
  if (res.ok) return { ok: true, folder: Folder.parse(await res.json()) };
  if (res.status === 409) return { ok: false, error: 'exists' };
  if (res.status === 422) return { ok: false, error: 'too_many' };
  if (res.status === 400) return { ok: false, error: 'invalid' };
  return { ok: false, error: 'failed' };
}

const SETTLED = new Set(['ready', 'updated', 'failed', 'too_short']);

/** A stored summary version as the Notes tab reads it (DESIGN §12.4). */
function toMeetingSummary(body: MeetingSummaryResponse): MeetingSummary | null {
  const v: SummaryVersion | null = body.current;
  if (v === null) return null;
  const of = (kind: SummaryItem['kind']) => v.items.filter((i) => i.kind === kind);
  const topics = of('topic');
  const sections: MeetingSummary['sections'] = body.notes.map((note) => ({
    note,
    items: v.items.filter((i) => i.kind === 'anchor_detail' && i.anchorNoteId === note.id),
  }));
  // Formal minutes already present these topics as their agenda.
  if (v.template !== 'minutes' && topics.length > 0) sections.push({ note: null, items: topics });
  return {
    summaryId: v.id,
    version: v.version,
    template: v.template,
    candidate:
      body.candidate === null
        ? null
        : { version: body.candidate.version, template: body.candidate.template },
    overview: v.overview,
    sections,
    decisions: of('decision'),
    questions: of('question'),
    actionItems: of('action_item'),
    topics: topics.map((i) => i.text),
    ...(v.language === 'english' || v.language === 'hindi' || v.language === 'hinglish'
      ? { language: v.language }
      : {}),
  };
}

/** The notes conflicts the page handles itself (DESIGN §12.2, §14); any other 409 is an error. */
async function summaryConflict(res: Response): Promise<SummaryConflictError | null> {
  if (res.status !== 409) return null;
  const body = ErrorBody.safeParse(await res.json().catch(() => null));
  const code = body.success ? body.data.error.code : null;
  return code === 'pending_summary' || code === 'stale_summary'
    ? new SummaryConflictError(code)
    : null;
}

/**
 * The library API over HTTP (S4-14, ARCHITECTURE §12.1). Paths are same-origin: the web server
 * proxies `/v1` to the API. Responses are validated with the shared contracts (§12.2).
 */
/** DESIGN §11.3: meetings load 50 at a time. */
const PAGE = 50;

export function createHttpApi(
  auth: WebAuth,
  options: { googleClientId?: string } = {},
): LibraryApi {
  const get = async (path: string): Promise<unknown> => {
    const res = await auth.authorized(path, { headers: { accept: 'application/json' } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GET ${path} failed (${res.status})`);
    return res.json();
  };

  return {
    async me() {
      const me = MeResponse.parse(await get('/v1/me'));
      const firstName = me.displayName.split(/\s+/)[0] ?? me.displayName;
      return { firstName, name: me.displayName, email: me.email };
    },

    async getSettings() {
      return UserSettings.parse(await get('/v1/settings'));
    },

    async patchSettings(patch) {
      const res = await auth.authorized('/v1/settings', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(PatchSettingsRequest.parse(patch)),
      });
      if (!res.ok) throw new Error(`settings not saved (${res.status})`);
      return UserSettings.parse(await res.json());
    },

    async listMeetings(filter: MeetingFilter, count = PAGE) {
      const q = filter.query.trim().slice(0, 200);
      const folder =
        filter.folder === undefined || filter.folder === 'all' ? undefined : filter.folder;
      const listQuery = (cursor: string | null, limit: number) => {
        const query = new URLSearchParams({ limit: String(limit) });
        if (filter.template !== 'all') query.set('template', filter.template);
        if (folder !== undefined) query.set('folder', folder);
        if (q !== '') query.set('q', q);
        if (cursor !== null) query.set('cursor', cursor);
        return `/v1/meetings?${query.toString()}`;
      };
      if (q === '') {
        const items: Meeting[] = [];
        let cursor: string | null = null;
        do {
          const page = MeetingList.parse(await get(listQuery(cursor, Math.min(100, count))));
          items.push(...page.items);
          cursor = page.nextCursor;
        } while (cursor !== null && items.length < count);
        return { meetings: items.slice(0, count), more: items.length > count || cursor !== null };
      }
      // S3-09 content search (transcripts, notes, summaries, titles; best match first) merged with
      // the list's title and people match — two requests, not a scan of the whole library.
      const [found, named] = await Promise.all([
        get(`/v1/search?q=${encodeURIComponent(q)}&limit=50`).then((b) => SearchResponse.parse(b)),
        get(listQuery(null, 50)).then((b) => MeetingList.parse(b)),
      ]);
      const hitIds = found.results.map((r) => r.meeting.id);
      const hits =
        hitIds.length === 0
          ? []
          : MeetingList.parse(
              await get(
                `/v1/meetings?limit=50&ids=${encodeURIComponent(hitIds.join(','))}` +
                  (filter.template !== 'all' ? `&template=${filter.template}` : '') +
                  (folder !== undefined ? `&folder=${encodeURIComponent(folder)}` : ''),
              ),
            ).items;
      // Content hits in rank order, then title/people matches not already listed.
      const byId = new Map(hits.map((m) => [m.id, m]));
      const seen = new Set<string>();
      const meetings: Meeting[] = [];
      for (const m of [
        ...hitIds.map((id) => byId.get(id)).filter((m) => m !== undefined),
        ...named.items,
      ]) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        meetings.push(m);
      }
      return { meetings, more: false };
    },

    async renameMeeting(id, title) {
      const res = await auth.authorized(`/v1/meetings/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      if (!res.ok) throw new Error(`rename failed (${res.status})`);
    },

    async getCalendar() {
      return CalendarStatus.parse(await get('/v1/calendar'));
    },

    async startCalendarConnect(loginHint) {
      if (options.googleClientId === undefined) throw new Error('no Google client configured');
      await startCalendarConnect(options.googleClientId, {
        scope: CALENDAR_SCOPE,
        callbackPath: CALENDAR_CALLBACK_PATH,
        ...(loginHint !== undefined ? { loginHint } : {}),
      });
    },

    async connectCalendar(payload) {
      const res = await auth.authorized('/v1/calendar/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) return { ok: true, calendar: CalendarStatus.parse(await res.json()) };
      return { ok: false, error: res.status === 403 ? 'denied' : 'failed' };
    },

    async disconnectCalendar() {
      const res = await auth.authorized('/v1/calendar', { method: 'DELETE' });
      if (!res.ok) throw new Error(`calendar disconnect failed (${res.status})`);
    },

    async upcoming(from, to) {
      const q = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
      return UpcomingResponse.parse(await get(`/v1/calendar/upcoming?${q.toString()}`));
    },

    async getEventNotes(eventId) {
      const body = await get(`/v1/calendar/events/${encodeURIComponent(eventId)}/notes`);
      return body === null ? [] : EventNotes.parse(body).notes;
    },

    async saveEventNotes(eventId, notes) {
      const res = await auth.authorized(
        `/v1/calendar/events/${encodeURIComponent(eventId)}/notes`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ notes }),
        },
      );
      if (!res.ok) throw new Error(`notes not saved (${res.status})`);
    },

    async listFolders() {
      return FolderListResponse.parse(await get('/v1/folders')).folders;
    },

    async createFolder(name) {
      const res = await auth.authorized('/v1/folders', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      return folderResult(res);
    },

    async renameFolder(id, name) {
      const res = await auth.authorized(`/v1/folders/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      return folderResult(res);
    },

    async deleteFolder(id) {
      const res = await auth.authorized(`/v1/folders/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error(`folder delete failed (${res.status})`);
    },

    async moveMeeting(id, folderId) {
      const res = await auth.authorized(`/v1/meetings/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ folderId }),
      });
      if (!res.ok) throw new Error(`move failed (${res.status})`);
    },

    async dismissFolderSuggestion(id) {
      const res = await auth.authorized(
        `/v1/meetings/${encodeURIComponent(id)}/folder-suggestion:dismiss`,
        { method: 'POST' },
      );
      if (!res.ok) throw new Error(`dismiss failed (${res.status})`);
    },

    async editSummaryItem(id, patch) {
      const res = await auth.authorized(`/v1/summary-items/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok)
        throw (await summaryConflict(res)) ?? new Error(`item update failed (${res.status})`);
      return SummaryItem.parse(await res.json());
    },

    async sendEvents(events) {
      const res = await auth.authorized('/v1/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client: 'web', events }),
      });
      if (res.status !== 202 && res.status !== 204)
        throw new Error(`events failed (${res.status})`);
    },

    async sendItemFeedback(itemId, useful) {
      const res = await auth.authorized('/v1/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          targetType: 'summary_item',
          targetId: itemId,
          rating: useful ? 1 : -1,
        }),
      });
      if (res.status !== 201) throw new Error(`feedback failed (${res.status})`);
    },

    async renameSpeaker(meetingId, clusterId, to) {
      const res = await auth.authorized(
        `/v1/meetings/${encodeURIComponent(meetingId)}/speakers/${encodeURIComponent(clusterId)}`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(to),
        },
      );
      if (!res.ok) throw new Error(`speaker rename failed (${res.status})`);
      return RenameSpeakerResponse.parse(await res.json());
    },

    async getAudio(meetingId, lane) {
      const res = await auth.authorized(
        `/v1/meetings/${encodeURIComponent(meetingId)}/audio?lane=${lane}`,
      );
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`audio failed (${res.status})`);
      const header = res.headers.get('x-audio-spans') ?? '';
      const json = atob(header.replace(/-/g, '+').replace(/_/g, '/'));
      const spans = AudioSpans.parse(JSON.parse(json));
      return { url: URL.createObjectURL(await res.blob()), spans };
    },

    async getConsentLog(meetingId) {
      const body = await get(`/v1/meetings/${encodeURIComponent(meetingId)}/consent-log`);
      return body === null ? [] : ConsentLogResponse.parse(body).entries;
    },

    async getMeeting(id) {
      const body = await get(`/v1/meetings/${encodeURIComponent(id)}`);
      return body === null ? null : Meeting.parse(body);
    },

    async getSummary(id) {
      const body = await get(`/v1/meetings/${encodeURIComponent(id)}/summary`);
      return body === null ? null : toMeetingSummary(MeetingSummaryResponse.parse(body));
    },

    async getSegments(id) {
      const body = await get(`/v1/meetings/${encodeURIComponent(id)}/segments`);
      if (body === null) return [];
      const items = (body as { items?: unknown[] }).items ?? [];
      // The API sends unset optional fields as null; the contract models them as absent.
      return items.map((raw) => Segment.parse(withoutNulls(raw)));
    },

    async getParticipants(id) {
      const body = await get(`/v1/meetings/${encodeURIComponent(id)}/summary`);
      return body === null ? [] : MeetingSummaryResponse.parse(body).participants;
    },

    async listActionItems(status, owner) {
      // Every page: the sidebar count and the page lost items past the first 100 (2026-11-09 audit).
      const rows: ActionItemList['items'] = [];
      let cursor: string | null = null;
      do {
        const query = new URLSearchParams({ status, limit: '100' });
        if (owner !== undefined) query.set('owner', owner);
        if (cursor !== null) query.set('cursor', cursor);
        const page = ActionItemList.parse(await get(`/v1/action-items?${query.toString()}`));
        rows.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor !== null && rows.length < 2_000);
      const list = { items: rows };
      return list.items.map(({ meetingId, meetingTitle, ownerName, ownerIsSelf, ...item }) => ({
        item: {
          id: item.id,
          kind: item.kind,
          text: item.text,
          anchorNoteId: item.anchorNoteId,
          ownerParticipantId: item.ownerParticipantId,
          dueDate: item.dueDate,
          duePhrase: item.duePhrase,
          status: item.status,
          segmentIds: item.segmentIds,
          userEdited: item.userEdited,
          flagged: item.flagged,
        },
        meetingId,
        meetingTitle,
        ownerName,
        ownedBySelf: ownerIsSelf,
      }));
    },

    async setActionItemStatus(id, status) {
      const res = await auth.authorized(`/v1/summary-items/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) {
        throw (
          (await summaryConflict(res)) ?? new Error(`action item update failed (${res.status})`)
        );
      }
    },

    async regenerateSummary(meetingId, template) {
      const res = await auth.authorized(
        `/v1/meetings/${encodeURIComponent(meetingId)}/summary:regenerate`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ template }),
        },
      );
      if (res.status !== 202) {
        throw (await summaryConflict(res)) ?? new Error(`regenerate failed (${res.status})`);
      }
    },

    async keepSummary(meetingId, version) {
      const res = await auth.authorized(
        `/v1/meetings/${encodeURIComponent(meetingId)}/summary:keep`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ version }),
        },
      );
      if (res.status !== 204) throw new Error(`keep failed (${res.status})`);
    },

    async discardSummary(meetingId, version) {
      const res = await auth.authorized(
        `/v1/meetings/${encodeURIComponent(meetingId)}/summary:discard`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ version }),
        },
      );
      if (res.status !== 204) throw new Error(`go back failed (${res.status})`);
    },

    async sendFeedback(summaryId, useful, comment) {
      const res = await auth.authorized('/v1/feedback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          targetType: 'summary',
          targetId: summaryId,
          rating: useful ? 1 : -1,
          ...(comment !== undefined && comment.trim() !== '' ? { comment } : {}),
        }),
      });
      if (res.status !== 201) throw new Error(`feedback failed (${res.status})`);
    },

    watchProgress(meetingId, onProgress) {
      // Server-sent events over fetch (EventSource cannot send the access token). The API ends
      // each stream before Cloud Run's 60 s timeout; this reconnects until the meeting settles.
      const controller = new AbortController();
      let stopped = false;
      const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
      void (async () => {
        while (!stopped) {
          try {
            const res = await auth.authorized(
              `/v1/meetings/${encodeURIComponent(meetingId)}/events`,
              { headers: { accept: 'text/event-stream' }, signal: controller.signal },
            );
            if (!res.ok || res.body === null) {
              await pause(5_000);
              continue;
            }
            const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
            let buffer = '';
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              buffer += value;
              let end;
              while ((end = buffer.indexOf('\n\n')) >= 0) {
                const data = buffer
                  .slice(0, end)
                  .split('\n')
                  .find((line) => line.startsWith('data: '));
                buffer = buffer.slice(end + 2);
                if (data === undefined) continue;
                const progress = MeetingProgress.safeParse(JSON.parse(data.slice(6)));
                if (!progress.success) continue;
                onProgress(progress.data);
                if (SETTLED.has(progress.data.status)) stopped = true;
              }
            }
          } catch {
            if (stopped) return;
            await pause(3_000);
          }
        }
      })();
      return () => {
        stopped = true;
        controller.abort();
      };
    },

    async getVideo(meetingId, options) {
      const query = options?.download === true ? '?download=1' : '';
      const body = await get(`/v1/meetings/${encodeURIComponent(meetingId)}/video${query}`);
      return body === null ? null : VideoPlaybackResponse.parse(body);
    },

    async listQuestions(meetingId) {
      const body = await get(`/v1/meetings/${encodeURIComponent(meetingId)}/questions`);
      return body === null ? null : MeetingQuestionsResponse.parse(body);
    },

    async askQuestion(meetingId, question) {
      const res = await auth.authorized(`/v1/meetings/${encodeURIComponent(meetingId)}/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        // The browser's time zone, so start and end times are answered in local time.
        body: JSON.stringify({
          question,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      });
      if (res.ok) return { ok: true, ...AskQuestionResponse.parse(await res.json()) };
      if (res.status === 429) return { ok: false, error: 'rate_limited' };
      if (res.status === 409) return { ok: false, error: 'no_transcript' };
      if (res.status === 503) return { ok: false, error: 'unavailable' };
      return { ok: false, error: 'failed' };
    },

    async getGlossary() {
      return GlossaryResponse.parse(await get('/v1/glossary'));
    },

    async saveGlossary(terms) {
      const res = await auth.authorized('/v1/glossary', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ terms }),
      });
      if (res.ok) return { ok: true, terms: GlossaryResponse.parse(await res.json()).terms };
      if (res.status === 422) return { ok: false, error: 'too_long' };
      return { ok: false, error: res.status === 400 ? 'invalid' : 'failed' };
    },

    async startExport() {
      const res = await auth.authorized('/v1/exports', { method: 'POST' });
      if (res.status !== 202) throw new Error(`export failed (${res.status})`);
      return ExportResponse.parse(await res.json()).export;
    },

    async latestExport() {
      return ExportListResponse.parse(await get('/v1/exports')).latest;
    },

    async getExport(id) {
      const body = await get(`/v1/exports/${encodeURIComponent(id)}`);
      return body === null ? null : ExportResponse.parse(body).export;
    },

    signOut: () => auth.signOut(),

    async deleteMeeting(id) {
      const res = await auth.authorized(`/v1/meetings/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error(`meeting delete failed (${res.status})`);
    },

    async restoreMeeting(id) {
      const res = await auth.authorized(`/v1/meetings/${encodeURIComponent(id)}:restore`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error(`meeting restore failed (${res.status})`);
    },

    async deleteAccount() {
      // The web header lets the API clear the refresh cookie with the account.
      const res = await auth.authorized('/v1/account:delete', {
        method: 'POST',
        headers: { 'x-minutes-client': 'web' },
      });
      if (res.status !== 202) throw new Error(`account delete failed (${res.status})`);
    },
  };
}

function withoutNulls(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null));
}
