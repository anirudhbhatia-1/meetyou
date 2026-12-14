import { UNASSIGNED_OWNER, type Note, type SummaryOutput } from '@meetyou/contracts';

import { resolveDuePhrase, validIsoDate } from './due-date.ts';
import type { SummaryParticipant, SummarySegment } from './input.ts';

/**
 * The validation chain (S3-02, ARCHITECTURE §10.2 steps 3–6, PRD §14.4): model output is checked
 * against the meeting's own data before anything is stored. Nothing the model claims is trusted
 * blindly: citations must be this meeting's non-echo segments, owners must be participants, notes
 * must exist, dates are resolved in code, and numbers must appear in the cited lines.
 */

export type ItemKind = 'anchor_detail' | 'decision' | 'action_item' | 'question' | 'topic';

/** One stored row of `summary_items` (with its citations), in display order. */
export interface ValidatedItem {
  kind: ItemKind;
  text: string;
  anchorNoteId: string | null;
  /** Null = unassigned (AGENTS §3 rule 7). */
  ownerParticipantId: string | null;
  dueDate: string | null;
  duePhrase: string | null;
  segmentIds: string[];
  /** Unverified (FR-SUM-02, DESIGN §6.14): missing citation, unsupported deadline or number. */
  flagged: boolean;
  order: number;
}

export interface ValidatedSummary {
  title: string;
  overview: string;
  items: ValidatedItem[];
  /** Counts only, for logs and the evaluation (no content). */
  report: {
    citationsDropped: number;
    unverified: number;
    ownersUnassigned: number;
    datesResolved: number;
    unknownNotes: number;
  };
}

export interface ValidationContext {
  /** All of the meeting's segments; echo-flagged ones are not valid citations. */
  segments: readonly SummarySegment[];
  participants: readonly SummaryParticipant[];
  notes: readonly Note[];
  /** The meeting's local date, YYYY-MM-DD. */
  meetingDate: string;
}

/** Digits in a text, normalised ("40,000" → "40000"; "1.5" stays). */
export function numbersIn(text: string): string[] {
  return [...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) =>
    m[0].replace(/,/g, '').replace(/\.$/, ''),
  );
}

/**
 * P2 check (§10.2 step 6): every number the item states must appear in a cited segment. Spelled-
 * out numbers ("chalis hazaar") are not compared, so this flags rather than proves.
 */
function numbersSupported(text: string, cited: readonly SummarySegment[]): boolean {
  const said = new Set(cited.flatMap((s) => numbersIn(s.text)));
  return numbersIn(text).every((n) => said.has(n));
}

/** Compare complete words across case, spacing and punctuation differences. */
function evidenceWords(text: string): string {
  return (
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  ).join(' ');
}

