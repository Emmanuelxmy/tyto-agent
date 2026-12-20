import type { MailMessage } from '../gmail/api';
import { attention, clip, digest, Digest, Point, withDenial } from '../gmail/digest';
import { shortSubject, spokenName, spokenTime } from '../gmail/text';
import { reported } from './reported';

// How Tyto talks about an email without reading all of it. Everything here is
// a fact from the headers, the sender's own sentence retold ("is asking if…"), or a
// quotation. "Asks" or "wrote" and a pause introduces someone's exact words.

export interface Noted {
  message: MailMessage;
  digest: Digest;
}

const isToday = (ms: number, now: number) => new Date(ms).toDateString() === new Date(now).toDateString();

export function about(m: { subject: string }, words = 7): string {
  const subject = shortSubject(m.subject, words).replace(/[.…?!,]+$/, '');
  return subject === 'no subject' ? '' : subject;
}

// "Alex is asking if you can make Friday at four instead." In the sender's own
// words, retold by grammar alone (reported.ts). When that can't be done cleanly
// it is a quotation: "Alex asks: “Which is it?”"
// Anything not from today says when, because "due Friday" depends on it.
export function pointLine({ message, digest }: Noted, point: Point, now: number, withSubject = true): string {
  const name = spokenName(message.from);
  const when = isToday(message.date, now) ? '' : spokenTime(message.date, now);
  const denied = withDenial(digest, point.index);
  const told = denied ? null : reported(point.quote, name, when);
  if (told) return told;
  const { text, cut } = clip(denied ?? point.quote);
  // A question speaks for itself; anything else needs its subject.
  const subject = withSubject && point.kind !== 'question' ? about(message) : '';
  return `${name}${subject ? ` about ${subject}` : ''}${point.kind === 'question' ? ' asks' : subject ? '' : ' wrote'}${when ? `, ${when}` : ''}: “${text}”${cut ? ' and goes on.' : ''}`;
}

export const MAX_HIGHLIGHTS = 2;

// The emails that seem to want something, most pressing first; ties go to the newest.
export function highlights(notes: Noted[]): Noted[] {
  return notes
    .map((n) => ({ n, score: attention(n.digest) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.n.message.date - a.n.message.date)
    .slice(0, MAX_HIGHLIGHTS)
    .map((x) => x.n);
}

export const note = (message: MailMessage): Noted => ({ message, digest: digest(message) });

// Who else wrote. Tyto can miss the point of an email, so one from a person is
// always named, never quietly left out.
export function alsoFrom(others: Noted[]): string {
  const people = Array.from(new Set(others.filter((n) => !n.digest.bulk).map((n) => spokenName(n.message.from))));
  const automated = others.filter((n) => n.digest.bulk).length;
  if (!people.length) return '';
  const named = people.length > 4 ? [...people.slice(0, 3), `${people.length - 3} more people`] : people;
  const list = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}` : named[0];
  return ` There's also email from ${list}${automated ? `, and ${automated} that look${automated === 1 ? 's' : ''} automated` : ''}.`;
}

// "Mom about Dinner and Alex Lee about Budget"
export function nameThem(messages: { from: MailMessage['from']; subject: string }[]): string {
  const items = messages.map((m) => `${spokenName(m.from)}${about(m) ? ` about ${about(m)}` : ''}`);
  return items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0] ?? '';
}
