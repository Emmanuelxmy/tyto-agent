import { normalize } from '../commands';
import type { Doing, Happening, Moment, OrientKind } from '../moment';
import { orient, orientAsked } from '../orient';

const NOW = 1_800_000_000_000;
const moment = (over: Partial<Moment> = {}): Moment => ({
  now: NOW, turn: 5, doing: 'nothing', message: null, draft: null, parked: '', question: '', options: [], last: null, history: [], send: null,
  lastSaid: '', heardAll: true, lastAsked: '', misses: 0, voiceOver: false, isNew: false, ...over,
});
const draft = (words = 'Bring the cake on Friday.') => ({ to: 'Sarah', isReply: true, words, mayHaveGone: false });
const h = (kind: Happening['kind'], over: Partial<Happening> = {}): Happening => ({ kind, who: 'Sarah', at: NOW - 1000, turn: 4, ...over });
const kindOf = (said: string, doing: Doing = 'nothing') => orientAsked(normalize(said), doing)?.kind ?? null;

describe('knowing an orientation question when it is one', () => {
  const asks: Record<OrientKind, string[]> = {
    happened: ['wait, what happened?', 'what just happened', "what's happened", 'um what happened there', 'what did I just do', 'what the hell happened', 'did I delete it', 'where did my email go', 'what was that noise', 'why did you stop', "you've gone quiet"],
    where: ['where am I', 'wait where am I', "what's going on", 'whats going on now', "I'm lost", "I'm a bit confused", 'sorry where are we up to', "I don't know what's going on", "I've no idea what's happening", 'what was I doing', "I've lost my place", 'which email am I on', 'what the hell is going on', 'wear am i'],
    worked: ['did that work', 'did it work', 'did you get that', 'is that done', 'has it saved', 'did you change it', 'did that do anything'],
    listening: ['are you listening', 'hello are you there', 'hello?', 'can you hear me', 'is this thing on', 'tyto', 'do I talk now', 'are you still there', 'is anybody there', 'testing testing one two'],
    saying: ['what was I saying', 'sorry what was I saying again', 'what have I got so far', "I've forgotten what I was saying", 'where did I get to', 'I lost my train of thought', "read me what I've got so far"],
    sent: ['did you send that', 'did that go', 'has it gone yet', 'did you send it already', "please tell me you didn't send that", "it hasn't gone has it", 'have I sent it'],
    out: ['how do I get out of here', 'how do I get out of this', 'how do I stop', 'how can I leave this', 'is there a way out', 'how do I go back'],
    next: ['what am I supposed to do now', 'what do I do', 'what now', 'now what', 'what do I say', "I'm stuck", 'what do you want me to say', 'what was the question', "I don't know what to do"],
  };
  for (const [kind, said] of Object.entries(asks)) {
    it.each(said)(`${kind}: %s`, (s) => expect(kindOf(s)).toBe(kind));
  }

  it.each([
    'where am I meeting her', 'did that work out for Tom', 'what happened with the boiler', 'are you there on Thursday', 'did you send that parcel',
    'what was I supposed to bring', 'what happened to Dad', "what's going on with the school", 'who is this from', "what's next", 'did Sarah send it', 'how do I get there',
    'what did she say', 'where is it', 'what time does it start', 'reply', 'next', 'send it', "don't send that", 'read it', 'I am confused about the invoice', 'what do I owe', 'what does he want', 'how do I pay',
    'what did you say', 'is it done by Friday', 'when did it happen', 'can I leave it till Monday',
  ])('leaves alone: %s', (s) => expect(kindOf(s)).toBeNull());

  it('while dictating, only answers outright what nobody would write to a friend', () => {
    const sure = (s: string) => orientAsked(normalize(s), 'dictating')?.sure;
    for (const s of ['are you listening', 'what was I saying', 'how do I get out of here', 'tyto where am I', 'have I sent it', 'which email am I on']) expect([s, sure(s)]).toEqual([s, true]);
    for (const s of ['where am I', 'what happened', 'did that work', 'are you there', 'did you get that', "I'm lost", 'what do I do']) expect([s, sure(s)]).toEqual([s, false]);
    for (const s of ['hello', 'hello hello', 'hello there', 'hi there', 'are you there on Thursday', 'did you get that parcel I sent', 'what happened I waited an hour', 'where am I going to park', 'are you there tell me when you land']) expect([s, sure(s)]).toEqual([s, undefined]);
  });

  it('keeps what else was said in the same breath', () => {
    expect(orientAsked('are you there read me the last bit', 'message')).toEqual({ kind: 'listening', sure: true, rest: 'read me the last bit' });
    expect(orientAsked("where am i tell her i'm late", 'message')).toEqual({ kind: 'where', sure: true, rest: "tell her i'm late" });
    expect(orientAsked('hello are you there what happened', 'message')).toEqual({ kind: 'happened', sure: true, rest: '' });
  });

  it('"where was I" means the words while writing, and the place otherwise', () => {
    expect(kindOf('where was I', 'dictating')).toBe('saying');
    expect(kindOf('where was I', 'message')).toBe('where');
  });
});

