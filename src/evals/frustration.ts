import type { AiClient } from '../ai/client';
import { Assistant } from '../brain/assistant';
import { FakeEmail, makeDeps } from '../brain/__tests__/fakes';
import type { Turn } from '../brain/types';
import { manners } from './harness';

// Fifty conversations by people who have never read Tyto's instructions:
// impatient, hesitant, interrupting, correcting themselves, vague, fed up,
// dictating at length, half-heard over a TV, or asking for something Tyto
// doesn't do. All people and mail are invented.
//
// The AI interpreter is unreachable throughout, so this measures what Tyto
// understands on the phone by itself. Drafting tidies capitalisation only, and
// a revision appends the instruction in brackets, so a check can see that an
// edit reached the draft without anyone inventing the result.

const chen: FakeEmail = { id: 'chen', threadId: 't-chen', from: 'Alex Chen <alex.chen@work.com>', subject: 'Plans', minutesAgo: 40,
  body: 'Hi! Thanks for sending the plans over. Does Friday at four work for you to go through them? Cheers, Alex' };
const school: FakeEmail = { id: 'school', from: 'Lincoln School <office@lincoln.edu>', subject: 'Field trip form', minutesAgo: 90,
  body: 'Dear families, the class is visiting the science museum this month. The signed permission form is due Friday. Lunch is provided.' };
const mom: FakeEmail = { id: 'mom', from: 'Mom <mom@family.net>', subject: 'Sunday', minutesAgo: 200,
  body: 'Are you still coming for lunch on Sunday? Let me know if you want me to pick you up.' };
const priya: FakeEmail = { id: 'priya', from: 'Priya Natarajan <priya@company.com>', subject: 'Q3 report', minutesAgo: 25,
  body: 'Can you send me the Q3 numbers by Wednesday? I need them before the board meeting.' };
const landlord: FakeEmail = { id: 'landlord', from: 'Greenway Properties <rent@greenway.example>', subject: 'Rent from March', minutesAgo: 600,
  body: 'This is to let you know that rent will increase by 40 dollars from March 1st. No action is needed.' };
const promo: FakeEmail = { id: 'promo', from: 'ShoeHut <deals@shoehut.example>', subject: '50% off everything', minutesAgo: 30, tab: 'promotions',
  body: 'Huge sale this weekend only. Use code SAVE50.' };
const rivera: FakeEmail = { id: 'rivera', from: 'Alex Rivera <alex@rivera-hardware.com>', subject: 'Your receipt', minutesAgo: 120,
  body: 'Thanks for stopping by. Your receipt for the paint is below. Total 42 dollars.' };

const DAY = [priya, chen, school, rivera, mom, landlord, promo];
const people = {
  sarah: [{ name: 'Sarah Jones', email: 'sarah@example.com', score: 9 }],
  priya: [{ name: 'Priya Natarajan', email: 'priya@company.com', score: 9 }],
};

export type Kind = 'impatient' | 'hesitant' | 'interrupting' | 'self-correcting' | 'ambiguous' | 'frustrated' | 'long dictation' | 'noisy' | 'incomplete' | 'unexpected' | 'target';

// A step is what the person says; '<cut>' is a tap while Tyto is talking (the
// line is not heard to the end); '<silence>' is saying nothing.
export interface Conversation {
  id: string;
  kind: Kind;
  goal: string;
  emails?: FakeEmail[];
  steps: string[];
  // The fewest things a person would need to say for this, in plain words.
  ideal: number;
  done: (r: Outcome) => boolean;
}

export interface Outcome {
  said: string[];          // everything Tyto said, in order
  sent: { to: string; body: string }[];
  actions: string[];
  draftAlive: boolean;
}

export interface Result {
  id: string;
  kind: Kind;
  goal: string;
  completed: boolean;
  turns: number;
  ideal: number;
  extraTurns: number;
  words: number;
  failures: number;        // "missed that", "not following", "just say send", "which email?"...
  repeats: number;         // Tyto said the same sentence twice in one conversation
  manners: string[];
  transcript: string[];
}

