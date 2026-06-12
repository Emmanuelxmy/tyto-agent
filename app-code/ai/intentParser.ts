// AI calls go through our Vercel proxy — the real Anthropic / Gemini keys never
// leave the server, so they can't be extracted from the shipped iOS bundle the
// way an EXPO_PUBLIC_* key would be. The proxy is a transparent passthrough:
// same body, same response shape, just a different URL + a shared-secret header
// (x-tyto-proxy-key) so the proxy can refuse anonymous callers. The shared
// secret IS in the bundle, but rotating it is cheap (one Vercel env var + one
// OTA) whereas rotating an Anthropic key required ops on every direct caller.
const PROXY_BASE = process.env.EXPO_PUBLIC_AI_PROXY_URL ?? 'https://tyto-landing.vercel.app';
const PROXY_KEY = process.env.EXPO_PUBLIC_PROXY_KEY ?? '';
const ANTHROPIC_URL = `${PROXY_BASE}/api/ai/anthropic`;
const GEMINI_AUDIO_URL = `${PROXY_BASE}/api/ai/gemini-audio`;
// Headers every Anthropic call sends — anthropic-version is no longer needed
// here (the proxy adds it server-side), only the shared secret.
const ANTHROPIC_HEADERS = {
  'Content-Type': 'application/json',
  'x-tyto-proxy-key': PROXY_KEY,
};
const GEMINI_HEADERS = {
  'Content-Type': 'application/json',
  'x-tyto-proxy-key': PROXY_KEY,
};
// Model split per task:
//   Haiku  — structured JSON tasks (intent parsing) + cheap edits + summaries
//   Sonnet — email drafting, where the user judges output harshly
// All dateless 4.6+ IDs are pinned snapshots per
// https://docs.claude.com/en/about-claude/models/overview.
const HAIKU_MODEL = 'claude-haiku-4-5-20251001';
const SONNET_MODEL = 'claude-sonnet-4-6';

// ─── Session cost guard ──────────────────────────────────────────────────────
// Hard cap on Sonnet calls per conversation. After the cap, draft calls fall
// back to Haiku so the cost-per-session is bounded.
// 6 Sonnet calls ≈ $0.03 worst-case per conversation.
const MAX_SONNET_CALLS_PER_SESSION = 6;
let sonnetCallsThisSession = 0;

/** Reset the per-session Sonnet counter. Call when a new conversation starts. */
export function resetAiBudget(): void {
  sonnetCallsThisSession = 0;
}

/** Pick the draft model based on remaining budget. Increments the counter on Sonnet picks. */
function pickDraftModel(): string {
  if (sonnetCallsThisSession >= MAX_SONNET_CALLS_PER_SESSION) return HAIKU_MODEL;
  sonnetCallsThisSession += 1;
  return SONNET_MODEL;
}

export type IntentAction =
  | 'read_emails'
  | 'read_email'
  | 'read_full'
  | 'next_email'
  | 'previous_email'
  | 'connect_gmail'
  | 'compose_email'
  | 'reply_email'
  | 'greeting'
  | 'repeat'
  | 'help'
  | 'restart_onboarding'
  | 'speak_faster'
  | 'speak_slower'
  | 'change_voice'
  | 'sign_out'
  | 'delete_data'
  | 'privacy'
  | 'exit'
  | 'unknown';

export interface Intent {
  action: IntentAction;
  params: Record<string, string>;
  spoken_message: string;
}

