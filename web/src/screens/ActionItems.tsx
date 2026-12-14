import { useRef, useState } from 'react';

import {
  Banner,
  Button,
  Card,
  Checkbox,
  Segmented,
  SkeletonRows,
  UnverifiedChip,
  useToast,
} from '@meetyou/ui';
import type { ActionItemRow } from '../api/types.ts';
import { useAnalytics } from '../lib/analytics.ts';
import { useApi } from '../lib/api-context.ts';
import { formatDue } from '../lib/format.ts';
import { href } from '../lib/router.ts';
import { summaryConflictMessage } from '../lib/summary-conflict.ts';
import { useAsync } from '../lib/useAsync.ts';

type Filter = 'open' | 'done' | 'all';
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'done', label: 'Done' },
  { value: 'all', label: 'All' },
];

/** Assignee choices (DESIGN §14): `everyone`, `me`, `unassigned`, or `name:{display name}`. */
export type OwnerFilter = string;

/**
 * What the server filters: the status, and "Assigned to me" (`owner=me`). Unassigned and a named
 * person are narrowed in the page from that list, so no view downloads every item ever made.
 */
export function actionItemsQuery(filter: Filter, owner: OwnerFilter): [Filter, 'me' | undefined] {
  return [filter, owner === 'me' ? 'me' : undefined];
}

/** The rows a view shows. The recording's self flag decides "me", whatever the display name. */
export function visibleActionRows(
  rows: readonly ActionItemRow[],
  filter: Filter,
  owner: OwnerFilter,
): ActionItemRow[] {
  const ownerKey = (row: ActionItemRow) =>
    row.ownedBySelf ? 'me' : row.ownerName === null ? 'unassigned' : `name:${row.ownerName}`;
  return rows.filter(
    (row) =>
      (filter === 'all' || row.item.status === filter) &&
      (owner === 'everyone' || ownerKey(row) === owner),
  );
}

/** DESIGN §14 */
export function ActionItems({
  initialOwner,
  onChanged,
}: {
  initialOwner: 'everyone' | 'me';
  onChanged: () => void;
}) {
  const api = useApi();
  const analytics = useAnalytics();
  const toast = useToast();
  const [filter, setFilter] = useState<Filter>('open');
  const [owner, setOwner] = useState<OwnerFilter>(initialOwner);
  const [status, mine] = actionItemsQuery(filter, owner);
  const list = useAsync(() => api.listActionItems(status, mine), [status, mine]);
  const items = list.data ?? [];
  // People who own an item in a list loaded on this visit, so "Assigned to me" keeps them.
  const seen = useRef(new Set<string>());
  for (const row of items) {
    if (!row.ownedBySelf && row.ownerName !== null) seen.current.add(row.ownerName);
  }
  if (owner.startsWith('name:')) seen.current.add(owner.slice('name:'.length));
  const names = [...seen.current].sort((a, b) => a.localeCompare(b));
  const rows = visibleActionRows(items, filter, owner);

  const setStatus = async (id: string, status: 'open' | 'done'): Promise<boolean> => {
    try {
      await api.setActionItemStatus(id, status);
      analytics.track('action_item_status', { status });
    } catch (error) {
      const conflict = summaryConflictMessage(error);
      toast({ message: conflict ?? 'Couldn’t save that. Try again.' });
      // The item's notes were replaced: show the current list and count.
      if (conflict !== null) {
        list.reload();
        onChanged();
      }
      return false;
    }
    list.reload();
    onChanged();
    return true;
  };

  return (
    <div className="page">
      <header>
        <h1 className="display">Action items</h1>
        <p className="lede">
          Everything people agreed to do, from all your meetings. Tick it off when it&rsquo;s done.
        </p>
      </header>
      <div className="page-head">
        <Segmented label="Show" options={FILTERS} value={filter} onChange={setFilter} />
        <select
          aria-label="Filter by assignee"
          className="input input-compact actions-owner"
          value={owner}
          onChange={(event) => setOwner(event.currentTarget.value)}
        >
          <option value="everyone">Everyone</option>
          <option value="me">Assigned to me</option>
          <option value="unassigned">Unassigned</option>
          {names.length > 0 && (
            <optgroup label="Participants">
              {names.map((name) => (
                <option key={name} value={`name:${name}`}>
                  {name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </div>
      <Card className="actions-list">
        {list.error && list.data === undefined ? (
          // DESIGN §16: never a blank screen.
          <Banner
            tone="error"
            action={
              <Button size="sm" onClick={list.reload}>
                Try again
              </Button>
            }
          >
            Something went wrong. Try again.
          </Banner>
        ) : list.loading && list.data === undefined ? (
          <SkeletonRows />
        ) : rows.length === 0 ? (
          <p className="empty">
            {owner !== 'everyone' || filter === 'all'
              ? 'No matching action items.'
              : filter === 'done'
                ? 'Nothing ticked off yet.'
                : 'Nothing left to do. Nice.'}
          </p>
        ) : (
          <ul>
            {rows.map((row) => {
              const done = row.item.status === 'done';
              return (
                <li key={row.item.id} className="action-row">
                  <Checkbox
                    label={row.item.text}
                    checked={done}
                    onChange={(checked) => {
                      void setStatus(row.item.id, checked ? 'done' : 'open').then((saved) => {
                        if (saved && checked) {
                          toast({
                            message: 'Marked done',
                            undo: () => void setStatus(row.item.id, 'open'),
                          });
                        }
                      });
                    }}
                  />
                  <span className="action-main">
                    <span className={`action-text ${done ? 'done' : ''}`}>{row.item.text}</span>
                    {row.item.flagged && !row.item.userEdited && <UnverifiedChip />}
                    <a
                      className="meta link-muted"
                      href={href({ screen: 'detail', meetingId: row.meetingId, tab: 'notes' })}
                    >
                      {row.ownedBySelf ? 'You' : (row.ownerName ?? 'Unassigned')} · from{' '}
                      {row.meetingTitle}
                    </a>
                  </span>
                  <span className="due num">{formatDue(row.item)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
