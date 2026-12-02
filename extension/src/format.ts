// Shared by the side panel and the Meet recording pill.

/** Timer text: m:ss under an hour, h:mm:ss after. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

const DEVANAGARI = /[\u0900-\u097F]/;

/**
 * `lang` for a transcript line (DESIGN §21 accessibility): Hindi in Roman script is `hi-Latn`, so
 * screen readers do not read it as English or as Devanagari. Same rule as the web app's
 * `segmentLang`; undefined when the provider gave no language.
 */
export function lineLang(language: string | null, text: string): string | undefined {
  if (language === null || language === '' || language === 'und') return undefined;
  if (language === 'hi' && !DEVANAGARI.test(text)) return 'hi-Latn';
  return language;
}
