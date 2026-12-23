import { Assistant } from '../assistant';
import { matchCommand } from '../commands';
import { INBOX, makeContacts, makeDeps } from './fakes';

function setup(contacts = [{ name: 'Emmanuel Roy', email: 'emmanuel@example.com', score: 1 }]) {
  let processingSound = false;
  const d = makeDeps({
    emails: INBOX,
    ai: { draftEmail: async ({ dictation }) => ({ subject: 'AI Subject', body: dictation.trim() }) },
  });
  d.deps.contacts = makeContacts({ emmanuel: contacts }).deps;
  d.deps.cues = {
    processingSound: () => processingSound,
    setProcessingSound: async (on) => { processingSound = on; },
  };
  return { a: new Assistant(d.deps), mail: d.mail, getProcessingSound: () => processingSound };
}

describe('Mike Fish upgrades: one-shot compose & subject clarity', () => {
  it('parses one-shot compose with recipient, subject (keeping decimals), and body', async () => {
    const { a } = setup();
    const turn = await a.handle(
      "Send an email to Emmanuel, subject testing Tyto 6.2. This app is working out really great and I'm excited to get it in people's hands.",
    );
    expect(turn.say).toContain('To Emmanuel Roy.');
    expect(turn.say).toContain('Subject: Testing Tyto 6.2.');
    expect(turn.say).toContain("This app is working out really great and I'm excited to get it in people's hands.");
    expect(turn.say).toContain('Send it, or change it?');
  });

  it('parses one-shot compose with explicit "saying" body separator', async () => {
    const { a } = setup();
    const turn = await a.handle('Email Emmanuel subject meeting notes saying here are the notes from today');
    expect(turn.say).toContain('To Emmanuel Roy.');
    expect(turn.say).toContain('Subject: Meeting notes.');
    expect(turn.say).toContain('here are the notes from today');
  });

  it('accepts recipient + subject only without re-asking for the subject', async () => {
    const { a } = setup();
    const turn = await a.handle('Send an email to Emmanuel subject testing Tyto 6.2');
    expect(turn.say).toBe('To Emmanuel Roy. Subject: Testing Tyto 6.2. What should the email say?');
    expect(turn.listen).toBe('dictation');

    const review = await a.handle('Working great so far.');
    expect(review.say).toContain('Subject: Testing Tyto 6.2.');
    expect(review.say).toContain('Working great so far.');
  });

  it('preserves spoken subject and body across contact disambiguation', async () => {
    const { a } = setup([
      { name: 'Emmanuel Roy', email: 'roy@example.com', score: 1 },
      { name: 'Emmanuel Tremblay', email: 'tremblay@example.com', score: 1 },
    ]);
    const pick = await a.handle('Send an email to Emmanuel, subject testing Tyto 6.2. Working great.');
    expect(pick.say).toMatch(/Emmanuel Roy.*Emmanuel Tremblay|Which one/i);

    const review = await a.handle('the first one');
    expect(review.say).toContain('To Emmanuel Roy.');
    expect(review.say).toContain('Subject: Testing Tyto 6.2.');
    expect(review.say).toContain('Working great.');
  });

  it('lets the user check and change the subject directly during review without losing the body', async () => {
    const { a } = setup();
    const first = await a.handle('Send an email to Emmanuel, subject Old topic. See you tomorrow.');
    first.onSpoken?.('done');

    const check = await a.handle("what's the subject");
    expect(check.say).toBe('The subject is Old topic.');

    const changed = await a.handle('change the subject to Testing Tyto 6.3');
    expect(changed.say).toContain('Subject changed to Testing Tyto 6.3.');
    expect(changed.say).toContain('Subject: Testing Tyto 6.3.');
    expect(changed.say).toContain('See you tomorrow.');

    // Bare "change the subject" announces current subject and asks for new one.
    const bare = await a.handle('change the subject');
    expect(bare.say).toBe('Current subject is Testing Tyto 6.3. Say the new subject.');

    const updated = await a.handle('Final subject');
    expect(updated.say).toContain('Subject: Final subject.');
    expect(updated.say).toContain('See you tomorrow.');
  });

  it('explains plainly that replies keep the original subject', async () => {
    const { a } = setup();
    await a.handle('open the latest');
    const review = await a.handle('reply saying sounds good');
    review.onSpoken?.('done');

    const res = await a.handle('change the subject to New topic');
    expect(res.say).toBe('This is a reply, so it keeps the original subject.');
  });
});

describe('Mike Fish upgrades: optional processing sound & discoverable preferences', () => {
  it('matches voice commands for processing sound and what can I change', () => {
    expect(matchCommand('turn on processing sound')).toEqual({ kind: 'processing_sound', on: true });
    expect(matchCommand('turn off the processing sound')).toEqual({ kind: 'processing_sound', on: false });
    expect(matchCommand('what can I change')).toEqual({ kind: 'what_can_i_change' });
  });

  it('toggles processing sound and answers "what can I change?" without losing an active draft', async () => {
    const { a, getProcessingSound } = setup();
    expect(getProcessingSound()).toBe(false);

    const review = await a.handle('Send an email to Emmanuel, subject Test. Hello there.');
    review.onSpoken?.('done');

    const what = await a.handle('what can I change');
    expect(what.say).toMatch(/voice, speaking speed.*processing sound/i);

    const on = await a.handle('turn on processing sound');
    expect(on.say).toMatch(/play a processing sound/i);
    expect(getProcessingSound()).toBe(true);

    const off = await a.handle('turn off processing sound');
    expect(off.say).toMatch(/processing sound is off/i);
    expect(getProcessingSound()).toBe(false);

    // Draft is still alive and readable after preference changes.
    const back = await a.handle('read it back');
    expect(back.say).toContain('To Emmanuel Roy. Subject: Test. Hello there.');
  });
});
