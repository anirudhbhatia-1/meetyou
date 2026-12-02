import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import process from 'node:process';

import { runGuest } from './bot.ts';
import { localTarget, stagingTarget } from './media.ts';
import { canonicalMeetUrl, type Page } from './meet.ts';

const CHROME_LINUX_PATH = '/opt/google/chrome/chrome';

/**
 * Flags for a Linux container: software video decode in the renderer (`--in-process-gpu`),
 * autoplay for remote audio, no device prompts, and English UI copy. Automation markers are left
 * as they are: ADR-0010 §5 forbids disguising the bot to get past Meet's controls.
 */
export const JOIN_BROWSER_ARGS = [
  '--disable-gpu',
  '--in-process-gpu',
  '--autoplay-policy=no-user-gesture-required',
  '--use-fake-ui-for-media-stream',
  '--use-file-for-fake-video-capture=/dev/null',
  '--disable-features=IsolateOrigins,site-per-process,VizDisplayCompositor',
  '--disable-site-isolation-trials',
  '--lang=en-US',
  '--accept-lang=en-US,en',
] as const;

type Context = {
  addInitScript(fn: () => void): Promise<void>;
  newPage(): Promise<Page>;
  close(): Promise<void>;
};

type Browser = {
  newContext(options: {
    locale: 'en-US';
    timezoneId: string;
    viewport: { width: number; height: number };
    permissions: string[];
  }): Promise<Context>;
  close(): Promise<void>;
};

export type ProxyConfig = {
  server: string;
  username?: string;
  password?: string;
};

export type LaunchOptions = {
  headless: false;
  chromiumSandbox: true;
  timeout: number;
  args: string[];
  channel?: 'chrome';
  proxy?: ProxyConfig;
};

type Chromium = {
  launch(options: LaunchOptions): Promise<Browser>;
};

type DiagnosticPage = Page & {
  frames?: () => { url(): string }[];
};

function parseProxyConfig(env: NodeJS.ProcessEnv): ProxyConfig | undefined {
  const raw = env.BOT_PROXY_SERVER?.trim();
  if (!raw) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('invalid_BOT_PROXY_SERVER');
  }
  if (!['http:', 'https:', 'socks5:'].includes(parsed.protocol) || parsed.hostname === '') {
    throw new Error('invalid_BOT_PROXY_SERVER');
  }
  if (parsed.username || parsed.password) throw new Error('proxy_credentials_must_use_env');
  const username = env.BOT_PROXY_USERNAME?.trim();
  const password = env.BOT_PROXY_PASSWORD;
  return {
    server: parsed.origin,
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
  };
}

export function buildLaunchOptions(
  env: NodeJS.ProcessEnv = process.env,
  hasChrome: boolean = existsSync(CHROME_LINUX_PATH),
): LaunchOptions {
  const requested = env.BOT_BROWSER_CHANNEL?.trim().toLowerCase();
  let channel: 'chrome' | undefined;
  if (requested === 'chrome') channel = 'chrome';
  else if (requested === 'chromium') channel = undefined;
  else if (requested !== undefined && requested !== '')
    throw new Error('invalid_BOT_BROWSER_CHANNEL');
  else if (hasChrome) channel = 'chrome';

  const proxy = parseProxyConfig(env);
  return {
    headless: false,
    chromiumSandbox: true,
    timeout: 30_000,
    args: [...JOIN_BROWSER_ARGS],
    ...(channel !== undefined ? { channel } : {}),
    ...(proxy !== undefined ? { proxy } : {}),
  };
}

function expectSetting(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`missing_${name}`);
  return value;
}

