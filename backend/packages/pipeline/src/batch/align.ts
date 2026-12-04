import type { Lane } from '@meetyou/contracts';

/**
 * Pure alignment steps of the batch pass (S3-04, ARCHITECTURE §8.3 and §9.2 steps 7–8): name
 * diarized clusters from Meet's active-speaker signal, map old segment IDs to the new segments so
 * citations survive, and measure whether the transcript changed enough to rewrite the notes.
 */

export interface TimedSegment {
  id: string;
  lane: Lane;
  startMs: number;
  endMs: number;
}

const overlap = (a: { startMs: number; endMs: number }, b: { startMs: number; endMs: number }) =>
  Math.max(0, Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs));

type SpeechRange = Pick<TimedSegment, 'startMs' | 'endMs'> & { text: string };

/** Allow for STT timestamp drift while requiring most of each spoken segment to survive. */
const MIN_SPEECH_COVERAGE = 0.8;

export function coversSpeech(
  previous: readonly SpeechRange[],
  next: readonly SpeechRange[],
): boolean {
  const previousWordCount = words(previous.map((s) => s.text)).length;
  const nextWordCount = words(next.map((s) => s.text)).length;
  if (nextWordCount === 0) return false;
  // Only reject substantial word loss here, since a correction can merge words or remove fillers.
  if (previousWordCount >= 8 && nextWordCount * 2 < previousWordCount) return false;

  const ranges = [...next].sort((a, b) => a.startMs - b.startMs);
  return previous.every((old) => {
    const duration = old.endMs - old.startMs;
    if (duration === 0) {
      return ranges.some((range) => range.startMs <= old.startMs && range.endMs >= old.startMs);
    }
    let coveredMs = 0;
    let coveredThrough = old.startMs;
    for (const range of ranges) {
      if (range.startMs >= old.endMs) break;
      const start = Math.max(coveredThrough, range.startMs);
      const end = Math.min(old.endMs, range.endMs);
      if (start >= end) continue;
      coveredMs += end - start;
      coveredThrough = end;
    }
    return coveredMs >= duration * MIN_SPEECH_COVERAGE;
  });
}

/**
 * Old segment → the new segment of the same lane that overlaps it most (nearest by midpoint when
 * none overlaps). Every old ID with any new segment on its lane gets a target.
 */
export function mapSegmentIds(
  previous: readonly TimedSegment[],
  next: readonly TimedSegment[],
): Map<string, string> {
  const result = new Map<string, string>();
  for (const old of previous) {
    const candidates = next.filter((n) => n.lane === old.lane);
    let best: TimedSegment | undefined;
    let bestOverlap = 0;
    for (const n of candidates) {
      const o = overlap(old, n);
      if (o > bestOverlap) {
        best = n;
        bestOverlap = o;
      }
    }
    if (best === undefined) {
      const mid = (old.startMs + old.endMs) / 2;
      let bestDistance = Infinity;
      for (const n of candidates) {
        const d = Math.abs((n.startMs + n.endMs) / 2 - mid);
        if (d < bestDistance) {
          best = n;
          bestDistance = d;
        }
      }
    }
    if (best !== undefined) result.set(old.id, best.id);
  }
  return result;
}

/** Meet's `speaker.active` signal: someone became the active speaker at `atMs` (session clock). */
export interface SpeakerSignal {
  externalId: string;
  atMs: number;
}

/** Meet's talking mark trails the audio a little, so a turn starts this much before its signal. */
const SIGNAL_LEAD_MS = 500;
/**
 * A signal covers its speaker until their next signal if it comes within this time (they are still
 * talking, also over someone else); the last one of a turn for at most this long, or until someone
 * else's signal. Since 2026-12-04 the
 * extension repeats the signal every 2–3 s while someone keeps talking; older recordings have
 * one signal per turn, so only the start of a long turn is covered. This was 15 s, which carried
 * one person's turn over the next person's reply when that reply had no signal of its own.
 */
const TURN_HOLD_MS = 4_000;

