'use client';

import { useState, useEffect, useRef, FormEvent } from 'react';

// ── OrbEngine ──────────────────────────────────────────────────────────────
const ORB_STATES: Record<string, any> = {
  idle: {
    R: 90, rotY: 0.0035,
    colors: [[40,24,150],[0,140,190],[80,44,170]],
    glow: null, surfaceAmp: 4,
    amp: (t: number) => 0.05 + Math.sin(t * 0.008) * 0.04,
  },
  listening: {
    R: 96, rotY: 0.010,
    colors: [[0,245,255],[20,210,240],[160,248,255]],
    glow: [0,245,255], surfaceAmp: 22,
    amp: (t: number) => Math.max(0, Math.min(1,
      Math.pow(Math.abs(Math.sin(t*0.17 + Math.sin(t*0.07)*1.8)), 0.65)
      + Math.sin(t*0.31+1.1)*0.2
    )),
  },
  processing: {
    R: 84, rotY: 0.022,
    colors: [[255,175,60],[255,138,0],[255,208,80]],
    glow: [255,170,55], surfaceAmp: 5,
    amp: (t: number) => 0.28 + Math.sin(t * 0.045) * 0.12,
  },
  speaking: {
    R: 102, rotY: 0.005,
    colors: [[0,255,136],[0,198,100],[90,255,172]],
    glow: [0,255,136], surfaceAmp: 26,
    amp: (t: number) => Math.pow(Math.abs(Math.sin(t*0.11)) * Math.abs(Math.cos(t*0.085+0.8)), 0.55),
  },
};

class OrbEngine {
  cv: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  particleCount: number;
  xTilt: number;
  t = 0; yAngle = 0; raf: number | null = null;
  state = 'idle';
  _sR = 90; _sRotY = 0.0035;
  _sVoice = 0; _simAmp = 0; _simTgt = 0; _simNxt = 0;
  _dF = 0;
  _particles: any[];

  scale: number;

  constructor(canvas: HTMLCanvasElement, options: any = {}) {
    this.cv  = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.particleCount = options.particleCount ?? 200;
    this.xTilt         = options.xTilt         ?? 0.22;
    this.scale         = options.scale          ?? 1;
    this._particles = this._buildParticles();
  }

  setState(state: string) {
    if (!ORB_STATES[state]) return;
    this.state = state; this._simAmp = 0; this._simTgt = 0;
  }

  start() {
    if (this.raf) this.stop();
    this.raf = requestAnimationFrame(() => this._loop());
  }

  stop() {
    if (this.raf) { cancelAnimationFrame(this.raf); this.raf = null; }
  }

  _buildParticles() {
    const n = this.particleCount;
    const phi = Math.PI * (Math.sqrt(5) - 1);
    return Array.from({ length: n }, (_, i) => {
      const yy = 1 - (i / (n - 1)) * 2;
      const rr = Math.sqrt(Math.max(0, 1 - yy * yy));
      const th = phi * i;
      return {
        nx: rr * Math.cos(th), ny: yy, nz: rr * Math.sin(th),
        rShell: 0.82 + Math.random() * 0.18,
        phase: Math.random() * Math.PI * 2,
        phaseSlow: Math.random() * Math.PI * 2,
        size: 3.5 + Math.random() * 2.5,
        ci: Math.floor(Math.random() * 3),
        eR: 0, spd: 0.6 + Math.random() * 0.8,
      };
    });
  }

  _simVoice(cfg: any) {
    const t = this.t;
    if (this.state === 'idle') return cfg.amp(t);
    if (t > this._simNxt) {
      this._simTgt = Math.random() * 0.85 + 0.15;
      this._simNxt = t + 10 + Math.random() * 22;
    }
    this._simTgt *= 0.92;
    this._simAmp += (this._simTgt - this._simAmp) * 0.16;
    return this._simAmp;
  }

  _loop() { this._drawFrame(); this.raf = requestAnimationFrame(() => this._loop()); }

