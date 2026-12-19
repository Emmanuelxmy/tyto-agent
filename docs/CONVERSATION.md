# Tyto as a conversation

Written on `feat/conversational-assistant`; part of build 31.

## The decision everything follows from

Tyto promises, in its privacy policy and its Google verification, that email
never leaves the phone. So:

- **The phone understands email.** `src/gmail/digest.ts` picks out sentences that
  ask, request, change a plan or give a date. It only quotes; it never rewrites.
- **Claude understands the person.** It gets their words and a generic note
  ("an email is open"), as before.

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

Claude Haiku 5.5 at $0.10 per million input tokens and $0.50 output. Assumes no
cache hits, tokens estimated from prompt length, and 100–250 output tokens per
request including thinking. Double the figures if thinking runs longer.

| Request | Input | Output | Cost |
|---|---|---|---|
| Understand a sentence | 1,700 | 150 | $0.00025 |
| Draft | 800 | 200 | $0.00018 |
| Change a draft | 1,050 | 250 | $0.00023 |
| Judge an unclear answer to a draft | 600 | 100 | $0.00011 |

| Person | A day | A month |
|---|---|---|
| Light | 2 sentences, 1 draft, half a change | about $0.02 |
| Average | 8 sentences, 4 drafts, 3 changes, 1 unclear | about $0.10 |
| Heavy | 40 sentences, 20 drafts, 20 changes, 5 unclear | about $0.56 |
| At the 400-a-day cap | all sentences | about $3 |

Briefings, main points, dates, "go back", clarifying and pacing use no AI. "Tell
him…" and plain edits ("make it shorter") now take one request instead of two. A
briefing downloads up to 8 emails from Gmail instead of 5 headers.

No reason to change model yet. Run the live checks first; if one fails, fix the
prompt before considering a dearer model.

## Merged into build 31

This work is combined with the pausing and send safeguards on `release/build-31`.
Where the two differed, the safer one won:

- **Sending** needs "send", "send it" or "send now" straight after a readback that
  was heard to the end. The AI can never send. A draft that was set aside,
  cancelled, put back or redirected is read out again first.
- **Stopping** is a real pause: voice and microphone off. Reading position comes
  from `onSpoken`, not from `interrupted()`. "Keep going" continues straight-through
  reading after a question, but not after a pause.
- **Marked read** only once an email has been heard to the end.

## Test on the iPhone

See `docs/IPHONE_TEST.md`.
