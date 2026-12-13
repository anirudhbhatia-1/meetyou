import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ACCOUNT_KEY } from '../account-storage.ts';
import { ExtensionAuth } from './auth.ts';

const REFRESH_KEY = 'minutes.refresh';
const redirectUrl = 'https://extension.test/oauth2';
const accountA = { email: 'first@example.test', displayName: 'First' };
const accountB = { email: 'second@example.test', displayName: 'Second' };

const auth = () => new ExtensionAuth({ apiUrl: 'https://example.test', googleClientId: 'test' });
const expiry = () => new Date(Date.now() + 600_000).toISOString();
const tokens = (id: string) =>
  Response.json({
    accessToken: `access-${id}`,
    accessExpiresAt: expiry(),
    refreshToken: `refresh-${id}`,
    refreshExpiresAt: expiry(),
  });
const profile = (account: typeof accountA) =>
  Response.json({ ...account, userId: 'user', workspaceId: 'workspace' });

let local: Record<string, unknown>;
let session: Record<string, unknown>;

function storage(values: Record<string, unknown>) {
  return {
    get: async () => ({ ...values }),
    set: async (update: Record<string, unknown>) => {
      Object.assign(values, update);
    },
    remove: async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) Reflect.deleteProperty(values, key);
    },
  };
}

beforeEach(() => {
  local = { [REFRESH_KEY]: 'refresh-a', [ACCOUNT_KEY]: { email: accountA.email } };
  session = {};
  vi.stubGlobal('chrome', {
    storage: { local: storage(local), session: storage(session) },
    identity: {
      getRedirectURL: () => redirectUrl,
      launchWebAuthFlow: async ({ url }: { url: string }) => {
        const result = new URL(redirectUrl);
        result.searchParams.set('code', 'signed-in');
        result.searchParams.set('state', new URL(url).searchParams.get('state') ?? '');
        return result.href;
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('keeps the new credentials and profile when previous account requests finish late', async () => {
  let finishRefresh: (response: Response) => void = () => undefined;
  let finishProfile: (response: Response) => void = () => undefined;
  const oldRefresh = new Promise<Response>((resolve) => {
    finishRefresh = resolve;
  });
  const oldProfile = new Promise<Response>((resolve) => {
    finishProfile = resolve;
  });
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === '/v1/auth/refresh') return oldRefresh;
    if (path === '/v1/auth/google') return tokens('b');
    if (path === '/v1/me')
      return new Headers(init?.headers).get('authorization') === 'Bearer access-a'
        ? oldProfile
        : profile(accountB);
    throw new Error(`Unexpected path: ${path}`);
  });
  vi.stubGlobal('fetch', fetch);
  const account = auth();
  const refreshing = account.accessToken();
  const loadingProfile = account.refreshProfile('access-a');
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));

  await expect(account.signIn()).resolves.toEqual(accountB);
  finishRefresh(tokens('a-rotated'));
  finishProfile(profile(accountA));

  await expect(refreshing).resolves.toBeNull();
  await expect(loadingProfile).resolves.toBeNull();
  expect(local).toEqual({ [REFRESH_KEY]: 'refresh-b', [ACCOUNT_KEY]: accountB });
  await expect(account.accessToken()).resolves.toBe('access-b');
});

it('does not restore credentials after sign-out when a refresh is still in flight', async () => {
  let finishRefresh: (response: Response) => void = () => undefined;
  const oldRefresh = new Promise<Response>((resolve) => {
    finishRefresh = resolve;
  });
  const fetch = vi.fn(async (url: string) =>
    new URL(url).pathname === '/v1/auth/refresh' ? oldRefresh : new Response(null, { status: 204 }),
  );
  vi.stubGlobal('fetch', fetch);
  const account = auth();
  const refreshing = account.accessToken();
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());

  await account.signOut();
  finishRefresh(tokens('a-rotated'));

  await expect(refreshing).resolves.toBeNull();
  expect(local).toEqual({});
  expect(session).toEqual({});
});
