import WebSocket from 'ws';
import { z } from 'zod';

import { deepgramLanguage } from './deepgram-language.ts';
import type {
  SttCapabilities,
  SttInput,
  SttLanguageMode,
  SttOpenOptions,
  SttResult,
  SttStream,
  SttStreamHandlers,
  SttStreamingProvider,
} from './types.ts';

/**
 * Nova-3 multilingual streaming list price, ~$0.0092/min (third-party source, STT_PREFLIGHT §1).
 * [Verify] on Deepgram's pricing page and whether `mip_opt_out` changes it (STT_PREFLIGHT §3.6).
 */
export const DEEPGRAM_USD_PER_MINUTE = 0.0092;

/** On close, give up after this long without any message from Deepgram. */
const CLOSE_IDLE_MS = 10_000;

/**
 * Deepgram Nova-3 streaming, the ADR-0001 backup and the dev/test STT (decided 2026-11-03).
 * Parameters match the benchmarked config in tools/stt-benchmark (developers.deepgram.com:
 * listen-streaming, multilingual code-switching). `mip_opt_out=true` is always sent
 * (STT_PREFLIGHT §3.5). KeepAlive every 3 s of silence keeps the ~10 s idle timeout away.
 */
/** Docs recommend 20–50 key terms; the hard limit is 500 tokens per request (STT_PREFLIGHT §3.3). */
export const MAX_KEYTERMS = 50;
const KEYTERM_TOKEN_BUDGET = 500;
const MAX_KEYTERM_CHARS = 100;

/**
 * Glossary terms that fit the request: trimmed, de-duplicated, no commas (not allowed), at most
 * MAX_KEYTERMS, and within the token budget. Tokens are estimated (~4 characters each, at least one
 * per word) because Deepgram's tokenizer is not published; the estimate stays on the safe side.
 */
export function keytermsWithinBudget(terms: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let tokens = 0;
  for (const raw of terms) {
    const term = raw.replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
    if (term === '' || term.length > MAX_KEYTERM_CHARS || seen.has(term.toLowerCase())) continue;
    const cost = Math.max(term.split(' ').length, Math.ceil(term.length / 4));
    if (tokens + cost > KEYTERM_TOKEN_BUDGET || out.length >= MAX_KEYTERMS) break;
    seen.add(term.toLowerCase());
    tokens += cost;
    out.push(term);
  }
  return out;
}

/**
 * Pause that ends a finalized stretch of speech (developers.deepgram.com/docs/endpointing, checked
 * 2026-12-09: milliseconds, default 10; 300–500 "for conversations where speakers pause
 * mid-thought"). It was 100, which cut multi-person calls into fragments that each needed their own
 * speaker evidence (docs/TRANSCRIPTION_SCALE_PLAN.md step 1).
 */
export const ENDPOINTING_MS = 300;
/**
 * Word gap after which Deepgram sends `UtteranceEnd` (docs/utterance-end, checked 2026-12-09:
 * minimum and default 1000 ms, maximum 5000, needs `interim_results=true`). It closes an utterance
 * whose last result did not carry `speech_final` (noisy audio keeps endpointing from firing).
 */
export const UTTERANCE_END_MS = 1_000;

export function deepgramStreamUrl(
  input: SttInput,
  diarize = false,
  keyterms: readonly string[] = [],
  mode: SttLanguageMode = 'auto',
): string {
  const p = new URLSearchParams({
    model: 'nova-3',
    // Monolingual only: `multi` cannot be limited to English and Hindi (deepgram-language.ts).
    language: deepgramLanguage(mode),
    punctuate: 'true',
    smart_format: 'true',
    mip_opt_out: 'true',
    // Keyterms carry names from the call and the glossary: keep them out of Deepgram's usage
    // records (reference/speech-to-text/listen-streaming, checked 2026-11-18). Whether this also
    // covers keyterms sent later in `Configure` is not documented [Verify].
    redact_usage: 'true',
    interim_results: 'true',
    endpointing: String(ENDPOINTING_MS),
    utterance_end_ms: String(UTTERANCE_END_MS),
  });
  // Containerized audio (Ogg Opus): Deepgram reads the header, so encoding and sample rate are
  // omitted (developers.deepgram.com/docs/determining-your-audio-format-for-live-streaming-audio).
  if (input === 'pcm16') {
    p.set('encoding', 'linear16');
    p.set('sample_rate', '16000');
    p.set('channels', '1');
  }
  // FR-SPK-02: streaming diarization (`diarize` is deprecated; v2 is batch only). Speaker indices
  // are per stream. [Verify] whether diarization changes the per-minute price.
  if (diarize) p.set('diarize_model', 'latest');
  // Workspace glossary (S2-04): repeated `keyterm` parameters, no weights.
  for (const term of keytermsWithinBudget(keyterms)) p.append('keyterm', term);
  return `wss://api.deepgram.com/v1/listen?${p}`;
}

