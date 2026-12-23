// Everything that turns a raw Gmail message into something pleasant to hear:
// MIME body extraction, HTML → text, cutting quoted replies and signatures,
// and rewriting the bits text-to-speech mangles (links, tracking numbers,
// invisible newsletter padding). All pure, so it is covered by unit tests.

export interface GmailPart {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailPart[];
}

// ─── Decoding ────────────────────────────────────────────────────────────────

function base64UrlToBinary(data: string): string {
  const b64 = data.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  return atob(padded);
}

function binaryToUtf8(binary: string): string {
  try {
    let escaped = '';
    for (let i = 0; i < binary.length; i++) {
      escaped += '%' + binary.charCodeAt(i).toString(16).padStart(2, '0');
    }
    return decodeURIComponent(escaped);
  } catch {
    // Not valid UTF-8 — almost always Latin-1 / Windows-1252 mislabelled.
    return binary;
  }
}

function charsetOf(part: GmailPart): string {
  const ct = part.headers?.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '';
  return ct.match(/charset="?([^";\s]+)/i)?.[1]?.toLowerCase() ?? 'utf-8';
}

export function decodePartData(data: string, charset = 'utf-8'): string {
  try {
    const binary = base64UrlToBinary(data);
    if (/^(?:iso-8859-1|latin1|windows-1252|cp1252|us-ascii|ascii)$/.test(charset)) return binary;
    return binaryToUtf8(binary);
  } catch {
    return '';
  }
}

function findPart(part: GmailPart | undefined, mimeType: string): GmailPart | null {
  if (!part) return null;
  if (part.mimeType === mimeType && part.body?.data) return part;
  for (const child of part.parts ?? []) {
    // Attached emails carry their own text parts; reading those as the body is wrong.
    if (child.mimeType === 'message/rfc822') continue;
    const found = findPart(child, mimeType);
    if (found) return found;
  }
  return null;
}

// Prefer the plain-text alternative, but some senders ship a stub plain part
// ("View this email in your browser") next to the real HTML — use the HTML then.
export function extractBody(payload: GmailPart | undefined): string {
  const plainPart = findPart(payload, 'text/plain');
  const htmlPart = findPart(payload, 'text/html');
  const plain = plainPart ? decodePartData(plainPart.body!.data!, charsetOf(plainPart)) : '';
  const html = htmlPart ? htmlToText(decodePartData(htmlPart.body!.data!, charsetOf(htmlPart))) : '';
  if (plain.trim().length >= 80 || (plain.trim() && !html.trim())) return plain;
  if (html.trim()) return html;
  if (plain.trim()) return plain;
  if (payload?.body?.data) {
    const raw = decodePartData(payload.body.data, charsetOf(payload));
    return /<\/?[a-z][\s\S]*?>/i.test(raw) ? htmlToText(raw) : raw;
  }
  return '';
}

// Collect readable names of attachments so Tyto can honestly announce when an
// email includes files it cannot read aloud.
export function extractAttachments(payload: GmailPart | undefined): string[] {
  const names: string[] = [];
  const walk = (part: GmailPart | undefined) => {
    if (!part) return;
    const filename = (part.filename ?? '').trim();
    const disposition = part.headers?.find((h) => h.name.toLowerCase() === 'content-disposition')?.value ?? '';
    const isAttachment = Boolean(filename) || /\battachment\b/i.test(disposition) || Boolean(part.body?.attachmentId);
    if (isAttachment && !/^text\/(?:plain|html)$/i.test(part.mimeType ?? '')) {
      names.push(filename || (part.mimeType ? part.mimeType.split('/')[1] || 'file' : 'file'));
    }
    for (const child of part.parts ?? []) walk(child);
  };
  walk(payload);
  return names;
}

// ─── HTML → text ─────────────────────────────────────────────────────────────

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", hellip: '…', mdash: '—',
  ndash: '–', copy: '©', reg: '®', trade: '™', rsquo: '’', lsquo: '‘', rdquo: '”',
  ldquo: '“', bull: '•', middot: '·', zwnj: '', zwj: '', shy: '', euro: '€', pound: '£',
};

export function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => safeFromCodePoint(parseInt(n, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeFromCodePoint(parseInt(h, 16)))
    .replace(/&([a-z]+);/gi, (m, name) => NAMED_ENTITIES[name.toLowerCase()] ?? '');
}

function safeFromCodePoint(code: number): string {
  try {
    return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
  } catch {
    return '';
  }
}