  _drawFrame() {
    const { ctx, cv } = this;
    const W = cv.width, H = cv.height;
    const cx = W * 0.5, cy = H * 0.5;
    const FL = 300;

    this.t++;
    const t = this.t;
    const cfg = ORB_STATES[this.state];

    this._sR    += (cfg.R * this.scale - this._sR)    * 0.035;
    this._sRotY += (cfg.rotY - this._sRotY) * 0.040;

    const rawV = this._simVoice(cfg);
    this._sVoice += (rawV - this._sVoice) * 0.10;
    const vA = this._sVoice;
    const R = this._sR;

    this.yAngle += this._sRotY * (1 + vA * 2.2);
    const cosY = Math.cos(this.yAngle), sinY = Math.sin(this.yAngle);
    const cosX = Math.cos(this.xTilt),  sinX = Math.sin(this.xTilt);

    const isAmbient = this.state === 'idle';
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = `rgba(10,10,15,${isAmbient ? 0.18 : 0.14})`;
    ctx.fillRect(0, 0, W, H);

    if (isAmbient) {
      const b = Math.sin(t * 0.009) * 0.5 + 0.5;
      const ig = ctx.createRadialGradient(cx, cy, 0, cx, cy, R*0.7);
      ig.addColorStop(0, `rgba(50,30,180,${0.10 + b*0.06})`);
      ig.addColorStop(1, 'rgba(50,30,180,0)');
      ctx.fillStyle = ig;
      ctx.fillRect(0, 0, W, H);
    }

    const proj = this._particles.map((p: any) => {
      const { nx, ny, nz } = p;
      const wave = cfg.amp(t) * cfg.surfaceAmp
        * Math.sin(nx*2.8 + ny*3.2 + t*0.10 + p.phase)
        * Math.sin(nz*2.2 + t*0.07 + p.phaseSlow);
      const rr = p.rShell * R + wave;
      const x = nx*rr, y = ny*rr, z = nz*rr;
      const x1 =  x*cosY + z*sinY,  z1 = -x*sinY + z*cosY;
      const y2 =  y*cosX - z1*sinX, z2 =  y*sinX + z1*cosX;
      const sc = FL / (FL + z2 + R);
      const sx = cx + x1*sc, sy = cy + y2*sc;
      const depth = Math.max(0, Math.min(1, (z2 + R) / (2*R)));
      const alpha = Math.min(1, Math.pow(depth, 0.8) * 0.95 + 0.1);
      const sz = Math.max(0.3, p.size * (0.5 + depth*0.7) * sc);
      const [cr, cg, cb] = cfg.colors[p.ci];
      return { sx, sy, sz, alpha, z: z2, cr, cg, cb };
    });

    proj.sort((a: any, b: any) => a.z - b.z);
    for (const p of proj) {
      if (p.alpha < 0.02) continue;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, p.sz, 0, Math.PI * 2);
      ctx.fillStyle  = `rgb(${p.cr},${p.cg},${p.cb})`;
      ctx.globalAlpha = p.alpha;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }
}

