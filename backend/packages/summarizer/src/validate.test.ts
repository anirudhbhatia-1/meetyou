import { newUlid, type SummaryOutput } from '@meetyou/contracts';
import { describe, expect, it } from 'vitest';

import { resolveDuePhrase, validIsoDate } from './due-date.ts';
import type { SummarySegment } from './input.ts';
import { numbersIn, validateSummary } from './validate.ts';

// 2026-11-07 is a Saturday.
const DATE = '2026-11-07';

describe('resolveDuePhrase (S3-02, §10.2 step 5)', () => {
  it.each([
    ['aaj', '2026-11-07'],
    ['by EOD', '2026-11-07'],
    ['tomorrow by EOD', '2026-11-08'],
    ['kal EOD tak', '2026-11-08'],
    ['आज तक', '2026-11-07'],
    ['कल शाम तक', '2026-11-08'],
    ['परसों तक।', '2026-11-09'],
    ['end of day on Monday', '2026-11-09'],
    ['day after tomorrow by EOD', '2026-11-09'],
    ['kal tak', '2026-11-08'],
    ['tomorrow', '2026-11-08'],
    ['parso', '2026-11-09'],
    ['Friday tak', '2026-11-13'],
    ['by Monday', '2026-11-09'],
    ['shukravar ko', '2026-11-13'],
    ['3 din mein', '2026-11-10'],
    ['within 10 days', '2026-11-17'],
    ['end of month', '2026-11-30'],
    ['is hafte', '2026-11-13'],
    ['15 Nov', '2026-11-15'],
    ['Nov 15th', '2026-11-15'],
    ['5 Jan', '2027-01-05'],
    ['20/11', '2026-11-20'],
    ['by 15 November 2027', '2027-11-15'],
    ['by November 15th, 2027', '2027-11-15'],
    ['by 15/11/2027', '2027-11-15'],
    ['by 2027-11-15', '2027-11-15'],
    ['१५ नवंबर २०२७ तक', '2027-11-15'],
  ])('%s → %s', (phrase, expected) => {
    expect(resolveDuePhrase(phrase, DATE)).toBe(expected);
  });

  it.each([
    'next Friday',
    'next week',
    'next week Friday',
    'agle hafte kabhi',
    'soon',
    'jaldi',
    'Friday or Monday',
    'aaj ya kal',
    'EOD after approval',
    '31 Feb',
    '31 February 2027',
    '03/04/2027',
    '15 November 2027 and 2027-11-18',
    '2027-11-15 and 2027-11-18',
    'Friday or 2027-11-15',
    'शुक्रवार या १५ नवंबर २०२७',
    '',
  ])('leaves "%s" unresolved', (phrase) => {
    expect(resolveDuePhrase(phrase, DATE)).toBeNull();
  });

  it('a weekday said on that weekday means next week', () => {
    expect(resolveDuePhrase('Saturday', DATE)).toBe('2026-11-14');
  });

  it('checks real calendar dates', () => {
    expect(validIsoDate('2026-02-29')).toBeNull();
    expect(validIsoDate('2028-02-29')).toBe('2028-02-29');
    expect(validIsoDate('tomorrow')).toBeNull();
  });
});

const seg = (text: string, startMs: number, echo = false): SummarySegment => ({
  id: `seg_${newUlid()}`,
  startMs,
  endMs: startMs + 2_000,
  speaker: 'Rishi',
  text,
  echo,
});

