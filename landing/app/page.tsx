'use client';

import { useState, useEffect, useRef, FormEvent } from 'react';

// ── OrbEngine (condensed — 3 states, scales with canvas width) ───────────
const ORB_STATES: Record<string, {
  R: number;
  rotY: number;
  colors: number[][];
  glow: number[] | null;
  surfaceAmp: number;
  amp: (t: number) => number;
}> = {
  idle: {
    R: 90, rotY: 0.0035,
    colors: [[40, 24, 150], [0, 140, 190], [80, 44, 170]],
    glow: null, surfaceAmp: 4,
    amp: (t) => 0.05 + Math.sin(t * 0.008) * 0.04,
  },
  listening: {
    R: 96, rotY: 0.010,
    colors: [[0, 245, 255], [20, 210, 240], [160, 248, 255]],
    glow: [0, 245, 255], surfaceAmp: 22,
    amp: (t) => Math.max(0, Math.min(1,
      Math.pow(Math.abs(Math.sin(t * 0.17 + Math.sin(t * 0.07) * 1.8)), 0.65)
      + Math.sin(t * 0.31 + 1.1) * 0.2
    )),
  },
  speaking: {
    R: 102, rotY: 0.005,
    colors: [[0, 255, 136], [0, 198, 100], [90, 255, 172]],
    glow: [0, 255, 136], surfaceAmp: 26,
    amp: (t) => Math.pow(Math.abs(Math.sin(t * 0.11)) * Math.abs(Math.cos(t * 0.085 + 0.8)), 0.55),
  },
};

interface Particle {
  nx: number; ny: number; nz: number;
  rShell: number;
  phase: number; phaseSlow: number;
  size: number;
  ci: number;
}

class OrbEngine {
  cv: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  particleCount: number;
  xTilt: number;
  t = 0; yAngle = 0; raf: number | null = null;
  state: string = 'speaking';
  _sR = 102; _sRotY = 0.005;
  _sVoice = 0; _simAmp = 0; _simTgt = 0; _simNxt = 0;
  _particles: Particle[];

  constructor(canvas: HTMLCanvasElement, options: { particleCount?: number; xTilt?: number } = {}) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.particleCount = options.particleCount ?? 220;
    this.xTilt = options.xTilt ?? 0.18;
    this._particles = this._buildParticles();
  }

  setState(s: string) {
    if (ORB_STATES[s]) { this.state = s; this._simAmp = 0; this._simTgt = 0; }
  }
  start() { if (this.raf) this.stop(); this.raf = requestAnimationFrame(() => this._loop()); }
  stop() { if (this.raf) { cancelAnimationFrame(this.raf); this.raf = null; } }

  drawOnce() { this._draw(); }

  _buildParticles(): Particle[] {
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
        size: 1.1 + Math.random() * 0.9,
        ci: Math.floor(Math.random() * 3),
      };
    });
  }

  _simVoice(cfg: typeof ORB_STATES[string]) {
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

  _loop() { this._draw(); this.raf = requestAnimationFrame(() => this._loop()); }

  _draw() {
    const { ctx, cv } = this;
    const W = cv.width, H = cv.height;
    const cx = W * 0.5, cy = H * 0.5;
    const FL = 300;
    this.t++;
    const t = this.t;
    const cfg = ORB_STATES[this.state];
    this._sR += (cfg.R - this._sR) * 0.035;
    this._sRotY += (cfg.rotY - this._sRotY) * 0.040;
    const rawV = this._simVoice(cfg);
    this._sVoice += (rawV - this._sVoice) * 0.10;
    const vA = this._sVoice;
    const R = this._sR * (W / 280);
    this.yAngle += this._sRotY * (1 + vA * 2.2);
    const cosY = Math.cos(this.yAngle), sinY = Math.sin(this.yAngle);
    const cosX = Math.cos(this.xTilt), sinX = Math.sin(this.xTilt);

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = `rgba(10,10,15,0.14)`;
    ctx.fillRect(0, 0, W, H);

    const proj = this._particles.map((p) => {
      const { nx, ny, nz } = p;
      const wave = cfg.amp(t) * cfg.surfaceAmp
        * Math.sin(nx * 2.8 + ny * 3.2 + t * 0.10 + p.phase)
        * Math.sin(nz * 2.2 + t * 0.07 + p.phaseSlow);
      const rr = p.rShell * R + wave * (W / 280);
      const x = nx * rr, y = ny * rr, z = nz * rr;
      const x1 = x * cosY + z * sinY, z1 = -x * sinY + z * cosY;
      const y2 = y * cosX - z1 * sinX, z2 = y * sinX + z1 * cosX;
      const sc = FL / (FL + z2 + R);
      const sx = cx + x1 * sc, sy = cy + y2 * sc;
      const depth = Math.max(0, Math.min(1, (z2 + R) / (2 * R)));
      const alpha = Math.min(1, Math.pow(depth, 1.6) * 0.88 + 0.04);
      const sz = Math.max(0.3, p.size * (W / 280) * (0.5 + depth * 0.7) * sc);
      const [cr, cg, cb] = cfg.colors[p.ci];
      return { sx, sy, sz, alpha, z: z2, cr, cg, cb };
    });
    proj.sort((a, b) => a.z - b.z);
    for (const p of proj) {
      if (p.alpha < 0.02) continue;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, p.sz, 0, Math.PI * 2);
      ctx.fillStyle = `rgb(${p.cr},${p.cg},${p.cb})`;
      ctx.globalAlpha = p.alpha;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }
}

