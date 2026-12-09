import { describe, expect, it } from 'vitest';

import {
  ACCOUNT_KEY,
  isSameDisplayName,
  normalizeDisplayName,
  parseAccount,
} from './account-storage.ts';

describe('account-storage', () => {
  it('parses account records with optional displayName', () => {
    expect(parseAccount({})).toBeNull();
    expect(parseAccount({ [ACCOUNT_KEY]: null })).toBeNull();
    expect(parseAccount({ [ACCOUNT_KEY]: { email: 'gaurav@example.com' } })).toEqual({
      email: 'gaurav@example.com',
    });
    expect(
      parseAccount({
        [ACCOUNT_KEY]: { email: 'gaurav@example.com', displayName: '  Gaurav Sankhla  ' },
      }),
    ).toEqual({
      email: 'gaurav@example.com',
      displayName: 'Gaurav Sankhla',
    });
    expect(
      parseAccount({
        [ACCOUNT_KEY]: { email: 'gaurav@example.com', displayName: '   ' },
      }),
    ).toEqual({
      email: 'gaurav@example.com',
    });
  });

  it('normalizes and matches display names across spacing, casing, and Unicode compatibility forms', () => {
    expect(normalizeDisplayName('  Gaurav   Sankhla ')).toBe('gaurav sankhla');
    expect(normalizeDisplayName('   ')).toBeNull();
    expect(isSameDisplayName('Gaurav  Sankhla', 'gaurav sankhla')).toBe(true);
    expect(isSameDisplayName('Ｇaurav Sankhla', 'gaurav sankhla')).toBe(true);
    expect(isSameDisplayName('Anirudh Bhatia', 'Gaurav Sankhla')).toBe(false);
    expect(isSameDisplayName(null, 'Gaurav Sankhla')).toBe(false);
  });
});
