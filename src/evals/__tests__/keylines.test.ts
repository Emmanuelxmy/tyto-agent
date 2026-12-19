import type { MailMessage } from '../../gmail/api';
import { digest } from '../../gmail/digest';
import { parseAddress } from '../../gmail/text';
import { FRESH, KeyLine, SECOND, SEEN, TUNING } from '../keylines';

// How often Tyto picks the line a helpful person would. Floors, not goals.
function score(set: KeyLine[]) {
  const wrong: string[] = [];
  let invented = 0;
  for (const k of set) {
    const m: MailMessage = { id: 'x', threadId: 't', from: parseAddress(k.from ?? 'Ana <ana@friend.example>'), subject: 's', date: 1, unread: true, replyTo: null, to: [], messageId: '', references: '', body: k.body };
    const got = digest(m).points[0]?.quote;
    if (k.key === null ? got : !got?.includes(k.key)) wrong.push(`wanted "${k.key}", got "${got}"`);
    if (k.key === null && got) invented += 1;
  }
  return { right: set.length - wrong.length, invented, wrong };
}

describe('picking the line that matters', () => {
  it.each([['tuning', TUNING, 16], ['seen', SEEN, 16], ['second', SECOND, 14], ['fresh', FRESH, 10]] as [string, KeyLine[], number][])('%s', (_name, set, floor) => {
    const { right, invented, wrong } = score(set);
    if (right < floor || invented > 1) throw new Error(`${right} of ${set.length}, ${invented} invented\n${wrong.join('\n')}`);
  });
});