describe('what it answers', () => {
  const settings: Record<Doing, Partial<Moment>> = {
    nothing: {}, list: {}, message: { message: { who: 'Sarah', subject: 'Supper', moreToHear: false } },
    choosing: { options: ['Sarah', 'Tom'], question: 'Sarah, or Tom?' }, recipient: { draft: { ...draft('Hello there'), to: '' } },
    dictating: { draft: draft() }, review: { draft: draft() }, ready: { draft: draft() },
    confirming: { question: "Archive Sarah's email?" }, sending: { draft: draft() },
  };
  const kinds: OrientKind[] = ['happened', 'where', 'worked', 'listening', 'saying', 'sent', 'out', 'next'];
  const happenings: (Happening | null)[] = [null, ...(['sent', 'send_failed', 'send_unsure', 'draft_started', 'draft_changed', 'draft_unchanged', 'draft_kept', 'draft_dropped', 'draft_back', 'opened', 'listed', 'found_none', 'archived', 'trashed', 'marked', 'undone', 'not_understood', 'no_connection', 'paused', 'came_back', 'settings', 'home'] as const).map((k) => h(k))];

  it('always says something short, whole and free of instructions to look or tap', () => {
    for (const [doing, over] of Object.entries(settings)) {
      for (const kind of kinds) {
        for (const last of happenings) {
          const m = moment({ doing: doing as Doing, ...over, last, send: last && /^sen/.test(last.kind) ? last : null });
          const say = orient(kind, m);
          const where = `${doing}/${kind}/${last?.kind}: ${say}`;
          expect([where, say.length > 5, /[.?”]$/.test(say)]).toEqual([where, true, true]);
          expect([where, say.replace(/“[^”]*”/g, '').split(/\s+/).length <= 30]).toEqual([where, true]);
          expect([where, /\b(?:sorry|tap|screen|see|look at|press|swipe|undefined|null|AI)\b/i.test(say)]).toEqual([where, false]);
          expect([where, / {2}|\.\.(?!\.)|’s’s/.test(say)]).toEqual([where, false]);
        }
      }
    }
  });

  it('never says a draft has gone, or that something worked, unless it did', () => {
    for (const doing of ['dictating', 'review', 'ready', 'recipient'] as Doing[]) {
      expect(orient('sent', moment({ doing, ...settings[doing] }))).toBe("No, it hasn't been sent.");
      expect(orient('worked', moment({ doing, ...settings[doing], last: h('not_understood') }))).toMatch(/^No\./);
    }
    const unsure = moment({ doing: 'ready', draft: { ...draft(), mayHaveGone: true }, last: h('send_unsure'), send: h('send_unsure') });
    for (const kind of kinds) expect(orient(kind, unsure)).not.toMatch(/\b(?:has|have) gone\b|was sent|not sent|hasn't been sent/i);
  });

  it('says who and when for something sent', () => {
    const send = h('sent', { at: NOW - 125_000 });
    expect(orient('sent', moment({ send, last: send }))).toBe('Yes. Your email to Sarah was sent 2 minutes ago.');
    expect(orient('sent', moment({ doing: 'dictating', send: h('sent', { who: 'Tom' }), draft: draft() }))).toBe("No, it hasn't been sent. The one to Tom went just now.");
  });

  it('gives their own words back', () => {
    expect(orient('saying', moment({ doing: 'dictating', draft: draft('bring the cake on') }))).toBe('So far: “bring the cake on”. Carry on.');
    expect(orient('happened', moment({ doing: 'ready', draft: draft(), last: h('draft_changed', { what: 'make it saturday' }) }))).toBe('You said “make it saturday”, and I changed your draft to Sarah. Not sent yet.');
  });
});
