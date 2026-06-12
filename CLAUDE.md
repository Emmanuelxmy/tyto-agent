# Tyto — voice-first email assistant

Voice-first iOS app for blind / low-vision users. Read, triage, compose, and
reply to Gmail entirely by voice. Built with Expo SDK 54 + React Native,
distributed via TestFlight + EAS Update OTA.

---

## Current state (read first)

- **Cohort 1 beta is live.** 10 testers invited via TestFlight external
  group. AppleVis post is up and getting community engagement.
- **Critical VoiceOver bug just shipped a fix** — Mike Fish + Holger Fiallo
  reported on AppleVis that double-tap didn't activate screens. Root cause:
  `accessibilityElementsHidden={voiceOverActive}` on the OnboardingFlow
  Pressable was hiding the tap target from VoiceOver entirely. Fixed; OTA
  pushed. Pending: tester confirmation that the fix lands properly.
- **"Gmail account picker freeze" reports are not a code bug.** The app is in
  Production mode but **unverified** by Google, so every sign-in sees the
  *"Google hasn't verified this app"* warning. Testers were stuck on that
  page because the *Advanced → Go to Tyto (unsafe)* bypass link is small and
  easy to miss with VoiceOver. Fix: the disclaimer email that walks testers
  through the bypass.
- **Build version**: `1.0.0 (22+)`. ⚠️ Architecture note: this doc previously
  claimed Old Arch, but the repo's actual config is `newArchEnabled: true` +
  Reanimated `~4.1.1` + `react-native-worklets` (the New Arch toolchain) —
  and that's what recent builds were made from. The earlier New Arch crash
  (build 13) was a JS bug (`isAvailableAsync` typo) masquerading as a
  TurboModule failure, not an arch problem. Verify with `eas build:list`
  before changing the arch flag either way.

## Tech stack

- **Expo SDK 54** (managed workflow) + TypeScript
- **React Native 0.81.5**, `newArchEnabled: true` (see arch note above)
- **Reanimated ~4.1.1** + `react-native-worklets`
- **expo-keep-awake** — screen stays on while a conversation is active
  (auto-lock used to kill the mic mid-email)
- **expo-speech-recognition 3.1.2** (pinned) for STT
- **expo-speech** for TTS (ElevenLabs is on the v2 list)
- **expo-audio** for recording + playback (replaced expo-av)
- **expo-updates ~29.0.17** for OTA (channels in `eas.json`)
- **Claude Haiku 4.5** for intent parsing + summarisation + edit instructions
- **Claude Sonnet 4.6** for email drafting (per-session cap of 6 calls)
- **Gemini 2.0 Flash** for audio-fallback transcription (when STT unavailable)

## What's built (V1)

- [x] Onboarding flow — welcome, what-is-Tyto, mic permission, privacy
  disclosure, Google sign-in, closing — runs once, persisted via
  `tyto_onboarded` key in SecureStore (`app-code/ui/OnboardingFlow.tsx`).
  The voice-speed picker step was REMOVED per Mike Fish's feedback — users
  tune speed by voice later ("faster"/"slower"/"change voice", mentioned in
  the closing line). Info-only steps (welcome, what-is, privacy) are
  tap-through mid-narration; action steps (mic, Google) wait. Narration says
  "double tap" when VoiceOver is active (`forVO`). The finish step persists
  the onboarded flag BEFORE its narration and has a 60s watchdog so the
  final screen can never freeze.
- [x] Voice loop with **conversation mode** — tap once to start, after each
  Tyto response the mic auto-opens (no hold-to-talk needed), say *"goodbye"*
  to exit. Hold-to-talk is still available as a fallback for sighted users
  (`app-code/voice/useIrisLoop.ts`).
- [x] **VoiceOver-compatible** — `onPress` handler routes VoiceOver
  double-tap activation to `handleTap`. De-dupes against touch users.
- [x] Auto-listen silence watchdog — STT auto-finalises 800 ms after the
  user stops speaking (faster than iOS default of ~1.5–2 s).
