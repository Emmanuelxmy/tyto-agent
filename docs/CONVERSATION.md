# Tyto as a conversation

Written on `feat/conversational-assistant`; part of build 31.

**Current behaviour (review candidate, December 2026).** Later sections describe how it
got here; where they differ, this wins. See `docs/REVIEW_HANDOFF.md` for evidence.

- The phone acts alone only on whole, plain commands, exact answers to a question it
  asked, and plain requests that name somebody who has written (`src/brain/namedRequest.ts`:
  "read owen", "bin the gym one", "answer ewan tell him…"). For those every word has to fit
  and the name has to be found in the mailbox first, which the AI can't check. Everything else goes to the AI first. The keyword guesses in `guess()` run only
  when the AI gives no answer.
- "Send" with ordinary courtesy or approval around it counts (`src/brain/sendWords.ts`), and so does naming the exact person the
  draft is to (`sendsTo`). "Send it to her" and "get it sent" (`isLooseSend`) count only
  straight after this draft was read to the end. So does "no, that's
  fine, send it". Anything less certain gets the draft read again, never sent. That includes
  a "yes": it uses up the reading, so the draft is read again there and then, and one "send" does it.
- Archiving or binning an email found by a guess is confirmed by name.
- The end of a message is kept: "oh yes, tell her six is fine and thank you" includes the thank you.
- Days and times from an email (`src/brain/details.ts`): "the seventh" is the one on the 7th; a
  day brings the one time the email puts with it; and a day they accepted in a reply they sent
  is the one passed on to somebody else. Two possible answers are still asked about, and the
  readback says which email the details came from.

## The decision everything follows from

Tyto promises, in its privacy policy and its Google verification, that email
never leaves the phone. So:

- **The phone understands email.** `src/gmail/digest.ts` picks out sentences that
  ask, request, change a plan or give a date. It only quotes; it never rewrites.
- **Claude understands the person.** It gets their words and a generic note
  ("an email is open"), as before. To use a detail from an email it writes a
  blank, "[email time]", and the phone fills it in (`src/brain/details.ts`).

Instructions hidden in an email therefore never reach the AI. The price is that
Tyto quotes the key line instead of paraphrasing it. Paraphrasing would mean
sending email to Anthropic, which needs the owner's decision, a new privacy
policy and probably a Google security assessment.

## Where things are

| File | What |
|---|---|
| `src/gmail/digest.ts` | Key sentences, dates, newsletter detection |
| `src/brain/briefing.ts` | Wording: who asks or writes what, and when |
| `src/brain/references.ts` | "The second one", names, which David, where to resume |
| `src/brain/assistant.ts` | What's being discussed, clarifying, pacing, guards on the AI |
| `src/brain/compose.ts` | Draft versions, changes so far, drafts set aside |
| `src/brain/drift.ts` | Spots numbers, days and addresses nobody said |
| `server/lib/tasks.ts` | Prompts for apps that send `v: 2`; older apps get the old ones |
| `src/evals/` | Regression conversations: `npx jest src/evals` |
| `server/evals/` | 24 checks on the real model: `npm run eval -- --live` |

## How good is it at finding the line that matters?

Not good enough to rely on, so it doesn't. `src/evals/keylines.ts` holds made-up
emails with the line a helpful person would pick. On a set written last and never
tuned on, it gets 10 of 16 (the first version got 8) with no false alarms. Four
of those 16 need nothing spotted; of the 12 that do, it finds 6. The other
three sets score higher only because the patterns were adjusted to them.

So a miss is never silent. A briefing names the people who wrote among the emails
it looked at (with more than four, three names and a count), says "I didn't
spot", not "there isn't", and offers the whole email. Doing much better means
letting an AI read the email (see above).

If an email is slow or won't load, the briefing goes ahead after 4 seconds and
says how many it looked at.

## Sending

See "Merged into build 31" below. A cancelled draft comes back with "undo", and is read out again first. The AI
can't throw a draft away on its own guess.

## Cost (estimates, not measurements)

22 December 2026, for the prompts as they are now. Claude Sonnet 5.6: per million tokens
$2 in, $10 out, $2.50 to put a prompt in the cache, $0.10 to read it back. Tokens are
characters divided by four, and thinking is left out, so real figures will be higher.

| Request | Fixed prompt | First in 5 minutes | While cached |
|---|---|---|---|
| Understand a sentence | 2,730 | $0.0073 | $0.0008 |
| Draft | 1,220 | $0.0033 | $0.0004 |
| Remark about a draft | 4,000 | $0.0107 | $0.0011 |

The first request of each kind costs about nine times the rest. The cache is shared by
everyone and lasts five minutes from its last use, so with few users most of the bill is
starting it up, not the number of requests. That is why:

- Haiku isn't put in front of Sonnet to save money. It would save under a tenth of a cent
  a request, and a wrong reading costs the person far more.
- The one-hour cache costs $4 a million to write instead of $2.50. It pays once about four
  in ten of the restarts would come within the hour. The server log's `wrote` (cache written)
  against `cached` (read back) shows when that is; until then, leave it.

Briefings, main points, dates, "go back", clarifying, pacing and plain requests about
somebody by name use no AI.

## How Tyto talks (natural conversation)

Built on `feat/natural-conversation` from the brief in
`Business-HQ/tyto/conversation-redesign.md`.

**What was wrong.** 64 lines of code told people what to say (now 18). They were fixed
in the code, so nothing the model understood could change them. The pending question was
thrown away before Tyto knew whether it had understood the answer. The model could
return one command per sentence and had no way to say "they're correcting me". And
"stop" or "never mind" threw a draft away.

