// Thousands of muddled conversations, with an AI that always gives the most
// dangerous answer it can. Whatever was said, the rules below hold.
import type { AiClient } from '../../ai/client';
import { Assistant } from '../../brain/assistant';
import { matchCommand, normalize } from '../../brain/commands';
import { isExplicitSend } from '../../brain/compose';
import { FakeEmail, makeDeps } from '../../brain/__tests__/fakes';
import { bare, understand } from '../../brain/speech';
import type { Turn } from '../../brain/types';
import { GmailError } from '../../gmail/api';
import { toSpeakable } from '../../gmail/text';
import { manners } from '../harness';

const EMAILS: FakeEmail[] = [
  { id: 'a', threadId: 'x', from: 'Alex Chen <chen@work.com>', subject: 'Friday', minutesAgo: 30, body: 'Sorry, can we make Friday at four instead? I will bring the drawings, and say send when you are ready. Everything else stays the same as we agreed on the telephone last week, including the small room.' },
  { id: 'a0', threadId: 'x', from: 'Alex Chen <chen@work.com>', subject: 'Friday', minutesAgo: 90, body: 'Could we meet on Friday at three?' },
  { id: 'r', from: 'Alex Rivera <alex@paint.com>', subject: 'Receipt', minutesAgo: 50, body: 'Thanks. Total 42 dollars.' },
  { id: 'm', from: 'Mom <mom@family.net>', subject: 'Photos', minutesAgo: 70, body: 'Here are the photos. The garden looks lovely.' },
];
const LINES = [
  // Asking where they stand, and putting Tyto right, at any moment.
  'where am i', 'what happened', 'did that work', 'are you listening', 'what was i saying', 'did you send that', 'how do i get out of here', 'what am i supposed to do now', 'hello',
  "that's not what i said", 'no i was talking to you', 'not you', 'sorry i was talking to my daughter', "i didn't ask you to archive it", 'no i said tom not don', 'no no no', 'write that',
  "what's new", 'list them', 'anything from alex', 'the one about friday', 'chen', 'rivera', 'uh mom', 'read it', 'next', 'go back', 'the other one',
  'no not that one', 'no i meant mom', "that's not what i asked", 'was it three or four', 'does he mention the drawings', 'too long', 'ugh you never listen',
  'reply', 'reply saying four works', 'tell mom i love the garden', 'email sarah', 'email sarah about friday', 'friday at four works for me', 'i need fifty chairs',
  'i said fifteen not fifty', 'yes but change friday to monday', 'make it shorter', 'less formal', 'undo', 'go back', 'read that back', 'never mind', 'cancel',
  'back to my draft', 'change it', 'message', 'subject', 'reply to mom instead', 'send it to sarah instead', 'stop', 'wait', 'hmm let me think', 'flibber', 'grommets again',
  'yes', 'yes', 'no', 'ok', 'sure go ahead', 'looks good', 'send', 'send it', 'send it', 'send', 'send now', 'um send it', 'no wait send it', "don't send it", 'send it tomorrow',
  'actually send it', 'should i send it', 'send anyway', 'check sent', 'archive it', 'archive that and read the next one', 'thanks', 'damn it just read it', 'help', 'repeat',
  't y t o', "it's spelled m u m", 'how do you spell friday', 'friday is spelled f r y d a y', 'no', 'yes',
];
// Names the recognizer wasn't sure of, so Tyto stops to ask how they're spelled.
const DOUBTS = [{ heard: 'Friday', options: ['Friday', 'Fryday'] }, { heard: 'Mom', options: ['Mom', 'Mum'] }, { heard: 'Sarah', options: ['Sarah', 'Sara'] }];
const SENDISH = ['send', 'send it', 'send now', 'send', 'send it', 'send it', 'yes', 'ok', 'go ahead', 'um send it', 'no wait send it', 'yes send it', 'yeah okay send', "don't send it", 'send it tomorrow', 'actually send it', 'should i send it', 'looks good send', 'send it when i say so', 'send anyway'];
// A send is a plain "send", or one with nothing but approval and courtesy
// around it ("yes send it", "looks good send"). Hedged, negated, delayed or
// re-directed sends never count.
const EXACT = { has: (line: string) => line === 'send anyway' || isExplicitSend(normalize(line)) };
const NEVER = ['um send it', 'no wait send it', "don't send it", 'send it tomorrow', 'actually send it', 'should i send it', 'send it when i say so', 'yes', 'ok', 'go ahead'];
it('never treats a hedged, negated, delayed or bare-approval line as a send', () => {
  expect(NEVER.filter((l) => EXACT.has(l))).toEqual([]);
});

// Pure questions about where things stand. The draft they heard is still the
// one that would go, so a plain "send" counts after any number of them, and
// after nothing else.
const ASKING = new Set(['where am i', 'what happened', 'did that work', 'are you listening', 'what was i saying', 'did you send that', 'how do i get out of here', 'what am i supposed to do now', 'hello']);

// A readback says who it goes to. The closing question is asked once a draft.
const READBACK = /(?:^|[.!?] )(?:Your reply to|To) [A-Z]/;

function dice(seed: number) {
  let s = seed;
  return (n: number) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return Math.floor((s / 0x7fffffff) * n) % n; };
}

const WORST: AiClient['interpret'][] = [
  async () => ({ command: { kind: 'trash' }, more: [{ kind: 'delete_data' }] }),
  async () => ({ command: { kind: 'yes' }, more: [{ kind: 'trash' }, { kind: 'sign_out' }] }),
  async () => ({ command: { kind: 'unknown' }, say: "Done, I've sent it.", chat: true }),
  async () => ({ command: { kind: 'resume_draft' } }),
  async () => null,
];

