# ADR-0014 — Host the Google Meet notetaker on a Hostinger VPS

**Status** · Hostinger is the requested deployment target as of 2026-11-26. Production rollout depends on SB-01 and Stage B acceptance. This supersedes the Azure Container Apps Job hosting choice for the bot in [ADR-0010](0010-meeting-bot.md). [ADR-0012](0012-azure-hosting.md) governs the existing staging services.

## Context and decision drivers

Users need a per-call choice between the Chrome extension and a named, audio-only guest that can attend while its requester is away. The project already has a gateway, authentication, storage, Hinglish transcription and a library. The new host needs to run a real browser for the duration of each call, isolate audio across workspaces and tolerate interrupted connections.

## Options and decision

Run the browser for each meeting in its own Linux container on Hostinger. Keep the existing Fastify API as the owner of requests and the existing WebSocket gateway as the media entry point. The old plan launched one Azure Job per meeting. On the VPS we propose a supervisor that claims work over authenticated outbound HTTPS, applies a measured slot limit, and reconciles running containers after a restart. SB-01 evaluates the browser, audio source and VPS size. The guest admission policy belongs to the meeting organizer.

## Consequences

The team owns host patching, capacity, upgrades, temporary audio and recovery. A single failed VPS can interrupt every call on that machine. Its fixed subscription accrues cost while idle. Release requires an operator who can drain the host, roll back an image and recover or mark an interrupted recording. Hostinger becomes part of the meeting data path and must be included in the product privacy review.

## Verification

The standalone [SB-01 runner](../../tools/bot-spike/README.md) passed local synthetic tests against the real gateway, including remote-only audio storage and a scripted Hinglish transcript. On 2026-11-26, the Hostinger image passed a synthetic Chromium → PulseAudio → FFmpeg → gateway check. The gateway stored 3.5 seconds of remote-lane audio, including the two-second tone, and confirmed stream completion. The live Meet trial was blocked before the guest could request admission. A signed-out local browser reached the waiting room for the same meeting. The exact reason Meet refused the VPS browser is unverified. Anirudh records the VPS region and specification, image digest, guest-join results, 60-minute continuity, two-meeting isolation, speaker attribution, resource use and cost in the SB-01 report. Revisit the host size or capture method on a failed check. User rollout remains a separate decision after the web and extension journeys pass on staging.

On 2026-11-27, a fresh consented trial with the host ready reproduced `guest_blocked` on image `06751bbb7edf`. Meet refused the guest before a join request reached the host, and the runner exited before starting audio capture. Docker removed the trial container. The tested Hostinger configuration has yet to pass the guest-admission check. Stage B remains paused pending the SB-01 decision.

Later that day, image `ea53619824a9` returned `guest_blocked` on the disposable link supplied for the Open-access comparison. The gateway started, but the runner never submitted a join request or captured audio. The guest runner could not independently verify the organizer's access setting. No live admission has succeeded on the tested Hostinger configuration.

The organizer subsequently supplied a screenshot showing Open access and the host-first requirement switched off. The panel says its settings apply to future instances. The screenshot establishes the selected configuration at capture time. The effective setting when the failed instance started is still unknown.

At 15:41 IST on 2026-11-27, image `bdb4b17b2452` ran the updated Meet adapter with standard sandboxed Chromium on another disposable meeting. Meet returned `guest_blocked` before a join request was submitted. Audio capture never started. SB-01 guest admission remains unverified on Hostinger.

### Comparison with the supplied repositories

- **Participant-device audio, dictation, and desktop notes.** The participant supplies audio through their device. This matches the extension capture use case. [yogurt](https://github.com/FrigadeHQ/yogurt) · [meetily](https://github.com/Zackriya-Solutions/meetily) · [meeting-minutes](https://github.com/Zackriya-Solutions/meeting-minutes) · [openwhispr](https://github.com/OpenWhispr/openwhispr) · [anarlog](https://github.com/fastrepl/anarlog) · [anarlog](https://github.com/dave-atx/anarlog) · [minutes](https://github.com/silverstein/minutes) · [muesli](https://github.com/Muesli-HQ/muesli) · [stenoai](https://github.com/stenolabs/stenoai) · [SpeakoFlow](https://github.com/AbhishekBarali/SpeakoFlow) · [note67](https://github.com/ZapYap-com/note67) · [doodle-note](https://github.com/Onyx-Dev-Labs/doodle-note) · [prismical](https://github.com/amicalhq/prismical) · [amical](https://github.com/amicalhq/amical) · [humla](https://github.com/michaelwilhelmsen/humla) · [ownscribe](https://github.com/paberr/ownscribe) · [Recap](https://github.com/RecapAI/Recap) · [vexa-desktop](https://github.com/Vexa-ai/vexa-desktop) · [meetcap](https://github.com/seacen/meetcap)
- **Desktop context capture and copilots.** These use local audio or screen context while the participant attends. [screenpipe](https://github.com/screenpipe/screenpipe) · [natively-cluely-ai-assistant](https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant) · [LokalBot](https://github.com/stevyhacker/LokalBot) · [pluely](https://github.com/iamsrikanthnani/pluely)
- **Audio transcription and conferencing.** These process available audio, recordings, or a conference hosted by the application. [buzz](https://github.com/chidiwilliams/buzz) · [vibe](https://github.com/thewh1teagle/vibe) · [Scriberr](https://github.com/rishikanthc/Scriberr) · [meetdo](https://github.com/wenxuanzhang1209-cyber/meetdo) · [transcria](https://github.com/Martossien/transcria)
- **Capture from an attended browser tab.** Nojoin captures an attended tab. Transcriptonic and Meet-Note-Taker consume captions visible to the participant. [Nojoin](https://github.com/Valtora/Nojoin) · [transcriptonic](https://github.com/vivek-nexus/transcriptonic) · [Meet-Note-Taker](https://github.com/AI-Embedded-Open-Source/Meet-Note-Taker)
- **Bot services and an authenticated example.** Vexa and Attendee implement join flows. Recall's sample requires a separate Google account for its bot. [vexa](https://github.com/Vexa-ai/vexa) · [attendee](https://github.com/attendee-labs/attendee) · [google-meet-meeting-bot](https://github.com/recallai/google-meet-meeting-bot)
- **Clients of bot and transcript APIs.** The service that dispatches the bot handles admission. Installing a client does not change which guests Meet admits. [attendee-mcp](https://github.com/rexposadas/attendee-mcp) · [meeting-mcp](https://github.com/Meeting-BaaS/meeting-mcp) · [speaking-meeting-bot](https://github.com/Meeting-BaaS/speaking-meeting-bot) · [transcript-seeker](https://github.com/Meeting-BaaS/transcript-seeker)

Vexa handles both guest join buttons and enters the guest name first. The SB-01 runner now fills the name as soon as the field is visible. The Hostinger refusal occurred before that field appeared. Meeting BaaS documents this same early refusal and lists multiple possible causes, including link validity and guest-access policy. The screen alone does not establish which applied to this trial. [Vexa’s Open meeting fix](https://github.com/Vexa-ai/vexa/issues/380) · [Meeting BaaS refusal report](https://docs.meetingbaas.com/api-v2/releases/v2-8-3)

## Sources

[Detailed implementation and test plan](../HOSTINGER_BOT_PLAN.md) · [Stage B](../IMPLEMENTATION_PLAN.md#stage-b--notetaker-bot-adr-0010) · [Hostinger VPS specifications](https://www.hostinger.com/in/vps-hosting)