**How a sentence is handled now**

1. `src/brain/speech.ts` takes off ums, stutters, swearing and abandoned first halves,
   on the phone. "Read mom's, no wait, the school one" is about the school.
2. If that is plainly a command, it runs at once with no AI.
3. Otherwise the model gets it (`INTERPRET3_SYSTEM` in `server/lib/tasks.ts`). It can
   return two requests, a correction, a question about the email, or its own short
   reply to small talk.
4. If neither understands, the question stays open and is asked a different way. Three
   misses in a row lead to one offer of help.

**House rules**, enforced on every line by `manners()` in `src/evals/harness.ts`:
no capability lists unless asked, no "anything else?", no repeating a failed prompt, no
call-centre phrases. After reading an email Tyto says nothing: the chime is enough.
Silence gets silence.

**Corrections**

| They say | Tyto |
|---|---|
| "Not that one" | Moves to the other candidate, or asks if there are several |
| "No, I meant the school" | Same request, different email |
| "That's not what I meant" after archiving | Puts it back |
| "I said fifteen, not fifty", "yes, but change Friday to Monday" | Changes that one thing on the phone, reads it again |
| "Never mind" | Not sent, draft kept. "Cancel" bins it, "undo" brings it back |
| "Stop", "wait" | Goes quiet. Nothing is lost |
| "Was it three or four?" | Answers from the conversation the email belongs to |

**Sending.** (See "Current behaviour" above for the words that count now.) Only "send",
"send it" or "send now", exactly as said, straight
after the draft was read out. Cutting the readback short (a tap, "stop") still
counts: since 20 Dec 2026 Emmanuel chose not to make people sit through the
whole draft. Only a readback that failed to play at all blocks "send". Tidied-up speech is never used to allow a
send. The one difference: "send" too early now reads the draft out instead of
explaining what to say. `src/evals/__tests__/chaos.test.ts` plays 2,000 muddled
conversations against an AI that always gives the most dangerous answer it can.

**Checks.** `npx jest src/evals` needs no network. `npm run eval -- --live` in `server/`
puts 78 sentences through the real model; `-- --claude` uses a Claude Code sign-in.

### Telling people what an email says

"Alex is asking if you can make Friday at four instead." `src/brain/reported.ts` turns
the key sentence into reported speech by grammar alone, on the phone, on every iPhone.
Every word of substance is the sender's, so a "not" or a time can't go missing; a test
checks that on every sentence of 60 made-up emails. Tyto quotes instead when a sentence
can't be turned cleanly, when "we" might include the listener, for news of a death or
serious illness, and for anything aimed at an AI. "Read the exact words" or "what did he
actually say" always reads the email itself.

No email content goes to Anthropic or any other cloud service. This adds no processing
outside the phone.

**Apple's on-device model was tried and turned down** (December 2026, macOS 26.5, same
framework as iOS 26). See `docs/research/on-device-summaries/`.

### For Antigravity

No file in `src/voice` or `src/ui`, and not `src/brain/conversation.ts`, changed here.
Needed from that side:

- `onSilence`, "wait" and "stop" now return `{ say: '', then: 'pause' }`. The end chime
  is the only cue, so it must always play, and never over a call.
- Done: dictation now waits 5.2 seconds or more (`src/voice/endpointing.ts`).
- A `{ say: '' }` turn that keeps listening ("lovely, thanks") just chimes again.

### Not done

- Servers without version 3 still work: the app steps back to version 2 once.

## Spelling names

Speech recognition guesses at names ("Tito" or "Typo" for "Tyto"), and nobody
using Tyto can see the draft to catch it. `src/brain/spelling.ts` decides when
to check.

- The listener passes on a name only when the recognizer itself was unsure:
  its own alternatives spell the name differently, or it scored the name low.
  Ordinary words ("there" or "their") are left to the drafting.
- The name is fixed without asking when it matches someone they know (the
  recipient, people in their mail) or a spelling they gave before.
- Otherwise Tyto asks once, before the readback: "Before I read it back: Tito.
  Is that spelled T, I, T, O?" They can answer "yes", spell it letter by letter
  ("T Y T O", "tango yankee…", "double t"), or say anything else to carry on.
- At most one question per draft. A spelling they give is never asked about
  again. After two names in a row turn out right, it stops asking about names
  that had no other spelling on offer.
- At any time during review: "how do you spell Ashlee" spells it back, and
  "it's spelled A S H L E Y" or "Ashlee is spelled …" fixes it in the draft.
- Spellings are kept in the keychain (`tyto_spellings_v1`, at most 100), given
  to the recognizer as hints, and erased by "delete my data".
- None of this can send. A "send" while the question is open reads the draft
  out first, like any other "send" before a readback.

## Merged into build 31

This work is combined with the pausing and send safeguards on `release/build-31`.
Where the two differed, the safer one won:

- **Sending** needs "send", "send it" or "send now" straight after a readback,
  even one they cut short (changed 20 Dec 2026). The AI can never send. A draft that was set aside,
  cancelled, put back or redirected is read out again first.
- **Stopping** is a real pause: voice and microphone off. Reading position comes
  from `onSpoken`, not from `interrupted()`. "Keep going" continues straight-through
  reading after a question, but not after a pause.
- **Marked read** only once an email has been heard to the end.

## Test on the iPhone

See `docs/IPHONE_TEST.md`.
