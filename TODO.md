# Iris — TODO

Current state: rolled back to `62bc2da` (last confirmed working).
Auth works, voice loop works with text fallback, Gmail code exists.
STT (expo-speech-recognition) does not work in Expo Go — text fallback is the test path.

Implement the items below ONE AT A TIME, confirm working before moving on.

---

## Queue (implement in this order)

### 1. Rename src/ → app-code/
Simple folder rename so the code structure matches what we had.
- Move `src/` to `app-code/`
- Update all imports in `App.tsx` and every file inside

---

### 2. Onboarding screen
First-run experience — 3 steps, then persisted to SecureStore.
- New file: `app-code/ui/OnboardingScreen.tsx`
- 3 steps: "Hi. I'm Iris." → mic permission request → "You're set."
- Persisted with `expo-secure-store` key `iris_onboarded`
- Gate in `App.tsx`: if not onboarded → show OnboardingScreen

---

### 3. expo-av audio recording — voice input for Expo Go
expo-speech-recognition requires a dev build. expo-av records audio
and sends it to Gemini for transcription + intent in one call.
New files:
- `app-code/voice/useAudioRecorder.ts` — wraps expo-av Audio.Recording,
  returns base64 M4A + durationMs
- Add `parseIntentFromAudio(base64)` to intentParser.ts — sends audio
  to gemini-2.0-flash (multimodal), returns transcript + intent JSON

Packages needed: `expo-av`, `expo-file-system`

When working: tap screen → type fallback text → Iris speaks back (same
as before). Then test tap → record audio → release → Iris speaks back.

---

### 4. Push-to-talk interaction model
Replace tap-to-start / tap-to-stop with hold-to-speak / release-to-process.
- `onPressIn` → start recording immediately
- `onPressOut` → stop recording, send to Gemini
- Double tap (two presses < 350ms apart) → open settings
- Tap while Iris is speaking → interrupt
Key bug to avoid: use refs (not React state) in press handlers to
avoid stale closure race conditions. Specifically:
  - `appStateRef` — mirrors appState, updated synchronously
  - `recordingInitiatedRef` — set before startRecording() resolves,
    because isRecording (React state) is still false during async setup

---

### 5. Volume fix
iOS routes TTS through earpiece when recording mode was recently active.
Fix: call `Audio.setAudioModeAsync({ allowsRecordingIOS: false, playsInSilentModeIOS: true })`
in a useEffect on app mount (before any recording happens).

---

### 6. Vocal prompts
- On first launch: Iris says "Hold to speak. Double tap for settings."
  (fires once, after voice settings are loaded from SecureStore)
- After every response: append " Hold to speak." to the spoken text
  so blind users always know what to do next
- Skip hint on intermediate phrases like "Sending…"

---

### 7. Richer voice commands
New intent actions handled locally (no API call):
- "what time is it" / "what's the date" / "what day is it" → speaks current time/date
- "repeat" / "say that again" → replays last Iris response
- "help" / "what can you do" → lists all capabilities
- General Q&A (math, facts, anything) via Gemini `general_knowledge` action
  so unknown commands don't dead-end
- Conversation context: last user text + last Iris response passed to
  Gemini so follow-up questions work

---

### 8. Visual redesign
UI polish — implement AFTER all functionality is confirmed working.
- StatusLayer: state label glows in state colour, response has cyan glow
- ParticleField: higher particle counts per state, per-particle opacity
- AuthScreen: borderless inputs, glowing cyan wordmark
- Idle label: "hold to speak" (was "say something")

---

## Known Issues (fix when relevant)

- Gmail OAuth blocked in Expo Go — works in dev build only
  (fix: Apple Developer account + EAS build)
- expo-speech-recognition not available in Expo Go — replaced by expo-av
- Metro cache is aggressive — always run `npx expo start --clear`
  and delete project from Expo Go home screen when updates don't appear

---

## Future (post-launch)

- Sign in with Apple (required by App Store if Google login offered)
- Google OAuth app verification (currently External/Testing mode)
- Switch intent parser from Gemini to Claude Haiku
- Voice picker: say "change voice" → Iris cycles through iOS neural voices
- Offline email cache with expo-sqlite
- Android support
- EAS build setup (project ID: 6f204bfc-f2de-4807-b050-b16bb7a90f24)
