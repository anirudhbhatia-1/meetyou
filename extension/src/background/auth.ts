import { MeResponse, TokenResponse } from '@meetyou/contracts';

import { ACCOUNT_KEY, parseAccount, type Account } from '../account-storage.ts';

export { ACCOUNT_KEY, parseAccount, type Account };

/**
 * Extension sign-in (ADR-0004 §4.1–4.3): Google authorization code + PKCE through
 * `chrome.identity.launchWebAuthFlow`, exchanged by the API for its own tokens. The refresh token
 * lives in `chrome.storage.local` (ADR-0004 §5 risk note); the access token only in
 * `chrome.storage.session` (memory, cleared with the browser session) so a restarted service worker
 * does not refresh needlessly. Only this module refreshes: rotation reuse revokes the family.
 */

const REFRESH_KEY = 'minutes.refresh';
const ACCESS_KEY = 'minutes.access';
/** Refresh this long before the access token expires. */
const EARLY_MS = 60_000;
const TIMEOUT_MS = 10_000;

interface StoredAccess {
  token: string;
  expiresAt: number;
}

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const randomString = (): string => base64url(crypto.getRandomValues(new Uint8Array(32)));

async function challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

export class SignInError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignInError';
  }
}

export interface AuthOptions {
  apiUrl: string;
  googleClientId: string;
}

export class ExtensionAuth {
  readonly #options: AuthOptions;
  #credentialRevision = 0;
  #credentialWrites = Promise.resolve();
  #refreshing: { revision: number; token: Promise<string | null> } | null = null;

  constructor(options: AuthOptions) {
    this.#options = options;
  }

  /** Interactive Google sign-in; the panel's click is the user gesture Chrome asks for. */
  async signIn(): Promise<Account> {
    const revision = this.#credentialRevision;
    const redirectUri = chrome.identity.getRedirectURL('oauth2');
    const verifier = randomString();
    const state = randomString();
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: this.#options.googleClientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      // FR-ONB-02: name and email only.
      scope: 'openid email profile',
      code_challenge: await challenge(verifier),
      code_challenge_method: 'S256',
      state,
      prompt: 'select_account',
    }).toString();
    const result = await chrome.identity.launchWebAuthFlow({
      url: url.toString(),
      interactive: true,
    });
    if (result === undefined) throw new SignInError('sign-in cancelled');
    const back = new URL(result);
    const code = back.searchParams.get('code');
    if (code === null || back.searchParams.get('state') !== state) {
      throw new SignInError('sign-in did not finish');
    }
    const tokens = TokenResponse.parse(
      await this.#post('/v1/auth/google', { code, codeVerifier: verifier, redirectUri }),
    );
    const account = await this.#profile(tokens.accessToken);
    if (revision !== this.#credentialRevision) throw new SignInError('account changed');
    const saved = await this.#writeCredentials(++this.#credentialRevision, async () => {
      // Keep the profile with its refresh token if the worker stops while saving credentials.
      await chrome.storage.session.remove(ACCESS_KEY);
      await this.#save(tokens, account);
    });
    if (!saved) throw new SignInError('account changed');
    return account;
  }

  /** A valid access token, refreshed when needed; null when signed out. */
  async accessToken(): Promise<string | null> {
    const revision = this.#credentialRevision;
    await this.#credentialWrites;
    const stored = (await chrome.storage.session.get(ACCESS_KEY))[ACCESS_KEY] as
      StoredAccess | undefined;
    if (revision !== this.#credentialRevision) return null;
    if (stored !== undefined && Date.now() < stored.expiresAt - EARLY_MS) return stored.token;
    if (this.#refreshing?.revision === revision) return this.#refreshing.token;
    const token = this.#refresh(revision).finally(() => {
      if (this.#refreshing?.token === token) this.#refreshing = null;
    });
    this.#refreshing = { revision, token };
    return token;
  }

  async signOut(): Promise<void> {
    let refreshToken: unknown;
    await this.#writeCredentials(++this.#credentialRevision, async () => {
      refreshToken = (await chrome.storage.local.get(REFRESH_KEY))[REFRESH_KEY];
      await this.#clear();
    });
    if (typeof refreshToken === 'string') {
      // Best effort: the token is already gone from this browser.
      await this.#post('/v1/auth/logout', { refreshToken }).catch(() => undefined);
    }
  }

  async #refresh(revision: number): Promise<string | null> {
    const refreshToken = (await chrome.storage.local.get(REFRESH_KEY))[REFRESH_KEY];
    if (typeof refreshToken !== 'string' || revision !== this.#credentialRevision) return null;
    let body: unknown;
    try {
      body = await this.#post('/v1/auth/refresh', { refreshToken });
    } catch (error: unknown) {
      // 400/401: expired, revoked or reused — sign in again. Anything else may pass.
      if (error instanceof HttpError && (error.status === 400 || error.status === 401)) {
        await this.#writeCredentials(revision, () => this.#clear());
        return null;
      }
      throw error;
    }
    const tokens = TokenResponse.parse(body);
    const saved = await this.#writeCredentials(revision, () => this.#save(tokens));
    return saved ? tokens.accessToken : null;
  }

  /** Populates `displayName` for already-signed-in accounts before Meet self-tile checks run. */
  async refreshProfile(accessToken?: string): Promise<Account | null> {
    const revision = this.#credentialRevision;
    const stored = parseAccount(await chrome.storage.local.get(ACCOUNT_KEY));
    if (revision !== this.#credentialRevision) return null;
    if (stored?.displayName !== undefined) return stored;
    const token = accessToken ?? (await this.accessToken());
    if (revision !== this.#credentialRevision) return null;
    if (token === null) return stored;
    const account = await this.#profile(token);
    const saved = await this.#writeCredentials(revision, () =>
      chrome.storage.local.set({ [ACCOUNT_KEY]: account }),
    );
    return saved ? account : null;
  }

  async #profile(accessToken: string): Promise<Account> {
    const response = await fetch(new URL('/v1/me', this.#options.apiUrl).href, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new HttpError('/v1/me', response.status);
    const me = MeResponse.parse(await response.json());
    const displayName = me.displayName.trim();
    return displayName === '' ? { email: me.email } : { email: me.email, displayName };
  }

  async #save(tokens: TokenResponse, account?: Account): Promise<void> {
    await chrome.storage.local.set({
      [REFRESH_KEY]: tokens.refreshToken,
      ...(account === undefined ? {} : { [ACCOUNT_KEY]: account }),
    });
    const access: StoredAccess = {
      token: tokens.accessToken,
      expiresAt: Date.parse(tokens.accessExpiresAt),
    };
    await chrome.storage.session.set({ [ACCESS_KEY]: access });
  }

  /** Wait for older writes already in progress and discard late responses for another account. */
  #writeCredentials(revision: number, write: () => Promise<void>): Promise<boolean> {
    const result = this.#credentialWrites.then(async () => {
      if (revision !== this.#credentialRevision) return false;
      await write();
      return revision === this.#credentialRevision;
    });
    this.#credentialWrites = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #clear(): Promise<void> {
    await chrome.storage.local.remove([REFRESH_KEY, ACCOUNT_KEY]);
    await chrome.storage.session.remove(ACCESS_KEY);
  }

  async #post(path: string, body: unknown): Promise<unknown> {
    const response = await fetch(new URL(path, this.#options.apiUrl).href, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new HttpError(path, response.status);
    return response.status === 204 ? null : response.json();
  }
}

export class HttpError extends Error {
  readonly status: number;
  constructor(path: string, status: number) {
    super(`${path} failed (HTTP ${status})`);
    this.name = 'HttpError';
    this.status = status;
  }
}
