/**
 * Google Meet Active-Speaker Signal Module (S1-08)
 *
 * Observes visual active-speaker cues in Google Meet's DOM (speaking waves, volume
 * indicators, and tile outlines) to attribute speaker turns (PRD FR-SPK-03).
 *
 * Requirements:
 * - FR-SPK-03: Map clusters to participant names using Meet active-speaker signals (DOM).
 * - ARCHITECTURE §4.6: DOM text read from Meet is untrusted input.
 * - AGENTS §7: Logs must not contain participant names or emails; log IDs and counts only.
 */

import { isSameDisplayName } from '../../account-storage.ts';
import {
  belongsToTile,
  cleanParticipantName,
  extractPeoplePanelParticipants,
  findParentParticipantTile,
  isSelfParticipantTile,
} from './metadata.ts';
import { PARTICIPANT_SELECTORS, SPEAKER_SELECTORS } from './selectors.ts';

export interface ActiveSpeakerInfo {
  readonly participantId: string;
  readonly displayName?: string;
  readonly isSelf: boolean;
}

export interface ActiveSpeakerEvent {
  readonly speaker: ActiveSpeakerInfo;
  readonly at: number;
}

export interface SpeakerDetectionOptions {
  readonly selfDisplayName?: string | null;
}

/** A continuing speaker is reported again this often. */
export const DEFAULT_HEARTBEAT_MS = 1_000;

