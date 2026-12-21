import type { MailMessage } from '../gmail/api';
import { digest } from '../gmail/digest';
import { spokenName } from '../gmail/text';
import { reported } from './reported';

// Spots a question in the email being answered that the reply seems to have
// left out, entirely on the phone. Deliberately cautious, so it speaks up
// rarely: only when the email asked two or more real questions, the reply
// plainly answers at least one, and another shares no words of substance with
// the reply or with anything the person said. The question is always the
// sender's own sentence, quoted or retold word for word, never a paraphrase.

const STOP = new Set(('about after again also always another anything around because been before being both could does doing done each ' +
  'even every from have having here into just know like make many more most much must need only other over please really same ' +
  'should some still such sure than that their them then there these they thing think this those through very want were what ' +
  'when where which while will with would your yours you\'re you\'ve you\'ll i\'ll i\'m let\'s okay thanks thank hope well good').split(' '));

const stem = (w: string) => w.replace(/(?:ing|ed|es|s)$/, '');
const substance = (text: string): Set<string> =>
  new Set((text.toLowerCase().match(/[a-z][a-z']{3,}/g) ?? []).filter((w) => !STOP.has(w)).map(stem));

export interface AskedQuestions { asker: string; questions: string[] }

export function questionsIn(m: MailMessage): AskedQuestions {
  const asker = spokenName(m.from).split(/\s+/)[0] ?? '';
  const questions = digest(m).points.filter((p) => p.kind === 'question').map((p) => p.quote);
  return { asker, questions: Array.from(new Set(questions)) };
}

// The one question the reply seems to have missed, or null.
export function missedQuestion(asked: AskedQuestions, reply: string, said: string[]): string | null {
  if (asked.questions.length < 2) return null;
  const covered = substance(`${reply} ${said.join(' ')}`);
  const answered = (q: string) => Array.from(substance(q)).some((w) => covered.has(w));
  if (!asked.questions.some(answered)) return null;
  const missed = asked.questions.filter((q) => !answered(q) && substance(q).size > 0);
  return missed.length === 1 ? missed[0] : null;
}

// "Sarah also asked if you have reviewed the proposal." or a quotation.
export function mentionMissed(asked: AskedQuestions, question: string): string {
  const who = asked.asker || 'They';
  const told = reported(question, who);
  if (told?.startsWith(`${who} is asking `)) return told.replace(`${who} is asking `, `${who} also asked `);
  return `${who} also asked: “${question.replace(/\s+/g, ' ').trim()}”`;
}
