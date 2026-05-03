'use client';

import { useState, FormEvent } from 'react';

function GlowOrb({ cx, cy, r, color }: { cx: string; cy: string; r: string; color: string }) {
  return (
    <circle cx={cx} cy={cy} r={r} fill={color} opacity="0.06" />
  );
}

function ParticleDecor() {
  return (
    <svg
      className="absolute inset-0 w-full h-full pointer-events-none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
    >
      <defs>
        <radialGradient id="g1" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#00F5FF" stopOpacity="0.15" />
          <stop offset="100%" stopColor="#00F5FF" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="g2" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#6B48FF" stopOpacity="0.12" />
          <stop offset="100%" stopColor="#6B48FF" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="20%" cy="30%" rx="400" ry="400" fill="url(#g1)" />
      <ellipse cx="80%" cy="70%" rx="350" ry="350" fill="url(#g2)" />
      <GlowOrb cx="15%" cy="60%" r="2" color="#00F5FF" />
      <GlowOrb cx="30%" cy="20%" r="1.5" color="#00F5FF" />
      <GlowOrb cx="70%" cy="15%" r="2" color="#6B48FF" />
      <GlowOrb cx="85%" cy="45%" r="1.5" color="#00F5FF" />
      <GlowOrb cx="55%" cy="80%" r="2" color="#6B48FF" />
      <GlowOrb cx="10%" cy="85%" r="1.5" color="#00F5FF" />
      <GlowOrb cx="92%" cy="25%" r="2" color="#00F5FF" />
    </svg>
  );
}

function WaitlistForm() {
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [message, setMessage] = useState('');

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!email) return;
    setStatus('loading');
    try {
      const res = await fetch('/api/waitlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setStatus('done');
      setMessage(data.message);
    } catch (err: unknown) {
      setStatus('error');
      setMessage(err instanceof Error ? err.message : 'Something went wrong.');
    }
  }

  if (status === 'done') {
    return (
      <div className="text-center py-4">
        <p className="text-cyan font-outfit text-lg" style={{ color: '#00F5FF' }}>
          {message}
        </p>
        <p className="text-textSecondary text-sm mt-1" style={{ color: '#8888A8' }}>
          We&apos;ll reach out when Tyto is ready for you.
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-3">
      <input
        type="email"
        value={email}
        onChange={e => setEmail(e.target.value)}
        placeholder="your@email.com"
        required
        className="flex-1 px-5 py-3 rounded-lg text-sm outline-none transition-all"
        style={{
          background: 'rgba(255,255,255,0.06)',
          border: '1px solid rgba(255,255,255,0.1)',
          color: '#F0F0F5',
          fontFamily: 'Outfit, sans-serif',
        }}
        onFocus={e => (e.target.style.borderColor = 'rgba(0,245,255,0.5)')}
        onBlur={e => (e.target.style.borderColor = 'rgba(255,255,255,0.1)')}
      />
      <button
        type="submit"
        disabled={status === 'loading'}
        className="px-7 py-3 rounded-lg text-sm font-semibold transition-all whitespace-nowrap"
        style={{
          background: status === 'loading' ? 'rgba(0,245,255,0.1)' : 'rgba(0,245,255,0.12)',
          border: '1px solid rgba(0,245,255,0.4)',
          color: '#00F5FF',
          fontFamily: 'Outfit, sans-serif',
          cursor: status === 'loading' ? 'not-allowed' : 'pointer',
        }}
      >
        {status === 'loading' ? '…' : 'Get early access'}
      </button>
      {status === 'error' && (
        <p className="text-red-400 text-xs mt-1 sm:hidden">{message}</p>
      )}
    </form>
  );
}

const features = [
  {
    icon: '🎙',
    title: 'Voice-first design',
    desc: 'No buttons, no menus. Every action — read, reply, send — happens through natural speech.',
  },
  {
    icon: '📬',
    title: 'Gmail integration',
    desc: 'Connects to your real Gmail inbox. Reads threads, composes replies, sends — all by voice.',
  },
  {
    icon: '🧠',
    title: 'AI intent engine',
    desc: 'Understands what you mean, not just what you say. Handles ambiguity the way a smart assistant would.',
  },
  {
    icon: '⚙️',
    title: 'Hands-free settings',
    desc: 'Change voice speed, switch voices, adjust preferences — just say it. No settings screen needed.',
  },
];

const steps = [
  { label: 'Tap', desc: 'Wake Tyto with a single tap anywhere on screen.' },
  { label: 'Speak', desc: 'Say what you need — read emails, reply, send, or ask anything.' },
  { label: 'Done', desc: 'Tyto handles it. No typing. No swiping. Just results.' },
];

