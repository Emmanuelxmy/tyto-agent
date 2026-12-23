import type { Remark } from '../moment';
import { eased, temperOf } from '../temper';

const NOW = 10_000_000;
// Oldest first. "!" at the front: Tyto couldn't act on it.
const talk = (...said: string[]): Remark[] => said.map((s, i) => ({
  said: s.replace(/^!/, ''), understood: !s.startsWith('!'), interrupted: false, at: NOW - (said.length - 1 - i) * 8000,
}));
const of = (...said: string[]) => temperOf(talk(...said), NOW);

describe('calm', () => {
  it.each([
    [[]],
    [['next', 'next', 'reply']],
    [['read it', 'read it again', 'read it again']],
    [['check my email', 'next', 'archive', 'next']],
    [['reply saying that was a fucking great match']],
    [['reply saying oh brilliant well done']],
    [['tell Sam for god\'s sake ring your mother']],
    [['what did that bloody man say']],
    [['gimme the newest']],
    [['well done']],
    [['no', 'yes']],
    [['!mumble', 'read it']],
  ])('%j', (said) => {
    expect(of(...said)).toEqual({ mood: 'calm', owed: false });
  });
});

describe('strained', () => {
  it.each([
    [['!frobnicate', '!the thing']],
    [['oh brilliant well done']],
    [["for god's sake"]],
    [['oh fuck off']],
    [['you are useless']],
    [["you're not listening"]],
    [['this is ridiculous']],
    [['!read the one from the plumber', 'read the one from the plumber']],
    [['!open it', 'no just open it']],
    [['!read it', 'well done']],
  ])('%j', (said) => {
    expect(of(...said).mood).toBe('strained');
  });

  it('owes one acknowledgement for a spell of annoyance, not one per remark', () => {
    expect(of('oh brilliant well done').owed).toBe(true);
    expect(of("for god's sake", '!this is ridiculous').owed).toBe(false);
  });

  it('owes nothing for misses alone', () => {
    expect(of('!a', '!b')).toEqual({ mood: 'strained', owed: false });
  });

  it('settles once things go right again', () => {
    expect(of('this is useless', 'check my email', 'next').mood).toBe('calm');
    expect(of('this is useless', 'check my email', 'next', 'you are useless').owed).toBe(true);
  });

  it('is forgotten after a few minutes', () => {
    expect(temperOf(talk("for god's sake"), NOW + 10 * 60_000)).toEqual({ mood: 'calm', owed: false });
  });
});

describe('hesitant', () => {
  it.each([
    [['um']],
    [['erm the one from']],
    [['let me think']],
    [['um where was i']],
    [['read the']],
    [['I want to reply to the one and']],
    [['uh can you', 'um read it']],
  ])('%j', (said) => {
    expect(of(...said).mood).toBe('hesitant');
  });
});

describe('eased', () => {
  const strained = { mood: 'strained', owed: false } as const;
  const calm = { mood: 'calm', owed: false } as const;

  it('drops offers, tails and pleasantries for someone strained', () => {
    expect(eased('Sure. That was the last one I found. Want to hear what I can do?', strained)).toBe('That was the last one I found.');
    expect(eased('It is from Sam. Want to answer it?', strained)).toBe('It is from Sam.');
  });

  it('leaves calm and hesitant people their usual lines', () => {
    const line = 'It is from Sam. Want to answer it?';
    expect(eased(line, calm)).toBe(line);
    expect(eased(line, { mood: 'hesitant', owed: false })).toBe(line);
  });

  it.each([
    'Sure. Here is your draft to Sam. No problem. Say send, change it, or cancel. Want to answer it?',
    'Sent to Sam. Want to hear the others?',
    "Not sent. I've kept your draft. Shall I read it again?",
    'Want to answer it?',
    "Take your time, I'm still here.",
  ])('never touches a draft, what was sent, or a whole line: %s', (line) => {
    expect(eased(line, strained)).toBe(line);
  });
});
