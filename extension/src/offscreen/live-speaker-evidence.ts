interface Mark {
  participantId: string;
  at: number;
}

const EDGE_MS = 500;
/** The last mark may come this long before the line's end (a heartbeat plus Meet's lag). */
const TAIL_MS = 1_250;
// The adapter reports a continuing speaker about every second. A gap this long means several
// heartbeats were missed (silence or a stalled tab), not a timing wobble: the name is unsupported.
const HEARTBEAT_GAP_MS = 4_500;
const MAX_MARKS = 1_024;
/** Same as the worker's `MAX_MARK_LAG_MS` (pipeline `align.ts`). */
const MAX_MARK_LAG_MS = 3_500;

export class LiveSpeakerEvidence {
  readonly #names = new Map<string, string>();
  readonly #nameOwners = new Map<string, string | null>();
  readonly #marks: Mark[] = [];

  /** Returns whether the name changed and should be forwarded to the gateway. */
  observeName(participantId: string, displayName: string): boolean {
    if (this.#names.get(participantId) === displayName) return false;
    this.#names.set(participantId, displayName);
    const key = nameKey(displayName);
    const owner = this.#nameOwners.get(key);
    this.#nameOwners.set(
      key,
      owner === undefined || owner === participantId ? participantId : null,
    );
    return true;
  }

  observeSpeaker(participantId: string, at: number): void {
    if (this.#marks.length >= MAX_MARKS) this.#marks.shift();
    this.#marks.push({ participantId, at });
  }

  clearMarks(): void {
    this.#marks.length = 0;
  }

  /** Each final needs its own evidence, even when its diarization number matches an earlier line. */
  nameFor(startMs: number, endMs: number): string | undefined {
    if (endMs <= startMs) return undefined;
    const marks = this.#marks
      .filter(({ at }) => at >= startMs - EDGE_MS && at <= endMs + EDGE_MS)
      .sort((left, right) => left.at - right.at);
    const first = marks[0];
    if (first === undefined) return undefined;
    if (first.at > startMs + EDGE_MS) {
      // Meet lights the mark up to a few seconds after a person starts (staging 2026-12-10: each
      // person's first line stayed "Speaker"). Accepted when nobody else was marked just before.
      if (first.at > startMs + MAX_MARK_LAG_MS) return undefined;
      const otherJustBefore = this.#marks.some(
        (mark) =>
          mark.participantId !== first.participantId &&
          mark.at >= startMs - MAX_MARK_LAG_MS &&
          mark.at < startMs,
      );
      if (otherJustBefore) return undefined;
    }
    const name = this.#names.get(first.participantId);
    if (name === undefined || this.#nameOwners.get(nameKey(name)) !== first.participantId) {
      return undefined;
    }
    let last = first.at;
    let inLine = false;
    for (const mark of marks) {
      if (mark.participantId !== first.participantId || mark.at - last > HEARTBEAT_GAP_MS) {
        return undefined;
      }
      if (mark.at > endMs) continue;
      inLine ||= mark.at >= startMs;
      last = mark.at;
    }
    if (!inLine || last < endMs - TAIL_MS) return undefined;
    return name;
  }
}

function nameKey(name: string): string {
  return name.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
}
