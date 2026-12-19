import type { MailMessage } from '../gmail/api';
import { attention, clip, digest, Digest, Point } from '../gmail/digest';
import { shortSubject, spokenName, spokenTime } from '../gmail/text';

// How Tyto talks about an email without reading all of it. Everything here is
// either a fact from the headers or a quotation, and the wording says which:
// "asks" and "writes" introduce someone's exact words.

export interface Noted {
  message: MailMessage;
  digest: Digest;
}

const VERB: Record<Point['kind'], string> = { question: 'asks', request: 'writes', change: 'writes', deadline: 'mentions a date' };

const isToday = (ms: number, now: number) => new Date(ms).toDateString() === new Date(now).toDateString();

export function about(m: { subject: string }, words = 7): string {
  const subject = shortSubject(m.subject, words).replace(/[.…?!,]+$/, '');
  return subject === 'no subject' ? '' : subject;
}

// "David Kim, about Tomorrow's meeting, asks: “Could we do three?”"
// Anything not from today says when, because "due Friday" depends on it.
export function pointLine({ message }: Noted, point: Point, now: number, withSubject = true): string {
  const { text, cut } = clip(point.quote);
  const subject = withSubject ? about(message) : '';
  const when = isToday(message.date, now) ? '' : `, ${spokenTime(message.date, now)}`;
  const quote = `“${text}”`;
  return `${spokenName(message.from)}${subject ? `, about ${subject},` : ''} ${VERB[point.kind]}${when}: ${quote}${cut ? ' and goes on.' : ''}`;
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

// "Mom, about Dinner, and Alex Lee, about Budget"
export function nameThem(messages: { from: MailMessage['from']; subject: string }[]): string {
  const items = messages.map((m) => `${spokenName(m.from)}${about(m) ? `, about ${about(m)}` : ''}`);
  return items.length > 1 ? `${items.slice(0, -1).join('; ')}; and ${items[items.length - 1]}` : items[0] ?? '';
}
