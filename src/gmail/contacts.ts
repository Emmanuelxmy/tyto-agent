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

function matchesName(addr: Address, tokens: string[]): boolean {
  const haystack = `${addr.name} ${addr.email.split('@')[0].replace(/[._\-+]+/g, ' ')}`.toLowerCase();
  const words = haystack.split(/\s+/);
  return tokens.every((t) => words.some((w) => w.startsWith(t)) || haystack.includes(t));
}

// `hint` is whatever else they said about the person ("from McGill").
export async function findContacts(gmail: Gmail, rawName: string, hint = ''): Promise<Contact[]> {
  const name = joinSpelledLetters(rawName).trim();
  if (!name) return [];
  if (/^(?:me|myself)$/i.test(name)) return [{ name: 'yourself', email: await gmail.myAddress(), score: 3 }];
  const tokens = name.toLowerCase().split(/\s+/);
  const extra = searchableHint(hint);
  const q = extra ? `(${name} ${extra})` : quoteQuery(name);
  // Part of the search failing is fine if the rest finds someone; otherwise
  // the failure is reported rather than passed off as "nobody by that name".
  let failure: unknown = null;
  const orNone = (e: unknown) => { failure = e; return []; };
  const [me, sent, received] = await Promise.all([
    gmail.myAddress().catch(() => ''),
    gmail.search(`in:sent to:${q}`, 15).catch(orNone),
    gmail.search(`from:${q} -in:sent`, 15).catch(orNone),
  ]);

  const buckets = new Map<string, Contact>();
  const tally = async (id: string, weight: number, fields: string[]): Promise<boolean> => {
    let headers: Awaited<ReturnType<Gmail['headers']>>;
    try {
      headers = await gmail.headers(id, fields);
    } catch (e) {
      failure = e;
      return false;
    }
    const seen = new Set<string>();
    for (const h of headers) {
      if (!fields.some((f) => f.toLowerCase() === h.name.toLowerCase())) continue;
      for (const addr of parseAddressList(h.value)) {
        if (addr.email === me || seen.has(addr.email) || isAutomated(addr) || !matchesName(addr, tokens)) continue;
        seen.add(addr.email);
        const existing = buckets.get(addr.email);
        if (existing) {
          existing.score += weight;
          if (!existing.name && addr.name) existing.name = addr.name;
        } else {
          buckets.set(addr.email, { name: addr.name, email: addr.email, score: weight });
        }
      }
    }
    return true;
  };
  // Sequential-ish on purpose: small batches keep us under Gmail's rate limit.
  for (const batch of chunk([...sent.map((r) => [r.id, 3] as const), ...received.map((r) => [r.id, 1] as const)], 5)) {
    const ok = await Promise.all(batch.map(([id, w]) => tally(id, w, w === 3 ? ['To', 'Cc'] : ['From'])));
    if (!ok.includes(true)) break; // connection gone: don't wait on every remaining batch
  }
  if (!buckets.size && failure) throw failure;
  return Array.from(buckets.values()).sort((a, b) => b.score - a.score);
}

function chunk<T>(xs: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

// A clear favourite skips the "which Sarah?" question.
export function clearWinner(matches: Contact[]): Contact | null {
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
