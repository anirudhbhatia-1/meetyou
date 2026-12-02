import { parseRoster, parseSpeakerSignal } from '../messages.ts';

interface RemoteParticipant {
  participantId: string;
  displayName?: string;
}

type ObservedRemote = RemoteParticipant | 'ambiguous' | null;

export interface RemoteRoster {
  metadata: ObservedRemote;
  identified: ObservedRemote;
  hasNamedTileRoster: boolean;
}

export const EMPTY_REMOTE_ROSTER: RemoteRoster = {
  metadata: null,
  identified: null,
  hasNamedTileRoster: false,
};

export interface ParticipantName {
  displayName: string;
  isSelf: boolean;
}

const MAX_NAME = 200;

/**
 * Participants from the Meet adapter (`meet.state-changed` or the `meet.get-state` reply). DOM
 * text is untrusted: only bounded strings pass, and callers render them as text, never HTML.
 */
export function parseParticipants(value: unknown): ParticipantName[] | null {
  if (typeof value !== 'object' || value === null) return null;
  const metadata = (value as { metadata?: unknown }).metadata;
  if (typeof metadata !== 'object' || metadata === null) return null;
  const list = (metadata as { participants?: unknown }).participants;
  if (!Array.isArray(list)) return null;
  const out: ParticipantName[] = [];
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue;
    const { displayName, isSelf } = item as { displayName?: unknown; isSelf?: unknown };
    if (typeof displayName !== 'string' || displayName.trim() === '') continue;
    out.push({ displayName: displayName.trim().slice(0, MAX_NAME), isSelf: isSelf === true });
  }
  return out;
}

function nameKey(name: string): string {
  return name.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
}

// Meet tiles without a native ID use the adapter's name hash as a temporary ID.
const FALLBACK_PARTICIPANT_ID = /^p_[a-f0-9]{8}$/;

function isSameNameAlias(first: RemoteParticipant, second: RemoteParticipant): boolean {
  return (
    FALLBACK_PARTICIPANT_ID.test(first.participantId) !==
      FALLBACK_PARTICIPANT_ID.test(second.participantId) &&
    first.displayName !== undefined &&
    second.displayName !== undefined &&
    nameKey(first.displayName) === nameKey(second.displayName)
  );
}

/** A later smaller roster cannot erase evidence that this recording has multiple speakers. */
export function observeRemoteParticipants(
  roster: RemoteRoster,
  source: 'metadata' | 'identified',
  participants: readonly RemoteParticipant[],
  hasNamedTileRoster = false,
): RemoteRoster {
  let remote = roster[source];
  if (source === 'identified' && new Set(participants.map((p) => p.participantId)).size > 1) {
    remote = 'ambiguous';
  }
  for (const participant of participants) {
    if (remote === 'ambiguous') break;
    if (remote === null) {
      remote = participant;
    } else if (remote.participantId === participant.participantId) {
      if (participant.displayName !== undefined) remote = participant;
    } else if (source === 'identified' && isSameNameAlias(remote, participant)) {
      if (FALLBACK_PARTICIPANT_ID.test(remote.participantId)) remote = participant;
    } else {
      remote = 'ambiguous';
    }
  }
  return {
    ...roster,
    [source]: remote,
    hasNamedTileRoster: roster.hasNamedTileRoster || hasNamedTileRoster,
  };
}

export function metadataRemotes(participants: readonly ParticipantName[]): RemoteParticipant[] {
  return participants
    .filter((p) => !p.isSelf)
    .map((p) => ({ participantId: nameKey(p.displayName), displayName: p.displayName }));
}

export function parseRemoteObservation(
  value: unknown,
): { participants: RemoteParticipant[]; at: number; hasNamedTileRoster: boolean } | null {
  if (typeof value !== 'object' || value === null || !('type' in value)) return null;
  if (value.type === 'meet.roster') {
    const roster = parseRoster({ ...value });
    return roster === null
      ? null
      : { ...roster, hasNamedTileRoster: roster.participants.length > 0 };
  }
  if (value.type !== 'meet.speaker-active' || !('isSelf' in value) || value.isSelf !== false) {
    return null;
  }
  const speaker = parseSpeakerSignal({ ...value });
  if (speaker === null) return null;
  const { participantId, displayName, at } = speaker;
  return {
    participants: [{ participantId, ...(displayName !== undefined ? { displayName } : {}) }],
    at,
    hasNamedTileRoster: false,
  };
}

export function soleRemoteName({
  metadata,
  identified,
  hasNamedTileRoster,
}: RemoteRoster): string | undefined {
  if (metadata === 'ambiguous' || identified === 'ambiguous') return undefined;
  if (
    metadata?.displayName !== undefined &&
    identified?.displayName !== undefined &&
    nameKey(metadata.displayName) !== nameKey(identified.displayName)
  ) {
    return undefined;
  }
  return (hasNamedTileRoster ? identified : metadata)?.displayName;
}

export function speakerLabel(cluster: string | null, remoteName: string | undefined): string {
  if (remoteName !== undefined) return remoteName;
  const n = cluster === null ? undefined : /^spk_(\d+)$/.exec(cluster)?.[1];
  return n === undefined ? 'Them' : `Speaker ${n}`;
}
