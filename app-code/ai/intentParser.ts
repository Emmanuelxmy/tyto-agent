const GEMINI_TEXT_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash-lite:generateContent?key=${process.env.EXPO_PUBLIC_GEMINI_API_KEY}`;
const GEMINI_AUDIO_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${process.env.EXPO_PUBLIC_GEMINI_API_KEY}`;

export type IntentAction =
  | 'read_emails'
  | 'read_email'
  | 'next_email'
  | 'previous_email'
  | 'connect_gmail'
  | 'compose_email'
  | 'reply_email'
  | 'greeting'
  | 'repeat'
  | 'help'
  | 'unknown';

export interface Intent {
  action: IntentAction;
  params: Record<string, string>;
  spoken_message: string;
}

const SYSTEM_PROMPT = `You are Tyto, a voice-first AI assistant for blind and visually impaired users. Responses are spoken aloud — keep them short, warm, and natural (1-2 sentences max). No visual metaphors.

Parse the user's voice command and return ONLY valid JSON with no markdown or code blocks:
{
  "action": "read_emails" | "read_email" | "next_email" | "previous_email" | "connect_gmail" | "compose_email" | "reply_email" | "greeting" | "repeat" | "help" | "unknown",
  "params": {
    // read_emails:   { "filter": "unread" | "all" | "from:<name>" }
    // read_email:    { "index": "<0-based position as string: '0' = first, '1' = second, '2' = third>" }
    // compose_email: { "to": "<name or email>", "subject": "<subject>", "body": "<body>" }
    // others:        {}
  },
  "spoken_message": "<what Tyto says aloud>"
}

For unknown: spoken_message = "I didn't catch that. Try saying: read my emails or compose an email."`;

// Handles common commands instantly — no network needed.
export function localMatch(t: string): Intent | null {
  const s = t.toLowerCase().trim();

  // Read emails
  if (/read (my )?(emails?|inbox|messages?)|check (my )?(emails?|inbox|email)|any (new )?emails?|unread emails?|do i have (any )?emails?|show (my )?emails?|get (my )?emails?|new emails?|my emails?/.test(s))
    return { action: 'read_emails', params: { filter: 'unread' }, spoken_message: '' };

  // Compose
  if (/^(compose|write|send|create|new) (an? )?(email|message|mail)/.test(s) || /email (to|someone)/.test(s))
    return { action: 'compose_email', params: {}, spoken_message: '' };

  // Reply
  if (/^reply/.test(s) || /reply to/.test(s))
    return { action: 'reply_email', params: {}, spoken_message: '' };

  // Connect Gmail
  if (/connect (gmail|email|google)|link gmail|add gmail/.test(s))
    return { action: 'connect_gmail', params: {}, spoken_message: '' };

  // Read a specific email by position
  if (/^(open|read) (it|that)$/.test(s) || /^read (the )?(first|1st|one)\b/.test(s))
    return { action: 'read_email', params: { index: '0' }, spoken_message: '' };
  if (/^read (the )?(second|2nd|two)\b/.test(s))
    return { action: 'read_email', params: { index: '1' }, spoken_message: '' };
  if (/^read (the )?(third|3rd|three)\b/.test(s))
    return { action: 'read_email', params: { index: '2' }, spoken_message: '' };

  // Email navigation
  if (/^next( email| one| message)?$/.test(s))
    return { action: 'next_email', params: {}, spoken_message: '' };
  if (/^(previous|prev)( email| one| message)?$/.test(s) || /^go back$/.test(s))
    return { action: 'previous_email', params: {}, spoken_message: '' };

  // Greetings
  if (/^(hi|hello|hey|hey tyto|hi tyto|hello tyto|good morning|good afternoon|good evening|howdy|what'?s up|sup)/.test(s))
    return { action: 'greeting', params: {}, spoken_message: "Hey! I'm ready when you are." };

  // Repeat last response
  if (/^(repeat|say that again|again|what did you say|pardon|can you repeat)/.test(s))
    return { action: 'repeat', params: {}, spoken_message: '' };

  // Help
  if (/^(help|what can you do|what do you do|capabilities|commands|how do i use|what are your)/.test(s))
    return { action: 'help', params: {}, spoken_message: '' };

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
    const res = await fetch(GEMINI_TEXT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `${SYSTEM_PROMPT}${contextBlock}\n\nUser said: "${transcript}"` }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 256 },
      }),
    });

    const data = await res.json();

    if (res.status === 429 || data?.error?.status === 'RESOURCE_EXHAUSTED') {
      return {
        action: 'unknown',
        params: {},
        spoken_message: "I'm over my AI quota right now. Try a simpler command or wait a bit.",
      };
    }

    const text: string = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    const clean = text.replace(/```json|```/g, '').trim();
    return JSON.parse(clean) as Intent;
  } catch {
    return {
      action: 'unknown',
      params: {},
      spoken_message: "Something went wrong. Please try again.",
    };
  }
}

const AUDIO_SYSTEM_PROMPT = `You are Tyto, a voice-first AI assistant for blind and visually impaired users. The user spoke a voice command. Transcribe it, then parse the intent.

Return ONLY valid JSON with no markdown or code blocks:
{
  "transcript": "<exact words the user spoke>",
  "action": "read_emails" | "read_email" | "next_email" | "previous_email" | "connect_gmail" | "compose_email" | "reply_email" | "greeting" | "repeat" | "help" | "unknown",
  "params": {
    // read_emails:   { "filter": "unread" | "all" | "from:<name>" }
    // read_email:    { "index": "<0-based position as string: '0' = first, '1' = second, '2' = third>" }
    // compose_email: { "to": "<name or email>", "subject": "<subject>", "body": "<body>" }
    // others:        {}
  },
  "spoken_message": "<what Tyto says aloud, 1-2 sentences, no visual metaphors>"
}

Use general_knowledge for questions, facts, maths, and anything conversational.`;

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
      headers: { 'Content-Type': 'application/json' },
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
        spoken_message: "I'm over my AI quota right now. A new API key is needed to process voice.",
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
