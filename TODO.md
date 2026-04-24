# Iris — Roadmap to Launch

Implement items ONE AT A TIME. Confirm working before moving on.

---

## Gate 1 — Fully testable in Expo Go
**Success test:** Fresh install → onboarding → sign in → hold to speak → Iris responds through speaker → Gmail connect banner visible.

### Onboarding screen
- New file: `src/ui/OnboardingScreen.tsx`
- 3 steps: "hi. i'm iris." → mic permission request → "you're set." (auto-advances after 1.5 s)
- Persist completion: `expo-secure-store` key `iris_onboarded = '1'`
- Gate in `App.tsx`: session exists + `iris_onboarded` not set → show OnboardingScreen
- Haptic on each tap. Particle field (state `idle`) as background.

### Visual polish
- `src/ui/StatusLayer.tsx` — state label glows in state colour; response text has cyan glow
- `src/ui/ParticleField.tsx` — higher particle counts per state, per-particle opacity variation
- `src/ui/AuthScreen.tsx` — borderless inputs, glowing cyan wordmark
- `src/design/tokens.ts` — change `STATE_LABELS.idle` from `'say something'` to `'hold to speak'`

---

## Gate 2 — Real device dev build
**Success test:** Gmail OAuth completes on device. Iris reads emails by voice. STT transcribes voice without audio recording fallback.
**Hard blocker:** Apple Developer account ($99/yr) — nothing below is possible without it.

### Apple Developer account
- Enrol at developer.apple.com
- Add membership to Expo account at expo.dev

### EAS dev build
- Run: `eas build --profile development --platform ios`
- Bundle ID: `com.emmanuelxmy.irisagent`
- Install via EAS link on physical device

### Verify Gmail OAuth on device
- `src/auth/googleAuth.ts` — Google OAuth redirect uses `com.emmanuelxmy.irisagent:/` scheme
- `src/auth/useGoogleAuth.ts` — confirm token exchange and storage work end-to-end
- `src/gmail/gmailClient.ts` — test read, compose, reply flows with real Gmail data
- If broken: check `app.json` iOS URL scheme matches Google Console redirect URI

### Switch to on-device STT
- `src/voice/useSpeechRecognition.ts` — `expo-speech-recognition` works in dev build (not Expo Go)
- `src/voice/useIrisLoop.ts` — STT path (`isSTTAvailable = true`) replaces audio recording path
- `src/ai/intentParser.ts` — `parseIntent()` handles STT text; `parseIntentFromAudio()` no longer needed once STT is confirmed working (can keep as fallback)
- Test: hold → speak → release → Iris responds from STT transcript

---

## Gate 3 — App Store submission ready
**Success test:** Production build installs, all auth flows work, store listing complete.

### Sign in with Apple
- Required by App Store rules when any third-party login (Google) is offered
- Install: `npx expo install expo-apple-authentication`
- `app.json` — add `"expo-apple-authentication"` to plugins array and iOS entitlement `com.apple.developer.applesignin`
- `src/ui/AuthScreen.tsx` — add Apple sign-in button below Google/email options
- Supabase — enable Apple provider in dashboard, add `signinWithIdToken` call

### Switch intent parser to Claude Haiku
- Currently: Gemini Flash via `EXPO_PUBLIC_GEMINI_API_KEY`
- Target: Claude Haiku via `EXPO_PUBLIC_CLAUDE_API_KEY`
- File: `src/ai/intentParser.ts` — replace `parseIntent()` Gemini fetch with `@anthropic-ai/sdk` call
- Install: `npx expo install @anthropic-ai/sdk` (ask before — check bundle size impact)
- `parseIntentFromAudio()` — keep Gemini for audio transcription until STT is confirmed reliable, or remove entirely if STT is solid
- Add `EXPO_PUBLIC_CLAUDE_API_KEY` to `.env` once Anthropic credits are loaded

### Privacy policy
- One page covering: microphone access, Gmail read/send access, Supabase account data, no data sold
- Host publicly (GitHub Pages, Notion public page, or similar)
- URL needed for: App Store Connect, Google OAuth verification screen, Apple Sign-in setup

### Google OAuth production verification
- Currently External/Testing mode — only manually added test accounts can connect Gmail
- Submit at console.cloud.google.com → OAuth consent screen → Publish app
- Required documents: privacy policy URL, app homepage URL, demo video showing Gmail usage
- Google review: 1–4 weeks — **start this the moment you have a privacy policy URL**
- Scopes used: `gmail.readonly`, `gmail.send`, `gmail.compose` — each must be justified

### app.json production config
- `app.json` — add `NSMicrophoneUsageDescription` and `NSSpeechRecognitionUsageDescription` to `infoPlist`
- `app.json` — update splash screen background from `#ffffff` to `#0A0A0F` (matches canvas colour)
- `app.json` — add `usesNonExemptEncryption: false` if not already set (already done ✓)
- `eas.json` — production profile already configured (`autoIncrement: true`) ✓

### EAS production build + App Store listing
- Run: `eas build --profile production --platform ios`
- App Store Connect: create app record with bundle ID `com.emmanuelxmy.irisagent`
- Screenshots required: 6.7" (iPhone Pro Max) and 5.5" sizes — at least 3 each
- App description, keywords, age rating (4+), support URL, privacy policy URL
- Submit: `eas submit --platform ios`

---

## Gate 4 — Live on App Store
**Success test:** App publicly downloadable. Gmail connects for any user.

### Apple review
- Typical: 24–48 hrs. Common rejections:
  - Missing Sign in with Apple → fixed in Gate 3
  - Broken demo credentials → prepare a test Iris account for reviewer
  - Missing privacy policy link in app settings → add an "About / Privacy" accessible via long-press settings mode
- Reply to reviewer questions promptly — each reply resets the 24 hr clock

### Google OAuth approval
- Runs in parallel with Gate 3 — submit as early as possible
- Google may request: updated privacy policy, additional scope justification, screencast
- Until approved, only test users (added manually in Google Console) can connect Gmail

---

## Post-launch

- [ ] Offline email cache — `expo-sqlite`, new file `src/gmail/useEmailCache.ts`, update `src/gmail/useGmail.ts` to read from cache when offline
- [ ] Voice picker — say "change voice" → `src/voice/useVoiceSettings.ts` cycles through `Speech.getAvailableVoicesAsync()` iOS neural voices; update `src/ai/intentParser.ts` local matcher
- [ ] Android support — test `src/auth/googleAuth.ts` Android client ID, swap iOS-only audio mode flags
- [ ] UI redesign from Claude.ai/design exports (design limit renews next week)

---

## Notes

- Metro cache is aggressive — always `npx expo start --clear` + delete app from Expo Go home screen
- Gmail OAuth blocked in Expo Go — dev build only
- Google OAuth is in External/Testing mode — only manually added accounts can connect Gmail
- Gemini free tier quota resets daily — heavy testing will hit the limit
- `parseIntentFromAudio()` uses `gemini-2.0-flash` (multimodal); `parseIntent()` uses `gemini-2.0-flash-lite` (text only)
