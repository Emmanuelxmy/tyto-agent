import { htmlToText } from '../text';

it('keeps what was forwarded beneath a signature', () => {
  const html = '<p>See below.</p><pre class="moz-signature">Ann, Example Ltd</pre><div class="moz-forward-container">-------- Forwarded Message --------<p>The school is closed on Monday.</p></div>';
  expect(htmlToText(html)).toMatch(/closed on Monday/);
});
