const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${process.env.EXPO_PUBLIC_GEMINI_API_KEY}`;

export type IntentAction =
  | 'read_emails'
  | 'compose_email'
  | 'reply_email'
  | 'settings'
  | 'greeting'
  | 'unknown';

export interface Intent {
  action: IntentAction;
  params: Record<string, string>;
  spoken_message: string;
}

const SYSTEM_PROMPT = `You are Iris, a voice-first AI assistant for blind and visually impaired users. Responses are spoken aloud — keep them short, warm, and natural (1-2 sentences max). No visual metaphors.

Parse the user's voice command and return ONLY valid JSON with no markdown or code blocks:
{
  "action": "read_emails" | "compose_email" | "reply_email" | "settings" | "greeting" | "unknown",
  "params": {
    // read_emails:   { "filter": "unread" | "all" | "from:<name>" }
    // compose_email: { "to": "<name or email>", "subject": "<subject>", "body": "<body>" }
    // settings:      { "command": "slower" | "faster" | "change_voice" | "done" }
    // others:        {}
  },
  "spoken_message": "<what Iris says aloud>"
}

For unknown: spoken_message = "I didn't catch that. Try saying: read my emails, or compose an email to someone."`;

// Catches common commands instantly — no network needed.
function localMatch(t: string): Intent | null {
  const s = t.toLowerCase().trim();

  // Read emails — many natural phrasings
  if (/read (my )?(emails?|inbox|messages?)|check (my )?(emails?|inbox|email)|any (new )?emails?|unread emails?|do i have (any )?emails?|show (my )?emails?|get (my )?emails?|new emails?|my emails?/.test(s))
    return { action: 'read_emails', params: { filter: 'unread' }, spoken_message: '' };

  // Compose email — basic trigger (Gemini fills in details if quota available, else Iris asks)
  if (/^(compose|write|send|create|new) (an? )?(email|message|mail)/.test(s) || /email (to|someone)/.test(s))
    return { action: 'compose_email', params: {}, spoken_message: '' };

  // Reply
  if (/^reply/.test(s) || /reply to/.test(s))
    return { action: 'reply_email', params: {}, spoken_message: '' };

  // Settings — speed
  if (/\bslower\b/.test(s) || /slow(er)? (down|speed|voice)/.test(s) || /speak(ing)? slow/.test(s))
    return { action: 'settings', params: { command: 'slower' }, spoken_message: '' };
  if (/\bfaster\b/.test(s) || /speed up/.test(s) || /speak(ing)? fast/.test(s) || /chang(e|ing) speak(ing)? speed/.test(s))
    return { action: 'settings', params: { command: 'faster' }, spoken_message: '' };

  // Settings — voice / done
  if (/change (voice|the voice)|new voice|different voice/.test(s))
    return { action: 'settings', params: { command: 'change_voice' }, spoken_message: '' };
  if (/^done$|^close settings$|^exit settings$|^back$/.test(s))
    return { action: 'settings', params: { command: 'done' }, spoken_message: '' };

  // Greetings
  if (/^(hi|hello|hey|hey iris|hi iris|hello iris|good morning|good afternoon|good evening|howdy|what'?s up|sup)/.test(s))
    return { action: 'greeting', params: {}, spoken_message: "Hey! I'm ready when you are." };

  return null;
}

export async function parseIntent(transcript: string): Promise<Intent> {
  const local = localMatch(transcript);
  if (local) return local;

  try {
    const res = await fetch(GEMINI_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `${SYSTEM_PROMPT}\n\nUser said: "${transcript}"` }] }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 256 },
      }),
    });

    const data = await res.json();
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
