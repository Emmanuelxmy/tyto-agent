import Link from 'next/link';

export const metadata = {
  title: "You're confirmed — Tyto",
  description: "Your email has been confirmed. We'll be in touch soon.",
};

export default function ConfirmedPage() {
  return (
    <main
      style={{
        minHeight: '100vh',
        background: '#0A0A0F',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '2rem',
        fontFamily: 'var(--font-outfit, system-ui, sans-serif)',
        color: '#F0F0FF',
        textAlign: 'center',
      }}
    >
      {/* Glow orb */}
      <div
        style={{
          width: 80,
          height: 80,
          borderRadius: '50%',
          background: 'radial-gradient(circle, #00FF88 0%, rgba(0,255,136,0.15) 70%, transparent 100%)',
          boxShadow: '0 0 60px 20px rgba(0,255,136,0.25)',
          marginBottom: '2rem',
          animation: 'pulse 2.5s ease-in-out infinite',
        }}
      />

      <p
        style={{
          fontSize: '0.75rem',
          letterSpacing: '0.2em',
          textTransform: 'uppercase',
          color: '#00FF88',
          marginBottom: '1rem',
          fontWeight: 600,
        }}
      >
        You&apos;re in
      </p>

      <h1
        style={{
          fontSize: 'clamp(2rem, 6vw, 3.5rem)',
          fontWeight: 700,
          lineHeight: 1.1,
          marginBottom: '1.25rem',
          letterSpacing: '-0.02em',
        }}
      >
        Email confirmed.
      </h1>

      <p
        style={{
          fontSize: 'clamp(1rem, 2vw, 1.2rem)',
          color: 'rgba(240,240,255,0.6)',
          maxWidth: 480,
          lineHeight: 1.6,
          marginBottom: '2.5rem',
        }}
      >
        We&apos;ll reach out when it&apos;s your turn. Tyto is built carefully — we&apos;re
        making sure every detail works the way you deserve.
      </p>

      <Link
        href="/"
        style={{
          fontSize: '0.9rem',
          color: 'rgba(240,240,255,0.4)',
          textDecoration: 'none',
          borderBottom: '1px solid rgba(240,240,255,0.15)',
          paddingBottom: '2px',
          transition: 'color 0.2s',
        }}
      >
        ← Back to Tyto
      </Link>

      <style>{`
        @keyframes pulse {
          0%, 100% { opacity: 1; transform: scale(1); }
          50% { opacity: 0.75; transform: scale(0.92); }
        }
      `}</style>
    </main>
  );
}
