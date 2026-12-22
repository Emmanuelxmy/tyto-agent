# How Tyto uses Claude

## Routing (server/lib/route.ts, server/lib/tasks.ts)

Default `AI_ROUTING=sonnet-first`:

| Task | When | Model | Calls |
|---|---|---|---|
| `interpret` | anything the phone's own rules aren't sure of | Sonnet 5.6, low effort | 1 (Haiku only if Sonnet fails or misses its 8 s deadline) |
| `interpret` | plain commands only (`isPlainCommand` in route.ts: "what's new", "next", "archive this") | Haiku 5.5, low effort | 1; Sonnet takes a second look if Haiku is unsure |
| `draft` v2 | writing an email from what they said | Sonnet 5.6, medium effort | 1, same fallback |
| `review` | anything said about a draft that was read back | Sonnet 5.6, medium effort | 1: decides *and* returns the changed draft, an opinion, a suggested version, or one clarifying question |
| `revise` | plain edits the phone recognizes ("make it shorter") | Sonnet 5.6 | 1, same fallback |
| `confirm` | yes/no reading of a draft remark, older apps only | Sonnet 5.6, low effort | 1, same fallback |
| `draft` (no version) | older apps' copy-editing prompt | Sonnet 5.6, medium effort | 1, same fallback |

Stop, pause, repeat, interrupt, send and the other plain commands never reach
the server: the phone matches them itself, instantly.

Under `sonnet-first`, Haiku is never run alongside Sonnet on the same request
(the legacy `smartWithBackup` did that). If Haiku fails on a plain command,
Sonnet answers instead.

### Deadlines

The phone gives up after 12 s. The server gives a request 10.5 s from its
arrival, including the Google token check (3 s at most). Sonnet gets 8 s,
Haiku 5 s when it goes first and whatever is left when it is the fallback. No
call uses the SDK's own timeout or retry. A refused, cut-off or unreadable
answer counts as a failure, and the model's words are never logged.

### Settings (Vercel environment, no app build)

| Variable | Default | Meaning |
|---|---|---|
| `AI_ROUTING` | `sonnet-first` | `legacy` = old Haiku-first routing |
| `AI_SMART_MODEL` | `claude-sonnet-5-6` | the primary model |
| `AI_FAST_MODEL` | `claude-haiku-5-5` | plain commands and fallback |
| `AI_SMART_EFFORT` | `low` (`medium` under legacy) | Sonnet's effort for understanding |
| `AI_WRITE_EFFORT` | `medium` | Sonnet's effort for draft, review and revise |
| `DAILY_REQUEST_LIMIT` | 400 | per person per day, per server instance; blank or not a number means 400 |

## Talking about a draft

After a draft is read back, whatever they say goes to `review` with the draft,
their first request and every change since (up to 16). It can come back as:

- **revise**: the new draft, read back in full before "send" can count.
- **question**: an honest answer ("Is that too formal?" "A little.").
- **suggest**: one improvement, said in a sentence ending "Want that?". The
  proposed draft waits on the phone; only a plain yes on the very next turn
  applies it. Anything else lets it go. "Send" sends what they heard.
- **clarify**: one question when the request contradicts the draft.
- **elsewhere**: about the email being answered ("what was the original
  time?", "who else was on it?"). The phone answers from that email and
  keeps the draft.
- **remember**: a lasting preference they stated ("I never use exclamation
  marks"), kept in the keychain (`tyto_writing_style_v1`, at most 8, erased
  by "delete my data") and sent with later writing requests, as their words.

The AI can never send: `send` from the model is answered "Not sent yet. Just
say send."

## A question they forgot (on the phone only)

`src/brain/unanswered.ts`. When the email being answered asked two or more
questions, the reply clearly answers one, and exactly one other shares no
words of substance with the reply or anything they said, the first readback
adds "Sarah also asked if you have reviewed the proposal." (retold word for
word, or quoted). Once per draft. "Yes" asks "What would you like to say
about it?" and adds their answer. The question itself never leaves the
phone, so it can only be matched by words, not meaning; it will miss a
question answered in other words, and stays quiet rather than guess.

A smarter version would send the incoming email to the model to compare
meaning. That needs a consent decision and a privacy policy change; it is
not built.

## Learning from writing samples (designed, not built)

An opt-in "Teach Tyto how I write": the person chooses up to five emails
they wrote, one at a time, by voice ("use this one"). Nothing is scanned.
On the phone, each chosen sample is reduced to a short style profile
(greeting and sign-off habits, typical length, contractions, favourite
phrases), and the person hears the profile and can delete any line. Only
the profile, not the emails, joins the `style` notes. Raw samples are never
stored or sent. This still sends derived text from their own mail, so it
needs its own consent screen and privacy policy wording before it ships.

## Versions and compatibility

New app builds send `interpret` v6, `draft` v2 and `review`. An older server
answers 400 to a version or task it does not know; the app steps back (v4 → v3
→ v2 for interpret; old `draft` and `confirm` + `revise` for writing) and
remembers. A server from before `draft` v2 may ignore the extra fields and
answer with its old prompt, which also works. Older apps keep getting the
prompts they were tested with. So server and app can be deployed or rolled
back in either order.

## Privacy boundary (unchanged)

Only the user's own words and their own draft go to the server; the app never
adds email content, senders, addresses, subjects or contacts from Gmail. The situation line is
generic ("an email is open").

For greetings the app sends `greet: true`, the model writes `[name]`, and the
phone fills in the first name the user spoke. In writing requests (`draft`,
`review`, `revise`, `confirm`) that first name is sent as `[name]`; one that is
also an ordinary word ("Will", "May") is masked only when capitalized. This is
not a guarantee about names: `interpret` sends what they said as they said it
("email Priya"), and surnames and other names they speak are not masked.

Nothing filters what they say. If they hear an email
and repeat its words or names, those are their words and are sent.

Things that would make Tyto smarter but need a separate consent decision and
a privacy policy change before anyone builds them:

- Sending the email being answered, so replies can respond to what it said.
- Sending a few of the user's sent emails so drafts match their style.
- Sending the sender's name from Gmail so greetings work when the user
  didn't say it.
- Sending the incoming email so missed questions are matched by meaning.

## Rollout and rollback

1. Deploy the server (preview first). With older apps nothing changes except
   which model answers `interpret`; set `AI_ROUTING=legacy` to undo instantly.
2. Ship the app as an OTA update (JS only; runtime 1.2.0). Roll back by
   republishing the previous update; the server keeps serving both.

## Evaluating

`cd server && npx tsx evals/compare.ts` checks 126 synthetic multi-turn
scenarios and estimates the cost of a live run; `--mock` runs them with canned
answers for free; `--live` compares the old setup (A), Sonnet with the old
prompts (B) and the new setup (C), and needs `ANTHROPIC_API_KEY` (costs money).
