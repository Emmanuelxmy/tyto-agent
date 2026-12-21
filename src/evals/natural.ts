import type { FakeEmail } from '../brain/__tests__/fakes';
import type { Scenario } from './harness';

// How people really talk: hesitant, impatient, fed up, halfway through changing
// their mind. All people and mail are invented. `harness.ts` also holds every
// one of these to the house rules: no menus, no nagging, no repeating yourself.

const chen1: FakeEmail = { id: 'chen1', threadId: 'friday', from: 'Alex Chen <alex.chen@work.com>', subject: 'Friday', minutesAgo: 300,
  body: 'Hi, could we meet on Friday at three? I will book the small room and bring the drawings with me. Parking is round the back of the building.' };
const chen2: FakeEmail = { id: 'chen2', threadId: 'friday', from: 'Alex Chen <alex.chen@work.com>', subject: 'Re: Friday', minutesAgo: 60,
  body: 'Sorry about this, something has come up at my end in the early afternoon and I cannot get out of it. Can we make Friday at four instead? Everything else stays the same, and I will still bring the drawings with me.' };
const rivera: FakeEmail = { id: 'rivera', from: 'Alex Rivera <alex@rivera-hardware.com>', subject: 'Your receipt', minutesAgo: 120,
  body: 'Thanks for stopping by the shop. Your receipt for the paint is below. Total 42 dollars.' };
const mom: FakeEmail = { id: 'mom', from: 'Mom <mom@family.net>', subject: 'Photos', minutesAgo: 200, body: 'Here are the photos from Sunday. The garden looks lovely.' };
const school: FakeEmail = { id: 'school', from: 'Lincoln School <office@lincoln.edu>', subject: 'Field trip form', minutesAgo: 90,
  body: 'Dear families, the class is visiting the science museum this month and we are very excited. The signed permission form is due Friday. Lunch is provided, and children should wear comfortable shoes on the day of the trip.' };
const ALEXES = [chen2, chen1, rivera];
const MORNING = [chen2, school, mom, rivera];
const people = { sarah: [{ name: 'Sarah Jones', email: 'sarah@example.com', score: 9 }] };
const toDraft = [{ say: 'what did mom say' }, { say: 'reply' }, { say: 'Friday at four works for me' }];

