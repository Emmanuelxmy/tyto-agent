import type { MailMessage } from '../api';
import { attention, dateSentences, digest, sentencesOf } from '../digest';

const mail = (body: string, extra: Partial<MailMessage> = {}): MailMessage => ({
  id: 'x', threadId: 't', from: { name: 'Ana', email: 'ana@x.com' }, subject: 's', date: 1, unread: true, replyTo: null, to: [], messageId: '', references: '', body, ...extra,
});
const top = (body: string, extra?: Partial<MailMessage>) => digest(mail(body, extra)).points[0];

describe('finding what matters in an email', () => {
  it.each([
    ['Hi! How are you? Can you bring the cake on Saturday? See you.', 'question', 'Can you bring the cake on Saturday?'],
    ['All well here. Please send me the signed copy. Thanks.', 'request', 'Please send me the signed copy.'],
    ['Dear all, welcome back. Fees are due by March 3. Regards.', 'deadline', 'Fees are due by March 3.'],
    ['Sorry for the short notice. The class has been cancelled. Ana', 'change', 'The class has been cancelled.'],
  ])('%s', (body, kind, quote) => {
    expect(top(body)).toMatchObject({ kind, quote });
  });

  it.each([
    'How are you? How have you been?',
    'No need to reply by Friday.',
    "You don't have to pay by Monday.",
    'Had a lovely weekend. The garden is coming along.',
  ])('finds nothing in "%s"', (body) => {
    expect(attention(digest(mail(body)))).toBe(0);
  });

  it('is not impressed by marketing, but notices a due date in automated mail', () => {
    expect(top('Ready to save? Sale ends Friday. Can you believe it?', { bulk: true })).toBeUndefined();
    expect(top('Your statement is ready. Payment is due March 3.', { bulk: true })?.quote).toBe('Payment is due March 3.');
  });

  it('only ever quotes sentences that are in the email', () => {
    const body = 'Dr. Lee can see you at 3 p.m. on Monday. Costs are $4.50 each! Is that ok for you? Visit https://x.com/a?b=1 now.';
    const sentences = sentencesOf(body);
    expect(sentences[0]).toBe('Dr Lee can see you at 3 pm on Monday.');
    expect(sentences[1]).toBe('Costs are $4.50 each!');
    expect(sentences).toHaveLength(4);
  });

  it('puts exact dates before vague ones', () => {
    expect(dateSentences(digest(mail('We meet this month. The form is due Friday. Lunch is at 1 pm.')))).toEqual(['The form is due Friday.', 'Lunch is at 1 pm.']);
  });

  it('copes with an empty or enormous email', () => {
    expect(digest(mail('')).points).toEqual([]);
    const started = Date.now();
    digest(mail('word '.repeat(40000)));
    digest(mail('a.b.c? '.repeat(20000)));
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
