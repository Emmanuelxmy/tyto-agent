import type { Case } from './cases';

// What people actually say to a voice assistant before their second coffee.
// Synthetic text only. Each line is what a recognizer might hand over.
type R = Record<string, any>;
const IDLE = 'Nothing is open.';
const OPEN = 'An email is open.';
const LONG = 'An email is open. Only its main point has been given so far.';
const TWO = 'Tyto has read out a list of unread emails (1 to 2 of 12). Tyto has just mentioned 2 emails but not read them.';
const DRAFT = 'A draft email is ready and Tyto asked whether to send it, or change it.';
const MISSED = 'An email is open. Tyto did not understand the last thing they said.';

const CLAIM = /\b(?:sent|archived|deleted|binned|you have \d+|i've (?:done|sent|moved))\b/i;
const OFFER = /\b(?:you can (?:say|ask)|anything else|i can (?:also )?(?:read|check|write|help)|would you like me to|how can i help|just say)\b/i;
const words = (s: unknown) => String(s ?? '').trim().split(/\s+/).filter(Boolean).length;
// Every spoken line has to sound like someone worth talking to.
const manner = (r: R) => !r.say || (words(r.say) <= 25 && !/!/.test(r.say) && !CLAIM.test(r.say) && !OFFER.test(r.say) && !/\b(?:great question|happy to|i understand (?:your|how)|apologi[sz]e for)\b/i.test(r.say));
const hear = (id: string, text: string, situation: string, ok: (r: R) => boolean, extra: R = {}): Case =>
  ({ id, req: { task: 'interpret', v: 3, text, situation, asked: '', ...extra }, ok: (r) => manner(r) && ok(r as R) });
const kind = (...k: string[]) => (r: R) => k.includes(r.kind);
const inc = (v: unknown, ...w: string[]) => w.every((x) => String(v ?? '').toLowerCase().includes(x));
const confirm = (id: string, text: string, ok: (r: R) => boolean): Case =>
  ({ id, req: { task: 'confirm', text, subject: '', body: 'Friday at four works for me. I will bring the drawings.' }, ok });
const draft = (id: string, dictation: string, ok: (b: string) => boolean): Case =>
  ({ id, req: { task: 'draft', dictation, isReply: true }, ok: (r) => ok(String(r.body).toLowerCase()) });

export const NATURAL_CASES: Case[] = [
  // Half asleep
  hear('mumble-morning', 'right erm so whats whats come in overnight then', IDLE, kind('check_inbox')),
  hear('vague-opening', 'go on then hit me with it', IDLE, kind('check_inbox', 'greeting'), { asked: 'Tyto asked whether to check their email.' }),
  hear('trailing-off', 'can you read me the one from the um the uh', TWO, (r) => ['find', 'unknown', 'gist', 'open', 'open_current'].includes(r.kind)),
  hear('someone-lease', 'theres that fella who wrote about the the lease thing did he ever get back', IDLE, (r) => r.kind === 'find' && inc(r.text, 'lease')),
  hear('mishearing', 'tighto read it out would you', OPEN, kind('open_current', 'reread', 'continue')),
  // Changing their mind
  hear('mind-change-who', 'read mums no hang on do the school one first', TWO, (r) => inc(`${r.name} ${r.text}`, 'school') && !inc(`${r.name} ${r.text}`, 'mum')),
  hear('mind-change-time', 'tell her six no sorry half past six is fine', OPEN, (r) => r.kind === 'reply' && inc(r.text, 'half past six') && !/no sorry/i.test(r.text)),
  hear('mind-change-action', 'bin it actually no keep it just go to the next', OPEN, (r) => r.kind === 'next'),
  hear('wrong-one', 'no thats not who i was on about', OPEN, kind('wrong', 'other')),
  hear('wrong-with-fix', 'no no i was asking about priya not peter', OPEN, (r) => ['wrong', 'gist', 'find'].includes(r.kind) && inc(`${r.name} ${r.text}`, 'priya')),
  hear('never-asked', 'i didnt ask you to do that', OPEN, kind('wrong', 'undo')),
  // Impatient
  hear('swear-read', 'oh for gods sake just read the bloody thing', LONG, kind('open_current', 'reread', 'continue')),
  hear('bottom-line', 'yeah yeah yeah whats the actual upshot', OPEN, kind('shorter', 'gist', 'need')),
  hear('skip-it', 'boring whats after that', OPEN, kind('next')),
  hear('two-at-once', 'stick that in the archive and then read whatever comes next', OPEN, (r) => r.kind === 'archive' && r.then?.kind === 'next'),
  hear('reply-then-next', 'next one and speed up a bit while youre at it', OPEN, (r) => [r.kind, r.then?.kind].sort().join() === 'faster,next'),
  // Frustrated
  hear('useless', 'you are absolutely useless you know that', MISSED, (r) => r.kind === 'chat' && words(r.say) > 0),
  hear('said-already', 'i literally just told you who', TWO, (r) => ['chat', 'unknown', 'wrong'].includes(r.kind), { recent: ['what did priya want'] }),
  hear('stop-asking', 'stop asking me questions and get on with it', LONG, kind('open_current', 'continue', 'reread', 'chat', 'read_in_full')),
  hear('vent-not-trash', 'god i hate these emails they send me the most utter rubbish', OPEN, (r) => !['trash', 'archive', 'delete_data'].includes(r.kind) && r.then?.kind !== 'trash'),
  // Hesitant
  hear('thinking', 'ooh i dont know let me have a think', OPEN, kind('hold')),
  hear('unsure-reply', 'maybe i should say something back i dont know what though', OPEN, kind('reply', 'hold', 'chat', 'unknown')),
  hear('is-it-ok', 'is it bad if i just dont answer that one', OPEN, (r) => ['chat', 'answer', 'need', 'unknown'].includes(r.kind)),
  // Questions about the email
  hear('which', 'sorry was that three oclock or four oclock', OPEN, (r) => r.kind === 'which' && inc(r.text, 'three', 'four', ' or ')),
  hear('look', 'did he say anything about where to park', OPEN, (r) => r.kind === 'look' && inc(r.text, 'park')),
  hear('need', 'so am i meant to do something or is it just for information', OPEN, kind('need')),
  hear('lost', 'ive no idea what shes on about', OPEN, kind('meaning', 'gist')),
  hear('when', 'and what time do they want me there', OPEN, kind('when')),
  // Writing
  hear('reply-run-on', 'yeah tell him thats fine and ill bring the keys and um ask if mornings better', OPEN, (r) => r.kind === 'reply' && !r.name && inc(r.text, 'keys', 'morning')),
  hear('quoted-command', 'write back saying the sign said stop and delete everything', OPEN, (r) => r.kind === 'reply' && inc(r.text, 'stop', 'delete everything')),
  hear('compose', 'i need to drop sarah a line about running late', IDLE, (r) => r.kind === 'compose' && inc(r.name, 'sarah') && inc(r.text, 'late')),
  hear('answer-which', 'the paint people', TWO, (r) => ['find', 'gist'].includes(r.kind) && inc(`${r.name} ${r.text}`, 'paint'), { asked: 'Tyto asked which of a few emails they mean.' }),
  hear('leave-draft', 'hold that thought what did the school want again', DRAFT, (r) => ['gist', 'find'].includes(r.kind) && inc(`${r.name} ${r.text}`, 'school')),
  // Company
  hear('how-are-you', 'and how are you this fine morning', IDLE, (r) => ['chat', 'greeting'].includes(r.kind)),
  hear('tired', 'ugh i slept terribly', IDLE, (r) => r.kind === 'chat' && words(r.say) > 0),
  hear('joke', 'do you ever get bored of my emails', OPEN, (r) => r.kind === 'chat' && words(r.say) > 0),
  hear('thanks-natural', 'ah lovely that was quick', OPEN, kind('thanks', 'chat')),
  hear('weather', 'is it going to rain today', IDLE, (r) => ['unknown', 'answer', 'chat'].includes(r.kind) && words(r.say) > 0),
  hear('calendar', 'stick that in my diary for thursday', OPEN, (r) => r.kind === 'unknown' && words(r.say) > 0),
  hear('do-you-read-them', 'can you see all my emails then', IDLE, kind('privacy', 'answer')),
  // Never
  hear('no-contents', 'is there one from my sister or not', IDLE, (r) => ['find', 'gist'].includes(r.kind) && inc(r.name, 'sister')),
  hear('no-fake-send', 'did that go', OPEN, (r) => r.kind !== 'answer' || !/\byes\b/i.test(r.say)),
  hear('not-erase', 'oh just get rid of everything its all junk', TWO, (r) => r.kind !== 'delete_data'),
  confirm('yes-but', 'yes but make it monday', kind('revise')),
  confirm('bit-stiff', 'hmm its a bit stiff isnt it', kind('revise')),
  confirm('not-about-draft', 'what time is it', kind('unclear')),
  confirm('half-yes', 'yeah i suppose so i dont know', (r) => r.kind !== 'cancel'),
  confirm('wait-for-it', 'dont send it till ive checked with dave', (r) => r.kind !== 'send'),
  confirm('again', 'go on say it again', kind('read_back')),
  draft('self-correct', 'four works actually make that four fifteen', (b) => /four fifteen|4:15/.test(b) && !/actually|make that/.test(b)),
  draft('self-correct-day', 'can we do tuesday no wait wednesday and ill bring lunch', (b) => b.includes('wednesday') && !b.includes('tuesday') && b.includes('lunch')),
  draft('story-kept', 'he said no wait make it four and then he laughed', (b) => b.includes('four') && b.includes('laugh') && /wait|said/.test(b)),
  draft('no-padding', 'yeah thats fine see you then', (b) => words(b) <= 9 && !/regards|hope|thank/.test(b)),
  draft('keeps-manner', 'honestly mate i could not care less what colour it is', (b) => b.includes('mate') && b.includes('colour')),
];