- [x] **Inbox scan + pick** for *"read my emails"* — reads all unread (capped
  at `SCAN_MAX` = 25) as a numbered one-line scan (position + sender +
  subject), then asks *"Do you want me to read any of them to you?"* The user
  picks by number (*"the third one"*, *"number 5"*) or sender (*"the one from
  Sarah"*) and Tyto reads the **whole email**. Bare *"yes"* reads the first;
  *"no"* keeps the conversation open. No AI call per item (scan is built from
  Gmail metadata).
- [x] **Full-body reading** — opening any email (*"open it"*, *"read the latest"*,
  a scan pick) reads the **entire cleaned body** verbatim. `read_full`
  (*"read it in full"*, *"the whole thing"*) re-reads it from a cached ref with
  no re-fetch. Summaries live only in the scan now — individual reads are full.
- [x] **AI drafting + editing** — *"send manu about coffee"* → Sonnet
  drafts subject + body → readback → *send / edit / cancel*. *"edit"* asks
  "subject or body?" — saying *"subject"*/*"body"* (or directly *"edit
  subject"*/*"edit body"* at confirm) does a verbatim replace; anything else
  is a free-form Haiku revision (*"make it shorter"*). *"read it back"* at
  confirm re-reads the draft. *"help"* mid-compose explains the current
  step's options. If the SEND fails, the draft is restored to the confirm
  step (*"your draft is safe — say send to try again"*) instead of being
  lost. Strips meta-phrasing like *"tell him X"*.
- [x] **Contact resolution** via Gmail search — name → email lookup from
  recent correspondence. Filters relay senders (TestFlight, LinkedIn,
  notification subdomains). Disambiguates when multiple matches.
- [x] Gmail send + reply (with proper threading via `replyToEmail()` for
  triage replies).
- [x] EAS Update (OTA) — Build 18+ pull JS bundles from
  `u.expo.dev/<projectId>`. Two-cold-launch dance to apply.
- [x] **ErrorBoundary diagnostic** — `app-code/ui/ErrorBoundary.tsx`
  catches React render errors + global JS errors, displays on screen, persists
  to SecureStore so launch-time crashes still surface. `safeEffect` helper
  wraps every boot-path `useEffect` with a label.
- [x] **Conversation lifecycle hardening** — screen keep-awake while a
  conversation is active (auto-lock used to kill the mic mid-email);
  backgrounding the app (home / phone call / Siri) cleanly shuts down
  STT + TTS + conversation mode so the foreground return is never stuck on
  a dead "listening" state. First conversation each launch opens with a
  starter suggestion (*"Try 'read my emails'"*).
- [x] **Send-failure draft rescue** — `restoreDraft()` re-arms the confirm
  step when Gmail rejects a send, so dictated emails survive network blips.

## Voice command reference (current intents)

| Command shapes | Action |
|---|---|
| *"read my emails"*, *"any unread"*, *"scan my inbox"* | `read_emails` — numbered scan of all unread, then asks which to read |
| *"the third one"*, *"number 5"*, *"the one from sarah"*, *"read my latest email"*, *"open it"*, *"yes"* | `read_email` — reads the whole chosen email (pick by number/name) |
| *"read it in full"*, *"the whole thing"*, *"read everything"*, *"read the rest"* | `read_full` — re-reads the open email verbatim (no re-fetch) |
| *"no"*, *"not now"*, *"i'm good"* | declines the read prompt, conversation stays open |
| *"next"*, *"skip"*, *"previous"*, *"back"* | navigate triage |
| *"reply"*, *"reply saying X"*, *"tell them Y"*, *"respond about Z"* | `reply_email` (triage context aware) |
| *"send manu an email about coffee"*, *"email alex saying I'll be late"* | `compose_email` — AI drafts |
| *"send"*, *"edit"*, *"edit subject"*, *"edit body"*, *"read it back"*, *"redo"*, *"cancel"* (at confirm step) | strict-match confirm vocab; read-back re-reads the draft and stays at confirm |
| *"help"* (mid-compose, any step) | step-specific guidance, state unchanged |
| *"connect gmail"*, *"sign in to gmail"*, *"reconnect"*, *"reauth"* | `connect_gmail` (re-auth flow) |
| *"faster"*, *"slower"*, *"talk faster"* | `speak_faster` / `speak_slower` (0.25× steps) |
| *"change voice"*, *"switch voices"*, *"different voice"* | `change_voice` (cycles `expo-speech` voices) |
| *"help"*, *"what can you do"*, *"what can I say"*, *"I'm lost"* | `help` — context-aware (triage gets triage moves, compose gets step options) |
| *"restart the onboarding"*, *"show me the tour"*, *"do the welcome again"* | `restart_onboarding` (in-app re-mount, no force-quit) |
| *"sign out"*, *"log out"*, *"disconnect gmail"* | `sign_out` — clears the Google grant, routes to the sign-in step |
| *"delete my data"*, *"forget me"*, *"erase everything"* | `delete_data` — confirmation required ("yes, delete it"), then wipes tokens + contact cache + diagnostics + onboarded flag and restarts the tour |
| *"privacy"*, *"what can you see"*, *"is my email private"* | `privacy` — speaks the data-handling summary aloud |
| *"goodbye"*, *"stop listening"*, *"I'm done"* | `exit` (ends conversation, closes mic) |
| *"repeat"*, *"say that again"* | replay last response |

