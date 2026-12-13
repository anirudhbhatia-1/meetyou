import { timedWordsCoverText, type SttResult, type SttWord } from '@meetyou/providers';

export interface SpeakerRun {
  speaker: number | undefined;
  text: string;
  startMs: number;
  endMs: number;
  words: SttWord[];
}

/**
 * Splits a final result into runs of consecutive words by the same diarized speaker, so each
 * stored segment has one speaker (FR-SPK-02). Without speaker labels the result stays whole.
 */
export function splitBySpeaker(result: SttResult): SpeakerRun[] {
  const words = result.words ?? [];
  const speaker = words[0]?.speaker;
  const changesSpeaker = words.some((word) => word.speaker !== speaker);
  const covered =
    (changesSpeaker || speaker !== undefined) && timedWordsCoverText(result.text, words);
  if (!changesSpeaker || !covered) {
    return [
      {
        speaker: covered ? speaker : undefined,
        text: result.text,
        startMs: result.startMs,
        endMs: result.endMs,
        words,
      },
    ];
  }
  const runs: SpeakerRun[] = [];
  for (const word of words) {
    const last = runs.at(-1);
    if (last !== undefined && last.speaker === word.speaker) {
      last.words.push(word);
      last.text += ` ${word.text}`;
      last.startMs = Math.min(last.startMs, word.startMs);
      last.endMs = Math.max(last.endMs, word.endMs);
    } else {
      runs.push({
        speaker: word.speaker,
        text: word.text,
        startMs: word.startMs,
        endMs: word.endMs,
        words: [word],
      });
    }
  }
  return runs;
}

/** Provider speaker numbers reset on each stream. The UI displays the one-based number. */
export function clusterId(speaker: number | undefined, streamId: string): string | undefined {
  return speaker === undefined ? undefined : `spk_${speaker + 1}_${streamId}`;
}
