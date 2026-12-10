import { describe, expect, it } from 'vitest';

import { assertFreeKeyAllowed, createProviders, ProviderEnv } from './registry.ts';
import type { SttLanguageMode } from './stt/types.ts';
import {
  DeepgramHttpError,
  deepgramBatchProvider,
  deepgramBatchUrl,
  parseDeepgramBatch,
} from './stt/deepgram-batch.ts';
import { deepgramLanguage } from './stt/deepgram-language.ts';
import {
  deepgramStreamUrl,
  ENDPOINTING_MS,
  isUtteranceEnd,
  KeytermUpdates,
  keytermsWithinBudget,
  MAX_KEYTERMS,
  parseDeepgramMessage,
  UTTERANCE_END_MS,
} from './stt/deepgram-streaming.ts';

describe('parseDeepgramMessage', () => {
  it('maps a final result to milliseconds and the majority word language', () => {
    const result = parseDeepgramMessage(
      JSON.stringify({
        type: 'Results',
        is_final: true,
        start: 1.5,
        duration: 1.2,
        channel: {
          alternatives: [
            {
              transcript: 'kal meeting hai',
              words: [
                { word: 'kal', start: 1.5, end: 1.8, language: 'hi' },
                { word: 'meeting', start: 1.8, end: 2.2, language: 'en' },
                { word: 'hai', start: 2.2, end: 2.7, language: 'hi' },
              ],
            },
          ],
        },
      }),
    );
    expect(result).toMatchObject({ final: true, startMs: 1500, endMs: 2700, language: 'hi' });
    expect(parseDeepgramMessage('{"type":"Metadata"}')).toBeNull();
    expect(parseDeepgramMessage('not json')).toBeNull();
  });

  it('says whether a final closes the utterance, and only for finals', () => {
    const results = (isFinal: boolean, speechFinal?: boolean) =>
      parseDeepgramMessage(
        JSON.stringify({
          type: 'Results',
          is_final: isFinal,
          ...(speechFinal === undefined ? {} : { speech_final: speechFinal }),
          start: 0,
          duration: 1,
          channel: { alternatives: [{ transcript: 'haan theek hai', words: [] }] },
        }),
      );
    expect(results(true, false)).toMatchObject({ final: true, speechFinal: false });
    expect(results(true, true)).toMatchObject({ final: true, speechFinal: true });
    expect(results(true)).toMatchObject({ final: true, speechFinal: false });
    expect(results(false, true)).not.toHaveProperty('speechFinal');
  });

  it('recognizes UtteranceEnd (docs/utterance-end) and never parses it as speech', () => {
    const end = JSON.stringify({ channel: [0, 1], last_word_end: 2.395, type: 'UtteranceEnd' });
    expect(isUtteranceEnd(end)).toBe(true);
    expect(parseDeepgramMessage(end)).toBeNull();
    // Already finalized before the gap: the docs say to ignore it.
    expect(isUtteranceEnd(JSON.stringify({ type: 'UtteranceEnd', last_word_end: -1 }))).toBe(false);
    expect(isUtteranceEnd('{"type":"Results"}')).toBe(false);
    expect(isUtteranceEnd('not json')).toBe(false);
  });
});

describe('deepgramStreamUrl', () => {
  it('passes the glossary as repeated keyterm parameters within the limits (STT_PREFLIGHT §3.3)', () => {
    const url = new URL(
      deepgramStreamUrl('pcm16', false, ['Minutes', 'staging, deploy', 'minutes']),
    );
    expect(url.searchParams.getAll('keyterm')).toEqual(['Minutes', 'staging deploy']);
    const many = Array.from({ length: 80 }, (_, i) => `term${i}`);
    expect(keytermsWithinBudget(many)).toHaveLength(MAX_KEYTERMS);
    const long = Array.from({ length: 40 }, (_, i) => `${'x'.repeat(60)}${i}`);
    const kept = keytermsWithinBudget(long);
    const tokens = kept.reduce((n, t) => n + Math.ceil(t.length / 4), 0);
    expect(tokens).toBeLessThanOrEqual(500);
    expect(keytermsWithinBudget(['', '   ', 'y'.repeat(101)])).toEqual([]);
  });

  it('always opts out of model improvement', () => {
    const url = new URL(deepgramStreamUrl('ogg_opus'));
    expect(url.searchParams.get('mip_opt_out')).toBe('true');
    expect(url.searchParams.get('redact_usage')).toBe('true');
    expect(url.searchParams.get('model')).toBe('nova-3');
    expect(url.searchParams.has('encoding')).toBe(false);
    expect(new URL(deepgramStreamUrl('pcm16')).searchParams.get('encoding')).toBe('linear16');
  });

  it('ends finals at a conversational pause and reports utterance ends (scale plan step 1)', () => {
    const url = new URL(deepgramStreamUrl('ogg_opus', true));
    expect(url.searchParams.get('endpointing')).toBe(String(ENDPOINTING_MS));
    expect(ENDPOINTING_MS).toBeGreaterThanOrEqual(300);
    expect(url.searchParams.get('utterance_end_ms')).toBe(String(UTTERANCE_END_MS));
    expect(UTTERANCE_END_MS).toBeGreaterThanOrEqual(1_000);
    // UtteranceEnd needs interim results (docs/utterance-end).
    expect(url.searchParams.get('interim_results')).toBe('true');
  });
});