const DgWord = z.object({
  word: z.string(),
  punctuated_word: z.string().optional(),
  start: z.number(),
  end: z.number(),
  confidence: z.number().optional(),
  language: z.string().optional(),
  speaker: z.number().int().nonnegative().optional(),
});

const DgResults = z.object({
  type: z.literal('Results'),
  is_final: z.boolean().optional(),
  speech_final: z.boolean().optional(),
  start: z.number(),
  duration: z.number(),
  channel: z.object({
    alternatives: z.array(
      z.object({
        transcript: z.string(),
        words: z.array(DgWord).default([]),
        languages: z.array(z.string()).optional(),
      }),
    ),
  }),
});

/** Most frequent word language, else the first alternative-level language. */
function languageOf(alt: z.infer<typeof DgResults>['channel']['alternatives'][number]) {
  const counts = new Map<string, number>();
  for (const w of alt.words)
    if (w.language) counts.set(w.language, (counts.get(w.language) ?? 0) + 1);
  let best: string | undefined;
  for (const [lang, n] of counts)
    if (best === undefined || n > (counts.get(best) ?? 0)) best = lang;
  return best ?? alt.languages?.[0];
}

/**
 * True for Deepgram's `UtteranceEnd` message (docs/utterance-end): `{ type, channel, last_word_end }`.
 * `last_word_end: -1` means the utterance was already finalized; the docs say to ignore it.
 */
export function isUtteranceEnd(raw: string): boolean {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return false;
  }
  const parsed = z
    .object({ type: z.literal('UtteranceEnd'), last_word_end: z.number().optional() })
    .safeParse(json);
  return parsed.success && parsed.data.last_word_end !== -1;
}

/**
 * `language` is the stream's monolingual code: Deepgram tags words with a language only under
 * `language=multi`, so results without tags carry the requested one.
 */
export function parseDeepgramMessage(raw: string, language?: string): SttResult | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = DgResults.safeParse(json);
  if (!parsed.success) return null;
  const alt = parsed.data.channel.alternatives[0];
  if (alt === undefined || alt.transcript.trim() === '') return null;
  const tagged = languageOf(alt) ?? language;
  const final = parsed.data.is_final === true;
  return {
    final,
    // Several finals can make one utterance; `speech_final` closes it (docs/understand-endpointing-
    // interim-results, checked 2026-12-09). Absent on a final, it is the end only if the docs change.
    ...(final ? { speechFinal: parsed.data.speech_final === true } : {}),
    text: alt.transcript,
    startMs: Math.round(parsed.data.start * 1000),
    endMs: Math.round((parsed.data.start + parsed.data.duration) * 1000),
    ...(tagged !== undefined ? { language: tagged } : {}),
    words: alt.words.map((w) => ({
      text: w.punctuated_word ?? w.word,
      startMs: Math.round(w.start * 1000),
      endMs: Math.round(w.end * 1000),
      ...(w.confidence !== undefined ? { confidence: w.confidence } : {}),
      ...(w.speaker !== undefined ? { speaker: w.speaker } : {}),
    })),
  };
}

const HANDSHAKE_TIMEOUT_MS = 10_000;
/** A Configure without a reply after this long is taken as lost, so updates are not stuck. */
const CONFIGURE_REPLY_MS = 15_000;

const DgConfigureReply = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ConfigureSuccess') }),
  z.object({ type: z.literal('ConfigureFailure'), code: z.string().optional() }),
]);

/**
 * Mid-stream keyterm updates (developers.deepgram.com/docs/configure, checked 2026-11-18): a
 * `Configure` message replaces the whole list; only one may be pending, so newer lists wait and
 * only the latest is sent. Every list goes through `keytermsWithinBudget`, because sources
 * disagree on what an over-limit update does (a `ConfigureFailure` per the docs, a stopped
 * stream closed with 1011 per the 2026-10-08 changelog): it must never be sent.
 */
export class KeytermUpdates {
  #active: string[];
  #pending: { terms: string[]; since: number } | null = null;
  #next: string[] | null = null;
  readonly #send: (json: string) => void;
  readonly #onRejected: (code: string) => void;
  readonly #now: () => number;

  constructor(options: {
    initial: readonly string[];
    send: (json: string) => void;
    onRejected?: (code: string) => void;
    now?: () => number;
  }) {
    this.#active = keytermsWithinBudget(options.initial);
    this.#send = options.send;
    this.#onRejected = options.onRejected ?? (() => undefined);
    this.#now = options.now ?? Date.now;
  }

  /** The list Deepgram confirmed last (or the one the stream opened with). */
  get active(): readonly string[] {
    return this.#active;
  }