async function logJoinDiagnostics(page: DiagnosticPage, channel: string): Promise<void> {
  try {
    const recaptchaFrames = (page.frames?.() ?? []).filter((f) =>
      f.url().includes('/recaptcha/'),
    ).length;
    const probe = await page.evaluate(() => {
      const recaptcha = Array.from(document.querySelectorAll('iframe[src*="recaptcha"]')).some(
        (el) => {
          const rect = el.getBoundingClientRect();
          return rect.width >= 40 && rect.height >= 20;
        },
      );
      return {
        webdriver: navigator.webdriver,
        hasChrome: typeof (window as unknown as { chrome?: unknown }).chrome === 'object',
        visibleRecaptcha: recaptcha,
        hasNameInput:
          document.querySelector(
            'input[placeholder*="name" i], input[aria-label*="your name" i]',
          ) !== null,
      };
    }, undefined);
    console.info(
      JSON.stringify({
        meeting: 'join_diagnostics',
        channel,
        recaptchaFrames,
        ...probe,
      }),
    );
  } catch {
    // Diagnostics are best-effort; never mask the original join error.
  }
}

async function main() {
  const url = canonicalMeetUrl(expectSetting('BOT_MEET_URL'));
  if (expectSetting('BOT_CONSENT') !== 'consented-test') throw new Error('test_consent_required');
  const mode = expectSetting('BOT_MODE');
  const capMs = Number(process.env.BOT_MAX_RECORDING_MS ?? 10_800_000);
  if (!Number.isSafeInteger(capMs) || capMs < 1_000 || capMs > 10_800_000) {
    throw new Error('invalid_BOT_MAX_RECORDING_MS');
  }
  let getTarget;
  if (mode === 'local') {
    const host = expectSetting('BOT_LOCAL_GATEWAY');
    getTarget = () => localTarget(host);
  } else if (mode === 'staging') {
    const target = stagingTarget({
      sessionId: expectSetting('BOT_SESSION_ID'),
      streamUrl: expectSetting('BOT_STREAM_URL'),
      origin: expectSetting('BOT_RUNNER_ORIGIN'),
      tokenFile: expectSetting('BOT_TOKEN_FILE'),
    });
    getTarget = () => Promise.resolve(target);
  } else {
    throw new Error('invalid_BOT_MODE');
  }

  const moduleUrl = pathToFileURL(expectSetting('BOT_PLAYWRIGHT_ENTRY')).href;
  const { chromium } = (await import(moduleUrl)) as { chromium: Chromium };
  const stop = new AbortController();
  const cancel = () => stop.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  let browser: Browser | undefined;
  let admitted = false;
  try {
    const launchOptions = buildLaunchOptions();
    const channel = launchOptions.channel ?? 'chromium';
    console.info(
      JSON.stringify({
        meeting: 'launching_browser',
        channel,
        proxied: launchOptions.proxy !== undefined,
      }),
    );
    browser = await chromium.launch(launchOptions);
    stop.signal.throwIfAborted();
    const context = await browser.newContext({
      locale: 'en-US',
      timezoneId: process.env.BOT_TIMEZONE?.trim() || 'Asia/Kolkata',
      viewport: { width: 1280, height: 720 },
      permissions: [],
    });
    const page = await context.newPage();
    const closeOnLobbyStop = () => void browser?.close().catch(() => undefined);
    stop.signal.addEventListener('abort', closeOnLobbyStop, { once: true });
    try {
      await runGuest({
        page,
        url,
        getTarget() {
          admitted = true;
          stop.signal.removeEventListener('abort', closeOnLobbyStop);
          return getTarget();
        },
        signal: stop.signal,
        capMs,
      });
    } catch (error: unknown) {
      if (!admitted && !stop.signal.aborted) await logJoinDiagnostics(page, channel);
      throw error;
    }
  } catch (error: unknown) {
    if (!stop.signal.aborted || admitted) throw error;
    console.info(JSON.stringify({ meeting: 'cancelled' }));
  } finally {
    await browser?.close();
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
}

const isEntry =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isEntry) {
  main().catch((error: unknown) => {
    const code =
      error instanceof Error && /^[a-zA-Z][a-zA-Z0-9_]+$/.test(error.message)
        ? error.message
        : 'guest_runner_failed';
    console.error(JSON.stringify({ meeting: code }));
    process.exitCode = 1;
  });
}
