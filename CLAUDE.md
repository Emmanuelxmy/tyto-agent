# Tyto

Voice-only Gmail app for blind and low-vision people. Read `README.md` first:
it covers layout, commands, configuration, and how to ship.

## Principles

- **It has to just work.** The owner revived this after burning out on a
  bigger, more commercial version. Prefer fixing and simplifying over adding
  features. No analytics, marketing pages, or account systems. The one
  commercial piece is an annual App Store subscription (`src/billing/`); if
  the store misbehaves, let the user in rather than lock them out.
- **Never send without an explicit "send".** Send words are a closed
  list in `src/brain/sendWords.ts`: every word must be on it, and one that isn't
  means no send. The AI may suggest "send" but the user's own
  words must contain an affirmative.
- **Everything must finish.** Every utterance, recognition, and network call
  resolves (callbacks, polling, or timeouts) — a frozen voice app is unusable
  for someone who can't see the screen.
- **No VoiceOver-specific code.** The screen is one button; `onPress` works
  the same with or without VoiceOver.
- **JS-only changes ship as OTA updates.** Don't add a native module unless
  necessary — it forces a new App Store build and breaks OTA compatibility for
  installed versions.

## Working here

- `npm run check` (typecheck + Jest) must pass. Logic lives in plain
  TypeScript classes with injected dependencies; test with the fakes in
  `src/brain/__tests__/fakes.ts`.
- The server (`server/`) has its own `npm install` and `npx tsc -p .`.
- Storage keys in `src/lib/secure.ts` match older builds so existing testers
  stay signed in — don't rename them.
- Don't commit unless asked. Never commit `.env` files.
