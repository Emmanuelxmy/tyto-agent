// Turns the app's own dust (src/ui/dust) into one plain script for the website,
// so the site always shows the same circle the app does.
// Run from the repo root after changing the dust: node scripts/site-dust.mjs
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const from = process.env.TYTO_MODULES ? resolve(process.env.TYTO_MODULES, 'x.js') : resolve(root, 'x.js');
const ts = createRequire(from)('typescript');

const plain = (name) => {
  const source = readFileSync(resolve(root, 'src/ui/dust', `${name}.ts`), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { target: 'ES2020', module: 'ES2020' } }).outputText;
  return js.replace(/^import .*$/gm, '').replace(/^export (?=const|class|function)/gm, '').replace(/^export \{.*\};?$/gm, '');
};

const out = `// Made by scripts/site-dust.mjs from src/ui/dust. Don't edit by hand.
(() => {
${['waves', 'send', 'renderer'].map(plain).join('\n')}
window.TytoDust = { DustRenderer, GRAINS };
})();
`;
writeFileSync(resolve(root, 'server/public/dust.js'), out);
console.log(`server/public/dust.js, ${out.length} characters`);
