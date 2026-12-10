import { z } from 'zod';

import { deepgramLanguage } from './deepgram-language.ts';
import { DEEPGRAM_USD_PER_MINUTE, keytermsWithinBudget } from './deepgram-streaming.ts';
import type {
  BatchAudio,
  BatchResult,
  BatchSegment,
  SttBatchProvider,
  SttLanguageMode,
} from './types.ts';

const TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Deepgram Nova-3 pre-recorded (`POST /v1/listen`) for the post-meeting pass (ADR-0001 §0).
 * Parameters and response fields verified against developers.deepgram.com
 * (reference/speech-to-text/listen-pre-recorded, 2026-11-06): a monolingual `language` (was
 * `multi` until 2026-12-04, see deepgram-language.ts),
 * `diarize_model` (the `diarize` flag is deprecated), `utterances`, `mip_opt_out`, and per-utterance
 * `words[].punctuated_word`, `speaker`, `languages`. Raw audio goes in the body with its
 * Content-Type, as the S0 benchmark did for WAV. Ogg Opus as the batch pass joins it (S3-04) checked
 * 2026-11-09 on the synthetic fixture: accepted, duration matches, diarized words returned.
 */
/**
 * English is accepted from detection only at this confidence; below it the Hindi model is used,
 * which also reads English words inside Hindi speech (Hinglish).
 */
export const DETECT_ENGLISH_MIN_CONFIDENCE = 0.8;

export function deepgramBatchUrl(
  diarize: boolean,
  keyterms: readonly string[] = [],
  mode: SttLanguageMode = 'auto',
  /**
   * Auto only: let Deepgram choose English or Hindi for the recording (docs/language-detection,
   * checked 2026-12-10: pre-recorded only, restricted by repeating `detect_language`, result in
   * `results.channels[0].detected_language` / `language_confidence`). Auto used the Hindi model
   * for every call, which lost 2–10% of the words of English meetings (nine-voice test,
   * 2026-12-10). Checked the same day on synthetic clips: English → en 0.99, Hindi → hi 0.99,
   * Hinglish → hi 0.99.
   */
  detect = false,
): string {
  const p = new URLSearchParams({
    model: 'nova-3',
    punctuate: 'true',
    smart_format: 'true',
    utterances: 'true',
    mip_opt_out: 'true',
    // Keyterms (glossary, participant names) stay out of usage records; listed for pre-recorded
    // in reference/speech-to-text/listen-pre-recorded (checked 2026-11-18).
    redact_usage: 'true',
  });
  if (detect && mode === 'auto') {
    p.append('detect_language', 'en');
    p.append('detect_language', 'hi');
  } else {
    p.set('language', deepgramLanguage(mode));
  }
  if (diarize) p.set('diarize_model', 'latest');
  // Repeated `keyterm` parameters, Nova-3 only, 500 tokens per request (same page).
  for (const term of keytermsWithinBudget(keyterms)) p.append('keyterm', term);
  return `https://api.deepgram.com/v1/listen?${p}`;
}

const DgWord = z.object({
  word: z.string(),
  punctuated_word: z.string().optional(),
  start: z.number(),
  end: z.number(),
  confidence: z.number().optional(),
  speaker: z.number().int().nonnegative().optional(),
});

const DgResponse = z.object({
  metadata: z
    .object({
      request_id: z.string().optional(),
      duration: z.number().optional(),
    })
    .default({}),
  results: z.object({
    channels: z
      .array(
        z.object({
          detected_language: z.string().optional(),
          language_confidence: z.number().optional(),
        }),
      )
      .default([]),
    utterances: z
      .array(
        z.object({
          start: z.number(),
          end: z.number(),
          transcript: z.string(),
          confidence: z.number().optional(),
          speaker: z.number().int().nonnegative().optional(),
          languages: z.array(z.string()).optional(),
          words: z.array(DgWord).default([]),
        }),
      )
      .default([]),
  }),
});

const ms = (seconds: number) => Math.round(seconds * 1000);
const languageField = (language: string | undefined) =>
  language !== undefined ? { language } : {};

/**
 * `language` is the request's monolingual code: utterance `languages` are only present under
 * `language=multi` (reference/speech-to-text/listen-pre-recorded).
 */
/** The language detection chose and how sure it was; null when the request did not detect. */
export function detectedLanguage(json: unknown): { language: string; confidence: number } | null {
  const channel = DgResponse.parse(json).results.channels[0];
  if (channel?.detected_language === undefined) return null;
  return { language: channel.detected_language, confidence: channel.language_confidence ?? 0 };
}

export function parseDeepgramBatch(json: unknown, language?: string): BatchResult {
  const data = DgResponse.parse(json);
  const segments: BatchSegment[] = data.results.utterances
    .filter((u) => u.transcript.trim() !== '')
    .map((u) => ({
      startMs: ms(u.start),
      endMs: ms(u.end),
      text: u.transcript,
      ...languageField(u.languages?.[0] ?? language),
      ...(u.confidence !== undefined ? { confidence: u.confidence } : {}),
      ...(u.speaker !== undefined ? { speaker: u.speaker } : {}),
      words: u.words.map((w) => ({
        text: w.punctuated_word ?? w.word,
        startMs: ms(w.start),
        endMs: ms(w.end),
        ...(w.confidence !== undefined ? { confidence: w.confidence } : {}),
        ...(w.speaker !== undefined ? { speaker: w.speaker } : {}),
      })),
    }));
  return {
    segments,
    durationMs: ms(data.metadata.duration ?? 0),
    provider: 'deepgram',
    model: 'nova-3',
    requestId: data.metadata.request_id ?? null,
  };
}

/** HTTP status from Deepgram, without the response body (it can echo request details). */
export class DeepgramHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`deepgram http ${status}`);
    this.status = status;
  }
}

export function deepgramBatchProvider(
  apiKey: string,
  deps: { fetch?: typeof fetch } = {},
): SttBatchProvider {
  const doFetch = deps.fetch ?? fetch;
  return {
    name: 'deepgram',
    // [Verify] pre-recorded price; the streaming list price is used until confirmed.
    usdPerMinute: DEEPGRAM_USD_PER_MINUTE,
    async transcribe(audio: BatchAudio, options = {}): Promise<BatchResult> {
      const init: RequestInit =
        audio.kind === 'url'
          ? {
              headers: { Authorization: `Token ${apiKey}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ url: audio.url }),
            }
          : {
              headers: { Authorization: `Token ${apiKey}`, 'Content-Type': audio.contentType },
              body: audio.bytes,
            };
      const mode = options.language ?? 'auto';
      const post = async (detect: boolean): Promise<unknown> => {
        const url = deepgramBatchUrl(options.diarize === true, options.keyterms, mode, detect);
        const response = await doFetch(url, {
          method: 'POST',
          ...init,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!response.ok) throw new DeepgramHttpError(response.status);
        return (await response.json()) as unknown;
      };
      if (mode !== 'auto') return parseDeepgramBatch(await post(false), deepgramLanguage(mode));
      const json = await post(true);
      const detected = detectedLanguage(json);
      if (detected?.language === 'hi') return parseDeepgramBatch(json, 'hi');
      if (detected?.language === 'en' && detected.confidence >= DETECT_ENGLISH_MIN_CONFIDENCE) {
        return parseDeepgramBatch(json, 'en');
      }
      // Unsure, or no answer: the Hindi model, as before (one more request, rare).
      return parseDeepgramBatch(await post(false), 'hi');
    },
  };
}
