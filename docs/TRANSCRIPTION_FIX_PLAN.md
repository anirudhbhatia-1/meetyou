# Transcription reliability: language selection and remote speaker names

**Implementation proposal · 5 December 2026 · baseline `8c1c8d3` on `anirudh`**

Two product decisions depend on different evidence. The application already sends the selected language to Deepgram. Measure English-only Auto and Hinglish recognition before changing that policy. Remote naming still has reproducible false positives. Fix those first by requiring evidence for the person assigned to each remote line. The acceptance criterion for the scripted attribution test is **zero incorrect personal names**, with generic labels counted separately to expose the cost in naming coverage.

## Progress (6 December 2026)

Commit `e1b0399` implements B1–B5 and the A1–A2 regression tests. The December 6 local check passed all 892 tests with Redis, and the staging extension built successfully. A separate real PostgreSQL test verified both orders of a concurrent API rename and batch replacement.

**Staging is running the previous gateway and worker, `8c1c8d3`.** The new revisions became healthy, but the synthetic smoke job failed and the rollout reverted. The internal failing smoke step remains unknown. Obtain approval before rerunning a metered smoke test. The A3 paid fixture trial, A4 Auto decision, B6 consented three-person Meet, human review and any shared schema changes remain open. [Deployment run](https://github.com/anirudhbhatia-1/meetyou/actions/runs/47489521050) · [Handoff](../HANDOFF.md)

## What reached staging

| Revision | Effect |
| --- | --- |
| `81f1ceb` | Improved participant identity extraction, alias handling, roster forwarding, and provisional names in the extension. |
| `0495802` | Added the per-lane coverage guard. A replacement must contain speech and cover at least 80% of each live speech segment. When the live lane had eight or more words, it must also retain at least half the word count. Preserve this guard throughout the work. |
| `8c1c8d3` | Connected language settings to both STT paths. Added repeated speaker marks, per-line names, supported word splits, and line-by-line batch name carry-over. |

The December 4 handoff entries and sibling language-session note recorded in-progress edits. The subsequent commit includes both fixes. The Azure deployment workflow for that SHA completed image build, rollout, revision health checks and its smoke test. This verifies the December 4 backend deployment. The tester’s installed extension version, the language recognition quality, and the original incident’s signal sequence are still unknown. No real meeting content was inspected. [Deployment run](https://github.com/anirudhbhatia-1/meetyou/actions/runs/47319727045) · [Handoff](../HANDOFF.md) · [Ownership and stages](IMPLEMENTATION_PLAN.md)

## A. Wrong-language text

### 1. Problem and impact

English, Hindi, and Hinglish speech could appear as Spanish or Japanese. The report included local microphone speech, so the failure can occur independently of remote-speaker attribution. Live recognition affects the side panel and stored segments. An eligible batch job can subsequently replace segments and regenerate notes.

### 2. Cause and execution path

Previously both adapters used the same multilingual request and ignored the saved preference. Spanish and Japanese are among the languages available to that model. A wrong multilingual recognition is a plausible explanation for the incident. Its actual audio and provider response are unknown.

| What people speak | Previous live and batch requests | Current live and batch requests |
| --- | --- | --- |
| Auto (default) | `language=multi&language_hint=hi&language_hint=en` | `language=hi` |
| English | Same multilingual request | `language=en` |
| Hindi | Same multilingual request | `language=hi` |
| Hinglish | Same multilingual request | `language=hi` |

All rows use Nova-3. Current requests omit hints and language detection. On Nova-3 multilingual, hints bias the model and support mid-sentence code-switching across supported languages. There is no Hindi–English-only allowlist for multilingual streaming. Batch can use repeated `detect_language=en&detect_language=hi` to select one dominant language per channel. That option has different semantics and is unavailable on streaming. Fixed Hindi can recognize English words within Hinglish; the request alone establishes nothing about their accuracy. [Deepgram language prompting](https://developers.deepgram.com/docs/nova-3-language-prompting) · [Language detection](https://developers.deepgram.com/docs/language-detection)

1. **Save.** Web Settings and extension onboarding patch `transcriptLanguageMode`. The settings API persists the choice. The Phase 1 workspace-scoped database lookup falls back to Auto if no settings row exists. [Web Settings, line 276](../web/src/screens/Settings.tsx) · [Onboarding, line 186](../extension/src/onboarding/main.tsx) · [Settings route, line 151](../backend/apps/api/src/routes/settings.ts) · [Database lookup, line 270](../backend/packages/db/src/meetings-repo.ts)
2. **Capture.** At first admission the gateway reads the setting into the session record. Both lanes open STT with this value. Reconnect or takeover with an intact registry record keeps it. A legacy record missing the language field resolves to Auto. Reconstruction after losing the entire record reads the then-current preference. [Admission and takeover, lines 291 and 345](../backend/apps/gateway/src/server.ts) · [Registry, line 192](../backend/apps/gateway/src/registry.ts) · [Provider open, line 724](../backend/apps/gateway/src/session.ts)
3. **Reprocess.** The worker reads the current workspace setting once per job invocation, before the lane loop. A settings change between capture, batch, and a retry can change the model used on the same meeting. This divergence is confirmed in code. Its role in the reported incident is unknown. [Batch task, lines 183–196](../backend/packages/pipeline/src/batch/task.ts)
4. **Store.** Both adapters preserve a supplied provider tag and fill an absent one with the requested code. Previously an untagged result could end up as `und`. A segment tagged `hi` therefore may simply record the request mode. Checking only that field would miss wrong words. [Mode mapping, line 19](../backend/packages/providers/src/stt/deepgram-language.ts) · [Streaming parser, line 144](../backend/packages/providers/src/stt/deepgram-streaming.ts) · [Batch parser, line 96](../backend/packages/providers/src/stt/deepgram-batch.ts)

### 3. Existing coverage and open evidence

Provider tests cover the four mappings and untagged responses. Gateway and worker tests cover reading a saved preference. Existing registry tests cover a round trip. A full takeover after changing the user setting and paired recognition trials remain to be verified. The recorded MUCS batch result for Hindi was 12.4% spelling-insensitive WER and 23.6% code-switch WER, versus 11.5% and 20.6% for multilingual. These measurements concern batch Hinglish, not streaming or English-only Auto. [Provider tests](../backend/packages/providers/src/providers.test.ts) · [Gateway tests](../backend/apps/gateway/src/realtime.test.ts) · [Batch tests](../backend/packages/pipeline/src/batch/batch.test.ts) · [Provider decision §4.2 and §6.1](adr/0001-stt-provider.md)

### 4. Implementation sequence

1. Keep production `deepgramLanguage`, `deepgramStreamUrl`, and `deepgramBatchUrl` unchanged during verification. Extend `realtime.test.ts` with a fake provider recording opens on both lanes, a shared registry, and a second gateway. Exercise intact, legacy and missing-record behavior independently.
2. Have the integration owner extend `batch.test.ts` to change the preference between initial admission and batch, then again before a simulated retry. Assert the actual provider options, independently of transcript replacement.
3. With approval for paid requests, use the existing [STT benchmark methodology](STT_BENCHMARK_PLAN.md) and synthetic or expressly approved fixtures. Run identical audio through the production streaming and batch adapters. Compare fixed English and Hindi on English-only audio, and fixed Hindi versus hinted multilingual on Hindi/English switches. Record request configuration, audio duration, reference word counts, normalized WER, switch-window WER, and unrelated-language substitutions. A provider language tag is insufficient evidence.
4. Decide Auto after reviewing both English and Hinglish results. Keeping Hindi favors current Hinglish behavior. Switching to English risks Hindi calls. Multilingual with hints restores native switching and reintroduces unrelated-language selection. Explicit English already handles known English meetings. If meeting-start mode must persist across later jobs, propose a durable snapshot with an explicit legacy fallback, workspace isolation, and retry tests. Seek approval before changing shared schema or queue contracts.

### 5. Verification matrix

| Setup | Expected result | Where |
| --- | --- | --- |
| Four saved modes × two lanes × live/batch; tagged and untagged responses | Exact request in the mapping table. Real tags preserved, fallback code stored when absent. | Local, fake provider and persistence |
| Save in web Settings and extension onboarding; repeat with no saved record | Stored choice reaches a new session. Missing setting selects Auto. Summary-language setting has no effect. | Local API and gateway |
| Start English, change preference, reconnect and take over on a second gateway | Intact record stays English on both lanes. Legacy absence uses Auto. Entirely missing record exercises reconstruction separately. | Local, disposable Redis |
| Change preference before batch and retry | Capture the actual policy at each invocation. If snapshot semantics are approved, update this test to enforce identical mode on retries. | Local worker |
| English-only Auto against explicit English, headset and laptop conditions | Report paired scores and error examples from synthetic fixtures. Provisional English targets are ≤10% and ≤15% WER respectively. | Approved provider trial |
| Hindi-only and within-sentence Hinglish, including short replies and names | Report normalized and switch-window WER separately in both paths. Provisional Hinglish targets are ≤18% headset and ≤25% laptop mic. | Approved provider trial; [PRD §15.4](PRD.md) |

### 6. Release and historical impact

The current mapping already reached staging. Verification does not require a new release. A later mapping change affects both gateway and worker and needs both revisions aligned. Existing transcripts retain their stored text. Batch can change a meeting only when eligible, its audio is retained, and the replacement guards pass. Never bulk-reprocess users’ meetings as part of verification. A service rollback changes future processing; it cannot restore rows already replaced.

## B. Wrong remote participant name

### 1. Problem and impact

The recorder’s microphone is the `me` lane. All remote participants share one `them` lane. The extension’s provisional side-panel labels, the worker’s first saved names, and the batch transcript are three distinct outputs. A wrong name can attach a decision or follow-up to the wrong person even when every word was captured correctly.

### 2. Cause and reproducible remaining failures

The Meet adapter combines tile and available People-panel identities, sometimes using name-derived IDs. The recorder sends observed identities as `participant.joined` and timed remote speaking marks as `speaker.active`. The gateway persists identities and signal times. The assembler splits finals into diarized runs on the session clock. A diarization number is local to the provider stream. The contract defines `caption.observed`, but the current Meet path has no production caption emitter or gateway naming handler for it. [Adapter, lines 110 and 163](../extension/src/adapters/meet/speaker-signal.ts) · [Recorder, lines 269 and 388](../extension/src/offscreen/recorder.ts) · [Gateway, line 511](../backend/apps/gateway/src/session.ts) · [Assembler, line 47](../backend/apps/gateway/src/assembler.ts) · [Event contract](../shared/contracts/src/events.ts)

Before the December 4 change, the first marked tile could mask a second speaker. Long turns had only a start mark. A remote mark could cover up to 15 seconds, and a majority vote could label a whole cluster. A missed reply following another participant’s turn, overlapping speakers, or a provider number reused after reconnect can explain the reported name swap. The incident’s real sequence remains unverified.

| Confirmed residual problem at the baseline | Consequence and implementation target |
| --- | --- |
| With only A in the observed remote roster and no signals, `soleOtherParticipant` returns A. An unseen B leaves exactly the same inputs as a true two-person call. | Every unnamed remote cluster can become A. The panel also derives a name from partial observations. Remove roster-only automatic naming when roster completeness cannot be established. |
| With one directly supported A line and two adjacent unmarked lines using `spk_1`, `attributeLines` propagates A to both. Stream restart can reuse the same numerical label. | A guess becomes evidence for another guess. Remove live continuation based solely on the repeated number, and isolate cluster identity per provider stream. |
| With 800 ms of named speech overlapping a new 9.5-second line, `carryNames` returns A for the entire line. The current coverage test accepts the smaller of 700 ms and 40% of line duration. | Sparse carry can override a later change or suppress splitting. Require substantial coverage of the target, check conflicts first, and allow abstention. |
| `attributeLines` can assign an otherwise ambiguous overlapping batch line to a learned voice. Covered time for a long line can hide a short interruption. | Apply word-boundary and conflict checks before whole-line dominance. Where evidence cannot separate speakers, retain the existing generic label. |
| Auto names and user corrections share the same participant field. A change under the 5% text threshold takes the live-naming path even if batch timing could improve identities. | Preserve user intent and segment references during reprocessing. Evaluate speaker-only improvements independently of text delta. |

The first three rows were reproduced by invoking the production functions with synthetic IDs and timings. The remaining rows describe confirmed code paths. [Alignment, lines 209, 224, 279 and 325](../backend/packages/pipeline/src/batch/align.ts) · [Naming precedence, lines 114 and 135](../backend/packages/pipeline/src/batch/naming.ts) · [Panel fallback, line 125](../extension/src/sidepanel/speaker-label.ts) · [Rename API](../backend/apps/api/src/routes/speakers.ts) · [Text replacement decision, line 274](../backend/packages/pipeline/src/batch/task.ts)

### 3. Existing behavior to preserve

- The adapter now reports all identified marked speakers and repeats marks roughly every 2–3 seconds. The worker allows a 500 ms lead and a four-second hold. A heartbeat confirms continued activity imperfectly: two marks close together may also include a stop and restart.
- Supported switches split at timed words. Incompatible text/word token counts, an unmarked interior boundary, a doubly marked word, or a part under 600 ms prevent a split. A naming split redirects a summary citation to the longest part and expands saved questions to all parts. Ordinary batch replacement first maps previous IDs to individual same-lane targets. Exercise both operations together.
- The worker can learn a voice within one batch file using at least two named lines, three seconds and ≥90% dominance. Live clusters restart and do not qualify for that learning. Keep all attribution meeting-local. Explicit user corrections remain authoritative where their scope is known.

[Word splits and voting](../backend/packages/pipeline/src/batch/align.ts) · [Transactional split and reference updates, line 293](../backend/packages/pipeline/src/batch/naming.ts) · [Batch replacement and references, line 285](../backend/packages/pipeline/src/batch/task.ts)

### 4. Implementation sequence and ownership

1. **Roster and panel, speaker implementer.** In `soleRemoteName` and `applySpeakerNames`, remove the assumption that a visible singleton proves a complete roster. Preserve duplicate-name ambiguity, unknown IDs, and evidence that a second remote was present earlier. Use existing generic labels for unsupported lines, including a genuine two-person call when the remote has no corroborating signal. Use only available evidence; adding a roster-completeness event would be a separate proposal. Cover both surfaces in `speaker-label.test.ts` and `naming.test.ts`.
2. **Attribution, same implementer.** In `lineEvidence`, `attributeLines`, `carryNames`, and the split ordering in `applySpeakerNames`, evaluate direct, timed evidence before inferred names. Attempt a supported switch before committing a whole-line name. Count uncovered time in the denominator for a carried name. Reject contradictory or sparse evidence. Start tests with a fully supported turn, the 800/9500 ms case, a brief interruption, and opposing anchors on either side of an unmarked line. Calibrate any coverage threshold on synthetic cases; keep it explicit and test just below and above it. Exclude inferred labels from evidence used to learn additional names. Preserve validated manual corrections separately from automatic inference.
3. **Reconnect, gateway implementer in parallel.** Allocate an internal identity for each provider stream opening in `session.ts`, including rotations and takeover. Thread it through `TranscriptAssembler.finalSegments` and `speakers.ts:clusterId` so persistent cluster keys distinguish consecutive uses of speaker 0. A process-local counter alone can collide across gateway instances. Check the existing `(meetingId, lane, providerLabel)` database key and extension label parser. Preserve legacy `spk_N` display, generic numbering, and manual renames scoped to the original cluster. Coordinate any panel changes with its owner. Avoid a wire-schema change unless separately approved. [Cluster key](../backend/packages/db/src/meetings-repo.ts) · [Current label builder](../backend/apps/gateway/src/speakers.ts)
4. **Batch integration, lead only.** Own `batch/task.ts` and `batch/batch.test.ts` across both bugs. Use only qualified, sufficiently covered lanes. On unchanged text, align usable batch speaker evidence to existing rows by time; preserve IDs and references wherever segment boundaries stay the same. On material replacement, compute supported names per line, apply supported splits, then update references transactionally under the meeting lock. Verify a retry neither duplicates a split nor weakens an existing correction. Do not change the language read while editing this flow.
5. **Manual renames and concurrent writes, lead with API owner.** Reproduce a rename racing a batch replacement using two transactions. Serialize updates with the existing meeting lock where needed. Existing rows do not reliably identify automatic versus manual origin. Preserve legacy named rows conservatively and decline ambiguous carry. If durable provenance is necessary, submit the schema, legacy interpretation, rollback and API implications for separate approval before implementing it. A corrected historical assignment must never be silently treated as training data.
6. **Independent QA and review.** Verify extension, gateway, and worker together after focused tests. Anirudh owns gateway/providers/pipeline. Coordinate Meet adapter or API work with Gaurav under S1-07/S1-08, S2-03/04/05 and S3-04. Keep a single owner for the shared worker files and obtain the other developer’s PR review.

### 5. Verification matrix

| Setup | Acceptance condition | Layer |
| --- | --- | --- |
| Three people, two clear remote turns under one numerical label | Each supported line gets its own person. Local mic stays “You”. | Synthetic adapter fixture, gateway assembler, PGlite worker |
| Clean mid-utterance change with aligned display, raw text and word timings | Split once at the supported word. Preserve word order, raw text, and timestamps. Citation targets the longest part; saved question contains every part once. | Alignment and DB integration |
| Simultaneous speech, stop/restart, tiny interjection, missing interior word, or incompatible token counts | No forced split or whole-line name from ambiguous evidence. Preserve speech and display the generic label. | Synthetic timing fixtures and worker |
| Hidden third person, duplicate display names, unknown speaker ID, or later smaller roster | One visible name cannot label all remote speech. Genuine two-person speech with direct support still gets its name. | DOM, panel and database tests |
| Reconnect or takeover while speaker 0 switches people and both turns are close in time | Neither automatic nor manual name crosses the stream boundary based only on the number. Existing recordings still render. | Two-gateway fake-STT test and UI tests |
| Same-text better timing, sparse carry, contradictory signals, duplicate job, or partial batch audio | Safe speaker-only improvements retain IDs. Sparse carry abstains. Rejected lanes retain speech, citations and cluster links. Replaying a job is consistent. | PGlite batch integration |
| User rename immediately before or during replacement followed by a supported split | User correction survives where applicable. Verify references still resolve, saved IDs are unique, and no wrong person inherits the correction. | API and worker transaction integration |
| Rebuilt extension in a consented three-person Meet with prescribed A/B turns, overlap, an offscreen tile, and reconnect | Compare live panel, first saved version, and batch version separately against the scripted turns. Record correct names, wrong names, generic count and speech coverage. Zero incorrect personal names; inspect any loss of previously supported names. | Staging; approval required |

### 6. Rollout, rollback and existing meetings

Deploy the worker for attribution and batch changes, the gateway for stream-scoped labels, and rebuild the staging extension with `pnpm --filter @meetyou/extension build:staging`. Reload it in the recorder’s Chrome profile and identify the artifact used. The development build points at localhost. Desktop fixtures cannot establish which Meet tiles and IDs appear during an actual interruption or whether a tester has the new observer installed. [Staging build instructions](STAGING_SETUP.md)

Retain the previous healthy gateway and worker revisions and previous extension artifact. Verify health and smoke checks after rollout, then run the scripted call before expanding distribution. For a regression, restore the affected components to mutually compatible revisions and retest. Existing named meetings keep their assignments unless deliberately reprocessed. A historical repair requires authorization, retained inputs, and protection of manual overrides and references. Deployment rollback alone cannot repair persisted rows.

## Approval and completion checklist

1. Approve the conservative speaker policy: uncertain lines may remain generic even in an apparent two-person call. Approve the scoped local implementation and regression tests on `anirudh`.
2. Separately approve metered Deepgram fixture runs and the consented three-person staging test. Agree on fixture set and maximum usage first. Use IDs, counts and timing for reporting; keep real audio, transcript text, names, and secrets out of logs and Git. The free Gemini key must never process real meetings.
3. Decide whether the meeting-start language should govern future batch retries. Review any meeting-language snapshot, rename provenance, or shared protocol change before implementation. Hold the current Auto policy pending recognition evidence.
4. After code changes, run the targeted suites and `pnpm check` with disposable Redis, review the integrated diff, obtain human PR review, and update the session log and “Last updated” in HANDOFF.md. Record actual test results and outstanding manual checks.
5. Release only after explicit **“Yes, push”**. Check the outgoing commit range, exclude notetaker-bot work, secrets, recordings, transcripts and `Set-4-Corrected.pdf`, push `anirudh`, then use the approved `git push origin anirudh:main` flow. Verify the deployment SHA and smoke result after the push.
