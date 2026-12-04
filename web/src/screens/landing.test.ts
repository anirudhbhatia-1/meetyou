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
    expect(html).toContain('Google sign-in opens your library.');
    expect(html).toContain('The Zeno team provides the Chrome extension to private testers.');
    // In the hero, sign-in is the primary action and the sample is the secondary one.
    const hero = html.slice(html.indexOf('id="lp-title"'), html.indexOf('id="lp-sample"'));
    expect(hero.indexOf('btn-primary')).toBeGreaterThan(-1);
    expect(hero.indexOf('Sign in with Google')).toBeLessThan(hero.indexOf('Explore sample notes'));
    expect(html).toContain('aria-controls="lp-source" aria-pressed="true">04:12');
    expect(html).toContain('aria-controls="lp-source" aria-pressed="false">04:28');
    expect(html).toContain('id="lp-source"');
    expect(html).toContain('Rollout next sprint mein rakhte hain');
  });

  it('answers the questions people ask before recording, collapsed by default', () => {
    const html = renderToStaticMarkup(createElement(Landing, { signedIn: true }));

    expect(html.match(/<details>/g)).toHaveLength(5);
    expect(html).not.toContain('<details open');
    expect(html).toContain('including switching languages mid-sentence.');
    expect(html).toContain('access your own recordings in the library.');
    for (const question of [
      'Does anything join my call?',
      'Do others in the call need to agree?',
      'Who can see my recordings?',
      'Does it work for Hindi and Hinglish?',
      'Is it free?',
    ]) {
      expect(html).toMatch(
        new RegExp(`<summary>${question.replace('?', '\\?')}<svg[^>]*aria-hidden="true"`),
      );
    }
  });

  it('has a floating header with a closed Features menu outside the page sheet', () => {
    const html = renderToStaticMarkup(createElement(Landing, { signedIn: true }));

    // The header comes before the sheet, so it can stay on screen down to the footer.
    expect(html.indexOf('class="lp-nav"')).toBeLessThan(html.indexOf('class="lp-sheet"'));
    expect(html).toContain('aria-expanded="false" aria-controls="lp-features"');
    expect(html).toContain('id="lp-features" class="lp-menu" hidden=""');
    for (const title of ['Notes with sources', 'Live transcript', 'Your notes lead']) {
      expect(html).toContain(title);
    }
    expect(html).toContain('Ask this meeting');
    expect(html).toContain('Choose a meeting in your library and open Ask');
    expect(html).toContain(`href="${href({ screen: 'meetings' })}">Open your meetings`);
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
