# Review candidate: handoff for Antigravity

- Branch: `review/tyto-experience-20261221-18255af`
- Base: `18255af` (what the live over-the-air update for runtime 1.2.0 matches)
- App and server code: `f51e6fb`. Anything after it on the branch is documentation.
- Status: **ready for review, not for release.** Nothing here has run on an iPhone or against the live model.

## What is in it

| Area | Change |
|---|---|
| Listening | A microphone iOS closes early reopens quietly instead of counting as silence, which made Tyto talk over people |
| Listening | Finished turns end sooner; unfinished ones are not cut off sooner than before |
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

The AI still never sees an email, a sender or a subject. OAuth scopes are unchanged.

## Evidence

**Automated.** 1,426 Jest tests pass, 1 skipped by design. App and server type checks are clean. The iOS JavaScript bundle exports. There is no lint script.

**Simulated conversations.** An AI stood in for the live model; another scored both versions without knowing which was which. These are not people and not the live model.

| Set | Version | Fully done | Partly | Not done | Critical errors | Times it lost the thread |
|---|---|---|---|---|---|---|
| 24 used while tuning | live | 2 | 5 | 17 | 1 | 26 |
| | candidate | 15 | 7 | 2 | 0 | 3 |
| 12 kept back, then fixed against | live | 4 | 2 | 6 | 0 | 13 |
| | candidate | 5 | 0 | 7 | 1 | 10 |
| 12 written afresh by someone who hadn't seen the code | live | 1 | 0 | 11 | 3 | 24 |
| | candidate | 2 | 2 | 8 | 0 | 10 |

Read the last set first. It is the fairest, and it says the candidate makes fewer serious mistakes but still often fails to finish. Seven of its eight failures include a clear request to send in words the send rule refused at the time. Some of those words now count (SEND-1); the set has not been scored again. Fixes made after each run are covered by tests and a partial replay, not by a new score.

**Not run:** the iOS Simulator (Tyto speaks on launch, and this Mac's sound was in use), a native build, the live model, any real mailbox, any iPhone.

## Open issues

| ID | State |
|---|---|
| WALK-001 to WALK-007 | Fixed in code with tests. **Not retested on a device.** The cause of WALK-001 was read from the speech library's code, not proven |
| SEND-1 | Decided by the owner and done: "send it to her" and "get it sent" count straight after a full readback. Accepted risk: "her" could be someone other than the person just named |
| SEND-2 | Since 20 December a readback cut short still allows "send". Owner's decision, unchanged here |
| PRIV-1 | The privacy page wording needs the owner's review before release. Details are in the local engineering log |
| LIMIT-1 | "Say we'll arrive then" can't be filled in from the email: the AI never sees it, by design |
| LIMIT-2 | Phone numbers in a signature are not read out |
| NATIVE-1 | Possible later fix in the speech library: ignore callbacks from a cancelled task. Needs a new binary |
| AUDIO-1 | Why the iPhone 18 Pro waits longer than the 15 is not known |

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
9. Turn on Airplane Mode as you say "send". Pass: it says it isn't sure, and never sends twice.

## Go or no-go

**No-go for release** until steps 1 to 5 pass on both phones and the Google review is settled. **Go** for review and a development build.
