// node src/qa/count.mjs <results folder>: honest totals, and situations that look like copies.
import { readdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
const dir = process.argv[2];
const all = new Map();
for (const f of readdirSync(dir).filter((f) => /^A\d\.jsonl$/.test(f))) for (const l of readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean)) { const s = JSON.parse(l); all.set(s.id, s); }
const rows = [...all.values()].sort((a, b) => a.id.localeCompare(b.id));
const tally = (list, key) => list.reduce((n, r) => ({ ...n, [r[key]]: (n[r[key]] ?? 0) + 1 }), {});
for (const kind of ['situation', 'journey']) { const l = rows.filter((r) => r.kind === kind); console.log(kind, l.length, tally(l, 'result'), tally(l, 'evidence'), 'first ten minutes:', l.filter((r) => r.firstTen).length); }
for (const a of [...new Set(rows.map((r) => r.id.slice(0, 2)))]) { const l = rows.filter((r) => r.id.startsWith(a)); console.log(a, tally(l, 'kind'), tally(l, 'result')); }
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
for (const key of ['title', 'distinct']) { const by = {}; for (const r of rows) (by[norm(r[key])] ??= []).push(r.id); const same = Object.values(by).filter((x) => x.length > 1); console.log(`same ${key}:`, same.length, same.slice(0, 20).map((x) => x.join('=')).join(' ')); }
const by = {}; for (const r of rows.filter((r) => r.inputs.length > 1)) (by[norm(r.inputs.join('|'))] ??= []).push(r.id); const same = Object.values(by).filter((x) => x.length > 1); console.log('same inputs:', same.length, same.slice(0, 30).map((x) => x.join('=')).join(' '));
console.log('journeys that finish with a send:', rows.filter((r) => r.kind === 'journey' && r.sends).length, ' short journeys (<4 actions):', rows.filter((r) => r.kind === 'journey' && r.inputs.length < 4).map((r) => r.id).join(' '));
const d = {}; for (const r of rows.filter((r) => r.defect)) (d[r.defect] ??= []).push(`${r.id}:${r.result}`); console.log('defects:', JSON.stringify(d, null, 1));
writeFileSync(join(dir, 'all.json'), JSON.stringify(rows, null, 1));
