'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { defaultProfile } = require('./profiles.cjs');

const portal = new URL(defaultProfile.homepage);
const hash = text => createHash('sha256').update(text).digest('hex');
const entities = { nbsp: ' ', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };

function plain(html) {
  return html.replace(/<br\b[^>]*>|<\/(?:p|div|h[1-6]|li|tr)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(nbsp|amp|quot|apos|lt|gt|#x[\da-f]{1,6}|#\d{1,7});/gi, (_, key) => {
      key = key.toLowerCase();
      if (entities[key]) return entities[key];
      const code = key.startsWith('#x') ? parseInt(key.slice(2), 16) : Number(key.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }).replace(/https?:\/\/[^\s<>]+|(?:userIndex|sessionid|token)\s*=[^\s<>]+/gi, '')
    .replace(/[^\S\n]+/g, ' ').replace(/[\u0000-\u0009\u000b-\u001f\u202a-\u202e]/g, '')
    .split('\n').map(s => s.trim()).filter(Boolean).join('\n').trim();
}

function imageSource(raw) {
  try {
    const url = new URL(raw, portal);
    if (url.origin === portal.origin && !url.username && !url.password && !url.search && !url.hash &&
        url.pathname.length < 512 && /\.(?:png|jpe?g|gif)$/i.test(url.pathname)) return url.href;
  } catch { /* Ignore malformed or external images. */ }
  return null;
}

function parseNotices(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 262144) return [];
  const safe = raw.replace(/<!--[\s\S]*?-->|<(script|style|iframe|object|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const result = new Map();
  for (const part of safe.split(/<hr\b[^>]*>/i).slice(0, 32)) {
    const text = plain(part).slice(0, 16000);
    if (text.length < 4) continue;
    const title = text.split('\n')[0].slice(0, 96);
    const urls = [];
    for (const [, src] of part.matchAll(/<img\b[^>]*?\ssrc\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
      const url = imageSource(src);
      if (url && !urls.includes(url)) urls.push(url);
      if (urls.length >= 4) break;
    }
    const fingerprint = hash(JSON.stringify([text.replace(/\s+/g, ' '), urls]));
    result.set(fingerprint, { title, text, fingerprint, urls });
  }
  return [...result.values()];
}

class SchoolNotices {
  constructor(directory, publish) {
    this.publish = publish;
    this.file = path.join(directory, 'school-notices.json');
    this.urls = new Map();
    this.items = [];
    this.readHistory = new Set();
    try {
      const cache = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const saved = Array.isArray(cache) ? cache : cache.items;
      if (Array.isArray(cache.readHistory)) this.readHistory = new Set(cache.readHistory.filter(key => /^[a-f0-9]{64}$/.test(key)).slice(-256));
      if (Array.isArray(saved)) this.items = saved.filter(item => item?.source === 'school' &&
        typeof item.text === 'string' && typeof item.title === 'string' && /^[a-f0-9]{64}$/.test(item.fingerprint))
        .slice(0, 32).map(item => ({ ...item, images: 0 }));
      for (const item of this.items) if (item.read) this.readHistory.add(item.fingerprint);
    } catch { /* First launch or damaged optional cache. */ }
  }

  save() {
    for (const item of this.items) if (item.read) this.readHistory.add(item.fingerprint);
    while (this.readHistory.size > 256) this.readHistory.delete(this.readHistory.values().next().value);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file + '.tmp', JSON.stringify({ items: this.items, readHistory: [...this.readHistory] }), { mode: 0o600 });
      fs.renameSync(this.file + '.tmp', this.file);
    } catch { /* A read-only cache must not stop network monitoring. */ }
  }

  receive(raw) {
    const parsed = parseNotices(raw);
    if (!parsed.length) return;
    const first = !this.items.length;
    const previous = new Map(this.items.map(item => [item.fingerprint, item]));
    const changes = [];
    this.urls.clear();
    this.items = parsed.map(({ title, text, fingerprint, urls }) => {
      this.urls.set(fingerprint, urls);
      const old = previous.get(fingerprint);
      if (old) return { ...old, images: urls.length };
      const item = { source: 'school', title, text, fingerprint, images: urls.length,
        id: fingerprint, updatedAt: Date.now(), read: first || this.readHistory.has(fingerprint) };
      if (!item.read) changes.push(item);
      return item;
    });
    this.save();
    this.publish(this.items, changes);
  }

  read(id) {
    const item = this.items.find(n => n.id === id);
    if (item && !item.read) {
      item.read = true;
      this.save();
      this.publish(this.items, []);
    }
  }

  async image(service, id, index) {
    const source = Number.isInteger(index) && this.urls.get(id)?.[index];
    const session = service.currentPortalOverview();
    const scope = service.network?.current;
    if (!source || !session || !scope || !imageSource(source)) throw new Error('请在校园网登录后重新查看图片。');
    const { destination, localAddress } = await service.network.sourceRoute(scope, source);
    if (destination !== portal.hostname || service.currentPortalOverview() !== session) throw new Error('校园网已变化。');
    const data = await readImage(source, localAddress, scope.signal);
    if (service.currentPortalOverview() !== session) throw new Error('校园网已变化。');
    return data;
  }
}

function readImage(url, localAddress, signal) {
  return new Promise((resolve, reject) => {
    const invalid = () => new Error('门户图片不可用，请打开认证门户查看。');
    const request = http.get(url, { localAddress, signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), agent: false }, res => {
      res.on('error', () => reject(invalid()));
      if (res.statusCode !== 200) { res.destroy(); reject(invalid()); return; }
      const buffers = [];
      let size = 0;
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 1048576) res.destroy(invalid());
        else buffers.push(chunk);
      });
      res.on('end', () => {
        const bytes = Buffer.concat(buffers);
        const head = bytes.subarray(0, 8).toString('hex');
        const type = head === '89504e470d0a1a0a' ? 'png' : head.startsWith('ffd8ff') ? 'jpeg' : head.startsWith('47494638') ? 'gif' : '';
        if (!type || !res.complete) return reject(invalid());
        resolve('data:image/' + type + ';base64,' + bytes.toString('base64'));
      });
    });
    request.on('error', () => reject(invalid()));
  });
}

module.exports = { SchoolNotices, parseNotices, imageSource };
