# Build 31 UI: integration plan

Written before any shared file was changed, as the brief asks. The source of
truth for send decisions stays in `compose.ts` and `assistant.ts`. The UI only
reads typed state and never sends.

## New files (UI-owned)

| File | Role |
|---|---|
| `src/brain/view.ts` | Types only: `TaskView` (what the user is working on) and `SendEvent` (what Gmail did). |
| `src/brain/sendSignal.ts` | The one owner of send cues. Takes events from the assistant and keeps the latest one per account and attempt. Ignores stale or repeated events. Fires the success haptic once and the attention haptic once. Never plays success again after a remount. |
| `src/ui/screenModel.ts` | Pure function from (phase, mic ready, task, send event, VoiceOver, time pending) to the words on screen. Everything the user reads comes from here, and all of it is tested. |
| `src/ui/MainScreen.tsx` | Passive text, one full-screen control, a receipt field and an explicit recovery view. |
| `src/ui/Recovery.tsx` | Two native buttons (Check sent, Read draft) and a footer. Only appears when the user asks for it. |
| `src/ui/dust/send.ts` | The send choreography as a pure state machine (gather, bead, hold, release, ripple, ink, settle). It drives renderer uniforms, so it can be tested without GL. |

## Shared files: additive hooks only

| File | Change | Why |
|---|---|---|
| `brain/types.ts` | none | – |
| `brain/compose.ts` | add `view()` getter (step, recipient, address, subject, body, reviewed, duplicate risk) | lets the UI show "Ready to send" only after a completed readback, using compose's own flag rather than a copy |
| `brain/assistant.ts` | optional `onSendEvent` dependency, emitted at the existing accept, reject and unknown branches of `send()`. Add a `view()` getter. | the same acceptance point that already calls `onSendAccepted` |
| `brain/conversation.ts` | state gains `micReady` and `task`. `listen()` gets an optional `onReady`. Adds `perform(cmd)` for the recovery buttons, typed to `'check sent' \| 'read it back'` | tells "waiting for the mic" apart from "recognition ready". The recovery buttons reuse the normal command route. |
| `voice/listener.ts` | call `onReady` on the native `start` event | real readiness, not the chime |
| `voice/cues.ts` | add `attention()` and `sendBegin()`, and stamp `thinking()` time | so a send contact doesn't stack on the thinking tap |
| `session.ts` | wire `onSendEvent` to `sendSignal`, and stop wiring `onSendAccepted` to `cues.success` | one cue owner |

## Not changed

These were outside this pass, so I didn't touch them: Gmail transport, the
authorization rules, the pending-send store, the Sent lookup heuristic, reading
and marking messages read, and AI calls.

## Things I'm not doing, and why

- **No "show options" voice command.** `commands.ts` is being edited by
  another agent, and voice users can already recover with "check sent" and
  "read it back". Options is reached through a labelled control only, and no
  spoken prompt mentions it.
- **The "Review text" full draft view is deferred.** The brief allows this. The
  draft view shows the full body and address and scrolls at large sizes, and
  readback and repeat cover voice users.
