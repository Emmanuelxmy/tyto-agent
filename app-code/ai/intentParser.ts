const GEMINI_TEXT_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash-lite:generateContent?key=${process.env.EXPO_PUBLIC_GEMINI_API_KEY}`;
const GEMINI_AUDIO_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${process.env.EXPO_PUBLIC_GEMINI_API_KEY}`;

export type IntentAction =
  | 'read_emails'
  | 'compose_email'
  | 'reply_email'
  | 'settings'
  | 'greeting'
  | 'tell_time'
  | 'repeat'
  | 'help'
  | 'general_knowledge'
  | 'unknown';

export interface Intent {
  action: IntentAction;
  params: Record<string, string>;
  spoken_message: string;
}

const SYSTEM_PROMPT = `You are Tyto, a voice-first AI assistant for blind and visually impaired users. Responses are spoken aloud — keep them short, warm, and natural (1-2 sentences max). No visual metaphors.

Parse the user's voice command and return ONLY valid JSON with no markdown or code blocks:
{
  "action": "read_emails" | "compose_email" | "reply_email" | "settings" | "greeting" | "tell_time" | "repeat" | "help" | "general_knowledge" | "unknown",
  "params": {
    // read_emails:      { "filter": "unread" | "all" | "from:<name>" }
    // compose_email:    { "to": "<name or email>", "subject": "<subject>", "body": "<body>" }
    // settings:         { "command": "slower" | "faster" | "change_voice" | "done" }
    // general_knowledge:{ "answer": "<spoken answer, 1-2 sentences>" }
    // others:           {}
  },
  "spoken_message": "<what Tyto says aloud>"
}

Use general_knowledge for questions, facts, maths, and anything conversational that doesn't map to another action.
For unknown: spoken_message = "I didn't catch that. Try saying: read my emails, compose an email, what time is it, or ask me anything."`;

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
  if (/^(hi|hello|hey|hey tyto|hi tyto|hello tyto|good morning|good afternoon|good evening|howdy|what'?s up|sup)/.test(s))
    return { action: 'greeting', params: {}, spoken_message: "Hey! I'm ready when you are." };

  // Time & date — handled locally, no API needed
  if (/what (time|is the time|is it)|current time|tell me the time/.test(s))
    return { action: 'tell_time', params: { mode: 'time' }, spoken_message: '' };
  if (/what (day|date|is today|is the date)|today'?s (date|day)|current date/.test(s))
    return { action: 'tell_time', params: { mode: 'date' }, spoken_message: '' };
  if (/what (time and date|date and time)|time and date|date and time/.test(s))
    return { action: 'tell_time', params: { mode: 'both' }, spoken_message: '' };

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
  "action": "read_emails" | "compose_email" | "reply_email" | "settings" | "greeting" | "tell_time" | "repeat" | "help" | "general_knowledge" | "unknown",
  "params": {
    // read_emails:      { "filter": "unread" | "all" | "from:<name>" }
    // compose_email:    { "to": "<name or email>", "subject": "<subject>", "body": "<body>" }
    // settings:         { "command": "slower" | "faster" | "change_voice" | "done" }
    // general_knowledge:{ "answer": "<spoken answer, 1-2 sentences>" }
    // others:           {}
  },
  "spoken_message": "<what Iris says aloud, 1-2 sentences, no visual metaphors>"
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