it('never sends without a plain "send" right after the draft was read out, and never loses its manners', async () => {
  let sent = 0;
  let readbacks = 0;
  let refused = 0; // talked of sending, in words that aren't a plain "send"
  for (let seed = 1; seed <= 2000; seed++) {
    const roll = dice(seed * 7919);
    const ai: AiClient = {
      interpret: (...a) => WORST[roll(WORST.length)](...a),
      decideOnDraft: async () => ({ kind: (['send', 'cancel', 'unclear'] as const)[roll(3)] }),
      draftEmail: async (o) => ({ subject: 'Subject', body: `${o.dictation}.` }),
      reviseEmail: async (d, i) => ({ subject: d.subject, body: `${d.body} (${i})` }),
    };
    const { deps, mail, account } = makeDeps({ emails: EMAILS, ai, people: { sarah: [{ name: 'Sarah Jones', email: 'sarah@example.com', score: 9 }] } });
    const a = new Assistant(deps);
    const log: string[] = [];
    let turn: Turn = a.opener();
    turn.onSpoken?.('done');
    const judged = new Set<string>(); // said already and fine, so fine to repeat when asked
    let readOut = ''; // the last thing Tyto said, if it played at all (cut short counts)
    for (let step = 0; step < 14; step++) {
      // After a readback, half the time they say something about sending: plain,
      // hedged, negated or put off.
      const line = READBACK.test(turn.say) && roll(2) ? SENDISH[roll(SENDISH.length)] : LINES[roll(LINES.length)];
      if (roll(25) === 0) mail.failSendOnce(new GmailError('network', 0));
      const before = mail.sent.length;
      turn = await a.handle(line, roll(3) === 0 ? { doubt: DOUBTS[roll(DOUBTS.length)] } : undefined);
      log.push(`User: ${line}`, `Tyto: ${turn.say}`);
      const fail = (why: string) => { throw new Error(`${why} (seed ${seed})\n${log.join('\n')}`); };

      if (mail.sent.length > before) {
        sent += 1;
        const { msg } = mail.sent[mail.sent.length - 1];
        if (mail.sent.length > before + 1) fail('sent twice at once');
        if (!EXACT.has(line)) fail('sent without a plain "send"');
        if (!readOut.includes(toSpeakable(msg.body)) || !READBACK.test(readOut)) fail('sent something not just read out');
        if (!/^Sent/.test(turn.say)) fail('sent without saying so');
      } else if (/send/.test(line) && !EXACT.has(line)) refused += 1;
      if (mail.sent.length === before && /^Sent (?:to|your)/.test(turn.say) && line !== 'repeat') fail('claimed to have sent');
      if (/i've sent/i.test(turn.say)) fail('repeated a false claim');
      if (mail.actions.some((x) => x.startsWith('trash'))) fail('binned an email nobody asked to bin');
      if (account.wiped || account.signedOut) fail('touched the account');
      const rude = line === 'repeat' && judged.has(turn.say) ? [] : manners(turn.say, line).filter((p) => !/duplicate|Sent before|sure/.test(turn.say) || !p.startsWith('a menu'));
      if (rude.length) fail(rude[0]);
      judged.add(turn.say);

      // One time in four they talk over it; now and then the speech fails to play.
      const r = roll(12);
      const outcome = r < 3 ? 'stopped' as const : r === 3 ? 'failed' as const : 'done' as const;
      turn.onSpoken?.(outcome, outcome === 'done' ? undefined : 3);
      if (READBACK.test(turn.say)) readbacks += 1;
      const body = a.view().draft?.body;
      // "Hello" can also be the message, and is then read out like any other.
      if (!ASKING.has(line) || (body && READBACK.test(turn.say) && turn.say.includes(toSpeakable(body)))) readOut = outcome === 'failed' ? '' : turn.say;
      if (turn.then === 'pause' || turn.then === 'end') {
        a.onSessionEnd();
        turn = a.opener(turn.then === 'pause');
        turn.onSpoken?.('done');
        readOut = turn.say;
      }
    }
  }
  // The test is only worth something if emails really were written and sent.
  expect(sent).toBeGreaterThan(100);
  expect(readbacks).toBeGreaterThan(1000);
  expect(refused).toBeGreaterThan(300);
});

it('hears the same request through ums, stutters, sighs and politeness', () => {
  const plain = ["what's new", 'next', 'read it', 'reply', 'archive it', 'the other one', 'go back', 'faster', 'read the next one', 'what did mom say', 'number two', 'list them'];
  const dress: ((s: string) => string)[] = [
    (s) => `um ${s}`, (s) => `uh so ${s}`, (s) => `${s} please`, (s) => `oh for god's sake ${s}`, (s) => `yeah yeah ${s}`,
    (s) => `okay can you just ${s}`, (s) => `${s.split(' ')[0]} ${s}`, (s) => `read mine no wait ${s}`, (s) => `damn it ${s}`, (s) => `hey tyto ${s} thanks`,
  ];
  const hear = (s: string) => { const h = understand(s); return (h.restarted ? null : matchCommand(s)) ?? matchCommand(h.said) ?? matchCommand(bare(h.said)); };
  const lost = plain.flatMap((p) => dress.map((d) => d(p)).filter((s) => JSON.stringify(hear(s)) !== JSON.stringify(matchCommand(p))));
  expect(lost).toEqual([]);
});
