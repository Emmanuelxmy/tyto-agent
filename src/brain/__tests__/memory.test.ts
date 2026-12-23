import { Memory, rememberedAsk, welcomeBack } from '../memory';
import type { Happening, Moment } from '../moment';

const h = (kind: Happening['kind'], turn: number, who?: string): Happening => ({ kind, turn, at: turn * 1000, who });
const noted = (...all: Happening[]) => { const m = new Memory(); all.forEach((x) => m.note(x)); return m; };

describe('Memory', () => {
  it('is empty to begin with, and again after forgetting', () => {
    const m = noted(h('sent', 1, 'Sarah'));
    m.forget();
    expect([m.last, m.send, m.history]).toEqual([null, null, []]);
  });
  it('keeps thirty, oldest first, and hands out a copy', () => {
    const m = noted(...Array.from({ length: 35 }, (_, i) => h('opened', i)));
    expect(m.history).toHaveLength(30);
    expect(m.history[0].turn).toBe(5);
    m.history.pop();
    expect(m.history).toHaveLength(30);
  });
  it('drops a repeat within a turn, not one from a later turn or about someone else', () => {
    expect(noted(h('opened', 1, 'Dan'), h('opened', 1, 'Dan'), h('opened', 1, 'Sue'), h('opened', 2, 'Dan')).history).toHaveLength(3);
  });
  it.each(['paused', 'came_back', 'settings', 'not_understood'] as const)('%s does not hide a change just made', (kind) => {
    expect(noted(h('archived', 3), h(kind, 4)).last?.kind).toBe('archived');
    expect(noted(h('archived', 3), h(kind, 5)).last?.kind).toBe('archived');
    expect(noted(h('archived', 3), h(kind, 6)).last?.kind).toBe(kind);
    expect(noted(h(kind, 1)).last?.kind).toBe(kind);
  });
  it('tells what became of a send before anything else from that remark', () => {
    expect(noted(h('send_failed', 2, 'Sarah'), h('draft_kept', 2, 'Sarah')).last?.kind).toBe('send_failed');
    expect(noted(h('sent', 2), h('opened', 3)).last?.kind).toBe('opened');
  });
  it('remembers the latest send, whatever came after', () => {
    const m = noted(h('send_unsure', 1, 'Sarah'), h('opened', 2), h('sent', 3, 'Sarah'), h('listed', 9));
    expect(m.send?.kind).toBe('sent');
  });
});

const moment = (over: Partial<Moment> = {}): Moment => ({
  now: 0, turn: 5, doing: 'nothing', message: null, draft: null, parked: '', question: '', options: [],
  last: null, history: [], send: null, lastSaid: '', heardAll: true, lastAsked: '', misses: 0, voiceOver: false, isNew: false, ...over,
});
const draft = { to: 'Sarah', isReply: true, words: 'yes we can come and i will bring the cake on', mayHaveGone: false };
const email = { who: 'Sarah', subject: 'Supper', moreToHear: true };
const MINUTE = 60_000;
const HOURS = 3 * 60 * MINUTE;

describe('welcomeBack', () => {
  it('leaves thinking time alone', () => {
    expect(welcomeBack(moment({ doing: 'dictating', draft }), 19_000)).toBe('');
  });
  it.each<[string, Partial<Moment>, string]>([
    ['a draft read back', { doing: 'ready', draft }, 'You were replying to Sarah. Not sent yet.'],
    ['a new email', { doing: 'review', draft: { ...draft, isReply: false } }, 'You were writing to Sarah. Not sent yet.'],
    ['mid-dictation', { doing: 'dictating', draft }, 'You were replying to Sarah. You\'d got as far as: “i will bring the cake on”.'],
    ['nothing dictated', { doing: 'dictating', draft: { ...draft, words: '' } }, 'You were replying to Sarah. Nothing written yet.'],
    ['their email while replying', { doing: 'message', message: email, draft }, 'You were replying to Sarah. Not sent yet.'],
    ['no name yet', { doing: 'recipient' }, 'You were starting an email. I still need a name.'],
    ['an unsure reply', { doing: 'review', draft: { ...draft, mayHaveGone: true } }, 'I can\'t tell if your reply to Sarah sent. Say “check sent”.'],
    ['an unsure send with no draft', { send: h('send_unsure', 1, 'Dan') }, 'I can\'t tell if your email to Dan sent. Say “check sent”.'],
    ['still sending', { doing: 'sending', draft }, 'Still sending your email to Sarah.'],
    ['only an email', { doing: 'message', message: email }, 'You were on the email from Sarah.'],
    ['a choice', { doing: 'choosing', options: ['Sarah Jones', 'Sarah Whitlock'] }, 'I\'d asked which one: Sarah Jones or Sarah Whitlock.'],
    ['a yes or no', { doing: 'confirming', question: 'Delete that email?', message: email }, 'Nothing\'s changed. I\'d asked: Delete that email?'],
    ['a parked draft', { parked: 'Sarah', doing: 'list' }, 'Your email to Sarah is set aside, not sent.'],
    ['nothing', {}, ''],
    ['only a list', { doing: 'list' }, ''],
    ['a finished send', { send: h('sent', 1, 'Sarah') }, ''],
  ])('%s', (_name, over, line) => {
    const said = welcomeBack(moment(over), 5 * MINUTE);
    expect(said).toBe(line);
    expect(said.split(' ').filter(Boolean).length).toBeLessThanOrEqual(17);
    expect(said).not.toMatch(/you can|help|try saying/i);
  });
  it('after hours, speaks only of unfinished business', () => {
    expect(welcomeBack(moment({ doing: 'message', message: email }), HOURS)).toBe('');
    expect(welcomeBack(moment({ doing: 'confirming', question: 'Archive it?' }), HOURS)).toBe('');
    expect(welcomeBack(moment({ doing: 'ready', draft }), HOURS)).toBe('You were replying to Sarah. Not sent yet.');
    expect(welcomeBack(moment({ parked: 'Sarah' }), HOURS)).toMatch(/set aside/);
  });
});

describe('rememberedAsk', () => {
  it.each<[Partial<Moment>, string]>([
    [{ doing: 'review', draft, lastAsked: 'what time is it' }, 'replying to Sarah'],
    [{ doing: 'dictating', draft }, 'replying to Sarah, as far as “i will bring the cake on”'],
    [{ send: h('send_unsure', 1, 'Dan') }, 'sending your email to Dan, which may not have gone'],
    [{ doing: 'choosing', options: ['Sarah Jones', 'Sarah Whitlock'] }, 'choosing between Sarah Jones and Sarah Whitlock'],
    [{ doing: 'message', message: email }, 'on the email from Sarah'],
    [{ lastAsked: 'um what did the plumber say' }, 'asking “um what did the plumber say”'],
    [{}, ''],
  ])('%j', (over, clause) => expect(rememberedAsk(moment(over))).toBe(clause));
});