  update(terms: readonly string[]): void {
    const list = keytermsWithinBudget(terms);
    // Lists replace each other whole, so this one supersedes anything still waiting.
    if (this.#expire()) this.#next = null;
    if (this.#pending !== null) {
      this.#next = same(list, this.#pending.terms) ? null : list;
      return;
    }
    if (same(list, this.#active)) return;
    this.#pending = { terms: list, since: this.#now() };
    this.#send(JSON.stringify({ type: 'Configure', keyterms: list }));
  }

  /**
   * Called every second by the stream: a Configure whose reply never came (lost, or a shape we do
   * not parse) stops blocking, and the newest waiting list goes out.
   */
  tick(): void {
    if (!this.#expire()) return;
    const next = this.#next;
    this.#next = null;
    if (next !== null) this.update(next);
  }

  /** Drops a pending Configure older than the reply timeout; true when it did. */
  #expire(): boolean {
    if (this.#pending === null || this.#now() - this.#pending.since <= CONFIGURE_REPLY_MS) {
      return false;
    }
    this.#pending = null;
    return true;
  }

  /** True when `raw` was a reply to a Configure (and is consumed here). */
  handle(raw: string): boolean {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return false;
    }
    const reply = DgConfigureReply.safeParse(json);
    if (!reply.success) return false;
    // A late reply to a Configure we already gave up on: it says nothing about the current one.
    if (this.#pending === null) return true;
    const pending = this.#pending;
    this.#pending = null;
    if (reply.data.type === 'ConfigureSuccess') {
      if (pending !== null) this.#active = pending.terms;
    } else {
      this.#onRejected(reply.data.code ?? 'unknown');
    }
    const next = this.#next;
    this.#next = null;
    if (next !== null) this.update(next);
    return true;
  }
}

const same = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((t, i) => t === b[i]);

/** Deepgram Nova-3 as documented (STT_PREFLIGHT §3): keyterms only, no weights; diarization live. */
export const DEEPGRAM_CAPABILITIES: SttCapabilities = {
  idleTimeoutMs: 10_000,
  maxStreamMs: null,
  interim: true,
  diarization: true,
  wordTimestamps: true,
  // Seen in the live transcript (2026-11-05) and the MUCS runs: Hindi comes back in Devanagari.
  hindiScript: 'devanagari',
  vocabulary: { maxTerms: null, maxTokens: 500, midStreamUpdate: true },
  inputs: ['pcm16', 'ogg_opus'],
};

export function deepgramProvider(apiKey: string): SttStreamingProvider {
  return {
    name: 'deepgram',
    capabilities: DEEPGRAM_CAPABILITIES,
    usdPerMinute: DEEPGRAM_USD_PER_MINUTE,
    async open(
      input: SttInput,
      handlers: SttStreamHandlers,
      options: SttOpenOptions = {},
    ): Promise<SttStream> {
      const url = deepgramStreamUrl(
        input,
        options.diarize === true,
        options.keyterms ?? [],
        options.language,
      );
      const language = deepgramLanguage(options.language);
      const ws = new WebSocket(url, {
        headers: { Authorization: `Token ${apiKey}` },
        // A stalled handshake would otherwise leave the lane opening forever and block `end`.
        handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
      });
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      let lastSend = Date.now();
      let lastMessage = Date.now();
      let closing = false;
      const keyterms = new KeytermUpdates({
        initial: options.keyterms ?? [],
        send: (json) => {
          if (ws.readyState === WebSocket.OPEN && !closing) ws.send(json);
        },
        onRejected: (code) => handlers.onKeytermsRejected?.(code),
      });
      const keepAlive = setInterval(() => {
        keyterms.tick();
        if (Date.now() - lastSend > 3000 && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'KeepAlive' }));
        }
      }, 1000);
      ws.on('message', (data, isBinary) => {
        lastMessage = Date.now();
        if (isBinary) return;
        const raw = data.toString();
        if (keyterms.handle(raw)) return;
        if (isUtteranceEnd(raw)) {
          handlers.onUtteranceEnd?.();
          return;
        }
        const result = parseDeepgramMessage(raw, language);
        if (result !== null) handlers.onResult(result);
      });
      ws.on('error', () => undefined);
      const closed = new Promise<void>((resolve) => {
        ws.once('close', (code) => {
          clearInterval(keepAlive);
          if (!closing) handlers.onClosed(`close_${code}`);
          resolve();
        });
      });
      return {
        send(bytes) {
          lastSend = Date.now();
          if (ws.readyState === WebSocket.OPEN) ws.send(bytes);
        },
        updateKeyterms(terms) {
          keyterms.update(terms);
        },
        async close() {
          closing = true;
          lastMessage = Date.now();
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'Finalize' }));
            ws.send(JSON.stringify({ type: 'CloseStream' }));
          }
          // Deepgram closes the socket after its last result. A backlog can take about as long
          // as the audio itself (S1-11, Q5), so wait while results keep coming and stop only
          // after CLOSE_IDLE_MS of silence.
          let isClosed = false;
          void closed.then(() => (isClosed = true));
          while (!isClosed && Date.now() - lastMessage < CLOSE_IDLE_MS) {
            await Promise.race([closed, new Promise((r) => setTimeout(r, 500))]);
          }
          if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
        },
      };
    },
  };
}
