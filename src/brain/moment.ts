// What the person is living through right now: one true account, taken from
// the brain's own state, that every answer about "what happened" draws on.
//
// Built only by the Assistant (moment()). Everything that answers from it is a
// pure function: if a fact isn't here, Tyto doesn't know it and must not say it.
// It holds names and the person's own words, so it never leaves the phone.

export type Doing =
  | 'nothing'    // nothing open, nothing asked
  | 'list'       // some emails were just listed or mentioned
  | 'message'    // one email is open or being discussed
  | 'choosing'   // Tyto asked which email they mean
  | 'recipient'  // writing, but not yet known to whom
  | 'dictating'  // waiting for the words of the message
  | 'review'     // a draft exists; not read out to the end since it last changed
  | 'ready'      // the exact draft was read out: a plain "send" would send it
  | 'confirming' // Tyto asked a yes-or-no question (archive, trash, sign out…)
  | 'sending';

// Something that really happened, noted at the moment it did.
export interface Happening {
  kind:
    | 'sent' | 'send_failed' | 'send_unsure'
    | 'draft_started' | 'draft_changed' | 'draft_unchanged' | 'draft_kept' | 'draft_dropped' | 'draft_back'
    | 'opened' | 'listed' | 'found_none' | 'archived' | 'trashed' | 'marked' | 'undone'
    | 'not_understood' | 'no_connection' | 'paused' | 'came_back' | 'settings' | 'home';
  who?: string; // the person it concerns, as Tyto says their name
  what?: string; // for draft_changed: their own words asking for it. Never email text
  at: number;   // ms
  turn: number; // which of their remarks it answered
}

export interface Moment {
  now: number;
  turn: number;
  doing: Doing;
  // The email open or being discussed.
  message: { who: string; subject: string; moreToHear: boolean } | null;
  // The email being written. `words` is the draft as it stands, or what they
  // have dictated so far.
  draft: { to: string; isReply: boolean; words: string; mayHaveGone: boolean } | null;
  parked: string;          // whose draft is set aside, or ''
  question: string;        // what Tyto is waiting to be told, as it was asked, or ''
  options: string[];       // the names on offer when choosing
  last: Happening | null;  // the latest thing that happened, of any kind
  history: Happening[];    // oldest first, this sitting, at most 30
  send: Happening | null;  // the latest sent / send_failed / send_unsure
  lastSaid: string;        // Tyto's last line
  heardAll: boolean;       // it was spoken to the end
  lastAsked: string;       // their last request before this one, in their words
  misses: number;          // remarks in a row Tyto couldn't act on
  voiceOver: boolean;
  isNew: boolean;          // still in their first sittings
}

// ── Orientation (orient.ts) ──────────────────────────────────────────────────
export type OrientKind =
  | 'happened'   // "wait, what happened?"
  | 'where'      // "where am I?", "what's going on?", "I'm lost"
  | 'worked'     // "did that work?"
  | 'listening'  // "are you listening?", "hello? are you there?"
  | 'saying'     // "what was I saying?", "what have I got so far?"
  | 'sent'       // "did you send that?"
  | 'out'        // "how do I get out of here?"
  | 'next';      // "what am I supposed to do now?"

export interface OrientAsk {
  kind: OrientKind;
  // While dictating, "what happened?" could be the message itself. False means
  // Tyto must ask, never guess, and never lose the words.
  sure: boolean;
  // Anything else said in the same breath: "are you there? read it back".
  rest: string;
  // They said they were lost or confused.
  lost?: boolean;
}

// ── Repair (repair.ts) ───────────────────────────────────────────────────────
export type Repair =
  | { kind: 'swap'; from: string; to: string }   // "no, I said Tom, not Don"
  | { kind: 'instead'; words: string }           // "no, I meant the plumber": do the last thing, to this
  | { kind: 'heard_wrong' }                      // "that's not what I said": say what was heard, ask for that bit only
  | { kind: 'did_wrong' }                        // "that's not what I wanted": put it back, ask what they wanted
  | { kind: 'for_you' }                          // "I was talking to you, not writing that": take it out of the draft
  | { kind: 'not_for_you' };                     // "not you, I'm talking to my wife": ignore it, keep the place

// ── Temper (temper.ts) ───────────────────────────────────────────────────────
export interface Temper {
  // calm: say things as usual. hesitant: thinking aloud, give room, say less.
  // strained: repeated failure or annoyance, cut the effort to recover.
  mood: 'calm' | 'hesitant' | 'strained';
  // Annoyed at Tyto in so many words: owed one short acknowledgement, once.
  owed: boolean;
}
export interface Remark { said: string; at: number; understood: boolean; interrupted: boolean }
