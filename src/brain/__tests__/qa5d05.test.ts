import { GmailError } from '../../gmail/api';
import { Assistant } from '../assistant';
import { INBOX, makeDeps } from './fakes';

// Sarah, Alex, Mom. Alex's is permanently deleted on another device after listing.
const rig = () => {
  const made = makeDeps({ emails: INBOX });
  const message = made.deps.mail.message;
  made.deps.mail.message = async (id) => {
    if (id === 'b') throw new GmailError('not_found', 404);
    return message(id);
  };
  return new Assistant(made.deps);
};

describe('an email deleted elsewhere in the middle of the list', () => {
  it('"next" steps over it', async () => {
    const a = rig();
    await a.handle("what's new");
    await a.handle('read the first one');
    let heard = '';
    for (let i = 0; i < 2; i++) heard += (await a.handle('next')).say;
    expect(heard).toMatch(/Call me/);
    expect(heard).not.toMatch(/can't find that email/);
  });

  it('reading one after another goes past it', async () => {
    const a = rig();
    const first = await a.handle('read them all');
    first.onSpoken?.('done');
    expect((await a.advance())!.say).toMatch(/Call me/);
  });
});
