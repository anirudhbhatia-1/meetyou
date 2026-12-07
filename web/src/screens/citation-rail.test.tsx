import { ToastProvider } from '@meetyou/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { meetings, segments } from '../api/fixtures.ts';
import { createMockApi } from '../api/mock.ts';
import { ApiContext } from '../lib/api-context.ts';
import { CitationCard } from './CitationRail.tsx';

const sourceId = 'source_at_zero';
function card(ids: string[], expired = false) {
  const meeting = meetings.find((m) => m.id === 'mtg_q4_launch');
  const first = segments.mtg_q4_launch?.[0];
  if (!meeting || !first) throw new Error('Missing Q4 meeting fixture');
  const source = { ...first, id: sourceId, text: 'Opening words.', startMs: 0, endMs: 1000 };
  return renderToStaticMarkup(
    <ApiContext.Provider value={createMockApi()}>
      <ToastProvider>
        <CitationCard
          meeting={expired ? { ...meeting, recordingExpiresAt: '2000-01-01T00:00:00Z' } : meeting}
          item={{ segmentIds: ids }}
          number={1}
          segments={[source]}
          loading={false}
          loadError={false}
          onReload={vi.fn()}
          onShowInTranscript={vi.fn()}
        />
      </ToastProvider>
    </ApiContext.Provider>,
  );
}

describe('citation sources', () => {
  it('omits the time, player and transcript jump when no segment resolves', () => {
    const html = card(['missing']);
    expect(html).toContain('Where this came from');
    expect(html).toContain('This source is unavailable.');
    expect(html).not.toMatch(/0:00|Play from|Show in transcript|video-slot/);
  });

  it('keeps a valid source at zero when another ID is missing', () => {
    const html = card(['missing', sourceId]);
    expect(html).toContain('Opening words.');
    expect(html).toContain('Play from 0:00');
    expect(html).toContain('Show in transcript');
    expect(html).not.toContain('disabled');
  });

  it('keeps the quote and transcript link after a ready recording expires', () => {
    const html = card([sourceId], true);
    expect(html).toContain('Opening words.');
    expect(html).toContain('Show in transcript');
    expect(html).toContain('Recording expired');
    expect(html).toContain('disabled');
    expect(html).not.toContain('video-slot');
  });
});
