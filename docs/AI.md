# How Tyto uses Claude

## Routing (server/lib/route.ts, server/lib/tasks.ts)

Default `AI_ROUTING=sonnet-first`:

| Task | When | Model | Calls |
|---|---|---|---|
| `interpret` | anything the phone's own rules aren't sure of | Sonnet 5.5, low effort | 1 (Haiku only if Sonnet fails or misses its 8 s deadline) |
| `draft` v2 | writing an email from what they said | Sonnet 5.5 | 1, same fallback |
| `review` | anything said about a draft that was read back | Sonnet 5.5 | 1: decides *and* returns the changed draft |
| `revise` | plain edits the phone recognizes ("make it shorter") | Sonnet 5.5 | 1, same fallback |
| `confirm` | yes/no reading of a draft remark, older apps only | Haiku 5.5 | 1 |

Stop, pause, repeat, interrupt, send and the other plain commands never reach
the server: the phone matches them itself, instantly.

Haiku is never run alongside Sonnet on the same request (the legacy
`smartWithBackup` did that); it is called only when Sonnet fails.

### Settings (Vercel environment, no app build)

| Variable | Default | Meaning |
|---|---|---|
| `AI_ROUTING` | `sonnet-first` | `legacy` = old Haiku-first routing |
| `AI_SMART_MODEL` | `claude-sonnet-5-5` | the primary model |
| `AI_FAST_MODEL` | `claude-haiku-5-5` | fallback and `confirm` |
| `AI_SMART_EFFORT` | `low` (`medium` under legacy) | Sonnet's effort |
| `DAILY_REQUEST_LIMIT` | 400 | per person per day |

## Versions and compatibility

New app builds send `interpret` v4, `draft` v2 and `review`. An older server
answers 400; the app steps back (v4 → v3 → v2 for interpret; old `draft` and
`confirm` + `revise` for writing) and remembers. Older apps keep getting the
prompts they were tested with. So server and app can be deployed or rolled
back in either order.

## Privacy boundary (unchanged)

Only the user's own words and their own draft go to the server; never email
content, senders, addresses, subjects or contacts. The situation line is
generic ("an email is open").

The writer may greet the person by name, but the name never leaves the
phone: the app sends `greet: true`, the model writes `[name]`, and the phone
fills in the first name the user spoke. Any occurrence of that name in the
draft or their words is sent as `[name]` too. A name that is also an ordinary
word ("Will", "May") is masked only when capitalized.

Things that would make Tyto smarter but need a separate consent decision and
a privacy policy change before anyone builds them:

- Sending the email being answered, so replies can respond to what it said.
- Sending a few of the user's sent emails so drafts match their style.
- Sending the sender's name from Gmail so greetings work when the user
  didn't say it.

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
