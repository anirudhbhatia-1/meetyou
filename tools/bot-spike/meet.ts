import { setTimeout as sleep } from 'node:timers/promises';

import {
  IN_CALL_SELECTORS,
  PARTICIPANT_SELECTORS,
  SPEAKER_SELECTORS,
} from '../../extension/src/adapters/meet/selectors.ts';

type Locator = {
  first(): Locator;
  isVisible(): Promise<boolean>;
  inputValue(options: { timeout: number }): Promise<string>;
  click(options: { timeout: number }): Promise<void>;
  fill(value: string, options: { timeout: number }): Promise<void>;
};

export type Page = {
  url(): string;
  close(): Promise<void>;
  goto(url: string, options: { waitUntil: 'domcontentloaded'; timeout: number }): Promise<unknown>;
  locator(selector: string): Locator;
  getByRole(role: 'button', options: { name: RegExp }): Locator;
  evaluate<T, A>(fn: (arg: A) => T, argument: A): Promise<T>;
  mouse?: { move(x: number, y: number): Promise<void> };
};

const ACTION_TIMEOUT = { timeout: 3_000 };
const ASK = /^ask to join$/i;
const JOIN = /^join now$/i;
const CONTINUE_WITHOUT_MEDIA = /^continue without (microphone|mic)( and camera)?$/i;
const DISMISS_OVERLAY = /^(got it|dismiss)$/i;
const INITIAL_TIMEOUT_MS = 45_000;
const OUTSIDE_CALL_GRACE_MS = 5_000;
const TIME_ALONE_MS = 120_000;
const IDLE_TOOLBAR_WAKE_MS = 20_000;

export type CallObservation = {
  present: boolean;
  count: number | null;
  participants: { id: string; name: string; speaking: boolean }[];
  interruption: 'blocked' | 'restricted' | 'denied' | 'timeout' | 'removed' | 'ended' | null;
};

export function canonicalMeetUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('invalid_meet_link');
  }
  if (
    url.origin !== 'https://meet.google.com' ||
    url.username ||
    url.password ||
    !/^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/.test(url.pathname)
  ) {
    throw new Error('invalid_meet_link');
  }
  return `https://meet.google.com${url.pathname.replace(/\/$/, '')}`;
}

/** Pin English UI copy so geolocation on non-US VPS hosts does not localize lobby buttons. */
export function meetJoinUrl(canonicalUrl: string): string {
  return `${canonicalUrl}?hl=en`;
}

