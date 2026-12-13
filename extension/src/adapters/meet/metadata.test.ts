/**
 * Unit tests for Google Meet Metadata Extractor Module
 *
 * Verifies:
 * - FR-DET-04: Read meeting title and participant display names.
 * - PRD §13: No emails scraped.
 * - Untrusted text sanitization (HTML, control chars, max length).
 * - Filtering of Meet UI icons and internal action labels.
 */

import { describe, expect, it } from 'vitest';
import {
  cleanParticipantName,
  extractMeetingMetadata,
  extractMeetingTitle,
  extractParticipants,
  sanitizeUntrustedText,
} from './metadata.ts';

interface MockElement {
  textContent?: string;
  getAttribute?(attr: string): string | null;
  closest?(selector: string): MockElement | null;
  querySelector?(selector: string): MockElement | null;
}

function createMockContainer(
  elements: Record<string, MockElement | MockElement[]> = {},
): ParentNode {
  return {
    querySelector: (selector: string) => {
      for (const [key, val] of Object.entries(elements)) {
        if (selector.includes(key) || key.includes(selector)) {
          const item = Array.isArray(val) ? (val[0] ?? null) : val;
          if (item === null) return null;
          return {
            textContent: item.textContent ?? '',
            getAttribute: (attr: string) => item.getAttribute?.(attr) ?? null,
          } as unknown as Element;
        }
      }
      return null;
    },
    querySelectorAll: (selector: string) => {
      for (const [key, val] of Object.entries(elements)) {
        if (selector.includes(key) || key.includes(selector)) {
          const list = Array.isArray(val) ? val : [val];
          return list.map(
            (item) =>
              ({
                textContent: item.textContent ?? '',
                getAttribute: (attr: string) => item.getAttribute?.(attr) ?? null,
                closest: (sel: string) => item.closest?.(sel) ?? null,
                querySelector: (sel: string) => item.querySelector?.(sel) ?? null,
              }) as unknown as Element,
          );
        }
      }
      return [];
    },
  } as unknown as ParentNode;
}

describe('sanitizeUntrustedText', () => {
  it('handles null and undefined gracefully', () => {
    expect(sanitizeUntrustedText(null)).toBe('');
    expect(sanitizeUntrustedText(undefined)).toBe('');
  });

  it('strips HTML tags and script elements', () => {
    const raw = '<b>Team Standup</b> <script>alert("xss")</script>';
    expect(sanitizeUntrustedText(raw)).toBe('Team Standup alert("xss")');
  });

  it('collapses multiple whitespace characters and trims', () => {
    const raw = '   Engineering    Sync \n  Call   ';
    expect(sanitizeUntrustedText(raw)).toBe('Engineering Sync Call');
  });

  it('truncates to maxLength boundary', () => {
    const raw = 'A'.repeat(300);
    expect(sanitizeUntrustedText(raw, 50)).toHaveLength(50);
  });
});

