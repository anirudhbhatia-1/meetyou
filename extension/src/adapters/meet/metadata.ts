/**
 * Google Meet Metadata Extractor Module
 *
 * Extracts meeting title and active participant display names from the Meet UI.
 *
 * Requirements:
 * - FR-DET-04: Read meeting title and participant display names where available.
 * - PRD §13: No emails scraped in Phase 1.
 * - ARCHITECTURE §4.6: DOM text read from Meet is untrusted input.
 */

import { isSameDisplayName, normalizeDisplayName } from '../../account-storage.ts';
import { extractMeetingCode } from './detector.ts';
import {
  METADATA_SELECTORS,
  PARTICIPANT_SELECTORS,
  SPEAKER_SELECTORS,
  queryWithFallbacks,
} from './selectors.ts';

const MAX_TITLE_LENGTH = 200;
const MAX_NAME_LENGTH = 100;
const DEFAULT_TITLE = 'Untitled Meeting';

// Detects an email address anywhere in the text (PRD §13: no emails scraped in Phase 1). Not
// anchored: labels such as "Asha (asha@example.com)" must be rejected too.
const EMAIL_REGEX = /[^\s@()<>]+@[^\s@()<>]+\.[^\s@()<>]+/;

// Regex to extract name from Meet's 3-dot tile menu ("More options for <Name>")
const MORE_OPTIONS_REGEX = /(?:more_vert\s*)?More options for\s+([^,]+)/i;

// Regex to filter out Google Meet UI strings, settings, and icon labels
const UI_JUNK_REGEX =
  /(?:sound settings|visual_effects|more_vert|frame_person|reframe|effects|full video|microphone|camera|options for|backgrounds and effects)/i;

// Regex to match Meet self / status suffixes, e.g. "Gaurav (You)", "Alex (Presenting)"
// Global: Meet can stack tags ("Alex (External) (Presenting)"); a leftover tag would change the
// name and its name-derived ID.
const STATUS_SUFFIX_REGEX = /\s*\((?:you|presenting|presentation|external)\)/gi;
const SELF_SUFFIX_REGEX = /\s*\(you\)/i;
const HTML_TAGS_REGEX = /<[^>]*>/g;

// Text Meet shows in a box of its own that is never a person: times, meeting codes, toasts and
// sentences, shared-tab titles ("Plan - Google Docs"). Rules adapted from the open-source Yogurt
// recorder's Meet reader (MIT, FrigadeHQ/yogurt, callNames/parse.ts). Unlike Yogurt we do not
// require capitalised words: many Indian Google accounts have lowercase names.
const NOT_A_NAME_REGEX = /\d|[?!…:/⌘]|\.\.|\s[-–—|]\s/;
/**
 * A video tile's own label ("More options for <name>") names exactly one participant, so digits
 * and separators are allowed there: dial-ins ("+91 98765 43210"), room devices ("BLR-5F (8)") and
 * "Priya Sharma - Acme" are real participants, and dropping them would make a three-person call
 * look like a two-person one (speaker naming, S3-04).
 */
const NOT_A_TILE_NAME_REGEX = /[?!…:⌘]|\.\./;
const MEETING_CODE_REGEX = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i;
const MAX_NAME_WORDS = 7;
/** Trailing initials: "K.V.", "M.K.", "A." */
const INITIALS_REGEX = /^(\p{L}\.)+$/u;
/** Meet's own words that can stand alone like a name. */
const MEET_WORDS = new Set([
  'meet',
  'reframe',
  'captions',
  'chat',
  'people',
  'activities',
  'host controls',
  'present',
  'raise hand',
  'reactions',
  'meeting host',
  'co-host',
  'contributors',
  'in the meeting',
]);

/** A sentence ends with a period; "Jr." and initials ("A. K.") do too, so short last words pass. */
function looksLikeSentence(name: string): boolean {
  if (!name.endsWith('.')) return false;
  const last = name.split(/\s+/).at(-1) ?? '';
  if (INITIALS_REGEX.test(last)) return false;
  return last.replace(/\.$/, '').length > 2;
}

export interface ParticipantInfo {
  displayName: string;
  isSelf: boolean;
}

interface PeoplePanelParticipant extends ParticipantInfo {
  element: Element;
}

