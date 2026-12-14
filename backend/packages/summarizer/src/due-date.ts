/**
 * Relative due dates (ARCHITECTURE §10.2 step 5, S3-02): the model keeps the spoken words in
 * `due_phrase`; code turns them into a calendar date against the meeting's local date. Only
 * unambiguous phrases resolve — "next Friday" (this week's or next week's?) stays unresolved and
 * the UI shows the words, and so does "next week" or "next week Friday". English, common Hinglish
 * and Devanagari forms; a full calendar date with its year resolves as written.
 */

const WEEKDAYS: Record<string, number> = {
  sunday: 0,
  sun: 0,
  ravivar: 0,
  itvaar: 0,
  monday: 1,
  mon: 1,
  somvar: 1,
  somvaar: 1,
  tuesday: 2,
  tue: 2,
  mangalvar: 2,
  mangalvaar: 2,
  wednesday: 3,
  wed: 3,
  budhvar: 3,
  budhvaar: 3,
  thursday: 4,
  thu: 4,
  guruvar: 4,
  guruvaar: 4,
  brihaspativar: 4,
  friday: 5,
  fri: 5,
  shukravar: 5,
  shukravaar: 5,
  saturday: 6,
  sat: 6,
  shanivar: 6,
  shanivaar: 6,
};

