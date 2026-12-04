import type { SttLanguageMode } from './types.ts';

/**
 * Deepgram `language` for a "What people speak" mode (fix of 2026-12-04).
 *
 * Why not `language=multi`: since 2026-10-23 Nova-3 multilingual covers 55 languages (Spanish and
 * Japanese among them) and `language_hint` only biases detection: "Hints bias detection; they
 * don't restrict it" (developers.deepgram.com/docs/nova-3-language-prompting, read 2026-12-04).
 * No parameter limits `multi` to a set of languages, so Hindi speech was sometimes written out as
 * Spanish or Japanese. A monolingual model can only return its own language ("Speech in other,
 * non-specified languages won't be transcribed", docs/language).
 *
 * Hinglish and Auto use the Hindi model: on the MUCS Hinglish set (ADR-0001 §4.2, 2026-10-29)
 * `nova-3` + `hi` scored 12.4% spelling-insensitive WER and 23.6% code-switch WER against 11.5%
 * and 20.6% for `multi`, so it keeps English words in Hindi speech. Deepgram improved the Hindi
 * model on 2026-11-17 (changelog). [Verify] Hindi-model output on English-only speech in Auto, and
 * streaming `hi` accuracy (only batch `hi` was benchmarked).
 */
export function deepgramLanguage(mode: SttLanguageMode = 'auto'): 'en' | 'hi' {
  return mode === 'english' ? 'en' : 'hi';
}
