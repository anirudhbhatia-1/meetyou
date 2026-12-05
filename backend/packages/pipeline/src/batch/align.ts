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

type TimeRange = Pick<TimedSegment, 'startMs' | 'endMs'>;
type SpeakerTurn = TimeRange & Pick<SpeakerSignal, 'externalId'>;

/** Timed evidence distinguishes uncovered, sparse, conflicting, and supported lines. */
export type LineEvidence = { person: string; coveredMs: number } | 'mixed' | 'sparse' | 'none';

const MIN_NAME_COVERAGE = 0.8;

export function lineEvidence(line: TimeRange, turns: readonly SpeakerTurn[]): LineEvidence {
  const candidates = turns.filter((turn) => overlap(line, turn) > 0);
  const person = candidates[0]?.externalId;
  if (person === undefined) return 'none';
  if (candidates.some((turn) => turn.externalId !== person)) return 'mixed';
  const coveredMs = coveredDuration(line, candidates);
  return coveredMs >= (line.endMs - line.startMs) * MIN_NAME_COVERAGE
    ? { person, coveredMs }
    : 'sparse';
}

/** Measures union coverage so overlapping or duplicate evidence cannot inflate support. */
function coveredDuration(target: TimeRange, ranges: readonly TimeRange[]): number {
  let coveredMs = 0;
  let coveredThrough = target.startMs;
  for (const range of [...ranges].sort((a, b) => a.startMs - b.startMs)) {
    if (range.startMs >= target.endMs) break;
    const start = Math.max(coveredThrough, range.startMs);
    const end = Math.min(target.endMs, range.endMs);
    if (start >= end) continue;
    coveredMs += end - start;
    coveredThrough = end;
  }
  return coveredMs;
}

/** A part of a split line must last this long, or the boundary is too uncertain to cut at. */
const MIN_PART_MS = 600;

/**
 * A supported switch needs one speaker per timed word. Each word must be sufficiently covered
 * without competing marks, and the timings must give a non-overlapping cut between speakers.
 */
export function splitAtSpeakerChanges(
  words: readonly TimeRange[],
  turns: readonly SpeakerTurn[],
): { from: number; to: number; person: string }[] | undefined {
  const parts: { from: number; to: number; person: string }[] = [];
  let previous: TimeRange | undefined;
  for (const [i, word] of words.entries()) {
    if (word.startMs >= word.endMs) return undefined;
    const evidence = lineEvidence(word, turns);
    if (typeof evidence !== 'object') return undefined;
    const last = parts.at(-1);
    if (previous !== undefined && word.startMs < previous.startMs) return undefined;
    if (last?.person === evidence.person) {
      last.to = i + 1;
    } else {
      if (previous !== undefined && word.startMs < previous.endMs) return undefined;
      parts.push({ from: i, to: i + 1, person: evidence.person });
    }
    previous = word;
  }
  if (parts.length < 2) return undefined;
  const supported = parts.every((part) => {
    const first = words[part.from];
    const end = words[part.to - 1];
    if (first === undefined || end === undefined || end.endMs - first.startMs < MIN_PART_MS) {
      return false;
    }
    const evidence = lineEvidence({ startMs: first.startMs, endMs: end.endMs }, turns);
    return typeof evidence === 'object' && evidence.person === part.person;
  });
  return supported ? parts : undefined;
}

/** Carries a name only when one prior person covers most of the entire target without conflict. */
export function carryNames(
  previous: readonly (TimeRange & { person?: string | undefined })[],
  next: readonly (TimeRange & { id: string })[],
): Map<string, string> {
  const result = new Map<string, string>();
  for (const line of next) {
    const candidates = previous.filter((old) => overlap(line, old) > 0);
    const person = candidates[0]?.person;
    if (person === undefined || candidates.some((old) => old.person !== person)) continue;
    if (coveredDuration(line, candidates) >= (line.endMs - line.startMs) * MIN_NAME_COVERAGE) {
      result.set(line.id, person);
    }
  }
  return result;
}

const VOICE_MIN_NAMED_MS = 3_000;
const VOICE_MIN_NAMED_LINES = 2;
const VOICE_SHARE = 0.9;

export interface SpeakerLine extends TimeRange {
  id: string;
  /** The diarization label from the provider, if any. */
  voice: string | undefined;
  /** Preserved assignment whose provenance may be unknown. */
  known?: string;
  /** Prior name aligned to the current line, used only if it has no timed evidence. */
  carried?: string;
}

/**
 * FR-SPK-03: names follow direct timed evidence. A trusted batch voice can name an unmarked line
 * after independently supported lines establish the speaker. Preserved and carried assignments
 * never contribute to the voice model. All voice comparisons are within this meeting (FR-SPK-06).
 */
export function attributeLines(
  lines: readonly SpeakerLine[],
  signals: readonly SpeakerSignal[],
  trustVoice: (voice: string) => boolean = () => false,
): Map<string, string> {
  const turns = speakerTurns(signals);
  const evaluated = lines.map((line) => ({ line, evidence: lineEvidence(line, turns) }));
  const named = new Map<string, { lines: number; ms: Map<string, number> }>();
  for (const { line, evidence } of evaluated) {
    if (
      typeof evidence !== 'object' ||
      (line.known !== undefined && line.known !== evidence.person) ||
      line.voice === undefined ||
      !trustVoice(line.voice)
    ) {
      continue;
    }
    const voice = named.get(line.voice) ?? { lines: 0, ms: new Map<string, number>() };
    voice.lines += 1;
    voice.ms.set(evidence.person, (voice.ms.get(evidence.person) ?? 0) + evidence.coveredMs);
    named.set(line.voice, voice);
  }
  const voiceOf = new Map<string, string>();
  for (const [voice, votes] of named) {
    const total = [...votes.ms.values()].reduce((a, b) => a + b, 0);
    const dominant = [...votes.ms].find(([, ms]) => ms >= VOICE_SHARE * total);
    if (
      dominant !== undefined &&
      votes.lines >= VOICE_MIN_NAMED_LINES &&
      total >= VOICE_MIN_NAMED_MS
    ) {
      voiceOf.set(voice, dominant[0]);
    }
  }

  const result = new Map<string, string>();
  for (const { line, evidence } of evaluated) {
    const learned = line.voice === undefined ? undefined : voiceOf.get(line.voice);
    let person = line.known;
    if (person === undefined && typeof evidence === 'object') person = evidence.person;
    if (person === undefined && evidence === 'none') person = line.carried ?? learned;
    if (person !== undefined) result.set(line.id, person);
  }
  return result;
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
