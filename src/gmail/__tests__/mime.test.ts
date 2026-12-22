import { bareAddress, buildMime, buildRawMessage, createSendIdentifiers, encodeHeaderValue, replySubject, stripAngleBrackets } from '../mime';

function fromBase64Url(s: string): string {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('binary');
}

describe('mime', () => {
  it('encodes non-ASCII subjects as RFC 2047 words and leaves ASCII alone', () => {
    expect(encodeHeaderValue('Lunch')).toBe('Lunch');
    const word = encodeHeaderValue('Café — today');
    expect(word).toMatch(/^=\?UTF-8\?B\?.+\?=$/);
    const inner = word.slice('=?UTF-8?B?'.length, -2);
    expect(Buffer.from(inner, 'base64').toString('utf8')).toBe('Café — today');
  });

  it('strips header injection', () => {
    const mime = buildMime({ to: 'a@b.com', subject: 'Hi\r\nBcc: evil@x.com', body: 'x' });
    expect(mime).not.toMatch(/\r\nBcc:/);
  });

  it('reduces recipients to a bare address', () => {
    expect(bareAddress('"Sarah J" <sarah@x.com>')).toBe('sarah@x.com');
    expect(bareAddress(' bob@y.com ')).toBe('bob@y.com');
  });

  it('builds an all-ASCII message whose body round-trips', () => {
    const raw = buildRawMessage({ to: 'Sarah <s@x.com>', subject: 'Plans ’26', body: 'See you at 6 — bring snacks 🍿\nBye' });
    const mime = fromBase64Url(raw);
    // eslint-disable-next-line no-control-regex
    expect(/^[\x00-\x7F]*$/.test(mime)).toBe(true);
    expect(mime).toContain('To: s@x.com\r\n');
    const body = mime.split('\r\n\r\n')[1].replace(/\r\n/g, '');
    expect(Buffer.from(body, 'base64').toString('utf8')).toBe('See you at 6 — bring snacks 🍿\r\nBye');
  });

  it('threads replies with In-Reply-To and References', () => {
    const mime = buildMime({ to: 'a@b.com', subject: 'Re: x', body: 'ok', inReplyTo: '<m2@mail>', references: '<m1@mail>' });
    expect(mime).toContain('In-Reply-To: <m2@mail>\r\n');
    expect(mime).toContain('References: <m1@mail> <m2@mail>\r\n');
  });

  it('prefixes reply subjects once', () => {
    expect(replySubject('Lunch')).toBe('Re: Lunch');
    expect(replySubject('RE: Lunch')).toBe('RE: Lunch');
    expect(replySubject('')).toBe('Re: (no subject)');
  });

  it('emits unique RFC 5322 Message-ID and X-Tyto-Send-Id headers for outgoing send correlation', () => {
    const id1 = createSendIdentifiers(1_700_000_000_000);
    const id2 = createSendIdentifiers(1_700_000_000_000);
    expect(id1.clientMessageId).not.toBe(id2.clientMessageId);
    expect(id1.sendAttemptId).not.toBe(id2.sendAttemptId);
    expect(stripAngleBrackets(id1.clientMessageId)).not.toMatch(/[<>]/);

    const mime = buildMime({
      to: 'a@b.com',
      subject: 'Hello',
      body: 'World',
      clientMessageId: id1.clientMessageId,
      sendAttemptId: id1.sendAttemptId,
    });
    expect(mime).toContain(`Message-ID: ${id1.clientMessageId}\r\n`);
    expect(mime).toContain(`X-Tyto-Send-Id: ${id1.sendAttemptId}\r\n`);
  });
});

describe('copying people in', () => {
  const base = { to: 'a@x.com', subject: 'Hi', body: 'Hello' };
  it('adds one Cc header with bare addresses', () => {
    const headers = buildMime({ ...base, cc: ['Bob <b@x.com>', 'c@x.com'] }).split('\r\n\r\n')[0];
    expect(headers.replace(/\r\n /g, ' ')).toContain('Cc: b@x.com, c@x.com');
  });
  it('cannot be used to add another header', () => {
    expect(buildMime({ ...base, cc: ['b@x.com\r\nBcc: evil@x.com'] })).not.toMatch(/^Bcc:/m);
  });
  it('is left out when nobody is copied', () => {
    expect(buildMime({ ...base, cc: [] })).not.toMatch(/^Cc:/m);
  });
});
