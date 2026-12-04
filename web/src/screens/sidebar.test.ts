import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { NavToggle, Sidebar } from './Sidebar.tsx';

describe('sidebar toggle', () => {
  it('names the burger by what it does and points it at the sidebar', () => {
    const open = renderToStaticMarkup(
      createElement(NavToggle, { open: true, onToggle: vi.fn(), focusRef: vi.fn() }),
    );
    expect(open).toContain('aria-controls="app-nav"');
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain('aria-label="Hide sidebar"');

    const closed = renderToStaticMarkup(
      createElement(NavToggle, { open: false, onToggle: vi.fn(), focusRef: vi.fn() }),
    );
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).toContain('aria-label="Show sidebar"');
  });

  it('puts the burger before the wordmark in the sidebar head', () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, {
        route: { screen: 'settings' },
        openActions: null,
        toggle: createElement(NavToggle, { open: true, onToggle: vi.fn(), focusRef: vi.fn() }),
      }),
    );
    expect(html).toContain('id="app-nav"');
    expect(html.indexOf('nav-toggle')).toBeLessThan(html.indexOf('class="wordmark"'));
  });
});
