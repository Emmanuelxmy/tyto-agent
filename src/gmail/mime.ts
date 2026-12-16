// Builds the RFC 2822 message Gmail's send endpoint expects, as base64url.
//
// Gmail rejects raw non-ASCII bytes in headers as "malformed", and dictated
// or AI-polished text routinely contains em-dashes, curly quotes and accented
// names. So: non-ASCII header values become RFC 2047 encoded-words, and the
// body is base64 (declared via Content-Transfer-Encoding), which makes the
// whole message plain ASCII on the wire.

export interface OutgoingMessage {
  to: string;
  subject: string;
  body: string;
  // RFC 822 Message-ID of the email being replied to, e.g. "<abc@mail.gmail.com>".
  inReplyTo?: string;
  // The original's References header; the reply appends inReplyTo to it.
  references?: string;
}

export function utf8ToBase64(s: string): string {
  return btoa(unescape(encodeURIComponent(s)));
}

// One line, no CR/LF — also closes the header-injection hole.
export function sanitizeHeader(v: string): string {
  return (v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

export function encodeHeaderValue(v: string): string {
  const clean = sanitizeHeader(v);
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7F]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${utf8ToBase64(clean)}?=`;
}

// Reduce "Name <a@b.com>", quotes and stray whitespace to a bare address.
export function bareAddress(to: string): string {
  const angled = to.match(/<([^>]+)>/);
  const candidate = (angled ? angled[1] : to).trim();
  const m = candidate.match(/[^\s,;<>"]+@[^\s,;<>"]+/);
  return (m ? m[0] : candidate).trim();
}

export function buildMime(msg: OutgoingMessage): string {
  const headers = [
    `To: ${bareAddress(msg.to)}`,
    `Subject: ${encodeHeaderValue(msg.subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
  ];
  const inReplyTo = sanitizeHeader(msg.inReplyTo ?? '');
  if (inReplyTo) {
    const refs = sanitizeHeader(msg.references ?? '');
    headers.push(`In-Reply-To: ${inReplyTo}`);
    headers.push(`References: ${refs.includes(inReplyTo) ? refs : `${refs} ${inReplyTo}`.trim()}`);
  }
  const body = utf8ToBase64(msg.body.replace(/\r?\n/g, '\r\n')).replace(/(.{76})/g, '$1\r\n');
  return `${headers.join('\r\n')}\r\n\r\n${body}`;
}

export function toBase64Url(ascii: string): string {
  return btoa(ascii).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function buildRawMessage(msg: OutgoingMessage): string {
  return toBase64Url(buildMime(msg));
}

export function replySubject(subject: string): string {
  const s = sanitizeHeader(subject);
  return /^re:/i.test(s) ? s : `Re: ${s || '(no subject)'}`;
}
