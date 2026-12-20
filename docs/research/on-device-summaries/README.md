# Could Apple's on-device model summarise email?

Tried in December 2026 on an M2 Mac with macOS 26.5. It is the Foundation Models
framework that iOS 26 has; an iPhone may behave a little differently. Made-up emails
only. Email would have stayed on the phone.

**Verdict: not yet.** It runs, and it is quick (typically 0.9 seconds, 1.4 at most on
the second set of 30), but it gets the meaning wrong too often for people who can't
glance at the email to check.

| Tried | Result |
|---|---|
| Whole email, one-sentence summary | About 4 in 30 wrong in a way that matters. "Please **don't** book anything that can't be cancelled" became "wants you to book something that can't be cancelled" |
| The same with a tighter prompt and a strict check of every word, number, name and "not" against the email | The check turned down 41 of 60. About 5 of the 19 it let through were still wrong: a shop receipt became "wants you to return the paint" |
| One key sentence, turned into reported speech | Mixed up whose things are whose: "borrow **your** ladder" became "borrow **their** ladder" |

Judged by reading each one, so the counts are approximate.

It would also have needed iOS 26 and an iPhone 15 Pro or newer with Apple Intelligence
on, so most people would have had the fallback anyway.

Grammar rules (`src/brain/reported.ts`) did the last of these jobs without those
mistakes, on every iPhone, with no wait.

**Try again** when Apple ships a better model: `run.swift` and `prompt.txt` repeat the
second test. It is worth adopting only if nothing it says about the 60 emails is wrong.
