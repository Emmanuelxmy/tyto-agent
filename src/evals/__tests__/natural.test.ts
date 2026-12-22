// Plays the conversations in ../natural through the real assistant, the real
// client and the real server prompts. Where the server would ask Claude, this
// looks for an answer in answers.json; without one it writes the exact prompt
// to pending.json and stops that conversation there. Someone (or a stand-in
// model) answers, and it is run again until nothing is pending.
//
//   NATURAL_DIR=/some/folder NATURAL_ONLY=0-11 npx jest src/evals/__tests__/natural.test.ts
//
// NATURAL_FILE plays another file of conversations instead, such as
// ../natural/testers.json: invented ones, about things testers have raised.
//
// To compare two versions of the code, add NATURAL_FROM=/the/earlier/folder. An
// answer given there to the same sentence, in the same conversation, for the
// same task is used again when the prompt around it has changed. calls.json
// says which were, and how big every prompt was.
//
// Skipped otherwise: the result depends on whoever gave the answers.
import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

jest.mock('../../auth/google', () => ({ getIdentityToken: async () => 'token' }));
import { ai } from '../../ai/client';
import { Assistant } from '../../brain/assistant';
import { makeDeps } from '../../brain/__tests__/fakes';
import { runTask, TaskRequest } from '../../../server/lib/tasks';

const DIR = process.env.NATURAL_DIR ?? '';
const FROM = process.env.NATURAL_FROM ?? '';
const [from, to] = (process.env.NATURAL_ONLY ?? '0-999').split('-').map(Number);
const read = (file: string, or: unknown) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : or);
// What the model made of the current turn, for tracing a wrong answer.
const readings: unknown[] = [];
const hash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 10);

(DIR ? it : it.skip)('plays the natural conversations', async () => {
  mkdirSync(DIR, { recursive: true });
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const conversations = read(process.env.NATURAL_FILE ?? join(__dirname, '../natural/conversations.json'), []).slice(from, to + 1);
  const answers = read(join(DIR, 'answers.json'), {});
  const earlier: Record<string, unknown> = {};
  for (const call of FROM ? read(join(FROM, 'calls.json'), []) : []) earlier[call.id] ??= call.answer;
  const log: unknown[] = [];
  const pending: Record<string, unknown> = {};
  const transcripts: unknown[] = [];

  for (const c of conversations) {
    let blocked = false;
    let calls = 0;
    let task = '';
    const via = async (system: string, user: string, schema: any) => {
      const key = hash(`${system}\n${user}`);
      // The last thing they said, without the context that came before it.
      const said = /(?:The person said|They just said|New instruction): ([\s\S]*)$/.exec(user)?.[1] ?? /"""\n([\s\S]*)\n"""$/.exec(user)?.[1] ?? user;
      const id = [c.id, task, said].join('|');
      const own = schema.safeParse(answers[key]);
      const got = own.success ? own : schema.safeParse(earlier[id]);
      if (got.success) {
        readings.push(got.data);
        log.push({ id, conversation: c.id, task, system: system.length, user: user.length, schema: JSON.stringify(schema.toJSONSchema()).length, answer: got.data, carried: !own.success });
        return got.data;
      }
      const systemFile = `system-${hash(system)}.txt`;
      writeFileSync(join(DIR, systemFile), system);
      pending[key] = { system: systemFile, fields: schema.toJSONSchema(), user, ...(answers[key] ? { rejected: own.error.issues[0] } : {}) };
      blocked = true;
      throw new Error('pending');
    };
    global.fetch = (async (_url: string, init: any) => {
      calls += 1;
      const parsed = TaskRequest.safeParse(JSON.parse(init.body));
      if (!parsed.success) return new Response('{"ok":false}', { status: 400 });
      task = parsed.data.task;
      try {
        return new Response(JSON.stringify({ ok: true, result: await runTask(parsed.data, via as any) }), { status: 200 });
      } catch { return new Response('{"ok":false}', { status: 502 }); }
    }) as any;

    const made = makeDeps({
      ai,
      emails: c.mailbox.map((m: any) => ({ ...m, from: `${m.fromName} <${m.fromEmail}>` })),
    });
    const known = [...(c.contacts ?? []), ...c.mailbox.map((m: any) => ({ name: m.fromName, email: m.fromEmail }))]
      .filter((p, i, all) => all.findIndex((o) => o.email === p.email) === i);
    made.deps.contacts.find = async (name: string) => known
      .filter((p) => name.toLowerCase().split(/\s+/).every((w) => p.name.toLowerCase().split(/\s+/).includes(w)))
      .map((p) => ({ name: p.name, email: p.email, score: 5 }));
    const state = { settings: false, voice: 'Samantha', before: undefined as string | undefined };
    const voices = ['Samantha', 'Ava', 'Daniel'].map((name) => ({ id: name, name, quality: 'enhanced', accent: name === 'Daniel' ? 'British' : 'American' }));
    const a = new Assistant({
      ...made.deps,
      settings: { open: () => { state.settings = true; }, close: () => { state.settings = false; }, isOpen: () => state.settings },
      voice: {
        ...made.deps.voice, installed: () => voices, current: () => state.voice, previous: () => state.before, preview: () => {},
        choose: async (id: string) => { if (id !== state.voice) state.before = state.voice; state.voice = id; },
      },
    } as any);

    const steps: unknown[] = [];
    let last: any = a.opener();
    const finish = async (turn: any, tapped: boolean) => {
      turn.onSpoken?.(tapped ? 'stopped' : 'done', tapped ? Math.ceil(turn.say.split(/\s+/).length / 2) : undefined);
      if (!tapped) await turn.after?.();
    };
    for (const t of c.turns) {
      await finish(last, !!t.interrupt);
      // Reading one after another carries on until they cut in.
      const more: string[] = [];
      while (!t.interrupt && last.then === 'advance' && more.length < 12) {
        const next = await a.advance();
        if (!next) break;
        last = next;
        more.push(next.say);
        await finish(next, false);
      }
      const before = calls;
      readings.length = 0;
      last = await a.handle(t.say);
      if (blocked) break;
      const draft = a.composer.view();
      steps.push({
        ...(more.length ? { tytoCarriedOn: more } : {}),
        user: t.say, ...(t.interrupt ? { tappedOverPreviousReply: true } : {}),
        tyto: last.say || (last.then === 'pause' ? '(paused, silent)' : '(silent, listening)'), aiCalls: calls - before, read: [...readings],
        ...(draft ? { draft: { to: draft.address, body: draft.body, stage: draft.stage } } : {}),
      });
    }
    if (!blocked) await finish(last, false);
    transcripts.push({
      id: c.id, complete: !blocked, steps,
      end: {
        sent: made.mail.sent.map((s: any) => ({ to: s.msg.to, subject: s.msg.subject, body: s.msg.body })), mailActions: made.mail.actions,
        draftOpen: a.composer.view(), draftSetAsideFor: a.composer.parkedName, settingsOpen: state.settings, voice: state.voice,
        speed: made.voice.speed, ...made.account,
      },
    });
  }
  writeFileSync(join(DIR, 'pending.json'), JSON.stringify(pending, null, 1));
  writeFileSync(join(DIR, 'calls.json'), JSON.stringify(log, null, 1));
  writeFileSync(join(DIR, 'transcripts.json'), JSON.stringify(transcripts, null, 1));
  console.log(`pending ${Object.keys(pending).length}, complete ${transcripts.filter((t: any) => t.complete).length}/${transcripts.length}`);
}, 60000);