export function speakerTurns(
  signals: readonly SpeakerSignal[],
): { externalId: string; startMs: number; endMs: number }[] {
  const sorted = [...signals].sort((a, b) => a.atMs - b.atMs);
  return sorted.map((s) => {
    const startMs = s.atMs - SIGNAL_LEAD_MS;
    const again = sorted.find((n) => n.externalId === s.externalId && n.atMs > s.atMs);
    // Marked again soon: still talking, even if someone else was marked meanwhile (overlap).
    if (again !== undefined && again.atMs - s.atMs <= TURN_HOLD_MS) {
      return { externalId: s.externalId, startMs, endMs: again.atMs - SIGNAL_LEAD_MS };
    }
    // The last mark of a turn: it ends when someone else is marked. Signals at the same instant
    // (two people at once) share the turn; neither ends the other's.
    const other = sorted.find((n) => n.externalId !== s.externalId && n.atMs > s.atMs);
    return {
      externalId: s.externalId,
      startMs,
      endMs: Math.min((other?.atMs ?? Infinity) - SIGNAL_LEAD_MS, s.atMs + TURN_HOLD_MS),
    };
  });
}

/** What Meet's signal says about one line: one person, several people, or nobody. */
export type LineEvidence = { person: string } | 'mixed' | 'none';

/** A line is named only when this much of it (or this share of a short line) is covered. */
const LINE_MIN_COVER_MS = 700;
const LINE_MIN_COVER_SHARE = 0.4;
/** Anyone else may hold at most this share of a line's covered time, or the line is mixed. */
const LINE_OTHERS_MAX_SHARE = 0.2;

export function lineEvidence(
  line: { startMs: number; endMs: number },
  turns: readonly { externalId: string; startMs: number; endMs: number }[],
): LineEvidence {
  return dominant(lineVotes(line, turns), line.endMs - line.startMs);
}

/** Covered ms of a line per marked person. */
function lineVotes(
  line: { startMs: number; endMs: number },
  turns: readonly { externalId: string; startMs: number; endMs: number }[],
): Map<string, number> {
  const votes = new Map<string, number>();
  for (const t of turns) {
    const o = overlap(line, t);
    if (o > 0) votes.set(t.externalId, (votes.get(t.externalId) ?? 0) + o);
  }
  return votes;
}

/** A part of a split line must last this long, or the boundary is too uncertain to cut at. */
const MIN_PART_MS = 600;

/**
 * Where Meet's mark moved from one person to another inside one line (one provider result that
 * diarization kept as one voice): the word ranges said by each, `to` exclusive. Each word goes to
 * the person marked at its middle; unmarked words at the start or end join the next or previous
 * part, and unmarked words between two people, a word marked for two people at once (overlap) or a
 * part shorter than `MIN_PART_MS` leave the line whole (undefined).
 */
export function splitAtSpeakerChanges(
  words: readonly { startMs: number; endMs: number }[],
  turns: readonly { externalId: string; startMs: number; endMs: number }[],
): { from: number; to: number; person: string }[] | undefined {
  const marked: (string | undefined)[] = [];
  for (const w of words) {
    const mid = (w.startMs + w.endMs) / 2;
    const people = new Set(
      turns.filter((t) => t.startMs <= mid && mid < t.endMs).map((t) => t.externalId),
    );
    if (people.size > 1) return undefined;
    marked.push([...people][0]);
  }
  const parts: { from: number; to: number; person: string }[] = [];
  for (let i = 0; i < marked.length; i++) {
    const person = marked[i];
    if (person === undefined) continue;
    const last = parts.at(-1);
    if (last === undefined) {
      parts.push({ from: 0, to: i + 1, person });
    } else if (last.person === person) {
      last.to = i + 1;
    } else {
      // Unmarked words between two different people: nobody knows where the switch was.
      if (last.to < i) return undefined;
      parts.push({ from: i, to: i + 1, person });
    }
  }
  const last = parts.at(-1);
  if (last === undefined || parts.length < 2) return undefined;
  last.to = words.length;
  const long = parts.every((part) => {
    const first = words[part.from];
    const end = words[part.to - 1];
    return first !== undefined && end !== undefined && end.endMs - first.startMs >= MIN_PART_MS;
  });
  return long ? parts : undefined;
}

/** The one person who covers enough of a line with hardly anyone else, from covered ms per key. */
function dominant(votes: ReadonlyMap<string | null, number>, duration: number): LineEvidence {
  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
  const top = ranked[0];
  if (top === undefined) return 'none';
  const total = ranked.reduce((sum, [, ms]) => sum + ms, 0);
  if (total - top[1] > LINE_OTHERS_MAX_SHARE * total) return 'mixed';
  if (top[0] === null) return 'none';
  if (top[1] < Math.min(LINE_MIN_COVER_MS, LINE_MIN_COVER_SHARE * duration)) return 'none';
  return { person: top[0] };
}

