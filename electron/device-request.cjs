'use strict';

// Compare one browser-generated request to a previously verified declaration.
// No transport, URL construction for dispatch, browser state or logging here.
const deny = reason => ({ allowed:false, reason });
const safeName = name => typeof name === 'string' && /^[A-Za-z_][\w.-]{0,63}$/.test(name) &&
  !/^(?:constructor|prototype|__proto__)$/i.test(name);
const singleValue = v => typeof v === 'string' && /^[A-Za-z0-9@_.-]{1,256}$/.test(v);
const forbidden = /(?:batch|bulk|unbind|disconnectall|offlineall|logoutall|kickall|selectall|removeall|deleteall|(?:^|[./_-])all(?:$|[./_-]))/i;

function allowedFields(fields) {
  return fields && Object.getPrototypeOf(fields) === Object.prototype && Object.entries(fields).every(([k,v]) =>
    safeName(k) && singleValue(v) && !forbidden.test(k) && !forbidden.test(v));
}

// URLSearchParams normally tolerates malformed escape sequences and lossy
// decoding. Reject these and duplicate keys, including across both locations.
function matches(raw, expected, seen) {
  if (!raw) return expected.size === 0;
  if (raw.length > 8192 || /[\s#;\\\u0000-\u001f\u007f]/u.test(raw)) return false;
  const pairs = raw.split('&');
  if (pairs.length !== expected.size) return false;
  for (const pair of pairs) {
    const parts = pair.split('=');
    if (parts.length !== 2) return false;
    const key = decodeURIComponent(parts[0]);
    const value = decodeURIComponent(parts[1]);
    if (!safeName(key) || seen.has(key.toLowerCase()) || !expected.has(key) || expected.get(key) !== value) return false;
    seen.add(key.toLowerCase());
  }
  return true;
}

function assessRequest(input) {
  try {
    const { approved, frameMatches, method, url, body = '', contract, ownId, peerIds } = input;
    if (approved !== true || frameMatches !== true || input.redirected) return deny('scope');
    if (method !== 'POST' || contract?.method !== method) return deny('method');
    if (typeof url !== 'string' || typeof body !== 'string' || typeof contract.endpoint !== 'string' ||
        url.length > 10000 || url.includes('#') || /[\s\\\u0000-\u001f\u007f]/u.test(url)) return deny('address');
    const base = new URL(contract.endpoint);
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password ||
        base.href !== base.origin + base.pathname || base.href !== contract.endpoint ||
        base.pathname.includes('%') || forbidden.test(base.pathname)) return deny('endpoint');
    const cut = url.indexOf('?');
    if ((cut < 0 ? url : url.slice(0, cut)) !== base.href || cut === url.length - 1) return deny('endpoint');
    const t = contract.target;
    if (!t || !['query','body'].includes(t.in) || !safeName(t.name) || forbidden.test(t.name) ||
        !allowedFields(contract.query) || !allowedFields(contract.body)) return deny('declaration');
    if (!singleValue(ownId) || forbidden.test(ownId) || !Array.isArray(peerIds) || !peerIds.every(singleValue) ||
        new Set([ownId,...peerIds].map(x => x.toLowerCase())).size !== peerIds.length + 1) return deny('identity');
    let token = ownId;
    if (t.format === 'compound') {
      if (t.in !== 'body' || !singleValue(t.owner) || forbidden.test(t.owner) ||
          [ownId,...peerIds].some(id => id.toLowerCase() === t.owner.toLowerCase())) return deny('owner');
      token = t.owner + ':' + ownId;
    } else if (t.format !== undefined) return deny('format');
    const query = new Map(Object.entries(contract.query));
    const form = new Map(Object.entries(contract.body));
    if (query.has(t.name) || form.has(t.name)) return deny('duplicate');
    for (const field of [...query.keys(),...form.keys(),...query.values(),...form.values(),t.name]) {
      if ([ownId,...peerIds].some(id => field.toLowerCase().includes(id.toLowerCase()))) return deny('extra-target');
    }
    (t.in === 'body' ? form : query).set(t.name, token);
    const seen = new Set();
    if (!matches(cut < 0 ? '' : url.slice(cut+1), query, seen)) return deny('query');
    if (!matches(body, form, seen)) return deny('body');
    return { allowed:true, reason:'exact' };
  } catch {
    return deny('malformed');
  }
}

// Chromium may attach type: 'rawData' to the same byte buffer. Never accept
// blob UUIDs, file paths, split bodies, replacement characters or extra keys.
function uploadText(chunks, size = 8192) {
  if (!Array.isArray(chunks) || chunks.length !== 1 || !Buffer.isBuffer(chunks[0]?.bytes)) return null;
  const chunk = chunks[0];
  if (chunk.bytes.length > size || Object.keys(chunk).some(k => k !== 'bytes' && k !== 'type') ||
      ('type' in chunk && chunk.type !== 'rawData')) return null;
  try {
    return new TextDecoder('utf-8', { fatal:true, ignoreBOM:true }).decode(chunk.bytes);
  } catch {
    return null;
  }
}

// One closeable gate per reviewed row. This object has no network capability.
// The caller must install its deny-by-default handler before the UI action.
function admission({ contract, ownId, peerIds, valid, timeout = 6500, now = Date.now,
  setTimer = setTimeout, clearTimer = clearTimeout }) {
  let closed = false, resolve;
  const deadline = now() + timeout;
  const result = new Promise(done => { resolve = done; });
  const snapshot = structuredClone({ contract, ownId, peerIds });
  const timer = setTimer(() => seal(false, 'deadline'), timeout);
  function seal(allowed, reason) {
    if (closed) return deny('closed');
    closed = true;
    clearTimer(timer);
    resolve({ dispatch:allowed ? 'admitted' : 'blocked', reason });
    return { allowed, reason };
  }
  function decide({ url, method, body, frameMatches, redirected }) {
    if (closed) return deny('closed');
    if (now() >= deadline) return seal(false, 'deadline');
    try {
      const verdict = assessRequest({ ...snapshot, url, method, body, frameMatches, redirected, approved:valid() });
      if (verdict.allowed && (now() >= deadline || valid() !== true)) return seal(false, 'revoked');
      return seal(verdict.allowed, verdict.reason);
    } catch {
      return seal(false, 'invalid');
    }
  }
  // The browser serializes the public page action. Accept one small,
  // in-memory UTF-8 body only, never files, streams, another frame or a form
  // navigation. Returning a verdict has no transport or UI side effects.
  function intercept(details, frame) {
    if (closed) return deny('closed');
    try {
      const chunks = details.uploadData;
      if (!frame || details.frame !== frame || details.resourceType !== 'xhr' || frame.detached) {
        return seal(false, 'frame');
      }
      const body = uploadText(chunks);
      if (body === null) return seal(false, 'upload');
      return decide({ frameMatches:true, url:details.url, method:details.method, redirected:details.redirected, body });
    } catch {
      return seal(false, 'malformed');
    }
  }
  return { decide, intercept, result, cancel:() => seal(false, 'cancelled') };
}

module.exports = { assessRequest, admission, uploadText };
