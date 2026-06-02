# Tyto V2 — Roadmap

> Status: planning doc, not committed-to. Order, scope, and inclusion may
> shift based on what the v1 tester cohort actually surfaces (Friday-onward).
> This doc exists so v1 testing has a forward narrative and so tester
> feedback can be triaged into *fix in v1* vs *defer to v2*.

---

## Strategic positioning

V1 is "voice-first email." Two pieces of high-signal feedback from AppleVis
during the v1 launch window converged on the same critique:

- **Critic 1** (the VoiceOver-speed critic): voice-as-input loses to a
  competent VoiceOver user on desktop. The wedge isn't typing faster — it's
  inbox-level intelligence (triage queries, smart-response) that a screen
  reader can't do.
- **Sebby** (the SaneBox commenter): the unique unlock isn't voice itself,
  it's natural-language as a **query and action layer** over the inbox —
  *"find the expired offers older than a year and trash them"* — the kind
  of thing no rules engine can do.

**V2 thesis:** the voice is just the interface. The value is the AI doing
things rules and screen readers cannot. The product is closer to a
SaneBox-style organizational layer that talks back than to a voice email
client.

Concrete implications for naming/positioning (post-v1, only after tester
signal validates the pivot):
- Drop "voice-first email for blind users" framing.
- Try: *"An AI assistant for your inbox"*, *"Talk to your email"*, *"The
  natural-language layer for Gmail"*.

---

## Tier 1 — Validates the pivot

The work that justifies V2 existing at all. Each item is something V1 can't
do and a power VoiceOver user can't do natively either.

### Inbox semantic queries
- **What** — *"anything urgent today?"*, *"did Sarah reply about Thursday?"*,
  *"what's the bill from the credit card this month?"*, *"what newsletters
  can I trash?"* — new `inbox_query` intent class.
- **Why** — Both critics. Sebby called it out explicitly; Critic 1's
  "triage queries" recommendation is the same idea.
- **Scope cost** — Medium. New intent class, new Haiku prompt that reasons
  over the last N messages' headers + snippets. No new OAuth scopes — uses
  the existing `gmail.readonly`.
- **Notes** — Latency-sensitive. May need to pre-fetch and cache last N
  emails on conversation start so queries don't roundtrip Gmail every time.

### Bulk operations with safeguards
- **What** — *"trash all expired Groupon offers older than a year"*,
  *"archive all newsletters from last week"*, *"label everything from
  Stripe as Receipts"*.
- **Why** — Sebby's explicit ask. The thing rules engines can't do
  (semantic + bulk).
- **Scope cost** — High. Requires `https://www.googleapis.com/auth/gmail.modify`
  scope — needs re-auth from all installed users. Need a `bulk_action`
  intent + mandatory confirmation prompt that reads back the count and a
  sample: *"I found 23 emails — oldest from June, newest from October.
  Trash all 23?"* before any destructive action.
- **Notes** — Destructive ops are the foot-gun. The confirm flow has to be
  airtight. Probably re-use the existing compose-confirm vocab (`send` /
  `edit` / `cancel`) with stricter matching since the user can't easily
  un-trash 23 emails.

### Smarter triage filters
- **What** — categorize incoming as `people` / `newsletters` / `alerts` /
  `transactional`; expose as filter options in the triage scan
  (*"scan just people"*, *"scan newsletters"*).
- **Why** — Sebby's framing of "5 unread, 3 from people, 2 newsletters" as
  the right level of inbox state.
- **Scope cost** — Low-medium. V1 already filters `category:promotions` via
  Gmail's built-in categories — extend to use all of Gmail's category
  buckets (`primary` / `social` / `promotions` / `updates` / `forums`).
  Some custom classification on top using Haiku for ambiguous cases.
- **Notes** — Gmail's built-in categorization is decent; don't over-engineer
  this before validating the queries layer.

---

## Tier 2 — Quality upgrades

Things that make the existing v1 experience meaningfully better.

### ElevenLabs TTS
- **What** — wire `useSpeech.ts` to ElevenLabs voices with `expo-speech`
  fallback for offline / API-down. Speak via `expo-audio` playback.
- **Why** — V1 uses iOS system voice. ElevenLabs is dramatically more
  natural and the difference is immediately obvious. Likely the single
  biggest perceived-quality jump available.
- **Scope cost** — Medium. `EXPO_PUBLIC_ELEVENLABS_API_KEY` is already in
  `.env`. Need streaming audio fetch + chunked playback to keep latency
  acceptable (~300ms to first audio vs ~50ms for system TTS).
- **Notes** — Cost: ~$0.18/1k chars on ElevenLabs Starter. A typical Tyto
  utterance is 100-300 chars. Use the existing `useVoiceSettings` cycling
  to let user pick voice. Strong candidate for paid-tier gating.

### Sonnet-tier draft / edit for paid users
- **What** — paid users get Sonnet 4.6 on all draft + edit calls; free
  stays on Haiku.
- **Why** — Quality gap is meaningful for drafting; cost gap means it
  can't be the free-tier default.
- **Scope cost** — Tiny. Model selection already factored via
  `pickDraftModel()` + `MAX_SONNET_CALLS_PER_SESSION` in `intentParser.ts`.
  Just needs a plan flag passed through.
