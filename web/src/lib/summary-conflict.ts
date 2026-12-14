import { SummaryConflictError } from '../api/types.ts';

/** DESIGN §12.2: a rewrite was asked for while another one still waits for Keep / Go back. */
export const PENDING_REWRITE_MESSAGE = 'Keep or go back to the new version first.';
/** DESIGN §12.4, §14: the item belonged to notes that were replaced; the page reloads them. */
export const STALE_NOTES_MESSAGE = 'These notes changed. Showing the latest version.';

/** The toast for a notes conflict the page resolves by reloading, or null for any other error. */
export function summaryConflictMessage(error: unknown): string | null {
  if (!(error instanceof SummaryConflictError)) return null;
  return error.code === 'pending_summary' ? PENDING_REWRITE_MESSAGE : STALE_NOTES_MESSAGE;
}