// ── OrbCanvas component ───────────────────────────────────────────────────
function OrbCanvas() {
  const cvRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = cvRef.current;
    if (!cv) return;

    const sizeCanvas = () => {
      const dpr = window.devicePixelRatio || 1;
      const cssW = cv.offsetWidth;
      const cssH = cv.offsetHeight;
      cv.width = Math.max(1, Math.round(cssW * dpr));
      cv.height = Math.max(1, Math.round(cssH * dpr));
    };

    sizeCanvas();
    const eng = new OrbEngine(cv, { particleCount: 220, xTilt: 0.18 });
    eng.setState('speaking');

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let cycleTimer: ReturnType<typeof setTimeout> | null = null;
    if (reduceMotion) {
      eng.drawOnce();
    } else {
      eng.start();
      const cycle = ['speaking', 'listening', 'speaking', 'idle'];
      const delays = [5500, 4500, 5000, 3000];
      let cycleIdx = 0;
      const tick = () => {
        cycleIdx = (cycleIdx + 1) % cycle.length;
        eng.setState(cycle[cycleIdx]);
        cycleTimer = setTimeout(tick, delays[cycleIdx]);
      };
      cycleTimer = setTimeout(tick, 5500);
    }

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const onResize = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(sizeCanvas, 100);
    };
    window.addEventListener('resize', onResize);

    return () => {
      eng.stop();
      if (cycleTimer) clearTimeout(cycleTimer);
      if (resizeTimer) clearTimeout(resizeTimer);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  return (
    <div className="orb-wrap" role="img" aria-label="Animated voice orb">
      <canvas id="orb-canvas" ref={cvRef} aria-hidden="true" />
    </div>
  );
}

// ── WaitlistForm component ────────────────────────────────────────────────
function WaitlistForm() {
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<'idle' | 'loading' | 'done' | 'confirmed' | 'error'>('idle');
  const [invalid, setInvalid] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);

  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  // Detect magic-link implicit flow: Supabase appends #access_token=… to the
  // redirect URL. The server-side route.ts never sees the hash, so we catch it
  // here on the client and flip to the confirmed state.
  useEffect(() => {
    const hash = window.location.hash;
    if (hash.includes('access_token=')) {
      setStatus('confirmed');
      // Remove the token from the URL bar without a page reload
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const val = email.trim();
    if (!val || !EMAIL_RE.test(val)) {
      setInvalid(true);
      inputRef.current?.focus();
      return;
    }
    setStatus('loading');
    setErrorMsg('');
    try {
      const res = await fetch('/api/waitlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: val }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Something went wrong.');
      setStatus('done');
    } catch (err: unknown) {
      setStatus('error');
      setErrorMsg(err instanceof Error ? err.message : 'Something went wrong.');
    }
  }

  function handleInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    setEmail(e.target.value);
    if (invalid) setInvalid(false);
    if (status === 'error') { setStatus('idle'); setErrorMsg(''); }
  }

  // Move focus to confirmation when it renders (screen-reader friendly)
  useEffect(() => {
    if (status === 'done' || status === 'confirmed') confirmRef.current?.focus();
  }, [status]);

  if (status === 'confirmed') {
    return (
      <div
        ref={confirmRef}
        className="confirm"
        id="confirm"
        role="status"
        aria-live="polite"
        tabIndex={-1}
      >
        Your spot is confirmed. We&apos;ll reach out when Tyto launches.
      </div>
    );
  }

  if (status === 'done') {
    return (
      <div
        ref={confirmRef}
        className="confirm"
        id="confirm"
        role="status"
        aria-live="polite"
        tabIndex={-1}
      >
        Check your inbox — tap the link to confirm your spot.
      </div>
    );
  }

  return (
    <form
      className="form-area"
      id="waitlist-form"
      onSubmit={handleSubmit}
      noValidate
      aria-label="Join the waitlist"
    >
      <label htmlFor="email" className="sr-only">Email address</label>
      <input
        ref={inputRef}
        type="email"
        id="email"
        name="email"
        className="email-input"
        placeholder="your@email.com"
        autoComplete="email"
        inputMode="email"
        required
        aria-required="true"
        aria-label="Email address"
        aria-invalid={invalid || undefined}
        value={email}
        onChange={handleInputChange}
        disabled={status === 'loading'}
      />
      <button
        type="submit"
        className="submit-btn"
        aria-label="Join the waitlist"
        disabled={status === 'loading'}
      >
        {status === 'loading' ? '…' : 'Join the waitlist'}
      </button>
      <p className="microcopy" id="form-help">
        Be the first to know when Tyto launches. No spam, one email when it&apos;s live.
      </p>
      {status === 'error' && (
        <p className="form-error" role="alert">{errorMsg}</p>
      )}
    </form>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────
export default function Home() {
  return (
    <>
      <a href="/" className="wordmark" aria-label="Tyto — home">
        T<span className="y">y</span>to
      </a>

      <main>
        <OrbCanvas />

        <div className="text-block">
          <h1>Email by voice.<br />Built for blind and VI users.</h1>
          <p className="sub">
            No interface to navigate. Tap, speak, done. Tyto launches in the App Store soon.
          </p>
        </div>

        <WaitlistForm />
      </main>

      <footer>
        Made by Emmanuel. Questions?{' '}
        <a href="mailto:emmanuel.maclaren.yansouni@gmail.com">
          emmanuel.maclaren.yansouni@gmail.com
        </a>
      </footer>
    </>
  );
}
