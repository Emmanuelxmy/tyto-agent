// Made by scripts/site-dust.mjs from src/ui/dust. Don't edit by hand.
(() => {
// The physics behind the dust circle: two strings stretched along its rim,
// plucked by voices and taps. Light grains ride the quick string and heavy
// grains the slow one, so a ripple leaves the big grains trailing behind.
const STEP = 1 / 120;
const LIMIT = 1.5;
const LIGHT = { tension: 460, pull: 42, drag: 5.5 };
const HEAVY = { tension: 200, pull: 16, drag: 4 };
class Waves {
    constructor(size) {
        this.size = size;
        this.left = 0;
        this.light = new Float32Array(size);
        this.heavy = new Float32Array(size);
        this.lightV = new Float32Array(size);
        this.heavyV = new Float32Array(size);
        this.force = new Float32Array(size);
    }
    // A sudden knock at `at` (0 = left edge, 1 = right edge): a tap or a word.
    push(at, strength, width = 0.07) {
        this.spread(at, width, (i, w) => {
            this.lightV[i] += strength * 5 * w;
            this.heavyV[i] += strength * 3 * w;
        });
    }
    // A steady lift for the coming frame, such as a voice that's still talking.
    lift(at, strength, width = 0.07) {
        this.spread(at, width, (i, w) => { this.force[i] += strength * 30 * w; });
    }
    step(dt) {
        // After a pause (app in the background) carry on rather than catch up.
        this.left += Math.min(dt, 0.1);
        while (this.left >= STEP) {
            this.left -= STEP;
            this.advance(this.light, this.lightV, LIGHT, 1);
            this.advance(this.heavy, this.heavyV, HEAVY, 0.5);
        }
        this.force.fill(0);
    }
    spread(at, width, apply) {
        for (let i = 0; i < this.size; i++) {
            const d = (i / (this.size - 1) - at) / width;
            apply(i, Math.exp(-d * d));
        }
    }
    advance(h, v, { tension, pull, drag }, share) {
        const last = this.size - 1;
        for (let i = 0; i <= last; i++) {
            const bend = h[Math.max(0, i - 1)] + h[Math.min(last, i + 1)] - 2 * h[i];
            v[i] += (bend * tension * 0.25 - h[i] * pull - v[i] * drag + this.force[i] * share) * STEP;
        }
        for (let i = 0; i <= last; i++) {
            const next = h[i] + v[i] * STEP;
            h[i] = Math.max(-LIMIT, Math.min(LIMIT, next));
            if (Math.abs(next) > LIMIT)
                v[i] = 0;
        }
    }
}

// The graphite send, as motion over time. No drawing here: the renderer reads
// a frame and moves grains and ink to match, and the tests read it directly.
//
// Lengths are in screen widths. Times are seconds. The curves are physical
// rather than "eased":
//   - grains arrive like a critically damped spring (no wobble, no snap);
//   - the bead rises on a slightly underdamped spring, so it has weight;
//   - the neck stretches and thins to keep its volume, then pinches off like
//     a capillary thread, r ∝ (t_break − t)^(2/3), fastest at the very end;
//   - a failed send falls back under something like gravity and lands.
// Nothing here decides an outcome. begin/accept/fail are called only from the
// send signal's authoritative events.
const BEAD_R = 0.06; // 12% of the screen's width, across
const REST = { stage: 'rest', gather: 0, lift: -0.8 * BEAD_R, neck: 1, snap: 0, core: 0, ink: 0, drain: 0 };
const clamp01 = (x) => Math.max(0, Math.min(1, x));
// Critically damped approach to 1 with time constant tau.
function settle(t, tau) {
    if (t <= 0)
        return 0;
    const x = t / tau;
    return 1 - Math.exp(-x) * (1 + x);
}
// Underdamped spring approach to 1: overshoots a little, then rests.
function spring(t, omega, zeta) {
    if (t <= 0)
        return 0;
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * omega * t) * (Math.cos(wd * t) + (zeta / Math.sqrt(1 - zeta * zeta)) * Math.sin(wd * t));
}
// Capillary pinch-off: thickness of the thread `t` seconds before it breaks.
function pinch(t, breakAt) {
    if (t >= breakAt)
        return 0;
    if (t <= 0)
        return 1;
    return Math.pow(1 - t / breakAt, 2 / 3);
}
const MOUND_LIFT = -0.8 * BEAD_R;
const BEAD_LIFT = 1.9 * BEAD_R;
const BREAK_S = 0.07; // neck snaps 70 ms after acceptance
const INK_FROM_S = 0.14; // black field starts growing
const INK_DONE_S = 0.42; // and is complete
const RISE_SPEED = 0.9; // screen widths per second, lifting off
const FALL_G = 3.2; // screen widths per second², a failed send
const DRAIN_S = 0.55;
class SendMotion {
    constructor() {
        this.stage = 'rest';
        this.since = 0;
        this.from = REST;
        this.last = REST;
        this.landed = false;
        this.broke = false;
        this.cues = [];
    }
    get active() {
        return this.stage !== 'rest';
    }
    // Still changing on screen (needs frames).
    get moving() {
        return this.stage !== 'rest' && this.stage !== 'receipt';
    }
    get current() {
        return this.stage;
    }
    begin(now) {
        if (this.stage === 'building')
            return;
        this.enter('building', now);
    }
    // Gmail accepted. From wherever the build-up got to: a fast answer skips
    // the rest of the build-up rather than playing it out first.
    accept(now) {
        if (this.stage !== 'building') {
            // No build-up seen (e.g. first frame after resume): start from a mound.
            this.from = { ...REST, gather: 0.6, lift: 0, core: 0.5 * BEAD_R };
            this.stage = 'released';
            this.since = now;
            this.broke = false;
            return;
        }
        this.enter('released', now);
        this.broke = false;
    }
    // Not sent, or can't tell: the bead sinks back, still attached.
    fail(now) {
        if (this.stage === 'rest' || this.stage === 'settling')
            return;
        this.enter('settling', now);
        this.landed = false;
    }
    // The receipt has been acknowledged: the black drains back into the
    // horizon it came from.
    clear(now) {
        if (this.stage !== 'receipt' && this.stage !== 'released')
            return;
        this.enter('clearing', now);
    }
    reset() {
        this.stage = 'rest';
        this.from = REST;
        this.last = REST;
        this.cues = [];
    }
    // Cues raised since the last call ('break' dents the horizon, 'land' lets a
    // settled bead touch down). Each fires once per send.
    takeCues() {
        const out = this.cues;
        this.cues = [];
        return out;
    }
    frame(now) {
        const t = Math.max(0, now - this.since);
        const f = this.from;
        let next;
        switch (this.stage) {
            case 'rest':
                next = REST;
                break;
            case 'building': {
                const gather = f.gather + (1 - f.gather) * settle(t, 0.06);
                const rise = spring(t - 0.06, 13, 0.72);
                const lift = f.lift + (BEAD_LIFT - f.lift) * rise;
                next = { stage: 'building', gather, lift, neck: 1, snap: 0, core: BEAD_R * 0.78 * settle(t, 0.09), ink: 0, drain: 0 };
                break;
            }
            case 'released': {
                if (!this.broke && t >= BREAK_S) {
                    this.broke = true;
                    this.cues.push('break');
                }
                const lift = f.lift + RISE_SPEED * t - 0.5 * RISE_SPEED * t * t;
                const inkT = t - INK_FROM_S;
                const ink = inkT <= 0 ? 0 : t >= INK_DONE_S ? 1 : Math.min(1, settle(inkT, 0.05) / settle(INK_DONE_S - INK_FROM_S, 0.05));
                // Bead grains stay with the bead until the black has covered them,
                // then fall back to refill the horizon.
                const gather = t < 0.18 ? Math.max(f.gather, 0.85) : Math.max(f.gather, 0.85) * Math.exp(-(t - 0.18) / 0.12);
                next = {
                    stage: 'released',
                    gather,
                    lift,
                    neck: pinch(t, BREAK_S) * f.neck,
                    snap: clamp01((t - BREAK_S) / 0.1),
                    core: Math.max(f.core, BEAD_R * 0.6),
                    ink,
                    drain: 0,
                };
                if (t >= INK_DONE_S)
                    this.stage = 'receipt';
                break;
            }
            case 'receipt':
                next = { ...this.last, stage: 'receipt', gather: 0, neck: 0, snap: 1, ink: 1 };
                break;
            case 'settling': {
                const lift = Math.max(MOUND_LIFT, f.lift - 0.5 * FALL_G * t * t);
                const down = lift <= MOUND_LIFT;
                const fallTime = Math.sqrt((2 * Math.max(0, f.lift - MOUND_LIFT)) / FALL_G);
                if (down && !this.landed) {
                    this.landed = true;
                    this.cues.push('land');
                }
                const after = Math.max(0, t - fallTime);
                const gather = f.gather * Math.exp(-after / 0.22);
                next = {
                    stage: 'settling',
                    gather,
                    lift,
                    neck: 1,
                    snap: 0,
                    core: f.core * clamp01(1 - after / 0.15) * clamp01((lift - MOUND_LIFT) / (BEAD_LIFT - MOUND_LIFT) + 0.3),
                    ink: 0,
                    drain: 0,
                };
                if (gather < 0.01 && after > 0.1)
                    this.stage = 'rest';
                break;
            }
            case 'clearing': {
                const p = clamp01(t / DRAIN_S);
                next = { ...REST, stage: 'clearing', ink: 1, drain: p * p, snap: 1, neck: 0 };
                if (p >= 1)
                    this.stage = 'rest';
                break;
            }
        }
        this.last = next;
        return next;
    }
    enter(stage, now) {
        this.from = this.stage === 'rest' ? REST : this.frame(now);
        this.stage = stage;
        this.since = now;
    }
}



const SAMPLES = 40;
const GRAINS = 45000;
const VERTEX = `
precision highp float;
attribute vec3 grain;   // (turn, height, 0) on the sphere, (angle, offset, -2) on the rim, (x, y, -3) in the air
attribute vec4 seed;
uniform vec2 view;      // half width, half height, in screen widths
uniform float rim;      // height of the circle's top
uniform float radius;
uniform float time;
uniform float pixel;    // pixels per point
uniform float stir;
uniform float light[${SAMPLES}];
uniform float heavy[${SAMPLES}];
uniform vec4 motion;    // the send: gather, lift, neck, snap
varying float shade;

float wave(float x) {
  float at = clamp((x / view.x) * 0.5 + 0.5, 0.0, 1.0) * float(${SAMPLES - 1});
  int i = int(min(floor(at), float(${SAMPLES - 2})));
  float f = smoothstep(0.0, 1.0, at - float(i));
  float quick = mix(light[i], light[i + 1], f);
  float slow = mix(heavy[i], heavy[i + 1], f);
  return mix(quick, slow, seed.w);
}

void main() {
  vec2 center = vec2(0.0, rim - radius);
  vec2 at;
  float size = mix(0.65, 1.75, seed.y * seed.y * seed.y);
  float far = 1.0;

  if (grain.z < -2.5) {
    // Loose dust hanging in the air above the circle.
    at = vec2(grain.x * view.x * 1.1, rim + grain.y * grain.y * 0.75);
    at.x += sin(time * (0.05 + seed.x * 0.08) + seed.z * 40.0) * 0.05;
    at.y += sin(time * (0.07 + seed.w * 0.09) + seed.x * 40.0) * 0.04;
    at.y += wave(at.x) * 0.16 * (1.0 - grain.y);
    shade = mix(0.65, 0.12, grain.y) * (0.4 + seed.y);
  } else {
    vec2 out2;
    float r;
    float share;
    if (grain.z < -1.5) {
      // The rim itself, thrown furthest when the circle ripples.
      float a = grain.x + sin(time * 0.1 + seed.z * 30.0) * 0.01;
      out2 = vec2(sin(a), cos(a));
      r = 1.0 + grain.y;
      share = mix(0.04, 1.0, seed.x * sqrt(seed.x));
      shade = mix(0.95, 0.55, seed.x) * smoothstep(0.2, 0.0, abs(grain.y));
    } else {
      // Turning: a grain that leaves at one side comes back round the other.
      // It comes back just past the screen's edge, so none are drawn unseen.
      float ring = sqrt(1.0 - grain.y * grain.y);
      float widest = asin(min(1.0, 0.7 / max(ring, 0.001)));
      float turn = (fract((grain.x + time * 0.006) * 0.5 + 0.5) * 2.0 - 1.0) * widest;
      vec3 p = vec3(sin(turn) * ring, grain.y, cos(turn) * ring);
      r = length(p.xy);
      out2 = p.xy / max(r, 0.0001);
      share = mix(0.1, 0.75, seed.x) * smoothstep(0.55, 1.0, r);
      // Dark at the edge, dissolving to clean white further in.
      shade = r * r * r * r * mix(0.3, 1.0, seed.z) * smoothstep(0.4, 0.68, p.y);
      far = mix(0.9, 1.25, p.z);
    }
    float h = wave(out2.x * radius);
    float reach = h * share;
    // Grains in a moving patch swirl a little instead of moving as one sheet.
    vec2 swirl = vec2(sin(time * 2.1 + seed.z * 60.0), cos(time * 1.7 + seed.x * 60.0));
    at = center + out2 * (radius * r + reach * 0.34) + swirl * (0.0012 + abs(reach) * 0.013 + stir * 0.004 * seed.x);
    // Thin out the top of a wave, as if the dust were spread over more air.
    shade *= 1.0 - 0.4 * clamp(reach, 0.0, 1.0);
    // Uneven, smudged patches, like graphite rubbed on paper.
    shade *= 0.88 + 0.14 * sin(at.x * 17.0 + sin(at.y * 23.0) * 1.6) * sin(at.y * 29.0 + at.x * 9.0 + 1.0);
  }

  // The send. Grains near the middle of the horizon slide along it towards
  // the centre, then rise into a bead; a few stay behind as the bridge. Only
  // grains already visible take part, so nothing appears from nowhere.
  if (motion.x > 0.0 && grain.z > -2.5 && shade > 0.15) {
    float near = exp(-pow(at.x / 0.26, 2.0));
    float delay = seed.w * 0.45;
    float g = smoothstep(delay, delay + 0.55, motion.x) * step(seed.z, 0.6) * near;
    if (g > 0.001) {
      vec2 bead = vec2(0.0, rim + motion.y);
      float ang = fract(seed.x * 7.31 + seed.z * 3.7) * 6.2831853;
      float rr = ${BEAD_R.toFixed(4)} * sqrt(fract(seed.x * 3.13 + seed.w * 5.71));
      vec2 inBead = bead + vec2(cos(ang), sin(ang)) * rr;
      // While it is still a mound, it sits on the surface.
      inBead.y = max(inBead.y, rim - 0.004);
      vec2 target = inBead;
      if (seed.y < 0.22) {
        float s = fract(seed.x * 13.7 + seed.y * 5.1);
        float foot = rim;
        float top = bead.y - ${(BEAD_R * 0.8).toFixed(4)};
        float len = max(top - foot, 0.0);
        // Stretching thins the bridge (it keeps its volume); it is
        // narrowest half-way, like a liquid neck.
        float w = ${(BEAD_R * 0.55).toFixed(4)} * sqrt(${(BEAD_R * 0.6).toFixed(4)} / max(len, ${(BEAD_R * 0.6).toFixed(4)}));
        float shape = 0.28 + 0.72 * pow(2.0 * s - 1.0, 2.0);
        vec2 onBridge = vec2((seed.w * 2.0 - 1.0) * w * shape * max(motion.z, 0.06), foot + s * len);
        // After the break, the upper half joins the bead, the lower half
        // falls back into the horizon.
        vec2 side = s > 0.5 ? inBead : vec2(onBridge.x * 3.0, rim - 0.003);
        target = mix(onBridge, side, motion.w);
      }
      float slide = smoothstep(0.0, 0.5, g);
      vec2 along = vec2(at.x * (1.0 - slide * 0.85), mix(at.y, rim, slide));
      at = mix(along, target, smoothstep(0.35, 1.0, g));
      // Gathered graphite is dense.
      shade = max(shade, 0.9 * g);
    }
  }

  gl_Position = vec4(at / view, 0.0, shade < 0.02 ? 0.0 : 1.0);
  if (shade < 0.02) gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
  gl_PointSize = max(1.0, size * far * pixel);
}`;
const FRAGMENT = `
precision mediump float;
varying float shade;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float edge = 1.0 - smoothstep(0.3, 0.5, length(d));
  gl_FragColor = vec4(vec3(0.05), min(1.0, shade * 1.25) * edge);
}`;
// The solid part of the send: the bead's dense centre, and the black upper
// field it becomes. Drawn under the grains, in the same context, from four
// corners rather than another particle buffer.
const INK_VERTEX = `
precision highp float;
attribute vec2 corner;
uniform vec2 view;
varying vec2 p;
void main() {
  p = corner * view;
  gl_Position = vec4(corner, 0.0, 1.0);
}`;
const INK_FRAGMENT = `
precision highp float;
uniform float rim;
uniform float radius;
uniform vec3 bead;   // x, y, core radius
uniform vec3 field;  // x, y, radius of the black field
varying vec2 p;
void main() {
  vec2 c = vec2(0.0, rim - radius);
  float aa = 0.0022;
  // Outside the circle of dust: the upper field.
  float above = smoothstep(radius - aa, radius + aa, length(p - c));
  float core = 1.0 - smoothstep(bead.z - aa, bead.z + aa, length(p - bead.xy));
  float spread = 1.0 - smoothstep(field.z - aa, field.z + aa, length(p - field.xy));
  float a = above * max(core, spread);
  if (a < 0.003) discard;
  gl_FragColor = vec4(0.0667, 0.0667, 0.0745, a);
}`;
// Repeatable pseudo-random numbers, so the dust looks the same every launch.
function randomizer(seed) {
    return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function makeGrains(count) {
    const random = randomizer(7);
    const data = new Float32Array(count * 7);
    for (let i = 0; i < count; i++) {
        const kind = random();
        let x, y, z;
        if (kind < 0.4) {
            const away = -Math.log(1 - random() * 0.999);
            x = (random() - 0.5) * 1.36;
            y = random() < 0.84 ? -away * 0.022 : away * 0.009;
            z = -2;
        }
        else if (kind < 0.42) {
            x = random() * 2 - 1;
            y = random();
            z = -3;
        }
        else {
            // Evenly over the top of the sphere; the rest is below the screen.
            x = random() * 2 - 1;
            y = 1 - Math.pow(random(), 1.7) * 0.6;
            z = 0;
        }
        data.set([x, y, z, random(), random(), random(), random()], i * 7);
    }
    return data;
}
function compile(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        throw new Error(gl.getShaderInfoLog(shader) ?? 'shader');
    return shader;
}
class DustRenderer {
    constructor(gl, horizon, scale) {
        this.gl = gl;
        this.horizon = horizon;
        this.scale = scale;
        this.waves = new Waves(SAMPLES);
        this.send = new SendMotion();
        this.sendClock = 0;
        this.sendFrame = null;
        this.fieldCentre = [0, 0];
        this.ink = null;
        this.grainAttribs = [];
        this.time = 0;
        this.loud = 0;
        this.talk = 0; // 1 as Tyto starts a word, fading until the next
        this.stir = 0;
        this.uniforms = {};
        this.horizonTarget = horizon;
        const program = gl.createProgram();
        gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
        gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS))
            throw new Error(gl.getProgramInfoLog(program) ?? 'link');
        gl.useProgram(program);
        this.program = program;
        for (const name of ['view', 'rim', 'radius', 'time', 'pixel', 'stir', 'light', 'heavy', 'motion']) {
            this.uniforms[name] = gl.getUniformLocation(program, name);
        }
        this.grainBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.grainBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, makeGrains(GRAINS), gl.STATIC_DRAW);
        this.grainAttribs = [
            { at: gl.getAttribLocation(program, 'grain'), size: 3, offset: 0 },
            { at: gl.getAttribLocation(program, 'seed'), size: 4, offset: 12 },
        ];
        this.bindGrains();
        // The ink is a nicety: if it can't compile, grains alone still send.
        try {
            this.ink = this.makeInk();
        }
        catch (e) {
            console.warn('[dust] ink', e);
            this.ink = null;
        }
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.clearColor(1, 1, 1, 1);
    }
    // Still settling after a voice, a tap or a send.
    get moving() {
        return this.stir > 0.02 || this.talk > 0.02 || this.send.moving || Math.abs(this.horizonTarget - this.horizon) > 0.0005;
    }
    // Where the top of the circle sits, 0–1 down the screen. Text can push it.
    setHorizon(horizon) {
        this.horizonTarget = horizon;
    }
    // The send, from the signal's events only.
    sendBegin() { this.send.begin(this.sendClock); }
    sendAccept() { this.send.accept(this.sendClock); }
    sendFail() { this.send.fail(this.sendClock); }
    sendClear() { this.send.clear(this.sendClock); }
    sendReset() { this.send.reset(); this.sendFrame = null; }
    get sendStage() { return this.send.current; }
    makeInk() {
        const { gl } = this;
        const program = gl.createProgram();
        gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, INK_VERTEX));
        gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, INK_FRAGMENT));
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS))
            throw new Error(gl.getProgramInfoLog(program) ?? 'link ink');
        const buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        const u = {};
        for (const name of ['view', 'rim', 'radius', 'bead', 'field'])
            u[name] = gl.getUniformLocation(program, name);
        return { program, buffer, corner: gl.getAttribLocation(program, 'corner'), u };
    }
    bindGrains() {
        const { gl } = this;
        gl.useProgram(this.program);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.grainBuffer);
        for (const a of this.grainAttribs) {
            gl.enableVertexAttribArray(a.at);
            gl.vertexAttribPointer(a.at, a.size, gl.FLOAT, false, 28, a.offset);
        }
    }
    // A finger landed at `at` (0–1 across the screen).
    tap(at) {
        this.waves.push(at, 1.1);
        this.stir = 1;
    }
    // Tyto started a word.
    word() {
        this.talk = 0.75 + Math.random() * 0.25;
    }
    frame(dt, { phase, level, calm }, grains = GRAINS) {
        this.time += Math.min(dt, 0.1);
        // Real time, not capped: after a stall the send catches up rather than
        // lagging behind what Gmail already said.
        this.sendClock += dt;
        // The horizon settles where the text needs it, like a surface finding
        // its level, rather than jumping with each new sentence.
        this.horizon += (this.horizonTarget - this.horizon) * (1 - Math.exp(-Math.min(dt, 0.1) * 9));
        if (calm && this.send.active)
            this.sendReset();
        this.sendFrame = this.send.active ? this.send.frame(this.sendClock) : null;
        for (const cue of this.send.takeCues()) {
            // The bridge breaks: the surface it let go of dips, then rebounds as
            // one ripple running out to both edges.
            if (cue === 'break')
                this.waves.push(0.5, -0.85, 0.045);
            // A bead that didn't make it lands back, more softly.
            else
                this.waves.push(0.5, -0.3, 0.06);
        }
        const sending = !!this.sendFrame;
        this.loud += (level - this.loud) * Math.min(1, dt * 14);
        this.stir += ((phase === 'idle' ? 0 : this.loud) - this.stir) * Math.min(1, dt * 1.2);
        this.talk *= Math.exp(-dt * 3.2);
        const t = this.time;
        if (!calm) {
            if (phase === 'listening') {
                // Peaks that wander along the rim, as tall as the voice is loud.
                this.waves.lift(0.34 + Math.sin(t * 0.9) * 0.14, this.loud * 1.8 + 0.03, 0.055);
                this.waves.lift(0.68 + Math.sin(t * 0.7 + 2) * 0.14, this.loud * (1.7 + 0.5 * Math.sin(t * 5)), 0.06);
            }
            else if (phase === 'thinking' && !sending) {
                this.waves.lift(0.5 + Math.sin(t * 2.6) * 0.42, 1.5, 0.05);
            }
            else {
                this.waves.lift(0.5 + Math.sin(t * 0.35) * 0.3, 0.07 + 0.05 * Math.sin(t * 1.1), 0.16);
                this.waves.lift(0.5 + Math.sin(t * 0.8) * 0.2, this.talk * 2.1, 0.07);
                this.waves.lift(0.5 - Math.sin(t * 0.6 + 1) * 0.32, this.talk * 1.2, 0.05);
            }
        }
        this.waves.step(dt);
        this.draw(calm, grains);
    }
    draw(calm, grains) {
        const { gl, uniforms } = this;
        const w = gl.drawingBufferWidth;
        const h = gl.drawingBufferHeight;
        const halfHeight = h / w / 2;
        const rim = halfHeight * (1 - 2 * this.horizon);
        gl.viewport(0, 0, w, h);
        gl.clear(gl.COLOR_BUFFER_BIT);
        const f = this.sendFrame;
        if (f && this.ink && (f.core > 0.0005 || f.ink > 0)) {
            this.drawInk(f, rim, halfHeight);
            this.bindGrains();
        }
        gl.uniform2f(uniforms.view, 0.5, halfHeight);
        gl.uniform1f(uniforms.rim, rim);
        gl.uniform1f(uniforms.radius, 0.86);
        gl.uniform4f(uniforms.motion, f ? f.gather : 0, f ? f.lift : 0, f ? f.neck : 1, f ? f.snap : 0);
        gl.uniform1f(uniforms.time, calm ? this.time * 0.3 : this.time);
        gl.uniform1f(uniforms.pixel, this.scale);
        gl.uniform1f(uniforms.stir, this.stir);
        gl.uniform1fv(uniforms.light, this.waves.light);
        gl.uniform1fv(uniforms.heavy, this.waves.heavy);
        gl.drawArrays(gl.POINTS, 0, grains);
    }
    drawInk(f, rim, halfHeight) {
        const { gl } = this;
        const ink = this.ink;
        const beadY = rim + f.lift;
        // The field grows from wherever the bead is; once grown it stays put.
        if (f.stage === 'released')
            this.fieldCentre = [0, beadY];
        let [cx, cy] = this.fieldCentre;
        let fieldR;
        if (f.stage === 'clearing') {
            // Drains back into the middle of the horizon, slowly at first.
            cx = 0;
            cy = rim;
            fieldR = farthestCorner(cx, cy, halfHeight) * 1.05 * (1 - f.drain);
        }
        else {
            fieldR = f.core + (farthestCorner(cx, cy, halfHeight) * 1.05 - f.core) * f.ink;
            if (f.ink <= 0)
                fieldR = 0;
        }
        gl.useProgram(ink.program);
        gl.bindBuffer(gl.ARRAY_BUFFER, ink.buffer);
        for (const a of this.grainAttribs)
            if (a.at !== ink.corner)
                gl.disableVertexAttribArray(a.at);
        gl.enableVertexAttribArray(ink.corner);
        gl.vertexAttribPointer(ink.corner, 2, gl.FLOAT, false, 8, 0);
        gl.uniform2f(ink.u.view, 0.5, halfHeight);
        gl.uniform1f(ink.u.rim, rim);
        gl.uniform1f(ink.u.radius, 0.86);
        gl.uniform3f(ink.u.bead, 0, beadY, f.stage === 'clearing' || f.stage === 'receipt' ? 0 : f.core);
        gl.uniform3f(ink.u.field, cx, cy, fieldR);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
}
function farthestCorner(x, y, halfHeight) {
    return Math.hypot(0.5 + Math.abs(x), halfHeight + Math.abs(y));
}

window.TytoDust = { DustRenderer, GRAINS };
})();