/**
 * The batch pass's carry-over: each new line gets the person of the live lines it repeats, when
 * they are clearly one person. Unnamed live speech under a new line counts as someone else.
 */
export function carryNames(
  previous: readonly { startMs: number; endMs: number; person?: string | undefined }[],
  next: readonly { id: string; startMs: number; endMs: number }[],
): Map<string, string> {
  const result = new Map<string, string>();
  for (const line of next) {
    const votes = new Map<string | null, number>();
    for (const old of previous) {
      const o = overlap(line, old);
      const key = old.person ?? null;
      if (o > 0) votes.set(key, (votes.get(key) ?? 0) + o);
    }
    const evidence = dominant(votes, line.endMs - line.startMs);
    if (typeof evidence === 'object') result.set(line.id, evidence.person);
  }
  return result;
}

/** A line with no signal continues the adjacent line of the same voice across at most this gap. */
const CONTINUATION_GAP_MS = 1_000;

/** A voice is learned from at least this much clearly marked speech, in at least two lines… */
const VOICE_MIN_NAMED_MS = 3_000;
const VOICE_MIN_NAMED_LINES = 2;
/** …of which this share is one person. */
const VOICE_SHARE = 0.9;
/** A line marked for several people takes its voice's person only if they hold this share. */
const VOICE_MIXED_MIN_SHARE = 0.3;

export interface SpeakerLine {
  id: string;
  /** The diarization label (the same voice, per the STT provider), if any. */
  voice: string | undefined;
  startMs: number;
  endMs: number;
  /** A person already given to this line (a named cluster, the batch carry-over, a split). */
  known?: string;
}

/**
 * FR-SPK-03: who said each `them` line, from Meet's active-speaker signal (person keys as given
 * in `signals`). Names follow the signal line by line, never a whole diarization cluster by
 * majority: live diarization of the mixed Meet audio often puts two remote people in one cluster,
 * and naming that cluster after its majority speaker gave everyone in it that name (2026-12-04,
 * three-person call). A line without a clear signal takes the person of the line right next to it
 * when both are the same voice with no pause between them (a long turn the signal did not repeat
 * for).
 *
 * `trustVoice` says which diarization labels hold one voice for the whole meeting (the batch
 * pass's, over the whole file; live labels restart with each provider stream and often merge
 * people). A trusted voice whose clearly marked lines are nearly all one person is learned as that
 * person, so its unmarked lines (short interjections) and lines marked for several people
 * (overlap, where that person was one of them) get the name too. A voice is compared only within
 * this meeting; nothing is identified across meetings (FR-SPK-06). Anything else stays unnamed.
 */
export function attributeLines(
  lines: readonly SpeakerLine[],
  signals: readonly SpeakerSignal[],
  trustVoice: (voice: string) => boolean = () => false,
): Map<string, string> {
  const turns = speakerTurns(signals);
  const sorted = [...lines].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const direct = sorted.map((line) =>
    line.known !== undefined ? { person: line.known } : lineEvidence(line, turns),
  );
  const person = direct.map((e) => (typeof e === 'object' ? e.person : undefined));

  // Voices learned from clearly marked lines only (not from continuations).
  const named = new Map<string, { lines: number; ms: Map<string, number> }>();
  sorted.forEach((line, i) => {
    const p = person[i];
    if (line.voice === undefined || p === undefined || !trustVoice(line.voice)) return;
    const v = named.get(line.voice) ?? { lines: 0, ms: new Map<string, number>() };
    v.lines += 1;
    v.ms.set(p, (v.ms.get(p) ?? 0) + line.endMs - line.startMs);
    named.set(line.voice, v);
  });
  const voiceOf = new Map<string, string>();
  for (const [voice, v] of named) {
    const total = [...v.ms.values()].reduce((a, b) => a + b, 0);
    const top = [...v.ms.entries()].sort((a, b) => b[1] - a[1])[0];
    if (
      top !== undefined &&
      v.lines >= VOICE_MIN_NAMED_LINES &&
      total >= VOICE_MIN_NAMED_MS &&
      top[1] >= VOICE_SHARE * total
    ) {
      voiceOf.set(voice, top[0]);
    }
  }
  sorted.forEach((line, i) => {
    const learned = line.voice === undefined ? undefined : voiceOf.get(line.voice);
    if (person[i] !== undefined || learned === undefined) return;
    if (direct[i] === 'mixed') {
      const votes = lineVotes(line, turns);
      const total = [...votes.values()].reduce((a, b) => a + b, 0);
      if ((votes.get(learned) ?? 0) < VOICE_MIXED_MIN_SHARE * total) return;
    }
    person[i] = learned;
  });

  const continues = (a: SpeakerLine | undefined, b: SpeakerLine | undefined) =>
    a !== undefined &&
    b !== undefined &&
    a.voice !== undefined &&
    a.voice === b.voice &&
    b.startMs - a.endMs <= CONTINUATION_GAP_MS;
  // Forward (a turn that outlasts its signal), then backward (a turn whose mark came late).
  for (let i = 1; i < sorted.length; i++) {
    if (direct[i] !== 'none' || person[i] !== undefined) continue;
    if (continues(sorted[i - 1], sorted[i])) person[i] = person[i - 1];
  }
  for (let i = sorted.length - 2; i >= 0; i--) {
    if (direct[i] !== 'none' || person[i] !== undefined) continue;
    if (continues(sorted[i], sorted[i + 1])) person[i] = person[i + 1];
  }
  const result = new Map<string, string>();
  sorted.forEach((line, i) => {
    const p = person[i];
    if (p !== undefined) result.set(line.id, p);
  });
  return result;
}

