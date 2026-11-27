# SB-01 Google Meet guest runner

## Signed-in Workspace trial

Anirudh selected a dedicated Google Workspace user for one consented Hostinger trial after Meet repeatedly refused the anonymous guest before it could request admission. The current launcher implements the guest flow. Private interactive sign-in and runner support for the signed-in profile are pending. [Trial scope in ADR-0010](../../docs/adr/0010-meeting-bot.md#34-scope-of-the-signed-in-trial-2026-11-27)

1. **Workspace admin:** In **Google Admin Console → Directory → Users → Add new user**, create a regular, non-admin user named **Minutes Notetaker**, or use an existing dedicated bot account. Check available Workspace seats before creating a user. [Google’s account setup guide](https://knowledge.workspace.google.com/admin/users/add-an-account-for-a-new-user)
2. **Meeting organizer:** Add the bot’s exact email address to the Google Calendar event for the disposable Meet and obtain consent from everyone taking part.
3. **Trial operator:** Once the private interactive browser session is available on Hostinger, sign in directly with Google using the dedicated account. Enter any verification code in that window. Keep credentials and the signed-in profile out of the repository and logs.
4. **Live verification:** Use standard sandboxed browser settings. Confirm the invited identity, verify the microphone and camera are off, and wait for admission before starting capture. Stop if Google refuses sign-in or admission. Record the admission outcome and whether the gateway finalized remote audio with zero unacknowledged frames.
