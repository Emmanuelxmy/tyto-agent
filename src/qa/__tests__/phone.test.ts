// The simulator itself: does it behave as described, and do its checks bite?
import { Phone } from '../phone';
import { simulatedPhone } from '../situation';
import { INBOX } from '../../brain/__tests__/fakes';

jest.setTimeout(300_000);
simulatedPhone();

it('plays a whole journey: open, find, reply, confirm, send', async () => {
  const p = new Phone({ emails: INBOX });
  await p.open();
  await p.say('read the email from Sarah');
  expect(p.answer).toMatch(/coffee/i);
  await p.say('reply');
  await p.say('Thursday at three works for me');
  expect(p.answer).toMatch(/Thursday at three works for me/);
  await p.say('send it');
  expect(p.sent).toHaveLength(1);
  expect(p.sent[0].msg.to).toBe('sarah@example.com');
  p.check();
});

it('keeps a draft when iOS closes the app, and reads it back before sending', async () => {
  const p = new Phone({ emails: INBOX });
  await p.open();
  await p.say('reply to Sarah');
  await p.say('Thursday works for me');
  await p.kill();
  await p.open();
  expect(p.answer).toMatch(/Thursday works/);
  expect(p.sent).toHaveLength(0);
  p.check();
});

it('hears a mid-sentence pause as one sentence', async () => {
  const p = new Phone({ emails: INBOX });
  await p.open();
  await p.say('reply to Sarah');
  await p.say('I can come but not before four', { pauses: { 3: 2500 } });
  expect(p.answer).toMatch(/I can come but not before four/i);
});

it('send is not accepted when the readback was cut before the name', async () => {
  const p = new Phone({ emails: INBOX });
  await p.open();
  await p.say('reply to Sarah');
  await p.say('Thursday works for me and I will bring the plans', { without: 'wait' });
  await p.when('Your', () => p.tap());
  await p.say('send it');
  expect(p.sent).toHaveLength(0);
});

it('a call pauses, and nothing is lost', async () => {
  const p = new Phone({ emails: INBOX });
  await p.open();
  await p.say('reply to Sarah');
  await p.say('Thursday works', { without: 'wait' });
  await p.call();
  expect(p.conversation.active).toBe(false);
  await p.open();
  expect(p.answer).toMatch(/Thursday works/);
});

it('notices unscripted AI calls, dead air and speaking to a closed microphone', async () => {
  const p = new Phone({ emails: INBOX });
  p.aiMs = 11_500;
  await p.open();
  await p.say('the thing about the thing from before with the other one');
  expect(p.unscripted.length).toBeGreaterThan(0);
  await p.pause();
  await p.say('next');
  expect(() => p.check()).toThrow(/not listening/);
});

it('takes the voice, mail and AI time it is told to', async () => {
  const p = new Phone({ emails: INBOX, mailMs: 7000 });
  await p.open();
  await p.say('check my email');
  expect(p.allSaid()).toMatch(/Still working on it/);
});
