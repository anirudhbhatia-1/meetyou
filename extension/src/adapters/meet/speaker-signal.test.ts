import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  detectActiveSpeakers,
  detectParticipantTiles,
  DEFAULT_HEARTBEAT_MS,
  observeActiveSpeakers,
} from './speaker-signal.ts';

interface MockDomNode {
  attributes?: Record<string, string>;
  parent?: MockDomNode | null;
  children?: MockDomNode[];
  textContent?: string;
}

function makeMockElement(data: MockDomNode): Element {
  const node = {
    getAttribute: (attr: string) => data.attributes?.[attr] ?? null,
    closest: (selector: string): Element | null => {
      let cur: MockDomNode | null = data;
      while (cur !== null && cur !== undefined) {
        if (matches(cur, selector)) {
          return makeMockElement(cur);
        }
        cur = cur.parent ?? null;
      }
      return null;
    },
    querySelector: (selector: string): Element | null => {
      const results = queryAll(data, selector);
      const first = results[0];
      return first !== undefined ? makeMockElement(first) : null;
    },
    querySelectorAll: (selector: string): Element[] => {
      return queryAll(data, selector).map((d) => makeMockElement(d));
    },
    textContent: data.textContent ?? '',
  };
  return node as unknown as Element;
}

function matches(data: MockDomNode, selector: string): boolean {
  if (selector === 'button, [role="button"]') return data.attributes?.['role'] === 'button';
  if (selector.includes('[role="listitem"]')) {
    return (
      selector.includes('Participants') &&
      data.attributes?.['role'] === 'listitem' &&
      data.parent?.attributes?.['aria-label'] === 'Participants'
    );
  }
  const cls = data.attributes?.['class'] ?? '';
  const classes = cls.split(/\s+/);
  if (selector.includes('sxlEM') && classes.includes('sxlEM')) return true;
  if (selector.includes('BlxGDf') && classes.includes('BlxGDf')) return true;
  if (selector.includes('oZRSLe') && classes.includes('oZRSLe')) return true;
  if (selector.includes('data-participant-id') && data.attributes?.['data-participant-id'])
    return true;
  if (
    selector.includes('data-requested-participant-id') &&
    data.attributes?.['data-requested-participant-id']
  )
    return true;
  if (selector.includes('jscontroller="e6S21b"') && data.attributes?.['jscontroller'] === 'e6S21b')
    return true;
  if (
    selector.includes('data-is-speaking="true"') &&
    data.attributes?.['data-is-speaking'] === 'true'
  )
    return true;
  if (
    selector.includes('data-is-speaking="false"') &&
    data.attributes?.['data-is-speaking'] === 'false'
  )
    return true;
  if (
    selector.includes('data-active-speaker="true"') &&
    data.attributes?.['data-active-speaker'] === 'true'
  )
    return true;
  if (selector.includes('x3Eknd') && data.attributes?.['jsname'] === 'x3Eknd') return true;
  if (selector === '.v5h6Xc' && (data.attributes?.['class'] ?? '').split(/\s+/).includes('v5h6Xc'))
    return true;
  if (
    selector.includes('aria-label*="speaking"') &&
    data.attributes?.['aria-label']?.toLowerCase().includes('speaking')
  )
    return true;
  if (
    selector.includes('data-self-name') &&
    (data.attributes?.['data-self-name'] !== undefined ||
      data.attributes?.['data-self-name'] === '')
  )
    return true;
  if (
    selector.includes('More options for') &&
    data.attributes?.['aria-label']?.includes('More options for')
  )
    return true;
  if (
    selector.includes('span.notranslate') &&
    classes.includes('notranslate') &&
    !classes.includes('google-symbols') &&
    !classes.includes('google-material-icons')
  )
    return true;
  if (
    (selector.includes('Backgrounds') || selector.includes('Reframe')) &&
    (data.attributes?.['aria-label']?.includes('Backgrounds') ||
      data.attributes?.['aria-label']?.includes('Reframe'))
  )
    return true;
  return false;
}

function queryAll(root: MockDomNode, selector: string): MockDomNode[] {
  const list: MockDomNode[] = [];
  function walk(n: MockDomNode) {
    if (n !== root && matches(n, selector)) {
      list.push(n);
    }
    for (const c of n.children ?? []) {
      c.parent = n;
      walk(c);
    }
  }
  walk(root);
  return list;
}

