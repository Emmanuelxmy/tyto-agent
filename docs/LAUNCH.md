# Launch guide

Nothing here has been submitted. Order: iPhone test → public TestFlight → Google
verification → App Store.

## The 100-person limit

Until Google verifies Tyto, only 100 new Google accounts can ever sign in. The
count covers the project's whole lifetime and can't be reset. Testers, Apple's
reviewers and demo accounts all use it up. Check the number used so far in Google
Cloud → Google Auth Platform → Audience before posting anywhere, and set the
TestFlight link's tester limit below what's left.

## 1. Public TestFlight link

1. App Store Connect → Tyto → TestFlight → External Testing → add a group.
2. Add the build that passed the iPhone test. The first one goes through Apple's beta review.
3. Fill in Test Information: support email TytoApp@proton.me, the privacy policy link, the review notes below.
4. Turn on the public link and set a tester limit.

Purchases in TestFlight are free. Say so in the post, or people will worry about being charged.

## 2. App Store

**Subscriptions.** `com.emmanuelxmy.tyto.annual` and `com.emmanuelxmy.tyto.monthly`
must be in one group, with a price, a name, a description and a review
screenshot, and be submitted together with the app version. The Paid Apps
agreement, tax and bank details must be active.

**Free days.** The app gives 3 free days itself. If you also set up a free trial
in App Store Connect, people get both, and the subscription screen says so.

**Screenshots** (6.9-inch iPhone). Start; "You have 3 unread emails"; a reply
being read back; the subscription screen. Use the demo account, never real mail.

**Name:** Tyto: Email by Voice
**Subtitle:** Gmail for blind and low vision

**Description:**

> Tyto lets you read and send Gmail entirely by voice. It's made for blind and
> low-vision people, and works with or without VoiceOver.
>
> Tap anywhere on the screen and talk:
> • "Check my email": hear who wrote, about what, and when
> • "Read the one from Sarah"
> • "Reply saying I'll be there at six"
> • "Email Alex about lunch"
> • "Archive", "delete", "undo"
>
> Tyto reads every message back to you. Nothing is sent until you say "send".
>
> Your email stays private. Tyto gets it straight from Google to your iPhone, and
> it stays there. Only your own spoken words go to an AI service, to understand
> what you asked and tidy up what you dictate.
>
> The first 3 days are free. After that, Tyto needs a yearly or monthly
> subscription, which renews automatically until you cancel in Settings.
>
> Tyto works with Gmail accounts, in English. It is not made by or affiliated with Google.
>
> Privacy policy: (link)
> Terms of use: https://www.apple.com/legal/internet-services/itunes/dev/stdeula/

**Review notes:**

> Tyto is operated by voice. Tap anywhere, wait for the chime, then speak. Try:
> "check my email", "yes", "reply", then a sentence, then "send".
> Sign in with the demo Gmail account supplied. If Google shows "hasn't verified
> this app", choose Advanced, then Go to Tyto, and tick every checkbox.
> The subscription screen appears 3 days after first setup. To see it sooner, set
> the iPhone's date 4 days ahead and reopen the app. A recording is attached.

**Demo Gmail account.** Make a new one just for this, with no personal mail. Put in
about five emails, including one in Promotions. Google may ask a reviewer in
another place for a code, so test signing in from a different network first. Put
the password only in App Store Connect, never in this (public) repository.

## 3. Google verification

Google's rules: [requirements](https://support.google.com/cloud/answer/13464321),
[restricted scopes](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification).

1. **Buy a domain.** The home page must be on a domain you own and have verified
   in Google Search Console, so `tyto-landing.vercel.app` won't do. The privacy
   policy must be on the same domain.
2. Point it at the Vercel project, and verify it in Search Console with a Google
   account that is an owner or editor of project `iris-agent-493821`.
3. On the consent screen, set the app name, support email, home page, privacy
   policy and authorized domain. Update the links in the app to match.
4. Record the demo video and submit it with the reasons below.

**Security assessment.** Google requires one from apps that can access restricted
data from or through a server. Tyto's server never gets Gmail data or Gmail
access. Google publishes no explicit exemption for phone-only apps, so it decides.

**Reasons for each permission**

- `gmail.modify`: "Tyto is a voice email client for blind and low-vision people.
  It reads the user's unread and requested emails aloud, marks an email as read
  once it has been read out, and archives or moves an email to the trash when
  asked. `gmail.readonly` would not work: users could not mark as read, archive,
  delete or undo. `gmail.metadata` would not work: it excludes the message text
  Tyto reads aloud. Gmail is called directly from the phone. Email content,
  senders, addresses and subjects are never sent to our server or any third party."
- `gmail.send`: "Users dictate new emails and replies. Tyto reads each one back
  and sends it only after the user says 'send'."
- `openid`: "Confirms to our server that a request comes from a signed-in Tyto
  user. The server gets an identity token that cannot open a mailbox."

Decide before submitting: `gmail.modify` already allows sending, so Google may
call `gmail.send` unnecessary. Dropping it would also mean one checkbox fewer for
blind users to find.

**Demo video** (unlisted on YouTube, English, 2–3 minutes, with captions)

1. Home page on your domain, then the privacy policy.
2. Open Tyto and sign in. Show the whole consent screen with the app name and every permission, and the address bar with the client ID.
3. `gmail.modify`: "check my email", read one, show it marked read in Gmail, archive one, undo, delete one.
4. `gmail.send`: "reply", dictate, hear it read back, "send", show it in Gmail's Sent folder.
5. "Sign out".
6. Say on screen that only the user's spoken words go to the AI, never Gmail data.
