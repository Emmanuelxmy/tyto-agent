# Tyto

An iPhone app for reading and sending Gmail entirely by voice, made for blind
and low-vision people. Tap anywhere, talk, listen. Currently free to use
(paid subscriptions are disabled while App Store financial and tax setup is
completed).

- **App:** Expo SDK 54 / React Native, iOS only. Code in `src/`.
- **Server:** two tiny Vercel functions in `server/` that hold the Anthropic
  key and serve the privacy policy. Deployed as the `tyto-landing` Vercel
  project → https://tyto-landing.vercel.app
- **AI:** Claude Sonnet 5.6 first, with Claude Haiku 5.5 as the fallback,
  through the server. See `docs/AI.md` for routing, privacy and rollback
  (`AI_ROUTING=legacy` restores the old Haiku-first setup).

## What it does

| Say | Tyto |
|---|---|
| "check my email", "what's new" | A short briefing: how many, and the emails that ask something or give a date, quoted. See `docs/CONVERSATION.md`. Says how many are waiting in Updates, Forums, Social and Promotions, and offers to read them |
| "list them" | Lists unread email in the main inbox, three at a time: sender, subject, when |
| "what did David say", "when is it due" | Quotes the line that matters, then offers the whole email |
| "other tabs", "check my promotions" | Lists unread email from those tabs |
| "find the email about the lease", "emails from Sarah about dinner" | Searches all mail; reads matches as a numbered list |
| "yes" / "number three" / "the one from Sarah" | Reads that email in full (long ones in parts — "keep going"), marks it read |
| "next", "go back", "read it again" | Moves through the list. Tyto never moves on by itself |
| "read them all" | Reads one email after another until you tap. Only ever on request. "Keep going" picks it up again |
| "pause", "hold on", "give me a minute" | Stops talking and listening, and keeps your place. Tap to carry on |
| "reply", "reply saying I'll be there at six" | Drafts a threaded reply, reads it back, waits for "send" |
| "email Sarah about dinner" | Finds Sarah in your mail, drafts, reads back, waits for "send" |
| "make it shorter", "say Friday instead" (at the draft) | Edits the draft |
| "archive", "delete", "undo" | Archives / trashes the open email (never permanent) |
| "faster", "slower", "change voice" | Voice settings, remembered |
| "help", "repeat", "goodbye" | — |
| "sign out", "delete my data", "privacy" | Account + data controls, all by voice |

A tap starts a conversation, cuts Tyto off mid-sentence, or ends your turn
early. After every reply the mic reopens (a short chime says so) and Tyto waits:
20 seconds for the first word when there is mail to decide about. Two silences in
a row pause it. Nothing is ever sent without an explicit "send".

Pausing turns the voice and the microphone off until the next tap, then picks up
at the same sentence, question or draft. Besides saying "pause": press and hold
the screen, double-tap with two fingers (VoiceOver), or use "Pause or resume" in
VoiceOver's Actions rotor. Calls, Siri and leaving the app pause it too. An unsent
draft is kept in the phone's keychain, so it survives Tyto being closed.

With VoiceOver on, Tyto's voice mixes with VoiceOver instead of lowering it
(`src/voice/audioSession.ts`). It never changes the system volume.