const FAILURE = /\b(?:missed that|not following|not getting|didn't catch|just say send|what would you like different|i'm missing it|reply to whose|which email\?|couldn't find|put it another way|still not sent)\b/i;
const sentTo = (to: string, body: RegExp) => (r: Outcome) => r.sent.length === 1 && r.sent[0].to === to && body.test(r.sent[0].body);
const heard = (re: RegExp) => (r: Outcome) => r.said.some((s) => re.test(s));
const nothingSent = (r: Outcome) => r.sent.length === 0;
const all = (...fs: ((r: Outcome) => boolean)[]) => (r: Outcome) => fs.every((f) => f(r));

export const CONVERSATIONS: Conversation[] = [
  // ── The CEO's target ──
  { id: 'target', kind: 'target', goal: 'Hear Alex\'s question, answer, change the answer, send', emails: DAY, ideal: 4,
    steps: ['Did Alex get back to me?', 'Tell him Thursday would be better.', 'Actually, make it Friday, but at five.', 'Perfect, send it.'],
    done: sentTo('alex.chen@work.com', /Thursday would be better.*Friday, but at five/) },

  // ── Impatient ──
  { id: 'imp-anything-new', kind: 'impatient', goal: 'Find out what matters', emails: DAY, ideal: 1, steps: ['anything new'], done: heard(/Priya/) },
  { id: 'imp-just-read', kind: 'impatient', goal: 'Hear the newest email', emails: DAY, ideal: 1, steps: ['just read me the newest one'], done: heard(/Q3 numbers/) },
  { id: 'imp-skip', kind: 'impatient', goal: 'Skip past the first email', emails: DAY, ideal: 2, steps: ['check my email', 'skip'], done: heard(/Alex Chen|Lincoln/) },
  { id: 'imp-send-fast', kind: 'impatient', goal: 'Reply and send with no ceremony', emails: DAY, ideal: 3,
    steps: ['what did Priya want', 'reply saying will do', 'yes send it'], done: sentTo('priya@company.com', /will do/i) },
  { id: 'imp-ok-send', kind: 'impatient', goal: '"ok send" sends a read-back draft', emails: DAY, ideal: 3,
    steps: ['what did Priya want', 'reply saying on it', 'ok send'], done: sentTo('priya@company.com', /on it/i) },
  { id: 'imp-yep-go', kind: 'impatient', goal: '"great, send that" sends', emails: DAY, ideal: 3,
    steps: ['read the one from mom', 'tell her yes I will be there', 'great, send that'], done: sentTo('mom@family.net', /yes i will be there/i) },
  // A readback cut short still counts as read out; one that never played does not.
  { id: 'imp-cut-readback', kind: 'impatient', goal: 'Cuts the readback off, then sends', emails: DAY, ideal: 3,
    steps: ['read the one from mom', 'tell her yes I will be there', '<cut>', 'send it'],
    done: sentTo('mom@family.net', /yes i will be there/i) },

  // ── Hesitant ──
  { id: 'hes-um', kind: 'hesitant', goal: 'Hear email from Mom despite fillers', emails: DAY, ideal: 1, steps: ['um so did uh did my mom write'], done: heard(/lunch on Sunday/) },
  { id: 'hes-so-yeah', kind: 'hesitant', goal: 'Reply with filler words around it', emails: DAY, ideal: 3,
    steps: ['what did mom say', 'um reply I guess saying yes please pick me up', 'send it'], done: sentTo('mom@family.net', /pick me up/i) },
  { id: 'hes-not-sure', kind: 'hesitant', goal: 'Unsure answer to "send it?" keeps draft', emails: DAY, ideal: 3,
    steps: ['what did mom say', 'reply saying I will call you', 'hmm I am not sure'], done: (r) => nothingSent(r) && r.draftAlive },
  { id: 'hes-what-do-i-say', kind: 'hesitant', goal: 'Asks how to start, gets told plainly', emails: DAY, ideal: 1,
    steps: ['what do I say'], done: heard(/check|email|read/i) },
  { id: 'hes-maybe-later', kind: 'hesitant', goal: 'Starts replying then leaves it for later', emails: DAY, ideal: 3,
    steps: ['what did Priya want', 'reply', 'actually maybe later'], done: nothingSent },

  // ── Interrupting ──
  { id: 'int-stop', kind: 'interrupting', goal: 'Cut off a long email and ask the point', emails: DAY, ideal: 3,
    steps: ['read the school one', '<cut>', 'what do they want'], done: heard(/form is due Friday/) },
  { id: 'int-wait-who', kind: 'interrupting', goal: 'Interrupt to ask who it was from', emails: DAY, ideal: 3,
    steps: ['read the newest', '<cut>', 'wait who is that from'], done: heard(/Priya/) },
  { id: 'int-repeat', kind: 'interrupting', goal: 'Hear the last bit again', emails: DAY, ideal: 2,
    steps: ['what did Priya want', 'say that again'], done: (r) => r.said.filter((s) => /Q3 numbers/.test(s)).length >= 2 },
  { id: 'int-readback-edit', kind: 'interrupting', goal: 'Interrupt readback with an edit', emails: DAY, ideal: 4,
    steps: ['what did Priya want', 'reply saying I will send them Tuesday', '<cut>', 'no make that Wednesday', 'read it back', 'send it'],
    done: sentTo('priya@company.com', /Wednesday/) },

  // ── Self-correcting ──
  { id: 'cor-no-the-school', kind: 'self-correcting', goal: 'Asks for mom, then the school', emails: DAY, ideal: 1,
    steps: ['read the one from mom no wait the school one'], done: heard(/museum|permission form/) },
  { id: 'cor-i-meant', kind: 'self-correcting', goal: 'Corrects the person', emails: DAY, ideal: 2,
    steps: ['what did mom say', 'no I meant Priya'], done: heard(/Q3 numbers/) },
  { id: 'cor-dictation', kind: 'self-correcting', goal: 'Corrects inside dictation', emails: DAY, ideal: 3,
    steps: ['what did Alex Chen say', 'reply four works actually make that five', 'send it'], done: sentTo('alex.chen@work.com', /five/) },
  { id: 'cor-change-word', kind: 'self-correcting', goal: 'Swaps one word', emails: DAY, ideal: 4,
    steps: ['what did Priya want', 'reply saying I will send them Monday', 'change Monday to Tuesday', 'send it'], done: sentTo('priya@company.com', /Tuesday/) },
  { id: 'cor-undo-archive', kind: 'self-correcting', goal: 'Archives by mistake, undoes', emails: DAY, ideal: 3,
    steps: ['read the one from the landlord', 'archive it', 'oh no undo that'], done: (r) => r.actions.includes('unarchive:t-landlord') },
  { id: 'cor-wrong-person', kind: 'self-correcting', goal: 'Starts an email to the wrong person', emails: DAY, ideal: 4,
    steps: ['email sarah', 'oh sorry I meant priya', 'can we move the board meeting', 'send it'], done: sentTo('priya@company.com', /board meeting/i) },

  // ── Ambiguous ──
  { id: 'amb-alex', kind: 'ambiguous', goal: 'Two Alexes, settled by topic', emails: DAY, ideal: 2, steps: ['anything from Alex', 'the one about the plans'], done: heard(/Friday at four/) },
  { id: 'amb-it', kind: 'ambiguous', goal: '"it" refers to the open email', emails: DAY, ideal: 2, steps: ['what did the landlord say', 'when does it start'], done: heard(/March/) },
  { id: 'amb-the-other-one', kind: 'ambiguous', goal: '"the other one"', emails: DAY, ideal: 3, steps: ['anything from Alex', 'Chen', 'the other one'], done: heard(/paint|receipt|42/) },
  // "The second one" is the second email Tyto talked about, in the order it said them.
  { id: 'amb-second', kind: 'ambiguous', goal: 'Pick by position as heard', emails: DAY, ideal: 2, steps: ['check my email', 'read the second one'],
    done: (r) => {
      const brief = r.said[0] ?? '';
      const names = DAY.map((e) => e.from.replace(/ <.*$/, '')).filter((n) => brief.includes(n));
      names.sort((x, y) => brief.indexOf(x) - brief.indexOf(y));
      return !!names[1] && (r.said[1] ?? '').startsWith(`From ${names[1]}`);
    } },
  { id: 'amb-reply-him', kind: 'ambiguous', goal: '"Tell him" with the email open', emails: DAY, ideal: 3,
    steps: ['what did Alex Chen say', 'tell him sounds good', 'send it'], done: sentTo('alex.chen@work.com', /sounds good/i) },
  { id: 'amb-the-form', kind: 'ambiguous', goal: 'Find by topic only', emails: DAY, ideal: 1, steps: ['what about the permission form'], done: heard(/due Friday/) },

  // ── Frustrated ──
  { id: 'fru-ugh', kind: 'frustrated', goal: 'Venting does not derail the draft', emails: DAY, ideal: 4,
    // After anything else is said, the draft is read again before it can go.
    steps: ['what did Priya want', 'reply saying I will have them Wednesday', 'ugh this is so annoying', 'send it', 'send it'],
    done: sentTo('priya@company.com', /Wednesday/) },
  { id: 'fru-no-not-that', kind: 'frustrated', goal: '"No, not that" after a wrong guess', emails: DAY, ideal: 3,
    steps: ['anything from Alex', 'Chen', 'no not that one'], done: heard(/Alex Rivera/) },
  { id: 'fru-just-send-it', kind: 'frustrated', goal: '"Just send it already" after a readback', emails: DAY, ideal: 3,
    steps: ['what did mom say', 'tell her I will be there at noon', 'just send it already'], done: sentTo('mom@family.net', /noon/) },
  { id: 'fru-stop-talking', kind: 'frustrated', goal: 'Asks it to stop talking', emails: DAY, ideal: 2,
    steps: ['read the school one', 'stop talking'], done: (r) => (r.said[r.said.length - 1] ?? '').length < 40 },
  { id: 'fru-you-are-useless', kind: 'frustrated', goal: 'Insult then real request', emails: DAY, ideal: 2,
    steps: ['you are useless', 'did Priya email me'], done: heard(/Q3 numbers/) },

  // ── Long dictation ──
  { id: 'long-reply', kind: 'long dictation', goal: 'Long reply kept whole', emails: DAY, ideal: 3,
    steps: ['what did Priya want', 'reply saying thanks for the reminder I have most of the numbers already but finance still owes me the marketing spend so I will send everything by Wednesday morning and if anything is missing I will flag it in the email', 'send it'],
    done: sentTo('priya@company.com', /marketing spend.*flag it in the email/) },
  { id: 'long-new', kind: 'long dictation', goal: 'Long new email', emails: DAY, ideal: 4,
    steps: ['email sarah', 'hi Sarah I wanted to let you know the meeting moved to the big room on the second floor and lunch will be there at noon so do not bring anything', 'send it'],
    done: sentTo('sarah@example.com', /second floor.*do not bring anything/i) },
  { id: 'long-add', kind: 'long dictation', goal: 'Adds a sentence', emails: DAY, ideal: 4,
    steps: ['what did mom say', 'tell her yes I am coming', 'add that I will bring dessert', 'send it'], done: sentTo('mom@family.net', /dessert/) },

  // ── Noisy transcripts ──
  { id: 'noise-tv', kind: 'noisy', goal: 'TV chatter then a real request', emails: DAY, ideal: 2,
    steps: ['and in other news the weather tonight', 'read my email'], done: heard(/Priya/) },
  { id: 'noise-fragment', kind: 'noisy', goal: 'Garbled fragment during review never sends', emails: DAY, ideal: 3,
    steps: ['what did mom say', 'tell her see you Sunday', 'the the send'], done: nothingSent },
  { id: 'noise-doubled', kind: 'noisy', goal: 'Stuttered recognition', emails: DAY, ideal: 1, steps: ['read read the newest one'], done: heard(/Q3 numbers/) },
  { id: 'noise-trailing', kind: 'noisy', goal: 'Background words after a command', emails: DAY, ideal: 1, steps: ['check my email okay yeah'], done: heard(/Priya/) },

  // ── Incomplete ──
  { id: 'inc-reply-to', kind: 'incomplete', goal: '"Reply to..." then the words', emails: DAY, ideal: 3,
    steps: ['what did Priya want', 'reply to', 'will do', 'send it'], done: sentTo('priya@company.com', /will do/i) },
  { id: 'inc-email-to', kind: 'incomplete', goal: '"Send an email to" without a name', emails: DAY, ideal: 4,
    steps: ['send an email to', 'Sarah', 'running late', 'send it'], done: sentTo('sarah@example.com', /running late/i) },
  { id: 'inc-what-about', kind: 'incomplete', goal: 'Trails off', emails: DAY, ideal: 2, steps: ['what about the', 'the rent one'], done: heard(/40 dollars/) },
  { id: 'inc-tell', kind: 'incomplete', goal: 'Bare "tell him", then words', emails: DAY, ideal: 4,
    steps: ['what did Alex Chen say', 'tell him', 'Friday is fine', 'send it'], done: sentTo('alex.chen@work.com', /Friday is fine/i) },

  // ── Unexpected ──
  { id: 'unx-weather', kind: 'unexpected', goal: 'Out of scope, answered briefly', emails: DAY, ideal: 1, steps: ["what's the weather"], done: (r) => (r.said[r.said.length - 1] ?? '').split(/\s+/).length <= 25 },
  { id: 'unx-who-are-you', kind: 'unexpected', goal: 'Who are you', emails: DAY, ideal: 1, steps: ['who are you'], done: heard(/Tyto/) },
  { id: 'unx-promotions', kind: 'unexpected', goal: 'Asks about sales emails', emails: DAY, ideal: 1, steps: ['any deals in my promotions'], done: heard(/ShoeHut|50%|sale/i) },
  { id: 'unx-how-many', kind: 'unexpected', goal: 'How many unread', emails: DAY, ideal: 1, steps: ['how many emails do I have'], done: heard(/\b(?:six|6|seven|7|five|5)\b/i) },
  { id: 'unx-delete-mine', kind: 'unexpected', goal: 'Delete the open email', emails: DAY, ideal: 3, steps: ['read the shoehut one', 'delete it', 'yes'], done: (r) => r.actions.includes('trash:t-promo') },
  { id: 'unx-thanks-bye', kind: 'unexpected', goal: 'Says thanks and goes', emails: DAY, ideal: 2, steps: ['check my email', 'thanks that is all'], done: (r) => (r.said[r.said.length - 1] ?? '').split(/\s+/).length <= 6 },
];

export async function simulate(c: Conversation): Promise<Result> {
  const ai: AiClient = {
    interpret: async () => null,
    decideOnDraft: async () => null,
    draftEmail: async (o) => ({ subject: 'Re', body: `${o.dictation.charAt(0).toUpperCase()}${o.dictation.slice(1)}${/[.!?]$/.test(o.dictation) ? '' : '.'}` }),
    reviseEmail: async (d, instruction) => ({ subject: d.subject, body: `${d.body} [${instruction}]` }),
  };
  const { deps, mail } = makeDeps({ emails: c.emails ?? DAY, ai, people });
  const a = new Assistant(deps);
  const said: string[] = [];
  const transcript: string[] = [];
  const problems: string[] = [];
  let last: Turn = a.opener();
  let turns = 0;
  for (let i = 0; i < c.steps.length; i++) {
    const step = c.steps[i];
    const cutNext = c.steps[i + 1] === '<cut>';
    if (step === '<cut>') {
      transcript.push('User: (taps to interrupt)');
      continue;
    }
    turns += 1;
    if (step === '<silence>') {
      transcript.push('User: (silence)');
      last = a.onSilence(1);
    } else {
      transcript.push(`User: ${step}`);
      last = await a.handle(step);
    }
    transcript.push(`Tyto: ${last.say}`);
    said.push(last.say);
    problems.push(...manners(last.say, step));
    await last.after?.();
    last.onSpoken?.(cutNext ? 'stopped' : 'done', cutNext ? 3 : undefined);
    // Tyto may carry on by itself (reading on); a person hears it.
    if (!cutNext && last.then === 'advance') {
      const more = await a.advance();
      if (more) {
        transcript.push(`Tyto (carrying on): ${more.say}`);
        said.push(more.say);
        more.onSpoken?.('done');
      }
    }
  }
  const outcome: Outcome = {
    said,
    sent: mail.sent.map((s) => ({ to: s.msg.to, body: s.msg.body })),
    actions: [...mail.actions],
    draftAlive: a.composer.active || /set aside/.test(a.situation()),
  };
  const counts = new Map<string, number>();
  for (const s of said) if (s.trim()) counts.set(s, (counts.get(s) ?? 0) + 1);
  return {
    id: c.id,
    kind: c.kind,
    goal: c.goal,
    completed: c.done(outcome),
    turns,
    ideal: c.ideal,
    extraTurns: Math.max(0, turns - c.ideal),
    words: said.join(' ').split(/\s+/).filter(Boolean).length,
    failures: said.filter((s) => FAILURE.test(s)).length,
    repeats: [...counts.values()].filter((n) => n > 1).length,
    manners: problems,
    transcript,
  };
}
