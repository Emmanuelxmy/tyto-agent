import Link from 'next/link';

export const metadata = {
  title: 'Privacy Policy — Tyto',
  description: 'How Tyto handles your Gmail data, voice input, and account information.',
};

const CONTACT_EMAIL = 'TytoApp@proton.me';
const EFFECTIVE_DATE = 'May 21, 2026';

export default function PrivacyPage() {
  return (
    <main
      style={{
        minHeight: '100vh',
        background: '#0A0A0F',
        color: '#F0F0FF',
        fontFamily: 'var(--font-outfit, system-ui, sans-serif)',
        padding: '4rem 1.5rem 6rem',
        display: 'flex',
        justifyContent: 'center',
      }}
    >
      <article style={{ maxWidth: 720, width: '100%', lineHeight: 1.7, fontSize: '1.0625rem' }}>
        <Link
          href="/"
          style={{
            color: 'rgba(240,240,255,0.6)',
            fontSize: '0.875rem',
            textDecoration: 'none',
            display: 'inline-block',
            marginBottom: '2rem',
          }}
        >
          ← Back to Tyto
        </Link>

        <h1 style={{ fontSize: '2.25rem', fontWeight: 600, margin: '0 0 0.5rem' }}>Privacy Policy</h1>
        <p style={{ color: 'rgba(240,240,255,0.55)', margin: '0 0 3rem', fontSize: '0.9375rem' }}>
          Effective {EFFECTIVE_DATE}
        </p>

        <p>
          Tyto is a voice-first email assistant for blind and low-vision users. This page explains
          exactly what data Tyto handles, what it does with that data, and what it never does. It is
          written in plain English on purpose — if anything here is unclear, email{' '}
          <a href={`mailto:${CONTACT_EMAIL}`} style={linkStyle}>
            {CONTACT_EMAIL}
          </a>{' '}
          and we&apos;ll fix the wording.
        </p>

        <Section title="1. What Tyto collects">
          <p>When you use Tyto, three kinds of data flow through the app:</p>
          <ul style={listStyle}>
            <li>
              <strong>Your Gmail data</strong> — the subject, sender, recipients, body, and metadata
              of unread emails in your inbox, plus any email you explicitly ask Tyto to read, reply
              to, or send. Tyto reaches Gmail through Google&apos;s official OAuth API using only
              the scopes <code>gmail.readonly</code> and <code>gmail.send</code>.
            </li>
            <li>
              <strong>Your voice</strong> — short audio clips of you speaking commands. Tyto only
              records while you are pressing and holding the screen.
            </li>
            <li>
              <strong>Your account</strong> — your Google account email address (used to identify
              your account) and an OAuth refresh token (used so you don&apos;t have to sign in every
              time).
            </li>
          </ul>
        </Section>

        <Section title="2. How Tyto uses that data">
          <ul style={listStyle}>
            <li>
              <strong>Voice → text.</strong> Your spoken command is converted to text on your iPhone
              using Apple&apos;s on-device speech recognition. If on-device recognition fails, a
              short audio clip is sent to Google&apos;s Gemini API for transcription, then deleted.
            </li>
            <li>
              <strong>Text → intent.</strong> The transcribed command (and recent conversation
              context, plus the email you&apos;re currently working with when relevant) is sent to
              Anthropic&apos;s Claude API to figure out what you want to do.
            </li>
            <li>
              <strong>Email → spoken summary.</strong> When you ask Tyto to read an email, its
              content is sent to Claude to produce a short spoken summary.
            </li>
            <li>
              <strong>Email → drafted reply.</strong> When you ask Tyto to reply or compose, your
              instruction and (for replies) the email you&apos;re replying to are sent to Claude to
              produce a draft. The draft is read back to you for confirmation before anything is
              sent.
            </li>
          </ul>
        </Section>

        <Section title="3. Who else sees your data">
          <p>
            Tyto sends data to a small number of named third-party services. Each one only receives
            what is strictly needed for its job, and none of them are used to train AI models on
            your data.
          </p>
          <ul style={listStyle}>
            <li>
              <strong>Google (Gmail API)</strong> — to read and send your email on your behalf.
            </li>
            <li>
              <strong>Anthropic (Claude API)</strong> — to interpret commands, summarize emails, and
              draft replies. Anthropic&apos;s API terms state that data sent via the API is not used
              to train their models.
            </li>
            <li>
              <strong>Google (Gemini API)</strong> — used only as a fallback when Apple&apos;s
              on-device speech recognition fails. Receives a short audio clip and returns the
              transcribed text.
            </li>
            <li>
              <strong>Apple (Speech framework)</strong> — runs on-device by default; audio does not
              leave your iPhone unless on-device recognition is unavailable.
            </li>
            <li>
              <strong>Supabase</strong> — stores the minimal account record (email address) needed
              to keep you signed in across launches.
            </li>
          </ul>
          <p>
            Tyto does not sell, rent, or share your data with advertisers, data brokers, or any
            other third party.
          </p>
        </Section>

        <Section title="4. What Tyto does not do">
          <ul style={listStyle}>
            <li>Tyto does not read your older, already-read mail unless you explicitly ask for it.</li>
            <li>Tyto cannot delete emails. Period.</li>
            <li>
              Tyto does not record audio when you are not pressing and holding the screen.
            </li>
            <li>Tyto does not store the content of your emails on any server.</li>
            <li>Tyto does not share your data with advertisers or use it for advertising.</li>
            <li>Tyto does not use your data to train AI models.</li>
          </ul>
        </Section>

        <Section title="5. Where your data lives">
          <ul style={listStyle}>
            <li>
              <strong>On your iPhone, encrypted:</strong> your Google OAuth token, your voice
              settings, and the active conversation context. These are stored in iOS&apos;s Secure
              Enclave-backed keystore (<code>expo-secure-store</code>) and never leave the device
              except as described above.
            </li>
            <li>
              <strong>In transit:</strong> all network requests use HTTPS / TLS.
            </li>
            <li>
              <strong>On servers:</strong> only your account email address (in Supabase, to identify
              your account). No email content, no voice recordings, no transcripts are persisted on
              servers.
            </li>
          </ul>
        </Section>

        <Section title="6. Your controls">
          <ul style={listStyle}>
            <li>
              <strong>Revoke Gmail access</strong> any time at{' '}
              <a
                href="https://myaccount.google.com/permissions"
                style={linkStyle}
                target="_blank"
                rel="noopener noreferrer"
              >
                myaccount.google.com/permissions
              </a>
              . Tyto stops working immediately.
            </li>
            <li>
              <strong>Delete your account</strong> by emailing{' '}
              <a href={`mailto:${CONTACT_EMAIL}`} style={linkStyle}>
                {CONTACT_EMAIL}
              </a>
              . We will delete your Supabase record within 30 days and confirm by email.
            </li>
            <li>
              <strong>Ask what data we have on you</strong> by emailing the same address. We will
              reply with everything stored against your account (which, in practice, is just your
              email address).
            </li>
          </ul>
        </Section>

        <Section title="7. Children">
          Tyto is not directed at children under 13 and we do not knowingly collect data from
          children. If you believe a child has signed up, email{' '}
          <a href={`mailto:${CONTACT_EMAIL}`} style={linkStyle}>
            {CONTACT_EMAIL}
          </a>{' '}
          and we will delete the account.
        </Section>

        <Section title="8. Changes to this policy">
          If we change this policy in a way that affects how your data is handled, we will update
          the effective date at the top of this page and, where the change is material, notify you
          inside the app before the change takes effect.
        </Section>

        <Section title="9. Contact">
          Questions, data requests, or anything that doesn&apos;t feel right:{' '}
          <a href={`mailto:${CONTACT_EMAIL}`} style={linkStyle}>
            {CONTACT_EMAIL}
          </a>
          .
        </Section>
      </article>
    </main>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={{ margin: '2.5rem 0' }}>
      <h2 style={{ fontSize: '1.375rem', fontWeight: 600, margin: '0 0 1rem' }}>{title}</h2>
      <div>{children}</div>
    </section>
  );
}

const linkStyle: React.CSSProperties = {
  color: '#00D4FF',
  textDecoration: 'underline',
  textUnderlineOffset: '2px',
};

const listStyle: React.CSSProperties = {
  paddingLeft: '1.25rem',
  margin: '0.5rem 0',
};
