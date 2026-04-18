# Iris Vision

Voice-first AI assistant for blind and visually impaired users.
Core loop: voice in → AI parses intent → action executes → Iris speaks back.
Primary use case: controlling Gmail by voice — read, compose, and send emails hands-free.
Users speak in casual natural language. Intent parsing deciphers what they mean and maps it to an action.

## Tech Stack

- **Framework:** Expo SDK 54 (managed) + React Native 0.81.5 + TypeScript
- **Font:** Outfit (400 + 600) via `@expo-google-fonts/outfit`
- **Voice STT:** `expo-speech-recognition` (iOS SFSpeechRecognizer, on-device, offline)
- **Voice TTS:** `expo-speech` (iOS AVSpeechSynthesizer, multiple neural voices, speed + voice selection)
- **AI:** Claude API direct from app (`@anthropic-ai/sdk`) — Haiku for intent, Sonnet for composition
- **Gmail:** Google OAuth via `expo-auth-session` + Gmail REST API
- **Auth & accounts:** Supabase (`@supabase/supabase-js`) — every user must have an account
- **Database:** Supabase Postgres (user profiles, preferences, Gmail tokens) + `expo-sqlite` for offline cache
- **Particle UI:** `react-native-svg` (Expo Go dev) → swap to `@shopify/react-native-skia` for production
- **Animations:** `react-native-reanimated`
- **Haptics:** `expo-haptics`
- **Secrets:** `expo-secure-store` (API keys, OAuth tokens, Supabase session)
- **Repo:** https://github.com/Emmanuelxmy/Iris-agent.git

## Design System

- **Canvas:** `#0A0A0F` (near-black, deep navy undertone)
- **Cyan** `#00F5FF` — listening state, primary accent
- **Violet** `#7B2FFF` — processing/AI state
- **Emerald** `#00FF88` — speaking/success state
- **Amber** `#F59E0B` — settings state
- **Error** `#FF3B6B` — error state
- **Text primary:** `#F0F0FF` | **Text secondary:** `#6B6B8A`
- **Font:** Outfit 400 (status/body) + 600 (spoken responses)
- No borders, no cards, no shadows — everything communicates through light, motion, and voice
- Design tokens: `src/design/tokens.ts`

## App States (particle system)

| State | Color | Particle behavior |
|---|---|---|
| idle | cyan/violet/emerald mix | slow drift |
| listening | cyan | radiate from center |
| processing | violet | concentric orbital rings |
| speaking | emerald | expanding ripple rings |
| settings | amber | slow drift + double halo |
| error | red | fast scatter |

## Project Structure

```
iris-agent/
├── App.tsx                  ← single screen, font loading, auth gate, state cycling
├── app.json                 ← bundle ID: com.emmanuelxmy.irisagent
├── .env                     ← EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY (not committed)
├── src/
│   ├── design/
│   │   └── tokens.ts        ← all colors, typography, spacing, AppState type
│   ├── lib/
│   │   └── supabase.ts      ← Supabase client (to be created)
│   └── ui/
│       ├── ParticleField.tsx ← SVG particle system (Expo Go version)
│       ├── StatusLayer.tsx  ← text overlay (state label, transcript, response)
│       └── AuthScreen.tsx   ← sign in / sign up (to be created)
└── assets/
```

## What's Built

- [x] Expo project scaffolded + TypeScript
- [x] Design system tokens (`src/design/tokens.ts`)
- [x] Particle field — 5 states, SVG version for Expo Go (`src/ui/ParticleField.tsx`)
- [x] Status text overlay (`src/ui/StatusLayer.tsx`)
- [x] Main screen — full-screen tap target, haptics, state cycling demo (`App.tsx`)
- [x] GitHub repo connected + pushed
- [x] EAS project configured (project ID: 6f204bfc-f2de-4807-b050-b16bb7a90f24)

## What's Next (in order)

1. **Supabase auth** — sign up / sign in / session persistence (`src/ui/AuthScreen.tsx` + `src/lib/supabase.ts`)
2. **Voice loop** — real STT + Claude intent parsing + TTS response
3. **Gmail** — Google OAuth + read/send emails by voice
4. **Settings** — voice speed, voice selection (all voice-controlled)
5. **Production build** — swap SVG particles → Skia, Apple Developer account, EAS build

## Auth Plan

- Supabase email/password auth (phase 1 — now)
- Sign in with Apple (required by App Store if any social login offered — phase 2)
- Google OAuth doubles as Gmail connection (phase 3)
- Session stored in `expo-secure-store` via Supabase storage adapter
- Auth gate in `App.tsx`: no session → `<AuthScreen />`, session exists → main app

## UI Rules

- The entire screen is one large tap target — no buttons, no navigation, no UI clutter
- Every single action triggers haptic feedback
- Background is always the animated particle cloud reacting to app state
- Settings are a MODE not a screen — particle color shifts to amber, Iris speaks options
- Voice speed control: say "slower" / "faster" (4 stops: 0.5x → 1.0x → 1.5x → 2.0x)
- Voice selection: say "change voice" → Iris cycles through 3–4 iOS neural voices

## Design Workflow

User designs screens in Claude.ai/design → exports bundle → shares URL here → I implement pixel-perfect in React Native. Each screen is an isolated component file — easy to update independently.

## Rules

- Ask before adding dependencies
- One focused change at a time
- After each task, list files changed
- Every error response must include a `spoken_message` string
- Minimal comments — use clear names instead

## Git

- Before committing, verify the change works
- Only commit if verification passes
- Write clear commit messages describing what changed
- Commit after each completed phase
