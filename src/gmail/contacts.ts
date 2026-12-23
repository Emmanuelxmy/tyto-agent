import { KEYS, readKey, writeKey } from '../lib/secure';
import type { Gmail } from './api';
import { searchableHint } from './people';
import { Address, parseAddressList } from './text';

// Finds who "Sarah" is from the user's own mail — no contacts permission
// needed. People you've written to rank far above people who've written to
// you, which keeps newsletters and one-off senders from winning.

export interface Contact {
  name: string;
  email: string;
  score: number;
  // Only sounds like the name that was said, so check before writing to them.
  guess?: boolean;
}

export function looksLikeEmail(s: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
}

// "s a r a h" (spelled out) → "sarah"
export function joinSpelledLetters(s: string): string {
  const t = s.trim().toLowerCase();
  return /^(?:[a-z] ){2,}[a-z]$/.test(t) ? t.replace(/ /g, '') : t;
}

// "sarah dot jones at gmail dot com" → "sarah.jones@gmail.com"
export function spokenToEmail(s: string): string | null {
  const t = ` ${s.toLowerCase().trim()} `
    .replace(/\s+(?:at sign|at)\s+/g, '@')
    .replace(/\s+(?:dot|period|point)\s+/g, '.')
    .replace(/\s+(?:underscore)\s+/g, '_')
    .replace(/\s+(?:dash|hyphen)\s+/g, '-')
    .trim();
  const joined = t.replace(/\s+/g, '');
  return looksLikeEmail(joined) ? joined : null;
}

// Relay and notification senders that wear a person's name, e.g.
// "Cedric Yansouni via TestFlight" <testflight_no_reply@email.apple.com>.
export function isAutomated(addr: Address): boolean {
  const [local = '', domain = ''] = addr.email.split('@');
  if (/^(?:no-?reply|do-?not-?reply|notifications?|alerts?|mailer(?:-daemon)?|postmaster|automated|system|news(?:letter)?|bounce|updates?|marketing|info|support|hello|team)(?:[._+-]|$)/.test(local)) return true;
  if (/(?:_no_?reply|noreply|donotreply|notifications?)$/.test(local)) return true;
  if (/\bvia\s+\w/i.test(addr.name)) return true;
  if (/^(?:email|e|mail|mailer|notifications?|alerts?|bounce|em|send|news)\d*\./.test(domain)) return true;
  return false;
}

function quoteQuery(name: string): string {
  return /\s/.test(name) ? `"${name}"` : name;
}