const batchResponse = {
  metadata: { request_id: 'req-1', duration: 12.5 },
  results: {
    channels: [],
    utterances: [
      {
        start: 0.5,
        end: 2.25,
        transcript: 'Haan theek hai.',
        confidence: 0.9,
        speaker: 1,
        languages: ['hi'],
        words: [
          {
            word: 'haan',
            punctuated_word: 'Haan',
            start: 0.5,
            end: 0.8,
            confidence: 0.9,
            speaker: 1,
          },
        ],
      },
      { start: 3, end: 3.1, transcript: '  ', words: [] },
    ],
  },
};

describe('KeytermUpdates (mid-stream Configure)', () => {
  const setup = (initial: string[] = ['Minutes']) => {
    const sent: unknown[] = [];
    const rejected: string[] = [];
    let now = 0;
    const updates = new KeytermUpdates({
      initial,
      send: (json) => sent.push(JSON.parse(json)),
      onRejected: (code) => rejected.push(code),
      now: () => now,
    });
    return { updates, sent, rejected, advance: (ms: number) => (now += ms) };
  };

  it('sends the whole list, one Configure at a time, and only the newest waiting list', () => {
    const { updates, sent } = setup();
    updates.update(['Minutes', 'Neha Kapoor']);
    updates.update(['Minutes', 'Neha Kapoor', 'Rohan']);
    updates.update(['Minutes', 'Neha Kapoor', 'Rohan', 'Asha']);
    expect(sent).toEqual([{ type: 'Configure', keyterms: ['Minutes', 'Neha Kapoor'] }]);
    expect(updates.handle(JSON.stringify({ type: 'ConfigureSuccess', request_id: 'r' }))).toBe(
      true,
    );
    expect(updates.active).toEqual(['Minutes', 'Neha Kapoor']);
    expect(sent[1]).toEqual({
      type: 'Configure',
      keyterms: ['Minutes', 'Neha Kapoor', 'Rohan', 'Asha'],
    });
    expect(sent).toHaveLength(2);
  });

  it('skips a list that is already active and keeps the old list on failure', () => {
    const { updates, sent, rejected } = setup();
    updates.update(['Minutes']);
    expect(sent).toHaveLength(0);
    updates.update(['Minutes', 'Neha']);
    updates.handle(
      JSON.stringify({
        type: 'ConfigureFailure',
        code: 'CONFIGURE_INTERNAL_ERROR',
        request_id: 'r',
      }),
    );
    expect(rejected).toEqual(['CONFIGURE_INTERNAL_ERROR']);
    expect(updates.active).toEqual(['Minutes']);
  });

  it('never sends more than the token budget and recovers from a lost reply', () => {
    const { updates, sent, advance } = setup([]);
    const many = Array.from({ length: 200 }, (_, i) => `Participant name number ${i}`);
    updates.update(many);
    const first = sent[0] as { keyterms: string[] };
    expect(first.keyterms).toEqual(keytermsWithinBudget(many));
    advance(16_000);
    updates.update(['Neha']);
    expect(sent).toHaveLength(2);
  });

  it('after a lost reply sends only the newest list, and a timer flushes a waiting one', () => {
    const { updates, sent, advance } = setup([]);
    updates.update(['A']);
    updates.update(['A', 'B']);
    advance(20_000);
    updates.update(['A', 'B', 'C']);
    updates.handle(JSON.stringify({ type: 'ConfigureSuccess' }));
    expect(sent.map((m) => (m as { keyterms: string[] }).keyterms.join('|'))).toEqual([
      'A',
      'A|B|C',
    ]);
    expect(updates.active).toEqual(['A', 'B', 'C']);

    const second = setup([]);
    second.updates.update(['X']);
    second.updates.update(['X', 'Y']);
    second.advance(16_000);
    second.updates.tick();
    expect(second.sent.map((m) => (m as { keyterms: string[] }).keyterms.join('|'))).toEqual([
      'X',
      'X|Y',
    ]);
    // A late reply with nothing pending changes nothing.
    const third = setup(['Q']);
    expect(third.updates.handle(JSON.stringify({ type: 'ConfigureSuccess' }))).toBe(true);
    expect(third.updates.active).toEqual(['Q']);
  });

  it('leaves transcript results to the result parser', () => {
    const { updates } = setup();
    expect(updates.handle(JSON.stringify({ type: 'Results' }))).toBe(false);
    expect(updates.handle('not json')).toBe(false);
  });
});

