import type { SttWord } from './types.ts';

const lexicalText = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\u200b]/gu, ' ')
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

/** A split may rebuild text from timed words only when they cover the transcript in order. */
export function timedWordsCoverText(
  text: string,
  words: readonly Pick<SttWord, 'text'>[],
): boolean {
  return lexicalText(text) === lexicalText(words.map((word) => word.text).join(' '));
}