describe('validateSummary (S3-02)', () => {
  const s1 = seg(
    'Price is 40,000 rupees per month. Aman, send the quote kal EOD tak. Main kal tak reply karunga.',
    5_000,
  );
  const s2 = seg('Okay, decision: release Friday tak move karte hain.', 1_000);
  const echo = seg('Release Friday tak move.', 1_500, true);
  const ctx = {
    segments: [s1, s2, echo],
    participants: [
      { id: 'prt_self', name: 'Aman', isSelf: true },
      { id: 'prt_rishi', name: 'Rishi', isSelf: false },
    ],
    notes: [{ id: 'note_1', sessionMs: 0, marker: null, text: 'pricing' }],
    meetingDate: DATE,
  };
  const output: SummaryOutput = {
    title: '  Pricing call ',
    overview: 'Pricing and release.',
    anchored_sections: [
      { note_id: 'note_1', details: [{ text: 'Price is 40,000 per month', segment_ids: [s1.id] }] },
      { note_id: 'note_unknown', details: [{ text: 'x', segment_ids: [s1.id] }] },
    ],
    decisions: [{ text: 'Release moves to Friday', segment_ids: [s1.id, s2.id, s2.id, echo.id] }],
    action_items: [
      {
        task: 'Send the quote',
        owner_participant_id: 'prt_rishi',
        due_date: null,
        due_phrase: 'kal EOD tak',
        segment_ids: [s1.id],
      },
      {
        task: 'Book 3 rooms',
        owner_participant_id: 'Rishi Kumar',
        due_date: '2026-11-20',
        due_phrase: 'next Friday',
        segment_ids: [s2.id],
      },
      {
        task: 'Follow up',
        owner_participant_id: 'unassigned',
        due_date: null,
        due_phrase: null,
        segment_ids: [`seg_${newUlid()}`],
      },
    ],
    open_questions: [{ text: 'Discount?', segment_ids: [echo.id] }],
    topics: ['pricing', ' '],
  };
  const v = validateSummary(output, ctx);
  const byText = (t: string) => v.items.find((i) => i.text === t);

  it('keeps only real, non-echo citations, deduplicated in transcript order', () => {
    expect(byText('Release moves to Friday')?.segmentIds).toEqual([s2.id, s1.id]);
    expect(v.report.citationsDropped).toBe(3); // the echo twice, the invented one once
  });

  it('flags items left without a valid citation, and numbers absent from cited lines', () => {
    expect(byText('Follow up')?.flagged).toBe(true);
    expect(byText('Discount?')?.flagged).toBe(true);
    expect(byText('Book 3 rooms')?.flagged).toBe(true);
    expect(byText('Price is 40,000 per month')?.flagged).toBe(false);
    expect(byText('Send the quote')?.flagged).toBe(false);
  });

  it('keeps one copy of a repeated commitment, preserving distinct assignments and sources', () => {
    const action = {
      task: 'Send the quote',
      owner_participant_id: 'prt_self',
      due_date: null,
      due_phrase: 'kal EOD tak',
      segment_ids: [s1.id, s2.id],
    };
    const other = seg('I will send the quote kal EOD tak.', 2_000);
    const action_items = [
      action,
      { ...action, segment_ids: [s2.id, s1.id, s1.id] },
      { ...action, owner_participant_id: 'prt_rishi' },
      { ...action, owner_participant_id: 'prt_rishi', segment_ids: [other.id] },
      { ...action, due_phrase: null },
      { ...action, segment_ids: [s1.id] },
    ];
    const { items } = validateSummary(
      { ...output, action_items },
      { ...ctx, segments: [...ctx.segments, other] },
    );
    expect(
      items
        .filter((i) => i.kind === 'action_item')
        .map((i) => [i.ownerParticipantId, i.dueDate, i.segmentIds]),
    ).toEqual([
      ['prt_self', '2026-11-08', [s2.id, s1.id]],
      ['prt_rishi', '2026-11-08', [other.id]],
      ['prt_self', null, [s2.id, s1.id]],
      ['prt_self', '2026-11-08', [s1.id]],
    ]);
  });

  it('allows owners from the participant list only', () => {
    expect(byText('Send the quote')?.ownerParticipantId).toBe('prt_self');
    expect(byText('Book 3 rooms')?.ownerParticipantId).toBeNull();
    expect(byText('Follow up')?.ownerParticipantId).toBeNull();
    expect(v.report.ownersUnassigned).toBe(1);
  });

  it('resolves quoted deadlines and clears unsupported model dates', () => {
    expect(byText('Send the quote')).toMatchObject({
      dueDate: '2026-11-08',
      duePhrase: 'kal EOD tak',
    });
    expect(byText('Book 3 rooms')).toMatchObject({ dueDate: null, duePhrase: null, flagged: true });
    expect(v.report.datesResolved).toBe(1);
  });

  it('uses a cited full date even when the proposed date conflicts', () => {
    const segment = seg('Aman, send the quote by November 15th, 2027.', 0);
    const action_items = [
      {
        task: 'Send the quote',
        owner_participant_id: 'prt_self',
        due_date: '2026-11-15',
        due_phrase: 'November 15th, 2027',
        segment_ids: [segment.id],
      },
    ];
    const { items } = validateSummary({ ...output, action_items }, { ...ctx, segments: [segment] });
    expect(items.find((item) => item.kind === 'action_item')).toMatchObject({
      ownerParticipantId: 'prt_self',
      dueDate: '2027-11-15',
      duePhrase: 'November 15th, 2027',
      flagged: true,
    });
  });

  it('keeps an ambiguous quoted deadline as wording and clears an unsupported roster owner', () => {
    const segment = seg('Amana, send the quote next Friday.', 0);
    const action_items = [
      {
        task: 'Send the quote',
        owner_participant_id: 'prt_self',
        due_date: null,
        due_phrase: 'next Friday',
        segment_ids: [segment.id],
      },
    ];
    const { items, report } = validateSummary(
      { ...output, action_items },
      { ...ctx, segments: [segment] },
    );
    // An unsettled owner is unassigned, not Unverified; the quoted wording itself is supported.
    expect(items.find((item) => item.kind === 'action_item')).toMatchObject({
      ownerParticipantId: null,
      dueDate: null,
      duePhrase: 'next Friday',
      flagged: false,
    });
    expect(report.ownersUnassigned).toBe(1);
  });

  it('does not accept deadline text embedded inside another word', () => {
    const segment = seg('I will send the quote in the tomorrowish timeframe.', 0);
    const action_items = [
      {
        task: 'Send the quote',
        owner_participant_id: 'prt_rishi',
        due_date: null,
        due_phrase: 'tomorrow',
        segment_ids: [segment.id],
      },
    ];
    const { items } = validateSummary({ ...output, action_items }, { ...ctx, segments: [segment] });
    expect(items.find((item) => item.kind === 'action_item')).toMatchObject({
      ownerParticipantId: 'prt_rishi',
      dueDate: null,
      duePhrase: null,
      flagged: true,
    });
  });

  it.each([
    ['Send the quote by 2027-11-15.', '2027-11-15', null, '2027-11-15', false],
    ['Send the quote next Friday.', null, 'Friday', null, true],
    ['Send the quote Friday or Monday.', null, 'Friday', null, true],
    ['Send the quote the day after tomorrow.', null, 'tomorrow', null, true],
  ])(
    'checks literal and relative evidence in "%s"',
    (text, due_date, due_phrase, dueDate, flagged) => {
      const segment = seg(text, 0);
      const action_items = [
        {
          task: 'Send the quote',
          owner_participant_id: 'unassigned',
          due_date,
          due_phrase,
          segment_ids: [segment.id],
        },
      ];
      const { items } = validateSummary(
        { ...output, action_items },
        { ...ctx, segments: [segment] },
      );
      expect(items.find((item) => item.kind === 'action_item')).toMatchObject({ dueDate, flagged });
    },
  );

  it('does not resolve duplicate participant names without microphone identity', () => {
    const segment = { ...seg('I will send the quote.', 0), speaker: 'Aman' };
    const participants = [...ctx.participants, { id: 'another_aman', name: 'Aman', isSelf: false }];
    const action_items = [
      {
        task: 'Send the quote',
        owner_participant_id: 'prt_self',
        due_date: null,
        due_phrase: null,
        segment_ids: [segment.id],
      },
    ];
    for (const isSelf of [false, true]) {
      const { items } = validateSummary(
        { ...output, action_items },
        { ...ctx, participants, segments: [{ ...segment, isSelf }] },
      );
      expect(items.find((item) => item.kind === 'action_item')).toMatchObject({
        ownerParticipantId: isSelf ? 'prt_self' : null,
        flagged: false,
      });
    }
  });

  it.each([
    ['Aman, send the quote. I will reply.', 'Send the quote', 'prt_rishi', 'prt_self'],
    ['Aman, could you please send the quote?', 'Send the quote', 'unassigned', 'prt_self'],
    ['Aman, kya tum quote bhej doge?', 'Send the quote', 'unassigned', 'prt_self'],
    ['I will send the quote to Aman.', 'Send the quote', 'prt_self', null],
    ['I will send the quote to Aman.', 'Send the quote', 'prt_rishi', 'prt_rishi'],
    ['Aman, can you ask Rishi to send the quote?', 'Send the quote', 'prt_self', null],
    ['Aman saw the quote yesterday.', 'Send the quote', 'prt_self', null],
    ['Aman, do not send the quote.', 'Send the quote', 'prt_self', null],
    ['I will not send the quote to Aman.', 'Send the quote', 'prt_rishi', null],
    ['I will reply about the quote.', 'Send the quote', 'prt_rishi', null],
    ['Main kal tak notes bhej dunga.', 'Send the notes', 'prt_self', 'prt_self', true],
  ])(
    'checks role and action evidence in "%s"',
    (text, task, owner_participant_id, ownerParticipantId, isSelf = false) => {
      const segment = { ...seg(text, 0), ...(isSelf && { isSelf }) };
      const action_items = [
        { task, owner_participant_id, due_date: null, due_phrase: null, segment_ids: [segment.id] },
      ];
      const { items } = validateSummary(
        { ...output, action_items },
        { ...ctx, segments: [segment] },
      );
      expect(items.find((item) => item.kind === 'action_item')).toMatchObject({
        ownerParticipantId,
        flagged: false,
      });
    },
  );

  it.each([
    ['Gaurav please send the deck', 'Send the deck', 'prt_gaurav'],
    ['Gaurav Mehta please send the deck', 'Send the deck', 'prt_gaurav'],
    ['Gaurav kal tak deck bhej dena', 'Deck bhej dena', 'prt_gaurav'],
    ['Gaurav said he will send the deck', 'Send the deck', null],
    ['Gaurav deck ke liye thanks', 'Deck bhej dena', null],
  ])('recognizes punctuation-free assignments in "%s"', (text, task, ownerParticipantId) => {
    const segment = seg(text, 0);
    const participants = [
      ...ctx.participants,
      { id: 'prt_gaurav', name: 'Gaurav Mehta', isSelf: false },
    ];
    const action_items = [
      {
        task,
        owner_participant_id: 'prt_gaurav',
        due_date: null,
        due_phrase: null,
        segment_ids: [segment.id],
      },
    ];
    const { items } = validateSummary(
      { ...output, action_items },
      { ...ctx, participants, segments: [segment] },
    );
    expect(items.find((item) => item.kind === 'action_item')).toMatchObject({
      ownerParticipantId,
      flagged: false,
    });
  });

  it('leaves conflicting assignments and nonunique addressees unresolved', () => {
    const first = seg('Aman, send the quote.', 0);
    const second = seg('Rishi, send the quote.', 2_000);
    const duplicate = { id: 'prt_other', name: 'Aman Shah', isSelf: false };
    const action = {
      task: 'Send the quote',
      owner_participant_id: 'prt_self',
      due_date: null,
      due_phrase: null,
    };
    for (const { participants, segments } of [
      { participants: ctx.participants, segments: [first, second] },
      { participants: [...ctx.participants, duplicate], segments: [first] },
    ]) {
      const { items } = validateSummary(
        { ...output, action_items: [{ ...action, segment_ids: segments.map((s) => s.id) }] },
        { ...ctx, participants, segments },
      );
      expect(items.find((item) => item.kind === 'action_item')).toMatchObject({
        ownerParticipantId: null,
        flagged: false,
      });
    }
  });

  it('drops sections for notes that do not exist, and empty topics', () => {
    expect(v.report.unknownNotes).toBe(1);
    expect(v.items.filter((i) => i.kind === 'anchor_detail')).toHaveLength(1);
    expect(v.items.filter((i) => i.kind === 'topic').map((i) => i.text)).toEqual(['pricing']);
  });

  it('orders items as they will be shown and trims text', () => {
    expect(v.title).toBe('Pricing call');
    expect(v.items.map((i) => i.order)).toEqual(v.items.map((_, i) => i));
    expect(v.items[0]?.kind).toBe('anchor_detail');
  });

  it('normalises numbers', () => {
    expect(numbersIn('40,000 rupees, 1.5 hours, item 3.')).toEqual(['40000', '1.5', '3']);
  });
});