describe('deepgram batch (pre-recorded)', () => {
  it('passes keyterms as repeated parameters', () => {
    const url = new URL(deepgramBatchUrl(false, ['Neha Kapoor', 'Minutes']));
    expect(url.searchParams.getAll('keyterm')).toEqual(['Neha Kapoor', 'Minutes']);
  });

  it('asks for utterances, Nova-3 and the opt-out', () => {
    const url = new URL(deepgramBatchUrl(true));
    expect(url.searchParams.get('utterances')).toBe('true');
    expect(url.searchParams.get('model')).toBe('nova-3');
    expect(url.searchParams.get('mip_opt_out')).toBe('true');
    expect(url.searchParams.get('redact_usage')).toBe('true');
    expect(url.searchParams.get('diarize_model')).toBe('latest');
    expect(new URL(deepgramBatchUrl(false)).searchParams.has('diarize_model')).toBe(false);
  });

  it('turns utterances into segments with words, speaker and language', () => {
    expect(parseDeepgramBatch(batchResponse)).toEqual({
      segments: [
        {
          startMs: 500,
          endMs: 2250,
          text: 'Haan theek hai.',
          language: 'hi',
          confidence: 0.9,
          speaker: 1,
          words: [{ text: 'Haan', startMs: 500, endMs: 800, confidence: 0.9, speaker: 1 }],
        },
      ],
      durationMs: 12_500,
      provider: 'deepgram',
      model: 'nova-3',
      requestId: 'req-1',
    });
  });

  it('sends bytes with their content type, or a URL as JSON, and hides error bodies', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    let status = 200;
    const provider = deepgramBatchProvider('key-1', {
      fetch: ((url: string, init: RequestInit) => {
        calls.push({ url, init });
        return Promise.resolve(
          new Response(status === 200 ? JSON.stringify(batchResponse) : 'secret detail', {
            status,
          }),
        );
      }) as unknown as typeof fetch,
    });
    await provider.transcribe(
      { kind: 'bytes', bytes: new Uint8Array([1, 2]), contentType: 'audio/ogg' },
      { language: 'hindi' },
    );
    await provider.transcribe(
      { kind: 'url', url: 'https://storage.example/a.ogg' },
      { language: 'hindi' },
    );
    expect(calls[0]?.init.headers).toEqual({
      Authorization: 'Token key-1',
      'Content-Type': 'audio/ogg',
    });
    expect(calls[1]?.init.body).toBe(JSON.stringify({ url: 'https://storage.example/a.ogg' }));

    status = 402;
    const failure = provider.transcribe({ kind: 'url', url: 'https://storage.example/a.ogg' });
    await expect(failure).rejects.toBeInstanceOf(DeepgramHttpError);
    await expect(failure).rejects.not.toThrow(/secret/);
  });

  it('lets Deepgram choose English or Hindi under Auto, and falls back to Hindi when unsure', async () => {
    const audio = { kind: 'url', url: 'https://storage.example/a.ogg' } as const;
    const run = async (channel: Record<string, unknown> | null, language?: 'auto' | 'english') => {
      const urls: string[] = [];
      const provider = deepgramBatchProvider('k', {
        fetch: ((url: string) => {
          urls.push(url);
          const results = {
            // Utterance `languages` come only with language=multi; a monolingual reply has none.
            utterances: batchResponse.results.utterances.map((u) => ({
              ...u,
              languages: undefined,
            })),
            ...(channel !== null && url.includes('detect_language') ? { channels: [channel] } : {}),
          };
          return Promise.resolve(new Response(JSON.stringify({ ...batchResponse, results })));
        }) as unknown as typeof fetch,
      });
      const result = await provider.transcribe(audio, language ? { language } : {});
      return { urls, language: result.segments[0]?.language };
    };

    const english = await run({ detected_language: 'en', language_confidence: 0.99 });
    expect(english.urls).toHaveLength(1);
    expect(english.urls[0]).toContain('detect_language=en&detect_language=hi');
    expect(english.urls[0]).not.toContain('language=hi&');
    expect(english.language).toBe('en');

    expect((await run({ detected_language: 'hi', language_confidence: 0.99 })).language).toBe('hi');

    // Not sure it is English: the Hindi model, which also reads English inside Hindi speech.
    const unsure = await run({ detected_language: 'en', language_confidence: 0.5 });
    expect(unsure.urls).toHaveLength(2);
    expect(unsure.urls[1]).toContain('language=hi');
    expect(unsure.urls[1]).not.toContain('detect_language');
    expect(unsure.language).toBe('hi');

    // A chosen language is never overridden by detection.
    const chosen = await run({ detected_language: 'hi', language_confidence: 0.99 }, 'english');
    expect(chosen.urls).toHaveLength(1);
    expect(chosen.urls[0]).toContain('language=en');
    expect(chosen.urls[0]).not.toContain('detect_language');
  });
});

