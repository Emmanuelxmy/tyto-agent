jest.mock('../../auth/google', () => ({ getIdentityToken: async () => 'token' }));
import { draftEmail, reviseEmail } from '../client';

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
