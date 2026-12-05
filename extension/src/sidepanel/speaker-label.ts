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

export function speakerLabel(cluster: string | null, remoteName: string | undefined): string {
  if (remoteName !== undefined) return remoteName;
  const number =
    cluster === null
      ? undefined
      : /^spk_(\d+)(?:_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})?$/.exec(
          cluster,
        )?.[1];
  return number === undefined ? 'Them' : `Speaker ${number}`;
}