function quotedDeadline(text: string, phrase: string): boolean {
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
  const literal = normalize(phrase).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const normalized = normalize(text);
  const matches = normalized.matchAll(
    new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${literal}(?![\\p{L}\\p{M}\\p{N}])`, 'gu'),
  );
  for (const match of matches) {
    // Keep modifiers that change the day, and keep alternatives as one unresolved phrase.
    const before = normalized.slice(0, match.index);
    const after = normalized.slice(match.index + match[0].length);
    if (
      !/(?:^| )(?:next|last|this|coming|day after|day before|agle|agla|agli|aane wale|अगले|अगला|अगली|or|ya|या) $/.test(
        before,
      ) &&
      !/^ (?:or|ya|या)(?: |$)/.test(after)
    ) {
      return true;
    }
  }
  return false;
}

const TASK_FILLER = new Set(
  'a an and by for in of on the to with aur hai hain ka ke ki ko kar karna mein se tak'.split(' '),
);
const NEGATED = /(?:^| )(?:not|never|don t|won t|can t|cannot|nahi|nahin|mat|नहीं|मत)(?: |$)/;
const REPORTED_SPEECH = /(?:^| )(?:said|says|asked|told|bola|boli|kaha|कहा)(?: |$)/;
// Coarse first-person markers. They never grant an owner on their own; they only mark a line
// where the speaker takes the task, which contradicts a different proposed owner.
const ENGLISH_COMMITMENT =
  /^(?:(?:and|yes|yeah|okay|ok|sure) )*(?:i (?:will|ll|can|shall|need to|am going to|m going to|am gonna|m gonna)|let me) /;
const HINDI_COMMITMENT =
  /(?:^| )(?:main|mai|humari side se|मैं|हमारी तरफ से|(?:raha|rahi|rahe) (?:hoon|hun))(?: |$)/;
// A Hindi or Hinglish line: an English task translates its verb, so only the object can match.
const DEVANAGARI = /[\u0900-\u097F]/;
const HINDI_LINE =
  /[\u0900-\u097F]|(?:^| )(?:main|mai|hum|hai|hain|hoon|hun|kar|ko|se|ka|ki|ke|tak|kal|theek)(?: |$)/;
// Direct requests: "Rohit, can you send…", "Rohit, tum … kar lena", "Rohit … bhej dena".
const REQUEST_PREFIX = /^(?:please |(?:can|could|would|will) you )+/;
const HINDI_REQUEST = /^(?:(?:kya )?tum |कृपया |(?:क्या )?(?:तुम|आप) )/;
const HINGLISH_IMPERATIVE = /(?:^| )(\p{L}+)(?: kar)? (?:dena|dijiye|de do)$/u;

function taskWords(text: string): string[] {
  return evidenceWords(text)
    .split(' ')
    .filter((word) => word !== '' && !TASK_FILLER.has(word))
    .map((word) => (/^(?:bhej|bhejna|भेज|भेजना)$/.test(word) ? 'send' : word));
}

/**
 * The owner of an action item, grounded in its cited lines (AGENTS §3 rule 7). The model's
 * proposed owner is accepted on evidence, not on sentence grammar: the participant is the
 * unambiguous speaker of a cited statement about the task, or the only participant named in one,
 * and nothing cited contradicts it. Contradictions: a direct request to someone else (which wins,
 * as the assignment), another speaker taking the task in the first person, or a statement
 * addressed to someone else. Negated and reported statements are not evidence, a name shared by
 * two participants identifies nobody, and the user's own lane is known by `isSelf`, not by name.
 * Returns null (unassigned) when the evidence does not settle it.
 */
function resolveOwner(
  proposedId: string,
  task: string,
  participants: readonly SummaryParticipant[],
  cited: readonly SummarySegment[],
): string | null {
  const names = participants.map((p) => {
    const name = evidenceWords(p.name);
    return { ...p, name, first: name.split(' ')[0] ?? '' };
  });
  // Everyone a word sequence can refer to, by full display name or by first name.
  const holders = (alias: string) =>
    alias === '' || alias === 'you'
      ? []
      : names.filter((p) => p.name === alias || p.first === alias);
  const aliases = [...new Set(names.flatMap((p) => [p.name, p.first]))]
    .filter((alias) => alias !== '' && alias !== 'you')
    .sort((a, b) => b.length - a.length);
  const contains = (text: string, alias: string) => ` ${text} `.includes(` ${alias} `);
  // Names in a statement, longest first, so "Rohit Sharma" is not also read as a bare "Rohit".
  const namedIn = (text: string) => {
    let rest = ` ${text} `;
    return aliases.filter((alias) => {
      if (!rest.includes(` ${alias} `)) return false;
      rest = rest.split(` ${alias} `).join('  ');
      return true;
    });
  };
  const words = [...new Set(taskWords(task))];
  const taskLead = words[0];
  const proposed = names.find((p) => p.id === proposedId);

  const assignments = new Set<string>();
  const takers = new Set<string>();
  let supported = false;
  let contradicted = false;
  for (const segment of cited) {
    const identities = segment.isSelf
      ? names.filter((p) => p.isSelf)
      : names.filter(
          (p) =>
            p.name === evidenceWords(segment.speaker) && (segment.isSelf !== false || !p.isSelf),
        );
    const speaker = identities.length === 1 ? identities[0] : undefined;
    // A direct address can retain its name even when transcription drops the comma.
    for (const statement of segment.text.split(/[.!?;।\n]+/)) {
      const normalized = evidenceWords(statement);
      if (normalized === '' || NEGATED.test(normalized) || REPORTED_SPEECH.test(normalized)) {
        continue;
      }
      const content = taskWords(statement);
      const shared = words.filter((word) => content.includes(word)).length;
      // A Devanagari line behind a Roman task shares no words to compare.
      const crossScript = DEVANAGARI.test(normalized) && !DEVANAGARI.test(task);
      if (shared === 0 && !crossScript) continue;
      const aboutTask = shared >= Math.min(2, words.length);

      const address = aliases.find((alias) => normalized.startsWith(`${alias} `));
      const addressees = address === undefined ? [] : holders(address);
      if (address !== undefined) {
        const request = normalized.slice(address.length + 1).replace(REQUEST_PREFIX, '');
        const imperative = HINGLISH_IMPERATIVE.exec(request)?.[1];
        const requestWords = taskWords(request);
        const requestOverlap = words.filter((word) => requestWords.includes(word)).length;
        if (
          requestOverlap >= Math.min(2, words.length) &&
          (requestWords[0] === taskLead ||
            HINDI_REQUEST.test(request) ||
            (imperative !== undefined &&
              taskWords(imperative).some((word) => words.includes(word))))
        ) {
          for (const addressee of addressees) assignments.add(addressee.id);
          continue;
        }
        if (addressees.some((p) => p.id !== proposedId)) contradicted = true;
      }

      const committed = ENGLISH_COMMITMENT.test(normalized) || HINDI_COMMITMENT.test(normalized);
      const spokenAbout =
        aboutTask || (HINDI_LINE.test(normalized) && shared > 0) || (crossScript && committed);
      if (speaker !== undefined && committed && spokenAbout) takers.add(speaker.id);
      if (proposed === undefined) continue;

      const named = namedIn(normalized);
      const namedIds = new Set(named.flatMap((alias) => holders(alias).map((p) => p.id)));
      const others = [...namedIds].filter((id) => id !== proposedId);
      const unique = named.some((alias) => {
        const owners = holders(alias);
        return owners.length === 1 && owners[0]?.id === proposedId;
      });
      // Named: the only participant the statement names, by a name nobody else shares.
      if (unique && aboutTask && others.length === 0) supported = true;
      // Spoken: the speaker's own statement about the task, unless it is about someone else.
      if (
        speaker?.id === proposedId &&
        spokenAbout &&
        (committed || [...namedIds].every((id) => id === proposedId))
      ) {
        supported = true;
      }
    }
  }

  // One direct request settles the owner, unless someone else took the same task themselves.
  if (assignments.size === 1) {
    const [assignee] = assignments;
    return [...takers].every((id) => id === assignee) ? (assignee ?? null) : null;
  }
  if (assignments.size > 0 || proposed === undefined) return null;
  // Another participant taking the task in the first person contradicts the proposal.
  if ([...takers].some((id) => id !== proposedId)) contradicted = true;
  // A task that names its own owner names them as its object ("transfer the money to Rohit"),
  // which is how an injected line hands work to whoever spoke it.
  const taskText = evidenceWords(task);
  if ([proposed.name, proposed.first].some((alias) => alias !== '' && contains(taskText, alias))) {
    return null;
  }
  return supported && !contradicted ? proposedId : null;
}

export function validateSummary(output: SummaryOutput, ctx: ValidationContext): ValidatedSummary {
  const valid = new Map(ctx.segments.filter((s) => !s.echo).map((s) => [s.id, s]));
  const notes = new Set(ctx.notes.map((n) => n.id));
  const report = {
    citationsDropped: 0,
    unverified: 0,
    ownersUnassigned: 0,
    datesResolved: 0,
    unknownNotes: 0,
  };
  const items: ValidatedItem[] = [];

  const cite = (ids: readonly string[]): { ids: string[]; segments: SummarySegment[] } => {
    const unique = [...new Set(ids)];
    const kept = unique.filter((id) => valid.has(id));
    report.citationsDropped += unique.length - kept.length;
    // Transcript order, so chips read top to bottom like the conversation.
    const segments = kept
      .map((id) => valid.get(id))
      .filter((s): s is SummarySegment => s !== undefined)
      .sort((a, b) => a.startMs - b.startMs);
    return { ids: segments.map((s) => s.id), segments };
  };

  const push = (
    kind: ItemKind,
    text: string,
    citation: ReturnType<typeof cite>,
    extra: Partial<ValidatedItem> = {},
    unsupported = false,
  ) => {
    const trimmed = text.trim();
    if (trimmed === '') return;
    const { ids, segments } = citation;
    const flagged =
      kind !== 'topic' && (unsupported || ids.length === 0 || !numbersSupported(trimmed, segments));
    if (flagged) report.unverified += 1;
    items.push({
      kind,
      text: trimmed,
      anchorNoteId: null,
      ownerParticipantId: null,
      dueDate: null,
      duePhrase: null,
      segmentIds: ids,
      flagged,
      order: items.length,
      ...extra,
    });
  };

  for (const section of output.anchored_sections) {
    if (!notes.has(section.note_id)) {
      report.unknownNotes += 1;
      continue;
    }
    for (const detail of section.details) {
      push('anchor_detail', detail.text, cite(detail.segment_ids), {
        anchorNoteId: section.note_id,
      });
    }
  }
  for (const d of output.decisions) push('decision', d.text, cite(d.segment_ids));
  const seenActions = new Set<string>();
  for (const a of output.action_items) {
    const citation = cite(a.segment_ids);
    const owner = resolveOwner(a.owner_participant_id, a.task, ctx.participants, citation.segments);
    // Overlapping transcript windows can contribute the same commitment to the merged summary.
    const key = JSON.stringify([
      a.task.trim(),
      owner,
      a.due_date,
      a.due_phrase?.trim() || null,
      [...new Set(a.segment_ids)].sort(),
    ]);
    if (seenActions.has(key)) continue;
    seenActions.add(key);
    // An owner the cited lines do not settle is only unassigned, not flagged: "Unassigned" is
    // already visible and the task itself is still checked against its citations, while a
    // deadline or number nobody said would be a claim the lines do not support.
    if (a.owner_participant_id !== UNASSIGNED_OWNER && owner === null) report.ownersUnassigned += 1;

    const proposedPhrase = a.due_phrase?.trim() || null;
    const proposedDeadline = proposedPhrase ?? validIsoDate(a.due_date);
    const duePhrase =
      proposedDeadline !== null &&
      citation.segments.some((s) => quotedDeadline(s.text, proposedDeadline))
        ? proposedDeadline
        : null;
    const dueDate = resolveDuePhrase(duePhrase, ctx.meetingDate);
    if (dueDate !== null && a.due_date !== dueDate) report.datesResolved += 1;
    const unsupportedDeadline =
      duePhrase !== proposedDeadline || (a.due_date !== null && dueDate !== a.due_date);
    push(
      'action_item',
      a.task,
      citation,
      { ownerParticipantId: owner, dueDate, duePhrase },
      unsupportedDeadline,
    );
  }
  for (const q of output.open_questions) push('question', q.text, cite(q.segment_ids));
  for (const t of output.topics) push('topic', t, { ids: [], segments: [] });

  return { title: output.title.trim(), overview: output.overview.trim(), items, report };
}
