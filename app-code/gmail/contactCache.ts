import * as SecureStore from 'expo-secure-store';
import type { GmailContact } from './gmailClient';

// Persistent name → contact cache so repeat sends to the same person skip
// the Gmail search entirely. The first "send Mike an email" runs a ~300ms
// Gmail query; subsequent ones are instant.
//
// Entries are stored keyed by lowercased / trimmed query name. Cache lives
// across cold launches via SecureStore (encrypted at rest like the Google
// tokens) so testers don't pay the lookup cost every session.
//
// TTL is intentionally generous (30 days) — email addresses don't change
// often, and a stale entry just means one extra "cancel" + retry. If we
// ever need finer control, expose clearContactCache() to a voice command
// like "forget my contacts."

const KEY = 'tyto_contact_cache_v1';
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface CacheEntry {
  contact: GmailContact;
  at: number; // epoch ms when cached
}

type Cache = Record<string, CacheEntry>;

function normalize(name: string): string {
  return name.trim().toLowerCase();
}

async function loadCache(): Promise<Cache> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Cache) : {};
  } catch {
    return {};
  }
}

async function saveCache(c: Cache): Promise<void> {
  try {
    await SecureStore.setItemAsync(KEY, JSON.stringify(c));
  } catch {
    // SecureStore can reject in low-disk / locked-keychain conditions —
    // a missed cache write is non-fatal, the next call just re-resolves.
  }
}

export async function getCachedContact(name: string): Promise<GmailContact | null> {
  const key = normalize(name);
  if (!key) return null;
  const cache = await loadCache();
  const entry = cache[key];
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) return null;
  return entry.contact;
}

export async function setCachedContact(name: string, contact: GmailContact): Promise<void> {
  const key = normalize(name);
  if (!key) return;
  const cache = await loadCache();
  cache[key] = { contact, at: Date.now() };
  await saveCache(cache);
}

export async function clearContactCache(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(KEY);
  } catch {}
}