## UI rules

- One large tap target. No buttons, no navigation chrome.
- Every state transition triggers haptic feedback (`HAPTIC_MAP` in `App.tsx`).
- Background is the animated particle ocean (`ParticleField v4` — low-angle
  3D camera over wave-displaced grid, per-state palette).
- Status text is bottom-aligned with halo for readability over the ocean.
- Onboarding step prompts have short verb-target accessibility labels
  (*"Continue"*, *"Sign in with Google"*) so VoiceOver reads cleanly.

## Distribution + workflow

### Accounts + IDs

- Apple Developer: `cpyansouni@proton.me`, Team `Cedric Yansouni` (7Z558GDPQY)
- EAS project: `@emmanuelxmy/iris-agent`, ID `6f204bfc-f2de-4807-b050-b16bb7a90f24`
- ASC App ID: `6769623123`, bundle ID `com.emmanuelxmy.tyto`
- Google Cloud project: `iris-agent-493821`
- **Google OAuth consent screen: Production mode, UNVERIFIED.** Any Gmail
  can sign in, but Google shows *"unverified app"* warning until the paid
  audit is done. Test Users list does NOT need to be maintained anymore.

### Pick the right command

| What changed | Command | Time |
|---|---|---|
| JS only (`app-code/**`, `App.tsx`, copy, intent logic, error handling) | `eas update --branch production -m "fix: short description"` | ~30 s |
| Native (`app.json` plugins/permissions/scheme/newArchEnabled, `package.json` add/remove/upgrade native deps, `eas.json`, icons/splash) | `$env:EXPO_APPLE_ID = "cpyansouni@proton.me"; eas build --platform ios --profile production --auto-submit` | ~15 min + ~10 min Apple |
| See what's live on a channel | `eas update:list --branch production` | instant |
| List EAS env vars | `eas env:list --environment production` | instant |
| Update an env var | `eas env:update --environment production --name EXPO_PUBLIC_X` (then push an OTA so bundled value updates) | ~30 s |

### Build vs update mental model

- `expo-updates` is baked into build 18+. Cold launch: app silently fetches
  the latest JS bundle from `https://u.expo.dev/<projectId>` for its channel.
  If newer, it downloads in background; the **next** cold launch runs it.
- An `eas update` push targets the channel set in `eas.json` for the profile
  used to build the installed app (`production` → `production` channel).
- `eas update` re-bundles JS using env vars active at bundle time (local
  `.env` for default `eas update`, EAS env if `--environment production` is
  set explicitly).
- Updates apply only to apps with matching `runtimeVersion` (currently
  `appVersion` policy → tied to `version` in `app.json`, currently `1.0.0`).
  Bumping `version` requires a fresh native build.

### Quota (Free EAS plan)

- 15 iOS builds / month. Builds 13–22 = 10 used, ~5 remaining as of cohort
  1 launch. Hold the remainder for emergencies.
- OTA updates: free for our MAU level.

## Critical files

