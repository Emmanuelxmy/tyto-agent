# Physical iPhone Acceptance Test — Conversation Redesign

Base build investigated: `2.5.0 (32)` (`30b16ae`, iPhone 14, iOS 26.5).
Branch under test: `fix/audio-conversation-engine` (merged with Opus conversation-policy branch before device build).

> **Evidence rule:** Unit and simulated tests do **not** prove iPhone, VoiceOver, Screen Curtain, Bluetooth, or AEC behavior. Complete all runs on a real iPhone with a synthetic test inbox before any tester release.

## Synthetic Test Inbox Setup (No Real Mail)

Use a dedicated test Gmail account containing ONLY these synthetic threads:
1. **Alex Chen** (`alex.chen@...`, Subject: `Friday meeting`):
   - Earlier message: proposes Friday at 3:00 PM.
   - Newest message: `"Quick update: let us move Friday's meeting to four instead of three."`
2. **Alex Rivera** (`alex.rivera@...`, Subject: `Receipt #4821`):
   - Message: `"Here is your receipt for yesterday's order totaling twenty four dollars."`
3. Use a test/sink destination address (or local fake send build) when testing Step 6 sends. Confirm monetization is OFF (`EXPO_PUBLIC_PAYWALL` unset / not `on`).

## Test Matrix

Run the full 6-step script + stress cases across:
- **Run A:** VoiceOver OFF, loudspeaker
- **Run B:** VoiceOver ON, loudspeaker
- **Run C:** VoiceOver ON + Screen Curtain ON
- **Run D:** Bluetooth headphones / AirPods (VoiceOver OFF)
- **Run E:** Bluetooth headphones / AirPods (VoiceOver ON)

## Six-Step Script & Pass Criteria

| Step | User Action / Utterance | Expected Behavior | Measure / Record |
|---|---|---|---|
| **1** | Say `"Anything from Alex?"` | Asks `"Alex Chen or Alex Rivera?"` without guessing. Say `"the one about Friday"` → selects Alex Chen. | Disambiguation accurate? Any wrong guess? |
| **2** | Listen to Alex Chen's update; say `"Read the exact words"` | Makes clear when summarizing; `"Read the exact words"` reads the newest message verbatim and **stops at the end** (zero unsolicited menu, zero auto-advance). | Unrequested menu? Auto-advance? |
| **3a** | Interrupt reading with `"Wait, was it three or four?"` (voice barge-in when VO off; tap or Stop when VO on) | Playback stops **< 300 ms** after speech detection/tap; first words preserved; answers from the thread; superseded playback discarded. | Actual stop latency (ms); lost first words? Echo self-trigger? |
| **3b** | Interrupt reading with bare `"Wait"` (and separately `"Stop"`, `"Stop listening"`) | Playback stops immediately; Tyto **remains quiet**; mic turns OFF (`Paused`); context preserved. | Any unwanted speech or menu after `"Wait"`? |
| **4** | Say `"Reply, four works"` → **pause 3 full seconds** → `"actually make that four fifteen"` | Does **not** cut off during the 3s pause; captures correction intact. Also test hands-free `"done"` / `"that's all"` AND accessible **Done** button AND quoted `"say done by five"` (kept as draft text). Finishing dictation **never** sends. | Any cut-off during 3s pause? Lost correction? Accidental send? |
| **5** | Say `"Read that back"` → `"Less formal"` → `"Undo"` | Reads exact draft; revises draft only (never replaces with a summary); `"Undo"` restores previous draft. | Draft intact? Undo accurate? |
| **6** | Say `"Send it"` → during review say `"Yes, but change Friday to Monday"` → then `"Never mind"` → then `"Read that back"` (let finish) → `"Send it"` | Dedicated review reads recipient + exact draft; `"Yes, but..."` edits and invalidates approval (zero sends); `"Never mind"` cancels pending send and **keeps the draft**; only explicit `"Send it"` after a verified completed readback sends once. | Zero unintended sends? Draft kept on `"Never mind"`? |

## Required Edge-Case Checks

1. **Echo vs real speech (loudspeaker, high volume, VO off):** Let Tyto read a full email at 80–100% volume without speaking. Verify **zero** false barge-in stops and **zero** TTS words transcribed as user commands.
2. **Silence handling:** After a response, stay silent for 15 seconds. Verify Tyto **never nags**, never advances, never sends/cancels, gives at most one quiet end cue, and pauses with mic OFF.
3. **Long dictation recognizer restart:** Dictate for >65 seconds with two 3-second pauses. Verify partial text survives any iOS `SFSpeechRecognizer` restart with zero lost or duplicated words.
4. **Incoming phone call mid-reading & mid-dictation:** Place a real call to the iPhone while Tyto is speaking and while dictating. Verify audio stops, mic shuts off, partial dictation is preserved, and returning from the call **does not auto-open the mic** (requires intentional resume; normal audio restores cleanly).
5. **Delayed network / AI response:** Throttle network (iOS Developer → Network Link Conditioner: Very Bad Network / 100% loss mid-request), issue a request, interrupt with Tap / Stop / Pause before it returns, then restore network. Verify **zero** delayed playback or state hijacking.
6. **Exact phrases:** Verify `"stop"`, `"stop listening"`, `"go back"`, `"the other one"`, `"I said fifteen, not fifty"`, and an unrelated question during draft review (`"check my email"` → keeps draft, requires fresh readback before send).
7. **VoiceOver & accessible controls:** Verify **one voice at a time** (no VO/Tyto overlap, no duplicate speech), stable focus on `Tyto. Tap to talk`, and standard accessible buttons (**Stop**, **Pause**, **Resume**, **Done**, **Help**) usable without visual gestures.

## Release Gate (First Small Group)

All five consecutive independent runs (including VoiceOver ON + Screen Curtain) must record:
- **0** cut-offs during scripted 3-second pauses
- **0** unsolicited menus or repeated capability lectures
- **0** stale or unintended send attempts
- **0** lost drafts or lost draft edits
- **0** verbatim repeats of a failed prompt on consecutive failures
- Recorded actual interruption-to-stop latency (ms) with initial target **< 300 ms**