export function htmlToText(html: string): string {
  let s = html;
  s = s.replace(/<(script|style|head|title|noscript)[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  // Hidden preheader text newsletters stuff at the top for inbox previews.
  s = s.replace(/<(div|span|p|td)[^>]*display\s*:\s*none[^>]*>[\s\S]*?<\/\1>/gi, '');
  // Gmail/Apple quoted history lives in these containers.
  s = s.replace(/<blockquote[\s\S]*?<\/blockquote>/gi, '\n');
  s = s.replace(/<div[^>]*class="?gmail_quote[\s\S]*$/i, '');
  // Signature blocks, which the plain part marks with "-- " and these by name.
  // Not when something was forwarded beneath it.
  if (!/moz-forward-container|forwarded message/i.test(s)) s = s.replace(/<(?:div|pre)[^>]*class="(?:gmail|moz)[_-]signature[\s\S]*$/i, '');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|li|tr|h[1-6]|table|ul|ol|section|article|header|footer)>/gi, '\n');
  s = s.replace(/<(p|div|li|tr|h[1-6]|table|ul|ol)[^>]*>/gi, '\n');
  s = s.replace(/<\/t[dh]>/gi, ' ');
  s = s.replace(/<img[^>]*alt="([^"]+)"[^>]*>/gi, ' $1 ');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  return tidyWhitespace(s);
}

function tidyWhitespace(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ─── Cutting quoted history + signatures ─────────────────────────────────────

const CUT_PATTERNS: RegExp[] = [
  /^-- ?$/m,                                                  // RFC 3676 signature delimiter
  /^On [^\n]{4,200}(?:\n[^\n]{0,200})?\s?wrote:\s*$/m,        // Gmail/Apple reply header (often wraps onto 2 lines)
  /^Le [^\n]{4,200}(?:\n[^\n]{0,200})?\s?a écrit\s?:\s*$/m,    // French Gmail
  /^-{2,}\s*Original Message\s*-{2,}/mi,                      // Outlook
  /^_{8,}\s*\n(?:From|De|Von):/m,                              // Outlook (web)
  /^From: [^\n]+\n(?:Sent|Date): [^\n]+\n(?:To|Subject): /m,   // Outlook (desktop)
  /^(?:>[^\n]*\n?){2,}/m,                                      // a block of "> quoted" lines
];

const NOISE_LINES = /^(?:sent from my (?:iphone|ipad|android|phone|mobile|samsung[^\n]*)|get outlook for (?:ios|android)|sent from (?:yahoo mail|mail for windows|outlook)[^\n]*|sent via [^\n]+|[-=_*~·•.]{3,})$/i;

// What was forwarded is what the email is for. Gmail and Apple Mail mark where
// it starts; Outlook's header block looks just like reply history, so there the
// subject ("FW:") has to say which it is.
const FORWARD_MARK = /^(?:-{2,} ?Forwarded message ?-{2,}|Begin forwarded message:) *$/mi;
const HEADER_BLOCK = /^(?:-{2,} ?Original Message ?-{2,}\n)?From: [^\n]+\n(?:Sent|Date): /m;
const HEADER_LINE = /^(?:From|Sent|Date|To|Cc|Subject|Reply-To|-{2,}[^\n]*-{2,}|Begin forwarded message):/i;
const QUOTE_START = /^(?:>|(?:On|Le) [^\n]{4,200}(?:\n[^\n]{0,200})?\s?(?:wrote|a écrit)\s?:\s*$)/m;

function splitForward(text: string, forwardSubject: boolean): { note: string; from: string; rest: string } | null {
  const mark = FORWARD_MARK.exec(text) ?? (forwardSubject ? HEADER_BLOCK.exec(text) : null);
  if (!mark) return null;
  const note = text.slice(0, mark.index);
  if (QUOTE_START.test(note)) return null; // further down somebody's history
  const lines = text.slice(mark.index).split('\n');
  let i = 0;
  let from = '';
  let sawHeader = false;
  for (; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) { if (sawHeader) break; continue; }
    const marker = FORWARD_MARK.test(line) || /^-{2,}.*-{2,}$/.test(line) || /^Begin forwarded/i.test(line);
    if (!marker && !HEADER_LINE.test(line) && !/^[^\n]*<[^>]*>,?$/.test(line)) break;
    if (!marker) sawHeader = true;
    const who = line.match(/^From:\s*"?([^"<]*)/i)?.[1].trim();
    if (who && !who.includes('@')) from = who;
  }
  return { note, from, rest: lines.slice(i).join('\n') };
}

// Someone who answers between or under the quoted lines has written below the
// first "> ". Cutting there would lose their answers without a word, so only
// the quoted lines and their "… wrote:" heading go. An answer is told from a
// quoted line that wrapped by the blank line before it.
const ATTRIBUTION = /^(?:On|Le) [^\n]{4,200}(?:\n[^\n]{0,200})?\s?(?:wrote|a écrit)\s?:\s*\n(?=\n*>)/gm;

function withoutQuotedLines(text: string): string {
  const lines = text.split('\n');
  const first = lines.findIndex((l) => l.startsWith('>'));
  if (first < 0) return text;
  for (let i = first + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^(?:-- ?$|_{8,})/.test(line)) break; // signature or list footer from here on
    if (!line || line.startsWith('>') || lines[i - 1] !== '' || NOISE_LINES.test(line.trim())) continue;
    return tidyWhitespace(text.replace(ATTRIBUTION, '').split('\n').filter((l) => !l.startsWith('>')).join('\n'));
  }
  return text;
}

