import { describe, expect, it } from 'vitest';

import { href, parseRoute } from '../lib/router.ts';
import { LANDING_FEATURES } from './Landing.tsx';

describe('landing page', () => {
  it('links every feature to a library screen that exists', () => {
    for (const feature of LANDING_FEATURES) {
      const target = href(feature.link.to);
      // An unknown hash falls back to Home; a feature link must never do that silently.
      expect(parseRoute(target)).toEqual(feature.link.to);
      expect(feature.link.to.screen).not.toBe('home');
      expect(feature.link.to.screen).not.toBe('welcome');
    }
  });
});
