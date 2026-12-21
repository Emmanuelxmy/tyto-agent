import { readFileSync } from 'fs';
import { join } from 'path';
import {
  chooseTier, fastThenSmart, InterpretationLike, MIN_FALLBACK_MS, MIN_SMART_MS, needsSecondLook, policyFrom, SERVER_BUDGET_MS,
  SMART_DEADLINE_MS, smartThenFast, smartWithBackup, Tier,
} from '../../../server/lib/route';

const got = (over: Partial<InterpretationLike>): InterpretationLike => ({ kind: 'unknown', name: null, text: null, say: null, ...over });
const interpret = (text: string) => chooseTier({ task: 'interpret', text });

describe('choosing a model', () => {
  it('always drafts and confirms on the fast one', () => {
    expect(chooseTier({ task: 'draft' })).toBe('fast');
    expect(chooseTier({ task: 'confirm' })).toBe('fast');
  });

  it('sends ordinary commands to the fast one', () => {
    for (const said of ["what's new", 'did the landlord ever reply about the deposit', "shoot sarah a note saying I am running late"]) {
      expect({ said, tier: interpret(said) }).toEqual({ said, tier: 'fast' });
    }
  });

  it('sends long, corrected or multi-part commands to the smart one', () => {
    expect(interpret('a'.repeat(141))).toBe('smart');
    expect(interpret('email sarah about friday no wait email the other sarah')).toBe('smart');
    expect(interpret('find the one from my bank and then read it and tell them I already paid')).toBe('smart');
  });

  it('sends only short single edits of short drafts to the fast one', () => {
    const revise = (instruction: string, body = 'See you Thursday.') => chooseTier({ task: 'revise', instruction, body });
    expect(revise('say Friday instead')).toBe('fast');
    expect(revise('say Friday', 'a'.repeat(600))).toBe('fast');
    expect(revise('say Friday', 'a'.repeat(601))).toBe('smart');
    expect(revise('a'.repeat(61))).toBe('smart');
    expect(revise('make it shorter and then say Friday')).toBe('smart');
  });
});

describe('spotting an incomplete answer', () => {
  it('asks again when details were dropped', () => {
    expect(needsSecondLook('mumble', got({}))).toBe(true);
    expect(needsSecondLook('get a note over to that landlord guy', got({ kind: 'compose' }))).toBe(true);
    expect(needsSecondLook('email sarah saying the train broke down', got({ kind: 'compose', name: 'Sarah' }))).toBe(true);
    expect(needsSecondLook('look for the thing', got({ kind: 'find' }))).toBe(true);
  });

  it('leaves complete answers alone', () => {
    expect(needsSecondLook('I want to write a new email', got({ kind: 'compose' }))).toBe(false);
    expect(needsSecondLook('email sarah jones', got({ kind: 'compose', name: 'Sarah Jones' }))).toBe(false);
    expect(needsSecondLook('can you reply to this', got({ kind: 'reply' }))).toBe(false);
    expect(needsSecondLook('archive it please', got({ kind: 'archive' }))).toBe(false);
  });
});

describe('escalating', () => {
  const said = 'get a note over to that landlord guy';
  const complete = got({ kind: 'compose', name: 'landlord', text: 'hello' });
  const setup = (answers: Record<Tier, () => Promise<InterpretationLike>>) => {
    const calls: { tier: Tier; timeoutMs?: number }[] = [];
    const call = (tier: Tier, { timeoutMs }: { timeoutMs?: number }) => { calls.push({ tier, timeoutMs }); return answers[tier](); };
    return { calls, call };
  };

  it('makes one call when the fast answer is complete', async () => {
    const { calls, call } = setup({ fast: async () => complete, smart: async () => got({}) });
    expect(await fastThenSmart(said, call)).toBe(complete);
    expect(calls.map((c) => c.tier)).toEqual(['fast']);
  });

  it('asks the smart model exactly once, within what is left of the deadline', async () => {
    let clock = 0;
    const { calls, call } = setup({ fast: async () => { clock += 1500; return got({}); }, smart: async () => got({ say: 'still lost' }) });
    expect((await fastThenSmart(said, call, () => clock)).say).toBe('still lost');
    expect(calls).toEqual([{ tier: 'fast', timeoutMs: undefined }, { tier: 'smart', timeoutMs: SMART_DEADLINE_MS - 1500 }]);
  });

  it('keeps the fast answer when time is short, the smart one fails, or it knows less', async () => {
    const partial = got({ kind: 'compose' });
    let clock = 0;
    const late = setup({ fast: async () => { clock = SMART_DEADLINE_MS - MIN_SMART_MS + 1; return partial; }, smart: async () => complete });
    expect(await fastThenSmart(said, late.call, () => clock)).toBe(partial);
    expect(late.calls).toHaveLength(1);
    const down = setup({ fast: async () => partial, smart: () => Promise.reject(new Error('down')) });
    expect(await fastThenSmart(said, down.call)).toBe(partial);
    const worse = setup({ fast: async () => partial, smart: async () => got({}) });
    expect(await fastThenSmart(said, worse.call)).toBe(partial);
  });

  it('has the fast answer ready if the smart model misses its deadline', async () => {
    const { calls, call } = setup({ fast: async () => complete, smart: () => Promise.reject(new Error('timeout')) });
    expect(await smartWithBackup(call)).toBe(complete);
    expect(calls).toEqual([{ tier: 'fast', timeoutMs: undefined }, { tier: 'smart', timeoutMs: SMART_DEADLINE_MS }]);
  });

  it('drops the backup once the smart model has answered, even if the backup failed', async () => {
    let signal: AbortSignal | undefined;
    const answer = await smartWithBackup<string>((tier, limits) => {
      if (tier === 'smart') return Promise.resolve('smart');
      signal = limits.signal;
      return Promise.reject(new Error('fast is down'));
    });
    expect(answer).toBe('smart');
    expect(signal?.aborted).toBe(true);
  });
});