// ── Hero Orb Component ────────────────────────────────────────────────────
function HeroOrb() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelRef  = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    const SIZE = Math.min(window.innerWidth * 0.85, 480);
    cv.width  = SIZE * dpr;
    cv.height = SIZE * dpr;
    cv.style.width  = SIZE + 'px';
    cv.style.height = SIZE + 'px';
    // No context scale — OrbEngine uses cv.width/height directly as raw pixels

    const scale = (SIZE / 280) * dpr;
    const eng = new OrbEngine(cv, { particleCount: 280, xTilt: 0.18, scale });
    eng.setState('listening');
    eng.start();

    const states = ['listening', 'processing', 'speaking', 'idle'] as const;
    const labels: Record<string, string> = { listening: 'listening…', processing: 'thinking…', speaking: 'speaking…', idle: 'idle' };
    const colors: Record<string, string> = { listening: '#00F5FF', processing: '#FFB340', speaking: '#00FF88', idle: '#3A3A52' };
    let si = 0;

    function cycleState() {
      si = (si + 1) % states.length;
      const s = states[si];
      eng.setState(s);
      if (labelRef.current) {
        labelRef.current.textContent = labels[s];
        labelRef.current.style.color = colors[s];
      }
      const delays: Record<string, number> = { listening: 5000, processing: 3000, speaking: 5500, idle: 3500 };
      timeout = setTimeout(cycleState, delays[s]);
    }

    let timeout = setTimeout(cycleState, 5000);
    return () => { eng.stop(); clearTimeout(timeout); };
  }, []);

  return (
    <div style={{ position: 'relative', width: '85vw', maxWidth: 480, height: 'min(85vw, 480px)', margin: '0 auto 56px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <canvas ref={canvasRef} style={{ display: 'block', background: 'transparent' }} />
    </div>
  );
}

// ── Background Canvas ─────────────────────────────────────────────────────
function BgCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;

    const ctx = cv.getContext('2d')!;

    function resize() {
      cv!.width  = window.innerWidth;
      cv!.height = window.innerHeight;
    }
    resize();
    window.addEventListener('resize', resize);

    const particles = Array.from({ length: 120 }, () => ({
      x: Math.random(), y: Math.random(),
      vx: (Math.random() - 0.5) * 0.0003,
      vy: (Math.random() - 0.5) * 0.0003,
      r: 1.5 + Math.random() * 3,
      alpha: 0.08 + Math.random() * 0.25,
      phase: Math.random() * Math.PI * 2,
      color: Math.random() < 0.6 ? [0,245,255] : Math.random() < 0.5 ? [123,47,255] : [0,255,136],
    }));

    let t = 0, raf: number;
    function draw() {
      t++;
      ctx.clearRect(0, 0, cv!.width, cv!.height);
      const W = cv!.width, H = cv!.height;
      for (const p of particles) {
        p.x += p.vx; p.y += p.vy;
        if (p.x < 0) p.x = 1; if (p.x > 1) p.x = 0;
        if (p.y < 0) p.y = 1; if (p.y > 1) p.y = 0;
        const pulse = 0.5 + 0.5 * Math.sin(t * 0.008 + p.phase);
        const a = p.alpha * (0.5 + pulse * 0.5);
        const [r, g, b] = p.color as number[];
        ctx.beginPath();
        ctx.arc(p.x * W, p.y * H, p.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${r},${g},${b},${a})`;
        ctx.fill();
      }
      raf = requestAnimationFrame(draw);
    }
    draw();

    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', resize); };
  }, []);

  return (
    <canvas ref={canvasRef} style={{ position: 'fixed', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 0, opacity: 0.55 }} />
  );
}

// ── Scroll Reveal ─────────────────────────────────────────────────────────
function useReveal() {
  useEffect(() => {
    const els = document.querySelectorAll('.reveal');
    const obs = new IntersectionObserver((entries) => {
      entries.forEach(e => {
        if (e.isIntersecting) { e.target.classList.add('visible'); obs.unobserve(e.target); }
      });
    }, { threshold: 0.12 });
    els.forEach(el => obs.observe(el));
    return () => obs.disconnect();
  }, []);
}

// ── Waitlist Form ─────────────────────────────────────────────────────────
function WaitlistForm({ type = 'waitlist' }: { type?: 'waitlist' | 'tester' }) {
  const [email, setEmail]   = useState('');
  const [status, setStatus] = useState<'idle'|'loading'|'done'|'error'>('idle');
  const [message, setMessage] = useState('');

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!email) return;
    setStatus('loading');
    try {
      const res = await fetch('/api/waitlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, type }),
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
      <div style={{ padding: '16px', border: '1px solid rgba(0,255,136,0.18)', background: 'rgba(0,255,136,0.06)', color: '#00FF88', fontSize: 15, textAlign: 'center', textShadow: '0 0 12px rgba(0,255,136,0.18)' }}>
        {message}
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input
          type="email"
          value={email}
          onChange={e => setEmail(e.target.value)}
          placeholder="your@email.com"
          required
          autoComplete="email"
          style={{
            flex: 1, minWidth: 200,
            background: 'rgba(255,255,255,0.04)',
            border: '1px solid rgba(255,255,255,0.1)',
            color: '#F0F0FF',
            fontFamily: "'Outfit', sans-serif",
            fontSize: 16,
            padding: '14px 18px',
            outline: 'none',
          }}
        />
        <button
          type="submit"
          disabled={status === 'loading'}
          style={{
            background: '#00FF88',
            color: '#0A0A0F',
            fontFamily: "'Outfit', sans-serif",
            fontSize: 16,
            fontWeight: 600,
            padding: '14px 28px',
            border: 'none',
            cursor: status === 'loading' ? 'not-allowed' : 'pointer',
            whiteSpace: 'nowrap',
            transition: 'opacity 0.2s',
          }}
        >
          {status === 'loading' ? '…' : type === 'tester' ? 'Sign up as tester' : 'Join waitlist'}
        </button>
      </div>
      {status === 'error' && <p style={{ color: '#ff6b6b', fontSize: 13 }}>{message}</p>}
      <p style={{ fontSize: 13, color: '#3A3A52', letterSpacing: '0.02em' }}>No spam. Just a heads-up when you&apos;re in.</p>
    </form>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────
export default function Home() {
  useReveal();

  return (
    <>
      <style>{`
        *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
        :root {
          --accent: #00FF88;
          --accent-glow: rgba(0,255,136,0.18);
          --fg1: #F0F0FF;
          --fg2: #6B6B8A;
          --fg3: #3A3A52;
          --ease-p: cubic-bezier(0.25, 0.46, 0.45, 0.94);
        }
        html { scroll-behavior: smooth; }
        body { background: #0A0A0F; color: #F0F0FF; font-family: 'Outfit', sans-serif; -webkit-font-smoothing: antialiased; overflow-x: hidden; }
        section { position: relative; z-index: 1; }
        @keyframes fade-up {
          from { opacity: 0; transform: translateY(20px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        .hero-eyebrow { animation: fade-up 0.9s var(--ease-p) 0.3s forwards; opacity: 0; }
        .hero-title   { animation: fade-up 0.9s var(--ease-p) 0.5s forwards; opacity: 0; }
        .hero-tagline { animation: fade-up 0.9s var(--ease-p) 0.7s forwards; opacity: 0; }
        .hero-actions { animation: fade-up 0.9s var(--ease-p) 0.9s forwards; opacity: 0; }
        .hero-state-label { animation: fade-up 0.9s var(--ease-p) 1.1s forwards; opacity: 0; }
        .reveal { opacity: 0; transform: translateY(24px); transition: opacity 0.75s var(--ease-p), transform 0.75s var(--ease-p); }
        .reveal.visible { opacity: 1; transform: translateY(0); }
        .feat-card::before {
          content: '';
          position: absolute;
          top: 0; left: 0;
          width: 100%; height: 1px;
          background: linear-gradient(90deg, transparent, var(--accent-color, #00F5FF), transparent);
          opacity: 0;
          transition: opacity 0.3s;
        }
        .feat-card:hover { background: rgba(28,28,40,0.75) !important; border-color: rgba(255,255,255,0.1) !important; }
        .feat-card:hover::before { opacity: 1; }
        .btn-primary:hover { opacity: 0.88; transform: translateY(-1px); }
        .btn-ghost:hover { color: #F0F0FF; border-color: #6B6B8A; }
        .nav-cta:hover { background: rgba(0,255,136,0.1) !important; }
        nav a:hover { color: #F0F0FF !important; }
        @media (max-width: 720px) {
          .how-grid { grid-template-columns: 1fr !important; gap: 48px !important; }
          .features-grid { grid-template-columns: 1fr !important; }
          .waitlist-card { padding: 40px 28px !important; }
          .input-row { flex-direction: column !important; }
          .nav-links a:not(.nav-cta) { display: none !important; }
        }
        @media (max-width: 480px) {
          .hero-orb-wrap { width: 220px !important; height: 220px !important; }
        }
      `}</style>

      <BgCanvas />

      {/* Nav */}
      <nav style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 100, padding: '20px 32px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'rgba(10,10,15,0.7)', backdropFilter: 'blur(20px)', borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
        <div style={{ fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em', color: '#F0F0FF' }}>
          T<span style={{ color: 'var(--accent)', textShadow: '0 0 18px var(--accent-glow)' }}>y</span>to
        </div>
        <div className="nav-links" style={{ display: 'flex', alignItems: 'center', gap: 32 }}>
          <a href="#how" style={{ fontSize: 14, color: '#6B6B8A', textDecoration: 'none', letterSpacing: '0.03em', transition: 'color 0.2s' }}>How it works</a>
          <a href="#features" style={{ fontSize: 14, color: '#6B6B8A', textDecoration: 'none', letterSpacing: '0.03em', transition: 'color 0.2s' }}>Features</a>
          <a href="#beta" className="nav-cta" style={{ fontSize: 14, fontWeight: 600, color: 'var(--accent)', border: '1px solid var(--accent-glow)', padding: '8px 18px', textDecoration: 'none', transition: 'background 0.2s' }}>Join beta</a>
        </div>
      </nav>

      {/* Hero */}
      <section id="hero" style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: '120px 24px 80px' }}>
        <HeroOrb />

        <div className="hero-eyebrow" style={{ fontSize: 13, fontWeight: 400, letterSpacing: '0.18em', textTransform: 'uppercase', color: 'var(--accent)', textShadow: '0 0 16px var(--accent-glow)', marginBottom: 20 }}>
          Built for blind &amp; low-vision iOS users
        </div>

        <h1 className="hero-title" style={{ fontSize: 'clamp(52px, 9vw, 96px)', fontWeight: 700, letterSpacing: '-0.03em', lineHeight: 1.0, color: '#F0F0FF', marginBottom: 24 }}>
          Tyto
        </h1>

        <p className="hero-tagline" style={{ fontSize: 'clamp(20px, 3vw, 28px)', fontWeight: 300, color: '#6B6B8A', letterSpacing: '-0.01em', lineHeight: 1.35, maxWidth: 540, margin: '0 auto 48px' }}>
          Tyto reads and writes your Gmail.<br />
          <strong style={{ color: '#F0F0FF', fontWeight: 600 }}>You just talk.</strong>
        </p>

        <div className="hero-actions" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 16, flexWrap: 'wrap' }}>
          <a href="#beta" className="btn-primary" style={{ background: 'var(--accent)', color: '#0A0A0F', fontFamily: "'Outfit', sans-serif", fontSize: 16, fontWeight: 600, letterSpacing: '-0.01em', padding: '16px 36px', border: 'none', cursor: 'pointer', boxShadow: '0 0 32px var(--accent-glow)', textDecoration: 'none', display: 'inline-block', transition: 'opacity 0.2s, box-shadow 0.2s, transform 0.18s' }}>
            Become a beta tester
          </a>
          <a href="#how" className="btn-ghost" style={{ background: 'transparent', color: '#6B6B8A', fontFamily: "'Outfit', sans-serif", fontSize: 16, fontWeight: 400, padding: '16px 28px', border: '1px solid #3A3A52', cursor: 'pointer', textDecoration: 'none', display: 'inline-block', transition: 'color 0.2s, border-color 0.2s' }}>
            See how it works
          </a>
        </div>

      </section>

      {/* Mission */}
      <section style={{ padding: '80px 24px 0' }}>
        <div className="reveal" style={{ maxWidth: 640, margin: '0 auto' }}>
          <span style={{ fontSize: 12, fontWeight: 400, letterSpacing: '0.2em', textTransform: 'uppercase', color: 'var(--accent)', marginBottom: 20, display: 'block' }}>The mission</span>
          <h2 style={{ fontSize: 'clamp(28px, 5vw, 44px)', fontWeight: 600, letterSpacing: '-0.02em', lineHeight: 1.15, color: '#F0F0FF', marginBottom: 24 }}>
            Email shouldn&apos;t require sight.
          </h2>
          <p style={{ fontSize: 18, color: '#6B6B8A', lineHeight: 1.75 }}>
            Every email tool we found was designed for people who can see. Tyto is different — built from the ground up for blind and low-vision users who deserve software that works the way <em style={{ color: '#F0F0FF', fontStyle: 'normal' }}>they</em> do.
          </p>
        </div>
      </section>

      {/* How it works */}
      <section id="how" style={{ padding: '120px 24px' }}>
        <div className="how-grid" style={{ maxWidth: 900, margin: '0 auto', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 80, alignItems: 'center' }}>
          <div className="reveal">
            <span style={{ fontSize: 12, fontWeight: 400, letterSpacing: '0.2em', textTransform: 'uppercase', color: 'var(--accent)', marginBottom: 16, display: 'block' }}>Effortless</span>
            <h2 style={{ fontSize: 'clamp(32px, 5vw, 52px)', fontWeight: 600, letterSpacing: '-0.02em', lineHeight: 1.1, color: '#F0F0FF', marginBottom: 20 }}>Three steps.<br />That&apos;s it.</h2>
            <p style={{ fontSize: 17, color: '#6B6B8A', lineHeight: 1.6, maxWidth: 520 }}>No buttons. No menus. No screen. Just your voice and Tyto — handling everything else.</p>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {[
              { num: '01', label: 'Tap', desc: 'A single tap wakes Tyto. Feel the subtle pulse — it\'s ready when you are.', delay: '0.05s' },
              { num: '02', label: 'Speak', desc: '"Read my latest emails." "Reply to Sarah — tell her I\'ll be there at 3." Tyto understands natural language, not commands.', delay: '0.12s' },
              { num: '03', label: 'Done', desc: 'Tyto reads, replies, sorts, and archives — then confirms what it did. Your inbox, handled. Hands completely free.', delay: '0.19s' },
            ].map(step => (
              <div key={step.num} className="reveal" style={{ display: 'flex', alignItems: 'flex-start', gap: 24, padding: '28px 0', borderTop: '1px solid rgba(255,255,255,0.05)', transitionDelay: step.delay }}>
                <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.12em', color: 'var(--accent)', textShadow: '0 0 12px var(--accent-glow)', minWidth: 28, paddingTop: 3 }}>{step.num}</div>
                <div>
                  <div style={{ fontSize: 22, fontWeight: 600, letterSpacing: '-0.02em', color: '#F0F0FF', marginBottom: 6 }}>{step.label}</div>
                  <div style={{ fontSize: 15, color: '#6B6B8A', lineHeight: 1.55 }}>{step.desc}</div>
                </div>
              </div>
            ))}
            <div style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }} />
          </div>
        </div>
      </section>

      {/* Features */}
      <section id="features" style={{ padding: '80px 24px 120px' }}>
        <div style={{ maxWidth: 900, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 56 }}>
          <div className="reveal" style={{ maxWidth: 600 }}>
            <span style={{ fontSize: 12, fontWeight: 400, letterSpacing: '0.2em', textTransform: 'uppercase', color: 'var(--accent)', marginBottom: 16, display: 'block' }}>Capabilities</span>
            <h2 style={{ fontSize: 'clamp(32px, 5vw, 52px)', fontWeight: 600, letterSpacing: '-0.02em', lineHeight: 1.1, color: '#F0F0FF' }}>Built for the way<br />you actually live.</h2>
          </div>

          <div className="features-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 2 }}>
            {[
              { color: '#00F5FF', title: 'Voice-first design', desc: 'No visual UI. No navigation menus. Every interaction is spoken and heard — designed from the ground up for accessibility.', delay: '0.0s' },
              { color: '#00FF88', title: 'Gmail integration', desc: 'Full read, reply, compose, archive, and label support. Tyto connects securely to your Gmail — no workarounds, no limitations.', delay: '0.08s' },
              { color: '#7B2FFF', title: 'AI-powered intent', desc: 'Say what you mean, not what an app needs to hear. Tyto understands context, infers intent, and asks when it\'s unsure.', delay: '0.14s' },
              { color: '#FFB340', title: 'Hands-free settings', desc: 'Everything is adjustable by voice — reading speed, verbosity, notification style. Tyto adapts to you, not the other way around.', delay: '0.20s' },
            ].map(f => (
              <div key={f.title} className="feat-card reveal" style={{ ['--accent-color' as string]: f.color, background: 'rgba(28,28,40,0.5)', backdropFilter: 'blur(20px)', padding: 36, border: '1px solid rgba(255,255,255,0.05)', transition: 'border-color 0.3s, background 0.3s', position: 'relative', overflow: 'hidden', transitionDelay: f.delay }}>
                <div style={{ width: 8, height: 8, borderRadius: '50%', background: f.color, boxShadow: `0 0 12px ${f.color}`, marginBottom: 24 }} />
                <div style={{ fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em', color: '#F0F0FF', marginBottom: 10 }}>{f.title}</div>
                <div style={{ fontSize: 15, color: '#6B6B8A', lineHeight: 1.6 }}>{f.desc}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Waitlist — secondary, demoted */}
      <section id="waitlist" style={{ padding: '80px 24px 40px' }}>
        <div className="waitlist-card reveal" style={{ maxWidth: 620, margin: '0 auto', background: 'rgba(18,18,26,0.5)', border: '1px solid rgba(255,255,255,0.06)', padding: '40px 48px', textAlign: 'center', position: 'relative' }}>
          <span style={{ fontSize: 12, fontWeight: 400, letterSpacing: '0.2em', textTransform: 'uppercase', color: '#3A3A52', marginBottom: 12, display: 'block' }}>Not ready to test?</span>
          <h3 style={{ fontSize: 22, fontWeight: 600, letterSpacing: '-0.02em', color: '#F0F0FF', marginBottom: 10 }}>Join the waitlist.</h3>
          <p style={{ fontSize: 15, color: '#6B6B8A', marginBottom: 28, lineHeight: 1.5 }}>We&apos;ll let you know when Tyto is publicly available on iOS.</p>
          <WaitlistForm type="waitlist" />
        </div>
      </section>

      {/* Beta Testers */}
      <section id="beta" style={{ padding: '0 24px 120px' }}>
        <div className="reveal" style={{ maxWidth: 620, margin: '0 auto', background: 'rgba(123,47,255,0.06)', backdropFilter: 'blur(24px)', border: '1px solid rgba(123,47,255,0.2)', padding: '64px 56px', textAlign: 'center', position: 'relative', overflow: 'hidden' }}>
          <div style={{ position: 'absolute', top: 0, left: '50%', transform: 'translateX(-50%)', width: '60%', height: 1, background: 'linear-gradient(90deg, transparent, #7B2FFF, transparent)', opacity: 0.6 }} />
          <div style={{ position: 'absolute', top: -120, left: '50%', transform: 'translateX(-50%)', width: 400, height: 300, background: 'radial-gradient(ellipse at center, rgba(123,47,255,0.1) 0%, transparent 70%)', pointerEvents: 'none' }} />
          <span style={{ fontSize: 12, fontWeight: 400, letterSpacing: '0.2em', textTransform: 'uppercase', color: '#7B2FFF', marginBottom: 20, display: 'block' }}>Beta testers</span>
          <h2 style={{ fontSize: 'clamp(28px, 4vw, 40px)', fontWeight: 600, letterSpacing: '-0.02em', lineHeight: 1.1, color: '#F0F0FF', marginBottom: 14 }}>Help shape Tyto.</h2>
          <p style={{ fontSize: 16, color: '#6B6B8A', marginBottom: 40, lineHeight: 1.5 }}>We&apos;re looking for hands-on testers — people who will actually use it and give real feedback. Limited spots.</p>
          <WaitlistForm type="tester" />
        </div>
      </section>

      {/* Footer */}
      <footer style={{ position: 'relative', zIndex: 1, padding: '40px 32px', borderTop: '1px solid rgba(255,255,255,0.04)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16 }}>
        <div style={{ fontSize: 15, fontWeight: 600, color: '#3A3A52', letterSpacing: '-0.01em' }}>
          Tyto <span style={{ color: '#6B6B8A' }}>by Tyto</span>
        </div>
        <div style={{ display: 'flex', gap: 24 }}>
          {['Privacy', 'Accessibility', 'Contact'].map(link => (
            <a key={link} href="#" style={{ fontSize: 13, color: '#3A3A52', textDecoration: 'none', transition: 'color 0.2s' }}>{link}</a>
          ))}
        </div>
      </footer>
    </>
  );
}
