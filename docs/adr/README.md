# Architecture Decision Records

Each ADR records one significant decision: context, options, the decision, and its consequences.
Agents and developers must follow accepted ADRs; changing one requires a new ADR that supersedes it.

| ADR | Title | Status |
|---|---|---|
| [0001](0001-stt-provider.md) | STT provider(s) for streaming and batch | Accepted 2026-11-01, amended 2026-11-05 — Deepgram Nova-3 only; Google Chirp 3 and Sarvam dropped |
| [0002](0002-backend-stack-and-hosting.md) | Backend stack and hosting | Accepted 2026-11-01; hosting (Part B) superseded by 0012 on 2026-11-12 |
| [0003](0003-audio-transport-format.md) | Audio transport format (Opus vs PCM) | Accepted 2026-10-29 |
| [0004](0004-auth-and-token-model.md) | Auth and token model for the extension | Accepted 2026-10-29 |
| [0005](0005-job-queue-and-outbox.md) | Job queue and outbox implementation | Accepted 2026-10-29 |
| 0006 | Library surface: extension page vs web app | Not started |
| [0007](0007-llm-provider-and-prompt-versions.md) | LLM provider and prompt/version management | Proposed 2026-11-09 — Gemini 3.6 Flash (Gemini API, paid tier for real meetings); evaluation baseline in `tools/summary-eval` |
| 0008 | Desktop app approach | Not started (Phase 2) |
| 0009 | Retrieval design | Not started (Phase 2) |
| [0010](0010-meeting-bot.md) | Optional meeting bot ("Send notetaker") next to the extension | Accepted 2026-11-16 — our own free guest bot ("Send notetaker") on the extension's Meet adapter, hosting superseded by ADR-0014; user picks bot or extension per meeting; Recall.ai only if the spike fails (plan Stage B) |
| [0011](0011-video-screen-recording.md) | Video (meeting screen) recording in Phase 1 | Accepted 2026-11-01 — verification in S1 |
| [0012](0012-azure-hosting.md) | Move staging hosting from Google Cloud to Azure (Central India) | Accepted 2026-11-12 |
| [0013](0013-google-calendar-sync.md) | Google Calendar sync (opt-in, read-only) | Accepted 2026-11-18 — separate consent from Settings, sealed refresh token, window polling, Up next, names and titles from invites, notes before the call |
| [0014](0014-hostinger-bot-runner.md) | Hostinger VPS for the Meet notetaker | Hosting target selected 2026-11-26, guest admission and capacity pending SB-01 |
| [0015](0015-meet-captions-signal.md) | Meet live captions as a naming and completeness signal | Accepted 2026-12-09 — backend first; caption reader off until checked live; completeness off until the UI marker exists |

**Statuses:** Not started → Proposed → Accepted → (Superseded by NNNN / Rejected)

**File name:** `NNNN-short-title.md`. Sections: Context · Decision drivers · Options · Decision ·
Consequences · Verification · Sources.
