import type { MailMessage } from '../../gmail/api';
import { Assistant } from '../assistant';
import { choose, fill, hasBlank } from '../details';
import { makeDeps } from './fakes';

const NOW = new Date(2026, 11, 22, 12).getTime();
const mail = (body: string): MailMessage => ({ id: 'm', threadId: 't', from: { name: 'Clinic', email: 'c@example.com' }, subject: 'Appointment', date: NOW - 3600000, unread: true, replyTo: null, to: [], messageId: '<m>', references: '', body } as never);
const CLINIC = mail('Your slot of 9:40 on 6 January is no longer available. We can offer 11:20 on 7 January or 3:50 on 12 January at 14 Carver Street.');
const DAYS = ['6 January', '7 January', '12 January'];

describe('a date they said is that date', () => {
  it.each([['the seventh', '7 January'], ['the 7th please', '7 January'], ['the twelfth', '12 January'], ['um the sixth', '6 January'], ['the twenty first', null], ['the eighth', null]])('"%s"', (said, day) => {
    expect(choose(DAYS, said)).toBe(day);
  });
  it('out of the twenties and thirties too', () => {
    expect(choose(['1 March', 'the 21st', '31 March'], 'the twenty first')).toBe('the 21st');
    expect(choose(['1 March', 'the 21st', '31 March'], 'the thirty first')).toBe('31 March');
  });
  it('has to be the right month, when they say one', () => {
    expect(choose(DAYS, 'the 7th of february')).toBeNull();
    expect(choose(['7 January', '7 February'], 'the seventh of february')).toBe('7 February');
    expect(choose(['Friday Jan 8th', 'the 30th'], 'the eighth of january')).toBe('Friday Jan 8th');
  });
  it('is not guessed when two months have one', () => {
    expect(choose(['7 January', '7 February', '9 March'], 'the seventh')).toBeNull();
  });
});

describe('a day settles the time the email puts with it', () => {
  it('fills both, and the place', () => {
    // Asked first whether there's a blank at all, as the composer does.
    expect(hasBlank('It is on [email day: seventh] at [email time], at [email place].')).toBe(true);
    const got = fill('It is on [email day: seventh] at [email time], at [email place].', CLINIC, NOW);
    expect(got.text).toBe('It is on 7 January at 11:20, at 14 Carver Street.');
    expect(got.open).toBeNull();
  });
  it('works with the day written first', () => {
    expect(fill('[email day: ninth], [email time].', mail('I could do 8 January at 2pm, or 9 January at 4pm.'), NOW).text).toBe('9 January, 4pm.');
  });
  it('still asks when the day was not said', () => {
    expect(fill('On [email day] at [email time].', CLINIC, NOW).open?.options).toEqual(DAYS);
  });
  it('still asks when the email does not put one time with that day', () => {
    expect(fill('On [email day: seventh] at [email time].', mail('We have 7 January and 12 January free. Arrive at 9:15 or 10:45.'), NOW).open?.kind).toBe('time');
    expect(fill('On [email day: seventh] at [email time].', mail('We have 9:15 on 7 January, 10:45 on 7 January, or 2:30 on 12 January.'), NOW).open?.kind).toBe('time');
  });
  it.each(['I can do Tuesday at 2pm or 4pm, or Friday at 1pm.', '10am on Tuesday is free. 10am on Friday is free. 2pm on Tuesday is free.'])('does not pick one of two times that day: "%s"', (body) => {
    expect(fill('On [email day: tuesday] at [email time].', mail(body), NOW).open?.kind).toBe('time');
  });
  it('asks when the time they pointed at is on another day', () => {
    expect(fill('On [email day: seventh] at [email time: later].', CLINIC, NOW).open?.kind).toBe('time');
  });
});

describe('a day they accepted in a reply they sent', () => {
  const body = 'We have 9:15 on 11 January or 2:40 on 14 January at 8 Orchard Road. Which would you like?';
  const passOn = async (answer: string, send = true) => {
    const d = makeDeps({
      emails: [{ id: 'd', from: 'Dr Lena Fisk <desk@fisk.example.com>', subject: 'Your check-up', body, minutesAgo: 60 }],
      people: { tom: [{ name: 'Tom Bright', email: 'tom@example.com', score: 9 }] } as never,
    });
    d.deps.ai = {
      ...d.deps.ai,
      draftEmail: async (o: { dictation: string; isReply: boolean }) => (o.isReply ? { subject: '', body: o.dictation } : { subject: 'Dentist', body: 'It is on [email day] at [email time], at [email place].' }),
      interpret: async () => ({ command: { kind: 'compose', to: 'tom', body: 'the day and time and where' } }),
    } as never;
    const a = new Assistant(d.deps);
    let out = '';
    for (const line of ['anything from lena', `tell her ${answer}`, send ? 'send' : 'cancel', 'now email tom and tell him the day and time and where it is']) {
      const t = await a.handle(line);
      t.onSpoken?.('done');
      out = t.say;
    }
    return out;
  };
  it('is the day passed on, with its time, and Tyto says where it got them', async () => {
    const said = await passOn('the fourteenth please');
    expect(said).toContain('It is on 14 January at 2:40, at 8 Orchard Road.');
    expect(said).toContain("I took 14 January, 2:40 and 8 Orchard Road from Dr Lena Fisk's email.");
  });
  it.each(["i can't do the fourteenth", 'is the fourteenth still free?', 'the eleventh or the fourteenth', 'anything but the fourteenth', 'the first one please', 'the fourteenth of february please', 'i will ring you'])('is not taken from "%s"', async (answer) => {
    expect(await passOn(answer)).toMatch(/Which day: 11 January or 14 January\?/);
  });
  it('is not taken from a reply they threw away', async () => {
    expect(await passOn('the fourteenth please', false)).toMatch(/Which day/);
  });
});