| File | Role |
|---|---|
| `App.tsx` | Root. `<ErrorBoundary>` wraps `<AppInner>`. Subscribes to `restartOnboarding` event. Renders `<OnboardingFlow>` or `<MainApp>` based on `hasOnboarded()` + `gmailStatus`. |
| `app-code/voice/useIrisLoop.ts` | The brain. Conversation state, intent execution, triage mode, silence watchdog, press handlers. |
| `app-code/voice/useComposeFlow.ts` | Compose state machine: `to → disambiguate → topic → editing → confirm`. AI drafting via `draftEmail()`, edit via `editDraft()`. |
| `app-code/voice/useSpeechRecognition.ts` | Thin wrapper around `expo-speech-recognition`. Note: uses `isRecognitionAvailable` (sync), NOT `isAvailableAsync` — see Known Bugs below. |
| `app-code/voice/useVoiceSettings.ts` | Persisted speed (`0.75 / 1.0 / 1.25 / 1.5 / 1.75 / 2.0`) + voice cycling. |
| `app-code/ai/intentParser.ts` | Local regex matcher + Haiku fallback. Also hosts `summarizeEmail`, `draftEmail`, `editDraft`. Session budget cap on Sonnet (6 calls / convo). |
| `app-code/gmail/gmailClient.ts` | Gmail API client. `listEmails` filters `-category:promotions/social/updates/forums`. `resolveContact` + `isLikelySystemEmail` filter relay senders. `replyToEmail` preserves threading. |
| `app-code/gmail/useGmail.ts` | React hook wrapping the client. Surfaces real API errors via `GmailApiError.spoken`. |
| `app-code/auth/googleAuth.ts` | OAuth flow. `getValidAccessToken` refreshes + clears bad tokens. |
| `app-code/auth/useGoogleAuth.ts` | Tracks `gmailStatus`, exposes `connect()`. |
| `app-code/ui/OnboardingFlow.tsx` | Welcome / mic / privacy / Google / done. `clearOnboarded()` + `restartOnboarding()` for in-app replay. Pressable is NOT hidden from VoiceOver (see Known Bugs). |
| `app-code/ui/ParticleField.tsx` | Particle ocean renderer. Per-state palette + wave function. |
| `app-code/ui/StatusLayer.tsx` | Bottom-aligned status text with halo. |
| `app-code/ui/ErrorBoundary.tsx` | Diagnostic. `recordError()` + `subscribeToErrors()`. Persists last error to SecureStore. |
| `tyto-v2-wishlist.md` | V2 roadmap — tiered. Strategic positioning + Tier 1 (inbox queries, bulk ops), Tier 2 (ElevenLabs, paid Sonnet), Tier 3 (Apple Mail, attachments, CarPlay), Tier 4 (Skia, multi-language). |

## Known fixed bugs (don't reintroduce)

- **`isAvailableAsync` typo** in `useSpeechRecognition.ts`. The native module
  exposes synchronous `isRecognitionAvailable()`, NOT `isAvailableAsync()`.
  Calling the non-existent method threw `undefined is not a function` in a
  boot `useEffect`, which surfaced as a New Arch TurboModule SIGABRT on iOS
  26 (build 13) and as an Old Arch `RCTExceptionsManager` fatal (build 14).
  Fixed in build 18.
- **VoiceOver couldn't double-tap to activate.** Onboarding's Pressable had
  `accessibilityElementsHidden={voiceOverActive}` + `importantForAccessibility="no-hide-descendants"`
  which explicitly hid the tap target from VoiceOver. Removed those flags;
  the Pressable now has `accessible`, short verb-target labels, and an
  `accessibilityHint="Double-tap to continue."` MainApp's Pressable also got
  an `onPress={handleTap}` because VoiceOver double-tap only fires `onPress`,
  not `onPressIn`/`onPressOut`.
- **`replyToLatest` direct-send path** skipped the confirmation step. Replies
  used to silently send when Haiku parsed both `from` and `body`. Now all
  replies route through `startCompose` → confirm flow.
- **Compose `to` step took whole sentences as recipient names.** If user
  said *"send an email about coffee with a friend"* at the `to` prompt, the
  full sentence was treated as the recipient. Now `advanceCompose` re-runs
  `localMatch` on sentence-shaped input.
- **TestFlight/LinkedIn relay senders** were resolving as fake contacts
  (Apple's `testflight_no_reply@email.apple.com` was matched as Cedric's
  real email because the From header had *"Cedric Yansouni via TestFlight"*).
  `isLikelySystemEmail()` in `gmailClient.ts` filters by display-name
  *"via X"* pattern + no-reply local parts + notification subdomains.
- **Send-without-confirm** at the `confirm` step. `firstHit()` matched
  `startsWith` — so *"send it tomorrow"* triggered the send. Now strict
  exact-match (with allowed polite filler like *"yes"*, *"ok"*).