function normalize(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function splitWords(s: string): string[] {
  return normalize(s).split(/[^a-z0-9]+/).filter(Boolean);
}

// Light phonetic folding so speech-recognition misspellings like
// "mclaren" -> "maclaren" and "sony" -> "yansouni" still align.
function phonetic(word: string): string {
  return normalize(word)
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/y/g, 'i')
    .replace(/ou/g, 'o')
    .replace(/oo/g, 'u')
    .replace(/ee/g, 'i')
    .replace(/ae|ea/g, 'e')
    .replace(/(.)\1+/g, '$1');
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr = new Array<number>(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function tokenMatchScore(spoken: string, target: string): number {
  if (!spoken || !target) return 0;
  if (target === spoken || target.startsWith(spoken)) return 1;
  if (spoken.length >= 3 && spoken.startsWith(target) && target.length >= 3) return 0.9;
  if (spoken.length >= 4 && target.includes(spoken)) return 0.8;

  const maxLen = Math.max(spoken.length, target.length);
  const minLen = Math.min(spoken.length, target.length);
  if (minLen >= 4) {
    const dist = levenshtein(spoken, target);
    if (dist <= 1) return 0.85;
    if (dist <= 2 && maxLen >= 6) return 0.72;
  }

  const pSpoken = phonetic(spoken);
  const pTarget = phonetic(target);
  if (pSpoken.length >= 3 && pTarget.length >= 3) {
    if (pSpoken === pTarget) return 0.85;
    if (pSpoken.length >= 4 && (pTarget.endsWith(pSpoken) || pTarget.startsWith(pSpoken))) return 0.72;
    if (Math.min(pSpoken.length, pTarget.length) >= 4 && levenshtein(pSpoken, pTarget) <= 1) return 0.75;
  }
  return 0;
}

// Every spoken word appears in the name or address as said, not just similar.
function matchesLiterally(addr: Address, tokens: string[]): boolean {
  const haystack = normalize(`${addr.name} ${addr.email.split('@')[0] ?? ''}`);
  return tokens.every((t) => haystack.includes(t));
}

// Returns 0 when an address does not match the spoken tokens, or (0, 1] with
// 1.0 reserved for exact/prefix matches so exact hits always outrank fuzzy ones.
export function matchNameScore(addr: Address, rawTokens: string[]): number {
  const tokens = rawTokens.map(normalize).filter(Boolean);
  if (!tokens.length) return 0;
  const localPart = (addr.email.split('@')[0] ?? '').replace(/[._\-+]+/g, ' ');
  const haystack = normalize(`${addr.name} ${localPart}`);
  const words = Array.from(new Set(splitWords(`${addr.name} ${localPart}`)));
  if (!words.length) return 0;

  const scores = tokens.map((t) => {
    let best = 0;
    for (const w of words) {
      const s = tokenMatchScore(t, w);
      if (s > best) best = s;
      if (best === 1) break;
    }
    if (best < 0.85 && t.length >= 3 && haystack.includes(t)) best = 0.85;
    return best;
  });

  // Also allow adjacent spoken words that speech recognition split apart
  // (e.g. "mac laren" -> "maclaren").
  for (let i = 0; i < tokens.length - 1; i++) {
    if (scores[i] > 0 && scores[i + 1] > 0) continue;
    const joined = tokens[i] + tokens[i + 1];
    let best = 0;
    for (const w of words) {
      // Only a word long enough to hold both halves; otherwise "emmanuel smith"
      // would match every Emmanuel.
      if (w.length < joined.length - 2) continue;
      const s = tokenMatchScore(joined, w);
      if (s > best) best = s;
    }
    if (best > 0) {
      scores[i] = Math.max(scores[i], best);
      scores[i + 1] = Math.max(scores[i + 1], best);
    }
  }

  const matched = scores.filter((s) => s > 0).length;
  const avg = scores.reduce((sum, s) => sum + s, 0) / scores.length;
  if (matched === scores.length) return avg;
  // For 3+ spoken words, tolerate one badly mangled middle/last token as long
  // as the first name matched strongly and most tokens aligned.
  if (scores.length >= 3 && scores[0] >= 0.85 && matched / scores.length >= 0.6 && avg >= 0.55) {
    return avg * 0.85;
  }
  return 0;
}

// `hint` is whatever else they said about the person ("from McGill").
export async function findContacts(gmail: Gmail, rawName: string, hint = ''): Promise<Contact[]> {
  const name = joinSpelledLetters(rawName).trim();
  if (!name) return [];
  if (/^(?:me|myself)$/i.test(name)) return [{ name: 'yourself', email: await gmail.myAddress(), score: 3 }];
  const tokens = splitWords(name);
  if (!tokens.length) return [];
  const extra = searchableHint(hint);
  const q = extra ? `(${name} ${extra})` : quoteQuery(name);
  // Part of the search failing is fine if the rest finds someone; otherwise
  // the failure is reported rather than passed off as "nobody by that name".
  let failure: unknown = null;
  const failed = (e: unknown) => { if ((e as { code?: string })?.code !== 'not_found' || !failure) failure = e; };
  const orNone = (e: unknown) => { failed(e); return []; };
  const [me, sent, received] = await Promise.all([
    gmail.myAddress().catch(() => ''),
    gmail.search(`in:sent to:${q}`, 15).catch(orNone),
    gmail.search(`from:${q} -in:sent`, 15).catch(orNone),
  ]);

  const buckets = new Map<string, Contact>();
  const tallyMessages = async (
    sentRefs: { id: string }[],
    receivedRefs: { id: string }[],
  ): Promise<void> => {
    const tally = async (id: string, weight: number, fields: string[]): Promise<boolean> => {
      let headers: Awaited<ReturnType<Gmail['headers']>>;
      try {
        headers = await gmail.headers(id, fields);
      } catch (e) {
        failed(e);
        return false;
      }
      const seen = new Set<string>();
      for (const h of headers) {
        if (!fields.some((f) => f.toLowerCase() === h.name.toLowerCase())) continue;
        for (const addr of parseAddressList(h.value)) {
          if (addr.email === me || seen.has(addr.email) || isAutomated(addr)) continue;
          const quality = matchNameScore(addr, tokens);
          if (quality <= 0) continue;
          seen.add(addr.email);
          const literal = matchesLiterally(addr, tokens);
          const points = Math.round(weight * quality * 100) / 100;
          const existing = buckets.get(addr.email);
          if (existing) {
            existing.score = Math.round((existing.score + points) * 100) / 100;
            if (!existing.name && addr.name) existing.name = addr.name;
            if (literal) delete existing.guess;
          } else {
            buckets.set(addr.email, { name: addr.name, email: addr.email, score: points, ...(literal ? {} : { guess: true }) });
          }
        }
      }
      return true;
    };
    // Sequential-ish on purpose: small batches keep us under Gmail's rate limit.
    for (const batch of chunk([...sentRefs.map((r) => [r.id, 3] as const), ...receivedRefs.map((r) => [r.id, 1] as const)], 5)) {
      const ok = await Promise.all(batch.map(([id, w]) => tally(id, w, w === 3 ? ['To', 'Cc'] : ['From'])));
      if (!ok.includes(true)) break; // connection gone: don't wait on every remaining batch
    }
  };

  await tallyMessages(sent, received);

  // If a multi-word spoken name had zero hits (often because iOS mangled a
  // surname like "MacLaren-Yansouni" into "mclaren sony"), broaden the Gmail
  // search to the first token and rank candidates with fuzzy matching.
  if (!buckets.size && !failure && tokens.length > 1) {
    const first = tokens[0];
    const broadQ = extra ? `(${first} ${extra})` : first;
    const [broadSent, broadReceived] = await Promise.all([
      gmail.search(`in:sent to:${broadQ}`, 15).catch(orNone),
      gmail.search(`from:${broadQ} -in:sent`, 15).catch(orNone),
    ]);
    await tallyMessages(broadSent, broadReceived);
  }

  // Gmail matches whole words, so "Sara" never finds Sarah. Look through recent
  // mail for a name like it. Whoever that turns up is only a guess.
  if (!buckets.size && !failure && !extra) {
    const [recentSent, recentReceived] = await Promise.all([
      gmail.search('in:sent', 15).catch(orNone),
      gmail.search('-in:sent', 15).catch(orNone),
    ]);
    await tallyMessages(recentSent, recentReceived);
    for (const c of Array.from(buckets.values())) c.guess = true;
  }

  // Someone actually called that beats everyone who only sounds like it: asking
  // for "Dana" shouldn't bring up the Dan who was on the same email.
  const literal = Array.from(buckets.values()).some((c) => !c.guess);
  if (literal) {
    for (const c of Array.from(buckets.values())) if (c.guess) buckets.delete(c.email);
  }

  // Allow emailing yourself by your own spoken name (even when iOS slightly
  // mishears it). Skip if the caller gave an unrelated hint (e.g. "from McGill")
  // or if a single first name already matched another contact in Gmail.
  if (me && (!extra || normalize(me).includes(normalize(extra)))) {
    const self = { name: '', email: me };
    const selfQuality = matchNameScore(self, tokens);
    if (selfQuality > 0 && (!literal || matchesLiterally(self, tokens)) && (tokens.length >= 2 || !buckets.size)) {
      buckets.set(me, { name: 'yourself', email: me, score: Math.round(3 * selfQuality * 100) / 100 });
    }
  }

  if (!buckets.size && failure) throw failure;
  const found = Array.from(buckets.values()).sort((a, b) => b.score - a.score);
  // Part of the search failed, so the person they meant may be the one not
  // seen. Nobody here is taken without asking. A deleted email hides no one.
  const partial = !!failure && (failure as { code?: string }).code !== 'not_found';
  return partial ? found.map((c) => ({ ...c, guess: true })) : found;
}

// Name tokens derived from the signed-in Gmail address so iOS speech
// recognition learns the user's own name (e.g. "MacLaren", "Yansouni").
export function selfNameHints(email: string): string[] {
  const local = email.split('@')[0] ?? '';
  const parts = local
    .split(/[._\-+]+/)
    .map((p) => p.replace(/\d+/g, '').trim())
    .filter((p) => p.length >= 3);
  if (!parts.length) return [];
  const titled = parts.map((p) => p[0].toUpperCase() + p.slice(1).toLowerCase());
  return titled.length > 1 ? [titled.join(' '), ...titled] : titled;
}

function chunk<T>(xs: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

// A clear favourite skips the "which Sarah?" question. Someone whose name only
// sounds right is never one: the user confirms them first.
export function clearWinner(matches: Contact[]): Contact | null {
  if (matches[0]?.guess) return null;
  if (matches.length === 1) return matches[0];
  const [top, next] = matches;
  if (top && top.score >= 3 && top.score >= (next?.score ?? 0) * 2) return top;
  return null;
}

// ─── Cache ───────────────────────────────────────────────────────────────────
// "Email Mike" twice in a week shouldn't search Gmail twice.

const TTL_MS = 60 * 24 * 60 * 60 * 1000;
type CacheShape = Record<string, { contact: { name: string; email: string }; at: number }>;

async function loadCache(): Promise<CacheShape> {
  try {
    const raw = await readKey(KEYS.contacts);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

const cacheKey = (name: string) => joinSpelledLetters(name).trim().toLowerCase();

export async function cachedContact(name: string): Promise<Contact | null> {
  const entry = (await loadCache())[cacheKey(name)];
  if (!entry || Date.now() - entry.at > TTL_MS) return null;
  return { ...entry.contact, score: 0 };
}

export async function rememberContact(name: string, contact: Contact): Promise<void> {
  const cache = await loadCache();
  cache[cacheKey(name)] = { contact: { name: contact.name, email: contact.email }, at: Date.now() };
  await writeKey(KEYS.contacts, JSON.stringify(cache));
}

export async function forgetContact(name: string): Promise<void> {
  const cache = await loadCache();
  delete cache[cacheKey(name)];
  await writeKey(KEYS.contacts, JSON.stringify(cache));
}

// Names the user has emailed before — fed to the recognizer as hints so it
// hears "Manu" instead of "mama".
export async function knownNames(): Promise<string[]> {
  const cache = await loadCache();
  const names = new Set<string>();
  for (const [key, entry] of Object.entries(cache)) {
    names.add(key);
    if (entry.contact.name) names.add(entry.contact.name);
  }
  return Array.from(names).slice(0, 50);
}
