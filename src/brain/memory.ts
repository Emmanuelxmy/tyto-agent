import type { Happening, Moment } from './moment';

// This sitting's happenings. In memory only.

const KEEP = 30;
// Nothing changed for them: these only answer "what happened?" when nothing
// that did change something is recent.
const MINOR = new Set<Happening['kind']>(['paused', 'came_back', 'settings', 'not_understood']);
const SENDS = new Set<Happening['kind']>(['sent', 'send_failed', 'send_unsure']);

export class Memory {
  private all: Happening[] = [];

  note(h: Happening): void {
    if (this.all.some((o) => o.turn === h.turn && o.kind === h.kind && o.who === h.who)) return;
    this.all.push({ ...h });
    if (this.all.length > KEEP) this.all.shift();
  }

  get history(): Happening[] { return [...this.all]; }

  // What they'd want told. Something that changed within two turns of the
  // newest note beats a pause or a "didn't catch that", and what became of a
  // send beats anything else from the same remark.
  get last(): Happening | null {
    const newest = this.all[this.all.length - 1];
    if (!newest) return null;
    const recent = this.all.filter((h) => !MINOR.has(h.kind) && newest.turn - h.turn <= 2);
    const changed = recent[recent.length - 1];
    if (!changed) return newest;
    return recent.filter((h) => h.turn === changed.turn && SENDS.has(h.kind)).pop() ?? changed;
  }

  get send(): Happening | null {
    return [...this.all].reverse().find((h) => SENDS.has(h.kind)) ?? null;
  }

  forget(): void { this.all = []; }
}

// ─── Coming back ────────────────────────────────────────────────────────────

const THINKING_MS = 20_000; // shorter than this and they haven't lost anything
const LONG_AWAY_MS = 60 * 60_000; // after this, only unfinished business

// The last few of their own words, so they can carry on from them.
function tail(words: string, most = 6): string {
  return words.trim().replace(/[.?!,;:…]+$/, '').split(/\s+/).slice(-most).join(' ');
}

const unsure = (m: Moment) => !!m.draft?.mayHaveGone || m.send?.kind === 'send_unsure';
// Whose send is in doubt.
const unsureTo = (m: Moment) => (m.draft?.mayHaveGone ? m.draft.to : m.send?.who ?? '');
const theEmail = (m: Moment) => (m.draft?.mayHaveGone && m.draft.isReply ? 'reply' : 'email');
const toWhom = (name: string) => (name ? ` to ${name}` : '');

// One short line for someone coming back after `awayMs`, or '' when silence is
// kinder. Says only what they could have lost: where they were, not what Tyto can do.
export function welcomeBack(m: Moment, awayMs: number): string {
  if (awayMs < THINKING_MS) return '';
  if (m.doing === 'sending') return `Still sending your email${toWhom(m.draft?.to ?? '')}.`;
  if (unsure(m)) return `I can't tell if your ${theEmail(m)}${toWhom(unsureTo(m))} sent. Say “check sent”.`;
  const { draft } = m;
  if (draft) {
    const doing = draft.isReply ? 'replying' : 'writing';
    const were = draft.to ? `You were ${doing} to ${draft.to}.` : 'You were writing an email.';
    if (m.doing === 'dictating' && draft.words.trim()) return `${were} You'd got as far as: “${tail(draft.words)}”.`;
    return `${were} ${draft.words.trim() ? 'Not sent yet.' : 'Nothing written yet.'}`;
  }
  if (m.parked) return `Your email to ${m.parked} is set aside, not sent.`;
  if (awayMs >= LONG_AWAY_MS) return '';
  if (m.doing === 'recipient') return 'You were starting an email. I still need a name.';
  if (m.doing === 'choosing' && m.options.length) return `I'd asked which one: ${m.options.join(' or ')}.`;
  if (m.doing === 'confirming' && m.question) return `Nothing's changed. I'd asked: ${m.question}`;
  if (m.message && (m.doing === 'message' || m.doing === 'nothing')) return `You were on the email from ${m.message.who}.`;
  return '';
}

// What they were in the middle of, to follow "You were …": for "what was I
// doing?" and for someone who has forgotten halfway through. '' if nothing.
export function rememberedAsk(m: Moment): string {
  if (m.doing === 'sending') return `sending your email${toWhom(m.draft?.to ?? '')}`;
  if (unsure(m)) return `sending your ${theEmail(m)}${toWhom(unsureTo(m))}, which may not have gone`;
  const { draft } = m;
  if (draft) {
    const clause = draft.to ? `${draft.isReply ? 'replying' : 'writing'} to ${draft.to}` : 'writing an email';
    return m.doing === 'dictating' && draft.words.trim() ? `${clause}, as far as “${tail(draft.words)}”` : clause;
  }
  if (m.doing === 'recipient') return 'starting an email, with no name yet';
  if (m.doing === 'choosing' && m.options.length) return `choosing between ${m.options.join(' and ')}`;
  if (m.doing === 'confirming' && m.question) return `being asked: ${m.question}`;
  if (m.parked) return `writing to ${m.parked}, now set aside`;
  if (m.message) return `on the email from ${m.message.who}`;
  const asked = m.lastAsked.trim().split(/\s+/);
  return asked[0] ? `asking “${asked.slice(0, 10).join(' ')}${asked.length > 10 ? '…' : ''}”` : '';
}