describe('server limits and logs', () => {
  it('finish before the phone gives up', () => {
    const client = readFileSync(join(__dirname, '../client.ts'), 'utf8');
    const phone = Number(client.match(/TIMEOUT_MS = (\d+)/)?.[1]);
    expect(phone - SMART_DEADLINE_MS).toBeGreaterThanOrEqual(3000);
  });

  it('hold counts, never words', () => {
    const tasks = readFileSync(join(__dirname, '../../../server/lib/tasks.ts'), 'utf8');
    const logs = tasks.match(/console\.\w+\(.*\);/g) ?? [];
    expect(logs).toHaveLength(1);
    expect(logs[0]).not.toMatch(/\b(?:text|dictation|body|subject|instruction|user|system|parsed_output|content)\b/);
  });
});

describe('sonnet first', () => {
  const sonnet = (req: Parameters<typeof chooseTier>[0]) => chooseTier(req, 'sonnet-first');

  it('sends every request that needs understanding or writing to the smart model, however short', () => {
    for (const text of ['the other one', "that's a bit much", 'wait what did he mean', 'next to Sarah', 'archive that and read the next one', 'check my mail for the bank', 'no', 'send it']) {
      expect({ text, tier: sonnet({ task: 'interpret', text }) }).toEqual({ text, tier: 'smart' });
    }
    expect(sonnet({ task: 'draft' })).toBe('smart');
    expect(sonnet({ task: 'review' })).toBe('smart');
    expect(sonnet({ task: 'revise', instruction: 'warmer', body: 'Hi.' })).toBe('smart');
  });

  it('gives the fast model only plain commands', () => {
    for (const text of ["what's new", 'Okay, next one please.', 'um check my email', 'read me the latest one', 'archive this one', 'thanks']) {
      expect({ text, tier: sonnet({ task: 'interpret', text }) }).toEqual({ text, tier: 'fast' });
    }
  });

  it('reads the decision on a draft with the smart model too', () => {
    expect(sonnet({ task: 'confirm' })).toBe('smart');
  });

  it('never pins a request to the fast model, whatever app version sent it', () => {
    const tasks = readFileSync(join(__dirname, '../../../server/lib/tasks.ts'), 'utf8');
    expect(tasks).not.toMatch(/\)\('fast'/); // caller(...)('fast') would skip Sonnet
    expect(tasks).toContain("|| 'claude-sonnet-5-6'");
  });

  it('is switched back by one setting', () => {
    expect(policyFrom(undefined)).toBe('sonnet-first');
    expect(policyFrom('legacy')).toBe('legacy');
    expect(policyFrom(' legacy ')).toBe('legacy');
    expect(policyFrom('anything else')).toBe('sonnet-first');
    expect(chooseTier({ task: 'interpret', text: 'the other one' }, 'legacy')).toBe('fast');
  });
});

describe('smart, then fast only if needed', () => {
  const answer = got({ kind: 'next' });

  it('makes one call when the smart model answers', async () => {
    const calls: Tier[] = [];
    const result = await smartThenFast(async (tier) => { calls.push(tier); return answer; });
    expect(result).toBe(answer);
    expect(calls).toEqual(['smart']);
  });

  it('falls back to the fast model with the time that is left', async () => {
    let clock = 0;
    const calls: { tier: Tier; timeoutMs?: number }[] = [];
    const result = await smartThenFast(async (tier, { timeoutMs }) => {
      calls.push({ tier, timeoutMs });
      if (tier === 'smart') { clock += 3000; throw new Error('overloaded'); }
      return answer;
    }, () => clock);
    expect(result).toBe(answer);
    expect(calls).toEqual([{ tier: 'smart', timeoutMs: SMART_DEADLINE_MS }, { tier: 'fast', timeoutMs: SERVER_BUDGET_MS - 3000 }]);
  });

  it('gives up rather than start a fallback with no time left', async () => {
    let clock = 0;
    const calls: Tier[] = [];
    await expect(smartThenFast(async (tier) => {
      calls.push(tier);
      clock = SERVER_BUDGET_MS - MIN_FALLBACK_MS + 1;
      throw new Error('timeout');
    }, () => clock)).rejects.toThrow('timeout');
    expect(calls).toEqual(['smart']);
  });
});