export default function Home() {
  return (
    <main style={{ background: '#0A0A0F', minHeight: '100vh', fontFamily: 'Outfit, sans-serif' }}>

      {/* ── Nav ── */}
      <nav className="fixed top-0 left-0 right-0 z-50 flex items-center justify-between px-6 py-4"
        style={{ background: 'rgba(10,10,15,0.8)', backdropFilter: 'blur(12px)', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
        <span className="text-xl font-semibold tracking-widest" style={{ color: '#00F5FF', letterSpacing: '0.2em' }}>tyto</span>
        <a
          href="#waitlist"
          className="text-xs px-4 py-2 rounded-full transition-all"
          style={{ border: '1px solid rgba(0,245,255,0.3)', color: '#00F5FF', letterSpacing: '0.1em' }}
        >
          Early access
        </a>
      </nav>

      {/* ── Hero ── */}
      <section className="relative flex flex-col items-center justify-center text-center overflow-hidden"
        style={{ minHeight: '100vh', paddingTop: '80px' }}>
        <ParticleDecor />
        <div className="relative z-10 max-w-3xl mx-auto px-6">
          <div className="inline-block mb-6 px-4 py-1.5 rounded-full text-xs tracking-widest"
            style={{ background: 'rgba(0,245,255,0.08)', border: '1px solid rgba(0,245,255,0.2)', color: '#00F5FF' }}>
            NOW IN BETA
          </div>
          <h1 className="font-semibold mb-6" style={{ fontSize: 'clamp(3rem, 8vw, 6rem)', lineHeight: 1.05, letterSpacing: '-0.02em', color: '#F0F0F5' }}>
            Your inbox.<br />
            <span style={{ color: '#00F5FF' }}>Eyes free.</span>
          </h1>
          <p className="mb-10 mx-auto" style={{ fontSize: '1.125rem', color: '#8888A8', maxWidth: '480px', lineHeight: 1.7 }}>
            Tyto reads and sends your Gmail entirely by voice — no typing, no swiping, no screen required.
          </p>
          <div className="max-w-md mx-auto">
            <WaitlistForm />
          </div>
          <p className="mt-4 text-xs" style={{ color: '#5555777' }}>
            iOS app · No spam · Free early access
          </p>
        </div>

        {/* scroll hint */}
        <div className="absolute bottom-10 left-1/2 -translate-x-1/2 flex flex-col items-center gap-1 opacity-30">
          <div className="w-px h-8" style={{ background: 'linear-gradient(to bottom, transparent, #00F5FF)' }} />
        </div>
      </section>

      {/* ── How it works ── */}
      <section className="py-28 px-6">
        <div className="max-w-4xl mx-auto">
          <p className="text-center text-xs tracking-widest mb-4" style={{ color: '#00F5FF' }}>HOW IT WORKS</p>
          <h2 className="text-center font-semibold mb-16" style={{ fontSize: 'clamp(1.75rem, 4vw, 2.5rem)', color: '#F0F0F5' }}>
            Three steps. That&apos;s it.
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            {steps.map((step, i) => (
              <div key={step.label} className="flex flex-col items-center text-center p-8 rounded-2xl relative"
                style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)' }}>
                <div className="w-10 h-10 rounded-full flex items-center justify-center mb-5 text-sm font-semibold"
                  style={{ background: 'rgba(0,245,255,0.1)', border: '1px solid rgba(0,245,255,0.3)', color: '#00F5FF' }}>
                  {i + 1}
                </div>
                <h3 className="text-xl font-semibold mb-3" style={{ color: '#F0F0F5' }}>{step.label}</h3>
                <p className="text-sm leading-relaxed" style={{ color: '#8888A8' }}>{step.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Features ── */}
      <section className="py-20 px-6" style={{ borderTop: '1px solid rgba(255,255,255,0.05)' }}>
        <div className="max-w-4xl mx-auto">
          <p className="text-center text-xs tracking-widest mb-4" style={{ color: '#00F5FF' }}>FEATURES</p>
          <h2 className="text-center font-semibold mb-16" style={{ fontSize: 'clamp(1.75rem, 4vw, 2.5rem)', color: '#F0F0F5' }}>
            Built for life beyond the screen.
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            {features.map(f => (
              <div key={f.title} className="p-7 rounded-2xl transition-all"
                style={{
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid rgba(255,255,255,0.07)',
                  backdropFilter: 'blur(10px)',
                }}>
                <div className="text-2xl mb-4">{f.icon}</div>
                <h3 className="font-semibold mb-2" style={{ color: '#F0F0F5', fontSize: '1.05rem' }}>{f.title}</h3>
                <p className="text-sm leading-relaxed" style={{ color: '#8888A8' }}>{f.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Waitlist ── */}
      <section id="waitlist" className="py-28 px-6">
        <div className="max-w-xl mx-auto text-center">
          <div className="p-10 rounded-3xl relative overflow-hidden"
            style={{
              background: 'rgba(0,245,255,0.04)',
              border: '1px solid rgba(0,245,255,0.15)',
              backdropFilter: 'blur(20px)',
            }}>
            <div className="absolute -top-20 -right-20 w-64 h-64 rounded-full pointer-events-none"
              style={{ background: 'radial-gradient(circle, rgba(0,245,255,0.08) 0%, transparent 70%)' }} />
            <h2 className="font-semibold mb-3" style={{ fontSize: 'clamp(1.5rem, 4vw, 2rem)', color: '#F0F0F5' }}>
              Be first to try Tyto.
            </h2>
            <p className="text-sm mb-8" style={{ color: '#8888A8', lineHeight: 1.7 }}>
              Join the waitlist and get early access when we launch on iOS.
            </p>
            <WaitlistForm />
          </div>
        </div>
      </section>

      {/* ── Footer ── */}
      <footer className="py-10 px-6 text-center" style={{ borderTop: '1px solid rgba(255,255,255,0.05)' }}>
        <p className="text-sm tracking-widest mb-1" style={{ color: '#00F5FF', letterSpacing: '0.2em' }}>tyto</p>
        <p className="text-xs" style={{ color: '#55556677' }}>
          © {new Date().getFullYear()} Tyto. All rights reserved.
        </p>
      </footer>

    </main>
  );
}
