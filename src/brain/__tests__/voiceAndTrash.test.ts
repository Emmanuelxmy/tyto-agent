// Choosing a voice by voice, and moving one email to the trash with a
// question first and undo after. Synthetic mail and voices only.
import { Assistant } from '../assistant';
import { matchCommand } from '../commands';
import { voiceOptions, type InstalledVoice } from '../../voice/voices';
import { makeDeps, type FakeEmail } from './fakes';

const INSTALLED: InstalledVoice[] = [
  { identifier: 'com.apple.voice.compact.en-US.Samantha', name: 'Samantha', language: 'en-US', quality: 'Default' },
  { identifier: 'com.apple.voice.premium.en-US.Ava', name: 'Ava (Premium)', language: 'en-US', quality: 'Enhanced' },
  { identifier: 'com.apple.voice.enhanced.en-GB.Daniel', name: 'Daniel (Enhanced)', language: 'en-GB', quality: 'Enhanced' },
  { identifier: 'com.apple.speech.synthesis.voice.Bubbles', name: 'Bubbles', language: 'en-US' },
  { identifier: 'com.apple.voice.compact.fr-FR.Thomas', name: 'Thomas', language: 'fr-FR' },
];

function withVoices() {
  const made = makeDeps({ emails: MAIL });
  const options = voiceOptions(INSTALLED, 'en-US');
  const state = { current: 'com.apple.voice.compact.en-US.Samantha' as string | undefined, saved: undefined as string | undefined, heardIn: [] as (string | undefined)[] };
  made.deps.voice = {
    ...made.deps.voice,
    installed: () => options,
    current: () => state.current,
    preview: (id) => { state.current = id; state.heardIn.push(id); },
    choose: async (id) => { state.current = id; state.saved = id; },
  };
  return { a: new Assistant(made.deps), state, mail: made.mail };
}

const MAIL: FakeEmail[] = [
  { id: 'nora', from: 'Nora Vale <nora@example.com>', subject: 'Friday meeting', body: 'Can we move it to four?', minutesAgo: 10 },
  { id: 'shop', from: 'Shoe Hut <deals@shoehut.example>', subject: 'Big sale', body: 'Everything half off.', minutesAgo: 30 },
];

