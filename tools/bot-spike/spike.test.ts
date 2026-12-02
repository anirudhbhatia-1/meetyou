import { once } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

import { MemoryChunkStore } from '../../backend/apps/gateway/src/chunk-store.ts';
import { scriptedProvider } from '../../backend/apps/gateway/src/record-fixture.ts';
import { createGateway } from '../../backend/apps/gateway/src/server.ts';
import { buildLaunchOptions, JOIN_BROWSER_ARGS } from './cli.ts';
import { capturePcm, localTarget, PcmFramer, startStream } from './media.ts';
import { canonicalMeetUrl, joinMeeting, meetJoinUrl, observeCall, type Page } from './meet.ts';

describe('Hostinger bot spike', () => {
  it.each([
    ["You can't join this video call", 'blocked'],
    ['You can’t join this meeting', 'blocked'],
    ['Your request to join was denied', 'denied'],
    ['No one responded to your request to join the call', 'timeout'],
    ['Camera and microphone access denied', null],
  ])('interprets the prejoin screen %s', async (innerText, expected) => {
    vi.stubGlobal('document', { body: { innerText }, querySelectorAll: () => [] });
    try {
      const evaluate: Page['evaluate'] = async (fn, arg) => fn(arg);
      const view = await observeCall({ evaluate }, 'prejoin', 'Minutes Notetaker');
      expect(view.interruption).toBe(expected);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('normalizes only supported Meet links', () => {
    expect(canonicalMeetUrl('https://meet.google.com/abc-defg-hij/?x=1')).toBe(
      'https://meet.google.com/abc-defg-hij',
    );
    for (const url of [
      'https://meet.google.com.attacker.invalid/abc-defg-hij',
      'https://user@meet.google.com/abc-defg-hij',
      'https://meet.google.com:4430/abc-defg-hij',
      'https://meet.google.com/lookup/something',
      'http://meet.google.com/abc-defg-hij',
    ])
      expect(() => canonicalMeetUrl(url)).toThrow('invalid_meet_link');
  });

  it.each(['Ask to join', 'Join now'])(
    'enters the name to reveal %s and validates media before clicking once',
    async (joinLabel) => {
      let asked = 0;
      let typed = '';
      let micMuted = false;
      let camOff = false;
      const link = 'https://meet.google.com/abc-defg-hij';
      const page: Page = {
        url: () => link,
        goto: () => Promise.resolve(),
        close: () => Promise.resolve(),
        locator: () => locator(() => true),
        getByRole: (_role, { name }) => {
          if (name.test(joinLabel))
            return locator(
              () => typed.length > 0,
              () => {
                expect(micMuted).toBe(true);
                expect(camOff).toBe(true);
                asked++;
              },
            );
          if (name.test('Turn off microphone'))
            return locator(
              () => !micMuted,
              () => {
                micMuted = true;
              },
            );
          if (name.test('Turn off camera'))
            return locator(
              () => !camOff,
              () => {
                camOff = true;
              },
            );
          if (name.test('Turn on microphone')) return locator(() => micMuted);
          if (name.test('Turn on camera')) return locator(() => camOff);
          return locator(() => false);
        },
        evaluate: vi.fn(async () => ({
          present: asked === 1,
          count: null,
          participants: [],
          interruption: null,
        })),
      };
      function locator(visible: () => boolean, click = () => {}) {
        return {
          first() {
            return this;
          },
          isVisible: async () => visible(),
          inputValue: async () => typed,
          click: async () => click(),
          fill: async (value: string) => {
            typed = value;
          },
        };
      }
      await joinMeeting(page, link, 'Minutes Notetaker', AbortSignal.timeout(2_000));
      expect(typed).toBe('Minutes Notetaker');
      expect(asked).toBe(1);
    },
  );

  it('handles split PCM samples and multiple frames without mixing lanes', () => {
    const source = Buffer.alloc(6_400, 37);
    const framer = new PcmFramer();
    expect([...framer.push(source.subarray(0, 137))]).toEqual([]);
    const both = [...framer.push(source.subarray(137))];
    expect(both.map((f) => [f.lane, f.seq, f.captureMs, f.payload.length])).toEqual([
      ['them', 0, 0, 3_200],
      ['them', 1, 100, 3_200],
    ]);
    expect(Buffer.concat(both.map((f) => f.payload))).toEqual(source);
  });

  it('ends a restricted guest attempt without clicking Ask to join', async () => {
    const link = 'https://meet.google.com/abc-defg-hij';
    const click = vi.fn();
    const page: Page = {
      url: () => link,
      goto: () => Promise.resolve(),
      close: () => Promise.resolve(),
      locator: click,
      getByRole: click,
      evaluate: vi.fn(async () => ({
        present: false,
        count: null,
        participants: [],
        interruption: 'restricted',
      })),
    };
    await expect(
      joinMeeting(page, link, 'Minutes Notetaker', AbortSignal.timeout(2_000)),
    ).rejects.toThrow('guest_restricted');
    expect(click).not.toHaveBeenCalled();
  });

  it('stops FFmpeg promptly when capture is cancelled', async () => {
    const stop = new AbortController();
    const seen = vi.fn(() => stop.abort());
    await capturePcm(
      ['-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000'],
      async () => {
        seen();
      },
      stop.signal,
    );
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, 'https://runner.example.test'])(
    'stores FFmpeg audio and a scripted Hinglish transcript with runner origin %s',
    async (origin) => {
      const store = new MemoryChunkStore();
      const gateway = createGateway({
        store,
        stt: scriptedProvider([
          {
            lane: 'them',
            text: 'Kal ready hai',
            language: 'hi',
            startMs: 0,
            endMs: 400,
            interims: [],
            speaker: 0,
            voice: 'Rishi',
          },
        ]),
        devEndpoints: true,
        allowedOrigins: origin === undefined ? undefined : [origin],
        videoFinalize: 'off',
      });
      gateway.server.listen(0, '127.0.0.1');
      await once(gateway.server, 'listening');
      try {
        const address = gateway.server.address();
        if (address === null || typeof address === 'string')
          throw new Error('expected TCP address');
        const target = await localTarget(`http://127.0.0.1:${address.port}`);
        const stream = startStream({ ...target, origin }, () => {
          throw new Error('stream rejected');
        });
        await capturePcm(
          ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000', '-t', '1'],
          stream.write,
          AbortSignal.timeout(3_000),
        );
        const result = await stream.stop(1_000);
        expect(result).toMatchObject({ frames: 10, unacked: 0, finalized: true });
        expect(store.chunks).toHaveLength(1);
        expect(store.chunks[0]?.lane).toBe('them');
        expect(store.chunks[0]?.audio.length).toBe(32_000);
        expect(store.segments.map((segment) => [segment.lane, segment.rawText])).toEqual([
          ['them', 'Kal ready hai'],
        ]);
      } finally {
        await gateway.close();
      }
    },
    12_000,
  );

  it('builds sandboxed launch options without automation disguise with optional Chrome channel and proxy', () => {
    const base = buildLaunchOptions({}, false);
    expect(base.headless).toBe(false);
    expect(base.chromiumSandbox).toBe(true);
    expect(base).not.toHaveProperty('ignoreDefaultArgs');
    expect(base.args).not.toContain('--disable-blink-features=AutomationControlled');
    expect(base.args).toEqual([...JOIN_BROWSER_ARGS]);
    expect(base.args).not.toContain('--disable-web-security');
    expect(base.channel).toBeUndefined();

    const chrome = buildLaunchOptions({}, true);
    expect(chrome.channel).toBe('chrome');

    const overridden = buildLaunchOptions({ BOT_BROWSER_CHANNEL: 'chromium' }, true);
    expect(overridden.channel).toBeUndefined();

    const proxied = buildLaunchOptions(
      {
        BOT_PROXY_SERVER: 'http://proxy.example.test:8080',
        BOT_PROXY_USERNAME: 'u1',
        BOT_PROXY_PASSWORD: 'p1',
      },
      false,
    );
    expect(proxied.proxy).toEqual({
      server: 'http://proxy.example.test:8080',
      username: 'u1',
      password: 'p1',
    });

    expect(() => buildLaunchOptions({ BOT_PROXY_SERVER: 'ftp://bad.example' }, false)).toThrow(
      'invalid_BOT_PROXY_SERVER',
    );
  });

  it('pins English locale on Meet navigation and dismisses missing-device prejoin modals', async () => {
    const visited: string[] = [];
    let dismissedDevices = false;
    let typed = '';
    let asked = 0;
    const link = 'https://meet.google.com/abc-defg-hij';
    const page: Page = {
      url: () => `${link}?hl=en`,
      goto: async (u) => {
        visited.push(u);
      },
      close: async () => undefined,
      locator: () => ({
        first() {
          return this;
        },
        isVisible: async () => dismissedDevices,
        inputValue: async () => typed,
        fill: async (value: string) => {
          typed = value;
        },
        click: async () => undefined,
      }),
      getByRole: (_role, { name }) => {
        const make = (visible: () => boolean, onClick = () => {}) => ({
          first() {
            return this;
          },
          isVisible: async () => visible(),
          inputValue: async () => '',
          fill: async () => undefined,
          click: async () => onClick(),
        });
        if (name.test('Continue without microphone and camera')) {
          return make(
            () => !dismissedDevices,
            () => {
              dismissedDevices = true;
            },
          );
        }
        if (name.test('Ask to join')) {
          return make(
            () => dismissedDevices && typed.length > 0,
            () => {
              asked++;
            },
          );
        }
        if (name.test("Couldn't find your microphone") || name.test("Couldn't find your camera")) {
          return make(() => true);
        }
        return make(() => false);
      },
      evaluate: vi.fn(async () => ({
        present: asked === 1,
        count: null,
        participants: [],
        interruption: null,
      })),
    };

    expect(meetJoinUrl(link)).toBe(`${link}?hl=en`);
    await joinMeeting(page, link, 'Minutes Notetaker', AbortSignal.timeout(2_000));
    expect(visited).toEqual([`${link}?hl=en`]);
    expect(dismissedDevices).toBe(true);
    expect(asked).toBe(1);
  });
});