describe('cleanParticipantName', () => {
  it('cleans regular names and detects not-self', () => {
    const res = cleanParticipantName('Alice Smith');
    expect(res).toEqual({ name: 'Alice Smith', isSelf: false });
  });

  it('detects and strips "(You)" suffix and sets isSelf to true', () => {
    const res = cleanParticipantName('Gaurav Sankhla (You)');
    expect(res).toEqual({ name: 'Gaurav Sankhla', isSelf: true });
  });

  it('strips stacked status tags, so the name and its derived ID stay the same', () => {
    expect(cleanParticipantName('Bob (External) (Presenting)')).toEqual({
      name: 'Bob',
      isSelf: false,
    });
    expect(cleanParticipantName('Bob (Presenting) (You)')).toEqual({ name: 'Bob', isSelf: true });
  });

  it('strips "(Presenting)" suffix and keeps isSelf false', () => {
    const res = cleanParticipantName('Bob (Presenting)');
    expect(res).toEqual({ name: 'Bob', isSelf: false });
  });

  it('extracts name from Meet tile 3-dot menu label "More options for <Name>"', () => {
    const res = cleanParticipantName('More options for Gaurav Sankhla');
    expect(res).toEqual({ name: 'Gaurav Sankhla', isSelf: false });
  });

  it('extracts name from "more_vertMore options for <Name>" icon text', () => {
    const res = cleanParticipantName('more_vertMore options for Gaurav Sankhla');
    expect(res).toEqual({ name: 'Gaurav Sankhla', isSelf: false });
  });

  it('filters out Meet UI icons and internal action labels', () => {
    expect(cleanParticipantName('Open sound settings')).toBeNull();
    expect(cleanParticipantName('frame_personReframe')).toBeNull();
    expect(cleanParticipantName('visual_effectsBackgrounds and effects')).toBeNull();
    expect(cleanParticipantName('more_vert')).toBeNull();
    expect(cleanParticipantName('Others might still see your full video.')).toBeNull();
  });

  it('rejects email addresses per PRD §13', () => {
    expect(cleanParticipantName('user@example.com')).toBeNull();
    expect(cleanParticipantName('sankhlagaurav66@gmail.com')).toBeNull();
    expect(cleanParticipantName('Asha Rao (asha.rao@example.com)')).toBeNull();
    expect(cleanParticipantName('Asha Rao')).toEqual({ name: 'Asha Rao', isSelf: false });
  });

  it('rejects Meet text that is not a person (times, codes, toasts, tab titles)', () => {
    expect(cleanParticipantName('10:42 AM')).toBeNull();
    expect(cleanParticipantName('abc-defg-hij')).toBeNull();
    expect(cleanParticipantName('Your camera is on.')).toBeNull();
    expect(cleanParticipantName('Reducing noise…')).toBeNull();
    expect(cleanParticipantName('Q3 plan - Google Docs')).toBeNull();
    expect(cleanParticipantName('Captions')).toBeNull();
    expect(cleanParticipantName('Raise hand')).toBeNull();
    expect(cleanParticipantName('You can turn on captions in settings now')).toBeNull();
  });

  it('keeps real names, including lowercase ones, initials and particles', () => {
    expect(cleanParticipantName('anirudh bhatia')).toEqual({
      name: 'anirudh bhatia',
      isSelf: false,
    });
    expect(cleanParticipantName('A. K. Sharma')).toEqual({ name: 'A. K. Sharma', isSelf: false });
    expect(cleanParticipantName('Martin Luther King Jr.')).toEqual({
      name: 'Martin Luther King Jr.',
      isSelf: false,
    });
    expect(cleanParticipantName('Ana María de la Cruz')).toEqual({
      name: 'Ana María de la Cruz',
      isSelf: false,
    });
  });

  it('keeps dotted initials and long South Indian names', () => {
    expect(cleanParticipantName('Ramesh K.V.')?.name).toBe('Ramesh K.V.');
    expect(cleanParticipantName('Suresh M.K.')?.name).toBe('Suresh M.K.');
    expect(cleanParticipantName('Venkata Sai Krishna Prasad Rao Kodali')?.name).toBe(
      'Venkata Sai Krishna Prasad Rao Kodali',
    );
  });

  it('accepts dial-ins, rooms and "Name - Company" on a tile label only', () => {
    expect(cleanParticipantName('+91 98765 43210', { tileLabel: true })?.name).toBe(
      '+91 98765 43210',
    );
    expect(cleanParticipantName('BLR-5F-Everest (8)', { tileLabel: true })?.name).toBe(
      'BLR-5F-Everest (8)',
    );
    expect(cleanParticipantName('Priya Sharma - Acme', { tileLabel: true })?.name).toBe(
      'Priya Sharma - Acme',
    );
    expect(cleanParticipantName('10:42 AM', { tileLabel: true })).toBeNull();
    expect(cleanParticipantName('abc-defg-hij', { tileLabel: true })).toBeNull();
    expect(cleanParticipantName('+91 98765 43210')).toBeNull();
  });

  it('treats a bare "You" tile label as the user', () => {
    expect(cleanParticipantName('You')).toEqual({ name: 'You', isSelf: true });
  });

  it('rejects empty or single character strings', () => {
    expect(cleanParticipantName('')).toBeNull();
    expect(cleanParticipantName(' ')).toBeNull();
    expect(cleanParticipantName('A')).toBeNull();
  });
});

describe('extractMeetingTitle', () => {
  it('extracts title when a valid title element exists in DOM', () => {
    const dom = createMockContainer({
      'div[data-meeting-title]': { textContent: 'Q4 Product Review' },
    });
    expect(extractMeetingTitle(dom, 'abc-defg-hij')).toBe('Q4 Product Review');
  });

  it('falls back to secondary title selector when primary is absent', () => {
    const dom = createMockContainer({
      'div[jsname="r4nke"]': { textContent: 'Sprint Planning' },
    });
    expect(extractMeetingTitle(dom, 'abc-defg-hij')).toBe('Sprint Planning');
  });

  it('falls back to meeting code when DOM title is missing', () => {
    const dom = createMockContainer({});
    expect(extractMeetingTitle(dom, 'ted-rhqc-ygc')).toBe('ted-rhqc-ygc');
  });

  it('falls back to "Untitled Meeting" when neither DOM title nor code exists', () => {
    const dom = createMockContainer({});
    expect(extractMeetingTitle(dom, null)).toBe('Untitled Meeting');
    expect(extractMeetingTitle(dom, '')).toBe('Untitled Meeting');
  });
});