export interface ActiveSpeakerObserverOptions {
  readonly throttleMs?: number;
  readonly silenceResetMs?: number;
  /** Repeat a signal this often while the same person keeps talking. */
  readonly heartbeatMs?: number;
  readonly selfDisplayName?: string | null | (() => string | null | undefined);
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

/** Meet's own names for a tile's person: the "More options for <name>" label and `data-self-name`. */
const STRONG_NAME_LABELS = PARTICIPANT_SELECTORS.tileNameLabel.selectors.filter(
  (selector) => selector.includes('More options for') || selector === 'div[data-self-name]',
);

/** The different people named inside an element by Meet's own per-person labels. */
function namedPeopleIn(element: Element): { displayName: string; isSelf: boolean }[] {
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
 * match the block around everyone. Read as one tile it took the first name and the user's own
 * controls, so the other person became "self" and the call had no remote participant (staging
 * 2026-12-09). Such a block is read person by person instead.
 */
function isGroupBlock(tile: Element): boolean {
  if (
    tile.getAttribute('data-participant-id') !== null ||
    tile.getAttribute('data-requested-participant-id') !== null
  ) {
    return false;
  }
  return namedPeopleIn(tile).length > 1;
}

const idFromName = (displayName: string): string =>
  `p_${nameHash(displayName.toLowerCase().replace(/\s+/g, ' ').trim())}`;

/** Inside a group block: the person whose own part of the page holds `element`, if it is clear. */
function personAround(element: Element, block: Element): ActiveSpeakerInfo | null {
  let current: Element | null = element;
  while (current !== null) {
    const people = namedPeopleIn(current);
    if (people.length > 1) return null;
    const [only] = people;
    if (only !== undefined) {
      return { participantId: idFromName(only.displayName), ...only };
    }
    if (current === block) return null;
    current = current.parentElement ?? null;
  }
  return null;
}

/**
 * Extracts participant identity from a video tile element.
 */
function extractTileIdentity(tile: Element): ActiveSpeakerInfo | null {
  if (isGroupBlock(tile)) return null;
  // Participant IDs follow people for the call. Meet reassigns allocation IDs as people move.
  const participantId =
    tile.getAttribute('data-participant-id') ?? tile.getAttribute('data-requested-participant-id');

  // Extract display name from tile label buttons or text.
  let displayName: string | undefined;
  let isSelf = isSelfParticipantTile(tile);

  for (const selector of PARTICIPANT_SELECTORS.tileNameLabel.selectors) {
    try {
      const elements = tile.querySelectorAll(selector);
      for (const labelEl of elements) {
        // A wrapper tile must not take the name of a participant nested inside it.
        if (!belongsToTile(tile, labelEl)) continue;
        const raw =
          labelEl.getAttribute('data-self-name') ??
          labelEl.getAttribute('aria-label') ??
          labelEl.textContent;
        const cleaned = cleanParticipantName(raw, { tileLabel: true });
        if (cleaned !== null) {
          displayName = cleaned.name;
          if (cleaned.isSelf) {
            isSelf = true;
          }
          break;
        }
      }
      if (displayName !== undefined) {
        break;
      }
    } catch {
      continue;
    }
  }

  // Without an ID attribute, derive a deterministic ID from a hash of the name, so the ID itself
  // never carries the name into logs or events (AGENTS §7).
  const resolvedId =
    participantId !== null
      ? participantId
      : displayName !== undefined
        ? `p_${nameHash(displayName.toLowerCase().replace(/\s+/g, ' ').trim())}`
        : null;

  if (resolvedId === null) {
    return null;
  }

  return {
    participantId: resolvedId,
    displayName,
    isSelf,
  };
}

/**
 * Marks a single tile as `isSelf` from `selfDisplayName` only when Meet's DOM left self unmarked
 * and exactly one participant matches that name (so duplicate names never misclassify remotes).
 */
function applySelfDisplayNameFallback(
  people: ActiveSpeakerInfo[],
  selfDisplayName: string | null | undefined,
): ActiveSpeakerInfo[] {
  if (selfDisplayName === undefined || selfDisplayName === null || people.some((p) => p.isSelf)) {
    return people;
  }
  let matchIndex = -1;
  for (let i = 0; i < people.length; i++) {
    if (isSameDisplayName(people[i]?.displayName, selfDisplayName)) {
      if (matchIndex !== -1) return people;
      matchIndex = i;
    }
  }
  if (matchIndex === -1) return people;
  return people.map((person, index) =>
    index === matchIndex ? { ...person, isSelf: true } : person,
  );
}

/**
 * Detects currently active speakers in the Google Meet DOM.
 * Returns an array of active speaker records.
 */
export function detectActiveSpeakers(
  container: ParentNode,
  options?: SpeakerDetectionOptions,
): ActiveSpeakerInfo[] {
  const speakers: ActiveSpeakerInfo[] = [];
  const seenIds = new Set<string>();

  for (const selector of SPEAKER_SELECTORS.speakingIndicator.selectors) {
    try {
      const elements = container.querySelectorAll(selector);
      for (const el of elements) {
        // If element is explicitly marked as not speaking, skip
        if (el.getAttribute('data-is-speaking') === 'false') {
          continue;
        }

        const tile = findParentParticipantTile(el);
        const identity =
          tile === null
            ? extractTileIdentity(el)
            : isGroupBlock(tile)
              ? personAround(el, tile)
              : extractTileIdentity(tile);

        if (identity !== null && !seenIds.has(identity.participantId)) {
          seenIds.add(identity.participantId);
          speakers.push(identity);
        }
      }
    } catch {
      continue;
    }
  }

  if (!speakers.some((speaker) => !speaker.isSelf)) return speakers;
  const panel = extractPeoplePanelParticipants(container);
  const selfName = options?.selfDisplayName ?? null;
  if (panel.length === 0 && selfName === null) return speakers;
  if (!panel.some((person) => person.isSelf) && selfName === null) return speakers;

  const domRoster = collectRoster(container, panel);
  const roster =
    domRoster.length === 0
      ? domRoster
      : applySelfDisplayNameFallback(domRoster, options?.selfDisplayName);
  const hasRosterSelf = roster.some((person) => person.isSelf) || panel.some((p) => p.isSelf);
  const reconciled = speakers.map((speaker) => {
    const identified = roster.find((person) => person.participantId === speaker.participantId);
    if (identified?.isSelf) return { ...speaker, isSelf: true };

    const name = speaker.displayName?.toLowerCase();
    if (name === undefined || speaker.participantId !== `p_${nameHash(name)}`) return speaker;
    if (panel.filter((person) => person.displayName.toLowerCase() === name).length !== 1) {
      return speaker;
    }
    const sameName = roster.filter((person) => person.displayName?.toLowerCase() === name);
    return sameName.length === 1 && sameName[0]?.isSelf ? { ...speaker, isSelf: true } : speaker;
  });
  return domRoster.length === 0 && !hasRosterSelf
    ? applySelfDisplayNameFallback(reconciled, options?.selfDisplayName)
    : reconciled;
}

/**
 * The visible meeting roster (FR-DET-04), preferring tile identities to keep the same IDs as
 * active-speaker signals. The People panel also lists participants whose tiles aren't visible.
 */
export function detectParticipantTiles(
  container: ParentNode,
  options?: SpeakerDetectionOptions,
): ActiveSpeakerInfo[] {
  const panel = extractPeoplePanelParticipants(container);
  return applySelfDisplayNameFallback(collectRoster(container, panel), options?.selfDisplayName);
}

/** How many elements any tile selector matches (diagnostics; 0 means Meet changed its tiles). */
export function tileElementCount(container: ParentNode): number {
  const seen = new Set<Element>();
  for (const selector of SPEAKER_SELECTORS.participantTile.selectors) {
    try {
      for (const tile of container.querySelectorAll(selector)) seen.add(tile);
    } catch {
      continue;
    }
  }
  return seen.size;
}

function collectRoster(
  container: ParentNode,
  panel: ReturnType<typeof extractPeoplePanelParticipants>,
): ActiveSpeakerInfo[] {
  const people = new Map<string, ActiveSpeakerInfo>();
  const groupBlocks: Element[] = [];
  for (const selector of SPEAKER_SELECTORS.participantTile.selectors) {
    try {
      for (const tile of container.querySelectorAll(selector)) {
        if (
          typeof tile.closest === 'function' &&
          PARTICIPANT_SELECTORS.peoplePanelList.selectors.some((row) => tile.closest(row))
        ) {
          continue;
        }
        if (isGroupBlock(tile)) {
          groupBlocks.push(tile);
          continue;
        }
        const identity = extractTileIdentity(tile);
        if (identity === null || people.get(identity.participantId)?.displayName !== undefined) {
          continue;
        }
        people.set(identity.participantId, identity);
      }
    } catch {
      continue;
    }
  }
  // People only found inside a group block: one entry each, unless a real tile already has them.
  for (const block of groupBlocks) {
    for (const person of namedPeopleIn(block)) {
      const name = person.displayName.toLowerCase();
      const known = [...people.values()].find((p) => p.displayName?.toLowerCase() === name);
      if (known !== undefined) {
        if (person.isSelf && !known.isSelf) {
          people.set(known.participantId, { ...known, isSelf: true });
        }
        continue;
      }
      const participantId = idFromName(person.displayName);
      people.set(participantId, { participantId, ...person });
    }
  }
  const unidentified = new Map<string, ActiveSpeakerInfo | null>();
  const stableIdsByName = new Map<string, Set<string>>();
  for (const { element, displayName, isSelf } of panel) {
    const name = displayName.toLowerCase();
    const fallbackId = `p_${nameHash(name)}`;
    const id =
      element.getAttribute('data-participant-id') ||
      element.getAttribute('data-requested-participant-id');
    if (id) {
      const tile = people.get(id);
      people.set(id, {
        participantId: id,
        displayName: tile?.displayName ?? displayName,
        isSelf: isSelf || (tile?.isSelf ?? false),
      });
      const ids = stableIdsByName.get(name) ?? new Set<string>();
      ids.add(id);
      stableIdsByName.set(name, ids);
    } else {
      // A name alone cannot disambiguate rows with the same label or override a tile identity.
      unidentified.set(
        name,
        unidentified.has(name) ? null : { participantId: fallbackId, displayName, isSelf },
      );
    }
  }

  for (const [name, ids] of stableIdsByName) {
    const fallbackId = `p_${nameHash(name)}`;
    const fallback = people.get(fallbackId);
    if (fallback?.displayName?.toLowerCase() !== name || ids.has(fallbackId)) continue;
    people.delete(fallbackId);
    // A self-marked hash tile can only identify a panel row when it has one possible match.
    if (fallback.isSelf && ids.size === 1 && !unidentified.has(name)) {
      const sameName = [...people.values()].filter(
        (entry) => entry.displayName?.toLowerCase() === name,
      );
      const match = sameName[0];
      if (sameName.length === 1 && match !== undefined && ids.has(match.participantId)) {
        people.set(match.participantId, { ...match, isSelf: true });
      }
    }
  }

  for (const [name, person] of unidentified) {
    if (person === null || stableIdsByName.has(name)) continue;
    const sameName = [...people.values()].filter(
      (entry) => entry.displayName?.toLowerCase() === name,
    );
    const match = sameName[0];
    if (sameName.length === 0 && !people.has(person.participantId)) {
      people.set(person.participantId, person);
    } else if (sameName.length === 1 && match !== undefined && person.isSelf) {
      people.set(match.participantId, { ...match, isSelf: true });
    }
  }
  return [...people.values()].filter((person) => person.displayName !== undefined);
}

/**
 * Observes active-speaker changes in the Google Meet DOM.
 * Throttles rapid animation mutations and notifies for every participant who begins talking, then
 * again about every `heartbeatMs` while they keep talking. The pipeline names each transcript line
 * from these signals (S3-04), so a person must be reported even when another tile is also marked
 * (the user's own tile often comes first), and a long turn must keep being reported.
 *
 * Returns a teardown function to disconnect the observer.
 */
export function observeActiveSpeakers(
  container: Document,
  onSpeakerActive: (event: ActiveSpeakerEvent) => void,
  options: ActiveSpeakerObserverOptions = {},
): () => void {
  const throttleMs = options.throttleMs ?? 200;
  const silenceResetMs = options.silenceResetMs ?? 1500;
  // Every second (was 2 s): a busy 10-tile Meet tab delays timers, and the naming steps drop a
  // name once marks are a few seconds apart (docs/TRANSCRIPTION_SCALE_PLAN.md step 2).
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;

  /** Who is talking now: when their mark was last seen and last reported. */
  const talking = new Map<string, { seenAt: number; sentAt: number }>();
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let isEvaluating = false;

  function evaluate(): void {
    isEvaluating = false;
    const now = Date.now();
    const selfDisplayName =
      typeof options.selfDisplayName === 'function'
        ? options.selfDisplayName()
        : options.selfDisplayName;
    for (const [id, state] of talking) {
      if (now - state.seenAt > silenceResetMs) talking.delete(id);
    }
    for (const speaker of detectActiveSpeakers(container, { selfDisplayName })) {
      const state = talking.get(speaker.participantId);
      if (state === undefined || now - state.sentAt >= heartbeatMs) {
        talking.set(speaker.participantId, { seenAt: now, sentAt: now });
        onSpeakerActive({ speaker, at: now });
      } else {
        state.seenAt = now;
      }
    }
  }

  function scheduleEvaluation(): void {
    if (isEvaluating) return;
    isEvaluating = true;

    if (timerId !== null) {
      clearTimeout(timerId);
    }
    timerId = setTimeout(evaluate, throttleMs);
  }

  // Initial evaluation
  evaluate();
  // A steady talker may not change the DOM, so check now and then while anyone is talking.
  const heartbeat =
    typeof setInterval === 'undefined'
      ? null
      : setInterval(() => {
          if (talking.size > 0) evaluate();
        }, heartbeatMs / 2);

  if (typeof MutationObserver === 'undefined') {
    return () => {
      if (timerId !== null) clearTimeout(timerId);
      if (heartbeat !== null) clearInterval(heartbeat);
    };
  }

  const observer = new MutationObserver(() => {
    scheduleEvaluation();
  });

  const target = container.body ?? container.documentElement ?? container;
  try {
    observer.observe(target, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-is-speaking', 'data-active-speaker', 'data-tile-speaker', 'class'],
    });
  } catch {
    // Graceful fallback if target observation fails
  }

  return () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (heartbeat !== null) clearInterval(heartbeat);
    observer.disconnect();
  };
}
