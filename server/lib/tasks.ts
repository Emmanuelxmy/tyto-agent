import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';

// Haiku is fast and cheap enough to sit in the middle of a spoken
// conversation (a typical call is a few hundredths of a cent). Change it here
// if you ever want richer drafts.
export const MODEL = 'claude-haiku-5-5';

const client = new Anthropic({ timeout: 20_000, maxRetries: 1 });

// ─── Request shapes ──────────────────────────────────────────────────────────

const short = (max: number) => z.string().trim().max(max);

export const TaskRequest = z.discriminatedUnion('task', [
  z.object({
    task: z.literal('interpret'),
    text: short(1500).min(1),
    asked: short(500).default(''),
    situation: short(500).default(''),
  }),
  z.object({
    task: z.literal('confirm'),
    text: short(1500).min(1),
    subject: short(300),
    body: short(6000),
  }),
  z.object({
    task: z.literal('draft'),
    dictation: short(6000).min(1),
    isReply: z.boolean().default(false),
  }),
  z.object({
    task: z.literal('revise'),
    subject: short(300),
    body: short(6000),
    instruction: short(1500).min(1),
    isReply: z.boolean().default(false),
  }),
]);
export type TaskRequest = z.infer<typeof TaskRequest>;

// ─── Output schemas ──────────────────────────────────────────────────────────

const COMMAND_KINDS = [
  'check_inbox', 'continue', 'open', 'find', 'open_latest', 'open_current', 'next', 'previous',
  'reread', 'reply', 'compose', 'archive', 'trash', 'undo', 'repeat', 'help', 'faster', 'slower',
  'change_voice', 'sign_out', 'delete_data', 'privacy', 'subscription', 'yes', 'no', 'thanks', 'goodbye', 'greeting',
  'answer', 'unknown',
] as const;

const Interpretation = z.object({
  kind: z.enum(COMMAND_KINDS),
  number: z.number().int().nullable(),
  name: z.string().nullable(),
  text: z.string().nullable(),
  say: z.string().nullable(),
});

const ConfirmDecision = z.object({
  kind: z.enum(['send', 'cancel', 'read_back', 'revise', 'start_over', 'unclear']),
  instruction: z.string().nullable(),
});

const Draft = z.object({ subject: z.string(), body: z.string() });

// ─── Prompts ─────────────────────────────────────────────────────────────────

const INTERPRET_SYSTEM = `You work out what someone means when they talk to Tyto, a voice assistant for Gmail used mostly by blind and low-vision people. They speak; a speech recognizer transcribes it, sometimes badly ("tighto" is Tyto, "mama" might be the name Manu). Use the situation and Tyto's last question to recover what they meant.

Pick exactly one kind:
- check_inbox: hear the list of unread email ("what's new", "go through my mail").
- continue: hear more of the list, or keep reading a long email.
- open: open an email from the list just read, by position. Put the 1-based position in number ("the third one" = 3).
- find: look for email from someone and/or about something, anywhere in their mail. name = who it's from (a person or company), text = the topic in a few search words ("did the landlord ever reply about the deposit" → name "landlord", text "deposit"; "find the flight confirmation" → text "flight confirmation"). Leave name or text null if not given.
- open_latest: read the newest email.
- open_current: read the email being talked about now ("read it", "what does it say").
- next / previous: move through the list.
- reread: read the open email again from the start.
- reply: reply to an email. name = who, only if they named someone other than the open email's sender. text = what to say, if they said it.
- compose: write a new email. name = recipient as spoken (or an email address). text = what the email should say, if they said it.
- archive / trash / undo: act on the open email, or undo the last such action.
- repeat: hear Tyto's last line again.
- help, faster, slower, change_voice, sign_out, delete_data, privacy, thanks, greeting, goodbye.
- subscription: manage or cancel their Tyto subscription.
- yes / no: a plain answer to a question Tyto just asked.
- answer: a question you can fully answer from the situation alone. Put the spoken answer in say.
- unknown: anything else. Put one short, friendly spoken sentence in say that explains what Tyto can do instead. Tyto can only read, reply to, write, archive and trash Gmail.

For text: keep the person's own words for the message itself, minus instructions to you. "Tell her I'll be there at six" → "I'll be there at six". Do not polish it; that happens later.
Leave number, name, text and say null when they don't apply. say is spoken aloud: plain words, no lists, no formatting, under 30 words.`;

