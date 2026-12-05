interface Mark {
  participantId: string;
  at: number;
}

const EDGE_MS = 500;
const TAIL_MS = 750;
// The adapter reports a continuing speaker every 2–3 seconds. A larger gap is unsupported.
const HEARTBEAT_GAP_MS = 3_000;
const MAX_MARKS = 1_024;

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
    if (first === undefined || first.at > startMs + EDGE_MS) return undefined;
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