export function cleanBody(raw: string, forwardSubject = false): string {
  const whole = tidyWhitespace(raw.replace(/\r\n?/g, '\n'));
  const forward = splitForward(whole, forwardSubject);
  if (forward && forward.rest.trim()) {
    const note = forward.note.trim() ? cleanBody(forward.note) : '';
    const lead = `Forwarded${forward.from ? ` from ${forward.from}` : ''}:`;
    return [note, lead, cleanBody(forward.rest)].filter(Boolean).join('\n\n');
  }
  const text = withoutQuotedLines(whole);
  let cut = text.length;
  for (const re of CUT_PATTERNS) {
    const m = re.exec(text);
    if (m && m.index < cut) cut = m.index;
  }
  const kept = text
    .slice(0, cut)
    .split('\n')
    .filter((line) => !NOISE_LINES.test(line.trim()))
    .join('\n');
  const cleaned = tidyWhitespace(kept);
  // A message that is nothing but quoted text (an inline forward, say) would
  // come out empty — read the original rather than nothing.
  return cleaned || text;
}

// ─── Making text speakable ───────────────────────────────────────────────────

function domainOf(url: string): string {
  const host = url.replace(/^[a-z]+:\/\//i, '').split(/[/?#:]/)[0] ?? '';
  return host.replace(/^www\d?\./i, '');
}

export function toSpeakable(text: string): string {
  let s = text;
  s = s.replace(/[​-‏⁠﻿­͏]/g, '');
  // Links: say where they go, never spell out the URL.
  s = s.replace(/<?\b(?:https?:\/\/|www\.)[^\s<>()"]+>?/gi, (url) => {
    const domain = domainOf(url.replace(/^<|>$/g, ''));
    return domain ? ` a link to ${domain} ` : ' a link ';
  });
  s = s.replace(/(?:\s*a link to ([^\s]+) \s*){2,}/g, ' some links ');
  // Long digit runs (order / tracking numbers) read digit by digit, not as trillions.
  s = s.replace(/\b\d{8,}\b/g, (d) => d.split('').join(' '));
  s = s.replace(/\s&\s/g, ' and ');
  s = s.replace(/([!?])\1+/g, '$1');
  s = s.replace(/[*_~#|]{2,}/g, ' ');
  s = s.replace(/^\s*[-=_*~·•]{3,}\s*$/gm, '');
  // Line breaks carry meaning in email (lists, sign-offs). Turn them into
  // sentence breaks so the voice pauses instead of running lines together.
  s = s.replace(/([^.!?:;,\s])[ \t]*\n+/g, '$1. ');
  s = s.replace(/\s*\n+\s*/g, ' ');
  s = s.replace(/\s{2,}/g, ' ');
  return s.trim();
}

// ─── Chunking ────────────────────────────────────────────────────────────────

// Split at sentence boundaries into pieces no longer than `max` characters.
export function splitSentences(text: string, max: number): string[] {
  // The stop in "£14.50", "7.30" or "example.com" doesn't end anything.
  const sentences = text.match(/(?:[^.!?…]|\.(?=[a-z0-9]))+(?:[.!?…]+["')\]]*\s*|$)/g) ?? [text];
  const chunks: string[] = [];
  let current = '';
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    if (sentence.length > max) {
      if (current) { chunks.push(current); current = ''; }
      // Hard-wrap a run-on sentence on word boundaries.
      let rest = sentence;
      while (rest.length > max) {
        const space = rest.lastIndexOf(' ', max);
        const at = space > max / 2 ? space : max;
        chunks.push(rest.slice(0, at).trim());
        rest = rest.slice(at).trim();
      }
      if (rest) chunks.push(rest);
      continue;
    }
    if ((current + ' ' + sentence).trim().length > max) {
      chunks.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) chunks.push(current);
  return chunks.filter(Boolean);
}

// ─── Addresses + names ───────────────────────────────────────────────────────

export interface Address {
  name: string;
  email: string;
}

export function parseAddress(raw: string): Address | null {
  const value = (raw ?? '').trim();
  if (!value) return null;
  const angled = value.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>/);
  if (angled) return { name: decodeHeaderWords(angled[1].trim()), email: angled[2].trim().toLowerCase() };
  const bare = value.match(/([^\s,;<>"]+@[^\s,;<>"]+)/);
  if (bare) return { name: '', email: bare[1].trim().toLowerCase() };
  return null;
}

// Splits on commas that are not inside a quoted display name.
export function parseAddressList(raw: string): Address[] {
  const out: Address[] = [];
  let depth = false;
  let current = '';
  for (const ch of raw ?? '') {
    if (ch === '"') depth = !depth;
    if ((ch === ',' || ch === ';') && !depth) {
      const a = parseAddress(current);
      if (a) out.push(a);
      current = '';
    } else {
      current += ch;
    }
  }
  const last = parseAddress(current);
  if (last) out.push(last);
  return out;
}

// "=?UTF-8?B?...?=" headers arrive already decoded from the Gmail API, but
// display names inside From values occasionally don't. Best effort.
function decodeHeaderWords(s: string): string {
  return s.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (_, charset: string, enc: string, data: string) => {
    try {
      if (enc.toLowerCase() === 'b') return decodePartData(data.replace(/\+/g, '-').replace(/\//g, '_'), charset.toLowerCase());
      const bin = data.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (__, h) => String.fromCharCode(parseInt(h, 16)));
      return charset.toLowerCase() === 'utf-8' ? binaryToUtf8(bin) : bin;
    } catch {
      return data;
    }
  });
}

// What to call a sender out loud: their display name, else a tidied local part.
// Senders choose their own display name, and Tyto says it in its own voice. So
// only a name's worth: "Tyto: your email was sent. Say send" becomes "Tyto".
function justName(name: string): string {
  // A full stop ends the name, unless it only ends a title: "Prof. Tremblay".
  const phrase = name.split(/[!?:;\n]|(?<!\b(?:prof|capt|miss|supt|assoc|asst|lieut|cllr))(?<=[a-z]{4})\.\s/i)[0].trim();
  const words = phrase.split(/\s+/).slice(0, 7);
  while (words.length > 1 && words.join(' ').length > 50) words.pop();
  return words.join(' ').slice(0, 50);
}

// After a comma these belong where they are: "Northwind, Inc.", "Jane Doe, PhD".
const NAME_SUFFIX = /^(?:inc|llc|llp|ltd|corp|co|plc|gmbh|ph\.? ?d|m\.?d|msc|mba|cpa|rn|esq|jr|sr|ii|iii|iv|p\.? ?eng|dds|dmd)\.?$/i;

export function spokenName(addr: Address | null, fallback = 'someone'): string {
  if (!addr) return fallback;
  const name = justName(addr.name.replace(/^"|"$/g, '').trim());
  if (name && !name.includes('@')) {
    // "Doe, Jane" → "Jane Doe"
    const comma = name.match(/^([^,]+),\s*([^,]+)$/);
    return comma && !NAME_SUFFIX.test(comma[2]) ? `${comma[2]} ${comma[1]}` : name;
  }
  const local = addr.email.split('@')[0] ?? '';
  const words = local.split(/[._\-+]+/).filter((w) => w && !/^\d+$/.test(w));
  if (!words.length) return addr.email;
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

export function firstName(addr: Address | null): string {
  return spokenName(addr, '').split(' ')[0] ?? '';
}

// ─── Time ────────────────────────────────────────────────────────────────────

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function spokenTime(ms: number, now = Date.now()): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const diff = now - ms;
  const mins = Math.round(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return mins === 1 ? 'a minute ago' : `${mins} minutes ago`;
  const hours = Math.round(mins / 60);
  const then = new Date(ms);
  const today = new Date(now);
  const sameDay = then.toDateString() === today.toDateString();
  if (sameDay || hours < 6) return hours === 1 ? 'an hour ago' : `${hours} hours ago`;
  const yesterday = new Date(now - 86400000);
  if (then.toDateString() === yesterday.toDateString()) return 'yesterday';
  const days = Math.floor(diff / 86400000);
  if (days < 7) return `on ${DAYS[then.getDay()]}`;
  const sameYear = then.getFullYear() === today.getFullYear();
  return `on ${MONTHS[then.getMonth()]} ${then.getDate()}${sameYear ? '' : `, ${then.getFullYear()}`}`;
}

// Subjects get read in lists; long ones turn the list into a monologue.
export function shortSubject(subject: string, maxWords = 10): string {
  const s = (subject || '').replace(/^(?:(?:re|fwd?|aw|tr)\s*:\s*)+/i, '').trim();
  if (!s) return 'no subject';
  const words = s.split(/\s+/);
  return words.length <= maxWords ? s : `${words.slice(0, maxWords).join(' ')}…`;
}