const SYSTEM_PROMPT = `You are Tyto, a voice-first email assistant for blind and visually impaired users. Output is spoken aloud — short, warm, natural. Never use visual metaphors. Never describe what the screen looks like.

Parse the user's voice command and return ONLY valid JSON. No markdown, no code blocks, no commentary.

Schema:
{
  "action": "read_emails" | "read_email" | "read_full" | "next_email" | "previous_email" | "connect_gmail" | "compose_email" | "reply_email" | "greeting" | "repeat" | "help" | "restart_onboarding" | "speak_faster" | "speak_slower" | "change_voice" | "sign_out" | "delete_data" | "privacy" | "exit" | "unknown",
  "params": {
    // read_emails:   { "filter": "unread" | "all" | "from:<name>" }
    // read_email:    one of:
    //                  { "index": "<0-based position string: '0'=first, '1'=second>" }  ← when a list was just read
    //                  { "latest": "true" }                                              ← "read my latest/most recent"
    //                  { "from": "<name>" }                                              ← "read sarah's last email"
    // read_full:     {}   ← "read it in full" / "the whole thing" — re-reads the email just summarized, verbatim
    // compose_email: { "to": "<name or email>", "subject": "<subject>", "body": "<body>" }
    // reply_email:   { "from": "<name>", "body": "<body>" }
    // others:        {}
  },
  "spoken_message": "<what Tyto says aloud, 1-2 short sentences>"
}

Rules:
- ASR mishears constantly. If something sounds slightly off ("tighto" → "Tyto", "mama" → "manu"), use context to recover.
- For compose_email, extract the recipient name even if mid-sentence: "send an email to manu saying I'll be late" → to: "manu", body: "I'll be late".
- For reply_email: "from" is who they want to reply to (a name), "body" is what to say. If body is missing, leave it blank.
- For unknown, set spoken_message to "I didn't catch that. Try saying: read my emails, or compose an email."
- Never put "action" or other keys in lowercase like "actions". The schema is exact.

Examples:

User: "read my new emails"
{"action":"read_emails","params":{"filter":"unread"},"spoken_message":""}

User: "open the second one"
{"action":"read_email","params":{"index":"1"},"spoken_message":""}

User: "read my latest email"
{"action":"read_email","params":{"latest":"true"},"spoken_message":""}

User: "read sarah's last email"
{"action":"read_email","params":{"from":"sarah"},"spoken_message":""}

User: "what was the most recent email from manu"
{"action":"read_email","params":{"from":"manu"},"spoken_message":""}

User: "next"
{"action":"next_email","params":{},"spoken_message":""}

User: "skip this one" / "move on" / "continue" / "keep going"
{"action":"next_email","params":{},"spoken_message":""}

User: "open it" / "read it" / "tell me more"  (after Tyto announced an email in triage)
{"action":"read_email","params":{},"spoken_message":""}

User: "read it in full" / "read the whole thing" / "read everything" / "read the rest"  (after Tyto gave a summary)
{"action":"read_full","params":{},"spoken_message":""}

User: "reply to them" / "respond" / "reply to this one"  (in triage — current email)
{"action":"reply_email","params":{},"spoken_message":""}

User: "tell them I'll be there at six" / "reply saying I'll be there at six"  (in triage)
{"action":"reply_email","params":{"body":"I'll be there at six"},"spoken_message":""}

User: "stop listening" / "goodbye" / "I'm done"
{"action":"exit","params":{},"spoken_message":""}

User: "show me the onboarding again" / "restart the tour" / "redo the welcome" / "do the intro again" / "play me the tutorial" / "walk me through it again" / "I want to hear the welcome tour"
{"action":"restart_onboarding","params":{},"spoken_message":""}

User: "faster" / "talk faster" / "speed up a bit" / "go a bit quicker"
{"action":"speak_faster","params":{},"spoken_message":""}

User: "slower" / "talk slower" / "slow down" / "you're going too fast"
{"action":"speak_slower","params":{},"spoken_message":""}

User: "change the voice" / "try a different voice" / "switch voices" / "I don't like this voice"
{"action":"change_voice","params":{},"spoken_message":""}

User: "connect gmail" / "connect to gmail" / "sign in to gmail" / "reconnect" / "reauth" / "log me back in" / "fix my gmail"
{"action":"connect_gmail","params":{},"spoken_message":""}

User: "sign out" / "log out" / "log me out" / "disconnect my gmail" / "remove my account"
{"action":"sign_out","params":{},"spoken_message":""}

User: "delete my data" / "erase my data" / "erase everything" / "forget me" / "forget everything about me" / "wipe my data"
{"action":"delete_data","params":{},"spoken_message":""}

User: "what do you do with my data" / "privacy" / "is my email private" / "what can you see" / "privacy policy"
{"action":"privacy","params":{},"spoken_message":""}

User: "send an email to manu telling him I'll be there at six"
{"action":"compose_email","params":{"to":"manu","body":"I'll be there at six"},"spoken_message":""}

User: "reply to sarah saying sounds good"
{"action":"reply_email","params":{"from":"sarah","body":"sounds good"},"spoken_message":""}

User: "what was that again"
{"action":"repeat","params":{},"spoken_message":""}

User: "what's the weather"
{"action":"unknown","params":{},"spoken_message":"I can read and send emails, but I can't check the weather."}`;

// Spoken ordinals / number words → 0-based index. Lets the user pick an email
// from the inbox scan by saying "the third one", "number five", etc.
const ORDINAL_INDEX: Record<string, number> = {
  first: 0, '1st': 0, one: 0,
  second: 1, '2nd': 1, two: 1,
  third: 2, '3rd': 2, three: 2,
  fourth: 3, '4th': 3, four: 3,
  fifth: 4, '5th': 4, five: 4,
  sixth: 5, '6th': 5, six: 5,
  seventh: 6, '7th': 6, seven: 6,
  eighth: 7, '8th': 7, eight: 7,
  ninth: 8, '9th': 8, nine: 8,
  tenth: 9, '10th': 9, ten: 9,
};

