import type { Moment, Repair } from '../moment';
import { easierWay, heardAs, repairAsked, takeOut } from '../repair';

const moment = (over: Partial<Moment> = {}): Moment => ({
  now: 0, turn: 3, doing: 'nothing', message: null, draft: null, parked: '', question: '', options: [],
  last: null, history: [], send: null, lastSaid: '', heardAll: true, lastAsked: '', misses: 0, voiceOver: false, isNew: false, ...over,
});
const draft = (words: string, mayHaveGone = false) => ({ to: 'Sam Reed', isReply: true, words, mayHaveGone });
const review = moment({ doing: 'review', draft: draft('Tell Don the boiler is fifty pounds, see you Friday.') });
const dictating = moment({ doing: 'dictating', draft: draft('Ask Don about the boiler on Thursday') });
const opening = moment({ doing: 'dictating', draft: draft('') });
const swap = (from: string, to: string): Repair => ({ kind: 'swap', from, to });

describe('a wrong word', () => {
  it.each<[string, Repair]>([
    ['no i said tom not don', swap('don', 'tom')],
    ['its fifteen not fifty', swap('fifty', 'fifteen')],
    ['no um its fifteen not fifty', swap('fifty', 'fifteen')],
    ['i didnt say boiler i said broiler', swap('boiler', 'broiler')],
    ["no i didn't say boiler, i said broiler", swap('boiler', 'broiler')],
    ['for fuck sake i said tom not don', swap('don', 'tom')],
    ['not don i said tom', swap('don', 'tom')],
    ['no tom not don no wait tim', swap('don', 'tim')],
    ['fifteen not fifty because she only wants fifteen', swap('fifty', 'fifteen')],
    ['no its spelled b r o i l e r', swap('boiler', 'broiler')],
  ])('%s', (said, out) => expect(repairAsked(said, review)).toEqual(out));

  it('is taken while dictating only when it names a word already there', () => {
    expect(repairAsked('no i said tom not don', dictating)).toEqual(swap('don', 'tom'));
    expect(repairAsked('no i said tuesday not wednesday', dictating)).toBeNull();
    expect(repairAsked('no i said tom not don', opening)).toBeNull();
    expect(repairAsked('monday not thursday', dictating)).toBeNull();
  });

  it('leaves edits to the editor', () => expect(repairAsked('change friday to monday', review)).toBeNull());
});

describe('a different one', () => {
  it.each([
    ['no i meant the plumber', 'the plumber'],
    ['not that one the other sarah', 'the other sarah'],
    ['no the school one', 'the school one'],
    ['sorry i meant my sister', 'my sister'],
    ['not the receipt the meeting one', 'the meeting one'],
  ])('%s', (said, words) => expect(repairAsked(said, moment({ doing: 'message' }))).toEqual({ kind: 'instead', words }));
});

describe('a protest', () => {
  it.each(['thats not what i said', "that's not what i said", 'you got that wrong', "you've got it wrong", 'no no no', 'you misheard me', "no that's not what i said"])(
    '%s', (said) => expect(repairAsked(said, review)).toEqual({ kind: 'heard_wrong' }));

  it.each(['i didnt ask you to archive it', 'put that back', 'why did you open that', "that's not what i wanted", 'not that one', "no that's not what i meant", 'i never asked you to delete that'])(
    '%s', (said) => expect(repairAsked(said, moment({ doing: 'message' }))).toEqual({ kind: 'did_wrong' }));
});

describe('who it was for', () => {
  it.each(['no i was talking to you', 'dont write that', 'take that bit out that was for you', 'sorry that was for you', "i was talking to you not writing that", "don't put that in"])(
    'for Tyto: %s', (said) => expect(repairAsked(said, dictating)).toEqual({ kind: 'for_you' }));

  it.each(['not you', 'sorry i was talking to my daughter', 'that was the radio', 'not you im talking to my wife', "sorry that wasn't for you", 'no not you'])(
    'not for Tyto: %s', (said) => expect(repairAsked(said, dictating)).toEqual({ kind: 'not_for_you' }));
});

describe('left alone', () => {
  it.each([
    "that's not what i said to tom", 'i meant the blue one', 'i was talking to you yesterday about the fence',
    'i was talking to you', 'that was for you', 'i was talking to my daughter', 'that was my daughter',
    "i didn't ask you to come", "i didn't ask you to do that", 'put that back in the shed when you are done', 'no problem at all',
    'no the meeting is still on friday', 'not you as well', 'i got that wrong', 'no', 'yes', 'send', 'no dont send it',
  ])('while dictating: %s', (said) => expect(repairAsked(said, dictating)).toBeNull());

  it.each(['no', 'no no', 'yes', 'send it', 'no thanks', "no i'm fine", 'read it', 'no send it', 'i meant to send it', 'no i said send it', "that's not bad", 'what did i say'])(
    'elsewhere: %s', (said) => expect(repairAsked(said, review)).toBeNull());

  it('a repeated no answering a question is an answer', () => expect(repairAsked('no no no', moment({ doing: 'confirming' }))).toBeNull());
});

describe('saying what was heard', () => {
  it('quotes their words and asks for the bit', () => {
    expect(heardAs(moment({ lastAsked: 'move it to nine' }))).toBe('I heard: move it to nine. Which bit is wrong?');
    expect(heardAs(dictating)).toBe('I heard: Ask Don about the boiler on Thursday. Which bit is wrong?');
    expect(heardAs(moment({ doing: 'review', draft: draft('Hi Sam. See you at nine.'), lastAsked: 'read it' }))).toBe('I heard: See you at nine. Which bit is wrong?');
    expect(heardAs(moment())).toBe('What did I get wrong?');
  });
});

describe('taking a remark back out', () => {
  it.each<[string, string, string | null]>([
    ['See you Friday. Can you hear me', 'can you hear me', 'See you Friday.'],
    ['See you Friday can you hear me.', 'Can you hear me', 'See you Friday'],
    ['Hello. Are you listening? See you Friday.', 'are you listening', 'Hello. See you Friday.'],
    ['Are you there', 'are you there', ''],
    ['I wonder if you are there on Friday.', 'you are there', null],
    ['See you Friday.', 'see you monday', null],
    ['See you Friday.', '', null],
  ])('%s without "%s"', (from, last, out) => expect(takeOut(from, last)).toBe(out));
});

describe('when the same correction keeps failing', () => {
  const all = (m: Moment) => [2, 3, 4, 5].map((n) => easierWay(n, m));

  it('offers the names, then letters, then numbers, then stops', () => {
    const m = moment({ doing: 'choosing', options: ['Sarah Jones', 'Sarah Lee'] });
    expect(all(m)).toEqual([
      'Sarah Jones, or Sarah Lee?',
      'Just the first letters of the name will do.',
      'Say one for Sarah Jones, or two for Sarah Lee.',
      "Let's leave it there. Nothing happens unless you ask.",
    ]);
  });

  it('takes a draft one word at a time and says it is safe', () => {
    const lines = all(review);
    expect(new Set(lines).size).toBe(4);
    expect(lines[3]).toBe("Let's leave it there. Your draft to Sam Reed is kept, and it hasn't been sent.");
  });

  it('never says unsent about one that may have gone', () => {
    expect(easierWay(9, moment({ draft: draft('Hi', true) }))).toBe('Let\'s leave it there. It may have sent, so say "check sent" before anything else.');
  });

  it('keeps every line short', () => {
    for (const m of [review, dictating, opening, moment(), moment({ doing: 'recipient' })]) {
      for (const line of all(m)) expect(line.split(' ').length).toBeLessThanOrEqual(18);
    }
  });
});