describe('provider registry (ARCHITECTURE §7.3)', () => {
  it('builds nothing for STT_PROVIDER=none and both Deepgram providers otherwise', () => {
    expect(createProviders({})).toEqual({ streaming: null, batch: null });
    const providers = createProviders({ STT_PROVIDER: 'deepgram', DEEPGRAM_API_KEY: 'k' });
    expect(providers.streaming?.name).toBe('deepgram');
    expect(providers.batch?.name).toBe('deepgram');
    expect(() => createProviders({ STT_PROVIDER: 'deepgram' })).toThrow(/DEEPGRAM_API_KEY/);
    expect(() => createProviders({ STT_PROVIDER: 'whisper' })).toThrow();
  });

  it('refuses the free Gemini key outside local and CI (ADR-0001 §7)', () => {
    const env = (APP_ENV: string) =>
      ProviderEnv.parse({ APP_ENV, GEMINI_FREE_TIER_ACCEPTED: 'true' });
    expect(() => assertFreeKeyAllowed(env('local'))).not.toThrow();
    expect(() => assertFreeKeyAllowed(env('ci'))).not.toThrow();
    expect(() => assertFreeKeyAllowed(env('staging'))).toThrow(/refused in staging/);
    expect(() => assertFreeKeyAllowed(env('production'))).toThrow(/refused in production/);
    expect(() =>
      createProviders({ APP_ENV: 'production', GEMINI_FREE_TIER_ACCEPTED: 'true' }),
    ).toThrow();
  });

  it('allows the free key on staging only with the explicit temporary exception, never in production', () => {
    const env = (APP_ENV: string) =>
      ProviderEnv.parse({
        APP_ENV,
        GEMINI_FREE_TIER_ACCEPTED: 'true',
        GEMINI_FREE_TIER_ON_STAGING: 'true',
      });
    expect(() => assertFreeKeyAllowed(env('staging'))).not.toThrow();
    expect(() => assertFreeKeyAllowed(env('production'))).toThrow(/refused in production/);
  });
});

/**
 * "What people speak" → Deepgram (2026-12-04): `language=multi` covers 55 languages and hints only
 * bias it, so Hindi came back as Spanish or Japanese. Every mode must pin a monolingual model.
 */
describe('language mode mapping', () => {
  const cases: [SttLanguageMode | undefined, 'en' | 'hi'][] = [
    [undefined, 'hi'],
    ['auto', 'hi'],
    ['hinglish', 'hi'],
    ['hindi', 'hi'],
    ['english', 'en'],
  ];

  it.each(cases)('%s → language=%s, live and batch, never multi or hints', (mode, code) => {
    expect(deepgramLanguage(mode)).toBe(code);
    for (const url of [
      new URL(deepgramStreamUrl('ogg_opus', false, [], mode)),
      new URL(deepgramStreamUrl('pcm16', true, ['Neha'], mode)),
      new URL(deepgramBatchUrl(true, ['Neha'], mode)),
    ]) {
      expect(url.searchParams.getAll('language')).toEqual([code]);
      expect(url.searchParams.has('language_hint')).toBe(false);
      expect(url.searchParams.has('detect_language')).toBe(false);
      expect(url.searchParams.get('model')).toBe('nova-3');
    }
  });

  it('tags untagged monolingual results with the requested language', () => {
    const live = parseDeepgramMessage(
      JSON.stringify({
        type: 'Results',
        is_final: true,
        start: 0,
        duration: 1,
        channel: {
          alternatives: [{ transcript: 'main Daria bol raha hoon', words: [] }],
        },
      }),
      'hi',
    );
    expect(live?.language).toBe('hi');
    const batch = parseDeepgramBatch(
      {
        metadata: {},
        results: { utterances: [{ start: 0, end: 1, transcript: 'hello', words: [] }] },
      },
      'en',
    );
    expect(batch.segments[0]?.language).toBe('en');
  });

  it('sends the mode on the batch request', async () => {
    const urls: string[] = [];
    const provider = deepgramBatchProvider('key', {
      fetch: (async (input: string | URL | Request) => {
        urls.push(String(input));
        return new Response(JSON.stringify({ metadata: {}, results: { utterances: [] } }));
      }) as typeof fetch,
    });
    await provider.transcribe(
      { kind: 'url', url: 'https://storage.example/a.ogg' },
      {
        language: 'english',
      },
    );
    expect(new URL(urls[0] ?? '').searchParams.get('language')).toBe('en');
  });
});
