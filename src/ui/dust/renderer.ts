import { Waves } from './waves';

// Draws a big sphere of graphite dust on white. The grains are real points in
// 3D: the sphere turns slowly, its edge is densest because that's where you
// look along the surface, and the rim moves with the waves in waves.ts.
// Plain WebGL 1, so the same code runs in expo-gl and in a browser.

export type DustPhase = 'idle' | 'listening' | 'thinking' | 'speaking';

export interface DustInput {
  phase: DustPhase;
  level: number; // 0–1, microphone level
  calm: boolean; // Reduce Motion: keep the dust, drop the travel
}

const SAMPLES = 40;
export const GRAINS = 45000;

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

// Repeatable pseudo-random numbers, so the dust looks the same every launch.
function randomizer(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeGrains(count: number): Float32Array {
  const random = randomizer(7);
  const data = new Float32Array(count * 7);
  for (let i = 0; i < count; i++) {
    const kind = random();
    let x: number, y: number, z: number;
    if (kind < 0.4) {
      const away = -Math.log(1 - random() * 0.999);
      x = (random() - 0.5) * 1.36;
      y = random() < 0.84 ? -away * 0.022 : away * 0.009;
      z = -2;
    } else if (kind < 0.42) {
      x = random() * 2 - 1;
      y = random();
      z = -3;
    } else {
      // Evenly over the top of the sphere; the rest is below the screen.
      x = random() * 2 - 1;
      y = 1 - Math.pow(random(), 1.7) * 0.6;
      z = 0;
    }
    data.set([x, y, z, random(), random(), random(), random()], i * 7);
  }
  return data;
}

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader');
  return shader;
}

export class DustRenderer {
  private waves = new Waves(SAMPLES);
  private time = 0;
  private loud = 0;
  private talk = 0; // 1 as Tyto starts a word, fading until the next
  private stir = 0;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};

  // `horizon`: how far down the screen the top of the circle sits, 0–1.
  constructor(private gl: WebGLRenderingContext, private horizon: number, private scale: number) {
    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'link');
    gl.useProgram(program);
    for (const name of ['view', 'rim', 'radius', 'time', 'pixel', 'stir', 'light', 'heavy']) {
      this.uniforms[name] = gl.getUniformLocation(program, name);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, makeGrains(GRAINS), gl.STATIC_DRAW);
    const bind = (name: string, size: number, offset: number) => {
      const at = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, size, gl.FLOAT, false, 28, offset);
    };
    bind('grain', 3, 0);
    bind('seed', 4, 12);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(1, 1, 1, 1);
  }

  // Still settling after a voice or a tap.
  get moving(): boolean {
    return this.stir > 0.02 || this.talk > 0.02;
  }

  // A finger landed at `at` (0–1 across the screen).
  tap(at: number) {
    this.waves.push(at, 1.1);
    this.stir = 1;
  }

  // Tyto started a word.
  word() {
    this.talk = 0.75 + Math.random() * 0.25;
  }

  frame(dt: number, { phase, level, calm }: DustInput, grains = GRAINS) {
    this.time += Math.min(dt, 0.1);

    this.loud += (level - this.loud) * Math.min(1, dt * 14);
    this.stir += ((phase === 'idle' ? 0 : this.loud) - this.stir) * Math.min(1, dt * 1.2);
    this.talk *= Math.exp(-dt * 3.2);
    const t = this.time;
    if (!calm) {
      if (phase === 'listening') {
        // Peaks that wander along the rim, as tall as the voice is loud.
        this.waves.lift(0.34 + Math.sin(t * 0.9) * 0.14, this.loud * 1.8 + 0.03, 0.055);
        this.waves.lift(0.68 + Math.sin(t * 0.7 + 2) * 0.14, this.loud * (1.7 + 0.5 * Math.sin(t * 5)), 0.06);
      } else if (phase === 'thinking') {
        this.waves.lift(0.5 + Math.sin(t * 2.6) * 0.42, 1.5, 0.05);
      } else {
        this.waves.lift(0.5 + Math.sin(t * 0.35) * 0.3, 0.07 + 0.05 * Math.sin(t * 1.1), 0.16);
        this.waves.lift(0.5 + Math.sin(t * 0.8) * 0.2, this.talk * 2.1, 0.07);
        this.waves.lift(0.5 - Math.sin(t * 0.6 + 1) * 0.32, this.talk * 1.2, 0.05);
      }
    }
    this.waves.step(dt);
    this.draw(calm, grains);
  }

  private draw(calm: boolean, grains: number) {
    const { gl, uniforms } = this;
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const halfHeight = h / w / 2;
    gl.viewport(0, 0, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(uniforms.view, 0.5, halfHeight);
    gl.uniform1f(uniforms.rim, halfHeight * (1 - 2 * this.horizon));
    gl.uniform1f(uniforms.radius, 0.86);
    gl.uniform1f(uniforms.time, calm ? this.time * 0.3 : this.time);
    gl.uniform1f(uniforms.pixel, this.scale);
    gl.uniform1f(uniforms.stir, this.stir);
    gl.uniform1fv(uniforms.light, this.waves.light);
    gl.uniform1fv(uniforms.heavy, this.waves.heavy);
    gl.drawArrays(gl.POINTS, 0, grains);
  }
}
