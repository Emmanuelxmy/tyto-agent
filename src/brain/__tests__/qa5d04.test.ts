import { GmailError } from '../../gmail/api';
import { Assistant } from '../assistant';
import { INBOX, makeDeps } from './fakes';

describe('reading one after another when one email will not load', () => {
  it('carries on from there when they say continue', async () => {
    const made = makeDeps({ emails: INBOX });
    let fails = 1;
    const message = made.deps.mail.message;
    made.deps.mail.message = async (id) => {
      if (id === 'b' && fails-- > 0) throw new GmailError('network', 0);
      return message(id);
    };
    const a = new Assistant(made.deps);
    const first = await a.handle('read them all');
    first.onSpoken?.('done');
    expect((await a.advance())!.say).toMatch(/reach Gmail/);
    expect((await a.handle('continue')).say).toMatch(/Approved/);
  });
});
