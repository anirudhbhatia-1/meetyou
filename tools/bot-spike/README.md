# SB-01 Google Meet guest runner

This standalone runner is for script-driven meetings where everyone has agreed to the test. It asks to join as **Minutes Notetaker (audio recording)** with camera and microphone off. It also supports the named guest’s **Join now** button in an open meeting. When admitted, it captures the PulseAudio monitor through FFmpeg and streams the mixed remote audio to the existing gateway on the `them` lane. Stop it with SIGINT or SIGTERM. It also stops when the host removes it, the meeting ends, the participant count explicitly stays at one for two minutes, or the recording reaches three hours.

## Signed-in Workspace trial

Anirudh selected a dedicated Google Workspace user for one consented Hostinger trial after Meet repeatedly refused the anonymous guest before it could request admission. The current launcher implements the guest flow. Private interactive sign-in and runner support for the signed-in profile are pending. [Trial scope in ADR-0010](../../docs/adr/0010-meeting-bot.md#34-scope-of-the-signed-in-trial-2026-11-27)

1. **Workspace admin:** In **Google Admin Console → Directory → Users → Add new user**, create a regular, non-admin user named **Minutes Notetaker**, or use an existing dedicated bot account. Check available Workspace seats before creating a user. [Google’s account setup guide](https://knowledge.workspace.google.com/admin/users/add-an-account-for-a-new-user)
2. **Meeting organizer:** Add the bot’s exact email address to the Google Calendar event for the disposable Meet and obtain consent from everyone taking part.
3. **Trial operator:** Once the private interactive browser session is available on Hostinger, sign in directly with Google using the dedicated account. Enter any verification code in that window. Keep credentials and the signed-in profile out of the repository and logs.
4. **Live verification:** Use standard sandboxed browser settings. Confirm the invited identity, verify the microphone and camera are off, and wait for admission before starting capture. Stop if Google refuses sign-in or admission. Record the admission outcome and whether the gateway finalized remote audio with zero unacknowledged frames.

## Local verification

From the repository root, with Node 24, workspace packages installed, and FFmpeg available:

```sh
pnpm exec tsc -p tools/bot-spike
pnpm exec eslint tools/bot-spike
pnpm exec vitest run tools/bot-spike/spike.test.ts
```

The integration test uses a temporary loopback gateway, FFmpeg-generated audio, and a scripted speech provider. It verifies the remote-only lane, durable frame acknowledgements, transcript persistence and the gateway's end confirmation. It requires localhost listener access.

## Hostinger container

Build from the repository root with `docker build -f tools/bot-spike/Dockerfile -t minutes-bot:sb01 .`. The image pins Playwright and Chromium to the same release, and installs branded Google Chrome on `x86_64` hosts (`BOT_BROWSER_CHANNEL=chrome` or `chromium` to override). Use the [seccomp profile for that Playwright release](https://github.com/microsoft/playwright/blob/v1.64.1/utils/docker/seccomp_profile.json), `--shm-size=1g`, and a private tmpfs mounted at `/trial` with mode 1777. The runner creates its own private directory on that mount. Pass `BOT_CONSENT=consented-test`, the test link in `BOT_MEET_URL`, and a short cap such as `BOT_MAX_RECORDING_MS=90000`. Optional residential-proxy testing uses `BOT_PROXY_SERVER` (`http://...` or `socks5://...`) with `BOT_PROXY_USERNAME` / `BOT_PROXY_PASSWORD`. The container starts its own loopback gateway with speech-to-text disabled. It exposes no port and reports an audible frame count alongside the gateway's durable audio totals. Use a 30-second stop timeout and remove the container at exit.

## Linux trial

In a non-root Linux container on the test VPS, provide Node 24, the workspace installation, PulseAudio, `pactl`, Xvfb, FFmpeg built with PulseAudio support, fonts, and an approved Playwright installation with matching Chromium. Give each run its own container and private shared memory. Use a seccomp profile that supports the enabled Chromium sandbox. The launch script creates a new PulseAudio daemon and virtual display for each run. [Playwright and Chromium in Docker](https://playwright.dev/docs/docker) · [PulseAudio modules](https://www.freedesktop.org/projects/pulseaudio/Documentation/User/Modules/) · [FFmpeg PulseAudio input](https://ffmpeg.org/ffmpeg-devices.html#pulse)

For a first consented Meet test, run a local gateway in the same network namespace:

```sh
APP_ENV=local STT_PROVIDER=none DATA_DIR=/tmp/minutes-test-data \
  node backend/apps/gateway/src/main.ts
```

Supply the runner settings through the operator's environment. `BOT_PLAYWRIGHT_ENTRY` is an absolute path to the installed Playwright package's ES module entry point, typically `index.mjs`. Keep meeting links out of shell history.

```sh
export BOT_CONSENT=consented-test
export BOT_MODE=local
export BOT_LOCAL_GATEWAY=http://127.0.0.1:8787
# Supply BOT_MEET_URL and BOT_PLAYWRIGHT_ENTRY before launching.
bash tools/bot-spike/run-linux.sh
```

For a staging test, use `BOT_MODE=staging` with `BOT_SESSION_ID`, `BOT_STREAM_URL`, `BOT_RUNNER_ORIGIN`, and `BOT_TOKEN_FILE`. Use a test workspace and obtain the initial short-lived token with `POST /v1/sessions` and `recordVideo: false` from the operator side. On reconnect, `POST /v1/sessions/{id}/recover` issues a fresh token when the session is resumable. Mount a private directory for the token file and replace the file atomically with a fresh token when the runner reports a reconnect. The origin needs to be explicitly allowed by the staging gateway. Keep user authentication on the operator side. The process retains at most 60 seconds of unacknowledged audio in memory and marks the attempt incomplete when it cannot confirm storage and completion. Give the container a 30-second shutdown grace period so it can leave the meeting and drain audio.

Record the count and timings from the process, container-level CPU and memory, and transport totals. The launcher and terminal output contain no transcript text or meeting links. The live selectors, PulseAudio loopback, concurrent isolation and VPS admission rate require the consented trials in the plan. [SB-01 acceptance checks](../../docs/HOSTINGER_BOT_PLAN.md#3-sb-01--hostinger-feasibility-spike)

Use a Google Meet host that permits anonymous guests to ask for admission. A meeting that blocks anonymous guests is part of the negative test matrix. [Google Meet guest access](https://support.google.com/meet/answer/9303069)

For a controlled comparison after `guest_blocked`, have the organizer create a disposable meeting for the consenting testers and select **Host controls → Meeting access → Open**. Use the same VPS and image. Record whether the guest reaches the name field, submits **Join now**, and reaches full-call controls. A pre-join refusal can occur before the host sees a request. The generic refusal screen alone does not identify the cause. [Google Meet access settings](https://support.google.com/meet/answer/9302870) · [Recall’s admission troubleshooting](https://docs.recall.ai/v1.10/docs/google-meet-faq)
