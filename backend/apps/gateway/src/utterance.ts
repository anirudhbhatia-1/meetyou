import type { SttResult } from '@meetyou/providers';

/**
 * Longest utterance held before it is stored anyway: a monologue must not stay invisible in the
 * side panel or unsaved if the provider never signals its end.
 */
export const MAX_UTTERANCE_MS = 15_000;
/** A held utterance is stored this long after its last final if no end signal came. */
export const UTTERANCE_FLUSH_MS = 3_000;
/**
 * A pause this long between two finals starts a new line. Same as Deepgram's `utterance_end_ms`
 * (1000 ms), so a line ends where `UtteranceEnd` would end it even when that message is late.
 */
export const UTTERANCE_GAP_MS = 1_000;

/**
 * Joins the finals of one utterance (docs/TRANSCRIPTION_SCALE_PLAN.md step 1). Deepgram can send
 * several `is_final` results before `speech_final` (developers.deepgram.com/docs/understand-
 * endpointing-interim-results, checked 2026-12-09). Stored separately, each piece needed its own
 * speaker evidence and pieces under 600 ms could never be named, so a sentence is stored whole.
 * A final that does not say (`speechFinal` undefined) is a whole utterance, as before.
 *
 * `speech_final` does not close a line (2026-12-09): it fires after only `endpointing` (300 ms) of
 * silence, so in staging calls every line still ended under 5 s, mid-sentence. A line ends at
 * `UtteranceEnd` (1 s word gap, flushed by the session), a 1 s gap between finals, the length
 * limit, or quiet (UTTERANCE_FLUSH_MS).
 */
export class UtteranceBuffer {
  #parts: SttResult[] = [];
  #merged: SttResult | null = null;

  /**
   * Adds a final result; returns a finished utterance to store now, or null. After a pause or a
   * change in word availability, the earlier utterance is returned and `result` stays held.
   */
  add(result: SttResult): SttResult | null {
    const before = this.peek();
    const first = this.#parts[0];
    // A speaker split reconstructs text from the words, so text-only finals need their own row.
    const hasWords = (result.words?.length ?? 0) > 0;
    const heldHasWords = (before?.words?.length ?? 0) > 0;
    const done =
      before !== null &&
      (first?.speechFinal === undefined ||
        heldHasWords !== hasWords ||
        (result.speechFinal !== undefined && result.startMs - before.endMs >= UTTERANCE_GAP_MS))
        ? this.flush()
        : null;
    this.#parts.push(result);
    this.#merged = null;
    if (done !== null) return done;
    if (result.speechFinal === undefined) return this.flush();
    const held = this.peek();
    if (held !== null && held.endMs - held.startMs >= MAX_UTTERANCE_MS) return this.flush();
    return null;
  }

  /** The held utterance, reused until its parts change. Callers use it read-only. */
  peek(): SttResult | null {
    return (this.#merged ??= merge(this.#parts));
  }

  /** Removes and returns the held utterance (end signal, timeout, stream close). */
  flush(): SttResult | null {
    const merged = this.peek();
    this.#parts = [];
    this.#merged = null;
    return merged;
  }
}

function merge(parts: readonly SttResult[]): SttResult | null {
  const [first] = parts;
  if (first === undefined) return null;
  if (parts.length === 1) return { ...first, speechFinal: true };
  const languages = new Map<string, number>();
  for (const part of parts) {
    if (part.language !== undefined) {
      languages.set(part.language, (languages.get(part.language) ?? 0) + 1);
    }
  }
  const language = [...languages].sort((a, b) => b[1] - a[1])[0]?.[0];
  const words = parts.flatMap((part) => part.words ?? []);
  return {
    final: true,
    speechFinal: true,
    text: parts
      .map((part) => part.text.trim())
      .filter((text) => text !== '')
      .join(' '),
    startMs: Math.min(...parts.map((part) => part.startMs)),
    endMs: Math.max(...parts.map((part) => part.endMs)),
    ...(language !== undefined ? { language } : {}),
    ...(parts.some((part) => part.words !== undefined) ? { words } : {}),
  };
}
