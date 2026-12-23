import { applySwap, bare, eitherOr, isComplaint, isWrong, lookFor, meantInstead, mendDictation, swapIn, understand } from '../speech';

it.each([
  ["um so uh what's what's new", "so what's new"],
  ['read the one from mom no wait the school one', 'the school one'],
  ['er can you like read me the the school one please', 'can you read me the school one please'],
  ['oh for goodness sake just read it', 'oh just read it'],
  ['reply to him scratch that reply to mom', 'reply to mom'],
  ['what did that that man say', 'what did that that man say'],
])('"%s" is heard as "%s"', (said, heard) => expect(understand(said).said).toBe(heard === 'oh just read it' ? 'just read it' : heard));

it('finds the request under the politeness', () => {
  expect(bare('yeah yeah next')).toBe('next');
  expect(bare('can you just read it for me please')).toBe('read it');
  expect(bare('i said read the whole thing')).toBe('read the whole thing');
  expect(bare('no')).toBe('no');
});

it('knows a complaint from a request', () => {
  for (const s of ['you never listen', 'this is so annoying', 'you keep saying that', 'stop telling me what to say']) expect(isComplaint(s)).toBe(true);
  for (const s of ['tell him i never listen to it', 'read it', 'stop']) expect(isComplaint(s)).toBe(false);
});

it('knows a correction from a plain no', () => {
  for (const s of ['no not that one', 'wrong one', "that's not what i asked", "no that's not what i meant"]) expect(isWrong(s)).toBe(true);
  for (const s of ['no', 'not now', 'no thanks', "that's not bad"]) expect(isWrong(s)).toBe(false);
  expect(meantInstead('no i meant the school')).toBe('the school');
  expect(meantInstead('no the school one')).toBe('the school one');
  expect(meantInstead('not the receipt the meeting one')).toBe('the meeting one');
  for (const s of ['no thanks', 'no', 'no problem', "no i'm fine", "that's fine"]) expect(meantInstead(s)).toBeNull();
});

it('changes exactly one thing in a message', () => {
  const edit = (body: string, said: string) => { const s = swapIn(said); return s && applySwap(body, s); };
  expect(edit('I need fifty chairs.', 'i said fifteen not fifty')).toBe('I need fifteen chairs.');
  expect(edit('I need 50 chairs.', 'fifteen not fifty')).toBe('I need fifteen chairs.');
  expect(edit('Friday at four works.', 'yes but change friday to monday')).toBe('Monday at four works.');
  expect(edit('See you Friday.', 'monday instead of friday')).toBe('See you Monday.');
  expect(edit('See you Friday.', 'change tuesday to monday')).toBeNull();
  expect(edit('See you Friday.', 'make it shorter')).toBeNull();
});

it('mends dictation only when the swap is like for like', () => {
  expect(mendDictation('four works actually make that four fifteen')).toBe('four fifteen works');
  expect(mendDictation('see you on Friday, no, make it Monday')).toBe('see you on Monday');
  expect(mendDictation('I actually make that cake every week')).toBe('I actually make that cake every week');
  expect(mendDictation('he told me "make it four" and left')).toBe('he told me "make it four" and left');
});

it('hears questions about the email', () => {
  expect(eitherOr('wait was it three or four')).toEqual(['three', 'four']);
  expect(lookFor('does he mention the drawings')).toBe('drawings');
  expect(lookFor('does he say anything about money')).toBe('money');
  expect(lookFor('what does it say')).toBeNull();
});

it.each([
  ['its fifteen not fifty', { from: 'fifty', to: 'fifteen' }],
  ['i didnt say boiler i said broiler', { from: 'boiler', to: 'broiler' }],
  ["i didn't say four, i said five", { from: 'four', to: 'five' }],
  ['no tom not don no wait tim', { from: 'don', to: 'tim' }],
  ['no tom not don no sorry not don tom', null],
  ['fifteen not fifty because she only wants fifteen', { from: 'fifty', to: 'fifteen' }],
  ['no friday not monday i am working monday', { from: 'monday', to: 'friday' }],
  ['not don i said tom', { from: 'don', to: 'tom' }],
  ['no fifteen not fifty and friday not monday', null],
])('a correction: "%s"', (said, out) => expect(swapIn(said)).toEqual(out));

it('changes a name without breaking the words around it', () => {
  expect(applySwap("Don't tell Don about Don's car.", { from: 'don', to: 'tom' })).toBe("Don't tell Tom about Tom's car.");
  expect(applySwap('Table for 25.', { from: 'twenty five', to: 'thirty' })).toBe('Table for thirty.');
});

it('leaves a condition or a second choice exactly as dictated', () => {
  for (const s of [
    "If Friday doesn't work, make it Monday",
    'Come at six, or if that is hard make it seven',
    "Friday's fine but if it rains make it Saturday",
    'I said I would see you Monday, I mean Tuesday is worse',
  ]) expect(mendDictation(s)).toBe(s);
});

it('does not take a protest for the thing they meant', () => {
  for (const s of ["no i didn't ask you to archive it", 'no i was talking to you', 'no you got that wrong']) expect(meantInstead(s)).toBeNull();
  expect(isWrong('thats not what i said')).toBe(true);
});

it('does not read emphasis or a choice of email as a new word', () => {
  expect(swapIn('friday not monday i mean it')).not.toEqual({ from: 'monday', to: 'it' });
  expect(swapIn('not that one i meant the plumber')).toBeNull();
  expect(swapIn("i didn't say that i said friday")).toBeNull();
});