Sentences with free-form content ("tell her I'm running late", "did the
landlord ever get back to me about the deposit") go to Claude to understand;
short commands are matched on the phone instantly and still work offline.

## Gmail data never leaves the phone

This is a promise to users, and the case for asking Google to verify Tyto
without a paid security assessment (CASA), so keep it true:

- Gmail is called directly from the phone. Email content, senders, addresses
  and subjects are never sent to the server or the AI — only what the user
  said or dictated, plus a generic note like "an email is open".
- To use a detail from an email in a draft, the AI writes a blank such as
  "[email time]" and the phone fills it in, then blanks it out again before the
  draft goes back for a change (`src/brain/details.ts`).
- `EXPO_PUBLIC_EMAIL_HINTS=on` would also tell the AI roughly what an email is
  like ("it mentions one time"). It is off, because that is worked out from
  Gmail data and would weaken this promise.
- The server authenticates with a Google **ID token** (`openid` scope), which
  identifies the user but can't open their mailbox. It never sees the Gmail
  access token.
- `src/brain/__tests__/privacy.test.ts` walks every feature and fails if
  Gmail data reaches the AI client. Don't weaken it.

## Layout

```
App.tsx                 boot → onboarding or main screen
src/
  brain/commands.ts     instant phrase → command matcher
  brain/assistant.ts    what each command does (inbox, reading, replies, settings)
  brain/compose.ts      the draft flow: recipient → message → read back → send/change/cancel
  brain/draftStore.ts   the unsent draft, kept across restarts
  brain/conversation.ts the speak → chime → listen → think loop, and what a tap does
  gmail/                Gmail API, MIME building, email-text cleanup, contact lookup
  voice/                speech out (speaker), speech in (listener), chimes, voice settings
  auth/google.ts        Google sign-in, token storage + refresh (one shared state)
  ai/client.ts          calls server/api/ai
  ui/                   Onboarding, MainScreen, Paywall, ErrorScreen
  ui/dust/              the graphite-dust circle: wave physics and WebGL drawing
server/
  api/ai.ts             POST /api/ai — four fixed tasks, Google-token gated, rate-limited
  api/health.ts         GET /api/health — config check, kept for a minute
  public/               / and /privacy
```

## Develop

```bash
npm install
(cd server && npm install)  # the server tests in the app suite need it
npm run check          # typecheck + unit tests
```

The project sits in an iCloud-synced Desktop, so packages live in
`node_modules.nosync` (iCloud skips `.nosync`) behind a `node_modules`
symlink. `npm install` replaces the symlink with a real folder; afterwards run:

```bash
rm -rf node_modules.nosync && mv node_modules node_modules.nosync && ln -s node_modules.nosync node_modules
```

(Same in `server/`.) Otherwise iCloud uploads hundreds of MB and offloads
files, and builds fail with read timeouts.

The app needs a development build (speech recognition doesn't exist in Expo
Go). With Xcode installed:

```bash
npx expo run:ios       # builds and opens the iOS Simulator
```

Put `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID=...` in a local `.env` first (copy it
from `npx eas-cli env:list --environment production`).

## Ship

| Changed | Run | Time |
|---|---|---|
| Anything in `src/` or `App.tsx` | `npx eas-cli update --branch production -m "what changed"` | ~1 min; users get it on the second cold launch |
| `app.json`, native packages, icons | `npx eas-cli build -p ios --profile production --auto-submit` | ~25 min → TestFlight |
| `server/` | `cd server && vercel deploy --prod`, then `vercel alias set <deployment-url> tyto-landing.vercel.app` | ~1 min |

To try something on one iPhone first, build with `--profile preview --auto-submit-with-profile preview`.
It goes to TestFlight on its own `preview` channel. Don't add that build to the
testers' group: it only gets updates published with `--branch preview`, never the
`production` ones.

`tyto-landing.vercel.app` is a pinned alias, not the project's automatic
production domain, so it has to be moved to each new deployment by hand (the
app and the privacy-policy links use it).

Check the server any time: https://tyto-landing.vercel.app/api/health should
return `"ok": true`. To also run one real request:
`curl -H "Authorization: Bearer $HEALTH_CHECK_TOKEN" "https://tyto-landing.vercel.app/api/health?deep=1"`.

`runtimeVersion` in `app.json` is `1.3.0`. Bump it whenever native code changes,
so OTA updates only reach compatible builds. The next native build is the first on
`1.3.0` (with `modules/tyto-haptics`), builds 31–34 are on `1.2.0`, builds 29–30
are on `1.1.0` (with `expo-iap`), and builds up to 28 are on `1.0.0` (without
`expo-gl`).

### Configuration

| Where | Name | What |
|---|---|---|
| EAS env (production) | `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` | iOS OAuth client from Google Cloud project `iris-agent-493821` |
| EAS env (optional) | `EXPO_PUBLIC_TYTO_SERVER` | Defaults to `https://tyto-landing.vercel.app` |
| Vercel env (production) | `ANTHROPIC_API_KEY` | Server-side only |
| Vercel env (production) | `GOOGLE_CLIENT_IDS` | Same iOS client ID (comma-separate if more than one). The server only accepts tokens issued to these clients |
| Vercel env (optional) | `DAILY_REQUEST_LIMIT` | Per-person AI requests per day, default 400 |
| Vercel env (optional) | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL`, `KV_REST_API_TOKEN`) | A Redis REST store, so the daily counts are shared between server instances. Without one, each instance counts for itself. If the store fails, the request goes ahead on the instance's own count |
| Vercel env (optional) | `DAILY_TOTAL_LIMIT` | AI requests per day for everyone together. No ceiling unless set |
| Vercel env (optional) | `RATE_LIMIT_SALT` | Secret used to hash account ids before they reach the store. Defaults to the Anthropic key |
| Vercel env (optional) | `HEALTH_CHECK_TOKEN` | A long random secret. `/api/health?deep=1` runs a real request only with `Authorization: Bearer <token>` |

Set a monthly spend limit on the Anthropic console; it is the real cap on cost.

### Accounts

- Apple: Team 7Z558GDPQY, App Store Connect app 6769623123, bundle `com.emmanuelxmy.tyto`
- Expo: project `@emmanuelxmy/iris-agent` (6f204bfc-f2de-4807-b050-b16bb7a90f24)
- Google Cloud: `iris-agent-493821`. OAuth consent screen is in production but
  **unverified**: every user sees "Google hasn't verified this app" (onboarding
  explains how to get past it), and Google caps unverified apps at 100 users.
  That count covers the project's whole lifetime and can't be reset; only
  verification lifts it. `gmail.modify` is a restricted scope. Google requires a
  paid security assessment from apps that store or send restricted data through
  servers. Tyto keeps Gmail data on the phone, so it may not need one, but Google
  decides that during review. Verification also needs a domain we own; see
  `docs/LAUNCH.md`.

## Subscription (off)

Tyto is free. The purchase library (`expo-iap`) is not in the app, so there is
no paywall, no free-day count and no contact with the App Store. The server has
never checked for a subscription; it only limits AI requests per person per day.
`PAYWALL_ENABLED` in `src/billing/subscription.ts` is false unless
`EXPO_PUBLIC_PAYWALL=on`, and without the library even `on` never locks anyone out.

To bring it back: re-install `expo-iap`, wire it back into
`src/billing/subscription.ts`, bump `runtimeVersion`, make a new build with
`EXPO_PUBLIC_PAYWALL=on`, and restore the price wording in the store listing,
website and test script. Phones that used builds up to 30 may still have an old
first-use date, so decide first whether those people get new free days. Products:
`com.emmanuelxmy.tyto.annual` and `.monthly`, one group.

## Costs

| | |
|---|---|
| Apple Developer Program | $99 / year |
| Claude Haiku 5.5 | ~$0.0002 per request; a heavy user is ~$0.56 / month (estimate, see `docs/CONVERSATION.md`) |
| Vercel Hobby, EAS free tier | $0 (15 iOS builds / month) |
