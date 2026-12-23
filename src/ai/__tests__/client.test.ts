jest.mock('../../auth/google', () => ({ getIdentityToken: async () => 'token' }));
import { _resetProtocolForTest, _resetWarmForTest, warm, AI_LIMITS, decideOnDraft, draftEmail, interpret, reviewDraft, reviseEmail, toCommand } from '../client';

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

  it('never silently truncates long dictation, drafts, or instructions exceeding server limits', async () => {
    const fetchSpy = jest.fn();
    global.fetch = fetchSpy as any;

    const tooLong = 'a'.repeat(AI_LIMITS.dictation + 50);
    expect(await draftEmail({ dictation: tooLong, isReply: false })).toBeNull();
    expect(await reviseEmail({ subject: 'Hi', body: tooLong }, 'fix grammar', false)).toBeNull();
    expect(await reviseEmail({ subject: 'Hi', body: 'ok' }, 'x'.repeat(AI_LIMITS.instruction + 10), false)).toBeNull();
    expect(await decideOnDraft('hello', 'Hi', tooLong)).toBeNull();
    expect(await interpret('x'.repeat(AI_LIMITS.interpretText + 10), '', '')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('the newer protocol', () => {
  const sentBody = () => JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);

  it('asks for the newer kinds and keeps context short', async () => {
    answer({ kind: 'gist', number: null, name: 'Priya', text: null, say: null });
    expect(await interpret('what is priya after', '', 'x', ['a', 'b', 'c', 'd'.repeat(500)])).toEqual({ command: { kind: 'gist', sender: 'Priya' } });
    expect(sentBody()).toMatchObject({ v: 6, recent: ['a', 'b', 'c', 'd'.repeat(200)] });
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

  it('steps back for a server that only knows the version before', async () => {
    const seen: number[] = [];
    global.fetch = jest.fn(async (_url: string, init: any) => {
      const { v } = JSON.parse(init.body);
      seen.push(v);
      return v > 5 ? { ok: false, status: 400, json: async () => ({ ok: false }) } : { ok: true, status: 200, json: async () => ({ ok: true, result: { kind: 'next', number: null, name: null, text: null, say: null } }) };
    }) as any;
    expect(await interpret('onwards', '', '')).toEqual({ command: { kind: 'next' } });
    await interpret('onwards', '', '');
    expect(seen).toEqual([6, 5, 5]);
  });

  it('files the email with the number that was said, not the open one', () => {
    const raw = { name: null, text: null, say: null };
    expect(toCommand({ ...raw, kind: 'archive', number: 2 })).toEqual({ command: { kind: 'at', act: 'archive', index: 1 } });
    expect(toCommand({ ...raw, kind: 'archive', number: null })).toEqual({ command: { kind: 'archive' } });
  });

  it('ignores a kind it has never heard of', () => {
    expect(toCommand({ kind: 'forward_everything', number: null, name: null, text: null, say: null })).toBeNull();
  });
});

describe('version 3', () => {
  beforeEach(() => _resetProtocolForTest());

  it('understands two requests, corrections, questions and small talk', () => {
    const raw = (kind: string, extra = {}) => toCommand({ kind, number: null, name: null, text: null, say: null, ...extra });
    expect(raw('archive', { then: { kind: 'next', number: null, name: null, text: null } })).toEqual({ command: { kind: 'archive' }, more: [{ kind: 'next' }] });
    expect(raw('wrong', { name: 'the School' })).toEqual({ command: { kind: 'wrong', instead: 'the school' } });
    expect(raw('which', { text: 'Three or four' })).toEqual({ command: { kind: 'which', a: 'three', b: 'four' } });
    expect(raw('chat', { say: 'Morning.' })).toEqual({ command: { kind: 'unknown' }, say: 'Morning.', chat: true });
    // "Send" is not something the AI can ask for, first or second.
    expect(raw('next', { then: { kind: 'send', number: null, name: null, text: null } })).toEqual({ command: { kind: 'next' } });
  });

  it('steps back a version at a time for a server that does not know it yet', async () => {
    const seen: number[] = [];
    global.fetch = jest.fn(async (_u: string, init: any) => {
      const { v } = JSON.parse(init.body);
      seen.push(v);
      return v >= 3 ? new Response(JSON.stringify({ ok: false, error: 'bad_request' }), { status: 400 })
        : new Response(JSON.stringify({ ok: true, result: { kind: 'next', number: null, name: null, text: null, say: null } }), { status: 200 });
    }) as any;
    expect(await interpret('go on to the one after', '', '')).toEqual({ command: { kind: 'next' } });
    await interpret('and another', '', '');
    expect(seen).toEqual([6, 5, 4, 3, 2, 2]);
  });
});

describe('waking the server as Tyto opens', () => {
  beforeEach(() => _resetWarmForTest());
  const calls = () => (global.fetch as jest.Mock).mock.calls;

  it('sends no words, and not again while the connection is fresh', async () => {
    global.fetch = jest.fn(async () => new Response('{"ok":true}', { status: 200 })) as any;
    await warm();
    await warm();
    expect(calls()).toHaveLength(1);
    expect(JSON.parse(calls()[0][1].body)).toEqual({ task: 'warm' });
  });

  it('is harmless when an older server turns it down, or there is no network', async () => {
    _resetProtocolForTest();
    global.fetch = jest.fn(async () => new Response('{"ok":false}', { status: 400 })) as any;
    await expect(warm()).resolves.toBeUndefined();
    global.fetch = jest.fn(async () => new Response('{"ok":true,"result":{}}', { status: 200 })) as any;
    await interpret('hello', '', '');
    expect(JSON.parse(calls()[0][1].body).v).toBe(6); // still the newest protocol
    _resetWarmForTest();
    global.fetch = jest.fn(async () => { throw new Error('offline'); }) as any;
    await expect(warm()).resolves.toBeUndefined();
  });
});

describe('orientation and repair through the AI', () => {
  beforeEach(() => _resetProtocolForTest());
  const raw = (kind: string, extra = {}) => toCommand({ kind, number: null, name: null, text: null, say: null, ...extra });

  it('only names the question or the mistake; the phone answers', () => {
    expect(raw('orient', { aspect: 'listening', say: 'Yes, and your email is fine.' })).toEqual({ command: { kind: 'orient', ask: 'listening' } });
    expect(raw('orient')).toEqual({ command: { kind: 'orient', ask: 'where' } });
    expect(raw('misheard')).toEqual({ command: { kind: 'repair', repair: { kind: 'heard_wrong' } } });
    expect(raw('not_for_me')).toEqual({ command: { kind: 'repair', repair: { kind: 'not_for_you' } } });
  });

  it('says nothing new to the server while the new instructions are off', async () => {
    const seen: { v: number; can?: string[] }[] = [];
    global.fetch = jest.fn(async (_u: string, init: any) => {
      const body = JSON.parse(init.body);
      seen.push(body);
      return body.v > 5 ? new Response('{"ok":false}', { status: 400 })
        : new Response(JSON.stringify({ ok: true, result: { kind: 'next', number: null, name: null, text: null, say: null } }), { status: 200 });
    }) as any;
    process.env.EXPO_PUBLIC_AWARE_PROMPTS = 'off';
    try {
      let fresh!: typeof import('../client');
      jest.isolateModules(() => { fresh = require('../client'); });
      await fresh.interpret('is this thing on', '', '');
    } finally { delete process.env.EXPO_PUBLIC_AWARE_PROMPTS; }
    expect(seen.map((b) => [b.v, b.can])).toEqual([[6, undefined], [5, undefined]]);
  });

  it('switched on, says what it can do in fixed words, and not to a server too old to know version 6', async () => {
    const seen: { v: number; can?: string[] }[] = [];
    global.fetch = jest.fn(async (_u: string, init: any) => {
      const body = JSON.parse(init.body);
      seen.push(body);
      return body.v > 5 ? new Response('{"ok":false}', { status: 400 })
        : new Response(JSON.stringify({ ok: true, result: { kind: 'next', number: null, name: null, text: null, say: null } }), { status: 200 });
    }) as any;
    try {
      let fresh!: typeof import('../client');
      jest.isolateModules(() => { fresh = require('../client'); });
      await fresh.interpret('is this thing on', '', '');
    } finally { delete process.env.EXPO_PUBLIC_AWARE_PROMPTS; }
    expect(seen.map((b) => [b.v, b.can])).toEqual([[6, ['orient', 'repair']], [5, undefined]]);
  });

  it('keeps the answer to a question asked along with a change', async () => {
    answer({ kind: 'revise', subject: null, body: 'See you Friday.', missing: null, say: 'It said Thursday.' });
    expect(await reviewDraft('does it say friday, if not make it friday', { subject: '', body: 'See you Thursday.' }, true))
      .toEqual({ kind: 'revise', draft: { subject: '', body: 'See you Friday.' }, say: 'It said Thursday.' });
  });
});