/**
 * The one other person in a two-person call, or undefined. When Meet showed exactly one other
 * participant for the whole meeting, the `them` lane can only be them, whatever the talking marks
 * said (rule adapted from the open-source Yogurt recorder, MIT, FrigadeHQ/yogurt,
 * callNames/attribute.ts). A name-derived ID can alias one stable ID with the same name.
 * An active-speaker ID that has no participant row is evidence of another possible person.
 */
export function soleOtherParticipant(
  participants: readonly {
    id: string;
    displayName: string;
    isSelf: boolean;
    externalId: string | null;
  }[],
  signals: readonly SpeakerSignal[],
): string | undefined {
  const norm = (name: string) => name.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  const others = participants.filter((p) => !p.isSelf && p.externalId !== null);
  const knownIds = new Set(others.map((p) => p.externalId));
  if (signals.some((s) => !knownIds.has(s.externalId))) return undefined;

  if (others.length === 1) return others[0]?.id;
  const [first, second] = others;
  if (others.length !== 2 || first === undefined || second === undefined) return undefined;
  if (norm(first.displayName) !== norm(second.displayName)) return undefined;

  // The capture adapter reserves this format for its synthetic name-derived IDs.
  const isNameDerived = (id: string | null) => id !== null && /^p_[0-9a-f]{8}$/.test(id);
  const firstIsAlias = isNameDerived(first.externalId);
  if (firstIsAlias === isNameDerived(second.externalId)) return undefined;
  return firstIsAlias ? second.id : first.id;
}

const words = (texts: readonly string[]) =>
  texts
    .join(' ')
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

export function hasSpeech(text: string): boolean {
  return words([text]).length > 0;
}

/**
 * Share of words that differ between two transcripts, ignoring order (0 = same words, 1 = none
 * shared). Linear in length, so a two-hour meeting costs nothing; order changes are rare and do
 * not change what the notes can say.
 */
export function transcriptChange(before: readonly string[], after: readonly string[]): number {
  const a = words(before);
  const b = words(after);
  if (a.length + b.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const w of a) counts.set(w, (counts.get(w) ?? 0) + 1);
  let shared = 0;
  for (const w of b) {
    const n = counts.get(w) ?? 0;
    if (n > 0) {
      shared += 1;
      counts.set(w, n - 1);
    }
  }
  return 1 - (2 * shared) / (a.length + b.length);
}

/** Above this the notes are rewritten from the improved transcript (FR-PROC-02 "materially"). */
export const MATERIAL_CHANGE = 0.05;

/** Token-set similarity of two action items (ARCHITECTURE §9.3 status carry-over). */
export function textSimilarity(a: string, b: string): number {
  const x = new Set(words([a]));
  const y = new Set(words([b]));
  if (x.size + y.size === 0) return 1;
  let both = 0;
  for (const w of x) if (y.has(w)) both += 1;
  return both / (x.size + y.size - both);
}
