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

type SpeechRange = Pick<TimedSegment, 'startMs' | 'endMs'> & {
  text: string;
  words?: readonly { startMs: number; endMs: number; text: string }[];
};

/** Allow for STT timestamp drift while requiring most of each spoken segment to survive. */
const MIN_SPEECH_COVERAGE = 0.8;

/**
 * The whole-lane veto of `0495802`: a result with no words, or with under half of a substantial
 * lane's words, is a partial transcription. A correction can merge words or drop fillers, so only
 * substantial loss counts.
 */
export function keepsMostWords(
  previous: readonly Pick<SpeechRange, 'text'>[],
  next: readonly Pick<SpeechRange, 'text'>[],
): boolean {
  const previousWordCount = words(previous.map((s) => s.text)).length;
  const nextWordCount = words(next.map((s) => s.text)).length;
  if (nextWordCount === 0) return false;
  return !(previousWordCount >= 8 && nextWordCount * 2 < previousWordCount);
}

export function coversSpeech(
  previous: readonly SpeechRange[],
  next: readonly SpeechRange[],
): boolean {
  if (!keepsMostWords(previous, next)) return false;

  const ranges = next
    .map((s) => ({ ...s, wordCount: words([s.text]).length }))
    .sort((a, b) => a.startMs - b.startMs);
  return previous.every((old) => {
    const duration = old.endMs - old.startMs;
    if (duration === 0) {
      return ranges.some((range) => range.startMs <= old.startMs && range.endMs >= old.startMs);
    }
    let overlappingWords = 0;
    let coveredMs = 0;
    let coveredThrough = old.startMs;
    for (const range of ranges) {
      if (range.startMs >= old.endMs) break;
      if (range.endMs > old.startMs) {
        overlappingWords += range.words?.length
          ? range.words.reduce((count, word) => {
              return (
                count +
                (word.endMs > old.startMs && word.startMs < old.endMs
                  ? words([word.text]).length
                  : 0)
              );
            }, 0)
          : range.wordCount;
      }
      const start = Math.max(coveredThrough, range.startMs);
      const end = Math.min(old.endMs, range.endMs);
      if (start >= end) continue;
      coveredMs += end - start;
      coveredThrough = end;
    }
    const previousWords = words([old.text]).length;
    return (
      coveredMs >= duration * MIN_SPEECH_COVERAGE &&
      overlappingWords > 0 &&
      (previousWords < 8 || overlappingWords * 2 >= previousWords)
    );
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
 * extension repeats the signal while someone keeps talking (every second since 2026-12-09); older recordings have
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
/** Lines longer than this may have one missed heartbeat inside without losing their name. */
const LONG_LINE_MS = 6_000;
const LONG_LINE_COVERAGE = 0.7;

/**
 * Share of a line one person's marks must cover to name it. A long line tolerates a missed
 * heartbeat (scale plan step 2); a second person marked anywhere still makes it `mixed`.
 */
export function nameCoverageFor(durationMs: number): number {
  return durationMs > LONG_LINE_MS ? LONG_LINE_COVERAGE : MIN_NAME_COVERAGE;
}

/**
 * Meet lights a person's talking mark up to this long after they start to speak. Staging call
 * 2026-12-10 (five remote people): the first mark of a turn came 1.1–3.0 s into the line, so each
 * person's first line failed the coverage rule and stayed "Speaker N" while their later lines were
 * named.
 */
export const MAX_MARK_LAG_MS = 3_500;

export function lineEvidence(
  line: TimeRange,
  turns: readonly SpeakerTurn[],
  options: { allowLateStart?: boolean } = {},
): LineEvidence {
  const candidates = turns.filter((turn) => overlap(line, turn) > 0);
  const person = candidates[0]?.externalId;
  if (person === undefined) return 'none';
  if (candidates.some((turn) => turn.externalId !== person)) return 'mixed';
  const coveredMs = coveredDuration(line, candidates);
  const durationMs = line.endMs - line.startMs;
  if (coveredMs >= durationMs * nameCoverageFor(durationMs)) return { person, coveredMs };
  if (options.allowLateStart !== true) return 'sparse';
  // A late first mark: once it came, the marks run to the end of the line, and nobody else was
  // marked in the line or just before it, so the unmarked start can only be this person's.
  const firstMs = Math.min(...candidates.map((turn) => turn.startMs));
  const leadMs = firstMs - line.startMs;
  if (leadMs <= 0 || leadMs > MAX_MARK_LAG_MS) return 'sparse';
  const before = { startMs: line.startMs - MAX_MARK_LAG_MS, endMs: line.startMs };
  if (turns.some((turn) => turn.externalId !== person && overlap(before, turn) > 0)) {
    return 'sparse';
  }
  const tailMs = line.endMs - firstMs;
  return tailMs > 0 && coveredMs >= tailMs * nameCoverageFor(tailMs)
    ? { person, coveredMs }
    : 'sparse';
}

/** Everyone marked during a line. */
function markedPeople(line: TimeRange, turns: readonly SpeakerTurn[]): Set<string> {
  return new Set(turns.filter((turn) => overlap(line, turn) > 0).map((turn) => turn.externalId));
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

/** A batch line may overlap a kept live line by this much (timestamp drift) and still be stored. */
const KEEP_OVERLAP_TOLERANCE_MS = 250;

export interface RemoteLiveLine extends TimeRange {
  id: string;
  text: string;
  providerLabel: string | null;
  participantId: string | null;
}

export interface RemoteBatchLine extends TimeRange {
  id: string;
  text: string;
  words?: readonly { startMs: number; endMs: number; text: string }[];
}

export interface RemotePlan<B> {
  /** Live lines that stay as they are (with their IDs, clusters and names). */
  keep: Set<string>;
  /** Batch lines to store: none of them overlaps a kept line beyond the drift tolerance. */
  fresh: B[];
  /** Names carried from live lines to batch lines (`carryNames`). */
  carried: Map<string, string>;
  reasons: { coverage: number; voices: number; names: number };
}

/**
 * Which remote lines the batch pass may replace, line by line (docs/TRANSCRIPTION_SCALE_PLAN.md
 * step 3). One cross-talk line the batch model heard worse used to keep the whole live lane for
 * everyone. Now a live line is kept, and the batch lines over it are dropped, when:
 * - the batch lines do not cover its speech (`coversSpeech`);
 * - one batch line spans whole live lines of two known live voices (it would merge two people);
 * - it carries a name today's marks do not explain (possibly the user's) that cannot move to the
 *   batch lines and back, or that a current mark contradicts.
 * Dropping batch lines can uncover a neighbour, so coverage is checked again until nothing
 * changes. Returns null when the batch result lost most of the lane's words (whole-lane veto).
 */
export function planRemoteReplacement<B extends RemoteBatchLine>(
  live: readonly RemoteLiveLine[],
  batch: readonly B[],
  turns: readonly SpeakerTurn[],
  selfIds: ReadonlySet<string>,
): RemotePlan<B> | null {
  const spoken = live.filter((line) => hasSpeech(line.text));
  if (!keepsMostWords(spoken, batch)) return null;
  const keep = new Map<string, 'coverage' | 'voices' | 'names'>();
  const mark = (id: string, reason: 'coverage' | 'voices' | 'names') => {
    if (!keep.has(id)) keep.set(id, reason);
  };

  for (const candidate of batch) {
    const inside = live.filter(
      (old) =>
        old.providerLabel !== null &&
        old.endMs > old.startMs &&
        old.startMs >= candidate.startMs &&
        old.endMs <= candidate.endMs,
    );
    const voices = new Set(inside.map((old) => old.providerLabel?.split('~')[0]));
    if (voices.size > 1) for (const old of inside) mark(old.id, 'voices');
  }

  const carried = carryNames(
    live.map((line) => ({ ...line, person: line.participantId ?? undefined })),
    batch,
  );
  // A name today's marks support on its own line is automatic and is derived again for the new
  // lines. Any other name may be a manual edit (rows carry no provenance).
  const protectedLines = live.filter((line) => {
    if (line.participantId === null) return false;
    const evidence = lineEvidence(line, turns);
    return typeof evidence !== 'object' || evidence.person !== line.participantId;
  });
  if (protectedLines.length > 0) {
    const back = carryNames(
      batch.map((line) => ({ ...line, person: carried.get(line.id) })),
      protectedLines,
    );
    for (const line of protectedLines) {
      const person = line.participantId;
      if (back.get(line.id) !== person || (person !== null && selfIds.has(person))) {
        mark(line.id, 'names');
      }
    }
    for (const line of batch) {
      const person = carried.get(line.id);
      if (person === undefined) continue;
      const evidence = lineEvidence(line, turns);
      if (evidence === 'none' || (typeof evidence === 'object' && evidence.person === person)) {
        continue;
      }
      for (const old of protectedLines) if (overlap(old, line) > 0) mark(old.id, 'names');
    }
  }

  const byId = new Map(live.map((line) => [line.id, line]));
  const freshFor = (): B[] => {
    const kept = [...keep.keys()].map((id) => byId.get(id)).filter((line) => line !== undefined);
    return batch.filter(
      (line) =>
        !kept.some(
          (old) =>
            overlap(old, line) >
            Math.min(KEEP_OVERLAP_TOLERANCE_MS, (line.endMs - line.startMs) / 2),
        ),
    );
  };
  for (let changed = true; changed;) {
    changed = false;
    const fresh = freshFor();
    for (const line of spoken) {
      if (keep.has(line.id) || coversSpeech([line], fresh)) continue;
      mark(line.id, 'coverage');
      changed = true;
    }
  }
  const fresh = freshFor();

  const reasons = { coverage: 0, voices: 0, names: 0 };
  for (const reason of keep.values()) reasons[reason] += 1;
  return { keep: new Set(keep.keys()), fresh, carried, reasons };
}

const VOICE_MIN_NAMED_MS = 3_000;
const VOICE_MIN_NAMED_LINES = 2;
const VOICE_SHARE = 0.9;
/** A learned voice names only unmarked lines shorter than this (interjections). */
const MIN_LEARNED_LINE_MS = 2_500;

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
  const evaluated = lines.map((line) => ({
    line,
    evidence: lineEvidence(line, turns, { allowLateStart: true }),
  }));
  const named = new Map<string, { lines: number; ms: Map<string, number> }>();
  // A voice with any line marked for two people, or kept as someone the marks contradict, may
  // hold two people (diarization merges similar voices): it is never learned (scale plan step 4).
  const contested = new Set<string>();
  for (const { line, evidence } of evaluated) {
    if (line.voice === undefined || !trustVoice(line.voice)) continue;
    if (
      evidence === 'mixed' ||
      (typeof evidence === 'object' && line.known !== undefined && line.known !== evidence.person)
    ) {
      contested.add(line.voice);
    }
    // Only direct marks teach a voice; a kept name counts when the marks agree with it.
    if (
      typeof evidence !== 'object' ||
      (line.known !== undefined && line.known !== evidence.person)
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
      !contested.has(voice) &&
      votes.ms.size === 1 &&
      dominant !== undefined &&
      votes.lines >= VOICE_MIN_NAMED_LINES &&
      total >= VOICE_MIN_NAMED_MS
    ) {
      voiceOf.set(voice, dominant[0]);
    }
  }

  // A voice whose lines always have the same people marked together (two tiles lit at once: a
  // shared room, or one of them with a noisy microphone) cannot be named from marks alone. If all
  // but one of those people already have a voice of their own, this voice is the remaining
  // person's (staging 2026-12-10: one person's lines were never named for this reason).
  const settled = new Set(voiceOf.values());
  const byElimination = new Map<string, string>();
  const voices = new Map<string, typeof evaluated>();
  for (const entry of evaluated) {
    const voice = entry.line.voice;
    if (voice === undefined || !trustVoice(voice) || voiceOf.has(voice)) continue;
    voices.set(voice, [...(voices.get(voice) ?? []), entry]);
  }
  for (const [voice, entries] of voices) {
    const marked = entries.filter(({ evidence }) => evidence !== 'none');
    // Every marked line must be a tie, long enough in total to be more than one stray mark.
    if (marked.length < VOICE_MIN_NAMED_LINES) continue;
    if (marked.some(({ evidence, line }) => evidence !== 'mixed' || line.known !== undefined)) {
      continue;
    }
    const totalMs = marked.reduce((ms, { line }) => ms + line.endMs - line.startMs, 0);
    if (totalMs < VOICE_MIN_NAMED_MS) continue;
    let common: Set<string> | undefined;
    for (const { line } of marked) {
      const people = markedPeople(line, turns);
      common = common === undefined ? people : new Set([...common].filter((p) => people.has(p)));
    }
    const open = [...(common ?? [])].filter((p) => !settled.has(p));
    const [only] = open;
    // Exactly one person without a voice of their own, and at least one other who has one.
    if (only !== undefined && open.length === 1 && (common?.size ?? 0) > 1) {
      byElimination.set(voice, only);
    }
  }
  // Two voices pointing at the same person by elimination prove nothing: drop both.
  const eliminated = [...byElimination.values()];
  for (const [voice, person] of byElimination) {
    if (eliminated.filter((p) => p === person).length > 1) byElimination.delete(voice);
  }

  const result = new Map<string, string>();
  for (const { line, evidence } of evaluated) {
    const learned = line.voice === undefined ? undefined : voiceOf.get(line.voice);
    let person = line.known;
    if (person === undefined && typeof evidence === 'object') person = evidence.person;
    if (person === undefined && evidence === 'mixed' && line.voice !== undefined) {
      person = byElimination.get(line.voice);
    }
    if (person === undefined && evidence === 'none') {
      // A long unmarked turn is more likely someone off screen than the voice's interjection.
      const short = line.endMs - line.startMs < MIN_LEARNED_LINE_MS;
      person = line.carried ?? (short ? learned : undefined);
    }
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
