# ADR-0015: Meet live captions as a naming and completeness signal

| Field | Value |
|---|---|
| Status | **Accepted** (Anirudh, 2026-12-09): captions as a signal, backend first; the Meet caption reader is on since 2026-12-09 (point 4) |
| Date | 2026-12-09 |
| Changes | PRD FR-SPK-04 (P2) is built now; `transcript_segments.source` gains `caption`; new table `caption_signals` (migration 0013) |
| Related | [TRANSCRIPTION_REMAINING_PLAN.md](../TRANSCRIPTION_REMAINING_PLAN.md) part C · [ADR-0011](0011-video-screen-recording.md) (tab capture) · [ADR-0010](0010-meeting-bot.md) (notetaker) · AGENTS §2 |

## 1. Context

Tab capture gives one mono mix of every remote person. When two people talk at once Deepgram
transcribes one voice and the other's words are lost, live and in the batch pass. A speaker whose
tile is off screen gets no speaking mark, so their lines stay "Speaker N". Meet's own live captions
carry the speaker's name with each line, for overlapping and off-screen speakers alike.

## 2. Decision drivers

- Fix naming and lost words in 5–10 person calls without a new vendor or audio path.
- AGENTS §2: captions must never be the only transcript source.
- No new personal data beyond what the transcript already holds; delete with the meeting.

## 3. Decision

1. **Signal, not source.** The adapter reports finished caption lines (`caption.observed`, already
   in the contract) with the speaker's Meet ID when it can be matched, else none. The gateway stores
   them in `caption_signals`; text is stored like transcript text and never logged.
2. **Naming.** The worker turns each caption line with a speaker into speaker marks across the
   line's estimated span (350 ms a word, at most 8 s), so every existing naming rule applies: a
   second person's caption inside a line makes it mixed, exactly like a second mark.
3. **Completeness, off by default.** When `CAPTION_COMPLETENESS=on` in the worker, the batch pass
   adds a caption line as a transcript line (`source: 'caption'`) where under 40% of its words appear
   in the stored remote text around it. Audio-derived text is never replaced. It stays off until the
   web and side panel show a "from captions" marker (DESIGN addition, to agree with Anirudh).
   **On since 2026-12-10** (Anirudh: "make this perfect"): the web transcript labels such lines
   "from captions" (DESIGN §12.5) and `infra/azure/apps.tf` sets `CAPTION_COMPLETENESS = "on"` for
   the worker. A nine-voice synthetic test that day measured about 20% of words lost when people
   talk over each other; the batch pass does not recover them, captions can.
4. **Caption reader on (amended 2026-12-09, Anirudh: "fix all of them").** First kept behind
   `MEET_CAPTIONS_ENABLED = false` until a live check. Now on: the region (`role=region` "Captions",
   `jsname="tgaKEf"`), speaker (`.NWpY1d`) and text (`.ygicle`) selectors match a public caption
   reader that checked them in a live Meet on 2026-12-04 (github.com/Mujaina/meet-selectors). The
   row selector is still ours and unverified. Our first live call with captions on confirms them;
   wrong pairings there mean turning the flag off again. Captions are read only while the user
   has them on.
5. **Captions must be on in Meet.** The user turns them on; a prompt in the side panel for 3+
   person calls is a later DESIGN item.

## 4. Options considered

| Option | Verdict |
| --- | --- |
| Captions as a signal (this ADR) | Accepted: Phase 1 scope, per-speaker text and names, no new vendor. |
| Notetaker bot per participant | Rejected for this problem: a bot also receives one mixed stream. |
| Meet REST API transcripts | Later: needs Workspace editions and admin consent. |
| Speech separation on the mix | Not for Phase 1: heavy, unproven on Hinglish, cost per minute. |

## 5. Consequences

- New table and a widened CHECK (migration 0013); deletion cascades with the meeting. Account
  export includes caption-derived transcript lines (they are segments); raw caption signals are not
  exported, like speaker signals.
- Caption selectors break when Meet changes, like every Meet DOM read; the reader keeps its
  selectors in `selectors.ts` with fallbacks.
- Caption language follows the user's Meet caption setting, not ours.

## 6. Verification

- **[Verify]** caption container and line selectors, speaker name element, and the lag between
  speech and the caption line, in a live 3+ person call (read-only).
- **[Verify]** that a caption line's text settles within about 1.5 s of the speaker pausing.
- Staging: the consented 5+ person call counts words recovered at overlaps with completeness on.

## 7. Sources

- AGENTS §2, PRD FR-SPK-04, TRANSCRIPTION_REMAINING_PLAN.md part C (2026-12-09).
