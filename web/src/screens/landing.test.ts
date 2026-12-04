import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { href } from '../lib/router.ts';
import { Landing } from './Landing.tsx';

describe('landing page', () => {
  it('renders sample notes with an initially visible source before sign-in', () => {
    const html = renderToStaticMarkup(
      createElement(Landing, { signedIn: false, failed: false, busy: false, onSignIn: vi.fn() }),
    );

    expect(html).toContain('Explore sample notes');
    expect(html).toContain('Sign in with Google');
    expect(html).toContain('isn’t listed on the Chrome Web Store yet');
    expect(html).toContain('aria-controls="lp-source" aria-pressed="true">04:12');
    expect(html).toContain('aria-controls="lp-source" aria-pressed="false">04:28');
    expect(html).toContain('id="lp-source"');
    expect(html).toContain('Rollout next sprint mein rakhte hain');
  });

  it('links signed-in users to the library and its main destinations', () => {
    const html = renderToStaticMarkup(createElement(Landing, { signedIn: true }));

    expect(html).toContain('Open your library');
    expect(html).not.toContain('Sign in with Google');
    expect(html).toContain(`href="${href({ screen: 'home' })}">Open your library`);
    expect(html).toContain(`href="${href({ screen: 'meetings' })}">Meetings`);
    expect(html).toContain(`href="${href({ screen: 'actions' })}">Action items`);
    expect(html).toContain(`href="${href({ screen: 'settings' })}">Settings`);
  });
});