- **Recap went silent occasionally** because of a race between an in-flight
  interim *"One moment, drafting…"* speech and the following readback.
  Replaced all interim speech with a haptic pulse (`thinkingPulse()`); the
  recap now plays uninterrupted.
- **OAuth-then-immediate-compose collision.** *"Connect Gmail"* used to keep
  the mic open during the OAuth browser flow, so a follow-up command stole
  focus before sign-in completed. `connect_gmail` now uses
  `endConversation: true`. A status watcher detects `disconnected → connected`
  and auto-resumes.
- **Bad tokens persisted forever.** `getValidAccessToken` now `clearTokens()`
  on refresh failure so `gmailStatus` flips back to `'disconnected'`
  accurately.

## Active issues to watch

- **Cohort 1 testers may still be on a pre-fix bundle** until they cold-launch
  twice. Confirm VoiceOver fix is live on each tester's phone before treating
  related reports as new bugs.
- **Mike Fish's Gmail-picker freeze** is almost certainly the unverified-app
  warning, not a code bug. He needs to receive the disclaimer email.
- **Holger Fiallo doesn't use Gmail on iPhone** — Apple Mail only. V1 is
  Gmail-only, so he can't currently test. Apple Mail support is Tier 3 of v2.

## V2 reference

`tyto-v2-wishlist.md` has the full tiered roadmap. Strategic pivot from
"voice-first email app" → "AI inbox assistant" based on two AppleVis
critiques (the VoiceOver-speed critic + Sebby's SaneBox suggestion).

Tier 1 (the wedge):
- Inbox semantic queries (*"anything urgent?"*, *"did sarah reply?"*)
- Bulk operations with safeguards (*"trash all expired offers"*)
- Smarter triage filters (people / newsletters / alerts / transactional)

Tier 2 (quality upgrades): ElevenLabs TTS, paid Sonnet tier, full
conversation context.

Tier 3 (platform expansion): Sign in with Apple, Apple Mail / Office 365 /
IMAP, attachment reading, CarPlay.

Tier 4 (polish): Skia particles, multi-language, custom labels by voice.

## Rules + standards (working agreements)

- Ship JS-only changes as OTA. Reserve native rebuilds for unavoidable native
  changes (`app.json` plugins, native package versions, runtime version bump).
- One focused change at a time. List files changed after each task.
- Every error response intent must include a `spoken_message` string.
- Minimal comments — use clear names. Long comments only for non-obvious
  *why* (e.g., the VoiceOver flag-removal rationale).
- No workarounds — implement the real fix. Document the *why* in code if a
  workaround is unavoidable.
- Verify before claiming a fix shipped. Test with VoiceOver on for any
  accessibility-related fix.

## Git

- Commit after each completed phase. Clear messages describing what changed,
  not how.
- Never amend commits; create new ones.
- Don't commit unless the user explicitly asks.
- Don't commit files that likely contain secrets (`.env`, credentials).

<!-- gitnexus:start -->
# GitNexus — Code Intelligence

This project is indexed by GitNexus as **iris-agent**. Use the GitNexus MCP
tools to understand code, assess impact, and navigate safely.

> If any GitNexus tool warns the index is stale, run `npx gitnexus analyze`
> in terminal first.

## Always do

- **MUST run impact analysis before editing any symbol.** Before modifying
  a function / class / method, run `gitnexus_impact({target: "symbolName", direction: "upstream"})`
  and report the blast radius (direct callers, affected processes, risk
  level) to the user.
- **MUST run `gitnexus_detect_changes()` before committing** to verify
  changes only affect expected symbols and execution flows.
- **MUST warn the user** if impact analysis returns HIGH or CRITICAL risk
  before proceeding with edits.
- When exploring unfamiliar code, use `gitnexus_query({query: "concept"})`
  to find execution flows instead of grepping. It returns process-grouped
  results ranked by relevance.
- For full context on a specific symbol — callers, callees, which execution
  flows it participates in — use `gitnexus_context({name: "symbolName"})`.

## Never do

- NEVER edit a function / class / method without first running
  `gitnexus_impact` on it.
- NEVER ignore HIGH or CRITICAL risk warnings.
- NEVER rename symbols with find-and-replace — use `gitnexus_rename` which
  understands the call graph.
- NEVER commit without running `gitnexus_detect_changes()` to check
  affected scope.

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
