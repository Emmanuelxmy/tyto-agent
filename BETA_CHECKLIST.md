# Before handing Tyto to beta testers

Status: **NOT READY**. Fix everything in the Blockers section before sending a single invite.

## Blockers (none of this works without these)

### 1. Fill in real values in `.env`
The current `.env` is full of placeholders (`your-ios-client-id.apps.googleusercontent.com`, etc.). This is the root cause of the white-screen crash on TestFlight.

Replace with real values:

- **`EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`** — Direct link: https://console.cloud.google.com/apis/credentials?project=iris-agent-493821 → click the iOS OAuth 2.0 Client ID → copy Client ID.
- **`EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`** — same page, click the Web application OAuth 2.0 Client ID → copy Client ID.
- **`EXPO_PUBLIC_ANTHROPIC_API_KEY`** — already added (the key you shared in chat — **rotate it ASAP at https://console.anthropic.com/settings/keys because it's now in chat history**).
- **`EXPO_PUBLIC_POSTHOG_API_KEY`** — sign up at https://posthog.com → create project → copy the **Project API Key** from Project Settings. Free up to 1M events/month. Without it, analytics no-op silently (app still works).
- `EXPO_PUBLIC_POSTHOG_HOST` — defaults to `https://us.i.posthog.com`. Change to `https://eu.i.posthog.com` only if you picked the EU region during signup.
- `EXPO_PUBLIC_GEMINI_API_KEY` — only used by audio-fallback STT path; not needed for TestFlight. Leave the placeholder.
- `EXPO_PUBLIC_ELEVENLABS_API_KEY` — out of scope for this beta. Leave the placeholder.

### 2. Rotate the leaked Anthropic key
1. console.anthropic.com → API Keys → revoke `sk-ant-api03-Kqrn6Pl…`.
2. Generate a new key.
3. Replace it in `.env` and EAS (next step).

### 3. Push env vars to EAS production
EAS doesn't read your local `.env` for production builds. Push everything:

```powershell
eas env:push production --path .env
```

Verify:

```powershell
eas env:list --environment production
```

You should see at least: `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`, `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`, `EXPO_PUBLIC_ANTHROPIC_API_KEY`, `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`.

### 4. Rebuild and resubmit to TestFlight

```powershell
$env:EXPO_APPLE_ID = "cpyansouni@proton.me"
eas build --platform ios --profile production --auto-submit
```

This produces build 9 (or whatever the next number is). Wait for Apple processing email.

### 5. Confirm the new build doesn't white-screen
Install build 9 on your own iPhone via TestFlight (Team (Expo) group). Cold-launch:

- Within 2 seconds, Tyto should speak "Welcome to Tyto. I'm a voice-first email app…"
- If still white-screen after 30s: pull the crash log from iPhone Settings → Privacy & Security → Analytics & Improvements → Analytics Data → look for `Tyto` entries.

### 6. Confirm the Google OAuth round-trip works
The `scheme` fix in `app.json` is theoretically correct but unverified on a real build.

- Tap through onboarding to the Google sign-in step.
- Sign in to Google in the in-app browser.
- **Verify control returns to Tyto** (not stuck on a Google success page).
- Verify the closing line plays and the app drops into the main interface.

If sign-in completes on Google's side but Tyto never resumes, the iOS OAuth client's **Bundle ID** doesn't match the app's bundle. Fix here: https://console.cloud.google.com/apis/credentials?project=iris-agent-493821 → click the iOS OAuth client → set Bundle ID to `com.emmanuelxmy.tyto` → Save. (iOS clients derive the redirect URI from the Bundle ID automatically — there's no separate redirect URIs field.)

### 7. Confirm reading an email works
After completing onboarding:

- Press and hold anywhere → say "read my latest email."
- Tyto should fetch the most recent email and read a one-sentence summary.
- If it says "I couldn't reach your Gmail," enable Gmail API here: https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=iris-agent-493821 → click Enable.

## Per-tester setup (must repeat for every tester)

### 8. Add the tester's Gmail as a Google test user
Until Google OAuth consent screen is in Production mode (which requires Google verification), each tester's Gmail must be allowlisted.

Direct link: https://console.cloud.google.com/auth/audience?project=iris-agent-493821

1. Scroll to **Test users** → click **+ Add users**.
2. Paste their Gmail.
3. Save.

Without this, Google blocks their sign-in with "access blocked" — common silent failure.

### 9. Invite the tester to TestFlight
**Option A — Internal (instant, for trusted testers):**
- App Store Connect → Users and Access → invite their Apple ID as Developer or App Manager.
- They accept the invite.
- TestFlight → Team (Expo) → add them as tester.
- They install TestFlight on iPhone and accept the Tyto invite.

**Option B — External (anyone, needs Apple review):**
- App Store Connect → TestFlight → Beta Test Group #1 → Invite Testers (email or public link).
- Fill out Test Information (beta description, contact email, what to test) → Submit for Review.
- Apple Beta App Review: 24–48h first time, faster after.

### 10. Verify the tester walked through with VoiceOver
For blind/low-vision testers specifically:

- They should be able to cold-launch and reach the "read my latest email" moment without sighted help.
- No two voices (Tyto + VoiceOver) overlap for more than ~300ms.
- Mic-denial recovery works (deny → triple-tap → Settings → grant → resume).

## Nice-to-have before testers (won't block, but rough edges)

- **Sign in with Apple** — required only for public App Store submission, not for TestFlight.
- **Privacy policy URL** — required for external TestFlight (not internal). One-page page on the landing site is fine.

## Analytics — what gets tracked

PostHog is wired with these events. View them at https://us.posthog.com → your project → Activity / Events.

| Event | Fired when |
|---|---|
| `app_opened` | Cold launch of the app |
| `onboarding_started` | First frame of OnboardingFlow welcome step |
| `mic_granted` / `mic_denied` | After user responds to OS mic prompt |
| `google_signin_success` / `google_signin_failed` | After Google OAuth round-trip |
| `onboarding_completed` | Closing line plays after sign-in |
| `voice_command_started` | User presses-and-holds the screen |
| `intent_executed` | An intent runs (props: `action` — `read_emails`, `compose_email`, etc.) |
| `error_occurred` | STT fails or another error fires (props: `where`) |

To add more later, import `track` from `app-code/analytics/analytics.ts` and call `track('event_name', { props })`. No-ops if `EXPO_PUBLIC_POSTHOG_API_KEY` is the placeholder.

## Out of scope (do not do now)

- ElevenLabs TTS — deferred.
- Skia particles.
- Public App Store submission.
- Delete the orphaned `AuthScreen.tsx` and Supabase auth code.
- Push Google OAuth consent screen to Production (requires Google verification, weeks of review).

## What to tell testers in the invite email

```
You're testing Tyto, a voice-first email app for blind and low-vision users.

Setup (do this with VoiceOver on if you use it):
1. Install via the TestFlight invite link.
2. Open Tyto. Wait for it to speak.
3. Tap anywhere on the screen when it pauses.
4. When it asks for microphone access, tap Allow.
5. Sign in with the Gmail address I added you with — that account is whitelisted for testing.
6. After "you're signed in," press and hold anywhere on screen and say "read my latest email."

Send feedback to: <your email>

Known issues:
- Tyto uses the iOS system voice for now; it will sound more natural in a future build.
```
