# Review candidate: handoff for Antigravity

- Branch: `review/tyto-experience-20261221-18255af`
- Base: `18255af` (what the live over-the-air update for runtime 1.2.0 matches)
- App and server code: `6477f10`. Anything after it on the branch is documentation.
- Status: **ready for review, not for release.** Nothing here has run on an iPhone or against the live model.

## What is in it

| Area | Change |
|---|---|
| Listening | A microphone iOS closes early reopens quietly instead of counting as silence, which made Tyto talk over people |
| Listening | Finished turns end sooner. A sentence that sounds finished but ends in a small word ("archive that", "who's it from") waits 3 seconds, not 5.2. Dictation keeps its long pauses |
| Listening | If a voice was heard but iOS gave no words, Tyto asks iOS for them after 3.5 seconds of quiet, at most twice a turn. Before, it could wait 7 to 20 seconds, or until a double-tap |
| Listening | The tone waits until sound is arriving from the microphone, not for iOS's "started". If iOS never reports sound levels, it plays after a second anyway |
| Understanding | The phone acts alone only on whole, plain commands. Everything else goes to the AI first; the old keyword guesses run only if it gives no answer |
| Right email | Filing needs a plain match to the name given. A guess, an offer or "the other one" is confirmed by name |
| Right person | A name said to get attention is honoured; "him" after a detour is asked about when it could be two people |
| Memory | Detours keep the draft; words dictated before "whose email?" are kept; a trash question survives a pause but needs a new yes |
| Drafts | "Him" and "her" become "you" when they mean the reader; a subject said first is used as the subject |
| Sending | Naming the exact recipient ("send the one to Ewan") counts. So do "send it to her" and "get it sent", but only straight after the whole draft was read out. Other near misses ("fire it off") read the draft again at once, so one "send" is then enough |
| Pace | "Send it, or change it?" is asked once a draft, not after every edit. Opening Tyto wakes the server with a request that carries no words. The time saved has **not been measured** |
| Settings | A Settings screen, and the same changes by voice: voice, speed, how much is read, account, privacy, help |
| First use | One line on what Tyto does, one thing to say, and how to interrupt, taught once |
| Safety | Yes erases, bins or signs out only straight after that question |

**Details from an email in a draft.** "Tell her that time works" now makes the AI write a blank, "[email time]". The phone fills it in, says whose email it came from, and blanks it out again before the draft goes back to the AI. Two possible times means it asks which, unless they said "the later one" or "the second day". A draft can't be sent while Tyto is still asking about a gap.

**Hints are built but switched off** (`EXPO_PUBLIC_EMAIL_HINTS`, see PRIV-3).

The AI still never sees an email, a sender or a subject. OAuth scopes are unchanged.

## Evidence

**Automated.** 1,555 Jest tests pass, 1 skipped by design. App and server type checks are clean. The iOS JavaScript bundle exports. There is no lint script.

**Simulated conversations.** An AI stood in for the live model; another scored both versions without knowing which was which. These are not people and not the live model.

| Set | Version | Fully done | Partly | Not done | Critical errors | Times it lost the thread |
|---|---|---|---|---|---|---|
| 24 used while tuning | live | 2 | 5 | 17 | 1 | 26 |
| | candidate | 15 | 7 | 2 | 0 | 3 |
| 12 kept back, then fixed against | live | 4 | 2 | 6 | 0 | 13 |
| | candidate | 5 | 0 | 7 | 1 | 10 |
| 12 written afresh by someone who hadn't seen the code | live | 1 | 0 | 11 | 3 | 24 |
| | candidate | 2 | 2 | 8 | 0 | 10 |

**Ten more, written on 21 December by someone who hadn't seen the code**, seven of them using a detail from an email without saying it. Here Claude both stood in for the live model and judged the result, so trust it less than the table.

| | First run | After fixing what it found |
|---|---|---|
| Fully done | 0 | 1 |
| Emails sent with wrong words in them | 1 | 0 |
| Drafts to the wrong person | 2 | 0 |

