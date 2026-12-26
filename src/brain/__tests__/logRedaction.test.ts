// Whatever throws during a conversation, no email text, address or spoken word
// may reach the device log. Errors from Gmail carry a piece of Google's reply,
// which can quote the mailbox. Every value here is made up.
import { inspect } from 'util';
import { GmailError } from '../../gmail/api';
import { Conversation, ConversationDeps } from '../conversation';
import type { ListenResult } from '../../voice/listener';

const SECRETS = /MAILSENTINEL|SUBJECTSENTINEL|SPOKENSENTINEL/;
const leak = () => new GmailError('bad_request', 400, '{"message":"Invalid To: MAILSENTINEL@example.com, subject SUBJECTSENTINEL SPOKENSENTINEL"}');
const boom = () => { throw leak(); };
const flush = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0)); };

let logged: string[] = [];
beforeEach(() => {
  logged = [];
  for (const level of ['log', 'warn', 'error', 'info', 'debug'] as const) {
    jest.spyOn(console, level).mockImplementation((...args) => { logged.push(args.map((a) => inspect(a, { depth: 5 })).join(' ')); });
  }
});
afterEach(() => jest.restoreAllMocks());

function setup(change: (deps: ConversationDeps) => void) {
  const script: ListenResult[] = [{ kind: 'heard', text: 'SPOKENSENTINEL' }, { kind: 'silence' }, { kind: 'silence' }];
  const deps: ConversationDeps = {
    speaker: { speak: async () => 'done', stop: () => {} },
    listener: { listen: async () => script.shift() ?? { kind: 'cancelled' }, finish: () => {}, cancel: () => {} },
    cues: { listening: async () => {}, thinking: () => {}, ended: async () => {}, tap: () => {} },
    brain: {
      opener: () => ({ say: 'Hi.' }),
      handle: async () => ({ say: 'Done.', then: 'end' }),
      onSilence: () => ({ say: 'Stopping.', then: 'end' }),
      hints: () => [],
    },
    keepAwake: { on: () => {}, off: () => {} },
  };
  change(deps);
  return new Conversation(deps);
}

const cases: [string, (deps: ConversationDeps) => void][] = [
  ['the brain', (d) => { d.brain.handle = async () => boom(); }],
  ['the opening line', (d) => { d.brain.opener = boom; }],
  ['speaking', (d) => { d.speaker.speak = async () => boom(); }],
  ['the step after a line', (d) => { d.brain.opener = () => ({ say: 'Hi.', then: 'end', after: async () => boom() }); }],
  ['the loop itself', (d) => { d.listener.listen = async () => boom(); }],
];

it.each(cases)('a failure in %s is logged without its contents', async (_where, change) => {
  setup(change).tap();
  await flush();
  expect(logged.length).toBeGreaterThan(0);
  expect(logged.join('\n')).not.toMatch(SECRETS);
});
