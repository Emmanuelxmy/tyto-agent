## What's Built

- [x] Expo project scaffolded + TypeScript
- [x] Design system tokens (`src/design/tokens.ts`)
- [x] Particle field — 5 states, SVG version for Expo Go (`src/ui/ParticleField.tsx`)
- [x] Status text overlay (`src/ui/StatusLayer.tsx`)
- [x] Main screen — full-screen tap target, haptics, state cycling demo (`App.tsx`)
- [x] GitHub repo connected + pushed
- [x] EAS project configured (project ID: 6f204bfc-f2de-4807-b050-b16bb7a90f24)

## What's Next (in order)

1. **Supabase auth** — sign up / sign in / session persistence
2. **Voice loop** — STT + intent parsing (Gemini Flash for now) + TTS response
3. **Gmail** — Google OAuth + read/send emails by voice
4. **Settings** — voice speed, voice selection (all voice-controlled)
5. **Production build** — swap SVG particles → Skia, Apple Developer account, EAS build

## TODO — Switch intent parser to Claude
- Currently using Gemini Flash (free tier, aistudio.google.com) for intent parsing
- Switch to `@anthropic-ai/sdk` + Claude Haiku when Anthropic credits are available
- Change is isolated to `src/ai/intentParser.ts` — one file swap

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
- Commit after each completed phaseeted phase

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
