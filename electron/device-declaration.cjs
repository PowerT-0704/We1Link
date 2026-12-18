'use strict';

const { createHash } = require('node:crypto');
const { SELF_SERVICE_URL } = require('./device-view.cjs');

// Structural reader for the public single-row UI. It never calls the page
// function. Keep it self-contained so the field check can run in a frame.
function declaration(source) {
  if (typeof source !== 'string' || source.length > 12000 || (source.match(/\.ajax\s*\(/g) || []).length !== 1) return null;
  const header = /^\s*function\s+[\w$]+\s*\(\s*([\w$]+)\s*\)\s*\{/.exec(source);
  if ((source.slice(0, source.indexOf('.ajax')).match(/document\.getElementById\s*\(/g) || []).length !== 2) return null;
  const row = /var\s+([\w$]+)\s*=\s*document\.getElementById\(\s*['"]([\w:.-]+)['"]\s*\+\s*([\w$]+)\s*\)\.value\s*;/.exec(source);
  const owner = /var\s+([\w$]+)\s*=\s*document\.getElementById\(\s*['"]([\w:.-]+)['"]\s*\)\.value\s*;/.exec(source);
  const ajax = /\.ajax\s*\(\s*\{\s*url\s*:\s*['"]((?:\.\.\/){2}[a-z_/]+\.jsf\?[a-z_]+=[a-z_]+\.[a-z_]+)['"]\s*,\s*type\s*:\s*['"]post['"]\s*,\s*data\s*:\s*['"]([a-z_]+)=['"]\s*\+\s*([\w$]+)\s*\+\s*['"]:['"]\s*\+\s*([\w$]+)\s*,/i.exec(source);
  if (!header || !row || !owner || !ajax || row.index >= owner.index || owner.index >= ajax.index ||
      row[3] !== header[1] || owner[1] !== ajax[3] || row[1] !== ajax[4] ||
      new Set([header[1],row[1],owner[1]]).size !== 3 || /password|credential|token|cookie|secret|unbind|bulk|batch/i.test(
        [row[2],owner[2],ajax[1],ajax[2]].join(' '))) return null;
  return { relative:ajax[1], field:ajax[2], rowPrefix:row[2], ownerControl:owner[2] };
}

// A shape fingerprint is over static public labels only. No dynamic query,
// device identity, authentication material or web content is stored.
function fingerprint(shape) {
  return createHash('sha256').update(JSON.stringify([shape.relative,shape.field,shape.rowPrefix,shape.ownerControl])).digest('hex');
}

// Static, non-personal UI labels observed twice on 2026-12-17. A site change
// requires a new review. This pin does not enable live release in either direction.
const reviewed = '42c2079a9b90ed4dce4562c1267d526e239c0906952cac045336f5b450f5a84f';
function contractFor(shape, documentUrl, owner, expected = reviewed) {
  if (!shape || ![shape.relative,shape.field,shape.rowPrefix,shape.ownerControl].every(v => typeof v === 'string') ||
      fingerprint(shape) !== expected) return null;
  const base = URL.parse(documentUrl);
  if (!base || !['https:','http:'].includes(base.protocol) || base.search || base.hash ||
      base.username || base.password || !base.pathname.startsWith('/selfservice/') ||
      !base.pathname.endsWith('/portal_onlinedevice_list.jsf')) return null;
  if (!base.hostname.endsWith('.invalid') && (expected !== reviewed || base.origin !== new URL(SELF_SERVICE_URL).origin)) return null;
  const url = URL.parse(shape.relative, base);
  if (!url || url.origin !== base.origin || url.username || url.password || url.hash ||
      !url.pathname.startsWith('/selfservice/') || url.searchParams.size !== 1) return null;
  return { endpoint:url.origin + url.pathname, method:'POST',
    target:{ in:'body', name:shape.field, format:'compound', owner },
    query:Object.fromEntries(url.searchParams), body:{} };
}

module.exports = { declaration, fingerprint, contractFor };
