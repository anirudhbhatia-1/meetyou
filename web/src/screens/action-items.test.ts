import { describe, expect, it } from 'vitest';

import type { ActionItemRow } from '../api/types.ts';
import { actionItemsQuery, visibleActionRows } from './ActionItems.tsx';

const row = (
  id: string,
  status: 'open' | 'done',
  ownerName: string | null,
  ownedBySelf = false,
): ActionItemRow =>
  ({
    item: { id, status },
    meetingId: 'mtg_1',
    meetingTitle: 'Sync',
    ownerName,
    ownedBySelf,
  }) as ActionItemRow;

describe('Action items filters (DESIGN §14)', () => {
  it('asks the server for the status and "Assigned to me", never for everything', () => {
    expect(actionItemsQuery('open', 'everyone')).toEqual(['open', undefined]);
    expect(actionItemsQuery('open', 'me')).toEqual(['open', 'me']);
    expect(actionItemsQuery('done', 'unassigned')).toEqual(['done', undefined]);
    expect(actionItemsQuery('all', 'name:Rohit Sharma')).toEqual(['all', undefined]);
  });

  it('narrows by assignee, telling the user apart by the self flag, not the name', () => {
    const rows = [
      row('a', 'open', 'Rohit Sharma'),
      row('b', 'open', null),
      row('c', 'open', 'Rohit Sharma', true),
      row('d', 'done', 'Rohit Sharma'),
    ];
    const ids = (filter: 'open' | 'done' | 'all', owner: string) =>
      visibleActionRows(rows, filter, owner).map((r) => r.item.id);
    expect(ids('open', 'everyone')).toEqual(['a', 'b', 'c']);
    expect(ids('open', 'me')).toEqual(['c']);
    expect(ids('open', 'unassigned')).toEqual(['b']);
    expect(ids('all', 'name:Rohit Sharma')).toEqual(['a', 'd']);
  });
});