const MONTHS: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
  जनवरी: 0,
  फ़रवरी: 1,
  फरवरी: 1,
  मार्च: 2,
  अप्रैल: 3,
  मई: 4,
  जून: 5,
  जुलाई: 6,
  अगस्त: 7,
  सितंबर: 8,
  सितम्बर: 8,
  अक्टूबर: 9,
  नवंबर: 10,
  नवम्बर: 10,
  दिसंबर: 11,
  दिसम्बर: 11,
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date in YYYY-MM-DD, or null. */
export function validIsoDate(value: string | null): string | null {
  if (value === null || !ISO_DATE.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? null : value;
}

function parse(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

function iso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  const d = parse(date);
  d.setUTCDate(d.getUTCDate() + days);
  return iso(d);
}

/** The first `weekday` strictly after `date` ("Friday tak" said on a Friday means next week's). */
function nextWeekday(date: string, weekday: number): string {
  const from = parse(date).getUTCDay();
  const ahead = (weekday - from + 7) % 7 || 7;
  return addDays(date, ahead);
}

/** Day/month without a year: this year, or next year when that day has already passed. */
function dayMonth(date: string, day: number, month: number): string | null {
  const meeting = parse(date);
  for (const year of [meeting.getUTCFullYear(), meeting.getUTCFullYear() + 1]) {
    const candidate = new Date(Date.UTC(year, month, day));
    if (candidate.getUTCMonth() !== month) return null; // 31 Feb and the like
    if (iso(candidate) >= date) return iso(candidate);
  }
  return null;
}

function calendarDate(year: string, month: number, day: string): string | null {
  return validIsoDate(`${year}-${String(month + 1).padStart(2, '0')}-${day.padStart(2, '0')}`);
}

/**
 * Resolves a spoken deadline against the meeting's local date (YYYY-MM-DD). Null when the phrase
 * is unknown or ambiguous: the item then shows its `due_phrase` without a date.
 */
export function resolveDuePhrase(phrase: string | null, meetingDate: string): string | null {
  if (phrase === null || validIsoDate(meetingDate) === null) return null;
  const normalized = phrase
    .normalize('NFC')
    .toLowerCase()
    .replace(/[०-९]/gu, (digit) => String('०१२३४५६७८९'.indexOf(digit)))
    .replace(/[.,!?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const hindiDeadline = /^(आज|कल|परसों)(?: (?:शाम|रात|सुबह|दोपहर))? तक[।]?$/u.exec(normalized);
  if (hindiDeadline) {
    const days = hindiDeadline[1] === 'आज' ? 0 : hindiDeadline[1] === 'कल' ? 1 : 2;
    return addDays(meetingDate, days);
  }
  // EOD describes a time within the stated day. Only a standalone EOD implies today.
  const endOfDay = /\b(?:eod|end of (?:the )?day)\b/g;
  const p = normalized.replace(endOfDay, ' ').replace(/\s+/g, ' ').trim();
  if (/^(?:by |at )?(?:eod|end of (?:the )?day)(?: tak)?$/.test(normalized)) return meetingDate;
  if (p === '' || /\b(?:or|ya)\b|(?:^| )या(?: |$)/u.test(p)) return null;
  const explicitDates = [
    ...p.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g),
    ...p.matchAll(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/g),
    ...[...p.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)? ([\p{L}\p{M}]+) (\d{4})\b/gu)].filter(
      (m) => MONTHS[m[2] ?? ''] !== undefined,
    ),
    ...[...p.matchAll(/(?:^| )([\p{L}\p{M}]+) (\d{1,2})(?:st|nd|rd|th)? (\d{4})\b/gu)].filter(
      (m) => MONTHS[m[1] ?? ''] !== undefined,
    ),
  ];
  if (explicitDates.length > 1) return null;
  const explicit = explicitDates[0];
  if (explicit?.[1] !== undefined) {
    const [, first, second, year] = explicit;
    if (year === undefined || second === undefined || first === undefined) {
      return validIsoDate(explicit[1]);
    }
    const monthFirst = MONTHS[first];
    if (monthFirst !== undefined) return calendarDate(year, monthFirst, second);
    const monthSecond = MONTHS[second];
    if (monthSecond !== undefined) return calendarDate(year, monthSecond, first);
    const day = Number(first);
    const month = Number(second);
    if (day <= 12 && month <= 12 && day !== month) return null;
    return calendarDate(year, month - 1, first);
  }
  // Ambiguous by nature: never guessed.
  if (/\b(next|agle|agla|agli|coming|aane wale)\s+\w+/.test(p)) {
    return null;
  }
  if (/\b(today|aaj|tonight)\b/.test(p)) return meetingDate;
  if (/\b(day after tomorrow|parso|parson)\b/.test(p)) return addDays(meetingDate, 2);
  if (/\b(tomorrow|kal|tmrw|tmr)\b/.test(p)) return addDays(meetingDate, 1);
  const inDays =
    /\b(?:in|within)\s+(\d{1,2})\s+days?\b|\b(\d{1,2})\s+din\s+(?:mein|me|main)\b/.exec(p);
  if (inDays !== null) return addDays(meetingDate, Number(inDays[1] ?? inDays[2]));
  if (/\b(end of (the |this )?month|month end|mahine ke (end|aakhir))\b/.test(p)) {
    const d = parse(meetingDate);
    return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
  }
  if (/\b(end of (the |this )?week|this week|week end|is hafte|hafte ke end)\b/.test(p)) {
    return parse(meetingDate).getUTCDay() === 5 ? meetingDate : nextWeekday(meetingDate, 5);
  }
  // "15 Nov", "15th November", "Nov 15", "15/11" (day first, as written in India).
  const dm = /\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\b/.exec(p);
  if (dm !== null && MONTHS[dm[2] ?? ''] !== undefined) {
    return dayMonth(meetingDate, Number(dm[1]), MONTHS[dm[2] ?? ''] ?? 0);
  }
  const md = /\b([a-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?\b/.exec(p);
  if (md !== null && MONTHS[md[1] ?? ''] !== undefined) {
    return dayMonth(meetingDate, Number(md[2]), MONTHS[md[1] ?? ''] ?? 0);
  }
  const slash = /\b(\d{1,2})\/(\d{1,2})\b/.exec(p);
  if (slash !== null) return dayMonth(meetingDate, Number(slash[1]), Number(slash[2]) - 1);
  for (const word of p.split(' ')) {
    const weekday = WEEKDAYS[word];
    if (weekday !== undefined) return nextWeekday(meetingDate, weekday);
  }
  return null;
}