export async function observeCall(
  page: Pick<Page, 'evaluate'>,
  phase: 'prejoin' | 'recording',
  guestName: string,
): Promise<CallObservation> {
  return page.evaluate(
    ({ leave, activeTools, tiles, names, speakers, phase, guestName }): CallObservation => {
      const visible = (el: Element) =>
        el.getClientRects().length > 0 &&
        getComputedStyle(el).visibility === 'visible' &&
        !el.closest('[aria-hidden="true"]');
      const prejoinText = phase === 'prejoin' ? document.body.innerText : '';
      const waiting =
        /please wait until a meeting host brings you into the call|asking to be let in|waiting to be admitted|waiting for (the|a) host to (join|let you in)/i.test(
          prejoinText,
        );
      const hasLeave = Array.from(document.querySelectorAll(leave)).some(visible);
      // The waiting room also has a red Leave call button. Require a full-call control to start audio.
      const present =
        hasLeave &&
        (phase === 'recording' ||
          (!waiting && Array.from(document.querySelectorAll(activeTools)).some(visible)));
      const notices = Array.from(
        document.querySelectorAll('[role="alert"], [role="dialog"], [role="status"], h1, h2'),
      )
        .filter(visible)
        .map((el) => el.textContent?.trim() ?? '');
      if (phase === 'prejoin' && !present) notices.push(prejoinText);
      let interruption: CallObservation['interruption'] = null;
      for (const text of notices) {
        if (/removed (you|from (the|this) (call|meeting))/i.test(text)) interruption = 'removed';
        else if (
          /(the )?(meeting|call) (has )?ended|ended the (meeting|call) for everyone/i.test(text)
        )
          interruption = 'ended';
        else if (
          /request to join (?:was |has been )?(?:denied|rejected)|denied (?:your |the )?request to join|didn.t let you in/i.test(
            text,
          )
        )
          interruption = 'denied';
        else if (/no one responded to your request to join/i.test(text)) interruption = 'timeout';
        else if (
          /guests (aren.t|are not) allowed|sign in to (join|continue)|not allowed to join|verify (that )?you.re (a human|not a robot)|unusual traffic/i.test(
            text,
          )
        )
          interruption = 'restricted';
        else if (/you can['’]t join this (?:video )?(?:call|meeting)\b/i.test(text))
          interruption = 'blocked';
        if (interruption !== null) break;
      }

      const people = Array.from(document.querySelectorAll('button[aria-label]'))
        .filter(visible)
        .map((el) => el.getAttribute('aria-label') ?? '');
      const countLabel = people
        .map(
          (label) =>
            /^(?=.*(?:show everyone|people|participants)).*?\b(\d+)\s*(?:participants?|people)\b/i.exec(
              label,
            )?.[1],
        )
        .find((value) => value !== undefined);
      const count = countLabel === undefined ? null : Number(countLabel);
      const participants = new Map<string, CallObservation['participants'][number]>();
      for (const tile of document.querySelectorAll(tiles)) {
        const id =
          tile.getAttribute('data-participant-id') ??
          tile.getAttribute('data-requested-participant-id');
        if (
          !visible(tile) ||
          !id ||
          id.length > 200 ||
          tile.hasAttribute('data-self-name') ||
          tile.querySelector(
            '[data-self-name], [aria-label*="Backgrounds" i], [aria-label*="Reframe" i]',
          )
        )
          continue;
        const labels = Array.from(tile.querySelectorAll(names));
        const name = labels
          .map((el) =>
            (el.getAttribute('aria-label') ?? el.textContent ?? '')
              .replace(/^more options for\s+/i, '')
              .trim(),
          )
          .find((value) => value && value.length <= 200);
        if (!name || name === guestName || /\(you\)$/i.test(name)) continue;
        const speaking = Array.from(tile.querySelectorAll(speakers)).some(visible);
        participants.set(id, { id, name, speaking });
      }
      return { present, count, participants: [...participants.values()], interruption };
    },
    {
      leave: IN_CALL_SELECTORS.leaveCallButton.selectors.slice(0, 3).join(','),
      activeTools: [
        'button[aria-label*="Show everyone" i]',
        'button[aria-label*="Chat with everyone" i]',
        'button[aria-label*="Meeting details" i]',
        'button[aria-label*="Raise hand" i]',
      ].join(','),
      tiles: SPEAKER_SELECTORS.participantTile.selectors.join(','),
      names: PARTICIPANT_SELECTORS.tileNameLabel.selectors.slice(0, 3).join(','),
      speakers: SPEAKER_SELECTORS.speakingIndicator.selectors.slice(0, 7).join(','),
      phase,
      guestName,
    },
  );
}

async function clickButtonIfVisible(page: Page, name: RegExp): Promise<boolean> {
  const button = page.getByRole('button', { name }).first();
  if (!(await button.isVisible())) return false;
  await button.click(ACTION_TIMEOUT);
  return true;
}

async function disableMedia(page: Page, kind: 'microphone' | 'camera'): Promise<void> {
  const off = page.getByRole('button', { name: new RegExp(`^turn off ${kind}\\b`, 'i') }).first();
  const on = page.getByRole('button', { name: new RegExp(`^turn on ${kind}\\b`, 'i') }).first();
  if (await off.isVisible()) await off.click(ACTION_TIMEOUT);
  if (await on.isVisible()) return;

  const alreadyOff = page
    .getByRole('button', { name: new RegExp(`\\b${kind} (is )?(off|muted)\\b`, 'i') })
    .first();
  if (await alreadyOff.isVisible()) return;

  // Some browsers without input devices show an explicit unavailable state instead of a toggle.
  const unavailable = page
    .getByRole('button', {
      name: new RegExp(
        `^(no ${kind}|couldn.t find your ${kind}|${kind} (is )?(unavailable|blocked)|${kind} problem)\\b`,
        'i',
      ),
    })
    .first();
  if (!(await unavailable.isVisible())) throw new Error(`${kind}_off_unverified`);
}

export async function joinMeeting(
  page: Page,
  url: string,
  guestName: string,
  signal: AbortSignal,
  lobbyMs = 600_000,
): Promise<void> {
  const started = performance.now();
  await page.goto(meetJoinUrl(url), { waitUntil: 'domcontentloaded', timeout: 30_000 });
  let askedAt: number | undefined;
  let movedPointer = false;
  while (!signal.aborted) {
    const current = new URL(page.url());
    if (current.hostname === 'accounts.google.com') throw new Error('guest_restricted');
    if (current.origin !== 'https://meet.google.com') throw new Error('unexpected_navigation');
    const view = await observeCall(page, 'prejoin', guestName);
    if (view.interruption !== null) throw new Error(`guest_${view.interruption}`);
    if (view.present) {
      if (askedAt === undefined) throw new Error('unexpected_admission');
      await clickButtonIfVisible(page, DISMISS_OVERLAY).catch(() => false);
      return;
    }

    const now = performance.now();
    if (askedAt === undefined) {
      if (now - started >= INITIAL_TIMEOUT_MS) throw new Error('prejoin_timeout');
      await clickButtonIfVisible(page, CONTINUE_WITHOUT_MEDIA);
      await clickButtonIfVisible(page, DISMISS_OVERLAY);
      const name = page
        .locator('input[placeholder*="name" i], input[aria-label*="your name" i]')
        .first();
      if (await name.isVisible()) {
        if (!movedPointer) {
          movedPointer = true;
          await page.mouse?.move(640, 360).catch(() => undefined);
        }
        if ((await name.inputValue(ACTION_TIMEOUT)) !== guestName) {
          await name.fill(guestName, ACTION_TIMEOUT);
        }
        const ask = page.getByRole('button', { name: ASK }).first();
        const needsAdmission = await ask.isVisible();
        const join = needsAdmission ? ask : page.getByRole('button', { name: JOIN }).first();
        if (needsAdmission || (await join.isVisible())) {
          await disableMedia(page, 'microphone');
          await disableMedia(page, 'camera');
          signal.throwIfAborted();
          await join.click(ACTION_TIMEOUT);
          askedAt = performance.now();
          console.info(
            JSON.stringify({
              meeting: needsAdmission ? 'waiting_admission' : 'joining_open_meeting',
            }),
          );
        }
      }
    } else if (now - askedAt >= lobbyMs) throw new Error('lobby_timeout');
    await sleep(500, undefined, { signal });
  }
  signal.throwIfAborted();
}

export async function watchMeeting(
  page: Page,
  guestName: string,
  signal: AbortSignal,
  update: (view: CallObservation, at: number) => void,
  clock: () => number,
  capMs: number,
): Promise<'removed' | 'ended' | 'alone' | 'limit'> {
  let absentSince: number | undefined;
  let aloneSince: number | undefined;
  let lastWake = clock();
  while (!signal.aborted) {
    const view = await observeCall(page, 'recording', guestName);
    const now = clock();
    if (view.interruption === 'removed' || view.interruption === 'ended') return view.interruption;
    if (view.present) {
      absentSince = undefined;
      update(view, now);
      if (now - lastWake >= IDLE_TOOLBAR_WAKE_MS) {
        lastWake = now;
        await page.mouse?.move(640, 360).catch(() => undefined);
      }
    } else {
      absentSince ??= now;
      if (now - absentSince >= OUTSIDE_CALL_GRACE_MS) return 'ended';
    }
    if (view.present && view.count === 1 && view.participants.length === 0) {
      aloneSince ??= now;
      if (now - aloneSince >= TIME_ALONE_MS) return 'alone';
    } else {
      aloneSince = undefined;
    }
    if (now >= capMs) return 'limit';
    await sleep(300, undefined, { signal });
  }
  throw signal.reason;
}

export async function leaveMeeting(page: Page): Promise<void> {
  try {
    const leave = page.getByRole('button', { name: /^leave call/i }).first();
    if (await leave.isVisible()) await leave.click(ACTION_TIMEOUT);
  } finally {
    await page.close();
  }
}
