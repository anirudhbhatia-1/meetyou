/**
 * Meet live captions as a naming and completeness signal (ADR-0015, PRD FR-SPK-04). Captions are
 * never the transcript (AGENTS §2): the recorder sends each settled caption line as
 * `caption.observed` and the worker uses it to name speakers and, behind a flag, to add words the
 * mixed audio track lost. Caption text and names are user content and never logged (AGENTS §7).
 */
import { isSameDisplayName } from '../../account-storage.ts';
import { cleanParticipantName, idFromName } from './metadata.ts';
import { CAPTION_SELECTORS, type SelectorDescriptor } from './selectors.ts';

/**
 * On since 2026-12-09 (Anirudh: fix overlapping speech). The region, speaker and text selectors
 * match a public caption reader that checked them in a live Meet on 2026-12-04; ours are still
 * [Verify] in our own first call. Reading only happens while the user has Meet captions on, and
 * captions only name speakers and add marks: they never replace audio text (ADR-0015). If the
 * selectors miss, nothing is read. Turn off here if a live check shows wrong pairings.
 */
export const MEET_CAPTIONS_ENABLED = true;

/** A caption turn is sent once its text has not changed for this long. */
export const CAPTION_SETTLE_MS = 1_500;
/** How often the captions area is read while captions are on. */
export const CAPTION_POLL_MS = 500;
const MAX_CAPTION_CHARS = 2_000;

export interface CaptionTurn {
  /** Stable while Meet keeps the turn on screen (its element). */
  key: object;
  speaker: string;
  text: string;
}

export interface SettledCaption {
  speaker: string;
  text: string;
  /** When this text first appeared (wall clock, ms). */
  at: number;
}

const first = (root: ParentNode, descriptor: SelectorDescriptor): Element | null => {
  for (const selector of descriptor.selectors) {
    try {
      const found = root.querySelector(selector);
      if (found !== null) return found;
    } catch {
      continue;
    }
  }
  return null;
};

const all = (root: ParentNode, descriptor: SelectorDescriptor): Element[] => {
  for (const selector of descriptor.selectors) {
    try {
      const found = [...root.querySelectorAll(selector)];
      if (found.length > 0) return found;
    } catch {
      continue;
    }
  }
  return [];
};

const clean = (value: string | null | undefined): string =>
  (value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_CAPTION_CHARS);

/** The caption turns Meet shows now, oldest first; empty when captions are off. */
export function readCaptionTurns(container: ParentNode): CaptionTurn[] {
  const region = first(container, CAPTION_SELECTORS.region);
  if (region === null) return [];
  const turns: CaptionTurn[] = [];
  for (const line of all(region, CAPTION_SELECTORS.line)) {
    const speaker = clean(first(line, CAPTION_SELECTORS.speaker)?.textContent);
    const text = clean(first(line, CAPTION_SELECTORS.text)?.textContent);
    if (speaker !== '' && text !== '') turns.push({ key: line, speaker, text });
  }
  return turns;
}

/**
 * Turns successive readings of the captions area into settled lines. Meet grows a turn's text as
 * the person talks and rewrites its last words; a line is sent once it stops changing. If a turn
 * keeps growing after it was sent, only the new words are sent next time.
 */
export class CaptionTracker {
  readonly #seen = new WeakMap<
    object,
    { text: string; changedAt: number; firstAt: number; sentChars: number; speaker: string }
  >();
  readonly #live = new Set<object>();
  readonly #settleMs: number;

  constructor(settleMs = CAPTION_SETTLE_MS) {
    this.#settleMs = settleMs;
  }