- **Notes** — Blocked on paid-tier infrastructure existing at all
  (subscription billing, plan check). Defer until that exists.

### Full conversation context
- **What** — currently only `lastUserText` + `lastResponse` go to Haiku as
  context. V2: rolling N-turn history (say, last 6 turns) so follow-ups
  like *"yes, that one"* / *"what about the next one"* / *"actually make it
  shorter"* work reliably.
- **Why** — Conversation feel breaks down on 2+ turns of context. Cheap
  fix.
- **Scope cost** — Low. Just a ring buffer in `useIrisLoop` + bigger
  context block in the system prompt. Prompt-caching the system prompt
  becomes more valuable when the per-turn context grows.

---

## Tier 3 — Platform expansion

Turns Tyto from "a Gmail thing" into "an email thing."

### Sign in with Apple
- **What** — second auth method alongside Google.
- **Why** — App Store requirement when any social login is offered.
- **Scope cost** — Low. `expo-apple-authentication` plugin. Local-only
  account (no email provider connected) is the question — does Sign in with
  Apple mean Tyto with no inbox, or Tyto attached to iCloud Mail?
- **Notes** — Existing CLAUDE.md What's Next item. Probably ship before
  public App Store submission regardless of paid tier.

### Other email providers
- **What** — Office 365 (Microsoft Graph), generic IMAP, Exchange.
- **Why** — Gmail-only caps the addressable market. Existing wishlist item.
- **Scope cost** — High per provider. Each has its own auth + API. Likely
  Microsoft Graph first (largest non-Gmail bucket), then IMAP for
  everything else.
- **Notes** — Tier 1 inbox queries become the differentiator across
  providers — they all support the same operations, the AI layer is what
  varies.

### Attachment reading
- **What** — PDF, Word, calendar invites, audio attachments → summarized /
  transcribed via voice.
- **Why** — Existing wishlist item. Aligns with Tier 1 thesis (AI doing
  things screen readers can't).
- **Scope cost** — Medium-high. Need per-format extraction (pdf-lib,
  mammoth for .docx, ics parsing). Audio attachments use Gemini /
  Whisper. Each format is its own surface.
- **Notes** — Probably start with PDFs (the most common useful case).

### CarPlay / hands-free driving mode
- **What** — native CarPlay integration; in-car safe gestures, always-listen
  mode that times out.
- **Why** — Existing wishlist item; aligns with the "hands-busy contexts"
  positioning that's emerging as Tyto's strongest non-blind market.
- **Scope cost** — Medium-high. Requires Apple CarPlay entitlement (not
  trivial to get for an indie app), audio session handling for car
  speakers, simplified UI for the car display.

---

## Tier 4 — Polish and reach

Lower-priority items; ship if the bandwidth exists.

### Skia particle renderer
- **What** — rewrite `ParticleField.tsx` from `react-native-svg` to
  `@shopify/react-native-skia` for a denser, smoother orb.
- **Why** — `react-native-svg` caps at ~200 particles before frame-rate
  drops. Skia handles thousands.
- **Scope cost** — Medium. Skia was removed in the v1 cleanup; re-add. Skia
  is a native module, so Expo Go can't run the app once added — testing
  requires `eas build --profile development`.
- **Notes** — Pulled from CLAUDE.md What's Next item #3. Pure visual polish
  — no impact on functionality.

### Multi-language support
- **What** — detect language of speech + switch STT lang + switch TTS
  voice; localize Tyto's own responses.
- **Why** — Existing wishlist item. Big unlock for non-English-primary
  markets.
- **Scope cost** — Medium. STT supports lang option already; TTS would need
  voice mapping per language. Localizing Tyto's responses means translating
  all the templated strings (compose prompts, errors, etc.).

### Multilingual dictation for replies
- **What** — user can dictate a reply in language X regardless of UI
  language.
- **Why** — Existing wishlist item. Subset of multi-language; worth flagging
  separately because it's the most common real-world need.
- **Scope cost** — Low if multi-language is in place; otherwise medium.

### Custom folder / label management by voice
- **What** — *"create a label called Receipts"*, *"move this to Receipts"*,
  *"show me everything in Receipts"*.
- **Why** — Existing wishlist item. Partially subsumed by Tier 1 bulk
  operations (which need `gmail.modify` anyway).
- **Scope cost** — Low once `gmail.modify` is added in Tier 1.

### Smart sender filtering
- **What** — *"ignore everything from this sender"*, *"prioritize anything
  from my boss"*, *"block this address"*.
- **Why** — Existing wishlist item. Overlaps with Tier 1 categorization.
- **Scope cost** — Low-medium. Stored locally as filter rules applied at
  list-time.

---

## Explicitly out of scope for V2

Things that *sound v2-ish* but should wait further to avoid scope creep:

- **Calendar integration** — *"any meetings today?"*, *"book Sarah for next
  Tuesday at 2"*. Big surface, save for V3.
- **Apps Script-style programmable rules** — user-authored rules in
  natural language that persist (*"always trash anything from Pinterest"*).
  Compelling but mostly subsumed by bulk operations + smart filtering.
- **Multi-account support** — multiple Gmails, or Gmail + Office 365 on
  one device. Auth complexity isn't worth it pre-traction.
- **Apple Mail / non-cloud client integration** — IMAP covers most of
  these. Direct Mail.app integration isn't an iOS thing anyway.
