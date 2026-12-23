import { cleanBody } from '../text';

const forwarded = 'Office <office@school.example.com>';
const gmailFwd = (note: string) => `${note}---------- Forwarded message ---------\nFrom: ${forwarded}\nDate: Mon, Oct 12, 2026 at 9:00 AM\nSubject: Closure\nTo: <jo@example.com>\n\nThe school closes at noon on Wednesday.`;

describe('a forwarded email is the point of the email', () => {
  it('keeps it under the note above it, and says who it was from', () => {
    const said = cleanBody(gmailFwd('Can you get Leo?\n\n'));
    expect(said).toContain('Can you get Leo?');
    expect(said).toContain('Forwarded from Office:');
    expect(said).toContain('closes at noon');
    expect(said).not.toContain('Subject:');
  });
  it('reads it when there is no note at all', () => {
    expect(cleanBody(gmailFwd(''))).toContain('closes at noon');
  });
  it('knows an Outlook forward by its subject, which looks like reply history', () => {
    const body = 'Is this OK?\n\nFrom: Sales <sales@shop.example.com>\nSent: Monday\nTo: Jo\nSubject: Quote\n\nThe total is £900.';
    expect(cleanBody(body, true)).toContain('£900');
    expect(cleanBody(body)).toBe('Is this OK?'); // a reply: history stays cut
  });
  it('still cuts the older history inside what was forwarded', () => {
    const said = cleanBody(`${gmailFwd('FYI\n\n')}\n\nOn Fri, 9 Oct 2026 Ann wrote:\n> old\n> older`);
    expect(said).toContain('closes at noon');
    expect(said).not.toContain('older');
  });
  it('does not treat a forward quoted inside a reply as new', () => {
    expect(cleanBody(`Thanks.\n\nOn Fri, 9 Oct 2026 Ann wrote:\n${gmailFwd('').replace(/^/gm, '> ')}`)).toBe('Thanks.');
  });
});