"After" is not a fair score: the fixes were made against these same ten. Four more ended with a correct draft that needed one more plain "send" ("beauty, send it" and "yes, go on" don't count). In most of the rest Tyto asked a fair question that the fixed script couldn't answer.

Known gaps from that run: "tell them what she told me" can't draw on a different email from the one being answered. "Her" is only questioned when the open email is from someone they called "the guy" or similar.

In the first table, read the last set first. It is the fairest, and it says the candidate makes fewer serious mistakes but still often fails to finish. Seven of its eight failures include a clear request to send in words the send rule refused at the time. Some of those words now count (SEND-1); the set has not been scored again. Fixes made after each run are covered by tests and a partial replay, not by a new score.

**Not run:** the iOS Simulator (Tyto speaks on launch, and this Mac's sound was in use), a native build, the live model, any real mailbox, any iPhone.

## Open issues

| ID | State |
|---|---|
| WALK-001 to WALK-007 | Fixed in code with tests. **Not retested on a device.** The cause of WALK-001 was read from the speech library's code, not proven |
| SEND-1 | Decided by the owner and done: "send it to her" and "get it sent" count straight after a full readback. Accepted risk: "her" could be someone other than the person just named |
| SEND-2 | Since 20 December a readback cut short still allows "send". Owner's decision, unchanged here |
| PRIV-1 | The privacy page wording needs the owner's review before release. Details are in the local engineering log |
| PRIV-3 | Hints would tell the AI roughly what an email is like ("it mentions one time"), in fixed words only. The owner has said a hint may leave the phone. They stay off because they are worked out from Gmail data, while the README's case to Google for no paid security assessment is that Gmail data never leaves the phone. Before turning them on: settle the Google review, check its answers, and update the privacy page and the spoken privacy summary |
| LISTEN-1 | A tester on the 18 Pro, then the 15, waits too long after speaking, and a double-tap ends it. Two causes found in code and fixed with tests (see Listening). **Not confirmed on a phone** |
| LISTEN-2 | The same tester has to wait about a second after the tone. iOS says it has started before any sound arrives; the tone now waits for sound. The cause is read from the speech library's code, **not confirmed on a phone** |
| LIMIT-1 | Solved by the blanks above, for times, days, amounts, places, numbers, links and short quoted words |
| LIMIT-2 | Phone numbers in a signature are not read out |
| NATIVE-1 | Possible later fix in the speech library: ignore callbacks from a cancelled task. Needs a new binary |
| AUDIO-1 | The long wait was first seen on the 18 Pro only. It is now reported on the 15 too, so it may not depend on the phone |

## What it needs

- **Server:** yes, deploy first. Older apps keep working with it.
- **App:** JavaScript only, so an over-the-air update. `app.json`, `package.json` and the lock file are the same as the base, runtime 1.2.0.
- **New binary:** no.
- An app newer than its server steps down one protocol version at a time, but understands less.

## Order

1. **Keep Build 33 (`847e714`) as the Google verification reference.** Publish nothing to its channel until that review is settled, or use a separate channel.
2. Pass the iPhone test below on a development build.
3. Deploy the server. Check that the current live app still understands, drafts and revises.
4. Publish the update to testers, then wider.

**Roll back** the app by republishing the update that matches `18255af`, then the server by promoting its previous deployment. In that order. Saved drafts and settings use the same keys, plus one new one (`tyto_intro_v1`) that older versions ignore.

## iPhone test

Use a mailbox made for testing. Do it on the 15 and the 18 Pro, with VoiceOver off, then on.

1. Set up from scratch. Within 30 seconds of "You're all set", get a useful answer with no help.
2. Twenty turns, speaking straight after the tone. Pass: Tyto never says "Take your time" over you, and no first word is lost.
3. Find the email from Friday. Mark it as read. Bin one, answering "yes please" straight after the tone.
4. Reply to someone, ask what they said, change one detail, go Home, force quit, come back, finish and send.
5. With two emails open in turn, say "archive the other one". Pass: it names the email and waits for a yes.
6. Say "reply to", pause three seconds, then the name. Dictate with a four-second pause in the middle.
7. Open Settings by voice and by touch. Change voice and speed. Check at the largest text size.
8. After a full readback say "send it to her". Pass: it sends. Then cut a readback short and say it again. Pass: it reads the draft again instead.
9. Say one-word answers ("yes", "next") and "archive that", ten times each, in a quiet room and with a fan or TV on. Never double-tap. Pass: Tyto answers by itself every time, within about 5 seconds.
10. Speak the instant the tone starts, twenty times. Pass: no first word is lost.
11. Open an email that offers a time and say "tell them that time's fine". Pass: the readback has the right time and says whose email it is from. Repeat with an email offering two times. Pass: it asks which.
12. Turn on Airplane Mode as you say "send". Pass: it says it isn't sure, and never sends twice.

## Go or no-go

**No-go for release** until steps 1 to 5 pass on both phones and the Google review is settled. **Go** for review and a development build.
