import { describe, expect, it } from 'vitest';

import { emptyResultsMessage } from './Meetings.tsx';

describe('library empty results', () => {
  it('names the search and each active filter', () => {
    expect(emptyResultsMessage(' budget ', 'standup', 'team', 'Team')).toBe(
      'No Standup meetings in Team match “budget”.',
    );
    expect(emptyResultsMessage('budget', 'all', 'none')).toBe(
      'No meetings outside folders match “budget”.',
    );
  });
  it('explains a single constraint without implying that the library is empty', () => {
    expect(emptyResultsMessage('budget', 'all', 'all')).toBe('No meetings match “budget”.');
    expect(emptyResultsMessage('', 'all', 'team', 'Team')).toBe('No meetings in Team yet.');
    expect(emptyResultsMessage('', 'standup', 'all')).toBe('No Standup meetings yet.');
  });
});
