import { GmailError } from '../../gmail/api';
import { Assistant } from '../assistant';
import { FakeEmail, makeDeps } from './fakes';

const emails: FakeEmail[] = ['Ana', 'Bo', 'Cy', 'Di', 'Ed'].map((name, i) => ({ id: name, from: `${name} <${name}@x.com>`, subject: `Note ${i}`, body: `Can you call ${name} back?`, minutesAgo: i + 1 }));

describe('a briefing when Gmail is slow or failing', () => {
  it('goes ahead with what has arrived, and says how much that was', async () => {
    jest.useFakeTimers();
    try {
      const { deps } = makeDeps({ emails });
      const real = deps.mail.message;
      deps.mail.message = (id) => (id === 'Cy' ? new Promise(() => {}) : real(id));
      const turn = new Assistant(deps).handle("what's new");
      await jest.advanceTimersByTimeAsync(4000);
      const { say } = await turn;
      expect(say).toContain('You have 5 unread emails. Ana');
      expect(say).toContain("That's from the newest 2.");
      expect(say).not.toContain('Di');
    } finally {
      jest.useRealTimers();
    }
  });

  it('survives one email that will not load', async () => {
    const { deps } = makeDeps({ emails });
    const real = deps.mail.message;
    deps.mail.message = async (id) => { if (id === 'Cy') throw new GmailError('network', 0); return real(id); };
    expect((await new Assistant(deps).handle("what's new")).say).toContain("That's from the newest 2.");
  });

  it('lists them if none load, and says so if signed out', async () => {
    const { deps } = makeDeps({ emails });
    deps.mail.message = async () => { throw new GmailError('network', 0); };
    expect((await new Assistant(deps).handle("what's new")).say).toContain('1, Ana: Note 0');
    const out = makeDeps({ emails });
    out.deps.mail.message = async () => { throw new GmailError('auth', 401); };
    expect((await new Assistant(out.deps).handle("what's new")).then).toBe('end');
  });
});
