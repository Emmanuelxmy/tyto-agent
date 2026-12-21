// Which model answers a request, and what happens when the better one is slow.
// No imports on purpose: the app's test suite covers this file directly
// (src/ai/__tests__/router.test.ts).
//
// The phone gives up on a request after 12 seconds (TIMEOUT_MS in
// src/ai/client.ts). The smart model therefore works to a deadline, and the
// fast model's answer is always there to fall back on: a smart model that is
// slow or down can never leave the user worse off than the fast one alone.

export type Tier = 'fast' | 'smart';

// How requests are shared between the models. 'sonnet-first' (the default)
// sends everything to the smart model except plain commands (isPlainCommand),
// and keeps the fast one as a fallback; 'legacy' is the old Haiku-first routing,
// kept so a deployment can switch back with one environment variable
// (AI_ROUTING=legacy) and no new app build.
export type Policy = 'sonnet-first' | 'legacy';
export const policyFrom = (value: string | undefined): Policy => (value?.trim() === 'legacy' ? 'legacy' : 'sonnet-first');

// Measured from the start of the task. Leaves about four seconds of the
// phone's limit for the network, sign-in check and a cold start.
export const SMART_DEADLINE_MS = 8000;
// Not worth starting a second opinion with less time than this.
export const MIN_SMART_MS = 2000;
// The fast model's own limit, so that one which hangs leaves time for the smart one.
export const FAST_DEADLINE_MS = 5000;

export type Routable =
  | { task: 'interpret'; text: string }
  | { task: 'confirm' }
  | { task: 'draft' }
  | { task: 'review' }
  | { task: 'revise'; body: string; instruction: string };

const CORRECTION = /\b(?:no wait|wait no|actually|scratch that|i mean|i meant|never ?mind|or rather|instead)\b/i;
const NEXT_STEP = /\b(?:and then|then|also|after that|as well as|but|and (?:tell|ask|say|add|make|change|remove|delete|archive|reply|send|read|open|find|email|let|remind))\b/gi;

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}'’]+/gu) ?? [];
const steps = (text: string): number => text.match(NEXT_STEP)?.length ?? 0;