// Handles common commands instantly — no network needed.
export function localMatch(t: string): Intent | null {
  const s = t.toLowerCase().trim();

  // Read emails
  if (/read (my )?(emails?|inbox|messages?)|check (my )?(emails?|inbox|email)|any (new )?emails?|unread emails?|do i have (any )?emails?|show (my )?emails?|get (my )?emails?|new emails?|my emails?/.test(s))
    return { action: 'read_emails', params: { filter: 'unread' }, spoken_message: '' };

  // Compose — try to extract recipient + topic from common phrasings before
  // falling back to the generic "compose with no params" form. Without this,
  // "send emmanuel an email about coffee" loses both the name and the topic
  // and Tyto re-asks for them.
  //
  // Patterns handled:
  //   "send/email/write/compose/create (an) email to <name> about/saying/that <body>"
  //   "send/email <name> (an) email about/saying/that <body>"
  //   "email <name> about/saying/that <body>"
  //   "<name>, send an email about <body>"  (less common)
  const composeToFirst = s.match(
    /^(?:send|write|compose|email|create|new|draft)\s+(?:an?\s+)?(?:email|message|mail)\s+to\s+([\w'.\-]+)(?:\s+(?:about|saying|telling\s+(?:them|him|her)|that|with|re)\s+(.+))?$/i,
  );
  if (composeToFirst) {
    return {
      action: 'compose_email',
      params: {
        to: composeToFirst[1],
        ...(composeToFirst[2] ? { body: composeToFirst[2] } : {}),
      },
      spoken_message: '',
    };
  }
  const composeNameFirst = s.match(
    /^(?:send|email|write|compose|shoot|fire\s+off)\s+([\w'.\-]+)\s+(?:an?\s+)?(?:email|message|mail|note)(?:\s+(?:about|saying|telling\s+(?:them|him|her)|that|with|re)\s+(.+))?$/i,
  );
  if (composeNameFirst) {
    return {
      action: 'compose_email',
      params: {
        to: composeNameFirst[1],
        ...(composeNameFirst[2] ? { body: composeNameFirst[2] } : {}),
      },
      spoken_message: '',
    };
  }
  // "email <name> about/saying X" — no "an email" filler
  const emailName = s.match(
    /^email\s+([\w'.\-]+)(?:\s+(?:about|saying|that|telling\s+(?:them|him|her))\s+(.+))?$/i,
  );
  if (emailName) {
    return {
      action: 'compose_email',
      params: {
        to: emailName[1],
        ...(emailName[2] ? { body: emailName[2] } : {}),
      },
      spoken_message: '',
    };
  }

  // Generic compose fallback — no recipient or topic, will be asked
  if (/^(compose|write|send|create|new|draft)\s+(an?\s+)?(email|message|mail)/.test(s) || /email\s+(to|someone)/.test(s))
    return { action: 'compose_email', params: {}, spoken_message: '' };

  // Reply
  if (/^reply/.test(s) || /reply to/.test(s))
    return { action: 'reply_email', params: {}, spoken_message: '' };

  // Sign out — distinct from connect/reconnect. Clears the Google grant and
  // routes to the sign-in step.
  if (/^(sign|log)\s*out(\s+of\s+(gmail|google|email|my\s+account))?$|^(log|sign)\s+me\s+out$|^disconnect(\s+my)?(\s+(gmail|google|account|email))?$|^remove\s+my\s+account$/.test(s))
    return { action: 'sign_out', params: {}, spoken_message: '' };

  // Erase everything Tyto stores locally (loop asks for confirmation first).
  if (/^(delete|erase|wipe|clear|remove)\s+(my\s+)?(data|everything|info|information)$|^forget\s+(me|everything|my\s+data|everything\s+about\s+me)$/.test(s))
    return { action: 'delete_data', params: {}, spoken_message: '' };

  // Privacy explainer — what Tyto can see and what it does with it.
  if (/^privacy(\s+policy)?$|what\s+(do\s+you|happens)\s+(do\s+|to\s+)?with\s+my\s+(data|emails?|information)|is\s+my\s+(email|data|inbox)\s+(private|safe|secure)|what\s+can\s+you\s+(see|read|access)/.test(s))
    return { action: 'privacy', params: {}, spoken_message: '' };

  // Connect Gmail — match many phrasings: "connect gmail", "connect to gmail",
  // "sign in to gmail", "reconnect gmail", "log in", "re-authorize", etc.
  if (/^(connect|reconnect|link|add|sign\s*in|signin|log\s*in|login|authorize|re-?authorize|reauth|fix|retry)(\s+(to|my|with))?\s*(gmail|email|google|my\s+account|account)?$/.test(s))
    return { action: 'connect_gmail', params: {}, spoken_message: '' };
  if (/(connect|reconnect|link|add)\s+(to\s+)?(gmail|google|email|my\s+account)/.test(s))
    return { action: 'connect_gmail', params: {}, spoken_message: '' };

  // Read latest / most recent overall
  if (/^(read|open) (my |the )?(latest|most recent|newest|last|top|first|recent)( email| message| one)?$/.test(s))
    return { action: 'read_email', params: { latest: 'true' }, spoken_message: '' };

  // Read X's last/latest email — "read emmanuel's last email", "read sarah's latest"
  const possessive = s.match(/^read ([\w']+?)'?s (latest|last|newest|most recent|recent)( email| message| one)?$/);
  if (possessive) {
    return { action: 'read_email', params: { from: possessive[1].replace(/'s$/, '') }, spoken_message: '' };
  }
  // "read the last/latest email from emmanuel" / "read email from emmanuel"
  const fromMatch = s.match(/^read (?:the |my )?(?:last |latest |most recent |newest |recent )?(?:email|message|one) from (\w+)/);
  if (fromMatch) {
    return { action: 'read_email', params: { from: fromMatch[1] }, spoken_message: '' };
  }

  // Read the FULL email body verbatim — the user heard a summary and wants the
  // whole thing. Must come before the generic "open/read it" match below so
  // "read it in full" isn't swallowed as a plain "read it".
  if (
    /\bin full\b/.test(s) ||
    /^(read |say )?(it |the |this |that )?(whole|full|entire|complete)( thing| email| message| one| of it)?$/.test(s) ||
    /^(read |say )?(me )?(everything|all of it|it all|the rest|the whole thing|the full email|the entire email)$/.test(s)
  )
    return { action: 'read_full', params: {}, spoken_message: '' };

  // Triage: "open" / "open it" / "read it" / "read this" — open the CURRENT email
  // (whichever one Tyto just announced). No index needed because the executor
  // defaults to currentEmailIdxRef.
  if (/^(open|read|hear|tell me|let me hear)( it| that| this| this one| this email| more)?$/.test(s))
    return { action: 'read_email', params: {}, spoken_message: '' };

  // Pick an email from the inbox scan by position — "read the third one",
  // "number 3", "the second", "open 5". Spoken numbering is 1-based; the
  // executor uses 0-based, so digits get decremented and words map via
  // ORDINAL_INDEX.
  const pickByPosition = s.match(
    /^(?:read|open|hear|play|number|get|the)?\s*(?:the\s+)?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|1st|2nd|3rd|4th|5th|6th|7th|8th|9th|10th|one|two|three|four|five|six|seven|eight|nine|ten|\d{1,3})(?:\s+(?:one|email|message))?$/,
  );
  if (pickByPosition) {
    const tok = pickByPosition[1];
    const idx = /^\d+$/.test(tok) ? parseInt(tok, 10) - 1 : ORDINAL_INDEX[tok];
    if (idx !== undefined && idx >= 0)
      return { action: 'read_email', params: { index: String(idx) }, spoken_message: '' };
  }

  // Pick an email from the scan by sender — "the one from Sarah",
  // "read the email from Sarah".
  const pickFrom = s.match(/^(?:read|open|hear)?\s*(?:the\s+)?(?:one|email|message)\s+from\s+([\w'.\-]+)$/);
  if (pickFrom)
    return { action: 'read_email', params: { from: pickFrom[1] }, spoken_message: '' };

  // After "want me to read any of them?", a bare yes reads the first one; a bare
  // no keeps the conversation open without reading anything.
  if (/^(yes|yeah|yep|sure|please|yes please|go ahead|please do|do it|read it to me)$/.test(s))
    return { action: 'read_email', params: {}, spoken_message: '' };
  if (/^(no|nope|no thanks|not now|not right now|none|nothing|i'?m good|i'?m fine)\.?$/.test(s))
    return { action: 'greeting', params: {}, spoken_message: 'Okay. Anything else?' };

  // Email navigation (triage)
  if (/^(next|skip|skip it|skip this|skip this one|move on|continue|keep going|go on)( email| one| message)?$/.test(s))
    return { action: 'next_email', params: {}, spoken_message: '' };
  if (/^(previous|prev|back|go back)( email| one| message)?$/.test(s))
    return { action: 'previous_email', params: {}, spoken_message: '' };

  // Reply in triage — no explicit recipient means "current email's sender".
  // "respond" / "reply" / "reply to them" / "respond to this one"
  if (/^(reply|respond|reply to (them|this|this one|him|her))$/.test(s))
    return { action: 'reply_email', params: {}, spoken_message: '' };
  // "reply (saying|about|with) <content>" — extract content, leave from blank
  const replyContent = s.match(/^(?:reply|respond)(?: to (?:them|this|this one|him|her))?\s+(?:saying|about|with|that)\s+(.+)$/);
  if (replyContent) {
    return { action: 'reply_email', params: { body: replyContent[1] }, spoken_message: '' };
  }
  // "tell them <content>" — reply with content
  const tellThem = s.match(/^(?:tell|say to) (?:them|him|her|this person)\s+(?:that\s+)?(.+)$/);
  if (tellThem) {
    return { action: 'reply_email', params: { body: tellThem[1] }, spoken_message: '' };
  }

  // Greetings
  if (/^(hi|hello|hey|hey tyto|hi tyto|hello tyto|good morning|good afternoon|good evening|howdy|what'?s up|sup)/.test(s))
    return { action: 'greeting', params: {}, spoken_message: "Hey! I'm ready when you are." };

  // Repeat last response
  if (/^(repeat|say that again|again|what did you say|pardon|can you repeat)/.test(s))
    return { action: 'repeat', params: {}, spoken_message: '' };

  // Help
  if (/^(help|help me|what can you do|what do you do|capabilities|commands|how do i use|what are your|what can i say|what do i say|what are my options|options|i'?m lost|i'?m stuck|i don'?t know what to say)/.test(s))
    return { action: 'help', params: {}, spoken_message: '' };

  // Voice speed — faster
  if (/^(faster|speed up|speed it up|talk faster|go faster|read faster|speak faster|more speed)$/.test(s))
    return { action: 'speak_faster', params: {}, spoken_message: '' };
  // Voice speed — slower
  if (/^(slower|slow down|talk slower|go slower|read slower|speak slower|less speed)$/.test(s))
    return { action: 'speak_slower', params: {}, spoken_message: '' };
  // Voice cycling
  if (/^(change|switch|cycle|next|new|different|another)\s+(the\s+)?voice$/.test(s) || /^(try|use)\s+(a|another)\s+voice$/.test(s))
    return { action: 'change_voice', params: {}, spoken_message: '' };

  // Restart onboarding — replay the welcome tour. Match any phrase that
  // mentions the tour by any of its names, in any verb form.
  if (/(restart|redo|reset|replay|rerun|do|run|start|play|show)(\s+(me|us))?(\s+(the|my))?\s+(onboarding|welcome|tour|intro|introduction|tutorial|walkthrough)( again| over)?$/.test(s))
    return { action: 'restart_onboarding', params: {}, spoken_message: '' };
  // Bare "tour again" / "onboarding again" / "tutorial again"
  if (/^(the\s+)?(onboarding|welcome|tour|intro|introduction|tutorial|walkthrough)\s+again$/.test(s))
    return { action: 'restart_onboarding', params: {}, spoken_message: '' };
  // "Walk me through it again" / "teach me again"
  if (/^(walk|take)\s+me\s+through\s+(it|tyto|the app)\s+again$/.test(s))
    return { action: 'restart_onboarding', params: {}, spoken_message: '' };

  // Exit / end conversation
  if (/^(stop|stop listening|goodbye|bye|bye tyto|exit|quit|that'?s all|nevermind|never mind|i'?m done|all done|done)( for now)?\.?$/.test(s))
    return { action: 'exit', params: {}, spoken_message: '' };

  return null;
}

export async function parseIntent(
  transcript: string,
  context?: { lastUserText: string; lastResponse: string },
): Promise<Intent> {
  const local = localMatch(transcript);
  if (local) return local;

  const contextBlock = context?.lastUserText
    ? `\n\nRecent context:\nUser previously said: "${context.lastUserText}"\nTyto responded: "${context.lastResponse}"`
    : '';

  try {
    const res = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: ANTHROPIC_HEADERS,
      body: JSON.stringify({
        model: HAIKU_MODEL,
        max_tokens: 256,
        // Structured system blocks so the long, stable SYSTEM_PROMPT can be
        // cached (~90% discount on cache hits when it crosses the threshold).
        // Per-turn context block is kept separate and NOT cached.
        system: [
          { type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } },
          ...(contextBlock ? [{ type: 'text', text: contextBlock }] : []),
        ],
        messages: [{ role: 'user', content: `User said: "${transcript}"` }],
      }),
    });

    const data = await res.json();

    if (res.status === 429 || data?.error?.type === 'rate_limit_error' || data?.error?.type === 'overloaded_error') {
      return {
        action: 'unknown',
        params: {},
        spoken_message: "I'm thinking a little slowly right now. Give me a few seconds and try again.",
      };
    }

    const text: string = data.content?.[0]?.text ?? '';
    const clean = text.replace(/```json|```/g, '').trim();
    return JSON.parse(clean) as Intent;
  } catch (e) {
    // RN fetch throws TypeError("Network request failed") when offline — tell
    // the user it's their connection, not their command, so they don't keep
    // rephrasing into a dead network.
    const offline = e instanceof TypeError;
    return {
      action: 'unknown',
      params: {},
      spoken_message: offline
        ? "I can't reach the internet right now. Check your connection and try again."
        : "I had trouble with that one. Try saying it a different way.",
    };
  }
}

const AUDIO_SYSTEM_PROMPT = `You are Tyto, a voice-first AI assistant for blind and visually impaired users. The user spoke a voice command. Transcribe it, then parse the intent.

Return ONLY valid JSON with no markdown or code blocks:
{
  "transcript": "<exact words the user spoke>",
  "action": "read_emails" | "read_email" | "read_full" | "next_email" | "previous_email" | "connect_gmail" | "compose_email" | "reply_email" | "greeting" | "repeat" | "help" | "restart_onboarding" | "speak_faster" | "speak_slower" | "change_voice" | "sign_out" | "delete_data" | "privacy" | "exit" | "unknown",
  "params": {
    // read_emails:   { "filter": "unread" | "all" | "from:<name>" }
    // read_email:    { "index": "<0-based position as string: '0' = first, '1' = second, '2' = third>" }
    // read_full:     {}   ← "read it in full" / "the whole thing" after a summary
    // compose_email: { "to": "<name or email>", "subject": "<subject>", "body": "<body>" }
    // reply_email:   { "from": "<name>", "body": "<what to say>" }
    // others:        {}
  },
  "spoken_message": "<what Tyto says aloud, 1-2 sentences, no visual metaphors>"
}

For anything Tyto can't do (weather, web search, general questions), use "unknown" with a spoken_message that briefly says what Tyto CAN do instead.`;

// ─── Email summarizer ─────────────────────────────────────────────────────────

const SUMMARIZE_SYSTEM = `You summarize emails for a blind user who is listening, not reading. Output is spoken aloud.

Hard rules:
- Output ONE sentence, max 25 words.
- Plain prose. No markdown, quotes, asterisks, lists, or links.
- No commentary like "this email says" or "the sender wrote".
- Lead with the actionable item or the essence — what they need to know or decide.
- Skip greetings, signoffs, signatures, disclaimers, footers, unsubscribe text, tracking pixels.
- Skip quoted reply chains; only summarize the new message at the top.
- If transactional (receipt, shipping, alert): state the action + one key detail (amount, date, item).
- If it requires a reply: name what's being asked.
- If it's marketing/newsletter: lead with the topic (e.g., "Newsletter: ...").
- If the email is genuinely empty or only contains an image: say "Image-only email — no readable text."

Examples:

Email subject: "Your Amazon order has shipped"
Body: "Hi Sam, your order #112-3344 (Sony WH-1000XM5 headphones) has shipped via UPS. Track at https://... Arrives Tuesday Nov 19. Thanks for shopping with us, the Amazon team. ..."
Summary: Amazon shipped your Sony headphones; arriving Tuesday November 19.

Email subject: "Coffee Thursday?"
Body: "Hey! It's been a while — want to grab coffee at Maman on Thursday at 3pm? Let me know. — Sarah"
Summary: Sarah's asking if you want coffee at Maman this Thursday at 3 PM.

Email subject: "Weekly digest — TechCrunch"
Body: "This week's top stories: 1) OpenAI launches... 2) Stripe acquires... 3) ..."
Summary: Newsletter: TechCrunch's weekly digest, with OpenAI, Stripe, and other top stories.

Email subject: "Re: Q4 review"
Body: "Sounds good, let's lock it in for Friday at 2."
Summary: Confirms Friday at 2 for the Q4 review.`;

// If the cleaned body is shorter than this, just read it verbatim — summary adds latency
// and likely won't compress further. 400 chars ≈ 3-4 sentences, which is short enough
// to read as-is. Above that we get real value from compressing to a single sentence.
export const SUMMARY_MIN_CHARS = 400;

export async function summarizeEmail(
  subject: string,
  body: string,
): Promise<string> {
  if (!body) return '';
  if (body.length < SUMMARY_MIN_CHARS) return body;

  try {
    const res = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: ANTHROPIC_HEADERS,
      body: JSON.stringify({
        // Haiku here on purpose: summarization is high-volume (every email read),
        // and the quality gap vs Sonnet is small for rote distillation tasks.
        // Sonnet is reserved for draft + edit, where the user judges the output harshly.
        model: HAIKU_MODEL,
        max_tokens: 120,
        system: [
          { type: 'text', text: SUMMARIZE_SYSTEM, cache_control: { type: 'ephemeral' } },
        ],
        messages: [
          { role: 'user', content: `Subject: ${subject}\n\n${body}` },
        ],
      }),
    });

    if (!res.ok) return truncate(body, 400);
    const data = await res.json();
    const text: string = data.content?.[0]?.text ?? '';
    const clean = text.trim().replace(/^"|"$/g, '');
    return clean || truncate(body, 400);
  } catch {
    return truncate(body, 400);
  }
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max).trim() + '…' : s;
}

// ─── Email drafting (compose) ────────────────────────────────────────────────

const DRAFT_SYSTEM = `You polish voice-dictated emails. You are a copy editor, NOT a creative writer.

The user spoke their email out loud. Their speech may include filler words ("um", "uh", "like", "you know"), false starts, restarts, and casual phrasing. Your job is to CLEAN UP what they said, keep their voice, and never add ideas or details they didn't mention.

You receive:
- recipient: the recipient's first name
- topic: WHAT THE USER SAID OUT LOUD — voice transcription, possibly messy

Hard rules:
- KEEP the user's voice and roughly the same length. If they said 3 sentences, output 3 sentences. Don't expand.
- DON'T add ideas, examples, details, or content the user didn't speak. No inventing.
- REMOVE filler: "um", "uh", "like", "you know", "I mean", repeated words, false starts.
- FIX obvious grammar but DON'T formalize casual speech. If they spoke casually, write casually.
- STRIP meta-phrasing: "tell him", "say that", "the email should say", "let them know", "mention that" — use only what follows.
- DON'T add a greeting unless the user spoke one ("hey emmanuel"). If they didn't, just start with the content.
- DON'T add a signoff or signature.
- DON'T add corporate filler ("hope this finds you well", "as per our discussion", "please let me know if you have any questions").
- WRITE in first person ("I'll be late"), never narrate ("the sender will be late").
- If the topic is JUST a bare keyword ("productivity"), write a single short line asking the recipient about it — DON'T invent paragraphs of content.

Subject rules: 3-7 words, sentence case, no quotes, no "Re:" or "Email about".

Return JSON only: { "subject": "...", "body": "..." }

Examples:

[Filler removal, light cleanup, keep voice]
recipient="Emmanuel", topic="uh hey emmanuel um yeah just wanted to say like the project's going well and uh i'll send you the report tomorrow"
{"subject":"Project update","body":"Hey Emmanuel, just wanted to say the project's going well. I'll send you the report tomorrow."}

[Meta strip, no invented greeting]
recipient="Sarah", topic="tell her I can't make dinner tonight, push to next week"
{"subject":"Dinner tonight","body":"I can't make dinner tonight. Can we push to next week?"}

[Keep casual tone, no formalization]
recipient="Manu", topic="hey man what's up wanted to grab coffee tomorrow at 3 you down"
{"subject":"Coffee tomorrow?","body":"Hey man, what's up — wanted to grab coffee tomorrow at 3. You down?"}

[Bare topic — short question, no invented content]
recipient="Dad", topic="productivity"
{"subject":"Productivity","body":"Hey Dad, wanted to chat about productivity. What's been working for you lately?"}

[Restart cleanup]
recipient="Sarah", topic="i wanted to no actually i wanted to ask if you um can review the report by friday"
{"subject":"Report review","body":"Hey Sarah, wanted to ask if you can review the report by Friday."}

[Stay casual, even when slangy]
recipient="manu", topic="bro the meeting was a disaster lol can we hop on a call tomorrow morning"
{"subject":"Yesterday's meeting","body":"Bro, the meeting was a disaster lol. Can we hop on a call tomorrow morning?"}

[The user already said it cleanly — minimal edits]
recipient="Emmanuel", topic="hey emmanuel, just confirming I'll be at the office at 9 tomorrow"
{"subject":"Tomorrow at 9","body":"Hey Emmanuel, just confirming I'll be at the office at 9 tomorrow."}`;

const EDIT_SYSTEM = `You revise email drafts based on voice edit instructions.

You receive a JSON object with the current subject, current body, and an instruction the user spoke.

Return JSON only:
{ "subject": "<new or unchanged subject>", "body": "<new or unchanged body>" }

Apply the instruction directly to the draft. Examples of what instructions look like:
- "make it shorter" → trim sentences, keep the point
- "more casual" → simplify, drop formal phrases
- "more formal" → tighten language, no contractions
- "change 3pm to 4pm" → find time references and update
- "add that I'll bring snacks" → append naturally
- "remove the greeting" → drop the "Hey X," line
- "say it's urgent" → adjust subject/body to convey urgency

Keep the recipient name in the greeting unless asked to remove it.
Output JSON only — no commentary, no markdown fences.`;

function parseDraftJson(raw: string): { subject: string; body: string } | null {
  const clean = raw.replace(/```json|```/g, '').trim();
  try {
    const parsed = JSON.parse(clean);
    if (typeof parsed?.subject === 'string' && typeof parsed?.body === 'string') {
      return { subject: parsed.subject.trim(), body: parsed.body.trim() };
    }
  } catch {}
  return null;
}

export async function draftEmail(opts: {
  recipient: string;
  topic: string;
}): Promise<{ subject: string; body: string } | null> {
  try {
    const res = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: ANTHROPIC_HEADERS,
      body: JSON.stringify({
        // Sonnet for drafts (user-judged output) up to the per-session cap,
        // then Haiku fallback so cost-per-conversation stays bounded.
        model: pickDraftModel(),
        // 300 tokens ≈ 5-sentence email body + subject. Tight cap = forces
        // concise drafts and lowers per-call cost.
        max_tokens: 300,
        system: [{ type: 'text', text: DRAFT_SYSTEM, cache_control: { type: 'ephemeral' } }],
        messages: [{
          role: 'user',
          content: `recipient: ${opts.recipient}\ntopic: ${opts.topic}`,
        }],
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return parseDraftJson(data.content?.[0]?.text ?? '');
  } catch {
    return null;
  }
}

export async function editDraft(
  currentSubject: string,
  currentBody: string,
  instruction: string,
): Promise<{ subject: string; body: string } | null> {
  try {
    const res = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: ANTHROPIC_HEADERS,
      body: JSON.stringify({
        // Haiku here too — applying a targeted edit ("make it shorter", "change time to 4pm")
        // is rote, not creative. Sonnet doesn't add value worth its 3x cost.
        model: HAIKU_MODEL,
        max_tokens: 500,
        system: [{ type: 'text', text: EDIT_SYSTEM, cache_control: { type: 'ephemeral' } }],
        messages: [{
          role: 'user',
          content: JSON.stringify({ subject: currentSubject, body: currentBody, instruction }),
        }],
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return parseDraftJson(data.content?.[0]?.text ?? '');
  } catch {
    return null;
  }
}

export async function parseIntentFromAudio(
  base64: string,
  context?: { lastUserText: string; lastResponse: string },
): Promise<Intent & { transcript: string }> {
  const contextBlock = context?.lastUserText
    ? `\n\nRecent context — user previously said: "${context.lastUserText}" and Tyto responded: "${context.lastResponse}"`
    : '';

  try {
    const res = await fetch(GEMINI_AUDIO_URL, {
      method: 'POST',
      headers: GEMINI_HEADERS,
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: AUDIO_SYSTEM_PROMPT + contextBlock },
            { inline_data: { mime_type: 'audio/mp4', data: base64 } },
          ],
        }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 256 },
      }),
    });

    const data = await res.json();

    if (res.status === 429 || data?.error?.status === 'RESOURCE_EXHAUSTED') {
      return {
        action: 'unknown',
        params: {},
        spoken_message: "I'm thinking a little slowly right now. Give me a few seconds and try again.",
        transcript: '',
      };
    }

    const text: string = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    const clean = text.replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(clean) as Intent & { transcript: string };

    // Run transcript through local matcher first — no quota cost
    const local = localMatch(parsed.transcript ?? '');
    if (local) return { ...local, transcript: parsed.transcript ?? '' };

    return parsed;
  } catch {
    return {
      action: 'unknown',
      params: {},
      spoken_message: "I didn't catch that. Please try again.",
      transcript: '',
    };
  }
}
