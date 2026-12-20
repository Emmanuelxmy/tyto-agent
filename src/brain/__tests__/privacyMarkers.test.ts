import type { AiClient } from '../../ai/client';
import { diagnostics } from '../../voice/diagnostics';
import { Assistant } from '../assistant';
import { makeDeps } from './fakes';

// Unique synthetic markers for a sender, address, subject and body, traced
// through follow-ups, a reply, edits, an uncertain send, the local safety
// record, diagnostics and console output. None may reach the AI, diagnostics,
// logs, or the pending-send record.
const MARKERS = ['Qorvath', 'Zemblin', 'qz7.marker@synthetic.example', 'Plinthwave', 'Glimmerkeg', 'Vexorrow'];
const EMAIL = {
  id: 'm1',
  from: 'Qorvath Zemblin <qz7.marker@synthetic.example>',
  subject: 'Plinthwave review',
  body: 'The Glimmerkeg numbers are in. Can we meet Thursday to go over Vexorrow?',
  minutesAgo: 30,
};

function leaks(text: string): string[] {
  const t = text.toLowerCase();
  return MARKERS.filter((m) => t.includes(m.toLowerCase()));
}

describe('privacy: synthetic markers from one email', () => {
  it('stay out of AI requests, diagnostics, console output and the pending-send record', async () => {
    const ai: string[] = [];
    const record = (...args: unknown[]) => { ai.push(JSON.stringify(args)); };
    const aiFake: Partial<AiClient> = {
      interpret: async (...args) => { record(...args); return null; },
      decideOnDraft: async (...args) => { record(...args); return null; },
      draftEmail: async (...args) => { record(...args); return { subject: 'Re: meeting', body: 'I can meet Thursday at four.' }; },
      reviseEmail: async (...args) => { record(...args); return { subject: 'Re: meeting', body: 'I can meet Friday at four.' }; },
    };
    const logged: string[] = [];
    const spies = (['log', 'warn', 'error', 'info'] as const).map((k) =>
      jest.spyOn(console, k).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')); }));
    diagnostics.clear();

    let pendingRaw: string | null = null;
    const { deps, mail } = makeDeps({ emails: [EMAIL], ai: aiFake });
    const a = new Assistant({
      ...deps,
      account: { ...deps.account, id: async () => 'acct-marker' },
      pendingSend: {
        get: async () => (pendingRaw ? JSON.parse(pendingRaw) : null),
        set: async (r: unknown) => { pendingRaw = JSON.stringify(r); },
        clear: async () => { pendingRaw = null; },
      } as any,
    });

    const spoken: string[] = [];
    for (const line of [
      'check my email', 'read it', 'what does he want', 'what was that about again', 'hmm who is that',
      'reply saying I can meet Thursday at four', 'read it back', 'change that to Friday',
      'what did Qorvath say', // the user may say a name; only their own words may carry it
      'make it a bit warmer',
    ]) {
      const turn = await a.handle(line);
      spoken.push(turn.say ?? '');
      turn.onSpoken?.('done');
    }
    (await a.handle('read it back')).onSpoken?.('done');
    mail.onSend(async (msg, threadId) => { mail.recordServerAccepted(msg, threadId); throw new Error('lost'); });
    spoken.push((await a.handle('send it')).say ?? '');

    spies.forEach((s) => s.mockRestore());

    // Sanity: the email really was read aloud, so the markers were in play.
    expect(leaks(spoken.join(' ')).length).toBeGreaterThan(0);

    const userSaid = /what did qorvath say/i;
    for (const entry of ai) {
      // Only the user's own utterance may carry the name they spoke.
      const withoutOwnWords = entry.replace(userSaid, '');
      expect({ entry, leaked: leaks(withoutOwnWords) }).toEqual({ entry, leaked: [] });
    }
    expect(leaks(JSON.stringify(diagnostics.recent(250)))).toEqual([]);
    expect(leaks(logged.join('\n'))).toEqual([]);
    expect(pendingRaw).not.toBeNull();
    expect(leaks(pendingRaw!)).toEqual([]);
  });
});
