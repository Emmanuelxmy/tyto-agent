# iPhone contacts: what it would take

Status: explored, not built. Nothing in the app reads the phone's contacts.

## What happens today
"Email Uncle Bob" searches the person's own Gmail for the name
(`src/gmail/contacts.ts`). It needs no extra permission. It fails for:
- somebody they have never emailed;
- nicknames and relations that only exist in Contacts ("Mum", "Uncle Bob").
Tyto then asks them to spell the name or say the address.

## Recommended design
1. Gmail stays first. Look in Contacts only when Gmail finds nobody.
2. Ask at that moment, not during setup: "I can't find Bob in your email.
   Shall I look in your contacts?" A yes brings up Apple's prompt; a no is
   remembered.
3. A match from Contacts is always read back with its address and confirmed, as
   a `guess` is now. Several addresses are offered by name of label ("work").
4. "Limited access" (iOS 18 and later) must work: only the chosen people are
   visible, so "not found" can't be said as "not in your contacts".
5. Look up on the phone. Never upload or store the address book. Don't add
   contact names to the speech recogniser's hints: Apple may process those on
   its servers. The server already never gets recipient names from Gmail; the
   same rule applies.

## Cost
- `expo-contacts` is a native module: a new App Store build, not an
  over-the-air update. Load it optionally, or an update will crash phones that
  still have the older build.
- `NSContactsUsageDescription` with a specific reason. The library's default
  text is too vague.
- Privacy page and App Store listing need checking before it ships.
- No Google scope is involved. Google's own contacts would need a new scope, so
  avoid those while verification is under review.

## Recommendation
Put it in the next build that has to go to the App Store anyway, not a build of
its own. No tester has reported a failed name lookup as a blocker.
