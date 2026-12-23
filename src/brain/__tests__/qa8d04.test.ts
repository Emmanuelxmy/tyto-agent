import { Assistant } from '../assistant';
import type { Turn } from '../types';
import { INBOX, makeDeps } from './fakes';

// "No thanks" and "replace Friday with Monday" went to the AI, and failed without it.
function rig() {
  const asked: string[] = [];
  const d = makeDeps({ emails: INBOX, ai: {
    draftEmail: async ({ dictation }) => ({ subject: '', body: dictation }),
    decideOnDraft: async () => { asked.push('confirm'); return null; },
    reviewDraft: async () => { asked.push('review'); return null; },
    canReview: () => true,
  } });
  const a = new Assistant(d.deps);
  const hear = async (t: Turn) => { t.onSpoken?.('done'); await t.after?.(); return t.say; };
  const say = async (text: string) => hear(await a.handle(text));
  const drafted = async () => { await say('open the latest'); await say('reply'); await say('I can do Friday'); };
  return { ...d, a, asked, say, drafted, body: () => a.view().draft?.body };
}

describe('said about a draft, settled on the phone', () => {
  it.each(['no thanks', 'no thank you'])('%s: asks what to change, sends nothing', async (words) => {
    const r = rig();
    await r.drafted();
    expect(await r.say(words)).toMatch(/change/i);
    expect(r.asked).toEqual([]);
    expect(r.mail.sent).toHaveLength(0);
  });

  it('"replace Friday with Monday" swaps the word', async () => {
    const r = rig();
    await r.drafted();
    await r.say('replace Friday with Monday');
    expect(r.body()).toBe('I can do Monday');
    expect(r.asked).toEqual([]);
  });
});
