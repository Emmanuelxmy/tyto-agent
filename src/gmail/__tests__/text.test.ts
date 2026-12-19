import {
  cleanBody, decodePartData, extractAttachments, extractBody, htmlToText, parseAddress, parseAddressList,
  shortSubject, splitSentences, spokenName, spokenTime, toSpeakable,
} from '../text';

function b64url(s: string): string {
  return Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

describe('decodePartData', () => {
  it('decodes UTF-8 base64url', () => {
    expect(decodePartData(b64url('Café — “quoted” 🎉'))).toBe('Café — “quoted” 🎉');
  });
  it('falls back to Latin-1 on invalid UTF-8', () => {
    const latin1 = Buffer.from([0x43, 0x61, 0x66, 0xe9]).toString('base64');
    expect(decodePartData(latin1)).toBe('Café');
  });
});

describe('extractAttachments', () => {
  it('collects non-text attachments with filenames and attachment IDs', () => {
    const payload = {
      mimeType: 'multipart/mixed',
      parts: [
        { mimeType: 'text/plain', body: { data: b64url('See attached.') } },
        { mimeType: 'application/pdf', filename: 'syllabus.pdf', body: { attachmentId: 'att-1' } },
        { mimeType: 'image/png', filename: 'receipt.png', body: { attachmentId: 'att-2' } },
      ],
    };
    expect(extractAttachments(payload)).toEqual(['syllabus.pdf', 'receipt.png']);
  });
});

describe('extractBody', () => {
  it('prefers text/plain inside nested multiparts', () => {
    const payload = {
      mimeType: 'multipart/mixed',
      parts: [{
        mimeType: 'multipart/alternative',
        parts: [
          { mimeType: 'text/plain', body: { data: b64url('Hi Sam, are we still on for Thursday? It would be great to catch up before the trip.') } },
          { mimeType: 'text/html', body: { data: b64url('<p>Hi Sam</p>') } },
        ],
      }],
    };
    expect(extractBody(payload)).toMatch(/^Hi Sam, are we still on/);
  });

  it('uses the HTML when the plain part is a stub', () => {
    const payload = {
      mimeType: 'multipart/alternative',
      parts: [
        { mimeType: 'text/plain', body: { data: b64url('View in browser') } },
        { mimeType: 'text/html', body: { data: b64url('<html><head><style>x{}</style></head><body><p>Your order shipped.</p><p>Arrives Tuesday.</p></body></html>') } },
      ],
    };
    expect(extractBody(payload)).toBe('Your order shipped.\n\nArrives Tuesday.');
  });

  it('skips attached emails', () => {
    const payload = {
      mimeType: 'multipart/mixed',
      parts: [
        { mimeType: 'message/rfc822', parts: [{ mimeType: 'text/plain', body: { data: b64url('attached') } }] },
        { mimeType: 'text/html', body: { data: b64url('<div>See attached.</div>') } },
      ],
    };
    expect(extractBody(payload)).toBe('See attached.');
  });
});

describe('htmlToText', () => {
  it('drops hidden preheaders, quotes, and decodes entities', () => {
    const html = '<span style="display:none">preview text</span><p>Tom &amp; Jerry&#8217;s&nbsp;show</p><blockquote>old stuff</blockquote>';
    expect(htmlToText(html)).toBe('Tom & Jerry’s show');
  });
  it('cuts the gmail quote container', () => {
    expect(htmlToText('<div>Sounds good!</div><div class="gmail_quote">On Mon, Bob wrote: ...</div>')).toBe('Sounds good!');
  });
});

describe('cleanBody', () => {
  it('cuts a Gmail reply header that wraps across two lines', () => {
    const text = 'Yes, Thursday works.\n\nOn Mon, Jan 5, 2026 at 10:02 AM Sarah Jones <\nsarah@example.com> wrote:\n> Coffee?';
    expect(cleanBody(text)).toBe('Yes, Thursday works.');
  });
  it('cuts signatures and phone footers', () => {
    expect(cleanBody('See you then.\n\nSent from my iPhone')).toBe('See you then.');
    expect(cleanBody('Thanks!\n-- \nBob Smith\nCEO')).toBe('Thanks!');
  });
  it('cuts Outlook history', () => {
    expect(cleanBody('Approved.\n\nFrom: Ann <a@x.com>\nSent: Monday\nTo: Bob\nSubject: Budget')).toBe('Approved.');
  });
  it('keeps forwarded content', () => {
    const fwd = 'FYI\n\n---------- Forwarded message ---------\nFrom: Ann\nThe venue changed.';
    expect(cleanBody(fwd)).toContain('The venue changed.');
  });
  it('never returns empty for an all-quoted message', () => {
    expect(cleanBody('> only quoted\n> lines')).toBe('> only quoted\n> lines');
  });
});

describe('toSpeakable', () => {
  it('replaces links with their domain', () => {
    expect(toSpeakable('Track it here: https://www.ups.com/track?num=1Z999 today')).toBe('Track it here: a link to ups.com today');
  });
  it('collapses runs of links', () => {
    expect(toSpeakable('https://a.com/x https://b.com/y https://c.com/z')).toBe('some links');
  });
  it('reads long numbers digit by digit', () => {
    expect(toSpeakable('Order 1234567890')).toBe('Order 1 2 3 4 5 6 7 8 9 0');
  });
  it('turns line breaks into pauses and strips invisible padding', () => {
    expect(toSpeakable('Hi Sam​­\nSee you\n\nBob')).toBe('Hi Sam. See you. Bob');
  });
});

describe('splitSentences', () => {
  it('keeps chunks under the limit on sentence boundaries', () => {
    const text = 'One two three. Four five six! Seven eight nine? Ten.';
    expect(splitSentences(text, 30)).toEqual(['One two three. Four five six!', 'Seven eight nine? Ten.']);
  });
  it('hard-wraps run-on sentences on spaces', () => {
    const chunks = splitSentences('word '.repeat(50).trim(), 40);
    expect(chunks.every((c) => c.length <= 40)).toBe(true);
    expect(chunks.join(' ')).toBe('word '.repeat(50).trim());
  });
});

describe('addresses', () => {
  it('parses display names and bare addresses', () => {
    expect(parseAddress('"Jones, Sarah" <Sarah@Example.com>')).toEqual({ name: 'Jones, Sarah', email: 'sarah@example.com' });
    expect(parseAddress('bob@x.com')).toEqual({ name: '', email: 'bob@x.com' });
  });
  it('splits lists without breaking quoted commas', () => {
    expect(parseAddressList('"Jones, Sarah" <s@x.com>, bob@y.com').map((a) => a.email)).toEqual(['s@x.com', 'bob@y.com']);
  });
  it('speaks names naturally', () => {
    expect(spokenName(parseAddress('"Jones, Sarah" <s@x.com>'))).toBe('Sarah Jones');
    expect(spokenName(parseAddress('jane.doe42@x.com'))).toBe('Jane Doe42');
    expect(spokenName(parseAddress('mike.smith@x.com'))).toBe('Mike Smith');
  });
});

describe('time + subjects', () => {
  const now = new Date(2026, 9, 18, 15, 0).getTime();
  it('speaks relative times', () => {
    expect(spokenTime(now - 5 * 60000, now)).toBe('5 minutes ago');
    expect(spokenTime(now - 2 * 3600000, now)).toBe('2 hours ago');
    expect(spokenTime(new Date(2026, 9, 17, 9, 0).getTime(), now)).toBe('yesterday');
    expect(spokenTime(new Date(2026, 9, 14, 9, 0).getTime(), now)).toBe('on Wednesday');
    expect(spokenTime(new Date(2026, 5, 2).getTime(), now)).toBe('on June 2');
    expect(spokenTime(new Date(2025, 5, 2).getTime(), now)).toBe('on June 2, 2025');
  });
  it('shortens subjects and drops reply prefixes', () => {
    expect(shortSubject('Re: Fwd: Lunch')).toBe('Lunch');
    expect(shortSubject('')).toBe('no subject');
    expect(shortSubject('one two three four five six seven eight nine ten eleven')).toBe('one two three four five six seven eight nine ten…');
  });
});