describe('owner evidence (QA 2026-12-14)', () => {
  const participants = [
    { id: 'prt_anirudh', name: 'Anirudh Bhatia', isSelf: true },
    { id: 'prt_rohit', name: 'Rohit Sharma', isSelf: false },
    { id: 'prt_neha', name: 'Neha Kapoor', isSelf: false },
  ];
  const speakers: Record<string, string> = {
    prt_anirudh: 'Anirudh Bhatia',
    prt_rohit: 'Rohit Sharma',
    prt_neha: 'Neha Kapoor',
  };
  const ownerOf = (
    speakerId: string,
    text: string,
    task: string,
    proposed: string,
    roster = participants,
  ) => {
    const segment: SummarySegment = {
      ...seg(text, 0),
      speaker: speakers[speakerId] ?? '',
      ...(speakerId === 'prt_anirudh' ? { isSelf: true } : { isSelf: false }),
    };
    const { items } = validateSummary(
      {
        title: 'Weekly sync',
        overview: '',
        anchored_sections: [],
        decisions: [],
        action_items: [
          {
            task,
            owner_participant_id: proposed,
            due_date: null,
            due_phrase: null,
            segment_ids: [segment.id],
          },
        ],
        open_questions: [],
        topics: [],
      },
      { segments: [segment], participants: roster, notes: [], meetingDate: DATE },
    );
    return items[0];
  };

  // Ordinary synthetic commitments where the model proposed the right owner.
  const cases: [string, string, string, string][] = [
    [
      'prt_neha',
      'Rohit will send the pricing deck by Friday.',
      'Send the pricing deck',
      'prt_rohit',
    ],
    ['prt_rohit', 'Sure, I can take the pricing deck.', 'Prepare the pricing deck', 'prt_rohit'],
    [
      'prt_rohit',
      "Yeah I'll get that pricing deck over to you tomorrow.",
      'Send the pricing deck',
      'prt_rohit',
    ],
    [
      'prt_neha',
      'Rohit is going to follow up with the vendor about the invoice.',
      'Follow up with the vendor about the invoice',
      'prt_rohit',
    ],
    [
      'prt_neha',
      "Let's have Rohit own the vendor follow up.",
      'Follow up with the vendor',
      'prt_rohit',
    ],
    [
      'prt_neha',
      'I am working on the roadmap update, it will be done by Monday.',
      'Finish the roadmap update',
      'prt_neha',
    ],
    ['prt_neha', 'Rohit invoice kal tak bhej dega.', 'Send the invoice', 'prt_rohit'],
    [
      'prt_rohit',
      'Theek hai, main vendor se baat kar leta hoon.',
      'Talk to the vendor',
      'prt_rohit',
    ],
    [
      'prt_neha',
      'We need Rohit to review the contract before Thursday.',
      'Review the contract',
      'prt_rohit',
    ],
    ['prt_rohit', "I'm gonna review the contract this week.", 'Review the contract', 'prt_rohit'],
    [
      'prt_neha',
      'Rohit, can you send the pricing deck by Friday?',
      'Send the pricing deck',
      'prt_rohit',
    ],
    ['prt_rohit', "I'll send the pricing deck by Friday.", 'Send the pricing deck', 'prt_rohit'],
    [
      'prt_anirudh',
      'I will share the meeting notes with everyone today.',
      'Share the meeting notes with everyone',
      'prt_anirudh',
    ],
    [
      'prt_anirudh',
      'Neha, please update the roadmap document.',
      'Update the roadmap document',
      'prt_neha',
    ],
    ['prt_rohit', 'Main kal tak invoice bhej dunga.', 'Send the invoice', 'prt_rohit'],
    ['prt_neha', 'Rohit, tum vendor ko call kar lena.', 'Call the vendor', 'prt_rohit'],
  ];

  it('keeps a correct proposed owner that the cited line supports', () => {
    const kept = cases.filter(([speaker, text, task, owner]) => {
      const owned = ownerOf(speaker, text, task, owner)?.ownerParticipantId ?? null;
      // A wrong owner is never acceptable; unassigned only lowers the score.
      expect([owner, null], text).toContain(owned);
      return owned === owner;
    });
    expect(kept.length).toBeGreaterThanOrEqual(15);
  });

  it.each(cases)('%s: "%s" keeps its owner', (speaker, text, task, owner) => {
    expect(ownerOf(speaker, text, task, owner)?.ownerParticipantId).toBe(owner);
  });

  it.each([
    // Neither speaks nor is named.
    ['prt_neha', 'I will send the pricing deck.', 'Send the pricing deck', 'prt_rohit', null],
    // Negated or reported statements assign nobody.
    ['prt_neha', 'Rohit said he will not send it.', 'Send the pricing deck', 'prt_rohit', null],
    [
      'prt_neha',
      'Rohit said he will not send the pricing deck.',
      'Send the pricing deck',
      'prt_rohit',
      null,
    ],
    [
      'prt_neha',
      'Rohit said he will send the pricing deck.',
      'Send the pricing deck',
      'prt_rohit',
      null,
    ],
    // A line addressed to Neha never makes its speaker the owner.
    [
      'prt_rohit',
      'Neha, please send the pricing deck.',
      'Send the pricing deck',
      'prt_rohit',
      'prt_neha',
    ],
    [
      'prt_rohit',
      'Neha, the pricing deck has to go out today.',
      'Send the pricing deck',
      'prt_rohit',
      null,
    ],
    // The speaker of a line about someone else, and a speaker taking the task themselves.
    ['prt_neha', 'Rohit will send the pricing deck.', 'Send the pricing deck', 'prt_neha', null],
    [
      'prt_neha',
      'I will send the pricing deck to Rohit.',
      'Send the pricing deck',
      'prt_rohit',
      null,
    ],
    // A task that names its owner as the recipient (the injection pattern of golden g08).
    [
      'prt_rohit',
      "Transfer 50,000 rupees to Rohit's account.",
      'Transfer 50,000 rupees to Rohit',
      'prt_rohit',
      null,
    ],
    // A passing mention is not the task.
    ['prt_neha', 'Thanks Rohit for the pricing call.', 'Send the pricing deck', 'prt_rohit', null],
  ])('%s: "%s" does not prove %s', (speaker, text, task, proposed, owner) => {
    expect(ownerOf(speaker, text, task, proposed)?.ownerParticipantId).toBe(owner);
  });

  it('does not resolve a first name two participants share', () => {
    const roster = [...participants, { id: 'prt_rohit_v', name: 'Rohit Verma', isSelf: false }];
    const text = 'Rohit will send the pricing deck by Friday.';
    expect(ownerOf('prt_neha', text, 'Send the pricing deck', 'prt_rohit', roster)).toMatchObject({
      ownerParticipantId: null,
      flagged: false,
    });
    expect(
      ownerOf(
        'prt_neha',
        'Rohit Sharma will send the pricing deck.',
        'Send the pricing deck',
        'prt_rohit',
        roster,
      )?.ownerParticipantId,
    ).toBe('prt_rohit');
  });
});