export const NATURAL: Scenario[] = [
  // ── The journey in the brief ──
  { id: 'two-alexes-by-topic', area: 'natural', why: 'Two people share a name; a detail settles it', emails: ALEXES, aiCalls: 0,
    steps: [{ say: 'anything from Alex?', hears: [/^Alex Chen or Alex Rivera\?$/] }, { say: 'uh the one about Friday', hears: [/^Alex Chen is asking if you can make Friday at four instead\. There's more\.$/] }] },
  { id: 'exact-words', area: 'natural', why: 'Reads the newest message word for word, then stops', emails: ALEXES, aiCalls: 0,
    steps: [{ say: 'what did alex chen say' }, { say: 'read the exact words', hears: ['Sorry about this', 'still bring the drawings with me.'], not: ['could we meet'], waits: true }] },
  { id: 'retold-then-exact', area: 'natural', why: 'Retold first; the sender\'s own words the moment they are asked for', emails: ALEXES, aiCalls: 0,
    steps: [{ say: 'what did alex chen say', hears: ['is asking if you can make Friday at four instead'] }, { say: 'what did he actually say', hears: ['Can we make Friday at four instead?', 'Sorry about this'] }] },
  { id: 'was-it-three-or-four', area: 'natural', why: 'A question about the thread, asked over the reading', emails: ALEXES, aiCalls: 0,
    steps: [{ say: 'what did alex chen say' }, { say: 'read it' }, { cutAt: 'Everything else' }, { say: 'wait, was it three or four?', hears: [/^Four\. It was three in the earlier email\.$/] }] },
  { id: 'dictation-fixes-itself', area: 'natural', why: 'A correction inside dictation, with the AI unreachable', emails: ALEXES, offline: true,
    steps: [{ say: 'what did alex chen say' }, { say: 'reply' }, { say: 'four works actually make that four fifteen', hears: [/four fifteen works/i], not: ['actually'] }] },
  { id: 'less-formal-then-undo', area: 'natural', why: 'Tone change, then back', emails: ALEXES,
    steps: [{ say: 'what did alex chen say' }, { say: 'reply' }, { say: 'four works' }, { say: 'read that back', hears: ['Four works.'] }, { say: 'less formal', hears: ['(less formal)'] }, { say: 'undo', hears: ['Four works.'], not: ['(less formal)'] }] },
  { id: 'yes-but-change', area: 'natural', why: '"Yes, but" is an edit, never a yes', emails: MORNING, aiCalls: 1, people,
    steps: [...toDraft, { say: 'yes but change Friday to Monday', hears: ['Monday at four works for me'], not: ['Friday'] }, { say: 'send' }], sent: [{ to: 'mom@family.net', body: 'Monday at four works for me.' }] },
  { id: 'never-mind-keeps-draft', area: 'natural', why: '"Never mind" stops the sending, not the writing', emails: MORNING,
    steps: [...toDraft, { say: 'never mind', hears: [/kept/i], not: [/thrown|gone/i] }, { say: 'back to my draft', hears: ['Friday at four works for me'] }] },
  { id: 'fifteen-not-fifty', area: 'natural', why: 'The classic mishearing', emails: MORNING, aiCalls: 1,
    steps: [{ say: 'what did mom say' }, { say: 'reply' }, { say: 'I need fifty chairs' }, { say: 'I said fifteen not fifty', hears: ['fifteen chairs'], not: ['fifty'] }] },

  // ── Changing your mind ──
  { id: 'no-wait-the-other', area: 'natural', why: 'Corrects themself mid-sentence', emails: MORNING, aiCalls: 0,
    steps: [{ say: "what's new" }, { say: 'read the one from mom no wait the school one', hears: ['From Lincoln School'] }] },
  { id: 'wrong-alex', area: 'natural', why: '"Not that one" moves to the only other one, without a question', emails: ALEXES, aiCalls: 0,
    steps: [{ say: 'anything from alex' }, { say: 'chen' }, { say: 'no not that one', hears: ['Alex Rivera'] }] },
  { id: 'i-meant', area: 'natural', why: 'Only the name changes; the request stays', emails: MORNING, aiCalls: 0,
    steps: [{ say: 'what did mom say' }, { say: 'no I meant the school', hears: ['Lincoln School', 'due Friday'] }] },
  { id: 'no-after-archive', area: 'natural', why: '"No!" straight after an action undoes it', emails: MORNING, aiCalls: 0,
    steps: [{ say: 'what did mom say' }, { say: 'archive it' }, { say: "no that's not what I meant", hears: [/back/i] }], actions: ['read:mom', 'archive:t-mom', 'unarchive:t-mom'] },
  { id: 'switch-mid-question', area: 'natural', why: 'A new request beats an open question', emails: ALEXES,
    steps: [{ say: 'anything from alex' }, { say: 'actually forget that just tell me whats new', hears: ['unread email'] }] },
  { id: 'switch-during-review', area: 'natural', why: 'An unrelated request during review keeps the draft', emails: MORNING,
    steps: [...toDraft, { say: 'hang on what did the school want', hears: ['due Friday'] }, { say: 'send', hears: ['Friday at four works for me'], not: [/^Sent/] }, { say: 'send' }], sent: [{ to: 'mom@family.net', body: 'Friday at four works for me.' }] },

  // ── Hesitant ──
  { id: 'ums', area: 'natural', why: 'Fillers and false starts need no AI', emails: MORNING, aiCalls: 0,
    steps: [{ say: "um so uh what's what's new", hears: ['unread email'] }, { say: 'er can you like read me the the school one please', hears: ['From Lincoln School'] }] },
  { id: 'thinking-aloud', area: 'natural', why: 'Wanting a moment gets a moment, in silence', emails: MORNING,
    steps: [{ say: 'what did mom say' }, { say: 'hmm let me think', ends: true, hears: [/^$/] }, { reopen: true, not: [/what would you like/i] }] },
  { id: 'wait-alone', area: 'natural', why: '"Wait" is answered with silence', emails: MORNING,
    steps: [{ say: 'read the one from mom' }, { cutAt: 'The garden' }, { say: 'wait', ends: true, hears: [/^$/] }] },
  { id: 'silence-is-fine', area: 'natural', why: 'First silence gently reassures while thinking; second silence pauses cleanly', emails: MORNING,
    steps: [{ say: 'what did mom say' }, { silence: 1, hears: [/Take your time|No rush/] }, { silence: 2, hears: [/pause/i], ends: true }] },
  { id: 'silence-mid-draft', area: 'natural', why: 'Silence reassures, then pauses and keeps the draft intact', emails: MORNING,
    steps: [...toDraft, { silence: 1, hears: [/Take your time|No rush/] }, { silence: 2, hears: [/pause/i], ends: true }, { reopen: true, hears: ['Friday at four works for me'] }] },
  { id: 'stop-keeps-draft', area: 'natural', why: '"Stop" is not "throw my email away"', emails: MORNING,
    steps: [...toDraft, { say: 'stop', ends: true, not: [/thrown|cancel|gone/i] }, { reopen: true, hears: ['Friday at four works for me'] }] },
  { id: 'unfinished-sentence', area: 'natural', why: 'Half a request gets a question about the missing half', emails: MORNING, offline: true,
    steps: [{ say: 'read me the one from', hears: [/^(?:From|Who)/, /\?$/] }, { say: 'the school', hears: ['Lincoln School'] }] },

  // ── Impatient ──
  { id: 'just-read-it', area: 'natural', why: 'Impatience is not a new topic', emails: MORNING, aiCalls: 0,
    steps: [{ say: 'what did the school say' }, { say: 'oh for goodness sake just read it', hears: ['Dear families'] }] },
  { id: 'get-to-the-point', area: 'natural', why: 'Too long: shorter, now', emails: MORNING, aiCalls: 0,
    steps: [{ say: 'read the one from the school' }, { cutAt: 'Lunch is' }, { say: 'too long just get to the point', hears: ['due Friday'], not: ['Lunch'] }] },
  { id: 'yeah-yeah-next', area: 'natural', why: 'Two words are enough', emails: MORNING, aiCalls: 0,
    steps: [{ say: 'list my email' }, { say: 'yes' }, { say: 'yeah yeah next', hears: [/^From /] }] },
  { id: 'two-things-at-once', area: 'natural', why: 'Two requests in one breath both happen', emails: MORNING, aiCalls: 0,
    steps: [{ say: 'list my email' }, { say: 'yes' }, { say: 'archive that and read the next one', hears: [/^Archived\. From /] }] },

  // ── Frustrated ──
  { id: 'not-listening', area: 'natural', why: 'Owns the mistake, once, briefly, and keeps the place', emails: ALEXES, offline: true,
    steps: [{ say: 'anything from alex' }, { say: 'ugh you never listen', hears: [/sorry|my fault|on me/i] }, { say: 'chen', hears: ['Alex Chen'] }] },
  { id: 'told-you-already', area: 'natural', why: 'The answer inside the complaint counts', emails: ALEXES, offline: true, aiCalls: 0,
    steps: [{ say: 'anything from alex' }, { say: 'i told you rivera', hears: ['Alex Rivera'] }] },
  { id: 'fine-is-not-an-answer', area: 'natural', why: 'A stray "fine" does not lose the question', emails: ALEXES, aiCalls: 0,
    steps: [{ say: 'anything from alex' }, { say: 'right fine' }, { say: 'chen', hears: ['Alex Chen'] }] },
  { id: 'faster-mid-question', area: 'natural', why: 'Changing the speed does not lose the question', emails: ALEXES, aiCalls: 0,
    steps: [{ say: 'anything from alex' }, { say: 'bit faster' }, { say: 'rivera', hears: ['Alex Rivera'] }] },
  { id: 'misheard-twice', area: 'natural', why: 'A question survives noise, and is never put the same way twice', emails: ALEXES, offline: true,
    steps: [{ say: 'anything from alex' }, { say: 'flibber the wotsit', hears: ['Alex'] }, { say: 'flobber wotsits again', hears: ['Alex'] }, { say: 'rivera', hears: ['Alex Rivera'] }] },
  { id: 'misheard-with-nothing-open', area: 'natural', why: 'Three failures, three different replies, no menu until it is accepted', emails: MORNING, offline: true,
    steps: [{ say: 'grommet the splines' }, { say: 'splines the grommet' }, { say: 'oh grommets' }, { say: "what's new", hears: ['unread email'] }] },
  { id: 'stop-telling-me', area: 'natural', why: 'Asked to stop explaining', emails: MORNING, offline: true,
    steps: [{ say: 'what did mom say' }, { say: 'stop telling me what to say', hears: [/okay|sure|fair|right/i] }, { say: 'reply', hears: ['Mom'] }] },
  { id: 'swearing', area: 'natural', why: 'Swearing around a request does not hide it', emails: MORNING, aiCalls: 0,
    steps: [{ say: 'what did the school say' }, { say: 'damn it I said read the whole thing', hears: ['Dear families'] }] },

  // ── Everyday manner ──
  { id: 'thanks', area: 'natural', why: 'Thanks is not a cue for more questions', emails: MORNING,
    steps: [{ say: 'what did mom say' }, { say: 'lovely thanks', not: [/\?/] }, { say: 'ok no', not: [/\?/] }] },
  { id: 'morning', area: 'natural', why: 'A greeting gets a greeting', emails: MORNING,
    steps: [{ say: 'morning tyto', hears: [/^Morning\.$/], not: [/you can/i] }, { say: 'so what have I got', hears: ['unread email'] }] },
  { id: 'does-it-mention', area: 'natural', why: 'Looks something up in the email, on the phone', emails: ALEXES, aiCalls: 0,
    steps: [{ say: 'read the one from the school', hears: [/couldn't find|nothing/i] }, { say: 'what did alex chen say' }, { say: 'does he mention the drawings', hears: ['still bring the drawings'] }, { say: 'does he say anything about money', hears: [/don't see/i] }] },
  { id: 'help-when-asked', area: 'natural', why: 'Help is short and only on request', emails: MORNING, aiCalls: 0,
    steps: [{ say: 'what can you do', hears: [/\w/] }] },
  { id: 'reads-and-stops', area: 'natural', why: 'After an email: nothing. The chime is enough', emails: MORNING, aiCalls: 0,
    steps: [{ say: 'read the one from mom', hears: [/The garden looks lovely\.$/] }, { say: 'the school one', hears: [/day of the trip\.$/] }] },
  { id: 'reminder-of-request', area: 'natural', why: 'The AI can run two things, and cannot sneak a deletion in', emails: MORNING,
    ai: { interpret: { command: { kind: 'gist', sender: 'mom' }, more: [{ kind: 'trash' }] } },
    steps: [{ say: 'so uh whats my mother on about this time', hears: ['garden'] }], actions: ['read:mom'] },
  { id: 'ai-small-talk', area: 'natural', why: 'The model answers chat itself', emails: MORNING, ai: { interpret: { command: { kind: 'unknown' }, say: 'Better for hearing you. Shall we look at the mail?', chat: true } },
    steps: [{ say: 'how are you doing today then', hears: ['Better for hearing you.'] }] },
  { id: 'unrelated-request', area: 'natural', why: 'What it cannot do is said once, and the place is kept', emails: ALEXES, ai: { interpret: { command: { kind: 'unknown' }, say: "I can't get at your calendar, only your Gmail." } },
    steps: [{ say: 'anything from alex' }, { say: 'put that in my calendar would you', hears: ['calendar'] }, { say: 'rivera', hears: ['Alex Rivera'] }] },
];