// Commands that mean one thing whatever is open. The whole utterance has to
// match, so a name, a pronoun with a choice behind it ("that one"), a
// correction or a second request always goes to the smart model.
const POLITE = /\b(?:um+|uh+|er+m*|please|okay|ok|hey|tyto|can you|could you)\b/g;
const PLAIN = new RegExp(`^(?:${[
  "what'?s new", "check (?:my )?(?:e?mails?|inbox)", 'next(?: one| email)?', 'previous(?: one| email)?',
  'read (?:me )?(?:the |my )?(?:latest|newest)(?: one| email)?', 'archive (?:it|this|this one|this email)',
  'undo(?: that)?', 'help', '(?:speak |talk |go )?(?:faster|slower)', 'thanks?(?: you)?', 'good ?bye', 'bye', 'hello', 'hi',
].join('|')})$`);
export function isPlainCommand(text: string): boolean {
  const said = text.toLowerCase().replace(/’/g, "'").replace(/[^a-z' ]+/g, ' ').replace(POLITE, ' ').replace(/\s+/g, ' ').trim();
  return PLAIN.test(said);
}

export function chooseTier(req: Routable, policy: Policy = 'legacy'): Tier {
  // Short requests can need the most thought: "actually, the other one",
  // "that's a bit much", "yes but say Friday".
  if (policy === 'sonnet-first') return req.task === 'interpret' && isPlainCommand(req.text) ? 'fast' : 'smart';
  switch (req.task) {
    case 'review':
      return 'smart';
    // Light copy-editing, and a small classification that can never authorize
    // a send by itself (the phone decides that).
    case 'draft':
    case 'confirm':
      return 'fast';
    case 'interpret': {
      const count = wordsOf(req.text).length;
      if (req.text.length > 140) return 'smart';
      if (count >= 8 && CORRECTION.test(req.text)) return 'smart';
      return count >= 12 && steps(req.text) >= 2 ? 'smart' : 'fast';
    }
    case 'revise':
      return req.instruction.length <= 60 && req.body.length <= 600 && steps(req.instruction) === 0 ? 'fast' : 'smart';
  }
}

export interface InterpretationLike {
  kind: string;
  name: string | null;
  text: string | null;
  say: string | null;
}

// Words that say "I want to email someone" without saying who or what.
const GENERIC = new Set(
  ('i i\'d i\'ll want wanna need to would like can could you please let me let\'s a an the my new this that it them him her one some ' +
    'write send compose start draft make shoot drop reply respond answer email emails mail message note find search look for up ' +
    'someone somebody person hey hi ok okay um uh tyto back now').split(' '),
);

const detailWords = (text: string): string[] => wordsOf(text).map((w) => w.replace(/’/g, "'")).filter((w) => !GENERIC.has(w));

// The fast model gave up, or returned a command that leaves out something the
// person evidently said. "Write a new email" has no recipient and is fine;
// "shoot that landlord guy a note" with no recipient is not.
export function needsSecondLook(said: string, got: InterpretationLike): boolean {
  if (got.kind === 'unknown') return true;
  if (wordsOf(said).length < 2) return false;
  const name = got.name?.trim();
  const text = got.text?.trim();
  switch (got.kind) {
    case 'find':
      return !name && !text;
    case 'answer':
      return !got.say?.trim();
    case 'compose':
      if (!name) return detailWords(said).length >= 2;
      return !text && detailWords(said).length - detailWords(name).length >= 3;
    case 'reply':
      return !name && !text && detailWords(said).length >= 2;
    default:
      return false;
  }
}

// Where `timeoutMs` is left out, runTask applies the tier's own deadline.
export type Call<T> = (tier: Tier, limits: { timeoutMs?: number; signal?: AbortSignal }) => Promise<T>;

// Run on the smart model, with the fast one answering alongside as a backup
// (it costs about a thirtieth as much). If the smart model misses its
// deadline or fails, the backup is already there.
export async function smartWithBackup<T>(call: Call<T>): Promise<T> {
  const abort = new AbortController();
  const backup = call('fast', { signal: abort.signal });
  backup.catch(() => {}); // handled below, if it is needed at all
  try {
    const answer = await call('smart', { timeoutMs: SMART_DEADLINE_MS });
    abort.abort();
    return answer;
  } catch {
    return backup;
  }
}

// Run on the fast model, and ask the smart one at most once if the answer
// looks incomplete, or the fast one fails, and there is still time.
export async function fastThenSmart<T extends InterpretationLike>(
  said: string,
  call: Call<T>,
  now: () => number = Date.now,
): Promise<T> {
  const started = now();
  let first: T;
  try {
    first = await call('fast', {});
  } catch (e) {
    const left = SERVER_BUDGET_MS - (now() - started);
    if (left < MIN_FALLBACK_MS) throw e;
    return call('smart', { timeoutMs: Math.min(left, SMART_DEADLINE_MS) });
  }
  if (!needsSecondLook(said, first)) return first;
  const left = SMART_DEADLINE_MS - (now() - started);
  if (left < MIN_SMART_MS) return first;
  try {
    const second = await call('smart', { timeoutMs: left });
    // A partial command beats a second "I don't know".
    return second.kind === 'unknown' && first.kind !== 'unknown' ? first : second;
  } catch {
    return first;
  }
}

// Everything the server may spend on one request before the phone gives up
// (12 s), leaving room for the network and a cold start.
export const SERVER_BUDGET_MS = 10500;
// The least time worth giving the fallback.
export const MIN_FALLBACK_MS = 1500;

// Sonnet first, and the fast model only if Sonnet fails or misses its
// deadline. Unlike smartWithBackup, the fast model is not called alongside,
// so an ordinary request costs one call, not two.
export async function smartThenFast<T>(call: Call<T>, now: () => number = Date.now): Promise<T> {
  const started = now();
  try {
    return await call('smart', { timeoutMs: SMART_DEADLINE_MS });
  } catch (e) {
    const left = SERVER_BUDGET_MS - (now() - started);
    if (left < MIN_FALLBACK_MS) throw e;
    return call('fast', { timeoutMs: left });
  }
}