export interface ExtractParticipantsOptions {
  /** Authenticated account name so minimized PiP self-tiles still resolve `isSelf: true`. */
  readonly selfDisplayName?: string | null;
}

export interface MeetingMetadata {
  title: string;
  meetingCode: string | null;
  participants: ParticipantInfo[];
  extractedAt: number;
}

/**
 * Strips unprintable control characters without triggering ESLint no-control-regex.
 */
function stripControlCharacters(text: string): string {
  let result = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // Exclude ASCII control chars (< 32 except tab/newline), DEL (127), and C1 controls (128-159)
    if ((code >= 32 && code < 127) || code > 159 || code === 9 || code === 10 || code === 13) {
      result += text[i];
    }
  }
  return result;
}

/**
 * Sanitizes untrusted text read from the Meet DOM.
 * Strips HTML tags, control characters, excess whitespace, and caps max length.
 */
export function sanitizeUntrustedText(raw: string | null | undefined, maxLength = 200): string {
  if (raw === null || raw === undefined) {
    return '';
  }

  const noHtml = raw.replace(HTML_TAGS_REGEX, '');
  const noControls = stripControlCharacters(noHtml);
  return noControls.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

/**
 * Extracts and sanitizes the meeting title from the Meet DOM.
 * Falls back to the meeting code or "Untitled Meeting".
 */
export function extractMeetingTitle(container: ParentNode, fallbackCode?: string | null): string {
  const match = queryWithFallbacks(container, METADATA_SELECTORS.meetingTitle);

  if (match.element !== null) {
    const rawText = match.element.textContent ?? '';
    const sanitized = sanitizeUntrustedText(rawText, MAX_TITLE_LENGTH);

    // If the element has valid text that is not merely the email address
    if (sanitized.length > 0 && !EMAIL_REGEX.test(sanitized)) {
      return sanitized;
    }
  }

  if (fallbackCode !== null && fallbackCode !== undefined && fallbackCode.trim().length > 0) {
    return fallbackCode.trim();
  }

  return DEFAULT_TITLE;
}

/**
 * Cleans a participant display name by removing status tags like "(You)" or "(Presenting)"
 * and verifying it does not contain raw emails or Meet UI icon labels.
 */
export function cleanParticipantName(
  rawName: string | null | undefined,
  options: { tileLabel?: boolean } = {},
): { name: string; isSelf: boolean } | null {
  if (rawName === null || rawName === undefined) {
    return null;
  }

  // Handle "More options for <Name>" or "more_vertMore options for <Name>"
  const moreOptionsMatch = rawName.match(MORE_OPTIONS_REGEX);
  const targetText = moreOptionsMatch?.[1] !== undefined ? moreOptionsMatch[1] : rawName;

  const isSelf = SELF_SUFFIX_REGEX.test(targetText);
  const stripped = targetText.replace(STATUS_SUFFIX_REGEX, '');
  const sanitized = sanitizeUntrustedText(stripped, MAX_NAME_LENGTH);

  // Filter out empty names, single chars, email addresses, or Meet UI junk
  if (sanitized.length < 2 || EMAIL_REGEX.test(sanitized) || UI_JUNK_REGEX.test(sanitized)) {
    return null;
  }
  // Meet labels the user's own tile "You".
  if (sanitized.toLowerCase() === 'you') return { name: sanitized, isSelf: true };
  if (
    (options.tileLabel === true ? NOT_A_TILE_NAME_REGEX : NOT_A_NAME_REGEX).test(sanitized) ||
    MEETING_CODE_REGEX.test(sanitized) ||
    MEET_WORDS.has(sanitized.toLowerCase()) ||
    looksLikeSentence(sanitized) ||
    sanitized.split(/\s+/).length > MAX_NAME_WORDS
  ) {
    return null;
  }

  return { name: sanitized, isSelf };
}

export function findParentParticipantTile(element: Element): Element | null {
  if (typeof element.closest !== 'function') return null;
  for (const selector of SPEAKER_SELECTORS.participantTile.selectors) {
    try {
      const match = element.closest(selector);
      if (match !== null) return match;
    } catch {
      continue;
    }
  }
  return null;
}

function isInsideParticipantTile(node: Element): boolean {
  if (typeof node.closest !== 'function') return true;
  return findParentParticipantTile(node) !== null;
}

const TILE_OWNER_SELECTOR = '[data-participant-id], [data-requested-participant-id]';

/** Meet's ID of the participant an element sits in (its nearest ID-carrying ancestor), or null. */
function tileOwnerId(element: Element): string | null {
  if (typeof element.closest !== 'function') return null;
  try {
    const owner = element.closest(TILE_OWNER_SELECTOR);
    if (owner === null) return null;
    return (
      owner.getAttribute('data-participant-id') ??
      owner.getAttribute('data-requested-participant-id')
    );
  } catch {
    return null;
  }
}

/** FNV-1a (32-bit) as hex: stable per name within a call, not reversible at a glance. */
export function nameHash(name: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Deterministic hash ID for a participant when Meet omits `data-participant-id`. */
export const idFromName = (displayName: string): string =>
  `p_${nameHash(displayName.toLowerCase().replace(/\s+/g, ' ').trim())}`;

/** Meet's own names for a tile's person: the "More options for <name>" label and `data-self-name`. */
const STRONG_NAME_LABELS = PARTICIPANT_SELECTORS.tileNameLabel.selectors.filter(
  (selector) => selector.includes('More options for') || selector === 'div[data-self-name]',
);

/** The different people named inside an element by Meet's own per-person labels. */
export function namedPeopleIn(element: Element): { displayName: string; isSelf: boolean }[] {
  const people = new Map<string, { displayName: string; isSelf: boolean }>();
  if (typeof element.querySelectorAll !== 'function') return [];
  for (const selector of STRONG_NAME_LABELS) {
    try {
      for (const label of element.querySelectorAll(selector)) {
        const selfAttr = label.getAttribute('data-self-name');
        const cleaned = cleanParticipantName(selfAttr ?? label.getAttribute('aria-label'), {
          tileLabel: true,
        });
        if (cleaned === null) continue;
        const key = cleaned.name.toLowerCase();
        const isSelf = cleaned.isSelf || selfAttr !== null || (people.get(key)?.isSelf ?? false);
        people.set(key, { displayName: cleaned.name, isSelf });
      }
    } catch {
      continue;
    }
  }
  return [...people.values()];
}

/**
 * A "tile" that holds several people is a layout block, not a participant: without Meet's
 * participant ID on it, a tile selector (`div.oZRSLe`, the jscontroller, `data-allocation-id`) can
 * match the block around everyone.
 */
export function isGroupBlock(tile: Element): boolean {
  if (
    typeof tile.getAttribute === 'function' &&
    (tile.getAttribute('data-participant-id') !== null ||
      tile.getAttribute('data-requested-participant-id') !== null)
  ) {
    return false;
  }
  return namedPeopleIn(tile).length > 1;
}

/**
 * Whether `element` describes `tile`'s own participant, not another participant nested inside
 * it. Some tile selectors (`div.oZRSLe`, `div[data-allocation-id]`, the jscontroller) can match a
 * wrapper that holds several people: in a two-person call the user's small self view sits inside
 * the same block as the other person. Reading the first name or the self controls from such a
 * wrapper marked the other person as the user, so the call had no remote participant at all
 * (staging 2026-12-09: remote speech, empty roster).
 */
export function belongsToTile(tile: Element, element: Element): boolean {
  return tileOwnerId(element) === tileOwnerId(tile);
}

export function isSelfParticipantTile(tile: Element): boolean {
  try {
    if (typeof tile.getAttribute === 'function' && tile.getAttribute('data-self-name') !== null) {
      return true;
    }
    if (typeof tile.querySelectorAll !== 'function') {
      // Minimal elements (tests): no way to tell nesting, so the first control decides.
      return (
        typeof tile.querySelector === 'function' &&
        queryWithFallbacks(tile, PARTICIPANT_SELECTORS.selfTileControl).element !== null
      );
    }
    {
      for (const selector of PARTICIPANT_SELECTORS.selfTileControl.selectors) {
        try {
          for (const control of tile.querySelectorAll(selector)) {
            if (belongsToTile(tile, control)) return true;
          }
        } catch {
          continue;
        }
      }
    }
  } catch {
    // Ignore mock/query errors
  }
  return false;
}

/** Reads individual rows only when Meet has rendered the People panel. */
export function extractPeoplePanelParticipants(container: ParentNode): PeoplePanelParticipant[] {
  const people: PeoplePanelParticipant[] = [];
  const seen = new Set<Element>();
  for (const selector of PARTICIPANT_SELECTORS.peoplePanelList.selectors) {
    let items: Iterable<Element>;
    try {
      items = container.querySelectorAll(selector);
    } catch {
      continue;
    }
    for (const element of items) {
      if (seen.has(element)) continue;
      seen.add(element);
      const canQuery = typeof element.querySelector === 'function';
      const label = canQuery
        ? queryWithFallbacks(element, PARTICIPANT_SELECTORS.peoplePanelName).element
        : null;
      const selfName =
        typeof element.getAttribute === 'function' ? element.getAttribute('data-self-name') : null;
      const rowLabel =
        typeof element.getAttribute === 'function' ? element.getAttribute('aria-label') : null;
      const nameLabel = label?.getAttribute('aria-label') ?? label?.textContent;
      const hasActions = canQuery
        ? queryWithFallbacks(element, PARTICIPANT_SELECTORS.peoplePanelActions).element !== null
        : false;
      const fullText = element.textContent ?? '';
      const cleaned =
        cleanParticipantName(selfName ?? rowLabel, { tileLabel: true }) ??
        cleanParticipantName(nameLabel, { tileLabel: true }) ??
        cleanParticipantName(hasActions ? null : fullText);
      if (cleaned !== null) {
        people.push({
          element,
          displayName: cleaned.name,
          isSelf: cleaned.isSelf || selfName !== null || SELF_SUFFIX_REGEX.test(fullText),
        });
      }
    }
  }
  return people;
}

/**
 * Extracts participant display names from the Meet DOM.
 * Probes video tiles (with self-tile detection), tile name labels, and the People list if open.
 */
export function extractParticipants(
  container: ParentNode,
  options: ExtractParticipantsOptions = {},
): ParticipantInfo[] {
  const participantsMap = new Map<string, ParticipantInfo>();

  // Check if self-name is known from legacy data-self-name element
  let selfName: string | null = null;
  try {
    const selfEl = container.querySelector('div[data-self-name]');
    if (selfEl !== null) {
      const val = selfEl.getAttribute('data-self-name') ?? selfEl.textContent;
      const cleaned = cleanParticipantName(val);
      if (cleaned !== null) {
        selfName = normalizeDisplayName(cleaned.name) ?? cleaned.name.toLowerCase();
        participantsMap.set(selfName, {
          displayName: cleaned.name,
          isSelf: true,
        });
      }
    }
  } catch {
    // Ignore query error
  }

  let hasDomSelf = selfName !== null;
  const seenTiles = new Set<Element>();
  const selfNameTiles = new Set<Element>();
  const selfNamePanelRows = new Set<Element>();
  const selfNameLooseIds = new Set<string>();
  const recordSelfNameCandidate = (
    name: string,
    target: 'tile' | 'panel' | 'loose',
    element?: Element,
    id?: string | null,
  ): void => {
    if (!isSameDisplayName(name, options.selfDisplayName)) return;
    if (target === 'tile' && element !== undefined) selfNameTiles.add(element);
    else if (target === 'panel' && element !== undefined) selfNamePanelRows.add(element);
    else selfNameLooseIds.add(id ?? `loose:${selfNameLooseIds.size}`);
  };

  const upsert = (name: string, isSelfFlag: boolean): void => {
    const key = normalizeDisplayName(name) ?? name.toLowerCase();
    const existing = participantsMap.get(key);
    const isSelf =
      isSelfFlag || (selfName !== null && key === selfName) || (existing?.isSelf ?? false);
    if (isSelf) {
      hasDomSelf = true;
      if (selfName === null) selfName = key;
    }
    participantsMap.set(key, {
      displayName: name,
      isSelf,
    });
  };

  // 1a. Probe participant tile containers directly so modern self indicators
  // ("Backgrounds"/"Reframe") reliably mark the user's own tile as isSelf: true.
  for (const tileSelector of SPEAKER_SELECTORS.participantTile.selectors) {
    try {
      const tiles = container.querySelectorAll(tileSelector);
      for (const tile of tiles) {
        if (typeof tile.querySelectorAll !== 'function') continue;
        const inPeoplePanel =
          typeof tile.closest === 'function' &&
          PARTICIPANT_SELECTORS.peoplePanelList.selectors.some((row) => tile.closest(row) !== null);
        if (inPeoplePanel) continue;
        seenTiles.add(tile);
        if (isGroupBlock(tile)) {
          for (const person of namedPeopleIn(tile)) {
            upsert(person.displayName, person.isSelf);
            recordSelfNameCandidate(person.displayName, 'tile', tile);
          }
          continue;
        }
        const tileSelf = isSelfParticipantTile(tile);
        let foundInTile = false;
        for (const labelSelector of PARTICIPANT_SELECTORS.tileNameLabel.selectors) {
          try {
            for (const labelEl of tile.querySelectorAll(labelSelector)) {
              if (!belongsToTile(tile, labelEl)) continue;
              const raw =
                labelEl.getAttribute('data-self-name') ??
                labelEl.getAttribute('aria-label') ??
                labelEl.textContent;
              const cleaned = cleanParticipantName(raw, { tileLabel: true });
              if (cleaned !== null) {
                upsert(cleaned.name, cleaned.isSelf || tileSelf);
                recordSelfNameCandidate(cleaned.name, 'tile', tile);
                foundInTile = true;
                break;
              }
            }
            if (foundInTile) break;
          } catch {
            continue;
          }
        }
      }
    } catch {
      continue;
    }
  }

  // 1b. Probe tile name labels & tile action buttons (handles flat DOM / mocks)
  for (const selector of PARTICIPANT_SELECTORS.tileNameLabel.selectors) {
    try {
      const nodes = container.querySelectorAll(selector);
      for (const node of nodes) {
        // Never allow global non-tile UI spans to pollute participants
        if (selector.includes('span.notranslate') && !isInsideParticipantTile(node)) {
          continue;
        }
        const ariaLabel = node.getAttribute('aria-label');
        const selfAttr = node.getAttribute('data-self-name');
        const rawText = selfAttr ?? ariaLabel ?? node.textContent;
        const cleaned = cleanParticipantName(rawText, {
          tileLabel: selector.includes('More options'),
        });

        if (cleaned !== null) {
          const tile = findParentParticipantTile(node);
          const grouped = tile !== null && isGroupBlock(tile);
          upsert(
            cleaned.name,
            cleaned.isSelf ||
              selfAttr !== null ||
              (tile !== null && !grouped && isSelfParticipantTile(tile)),
          );
          if (tile !== null) {
            recordSelfNameCandidate(cleaned.name, 'tile', tile);
          } else if (!seenTiles.has(node)) {
            const nodeId =
              typeof node.getAttribute === 'function'
                ? (node.getAttribute('data-participant-id') ??
                  node.getAttribute('data-requested-participant-id'))
                : null;
            recordSelfNameCandidate(cleaned.name, 'loose', undefined, nodeId);
          }
        }
      }
    } catch {
      // Ignore individual selector query errors
    }
  }

  // 2. Probe people panel if open
  for (const { element, displayName, isSelf } of extractPeoplePanelParticipants(container)) {
    upsert(displayName, isSelf);
    recordSelfNameCandidate(displayName, 'panel', element);
  }

  // Only fall back to account displayName when DOM left self unmarked and at most one tile/row matches.
  const fallbackKey = normalizeDisplayName(options.selfDisplayName);
  const candidateCount =
    selfNameTiles.size > 0 || selfNamePanelRows.size > 0
      ? Math.max(selfNameTiles.size, selfNamePanelRows.size)
      : selfNameLooseIds.size;
  if (!hasDomSelf && fallbackKey !== null && candidateCount === 1) {
    const match = participantsMap.get(fallbackKey);
    if (match !== undefined) {
      participantsMap.set(fallbackKey, { ...match, isSelf: true });
    }
  }

  return Array.from(participantsMap.values());
}

/**
 * Convenience function to extract full metadata snapshot synchronously.
 */
export function extractMeetingMetadata(
  container: ParentNode,
  currentUrl?: string,
  options?: ExtractParticipantsOptions,
): MeetingMetadata {
  const meetingCode = extractMeetingCode(currentUrl);
  const title = extractMeetingTitle(container, meetingCode);
  const participants = extractParticipants(container, options);

  return {
    title,
    meetingCode,
    participants,
    extractedAt: Date.now(),
  };
}
