# Tyto Conversation State Machine & Integration Contract

Base build: `2.5.0 (32)` (`30b16ae`, `runtimeVersion: 1.2.0`, monetization disabled).
Branch ownership:
- **Audio / STT / Interruption / State / Integration (`fix/audio-conversation-engine`):** `src/voice/*`, `src/brain/conversation.ts`, `src/brain/types.ts`, `src/session.ts`, `src/ui/MainScreen.tsx`, `src/ui/screenModel.ts`, and integration guards in `src/brain/assistant.ts` & `src/brain/compose.ts`.
- **Conversation Policy / Prompts / Synthetic Evals (Opus separate branch):** `server/lib/tasks.ts`, `src/evals/*`, and phrasing/intent policies.

Contract reviewed via Opus handoff `audio-state-contract-v2` (accepted).

## 1. Conversation States

`ConversationState.phase` preserves `'idle' | 'speaking' | 'listening' | 'thinking'` for visual/renderer compatibility while exposing explicit operational status (`status`: `'ready' | 'speaking' | 'listening' | 'processing' | 'paused'`):

| State | `phase` | `paused` | Mic | Audio Session | Notes |
|---|---|---|---|---|---|
| Ready | `idle` | `false` | OFF | Inactive/released | Waits for intentional start. |
| Speaking | `speaking` | `false` | OFF (or AEC barge-in when safe) | Playback (`spokenAudio`) or Barge-in (`playAndRecord` + voice processing) | Instant stop (<300ms target). Voice barge-in disabled during VoiceOver and during send-confirmation readbacks (`allowVoiceBargeIn: false`). |
| Listening | `listening` | `false` | ON | `playAndRecord` (`defaultToSpeaker`, `allowBluetooth`) | Mode in `command \| decision \| dictation`. Exposes `micReady` and live `partialText` during dictation. |
| Processing | `thinking` | `false` | OFF | Idle | Monotonic `turnId` + `AbortSignal`. Interruptible by Tap/Stop/Pause except when a send RPC is in flight (`task.draft?.stage === 'sending'`). |
| Paused | `idle` | `true` | OFF (guaranteed) | Released (`notifyOthersOnDeactivation: true`) | Selected thread, message, draft, recipient, and pending question preserved (send approval invalidated). Requires intentional resume after pause, call, or backgrounding. |

## 2. Shared Types (`src/brain/types.ts`)

```ts
export interface InputMeta {
  listenId?: number;
  startedAt?: number;
  heardAt?: number;
  stale?: boolean;
  // Redesign contract fields (all optional for backward compatibility):
  turnId?: number;
  epoch?: number;
  signal?: AbortSignal;
  source?: 'voice' | 'tap' | 'control' | 'magicTap';
  mode?: ListenMode;
  endpointReason?: 'silence' | 'explicitDone' | 'button' | 'restartFlush' | 'interrupt';
  interruptedSpeech?: boolean;
  bargeInMs?: number;
  spokenWords?: number;
  echoFiltered?: boolean;
  voiceOverRunning?: boolean;
}

export interface Turn {
  say: string;
  then?: 'listen' | 'end' | 'pause' | 'advance';
  listen?: ListenMode;
  after?: () => void | Promise<void>;
  onSpoken?: (outcome: SpeakOutcome, words?: number) => void;
  // Redesign contract fields:
  quiet?: boolean;              // Speak nothing; emit at most a subtle end cue.
  followUp?: 'listen' | 'brief' | 'none'; // Outside dictation, 'brief' opens one bounded window then pauses silently.
  allowVoiceBargeIn?: boolean;  // False for send-confirmation readbacks and sensitive prompts.
  dedupeKey?: string;           // Suppresses duplicate VoiceOver/TTS cues.
}
```

## 3. State Transition Rules

1. **Epoch & Turn Guard:** Every session increments `epoch`; every user turn increments `turnId` with its own `AbortController`. Any native event, TTS callback, or delayed async model/mail response whose `epoch` or `turnId` is superseded is discarded before mutating state.
2. **Unified Stop/Pause Semantics:** Spoken bare `"stop"`, `"wait"`, `"pause"`, `"stop listening"`, `"hold on"`, the accessible **Pause / Stop** button, and VoiceOver Magic Tap all do the exact same thing: stop playback immediately (<300ms), close the mic, release audio, remain quiet, and enter `paused` with context preserved.
3. **First-Word Preservation on Interruption:**
   - **Hands-free voice barge-in** (when enabled, VoiceOver off, and `allowVoiceBargeIn !== false`): runs with hardware voice processing + software `EchoTracker`. Pure TTS echo is ignored; real speech stops TTS immediately and promotes the live recognizer session straight into `listening` with echoed prefix words stripped and zero mic restart.
   - **Tap / Interrupt during speech:** stops TTS immediately and skips the listen-chime delay (haptic cue only) so the mic opens immediately.
4. **Silence, Pauses, and Dictation:**
   - Endpointing combines transcript updates and live mic energy (`volumechange`). Active speech energy prevents premature cut-off during ASR lag.
   - `command` / `decision` base pause `1800ms` (`1200ms` after a complete short command such as "next"), extending to `4200ms` on dictation-starting phrases (`"reply, ..."`) or `5200ms` on trailing hesitations/conjunctions (`"actually"`, `"and"`, `"but"`, `"um"`).
   - `dictation` pause `5200ms` (`6500ms` after continuation words), transparent native recognizer restart across iOS task resets / 60s limits keeping accumulated text without duplication, explicit hands-free completion (`"done"`, `"that's all"`) only after a pause and never when quoted in draft text, plus accessible **Done** button. Finishing dictation enters review and never authorizes sending.
   - First silence while dictating: Tyto says nothing. The microphone reopens with its tone, so its voice never covers the next words.
   - Outside dictation: at most one brief listening window (`followUp: 'brief'`), then silent pause with one subtle end cue. Never nag on silence. A quiet gap never means yes, cancel, next, or send.
5. **Send Safeguards:**
   - Explicit send confirmation applies only to the exact reviewed recipient and draft revision (`completedReadback` with verified `'done'` TTS outcome).
   - Any edit (including `"Yes, but change Friday to Monday"`), interruption, pause, call, or ambiguous input invalidates send approval and requires fresh readback.
   - `"Never mind"` during send review cancels pending send intent and keeps the draft; explicit `"discard"` / `"throw it away"` discards it with `"undo"` recovery.
   - A reply to everyone names each person copied (the first five and a count when there are more than six), and "send" counts only once those names have been spoken. Adding or removing people is an edit.
   - In a longer draft, an edit that touched one sentence says that sentence first. The full readback still follows and is still what "send" depends on.
   - Success is reported only on confirmed server acceptance.
6. **Filing email:**
   - Several at once (archive, read, unread, star) are always named and need a plain yes. With no numbers or sender given, only the ones already read out are included. The trash stays one at a time.
   - An email picked by number says whose it was. One not yet read out is asked about before archiving.
   - "Undo" reverses the last change, whichever kind it was.
7. **VoiceOver & Accessible Controls:**
   - One voice at a time: wait for active VoiceOver speech before TTS or mic activation; suppress duplicate announcements.
   - Stable primary focus target (`Tyto. Tap to talk`) plus standard accessible buttons for **Pause / Resume** (and **Stop** while speaking), **Done** (while listening), and **Help** (always accessible).
8. **Privacy & Diagnostics:**
   - Telemetry logs only timestamps, state transitions, error categories, latency ms, and synthetic case IDs — never mailbox text, private transcripts, or audio.
