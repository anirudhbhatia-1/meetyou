/**
 * Shared non-secret account profile storage key, parser, and display-name matching helpers.
 * Kept separate from OAuth/PKCE code so the Meet content script can read `displayName` without
 * bundling background auth logic.
 */

export const ACCOUNT_KEY = 'minutes.account';

/** What the side panel shows (plus displayName for Meet self-tile attribution); never the tokens. */
export interface Account {
  email: string;
  displayName?: string;
}

export function normalizeDisplayName(name: string | null | undefined): string | null {
  if (typeof name !== 'string') return null;
  const normalized = name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  return normalized === '' ? null : normalized;
}

export function isSameDisplayName(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const normA = normalizeDisplayName(a);
  return normA !== null && normA === normalizeDisplayName(b);
}

export function parseAccount(items: Record<string, unknown>): Account | null {
  const value = items[ACCOUNT_KEY];
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const email = record.email;
  if (typeof email !== 'string') return null;
  const displayName =
    typeof record.displayName === 'string' && record.displayName.trim() !== ''
      ? record.displayName.trim()
      : undefined;
  return displayName === undefined ? { email } : { email, displayName };
}
