import { extractBody, htmlToText } from '../text';

const b64 = (s: string) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
const signed = '<div dir="ltr">Yes, that works.<div><br></div><div>Bob</div><div><div dir="ltr" class="gmail_signature" data-smartmail="gmail_signature"><div>Senior Partner</div><div>T 514 555 0100</div></div></div></div>';

describe('a short reply is not followed by the whole signature block', () => {
  it('leaves out the Gmail signature when the HTML is used for a short message', () => {
    const said = extractBody({ mimeType: 'multipart/alternative', parts: [
      { mimeType: 'text/plain', body: { data: b64('Yes, that works.\n\nBob') } },
      { mimeType: 'text/html', body: { data: b64(signed) } },
    ] });
    expect(said).toContain('Yes, that works.');
    expect(said).toContain('Bob');
    expect(said).not.toContain('Senior Partner');
  });
  it('leaves out a Thunderbird signature', () => {
    expect(htmlToText('<p>Fine.</p><div class="moz-signature">Dr A, Office 12</div>')).toBe('Fine.');
  });
  it('keeps a message that merely mentions a signature', () => {
    expect(htmlToText('<div id="signature-request">Please add your signature by Friday.</div>')).toContain('by Friday');
  });
});