class MockMutationObserver {
  static instances: MockMutationObserver[] = [];
  callback: (records: unknown[]) => void;

  constructor(callback: (records: unknown[]) => void) {
    this.callback = callback;
    MockMutationObserver.instances.push(this);
  }
  observe() {}
  disconnect() {
    MockMutationObserver.instances = MockMutationObserver.instances.filter((i) => i !== this);
  }
  trigger() {
    this.callback([]);
  }
}

describe('Meet Active-Speaker Signal Adapter (S1-08)', () => {
  beforeEach(() => {
    MockMutationObserver.instances = [];
    vi.stubGlobal('MutationObserver', MockMutationObserver);
    vi.useRealTimers();
  });

  describe('detectActiveSpeakers', () => {
    it('returns empty array when no speaking indicators exist', () => {
      const rootNode: MockDomNode = {
        children: [
          {
            attributes: { 'data-participant-id': 'p1' },
            children: [{ attributes: { 'aria-label': 'More options for Alice' } }],
          },
        ],
      };
      const doc = {
        querySelectorAll: (sel: string) => queryAll(rootNode, sel).map((d) => makeMockElement(d)),
      } as unknown as ParentNode;

      expect(detectActiveSpeakers(doc)).toEqual([]);
    });

    it('detects speaker from data-is-speaking inside participant tile', () => {
      const waveNode: MockDomNode = {
        attributes: { 'data-is-speaking': 'true', jsname: 'x3Eknd' },
      };
      const labelNode: MockDomNode = {
        attributes: { 'aria-label': 'More options for Priya Sharma' },
      };
      const tileNode: MockDomNode = {
        attributes: { 'data-participant-id': 'spaces/abc/participants/123' },
        children: [waveNode, labelNode],
      };
      const rootNode: MockDomNode = { children: [tileNode] };
      waveNode.parent = tileNode;
      labelNode.parent = tileNode;
      tileNode.parent = rootNode;

      const doc = {
        querySelectorAll: (sel: string) => queryAll(rootNode, sel).map((d) => makeMockElement(d)),
      } as unknown as ParentNode;

      const speakers = detectActiveSpeakers(doc);
      expect(speakers).toHaveLength(1);
      expect(speakers[0]).toEqual({
        participantId: 'spaces/abc/participants/123',
        displayName: 'Priya Sharma',
        isSelf: false,
      });
    });

    it("detects the speaker from Meet's talking-tile class (v5h6Xc)", () => {
      const markNode: MockDomNode = { attributes: { class: 'abc v5h6Xc' } };
      const labelNode: MockDomNode = {
        attributes: { 'aria-label': 'More options for Rohan Mehta' },
      };
      const quietLabel: MockDomNode = {
        attributes: { 'aria-label': 'More options for Asha Rao' },
      };
      const tileNode: MockDomNode = {
        attributes: { 'data-participant-id': 'spaces/abc/participants/7' },
        children: [markNode, labelNode],
      };
      const quietTile: MockDomNode = {
        attributes: { 'data-participant-id': 'spaces/abc/participants/8' },
        children: [quietLabel],
      };
      const rootNode: MockDomNode = { children: [tileNode, quietTile] };
      markNode.parent = tileNode;
      labelNode.parent = tileNode;
      quietLabel.parent = quietTile;
      tileNode.parent = rootNode;
      quietTile.parent = rootNode;

      const doc = {
        querySelectorAll: (sel: string) => queryAll(rootNode, sel).map((d) => makeMockElement(d)),
      } as unknown as ParentNode;

      expect(detectActiveSpeakers(doc)).toEqual([
        { participantId: 'spaces/abc/participants/7', displayName: 'Rohan Mehta', isSelf: false },
      ]);
    });

    it('detects self speaker correctly', () => {
      const waveNode: MockDomNode = {
        attributes: { 'data-active-speaker': 'true' },
      };
      const labelNode: MockDomNode = {
        attributes: { 'data-self-name': 'Gaurav' },
        textContent: 'Gaurav (You)',
      };
      const tileNode: MockDomNode = {
        attributes: { 'data-participant-id': 'self-tile', 'data-self-name': 'Gaurav' },
        children: [waveNode, labelNode],
      };
      const rootNode: MockDomNode = { children: [tileNode] };
      waveNode.parent = tileNode;
      labelNode.parent = tileNode;
      tileNode.parent = rootNode;

      const doc = {
        querySelectorAll: (sel: string) => queryAll(rootNode, sel).map((d) => makeMockElement(d)),
      } as unknown as ParentNode;

      const speakers = detectActiveSpeakers(doc);
      expect(speakers).toHaveLength(1);
      expect(speakers[0]).toEqual({
        participantId: 'self-tile',
        displayName: 'Gaurav',
        isSelf: true,
      });
    });

    it('detects speaker from modern Google Meet DOM classes (.sxlEM, .BlxGDf, .oZRSLe)', () => {
      const haloNode: MockDomNode = {
        attributes: { class: 'qg7mD r6DyN xm86Be JBY0Kc eXUaib BlxGDf KXY1yb' },
      };
      const waveNode: MockDomNode = {
        attributes: { class: 'DYfzY cYKTje HX2H7 sxlEM', jsname: 'QgSmzd' },
      };
      const labelNode: MockDomNode = {
        attributes: { 'aria-label': 'More options for Gaurav Sankhla' },
      };
      const tileNode: MockDomNode = {
        attributes: { class: 'oZRSLe', 'data-participant-id': 'spaces/9vSZ4NSfK8oB/devices/72' },
        children: [haloNode, waveNode, labelNode],
      };
      const rootNode: MockDomNode = { children: [tileNode] };
      haloNode.parent = tileNode;
      waveNode.parent = tileNode;
      labelNode.parent = tileNode;
      tileNode.parent = rootNode;

      const doc = {
        querySelectorAll: (sel: string) => queryAll(rootNode, sel).map((d) => makeMockElement(d)),
      } as unknown as ParentNode;

      const speakers = detectActiveSpeakers(doc);
      expect(speakers).toHaveLength(1);
      expect(speakers[0]).toEqual({
        participantId: 'spaces/9vSZ4NSfK8oB/devices/72',
        displayName: 'Gaurav Sankhla',
        isSelf: false,
      });
    });

    it('detects modern self participant tile from Backgrounds/Reframe quick controls', () => {
      const waveNode: MockDomNode = {
        attributes: { class: 'DYfzY sxlEM' },
      };
      const reframeNode: MockDomNode = {
        attributes: { 'aria-label': 'Reframe' },
      };
      const nameNode: MockDomNode = {
        attributes: { class: 'notranslate' },
        textContent: 'Gaurav Sankhla',
      };
      const tileNode: MockDomNode = {
        attributes: { class: 'oZRSLe', 'data-participant-id': 'spaces/9vSZ4NSfK8oB/devices/72' },
        children: [waveNode, reframeNode, nameNode],
      };
      const rootNode: MockDomNode = { children: [tileNode] };
      waveNode.parent = tileNode;
      reframeNode.parent = tileNode;
      nameNode.parent = tileNode;
      tileNode.parent = rootNode;

      const doc = {
        querySelectorAll: (sel: string) => queryAll(rootNode, sel).map((d) => makeMockElement(d)),
      } as unknown as ParentNode;

      const speakers = detectActiveSpeakers(doc);
      expect(speakers).toHaveLength(1);
      expect(speakers[0]).toEqual({
        participantId: 'spaces/9vSZ4NSfK8oB/devices/72',
        displayName: 'Gaurav Sankhla',
        isSelf: true,
      });
    });

    it('synthesizes deterministic ID when data-participant-id is missing', () => {
      const waveNode: MockDomNode = {
        attributes: { 'data-is-speaking': 'true' },
      };
      const labelNode: MockDomNode = {
        attributes: { 'aria-label': 'More options for Anirudh Bhatia' },
      };
      const tileNode: MockDomNode = {
        attributes: { jscontroller: 'e6S21b' },
        children: [waveNode, labelNode],
      };
      const rootNode: MockDomNode = { children: [tileNode] };
      waveNode.parent = tileNode;
      labelNode.parent = tileNode;
      tileNode.parent = rootNode;

      const doc = {
        querySelectorAll: (sel: string) => queryAll(rootNode, sel).map((d) => makeMockElement(d)),
      } as unknown as ParentNode;

      const speakers = detectActiveSpeakers(doc);
      expect(speakers).toHaveLength(1);
      const id = speakers[0]?.participantId ?? '';
      expect(id).toMatch(/^p_[0-9a-f]{8}$/);
      expect(id).not.toContain('anirudh');
      expect(speakers[0]?.displayName).toBe('Anirudh Bhatia');
    });

    it('prefers a name-based ID over the video slot ID, which moves between people', () => {
      const tile = (name: string | null): ParentNode => {
        const waveNode: MockDomNode = { attributes: { 'data-is-speaking': 'true' } };
        const labelNode: MockDomNode = { attributes: { 'aria-label': `More options for ${name}` } };
        const tileNode: MockDomNode = {
          attributes: { jscontroller: 'e6S21b', 'data-allocation-id': 'slot-3' },
          children: name === null ? [waveNode] : [waveNode, labelNode],
        };
        const rootNode: MockDomNode = { children: [tileNode] };
        waveNode.parent = tileNode;
        labelNode.parent = tileNode;
        tileNode.parent = rootNode;
        return {
          querySelectorAll: (sel: string) => queryAll(rootNode, sel).map((d) => makeMockElement(d)),
        } as unknown as ParentNode;
      };
      expect(detectActiveSpeakers(tile('Neha Kapoor'))[0]?.participantId).toMatch(
        /^p_[0-9a-f]{8}$/,
      );
      expect(detectActiveSpeakers(tile(null))).toEqual([]);
    });

    it('ignores elements with data-is-speaking="false"', () => {
      const waveNode: MockDomNode = {
        attributes: { 'data-is-speaking': 'false' },
      };
      const tileNode: MockDomNode = {
        attributes: { 'data-participant-id': 'p2' },
        children: [waveNode],
      };
      const rootNode: MockDomNode = { children: [tileNode] };
      waveNode.parent = tileNode;
      tileNode.parent = rootNode;

      const doc = {
        querySelectorAll: (sel: string) => queryAll(rootNode, sel).map((d) => makeMockElement(d)),
      } as unknown as ParentNode;

      expect(detectActiveSpeakers(doc)).toEqual([]);
    });
  });

  describe('detectParticipantTiles', () => {
    it('reads a layout block around two people as two people, not as the user (2026-12-09)', () => {
      const label = (name: string): MockDomNode => ({
        attributes: { 'aria-label': `More options for ${name}` },
      });
      // No participant IDs on the page; the only "tile" match is the block around both people,
      // which also holds the user's own Reframe control.
      const block: MockDomNode = {
        attributes: { class: 'oZRSLe' },
        children: [
          label('Neha Kapoor'),
          label('Anirudh Bhatia'),
          { attributes: { 'aria-label': 'Reframe' } },
        ],
      };
      const root = makeMockElement({ children: [block] });

      const people = detectParticipantTiles(root, { selfDisplayName: 'Anirudh Bhatia' });
      expect(people.map((p) => [p.displayName, p.isSelf])).toEqual([
        ['Neha Kapoor', false],
        ['Anirudh Bhatia', true],
      ]);
      // Without the account name the other person must still be there as a remote participant.
      const unknownSelf = detectParticipantTiles(root);
      expect(unknownSelf.find((p) => p.displayName === 'Neha Kapoor')?.isSelf).toBe(false);
      expect(unknownSelf).toHaveLength(2);
    });

    it('lists every named tile once, with the speaker IDs, and marks the user', () => {
      const self: MockDomNode = {
        attributes: { 'data-participant-id': 'self-tile', 'data-self-name': 'Gaurav' },
        children: [{ attributes: { 'data-self-name': 'Gaurav' } }],
      };
      const other: MockDomNode = {
        attributes: { 'data-participant-id': 'p9' },
        children: [{ attributes: { 'aria-label': 'More options for Neha Kapoor' } }],
      };
      const unnamed: MockDomNode = { attributes: { 'data-participant-id': 'p10' } };
      const rootNode: MockDomNode = { children: [self, other, unnamed] };
      const doc = {
        querySelectorAll: (sel: string) => queryAll(rootNode, sel).map((d) => makeMockElement(d)),
      } as unknown as ParentNode;

      expect(detectParticipantTiles(doc)).toEqual([
        { participantId: 'self-tile', displayName: 'Gaurav', isSelf: true },
        { participantId: 'p9', displayName: 'Neha Kapoor', isSelf: false },
      ]);
    });

    it('merges panel-only names with the tiles using stable IDs where available', () => {
      const root: MockDomNode = {
        children: [
          {
            attributes: { 'data-participant-id': 'tile-id' },
            children: [{ attributes: { 'aria-label': 'More options for Alice' } }],
          },
          { attributes: { 'data-participant-id': 'unnamed-tile-id' } },
          {
            attributes: { role: 'list', 'aria-label': 'Participants' },
            children: [
              {
                attributes: { role: 'listitem', 'data-participant-id': 'tile-id' },
                textContent: 'alice',
              },
              {
                attributes: { role: 'listitem', 'data-participant-id': 'unnamed-tile-id' },
                textContent: 'Neha Kapoor',
              },
              {
                attributes: { role: 'listitem', 'data-participant-id': 'remote-id' },
                textContent: 'Alice',
              },
              { attributes: { role: 'listitem' }, textContent: 'Alice' },
              { attributes: { role: 'listitem' }, textContent: 'Evan (You)' },
              {
                attributes: { role: 'listitem' },
                textContent: 'More options Pin to the screen',
                children: [{ attributes: { 'aria-label': 'More options for Priya' } }],
              },
              { attributes: { role: 'listitem' }, textContent: 'Same Name' },
              { attributes: { role: 'listitem' }, textContent: 'Same Name' },
              { attributes: { role: 'listitem' }, textContent: 'Someone (someone@example.org)' },
              {
                attributes: { role: 'listitem' },
                textContent: 'Pin to the screen',
                children: [{ attributes: { role: 'button' }, textContent: 'Pin to the screen' }],
              },
            ],
          },
        ],
      };
      expect(detectParticipantTiles(makeMockElement(root))).toEqual([
        { participantId: 'tile-id', displayName: 'Alice', isSelf: false },
        { participantId: 'unnamed-tile-id', displayName: 'Neha Kapoor', isSelf: false },
        { participantId: 'remote-id', displayName: 'Alice', isSelf: false },
        {
          participantId: expect.stringMatching(/^p_[a-f0-9]{8}$/),
          displayName: 'Evan',
          isSelf: true,
        },
        {
          participantId: expect.stringMatching(/^p_[a-f0-9]{8}$/),
          displayName: 'Priya',
          isSelf: false,
        },
      ]);
    });

    it('prefers stable panel IDs while retaining separate people with the same name', () => {
      const doc = makeMockElement({
        children: [
          {
            attributes: { class: 'oZRSLe' },
            children: [{ attributes: { 'aria-label': 'More options for Alice' } }],
          },
          {
            attributes: { class: 'oZRSLe', 'data-self-name': 'Evan' },
            children: [{ attributes: { 'aria-label': 'More options for Evan' } }],
          },
          {
            attributes: { role: 'list', 'aria-label': 'Participants' },
            children: [
              {
                attributes: { role: 'listitem', 'data-participant-id': 'alice-1' },
                textContent: 'Alice',
              },
              {
                attributes: { role: 'listitem', 'data-participant-id': 'alice-2' },
                textContent: 'Alice',
              },
              {
                attributes: { role: 'listitem', 'data-participant-id': 'evan' },
                textContent: 'Evan',
              },
            ],
          },
        ],
      });

      expect(detectParticipantTiles(doc)).toEqual([
        { participantId: 'alice-1', displayName: 'Alice', isSelf: false },
        { participantId: 'alice-2', displayName: 'Alice', isSelf: false },
        { participantId: 'evan', displayName: 'Evan', isSelf: true },
      ]);
    });

    it('uses a unique People panel self marker for the matching tile and its speaking signal', () => {
      const localTile: MockDomNode = {
        attributes: { 'data-participant-id': 'evan' },
        children: [
          { attributes: { 'aria-label': 'More options for Evan' } },
          { attributes: { 'data-is-speaking': 'true' } },
        ],
      };
      const panel: MockDomNode = {
        attributes: { role: 'list', 'aria-label': 'Participants' },
        children: [{ attributes: { role: 'listitem' }, textContent: 'Evan (You)' }],
      };
      const doc = makeMockElement({ children: [localTile, panel] });

      const local = { participantId: 'evan', displayName: 'Evan', isSelf: true };
      expect(detectParticipantTiles(doc)).toEqual([local]);
      expect(detectActiveSpeakers(doc)).toEqual([local]);

      panel.children?.push({
        attributes: { role: 'listitem', 'data-participant-id': 'another-evan' },
        textContent: 'Evan',
      });
      expect(detectParticipantTiles(doc)).toEqual([
        { ...local, isSelf: false },
        { participantId: 'another-evan', displayName: 'Evan', isSelf: false },
      ]);
      expect(detectActiveSpeakers(doc)).toEqual([{ ...local, isSelf: false }]);
    });

    it('marks a camera-off PiP self-tile without DOM self badges using selfDisplayName', () => {
      const pipSelf: MockDomNode = {
        attributes: { 'data-participant-id': 'spaces/s/devices/self' },
        children: [{ attributes: { class: 'notranslate' }, textContent: 'Gaurav Sankhla' }],
      };
      const remote: MockDomNode = {
        attributes: { 'data-participant-id': 'spaces/s/devices/other' },
        children: [{ attributes: { class: 'notranslate' }, textContent: 'Anirudh Bhatia' }],
      };
      const speakingWave: MockDomNode = {
        attributes: { 'data-is-speaking': 'true', jsname: 'x3Eknd' },
      };
      pipSelf.children?.push(speakingWave);
      const rootNode: MockDomNode = { children: [pipSelf, remote] };
      const doc = {
        querySelectorAll: (sel: string) => queryAll(rootNode, sel).map((d) => makeMockElement(d)),
      } as unknown as ParentNode;

      expect(detectParticipantTiles(doc, { selfDisplayName: 'Gaurav Sankhla' })).toEqual([
        { participantId: 'spaces/s/devices/self', displayName: 'Gaurav Sankhla', isSelf: true },
        { participantId: 'spaces/s/devices/other', displayName: 'Anirudh Bhatia', isSelf: false },
      ]);
      expect(detectActiveSpeakers(doc, { selfDisplayName: 'gaurav sankhla' })).toEqual([
        { participantId: 'spaces/s/devices/self', displayName: 'Gaurav Sankhla', isSelf: true },
      ]);
    });

    it('skips selfDisplayName fallback when duplicate names or an existing DOM self tile exist', () => {
      const wave: MockDomNode = { attributes: { 'data-is-speaking': 'true', jsname: 'x3Eknd' } };
      const tileOne: MockDomNode = {
        attributes: { 'data-participant-id': 'spaces/s/devices/1' },
        children: [{ attributes: { class: 'notranslate' }, textContent: 'Gaurav Sankhla' }],
      };
      const tileTwo: MockDomNode = {
        attributes: { 'data-participant-id': 'spaces/s/devices/2' },
        children: [{ attributes: { class: 'notranslate' }, textContent: 'Gaurav Sankhla' }, wave],
      };
      const dupDoc = {
        querySelectorAll: (sel: string) =>
          queryAll({ children: [tileOne, tileTwo] }, sel).map((d) => makeMockElement(d)),
      } as unknown as ParentNode;

      expect(detectParticipantTiles(dupDoc, { selfDisplayName: 'Gaurav Sankhla' })).toEqual([
        { participantId: 'spaces/s/devices/1', displayName: 'Gaurav Sankhla', isSelf: false },
        { participantId: 'spaces/s/devices/2', displayName: 'Gaurav Sankhla', isSelf: false },
      ]);
      expect(detectActiveSpeakers(dupDoc, { selfDisplayName: 'Gaurav Sankhla' })).toEqual([
        { participantId: 'spaces/s/devices/2', displayName: 'Gaurav Sankhla', isSelf: false },
      ]);

      const domSelfTile: MockDomNode = {
        attributes: { 'data-participant-id': 'spaces/s/devices/self' },
        children: [
          { attributes: { 'aria-label': 'Reframe' } },
          { attributes: { class: 'notranslate' }, textContent: 'Tester Account' },
        ],
      };
      const sameNameRemote: MockDomNode = {
        attributes: { 'data-participant-id': 'spaces/s/devices/remote' },
        children: [{ attributes: { class: 'notranslate' }, textContent: 'Gaurav Sankhla' }, wave],
      };
      const domSelfDoc = {
        querySelectorAll: (sel: string) =>
          queryAll({ children: [domSelfTile, sameNameRemote] }, sel).map((d) => makeMockElement(d)),
      } as unknown as ParentNode;

      expect(detectParticipantTiles(domSelfDoc, { selfDisplayName: 'Gaurav Sankhla' })).toEqual([
        { participantId: 'spaces/s/devices/self', displayName: 'Tester Account', isSelf: true },
        { participantId: 'spaces/s/devices/remote', displayName: 'Gaurav Sankhla', isSelf: false },
      ]);
      expect(detectActiveSpeakers(domSelfDoc, { selfDisplayName: 'Gaurav Sankhla' })).toEqual([
        { participantId: 'spaces/s/devices/remote', displayName: 'Gaurav Sankhla', isSelf: false },
      ]);
    });
  });

  describe('observeActiveSpeakers', () => {
    it('reads dynamic selfDisplayName callback so delayed profile hydration marks self', () => {
      vi.useFakeTimers();
      const wave: MockDomNode = { attributes: { 'data-is-speaking': 'true' } };
      const pipSelf: MockDomNode = {
        attributes: { 'data-participant-id': 'p-self' },
        children: [{ attributes: { class: 'notranslate' }, textContent: 'Gaurav Sankhla' }, wave],
      };
      const rootNode: MockDomNode = { children: [pipSelf] };
      let currentSelf: string | null = 'Gaurav Sankhla';
      const doc = {
        body: {} as HTMLElement,
        querySelectorAll: (sel: string) => queryAll(rootNode, sel).map((d) => makeMockElement(d)),
      } as unknown as Document;

      const onSpeakerActive = vi.fn();
      const unsubscribe = observeActiveSpeakers(doc, onSpeakerActive, {
        selfDisplayName: () => currentSelf,
      });

      expect(onSpeakerActive).toHaveBeenCalledWith(
        expect.objectContaining({
          speaker: expect.objectContaining({
            participantId: 'p-self',
            displayName: 'Gaurav Sankhla',
            isSelf: true,
          }),
        }),
      );
      currentSelf = null;
      unsubscribe();
    });
    it('notifies on active speaker changes with throttling and deduplication', () => {
      vi.useFakeTimers();

      let activeSpeakerId: string | null = null;

      const wave1: MockDomNode = { attributes: { 'data-is-speaking': 'true' } };
      const tile1: MockDomNode = {
        attributes: { 'data-participant-id': 'p1' },
        children: [{ attributes: { 'aria-label': 'More options for P1' } }],
      };
      const wave2: MockDomNode = { attributes: { 'data-is-speaking': 'true' } };
      const tile2: MockDomNode = {
        attributes: { 'data-participant-id': 'p2' },
        children: [{ attributes: { 'aria-label': 'More options for P2' } }],
      };

      const rootNode: MockDomNode = { children: [tile1, tile2] };
      tile1.parent = rootNode;
      tile2.parent = rootNode;

      const doc = {
        body: {} as HTMLElement,
        querySelectorAll: (sel: string) => {
          // Dynamically attach speaking wave depending on activeSpeakerId
          tile1.children = [{ attributes: { 'aria-label': 'More options for P1' } }];
          tile2.children = [{ attributes: { 'aria-label': 'More options for P2' } }];
          if (activeSpeakerId === 'p1') {
            tile1.children.push(wave1);
            wave1.parent = tile1;
          } else if (activeSpeakerId === 'p2') {
            tile2.children.push(wave2);
            wave2.parent = tile2;
          }
          return queryAll(rootNode, sel).map((d) => makeMockElement(d));
        },
      } as unknown as Document;

      const onSpeakerActive = vi.fn();
      const unsubscribe = observeActiveSpeakers(doc, onSpeakerActive, {
        throttleMs: 50,
        silenceResetMs: 500,
      });

      // Initially no speaker
      expect(onSpeakerActive).not.toHaveBeenCalled();

      // P1 starts talking
      activeSpeakerId = 'p1';
      expect(MockMutationObserver.instances).toHaveLength(1);
      MockMutationObserver.instances[0]?.trigger();

      vi.advanceTimersByTime(50);

      expect(onSpeakerActive).toHaveBeenCalledTimes(1);
      expect(onSpeakerActive).toHaveBeenLastCalledWith(
        expect.objectContaining({
          speaker: expect.objectContaining({ participantId: 'p1' }),
          at: expect.any(Number),
        }),
      );

      // Same speaker continues talking; should deduplicate
      MockMutationObserver.instances[0]?.trigger();
      vi.advanceTimersByTime(50);
      expect(onSpeakerActive).toHaveBeenCalledTimes(1);

      // P2 speaks
      activeSpeakerId = 'p2';
      MockMutationObserver.instances[0]?.trigger();
      vi.advanceTimersByTime(50);

      expect(onSpeakerActive).toHaveBeenCalledTimes(2);
      expect(onSpeakerActive).toHaveBeenLastCalledWith(
        expect.objectContaining({
          speaker: expect.objectContaining({ participantId: 'p2' }),
          at: expect.any(Number),
        }),
      );

      unsubscribe();
      expect(MockMutationObserver.instances).toHaveLength(0);
    });

    it('reports a remote speaker whose tile comes after the user, and repeats while they talk', () => {
      vi.useFakeTimers();
      let speaking: string[] = [];
      const tile = (id: string, name: string): MockDomNode => ({
        attributes: { 'data-participant-id': id },
        children: [{ attributes: { 'aria-label': `More options for ${name}` } }],
      });
      const self = tile('me', 'Me');
      const gaurav = tile('gaurav', 'Gaurav');
      const lakshya = tile('lakshya', 'Lakshya');
      const rootNode: MockDomNode = { children: [self, gaurav, lakshya] };
      const doc = {
        body: {} as HTMLElement,
        querySelectorAll: (sel: string) => {
          for (const [node, id, name] of [
            [self, 'me', 'Me'],
            [gaurav, 'gaurav', 'Gaurav'],
            [lakshya, 'lakshya', 'Lakshya'],
          ] as const) {
            node.children = [{ attributes: { 'aria-label': `More options for ${name}` } }];
            if (speaking.includes(id)) {
              node.children.push({ attributes: { 'data-is-speaking': 'true' }, parent: node });
            }
          }
          return queryAll(rootNode, sel).map((d) => makeMockElement(d));
        },
      } as unknown as Document;

      const ids: string[] = [];
      const unsubscribe = observeActiveSpeakers(
        doc,
        (event) => ids.push(event.speaker.participantId),
        { throttleMs: 50, silenceResetMs: 1_500, heartbeatMs: 2_000 },
      );
      const mutate = () => {
        MockMutationObserver.instances[0]?.trigger();
        vi.advanceTimersByTime(50);
      };

      // The user and Gaurav talk at once: both are reported, not only the first tile.
      speaking = ['me', 'gaurav'];
      mutate();
      expect(ids).toEqual(['me', 'gaurav']);

      // Lakshya joins in while the others' marks are still shown.
      speaking = ['me', 'gaurav', 'lakshya'];
      mutate();
      expect(ids).toEqual(['me', 'gaurav', 'lakshya']);

      // Only Lakshya keeps talking, with no DOM change: repeated every 2–3 s (checked each second).
      speaking = ['lakshya'];
      vi.advanceTimersByTime(5_000);
      expect(ids.filter((id) => id === 'lakshya')).toHaveLength(3);
      expect(ids.filter((id) => id === 'gaurav')).toHaveLength(1);

      // Silence, then Gaurav again: a new turn is reported at once.
      speaking = [];
      vi.advanceTimersByTime(3_000);
      const before = ids.length;
      speaking = ['gaurav'];
      mutate();
      expect(ids.slice(before)).toEqual(['gaurav']);

      unsubscribe();
    });

    it('repeats a continuing speaker about every second by default (scale plan step 2)', () => {
      vi.useFakeTimers();
      const tile: MockDomNode = {
        attributes: { 'data-participant-id': 'asha' },
        children: [
          { attributes: { 'aria-label': 'More options for Asha' } },
          { attributes: { 'data-is-speaking': 'true' } },
        ],
      };
      const rootNode: MockDomNode = { children: [tile] };
      const doc = {
        body: {} as HTMLElement,
        querySelectorAll: (sel: string) => queryAll(rootNode, sel).map((d) => makeMockElement(d)),
      } as unknown as Document;
      const at: number[] = [];
      const start = Date.now();
      const unsubscribe = observeActiveSpeakers(doc, (event) => at.push(event.at - start));
      vi.advanceTimersByTime(5_000);
      unsubscribe();
      expect(DEFAULT_HEARTBEAT_MS).toBe(1_000);
      expect(at.length).toBeGreaterThanOrEqual(5);
      const gaps = at.slice(1).map((t, i) => t - (at[i] ?? 0));
      expect(Math.max(...gaps)).toBeLessThanOrEqual(1_500);
    });
  });
});
