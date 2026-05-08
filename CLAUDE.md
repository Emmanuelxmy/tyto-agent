## What's Built

- [x] Expo SDK 54 + TypeScript, Outfit font, EAS project ID `6f204bfc-f2de-4807-b050-b16bb7a90f24`
- [x] Design tokens — colors, typography, spacing, 5 `AppState` values (`app-code/design/tokens.ts`)
- [x] Particle field — SVG, 5 states, reacts to `AppState` (`app-code/ui/ParticleField.tsx`)
- [x] Status text overlay (`app-code/ui/StatusLayer.tsx`)
- [x] Supabase auth — email/password + Google OAuth, session persisted via `expo-secure-store` (`app-code/auth/`, `app-code/lib/supabase.ts`)
- [x] Auth screen — sign in / sign up UI with particle background (`app-code/ui/AuthScreen.tsx`)
- [x] Onboarding flow — mic permission + Gmail connect walkthrough (`app-code/ui/OnboardingFlow.tsx`)
- [x] Voice loop — push-to-talk (hold), STT via `expo-speech-recognition`, fallback audio recorder + Gemini transcription, conversation context, settings mode (`app-code/voice/useIrisLoop.ts`)
- [ ] ElevenLabs TTS — `EXPO_PUBLIC_ELEVENLABS_API_KEY` in `.env`, key scoped to Voice Generation; `useSpeech.ts` still on `expo-speech` — needs wiring
- [x] Voice settings — speed 0.5×→2×, voice cycling (Rachel/Josh/Antoni/Bella/Elli/Arnold), persisted in `expo-secure-store` (`app-code/voice/useVoiceSettings.ts`)
- [x] Intent parser — local regex fast-path + Gemini 2.0 Flash Lite (text) / Gemini 2.0 Flash (audio), conversation context (`app-code/ai/intentParser.ts`)
- [x] Gmail — Google OAuth, read/summarise/send/reply by voice (`app-code/gmail/`)
- [x] App gate — `App.tsx` checks Supabase session → onboarding → auth → main app

## What's Next (in order)

1. **ElevenLabs TTS** — key in `.env`; wire `useSpeech.ts` to use ElevenLabs (`expo-av` playback) with `expo-speech` fallback
2. **Switch intent parser to Claude** — `EXPO_PUBLIC_ANTHROPIC_API_KEY` already in `.env`; isolated to `app-code/ai/intentParser.ts`
3. **Sign in with Apple** — required by App Store since Google OAuth is offered
4. **Production build** — swap SVG particles → Skia, Apple Developer account, EAS build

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
- Voice selection: say "change voice" → Tyto cycles through ElevenLabs voices (Rachel, Josh, Antoni, Bella, Elli, Arnold)

## Design Workflow

User designs screens in Claude.ai/design → exports bundle → shares URL here → I implement pixel-perfect in React Native. Each screen is an isolated component file — easy to update independently.

## Standards

- Write tests for every feature before committing
- No workarounds — implement the real fix
- Complete each task fully before moving to the next
- Search for existing solutions before building from scratch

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

<!-- gitnexus:start -->
# GitNexus — Code Intelligence

This project is indexed by GitNexus as **iris-agent** (365 symbols, 498 relationships, 14 execution flows). Use the GitNexus MCP tools to understand code, assess impact, and navigate safely.

> If any GitNexus tool warns the index is stale, run `npx gitnexus analyze` in terminal first.

## Always Do

- **MUST run impact analysis before editing any symbol.** Before modifying a function, class, or method, run `gitnexus_impact({target: "symbolName", direction: "upstream"})` and report the blast radius (direct callers, affected processes, risk level) to the user.
- **MUST run `gitnexus_detect_changes()` before committing** to verify your changes only affect expected symbols and execution flows.
- **MUST warn the user** if impact analysis returns HIGH or CRITICAL risk before proceeding with edits.
- When exploring unfamiliar code, use `gitnexus_query({query: "concept"})` to find execution flows instead of grepping. It returns process-grouped results ranked by relevance.
- When you need full context on a specific symbol — callers, callees, which execution flows it participates in — use `gitnexus_context({name: "symbolName"})`.

## Never Do

- NEVER edit a function, class, or method without first running `gitnexus_impact` on it.
- NEVER ignore HIGH or CRITICAL risk warnings from impact analysis.
- NEVER rename symbols with find-and-replace — use `gitnexus_rename` which understands the call graph.
- NEVER commit changes without running `gitnexus_detect_changes()` to check affected scope.

## Resources

| Resource | Use for |
|----------|---------|
| `gitnexus://repo/iris-agent/context` | Codebase overview, check index freshness |
| `gitnexus://repo/iris-agent/clusters` | All functional areas |
| `gitnexus://repo/iris-agent/processes` | All execution flows |
| `gitnexus://repo/iris-agent/process/{name}` | Step-by-step execution trace |

## CLI

| Task | Read this skill file |
|------|---------------------|
| Understand architecture / "How does X work?" | `.claude/skills/gitnexus/gitnexus-exploring/SKILL.md` |
| Blast radius / "What breaks if I change X?" | `.claude/skills/gitnexus/gitnexus-impact-analysis/SKILL.md` |
| Trace bugs / "Why is X failing?" | `.claude/skills/gitnexus/gitnexus-debugging/SKILL.md` |
| Rename / extract / split / refactor | `.claude/skills/gitnexus/gitnexus-refactoring/SKILL.md` |
| Tools, resources, schema reference | `.claude/skills/gitnexus/gitnexus-guide/SKILL.md` |
| Index, status, clean, wiki CLI commands | `.claude/skills/gitnexus/gitnexus-cli/SKILL.md` |

<!-- gitnexus:end -->
