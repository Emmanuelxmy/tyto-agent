#!/usr/bin/env node
/**
 * Converts assets/icon.svg → PNG at all required Expo asset sizes.
 * Run: node scripts/generate-icon.js
 */
const path = require('path');
const fs   = require('fs');

async function main() {
  let sharp;
  try {
    sharp = require('sharp');
  } catch {
    console.error('sharp not found — run: npm install --save-dev sharp');
    process.exit(1);
  }

  const root   = path.join(__dirname, '..');
  const svgBuf = fs.readFileSync(path.join(root, 'assets', 'icon.svg'));

  const targets = [
    { file: 'assets/icon.png',          size: 1024 },
    { file: 'assets/adaptive-icon.png', size: 1024 },
    { file: 'assets/splash-icon.png',   size: 1024 },
    { file: 'assets/favicon.png',       size:   32 },
  ];

  for (const { file, size } of targets) {
    const out = path.join(root, file);
    await sharp(svgBuf)
      .resize(size, size)
      .flatten({ background: '#0a0a0c' }) // no transparency — iOS requires it
      .png()
      .toFile(out);
    console.log(`✓ ${file}  (${size}×${size})`);
  }
  console.log('\nDone. Run eas build to ship the new icon.');
}

main().catch(err => { console.error(err); process.exit(1); });
