import { z } from 'zod';

import { ACCOUNT_KEY, parseAccount } from './account-storage.ts';
import { ApiError, recoverSession, apiSessionSource } from './api-client.ts';
import { API_URL } from './build-config.ts';
import { parseAccessTokenReply } from './messages.ts';
import { replayAudio } from './offscreen/audio-replay.ts';
import { audioSessionIds, deleteSessionAudio, openMinutesDb } from './offscreen/idb.ts';

export const RECOVERY_PREFIX = 'minutes.audioRecovery';
const Entry = z.object({
  sessionId: z.string().min(1),
  startedAt: z.number().nonnegative(),
  codec: z.enum(['opus', 'pcm16']),
  owner: z.string().min(1),
  ready: z.boolean(),
});
type Entry = z.infer<typeof Entry>;

// One bad entry must not block every later checkpoint: keep the valid ones, and the next
// update() writes the cleaned list back.
function parseEntries(value: unknown): Entry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const parsed = Entry.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

async function read() {
  const items = await chrome.storage.local.get([RECOVERY_PREFIX, ACCOUNT_KEY]);
  const entries = parseEntries(items[RECOVERY_PREFIX]);
  return { entries, owner: parseAccount(items)?.email };
}

// Worker and panel can update different sessions concurrently. Never hold this lock during upload.
async function update(change: (entries: Entry[]) => Entry[]) {
  await navigator.locks.request(RECOVERY_PREFIX, async () => {
    const { entries } = await read();
    const next = change(entries);
    if (next !== entries) await chrome.storage.local.set({ [RECOVERY_PREFIX]: next });
  });
}

export async function rememberAudio(entry: Omit<Entry, 'ready'>) {
  await update((entries) => [...entries, { ...entry, ready: false }]);
}

export async function hasAudioCheckpoint(sessionId: string) {
  const { entries } = await read();
  return entries.some((entry) => entry.sessionId === sessionId);
}

export async function forgetAudio(sessionId: string) {
  await update((entries) => entries.filter((entry) => entry.sessionId !== sessionId));
}

// A worker restart can leave a recorder alive. Offer all sessions only after its document is gone.
export async function offerInterruptedAudio({
  sessionId,
  excludeSessionId,
}: { sessionId?: string; excludeSessionId?: string } = {}) {
  await update((entries) => {
    const interrupted = (entry: Entry) =>
      !entry.ready &&
      (sessionId === undefined || entry.sessionId === sessionId) &&
      entry.sessionId !== excludeSessionId;
    if (!entries.some(interrupted)) return entries;
    return entries.map((entry) => (interrupted(entry) ? { ...entry, ready: true } : entry));
  });
}

export async function listRecoveries() {
  const { entries, owner } = await read();
  return entries
    .filter((entry) => entry.ready && entry.owner === owner)
    .map(({ sessionId, startedAt }) => ({ sessionId, startedAt }));
}

/**
 * Removes local audio nobody can act on: checkpoints older than `cutoffMs` (any account, so another
 * user's audio does not stay on a shared computer) with their frames, and frames of sessions with
 * no checkpoint at all. The caller guarantees that no recorder is active or draining. A session
 * the panel is replaying holds its lock and is skipped until a later run.
 */
export async function pruneLocalAudio(db: IDBDatabase, cutoffMs: number): Promise<number> {
  const { entries } = await read();
  const live = new Set(entries.filter((e) => e.startedAt >= cutoffMs).map((e) => e.sessionId));
  const expired = new Set(entries.map((e) => e.sessionId).filter((id) => !live.has(id)));
  const unclaimed = (await audioSessionIds(db)).filter((id) => !live.has(id) && !expired.has(id));
  let removed = 0;
  for (const sessionId of [...expired, ...unclaimed]) {
    const done = await navigator.locks.request(
      RECOVERY_PREFIX + sessionId,
      { ifAvailable: true },
      async (lock) => {
        if (!lock) return false;
        await deleteSessionAudio(db, sessionId);
        if (expired.has(sessionId)) await forgetAudio(sessionId);
        return true;
      },
    );
    if (done) removed += 1;
  }
  return removed;
}

async function accessToken() {
  const { token } = parseAccessTokenReply(
    await chrome.runtime.sendMessage({ target: 'background', type: 'auth.token' }),
  );
  if (!token) throw new Error('Sign in to recover audio');
  return token;
}

type Result = 'recovered' | 'discarded' | 'ended' | 'retry';

export async function resolveRecovery(
  sessionId: string,
  action: 'recover' | 'discard',
): Promise<Result> {
  // Multiple Meet tabs can have their own panel. Closing one releases its lock for a later retry.
  return navigator.locks.request(
    RECOVERY_PREFIX + sessionId,
    { ifAvailable: true },
    async (lock): Promise<Result> => {
      if (!lock) return 'retry';
      const { entries, owner } = await read();
      const entry = entries.find(
        (item) => item.sessionId === sessionId && item.ready && item.owner === owner,
      );
      if (!entry) return 'retry';
      const db = await openMinutesDb();
      try {
        if (action === 'recover') {
          const session = await recoverSession(API_URL, await accessToken(), sessionId);
          const source = apiSessionSource(API_URL, { ...session, sessionId }, accessToken);
          const ok = await replayAudio(db, {
            sessionId,
            codec: entry.codec,
            streamUrl: session.streamUrl,
            getToken: () => source.token(sessionId),
          });
          if (!ok) return 'retry';
        }
        await deleteSessionAudio(db, sessionId);
        await forgetAudio(sessionId);
        return action === 'recover' ? 'recovered' : 'discarded';
      } catch (error) {
        if (error instanceof ApiError && error.status === 410) return 'ended';
        return 'retry';
      } finally {
        db.close();
      }
    },
  );
}