describe('voices', () => {
  it('lists only installed English voices, best first, without novelty voices', () => {
    const names = voiceOptions(INSTALLED, 'en-US').map((v) => `${v.name}/${v.quality}/${v.accent}`);
    expect(names).toEqual(['Ava/premium/American', 'Daniel/enhanced/British', 'Samantha/standard/American']);
  });

  it('"change voice" plays each voice in its own sound and keeps nothing until they say so', async () => {
    const { a, state } = withVoices();
    expect((await a.handle('change voice')).say).toBe('This is Ava, premium American. Keep this voice, or next?');
    expect(state.current).toContain('Ava');
    expect((await a.handle('next')).say).toBe('This is Daniel, enhanced British. Keep this voice, or next?');
    expect(state.saved).toBeUndefined();
    expect((await a.handle('go back')).say).toContain('Ava');
    expect((await a.handle('keep this one')).say).toBe("Okay, I'll use Ava from now on.");
    expect(state.saved).toContain('Ava');
  });

  it('"cancel" puts the old voice back', async () => {
    const { a, state } = withVoices();
    await a.handle('change voice');
    await a.handle('next');
    expect((await a.handle('never mind')).say).toBe('Okay, back to Samantha.');
    expect(state.current).toContain('Samantha');
    expect(state.saved).toBeUndefined();
  });

  it('asking for something else mid-choice restores the old voice and does what they asked', async () => {
    const { a, state } = withVoices();
    await a.handle('change voice');
    const turn = await a.handle('check my email');
    expect(state.current).toContain('Samantha');
    expect(turn.say).toMatch(/Nora Vale/);
  });

  it('wraps round after the last voice instead of stopping', async () => {
    const { a } = withVoices();
    await a.handle('change voice'); // Ava
    await a.handle('next'); // Daniel
    await a.handle('next'); // Samantha
    expect((await a.handle('next')).say).toMatch(/^That's all of them\. Back to the first\. This is Ava/);
  });

  it('"use Daniel" switches straight to an installed voice', async () => {
    const { a, state } = withVoices();
    expect((await a.handle('use Daniel')).say).toBe("Okay, this is Daniel. I'll use this voice from now on.");
    expect(state.saved).toContain('Daniel');
  });

  it('"use Alex" says where Apple lists voices when Alex is not installed, without promising it', async () => {
    const { a, state } = withVoices();
    const say = (await a.handle('use the Alex voice')).say;
    expect(say).toMatch(/^Alex isn't installed on this iPhone\./);
    expect(say).toMatch(/Settings, Accessibility, Spoken Content, Voices/);
    expect(say).toMatch(/Not every iPhone offers every voice/);
    expect(state.saved).toBeUndefined();
  });

  it('answers which voice this is and which are installed', async () => {
    const { a } = withVoices();
    expect((await a.handle('what voice is this')).say).toBe('This is Samantha, American.');
    expect((await a.handle('what voices do i have')).say).toBe('You have 3 English voices: Ava, Daniel and Samantha. Say "change voice" to hear them, or "use" and a name.');
  });

  it('"use it", "try again" and "use gmail" are not taken as voice names', () => {
    expect(matchCommand('use it')?.kind).not.toBe('use_voice');
    expect(matchCommand('try again')?.kind).not.toBe('use_voice');
    expect(matchCommand('switch to alex')).toEqual({ kind: 'use_voice', name: 'alex' });
  });
});

describe('trash', () => {
  async function open(a: Assistant) {
    await a.handle('read the email from nora');
  }

  it('asks first, naming the email, and moves nothing until yes', async () => {
    const { a, mail } = withVoices();
    await open(a);
    expect((await a.handle('delete this')).say).toBe("Move Nora Vale's email, Friday meeting, to the trash?");
    expect(mail.actions.filter((x) => x.startsWith('trash'))).toEqual([]);
    expect((await a.handle('yes')).say).toBe('Moved to the trash. Say undo to bring it back.');
    expect(mail.actions).toContain('trash:t-nora');
  });

  it('"delete it" again counts as the yes', async () => {
    const { a, mail } = withVoices();
    await open(a);
    await a.handle('delete it');
    await a.handle('delete it');
    expect(mail.actions).toContain('trash:t-nora');
  });

  it('"no" leaves it alone', async () => {
    const { a, mail } = withVoices();
    await open(a);
    await a.handle('delete it');
    await a.handle('no');
    expect(mail.actions.some((x) => x.startsWith('trash'))).toBe(false);
  });

  it('undo brings it back and says whose it was', async () => {
    const { a, mail } = withVoices();
    await open(a);
    await a.handle('delete it');
    await a.handle('yes');
    expect((await a.handle('undo')).say).toBe("Nora Vale's email is out of the trash and back in your inbox.");
    expect(mail.actions).toContain('untrash:t-nora');
  });

  it('archive is still its own, immediate action', async () => {
    const { a, mail } = withVoices();
    await open(a);
    expect((await a.handle('archive it')).say).toMatch(/^Archived\./);
    expect(mail.actions).toContain('archive:t-nora');
    expect(mail.actions.some((x) => x.startsWith('trash'))).toBe(false);
  });

  it('refuses bulk and permanent deletion, plainly', async () => {
    const { a, mail } = withVoices();
    await open(a);
    expect((await a.handle('delete all my emails')).say).toMatch(/one email at a time/);
    expect((await a.handle('delete them all')).say).toMatch(/one email at a time/);
    expect((await a.handle('delete it forever')).say).toMatch(/can't delete email for good/);
    expect((await a.handle('empty the trash')).say).toMatch(/can't delete email for good/);
    expect(mail.actions.some((x) => x.startsWith('trash'))).toBe(false);
  });

  it('"delete my data" still means erasing Tyto data, not an email', () => {
    expect(matchCommand('delete my data')?.kind).toBe('delete_data');
    expect(matchCommand('delete everything')?.kind).toBe('delete_data');
  });

  it('a failed Gmail request says nothing changed and offers no false undo', async () => {
    const { a, mail } = withVoices();
    await open(a);
    (mail.mail as any).trash = async () => { throw new Error('offline'); };
    await a.handle('delete it');
    expect((await a.handle('yes')).say).toMatch(/I couldn't move Nora Vale's email to the trash\. Nothing changed\./);
    expect((await a.handle('undo')).say).toBe("There's nothing to undo.");
  });
});
