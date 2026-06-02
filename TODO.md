# Tyto — Roadmap to Launch

Implement items ONE AT A TIME. Confirm working before moving on.

---

## Gate 1 — Fully testable in Expo Go ✅
**Status:** Complete.

### Completed
- [x] Rename `src/` → `app-code/`
- [x] Rename app: Iris → Tyto everywhere (app.json, tokens, speech, storage keys)
- [x] New onboarding flow (`OnboardingFlow.tsx`) — hook, personalization, demo, auth, Gmail
- [x] Visual polish — particle field, status layer glow, auth screen redesign
- [x] `NSMicrophoneUsageDescription` + `NSSpeechRecognitionUsageDescription` in app.json
- [x] Remove `gmail.compose` scope (reduces restricted-scope surface)
- [x] Spoken acknowledgment before API calls ("One moment…")
- [x] Mic-gating race fix — synchronous `appStateRef` update in `tyto()`
- [x] Accessibility props on main Pressable (role, label, hint, state)
- [x] ParticleField hidden from VoiceOver (`importantForAccessibility`)
- [x] `useVoiceOver` hook — `AccessibilityInfo` detection + `announceForAccessibility`
- [x] Spoken OAuth feedback on Gmail connect success/failure
- [x] Email signature/thread/forward stripping (`cleanEmailBody`)
- [x] Empty body / image-only email fallback message
- [x] STT errors spoken aloud ("Sorry, I didn't catch that")
- [x] Triple-tap send confirmation (escalating haptics, 3s timeout)
- [x] Triple-tap explained in onboarding (step 4)
- [x] Voice cycler — `cycleVoice()` in `useVoiceSettings`, wired to "change voice" intent
- [x] Google OAuth spoken auth feedback

---

## Gate 2 — Real device dev build
**Success test:** Gmail OAuth completes on device. Tyto reads emails by voice. STT transcribes voice without audio recording fallback.
**Hard blocker:** Apple Developer account ($99/yr).

### Apple Developer account
- Enrol at developer.apple.com
- Add membership to Expo account at expo.dev

### EAS dev build
- Run: `eas build --profile development --platform ios`
- Bundle ID: `com.emmanuelxmy.tyto`
- Install via EAS link on physical device

### Update Google OAuth credentials for new bundle ID
- Google Cloud Console → Credentials → iOS client → update bundle ID to `com.emmanuelxmy.tyto`
- Add redirect URI `https://auth.expo.io/@emmanuelxmy/tyto` to Web client authorized URIs
- Update `.env` with new iOS client ID if regenerated

### Verify Gmail OAuth on device
- `app-code/auth/googleAuth.ts` — confirm token exchange and storage work end-to-end
- `app-code/gmail/gmailClient.ts` — test read, compose, reply flows with real Gmail data
- Pull real unread count on Gmail connect success, use in OnboardingFlow spoken line

### Switch to on-device STT
- `app-code/voice/useSpeechRecognition.ts` — `expo-speech-recognition` works in dev build (not Expo Go)
- `app-code/voice/useTytoLoop.ts` — STT path (`isSTTAvailable = true`) replaces audio recording path
- Test: hold → speak → release → Tyto responds from STT transcript

---

## Gate 3 — App Store submission ready
**Success test:** Production build installs, all auth flows work, store listing complete.

### Sign in with Apple
- Required by App Store rules when any third-party login (Google) is offered
- Install: `npx expo install expo-apple-authentication` (ask before installing)
- `app.json` — add `expo-apple-authentication` plugin and iOS entitlement `com.apple.developer.applesignin`
- `app-code/ui/AuthScreen.tsx` — add Apple sign-in button
- Supabase — enable Apple provider in dashboard, add `signinWithIdToken` call

### Switch intent parser to Claude Haiku
- Currently: Gemini Flash via `EXPO_PUBLIC_GEMINI_API_KEY`
- Target: Claude Haiku via `EXPO_PUBLIC_CLAUDE_API_KEY`
- File: `app-code/ai/intentParser.ts` — replace Gemini fetch with `@anthropic-ai/sdk`
- Install: `npx expo install @anthropic-ai/sdk` (ask before — check bundle size)
- Add `EXPO_PUBLIC_CLAUDE_API_KEY` to `.env` once Anthropic credits loaded

### Privacy policy
- One page: microphone use, Gmail read/send, Supabase account data, no data sold, no data stored server-side
- Host publicly (GitHub Pages, Notion public page, or similar)
- Required for: App Store Connect, Google OAuth verification, Apple Sign-in setup

### Google OAuth verification (start early — takes weeks)
- Submit at console.cloud.google.com → OAuth consent screen → Publish app
- Required: privacy policy URL, homepage URL, demo video (2-5 min showing OAuth + read + send)
- Each scope needs one-sentence justification:
  - `gmail.readonly` → "Read emails aloud to visually impaired users"
  - `gmail.send` → "Send emails by voice on behalf of visually impaired users"