const CONFIRM_SYSTEM = `Tyto just read a draft email aloud and asked "Send it, change it, or cancel?". Classify the person's spoken reply.
- send: they clearly want it sent now.
- cancel: throw the draft away.
- read_back: hear the draft again.
- start_over: dictate the message again from scratch.
- revise: they want something changed. Put the change in instruction, in their words ("make it shorter", "say Friday instead of Thursday", "add that I'll bring snacks").
- unclear: you can't tell. Never guess send.`;

const DRAFT_SYSTEM = `You turn a voice-dictated email into clean text. You are a careful copy editor, not a writer.

The person spoke their message aloud. You see only their words — not the recipient or any earlier email. The transcript may contain filler ("um", "like", "you know"), false starts, repeated words, recognizer mistakes and instructions to you ("tell him", "say that", "make sure to mention").

Rules:
- Keep their voice, tone and length. Casual stays casual. Three sentences stay about three sentences.
- Never add facts, plans, details, greetings, sign-offs or pleasantries they didn't say. No "Hope you're well", no "Best regards", no name signature.
- Remove filler and false starts; fix grammar, capitalization and punctuation; fix obvious recognizer mistakes when the meaning is clear.
- Turn instructions into the message itself: "tell him I'm running late" → "I'm running late."
- Write in the first person, as the sender.
- Include a greeting only if they spoke one.
- If they only gave a topic ("dinner on Friday"), write one short natural line about it ("Are we still on for dinner on Friday?").
- For a reply, write only what they said; don't guess at what they're replying to.
- Subject: 2 to 7 words, sentence case, no quotes, no "Re:". For replies the subject is ignored, but still provide one.`;

const REVISE_SYSTEM = `You apply a spoken edit instruction to an email draft and return the full updated draft.
Change only what the instruction asks; keep everything else as it is. The subject may be empty (for replies); then return it empty. Don't add sign-offs or details that weren't asked for. Instructions like "make it shorter", "more formal", "say Friday instead", "add that I'll bring snacks", "change the subject to lunch plans" are typical. If the draft is a reply, keep the subject unchanged.`;

// ─── Calls ───────────────────────────────────────────────────────────────────

export class RefusedError extends Error {}

async function ask<T extends z.ZodType>(system: string, user: string, schema: T): Promise<z.infer<T>> {
  const message = await client.messages.parse({
    model: MODEL,
    max_tokens: 1500,
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: user }],
    output_config: { effort: 'low', format: zodOutputFormat(schema) },
  });
  if (message.stop_reason === 'refusal') throw new RefusedError('refused');
  if (message.parsed_output == null) throw new Error(`no parsed output (stop_reason=${message.stop_reason})`);
  console.log(JSON.stringify({ at: 'ai', in: message.usage.input_tokens, out: message.usage.output_tokens, cached: message.usage.cache_read_input_tokens ?? 0 }));
  return message.parsed_output as z.infer<T>;
}

export async function runTask(req: TaskRequest): Promise<unknown> {
  switch (req.task) {
    case 'interpret':
      return ask(
        INTERPRET_SYSTEM,
        `Situation: ${req.situation || 'Nothing is open.'}\nTyto just asked: ${req.asked || '(nothing in particular)'}\nThe person said: ${req.text}`,
        Interpretation,
      );
    case 'confirm':
      return ask(CONFIRM_SYSTEM, `Draft subject: ${req.subject}\nDraft body: ${req.body}\n\nTheir reply: ${req.text}`, ConfirmDecision);
    case 'draft':
      return ask(DRAFT_SYSTEM, `${req.isReply ? 'This is a reply.\n' : ''}Dictated message:\n"""\n${req.dictation}\n"""`, Draft);
    case 'revise':
      return ask(
        REVISE_SYSTEM,
        `${req.isReply ? 'This draft is a reply.\n' : ''}Subject: ${req.subject}\nBody:\n"""\n${req.body}\n"""\n\nInstruction: ${req.instruction}`,
        Draft,
      );
  }
}

export async function checkModel(): Promise<boolean> {
  try {
    await client.models.retrieve(MODEL);
    return true;
  } catch {
    return false;
  }
}