describe('extractParticipants', () => {
  it('extracts participant from data-self-name and marks isSelf: true', () => {
    const dom = createMockContainer({
      'div[data-self-name]': {
        textContent: '',
        getAttribute: (attr: string) => (attr === 'data-self-name' ? 'Gaurav Sankhla' : null),
      },
    });
    const participants = extractParticipants(dom);
    expect(participants).toEqual([{ displayName: 'Gaurav Sankhla', isSelf: true }]);
  });

  it('extracts participant names from tile "More options for " buttons', () => {
    const dom = createMockContainer({
      'button[aria-label*="More options for " i]': [
        {
          textContent: 'more_vert',
          getAttribute: (attr: string) =>
            attr === 'aria-label' ? 'More options for Alice Wonderland' : null,
        },
        {
          textContent: 'more_vert',
          getAttribute: (attr: string) =>
            attr === 'aria-label' ? 'More options for Bob Builder (You)' : null,
        },
      ],
    });
    const participants = extractParticipants(dom);
    expect(participants).toHaveLength(2);
    expect(participants).toContainEqual({ displayName: 'Alice Wonderland', isSelf: false });
    expect(participants).toContainEqual({ displayName: 'Bob Builder', isSelf: true });
  });

  it('deduplicates participant names and preserves isSelf if any occurrence was self', () => {
    const dom = createMockContainer({
      'div[data-self-name]': {
        textContent: '',
        getAttribute: (attr: string) => (attr === 'data-self-name' ? 'Alice' : null),
      },
      'button[aria-label*="More options for " i]': [
        {
          textContent: '',
          getAttribute: (attr: string) => (attr === 'aria-label' ? 'More options for Alice' : null),
        },
      ],
    });
    const participants = extractParticipants(dom);
    expect(participants).toHaveLength(1);
    expect(participants[0]).toEqual({ displayName: 'Alice', isSelf: true });
  });

  it('recognizes the local tile from controls when its name has no self suffix', () => {
    const dom = createMockContainer({
      'button[aria-label*="More options for " i]': {
        getAttribute: (attr) => (attr === 'aria-label' ? 'More options for Alice' : null),
        closest: (selector) =>
          selector === 'div[data-participant-id]'
            ? {
                getAttribute: () => null,
                querySelector: (control) =>
                  control.includes('Reframe') ? { textContent: 'Reframe' } : null,
              }
            : null,
      },
    });
    expect(extractParticipants(dom)).toEqual([{ displayName: 'Alice', isSelf: true }]);
  });

  it('ignores UI junk and email elements in participant tiles', () => {
    const dom = createMockContainer({
      'button[aria-label*="More options for " i]': [
        {
          textContent: 'Open sound settings',
          getAttribute: () => null,
        },
        {
          textContent: 'sankhla@gmail.com',
          getAttribute: () => null,
        },
        {
          textContent: '',
          getAttribute: (attr: string) =>
            attr === 'aria-label' ? 'More options for Gaurav Sankhla' : null,
        },
      ],
    });
    const participants = extractParticipants(dom);
    expect(participants).toEqual([{ displayName: 'Gaurav Sankhla', isSelf: false }]);
  });

  it('marks modern self tile using Backgrounds/Reframe controls as isSelf', () => {
    interface TreeNode {
      className?: string;
      textContent?: string;
      attrs?: Record<string, string>;
      children?: TreeNode[];
      parent?: TreeNode | null;
    }

    const wrap = (node: TreeNode): Element => {
      const matchesOne = (n: TreeNode, sel: string): boolean => {
        const cls = (n.className ?? '').split(/\s+/);
        if (sel.includes('oZRSLe') && cls.includes('oZRSLe')) return true;
        if (
          sel.includes('More options for') &&
          (n.attrs?.['aria-label'] ?? '').includes('More options for')
        )
          return true;
        if (
          sel.includes('span.notranslate') &&
          cls.includes('notranslate') &&
          !cls.includes('google-symbols')
        )
          return true;
        if (
          (sel.includes('Backgrounds') || sel.includes('Reframe')) &&
          ((n.attrs?.['aria-label'] ?? '').includes('Backgrounds') ||
            (n.attrs?.['aria-label'] ?? '').includes('Reframe'))
        )
          return true;
        return false;
      };
      const queryAll = (root: TreeNode, selector: string): TreeNode[] => {
        const parts = selector.split(',').map((s) => s.trim());
        const out: TreeNode[] = [];
        const walk = (cur: TreeNode): void => {
          if (cur !== root && parts.some((p) => matchesOne(cur, p))) out.push(cur);
          for (const child of cur.children ?? []) {
            child.parent = cur;
            walk(child);
          }
        };
        walk(root);
        return out;
      };
      return {
        textContent: node.textContent ?? '',
        getAttribute: (attr: string) => node.attrs?.[attr] ?? null,
        closest: (selector: string) => {
          const parts = selector.split(',').map((s) => s.trim());
          let cur: TreeNode | null | undefined = node;
          while (cur !== null && cur !== undefined) {
            const candidate: TreeNode = cur;
            if (parts.some((p) => matchesOne(candidate, p))) return wrap(candidate);
            cur = candidate.parent ?? null;
          }
          return null;
        },
        querySelector: (selector: string) => {
          const first = queryAll(node, selector)[0];
          return first !== undefined ? wrap(first) : null;
        },
        querySelectorAll: (selector: string) => queryAll(node, selector).map(wrap),
      } as unknown as Element;
    };

    const selfTile: TreeNode = {
      className: 'oZRSLe',
      attrs: { 'data-participant-id': 'spaces/x/devices/1' },
      children: [
        { attrs: { 'aria-label': 'Reframe' } },
        { attrs: { 'aria-label': 'More options for Gaurav Sankhla' } },
      ],
    };
    const remoteTile: TreeNode = {
      className: 'oZRSLe',
      attrs: { 'data-participant-id': 'spaces/x/devices/2' },
      children: [{ className: 'notranslate', textContent: 'vishal sharma' }],
    };
    const strayUiSpan: TreeNode = {
      className: 'notranslate',
      textContent: 'Random UI Label',
    };
    const root = wrap({ children: [selfTile, remoteTile, strayUiSpan] }) as unknown as ParentNode;

    const participants = extractParticipants(root);
    expect(participants).toEqual([
      { displayName: 'Gaurav Sankhla', isSelf: true },
      { displayName: 'vishal sharma', isSelf: false },
    ]);
  });

  it('marks a minimized PiP self-tile without Backgrounds/Reframe as isSelf when selfDisplayName matches', () => {
    const pipSelfTile = {
      textContent: '',
      getAttribute: (attr: string) =>
        attr === 'data-participant-id' ? 'spaces/x/devices/1' : null,
      closest: () => null,
      querySelector: () => null,
      querySelectorAll: (sel: string) => {
        if (!sel.includes('More options')) return [];
        return [
          {
            textContent: 'Gaurav Sankhla',
            getAttribute: () => null,
          } as unknown as Element,
        ];
      },
    } as unknown as Element;
    const remoteTile = {
      textContent: '',
      getAttribute: (attr: string) =>
        attr === 'data-participant-id' ? 'spaces/x/devices/2' : null,
      closest: () => null,
      querySelector: () => null,
      querySelectorAll: (sel: string) => {
        if (!sel.includes('More options')) return [];
        return [
          {
            textContent: 'Anirudh Bhatia',
            getAttribute: () => null,
          } as unknown as Element,
        ];
      },
    } as unknown as Element;
    const dom = {
      querySelector: () => null,
      querySelectorAll: (selector: string) =>
        selector.includes('data-participant-id') ? [pipSelfTile, remoteTile] : [],
    } as unknown as ParentNode;

    const participants = extractParticipants(dom, { selfDisplayName: '  gaurav   sankhla ' });
    expect(participants).toEqual([
      { displayName: 'Gaurav Sankhla', isSelf: true },
      { displayName: 'Anirudh Bhatia', isSelf: false },
    ]);
  });

  it('extracts names from People sidebar listitems even with more_vert icons and role badges', () => {
    const makeItem = (fullText: string, nameSpan: string): Element => {
      const span = {
        textContent: nameSpan,
        getAttribute: () => null,
      } as unknown as Element;
      return {
        textContent: fullText,
        getAttribute: () => null,
        querySelector: (sel: string) => (sel.includes('span.notranslate') ? span : null),
      } as unknown as Element;
    };
    const items = [
      makeItem('Gaurav Sankhla (You)Meeting hostmore_vert', 'Gaurav Sankhla'),
      makeItem('vishal sharmamore_vert', 'vishal sharma'),
    ];
    const dom = {
      querySelector: () => null,
      querySelectorAll: (selector: string) => (selector.includes('Participants') ? items : []),
    } as unknown as ParentNode;
    const participants = extractParticipants(dom);
    expect(participants).toEqual([
      { displayName: 'Gaurav Sankhla', isSelf: true },
      { displayName: 'vishal sharma', isSelf: false },
    ]);
  });

  it('skips selfDisplayName fallback when duplicate tiles match or DOM self is already known', () => {
    const makeTile = (id: string, name: string, domSelf = false): Element =>
      ({
        textContent: '',
        getAttribute: (attr: string) =>
          attr === 'data-participant-id' ? id : domSelf && attr === 'data-self-name' ? name : null,
        closest: () => null,
        querySelector: () => null,
        querySelectorAll: (sel: string) =>
          sel.includes('More options')
            ? [{ textContent: name, getAttribute: () => null } as unknown as Element]
            : [],
      }) as unknown as Element;

    const dupDom = {
      querySelector: () => null,
      querySelectorAll: (sel: string) =>
        sel.includes('data-participant-id')
          ? [makeTile('spaces/x/1', 'Gaurav Sankhla'), makeTile('spaces/x/2', 'Gaurav Sankhla')]
          : [],
    } as unknown as ParentNode;
    expect(extractParticipants(dupDom, { selfDisplayName: 'Gaurav Sankhla' })).toEqual([
      { displayName: 'Gaurav Sankhla', isSelf: false },
    ]);

    const domSelfKnown = {
      querySelector: () => null,
      querySelectorAll: (sel: string) =>
        sel.includes('data-participant-id')
          ? [
              makeTile('spaces/x/self', 'Tester', true),
              makeTile('spaces/x/other', 'Gaurav Sankhla'),
            ]
          : [],
    } as unknown as ParentNode;
    expect(extractParticipants(domSelfKnown, { selfDisplayName: 'Gaurav Sankhla' })).toEqual([
      { displayName: 'Tester', isSelf: true },
      { displayName: 'Gaurav Sankhla', isSelf: false },
    ]);
  });

  it('does not mark everyone in an ID-less group block as self via a shared Reframe control', () => {
    const getBlock = (): Element => blockRef;
    const makeLabel = (name: string): Element =>
      ({
        textContent: '',
        getAttribute: (attr: string) => (attr === 'aria-label' ? `More options for ${name}` : null),
        closest: (sel: string) => (sel === 'div.oZRSLe' ? getBlock() : null),
      }) as unknown as Element;

    const nehaLabel = makeLabel('Neha Kapoor');
    const anirudhLabel = makeLabel('Anirudh Bhatia');
    const reframeBtn = {
      textContent: '',
      getAttribute: (attr: string) => (attr === 'aria-label' ? 'Reframe' : null),
      closest: (sel: string) => (sel === 'div.oZRSLe' ? getBlock() : null),
    } as unknown as Element;

    const blockRef: Element = {
      textContent: '',
      getAttribute: () => null,
      closest: () => null,
      querySelector: () => null,
      querySelectorAll: (sel: string) => {
        if (sel.includes('More options for')) return [nehaLabel, anirudhLabel];
        if (sel.includes('Reframe')) return [reframeBtn];
        return [];
      },
    } as unknown as Element;

    const dom = {
      querySelector: () => null,
      querySelectorAll: (sel: string) => {
        if (sel === 'div.oZRSLe') return [blockRef];
        if (sel.includes('More options for')) return [nehaLabel, anirudhLabel];
        return [];
      },
    } as unknown as ParentNode;

    expect(extractParticipants(dom)).toEqual([
      { displayName: 'Neha Kapoor', isSelf: false },
      { displayName: 'Anirudh Bhatia', isSelf: false },
    ]);
    expect(extractParticipants(dom, { selfDisplayName: 'Anirudh Bhatia' })).toEqual([
      { displayName: 'Neha Kapoor', isSelf: false },
      { displayName: 'Anirudh Bhatia', isSelf: true },
    ]);
  });
});

describe('extractMeetingMetadata', () => {
  it('aggregates title, meetingCode, participants, and timestamp', () => {
    const dom = createMockContainer({
      'div[data-meeting-title]': { textContent: 'Project Kickoff' },
      'div[data-self-name]': {
        textContent: '',
        getAttribute: (attr: string) => (attr === 'data-self-name' ? 'Gaurav Sankhla' : null),
      },
    });
    const metadata = extractMeetingMetadata(dom, 'https://meet.google.com/rkb-zpxk-xhz');

    expect(metadata.title).toBe('Project Kickoff');
    expect(metadata.meetingCode).toBe('rkb-zpxk-xhz');
    expect(metadata.participants).toEqual([{ displayName: 'Gaurav Sankhla', isSelf: true }]);
    expect(metadata.extractedAt).toBeGreaterThan(0);
  });
});