- `gmail.send` (sensitive): standard review, free, ~4–6 weeks
- `gmail.readonly` (restricted): may require CASA assessment if Google asks — wait and see
- Start this the moment you have a privacy policy URL

### Add "unverified app" VoiceOver guidance in OnboardingFlow
- Before `promptAsync()` fires in Gmail step, speak:
  "You'll land on a Google screen that may say the app isn't verified. That's expected for now. Swipe to the Continue button and double-tap."

### app.json production config
- Verify `eas.json` production profile has `autoIncrement: true` ✓
- Confirm splash background `#0A0A0F` ✓

### EAS production build + App Store listing
- Run: `eas build --profile production --platform ios`
- App Store Connect: create app record with bundle ID `com.emmanuelxmy.tyto`
- Screenshots required: 6.7" (iPhone Pro Max) and 5.5" sizes — at least 3 each
- App description, keywords, age rating (4+), support URL, privacy policy URL
- Submit: `eas submit --platform ios`

---

## Gate 4 — Live on App Store
**Success test:** App publicly downloadable. Gmail connects for any user.

### Apple review
- Typical: 24–48 hrs. Common rejections:
  - Missing Sign in with Apple → fixed in Gate 3
  - Broken demo credentials → prepare a test Tyto account for reviewer
  - Missing privacy policy link → add "About / Privacy" via long-press settings mode
- Reply to reviewer questions promptly

### Google OAuth approval
- Runs in parallel with Gate 3 — submit as early as possible
- Until approved: only manually added test users (Google Console) can connect Gmail

---

## Onboarding — design handoff pending
**Claude Design export coming — implement pixel-perfect after handoff.**

Current `OnboardingFlow.tsx` covers all 7 moments structurally. Visual layer needs design tokens applied.

### Remaining onboarding code items
- [ ] Pull real unread count immediately after Gmail OAuth success — call `listEmails()`, inject count into spoken confirmation: "I can see your inbox. You have X unread emails. Ready to hear them?"
- [ ] Soft close — after first real email read, speak: "That's what every morning sounds like with Tyto. We're in early access — people who join now lock in their rate before we launch."
- [ ] Connect `OnboardingFlow.tsx` as the primary onboarding (replace `OnboardingScreen.tsx` in `App.tsx` gate logic)

---

## Remaining audit fixes (no dependencies)

### P3 — Core features
- [x] Full email body reading — "read my emails" now reads all unread as a
  numbered scan (sender + subject), then asks which to read. Picking one (by
  number or sender name) reads the whole cleaned `getThread()` body verbatim;
  `read_full` ("read it in full") replays it from cache with no re-fetch.
  Summaries live only in the scan — individual reads are always full.
- [x] Long email truncation — superseded: opening an email reads the full body
  by design (the scan is the summary), so there's no summary/full toggle to
  offer per-email anymore.
- [ ] Next / previous email navigation — add `navigate_email` intent to `intentParser.ts` + state in `useGmail.ts`
- [ ] Emoji-to-text in email body — replace emoji characters with spoken descriptions before reading

### P4 — Polish
- [ ] Audio session configuration — phone call interruption handling, Bluetooth routing (`AVAudioSession` via `expo-av`)
- [ ] `eslint-plugin-react-native-a11y` — install, configure, add to CI
- [ ] NetInfo monitoring — detect offline, speak "No internet connection" instead of silent failure
- [ ] Voice sign-out — add `sign_out` intent to `intentParser.ts`, call `supabase.auth.signOut()` + `clearTokens()`

### Post-launch
- [ ] PostHog analytics — install, wire 22 required events (voice command, email read, email sent, error, etc.)
- [ ] RevenueCat paywall — install, add soft paywall after onboarding, full VoiceOver labels on all purchase UI
- [ ] Offline email cache — `expo-sqlite`, new `app-code/gmail/useEmailCache.ts`
- [ ] Android support — test Android client ID, swap iOS-only audio mode flags
- [ ] Gmail label/tab filtering — Primary / Social / Promotions filter in `listEmails()`

---

## Notes

- Metro cache is aggressive — always `npx expo start --clear` + delete app from Expo Go home screen
- Gmail OAuth blocked in Expo Go — dev build only (Gate 2)
- Google OAuth is in Testing mode — only manually added accounts can connect Gmail
- Gemini free tier quota resets daily — heavy testing will hit the limit
- Bundle ID changed from `com.emmanuelxmy.irisagent` → `com.emmanuelxmy.tyto` — update Google Console and EAS when getting Apple Dev account
- Expo Go redirect URI changed from `iris-agent` → `tyto` — update Google Cloud Console Web OAuth client authorized redirect URIs
