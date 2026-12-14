'use strict';
const fs = require('node:fs');
const { chromium } = require('playwright');
async function generate() {
  const browser = await chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage();
    const svg = fs.readFileSync('assets/icon.svg', 'utf8');
    fs.writeFileSync('public/brand.svg', svg);
    await page.setContent('<style>body{margin:0}</style>' + svg);
    const images = [];
    for (const size of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) {
      await page.setViewportSize({ width: size, height: size });
      const png = await page.screenshot({ omitBackground: true });
      if (size > 256) fs.writeFileSync(size === 512 ? 'assets/icon.png' : 'assets/icon-mac.png', png);
      else images.push({ size, png });
    }
    const header = Buffer.alloc(6 + images.length * 16);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(images.length, 4);
    let start = header.length;
    images.forEach(({ size, png }, i) => {
      const p = 6 + i * 16;
      header[p] = header[p + 1] = size % 256;
      header.writeUInt16LE(1, p + 4);
      header.writeUInt16LE(32, p + 6);
      header.writeUInt32LE(png.length, p + 8);
      header.writeUInt32LE(start, p + 12);
      start += png.length;
    });
    fs.writeFileSync('assets/icon.ico', Buffer.concat([header, ...images.map(i => i.png)]));
  } finally { await browser.close(); }
}
generate().catch(e => { console.error(e); process.exitCode = 1; });
