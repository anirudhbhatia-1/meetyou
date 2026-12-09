/**
 * Notices when Meet's speaking marks stop working (docs/TRANSCRIPTION_REMAINING_PLAN.md part A).
 * Speaker names depend on two Meet class names (`selectors.ts`, `speakingIndicator`). When Google
 * changes them, no one is ever marked and every remote line stays "Speaker N", silently. If other
 * people have been on screen for a minute and no mark came at all, that is reported once per call.
 */

/** How long a call runs with people on screen before missing marks are reported. */
export const MISSING_MARKS_AFTER_MS = 60_000;
/** At least this many other people must be on screen; alone with one silent person is normal. */
export const MISSING_MARKS_MIN_TILES = 2;

export interface MissingMarks {
  remoteTiles: number;
  secondsInCall: number;
}

export interface MarksWatchdog {
  /** A speaking mark was seen (anyone, the user included): the selectors work. */
  mark(): void;
  stop(): void;
}

export function watchMissingMarks(options: {
  /** Other people Meet shows now. */
  remoteTiles: () => number;
  onMissing: (info: MissingMarks) => void;
  afterMs?: number;
  now?: () => number;
}): MarksWatchdog {
  const afterMs = options.afterMs ?? MISSING_MARKS_AFTER_MS;
  const now = options.now ?? Date.now;
  const startedAt = now();
  let done = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const check = (): void => {
    timer = null;
    if (done) return;
    const remoteTiles = options.remoteTiles();
    if (remoteTiles < MISSING_MARKS_MIN_TILES) {
      // Too few people yet to expect a mark; look again later in the call.
      timer = setTimeout(check, afterMs);
      return;
    }
    done = true;
    options.onMissing({ remoteTiles, secondsInCall: Math.round((now() - startedAt) / 1000) });
  };
  timer = setTimeout(check, afterMs);

  return {
    mark() {
      done = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
    stop() {
      done = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}
