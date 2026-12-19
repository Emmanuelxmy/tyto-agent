# Build 31: handoff for the build agent

Everything for build 31 is on one branch, `release/build-31`, in
`/Users/emmanuelmaclaren-yansouni/Tyto-release31`. Build from there. Do not build
from `~/Desktop/Tyto` (out of date), `Tyto-send-safety` or `Tyto-conversation`
(each has only part of it).

Emmanuel decides when anything is uploaded, pushed or deployed. Get a clear yes
for each before doing it.

## What is in it

- Interface and send safeguards: the source tree of `d1b6645`.
- Pausing, pacing, VoiceOver volume, kept drafts, free mode: `a9fa3e8`.
- Conversation, briefings and drafting together: `b696fd3`.
- Free launch from `relaunch`: `c814a31`. The purchase library is removed.

Built on top of `b696fd3`, so its history is already on GitHub. `d1b6645` and `a9fa3e8` are
included as content, not as parent commits. See `docs/CONVERSATION.md` for how
overlaps were settled.

## Before building

1. `git status` is clean and `git branch --show-current` says `release/build-31`.
2. `npm ci && npm run check`. Expect 552 tests in 43 suites, all passing.
3. `npx eas-cli env:list --environment production`: `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`
   is there, and `EXPO_PUBLIC_PAYWALL` is missing or not `on`. Tyto is free.
4. `npx eas-cli build:version:get -p ios`: expect 30. The production profile adds
   one, and EAS ignores `buildNumber` in `app.json`.

## Build

Without uploading to Apple:

    npx eas-cli build -p ios --profile production

Submit to TestFlight only after Emmanuel says so:

    npx eas-cli submit -p ios --latest

This needs a new build, not an over-the-air update: a native library was removed
and `runtimeVersion` is now `1.2.0`, so updates from this branch can't reach
people on build 30.

## Server

Deploy `server/` before testers get the build, with Emmanuel's yes. The app works
with the server that is live now, but unusual phrasings, "I don't know his phone
number", the better backup model and the new website text need this one. The old
app keeps working with the new server. Steps are in the README under Ship.
Afterwards `/api/health` must show `"ok": true` and a `smartModel`.

Optional first, costs under a cent: in `server/`, `npm run eval -- --live`.

## Not proved yet

It has not run on an iPhone or in a simulator. VoiceOver, volume, calls and the
microphone can only be judged on a real phone: `docs/IPHONE_TEST.md`, ★ steps first.
Don't attach subscriptions to this version in App Store Connect.
