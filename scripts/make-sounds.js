// Generates the short chimes Tyto plays when the mic opens and when a
// conversation ends. Run with `node scripts/make-sounds.js`; output is
// committed, so this only needs re-running if the sounds change.
const fs = require('fs');
const path = require('path');

const RATE = 44100;

function tone(freq, ms, gain) {
  const n = Math.round((RATE * ms) / 1000);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    // Short attack, smooth release — no clicks.
    const env = Math.min(1, i / (RATE * 0.006)) * Math.pow(1 - i / n, 2);
    out[i] = gain * env * (Math.sin(2 * Math.PI * freq * t) + 0.25 * Math.sin(4 * Math.PI * freq * t));
  }
  return out;
}

function concat(parts) {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Float32Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function wav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => data.writeInt16LE(Math.max(-1, Math.min(1, s)) * 32767, i * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24); header.writeUInt32LE(RATE * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const dir = path.join(__dirname, '..', 'assets', 'sounds');
fs.mkdirSync(dir, { recursive: true });
// Rising two-note "your turn".
fs.writeFileSync(path.join(dir, 'listen.wav'), wav(concat([tone(660, 70, 0.35), tone(990, 110, 0.35)])));
// Falling two-note "I've stopped listening".
fs.writeFileSync(path.join(dir, 'end.wav'), wav(concat([tone(990, 70, 0.3), tone(660, 130, 0.3)])));
console.log('wrote', fs.readdirSync(dir).join(', '));
