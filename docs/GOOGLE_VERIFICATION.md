# Google verification

Project `iris-agent-493821` ("Iris Agent"). Checked Dec 17, 2026: branding and
data access are both unverified and nothing has been submitted. 7 of the 100
lifetime unverified sign-ups are used.

## Status (Dec 17, 2026, evening)

- Domain: **tyto.celyct.com** (owner's domain celyct.com at Sav, DNS on Sav's
  Cloudflare). CNAME `tyto` → Vercel; project `tyto-landing`; certificate issued.
- Search Console: celyct.com verified (Domain property, TXT record at Sav).
- Branding saved: home https://tyto.celyct.com/, privacy
  https://tyto.celyct.com/privacy, authorized domain celyct.com (expo.io removed;
  Tyto signs in only with the iOS client, which doesn't use it).
- Still to do: upload logo, submit branding, record demo video, submit data access.
- The owner's home network redirects tyto.celyct.com to a safebrowse.io warning
  (new-domain filter), so check it from another network.

## 1. Domain (you buy it)

Free on Dec 17: **asktyto.com** (first choice), tytoinbox.com, tytovoice.com,
tytoemail.com, talktyto.com. Taken: tytoapp.com, usetyto.com, heytyto.com.

1. Buy it (Porkbun, Cloudflare or Namecheap, about $11–15 a year).
2. Vercel → project serving `tyto-landing.vercel.app` → Settings → Domains → add
   it, and set the DNS records Vercel shows.
3. Google Search Console → add a **Domain** property → add the TXT record.
   Use a Google account that owns project `iris-agent-493821`.
4. Change `PRIVACY_URL` in `src/billing/subscription.ts` to the new domain (an
   over-the-air update is enough). The server can stay on `tyto-landing.vercel.app`.

## 2. Branding (Google Auth Platform → Branding)

| Field | Value |
|---|---|
| App name | Tyto |
| User support email | must be an address you're signed in with, or a Google Group you manage |
| App logo | `docs/google-logo-120.png` |
| Home page | https://tyto.celyct.com/ |
| Privacy policy | https://tyto.celyct.com/privacy |
| Terms of service | leave empty (optional; the App Store uses Apple's standard terms) |
| Authorized domain | celyct.com |

Then Verification Center → verify branding. Google usually answers in days.

## 3. Data access (Google Auth Platform → Data Access)

Scopes listed must match what the app asks for: `openid`, `gmail.modify`
(restricted), `gmail.send` (sensitive). Features: Email client, Email productivity.

Justification (941 of 1000 characters):

```
Tyto is a voice email app for blind and low-vision people on iPhone. Every Gmail call is made directly from the phone, and only when the user asks.
gmail.modify: Tyto lists unread mail, finds a message the user describes, reads it aloud, then marks it read. On request it archives a message or moves it to the trash, and "undo" restores it. gmail.readonly can't mark read, archive or trash; gmail.metadata lacks the message text Tyto reads aloud.
gmail.send: sends an email or reply the user dictated, only after Tyto reads it back and the user says "send".
openid: gives our server an ID token proving a request comes from a signed-in user. It cannot access Gmail.
No Gmail data (message text, senders, addresses, subjects) ever leaves the phone. Our server receives only the user's own spoken words and the draft written from them, which go to Anthropic's Claude; they are not stored or used for training. Nothing is sold or used for ads.
```

## 4. Demo video (unlisted YouTube, about 3 minutes)

Google wants: the whole sign-in, the consent screen in English with the app name,
the OAuth client ID visible in the address bar, and each permission in use.
Tyto barely shows text, so captions say what was said and heard.

1. Title card: "Tyto — Google OAuth verification demo. Project iris-agent-493821."
2. Open Tyto on a fresh install. Caption: "Tap anywhere to sign in."
3. Show the Google sign-in. Open the same sign-in address in Safari and zoom on
   `client_id=` so the client ID is readable.
4. Sign in with the demo account. Hold on the consent screen: "Tyto wants to
   access your Google Account", listing read/compose/send.
5. **gmail.modify, reading:** caption *User: "Check my email."* / *Tyto: "You have
   3 new emails…"*. *User: "Read the one from …"*. Show the Gmail web inbox:
   the email is now marked read.
6. **gmail.modify, organising:** *User: "Archive it."*, then show it left the inbox;
   *User: "Undo."*, show it back.
7. **gmail.send:** *User: "Reply saying I'll be there at six."* / Tyto reads the
   draft back. *User: "Send."* Show the reply in the demo inbox's Sent folder.
8. End card: "Gmail is called directly from the phone. No Gmail data is sent to
   Tyto's server. Privacy policy: https://tyto.celyct.com/privacy"

Record only after branding is verified, so the consent screen shows the final
name, logo and domain.

## 5. Security assessment

Google may ask for one because `gmail.modify` is restricted. Tyto's case against it:
no Gmail data reaches any server (`src/brain/__tests__/privacy.test.ts` checks
every AI request). Google decides after reviewing.

## Status (Dec 17, 2026, night): submitted

- Branding: verified and published (dust-circle logo, tyto.celyct.com, privacy page).
- Unused OAuth clients "Iris Desktop" and "Iris Web" deleted (restorable for 30 days); only the "iOS test" client remains.
- Demo video (unlisted): https://youtu.be/QR-gPI99NPI. Recorded in the simulator with the test account tytoreview@gmail.com. Shows the unverified-app screen, consent with both Gmail scopes, reading, archive and undo, and a dictated reply being sent. Captions replace audio; the password step was cut out.
- Data access submitted; status "under review". Both acknowledgements ticked, including the yearly CASA security assessment for gmail.modify (a third-party lab fee, only if Google asks and we choose to go ahead).
- Next: answer Google's emails to the developer contact address. Change the test account's password and give the new one to Google or Apple reviewers when asked.

## Status (Dec 21, 2026): reviewer changes prepared locally (NOT published)

- Local candidate (`release/conversation-redesign`) reduces OAuth scopes in `src/auth/google.ts` to strictly `openid` and `https://www.googleapis.com/auth/gmail.modify` (removing redundant `gmail.send`).
- Shipped TestFlight Build 32 (`30b16ae`) still embeds both `gmail.modify` and `gmail.send` and lacks `launchFreshestCode`, so a replacement binary (Build 33) is required before resubmitting to Google under `openid` + `gmail.modify` only.
- `server/public/privacy.html`, `server/public/index.html`, in-app `privacy` speech, and pre-permission Apple speech disclosures updated locally to reflect Build 33 (`openid` + `gmail.modify` only, noting earlier beta versions may also have requested `gmail.send`), Apple `SFSpeechRecognizer` server processing and recognition hints, and iOS Keychain persistence across uninstall. Publish alongside Build 33 once Build 32 is retired.
- See `Business-HQ/tyto/google-review-dec21/review.md` for the proposed Cloud Console justification, synthetic recording script, and submission order.
