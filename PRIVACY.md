# Tyto — Privacy Policy

*Last updated: May 21, 2026.*
*Status: beta privacy policy. Will be formalized before public App Store release.*

This document explains what Tyto accesses, what it does and does not do
with your data, and how to revoke its access at any time. It mirrors the
spoken summary read during onboarding, in more detail.

---

## TL;DR

- Tyto reads your **unread Gmail** so it can read it back to you, and
  sends emails on your behalf **only when you explicitly say "send"**.
- Tyto **does not** read your older read mail, delete anything, share your
  data with anyone, train AI on your content, or store your emails on any
  server we control.
- Your Gmail sign-in tokens live **only on your phone**, encrypted in
  iOS's Secure Enclave via `expo-secure-store`.
- You can disconnect Tyto from your Gmail at any time in your
  [Google account permissions](https://myaccount.google.com/permissions).

---

## What Tyto accesses

When you sign in with Google, Tyto requests these scopes:

| Scope | What it lets Tyto do |
|---|---|
| `gmail.readonly` | Read unread email headers, snippets, and full body when you ask Tyto to read one. |
| `gmail.send` | Send an email *only* when you explicitly confirm with "send" at the end of the compose flow. |
| `userinfo.email` | Know your own email address (so it can identify you in the inbox). |

Tyto does **not** request:

- `gmail.modify` (no labeling, no marking as read, no archiving)
- `gmail.trash` (no deleting)
- `contacts.readonly` (no access to your contacts list — Tyto finds
  contacts by searching your recent email headers, on-device)
- Drive, Calendar, or any other Google API

If you see Tyto requesting scopes other than the three above, that's a
bug — please report it.

---

## Where your data goes

Three destinations, each used for a specific purpose:

### 1. Your phone (local)
- Sign-in tokens are stored in iOS Secure Enclave (`expo-secure-store`).
  They never leave your device.
- Your voice settings, conversation history, and onboarding state are stored
  locally on your phone.
- No analytics SDK is active in the v1 beta. (PostHog was wired and then
  disabled — see [analytics.ts](app-code/analytics/analytics.ts).)

### 2. Gmail (Google)
- Tyto talks directly to Gmail's API from your phone over HTTPS.
- No middleman server sits between your phone and Gmail.
- Google's privacy policy governs what they do with this traffic. We do
  not store, intercept, or relay it.

### 3. Anthropic (the AI)
- When Tyto needs to understand what you said, draft a reply, or summarize
  an email, the relevant text is sent over HTTPS to Anthropic's API
  (Claude Haiku / Sonnet).
- Anthropic processes the request and returns a response. Per their
  [usage policy](https://www.anthropic.com/legal/commercial-terms), they do
  not train their models on API content.
- The audio fallback (used only when speech-to-text fails on-device) sends
  the audio clip to Google's Gemini API for transcription. Same one-shot
  pattern — request, response, done.

We do not run our own AI servers. We do not retain a copy of what you say
or what Tyto reads.

---

## What we do not do

- We do not have a Tyto server that holds your emails.
- We do not have a database of your conversations.
- We do not sell, share, or rent your data to advertisers, brokers, or
  third parties.
- We do not train AI models on your content.
- We do not see your inbox. The maintainer (Emmanuel Maclaren-Yansouni)
  has no access to any tester's email content, sign-in tokens, or
  conversations.
- We do not use third-party analytics, crash trackers (Sentry, Bugsnag,
  etc.), or attribution SDKs in the v1 beta.

---

## What we may do in v2

V2 will likely introduce optional features that require additional Gmail
scopes (e.g., `gmail.modify` for bulk actions like *"trash all expired
offers"*). Those will require **explicit re-authorization** — Google's
consent screen will list the new permissions and you can decline. Tyto
will continue to function with just the v1 scopes if you do.

V2 may also introduce a paid tier with a smarter AI model (Anthropic
Claude Sonnet). The privacy posture stays the same — Anthropic's
no-training policy applies to both Haiku and Sonnet.

---

## How to revoke Tyto's access

You can disconnect Tyto from your Gmail account at any time, with or
without uninstalling the app:

1. Go to https://myaccount.google.com/permissions
2. Find **Tyto** in the list.
3. Click **Remove access**.

To also clear local data, uninstall the app from your iPhone. iOS
guarantees that all `expo-secure-store` data is removed when an app is
uninstalled.

---

## Verification status (Google OAuth)

Tyto's OAuth consent screen is currently in **Testing mode**, which means
only allowlisted email addresses can sign in. When you complete the sign-in
flow, you will see Google's standard *"this app hasn't been verified"*
warning — this is the expected behavior for any app in Testing mode and
does not indicate a security risk specific to Tyto.

Tyto will be submitted for full Google OAuth verification before its
public App Store release. Verification involves a third-party security
audit (CASA) required for apps that request restricted scopes like
`gmail.send`.

---

## Contact

Maintainer: Emmanuel Maclaren-Yansouni
Email: emmanuel.maclaren.yansouni@gmail.com

Questions, concerns, or requests to delete any data: reply to the email
you received from us, or write directly.

---

## Changes

This policy may be updated as Tyto evolves. The *Last updated* date at
the top will reflect any changes. Material changes (e.g., new scopes,
new third parties) will be announced in-app before they take effect.
