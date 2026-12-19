jest.mock('../../auth/google', () => ({ getIdentityToken: async () => 'token' }));
import { draftEmail, interpret, reviseEmail, toCommand } from '../client';

const answer = (result: unknown) => {
  global.fetch = jest.fn(async () => new Response(JSON.stringify({ ok: true, result }), { status: 200 })) as any;
};

describe('edited drafts from the server', () => {
  // The server leaves a reply's subject empty on purpose.
  it('accepts an edited reply with no subject', async () => {
    answer({ subject: '', body: 'See you Monday.' });
    expect(await reviseEmail({ subject: '', body: 'See you Friday.' }, 'change friday to monday', true)).toEqual({ subject: '', body: 'See you Monday.' });
    expect(await draftEmail({ dictation: 'see you monday', isReply: true })).toEqual({ subject: '', body: 'See you Monday.' });
  });

  it('still needs a subject for a new email, and always a body', async () => {
    answer({ subject: '', body: 'Hello.' });
    expect(await reviseEmail({ subject: 'Hi', body: 'Hey.' }, 'more formal', false)).toBeNull();
    answer({ subject: '', body: '' });
    expect(await reviseEmail({ subject: '', body: 'Hey.' }, 'shorter', true)).toBeNull();
  });

  // The server marks off the draft with triple quotes, and the model
  // sometimes hands them back. They once went out in an email.
  it('removes the quote marks the server puts around a draft', async () => {
    answer({ subject: 'Noon', body: '"""\nSee you Monday.\n"""' });
    expect(await reviseEmail({ subject: 'Noon', body: 'x' }, 'monday', false)).toEqual({ subject: 'Noon', body: 'See you Monday.' });
    answer({ subject: 'Noon', body: 'She said "see you Monday."' });
    expect((await reviseEmail({ subject: 'Noon', body: 'x' }, 'monday', false))?.body).toBe('She said "see you Monday."');
  });
});

describe('the newer protocol', () => {
  const sentBody = () => JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);

  it('asks for the newer kinds and keeps context short', async () => {
    answer({ kind: 'gist', number: null, name: 'Priya', text: null, say: null });
    expect(await interpret('what is priya after', '', 'x', ['a', 'b', 'c', 'd'.repeat(500)])).toEqual({ command: { kind: 'gist', sender: 'Priya' } });
    expect(sentBody()).toMatchObject({ v: 2, recent: ['b', 'c', 'd'.repeat(200)] });
  });

  it('leaves the draft alone when a detail is missing', async () => {
    answer({ subject: '', body: 'Call him on .', missing: 'his phone number.' });
    expect(await reviseEmail({ subject: '', body: 'Call him.' }, 'add his number', true, ['call him'])).toEqual({ subject: '', body: 'Call him.', missing: 'his phone number' });
    expect(sentBody()).toMatchObject({ v: 2, said: ['call him'] });
  });

  it('works with a server that does not know about missing details', async () => {
    answer({ subject: '', body: 'Call him soon.' });
    expect(await reviseEmail({ subject: '', body: 'Call him.' }, 'add soon', true)).toEqual({ subject: '', body: 'Call him soon.' });
  });

  it('never treats a pronoun as a name to look up', () => {
    const raw = { number: null, text: 'yes', say: null };
    expect(toCommand({ ...raw, kind: 'reply', name: 'him' })).toEqual({ command: { kind: 'reply', body: 'yes' } });
    expect(toCommand({ ...raw, kind: 'compose', name: 'her' })).toEqual({ command: { kind: 'reply', body: 'yes' } });
  });

  it('ignores a kind it has never heard of', () => {
    expect(toCommand({ kind: 'forward_everything', number: null, name: null, text: null, say: null })).toBeNull();
  });
});
