const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash-lite:generateContent?key=${process.env.EXPO_PUBLIC_GEMINI_API_KEY}`;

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

export async function parseIntent(transcript: string): Promise<Intent> {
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