  /** One reading at `now`; returns the lines that settled. */
  update(turns: readonly CaptionTurn[], now: number): SettledCaption[] {
    const current = new Set<object>();
    for (const turn of turns) {
      current.add(turn.key);
      const state = this.#seen.get(turn.key);
      if (state === undefined) {
        this.#seen.set(turn.key, {
          text: turn.text,
          changedAt: now,
          firstAt: now,
          sentChars: 0,
          speaker: turn.speaker,
        });
      } else if (state.text !== turn.text) {
        state.text = turn.text;
        state.changedAt = now;
        // Words after what was already sent start where the change began.
        if (state.sentChars > 0 && turn.text.length > state.sentChars) state.firstAt = now;
      }
    }
    // A turn that scrolled away is settled whatever its age.
    const gone = [...this.#live].filter((key) => !current.has(key));
    this.#live.clear();
    for (const key of current) this.#live.add(key);

    const out: SettledCaption[] = [];
    const settle = (key: object, force: boolean) => {
      const state = this.#seen.get(key);
      if (state === undefined) return;
      if (!force && now - state.changedAt < this.#settleMs) return;
      const fresh =
        state.sentChars > 0 && state.text.length > state.sentChars
          ? state.text.slice(state.sentChars).trim()
          : state.sentChars === 0
            ? state.text
            : '';
      if (fresh === '') return;
      out.push({ speaker: state.speaker, text: fresh, at: state.firstAt });
      state.sentChars = state.text.length;
    };
    for (const key of gone) settle(key, true);
    for (const key of current) settle(key, false);
    return out;
  }
}

export interface CaptionRosterEntry {
  readonly participantId: string;
  readonly displayName?: string;
  readonly isSelf: boolean;
}

export interface ResolvedCaptionSpeaker {
  /** Meet or hash ID, `null` for the user (skip: `me` lane), or `undefined` when ambiguous. */
  readonly participantId: string | null | undefined;
  /** Non-null when this speaker was absent from the tile roster and should join once. */
  readonly rosterEntry: { readonly participantId: string; readonly displayName: string } | null;
}

/**
 * Resolves a Meet caption speaker label against the current roster, trimming status suffixes like
 * "(You)" and "(Presenting)" so self captions stay out of remote attribution and presenters still
 * match their participant row.
 */
export function resolveCaptionSpeaker(
  speaker: string,
  roster: readonly CaptionRosterEntry[],
  selfDisplayName?: string | null,
): ResolvedCaptionSpeaker {
  const cleaned = cleanParticipantName(speaker, { tileLabel: true });
  const rawNormalized = speaker.replace(/\s+/g, ' ').trim();
  const displayName = cleaned?.name ?? rawNormalized;
  const normalizedName = displayName.toLowerCase();
  if (normalizedName === '' || normalizedName === 'you' || cleaned?.isSelf === true) {
    return { participantId: null, rosterEntry: null };
  }
  const matches = roster.filter(
    (entry) => entry.displayName?.replace(/\s+/g, ' ').trim().toLowerCase() === normalizedName,
  );
  if (matches.some((entry) => entry.isSelf)) {
    return { participantId: null, rosterEntry: null };
  }
  if (matches.length === 1) {
    return { participantId: matches[0]?.participantId, rosterEntry: null };
  }
  if (matches.length > 1) {
    return { participantId: undefined, rosterEntry: null };
  }
  if (selfDisplayName != null && isSameDisplayName(displayName, selfDisplayName)) {
    return { participantId: null, rosterEntry: null };
  }
  if (cleaned === null) {
    return { participantId: undefined, rosterEntry: null };
  }
  const participantId = idFromName(cleaned.name);
  return {
    participantId,
    rosterEntry: { participantId, displayName: cleaned.name },
  };
}

/** Reads the captions area every `CAPTION_POLL_MS` and reports settled lines. */
export function observeCaptions(
  container: Document,
  onLine: (line: SettledCaption) => void,
  pollMs = CAPTION_POLL_MS,
): () => void {
  const tracker = new CaptionTracker();
  const timer = setInterval(() => {
    for (const line of tracker.update(readCaptionTurns(container), Date.now())) onLine(line);
  }, pollMs);
  return () => clearInterval(timer);
}
