'use strict';

const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { isIPv4 } = require('node:net');
const { defaultProfile } = require('./profiles.cjs');
const { SELF_SERVICE_URL } = require('./device-view.cjs');

const origins = new Set([new URL(defaultProfile.homepage).origin, new URL(SELF_SERVICE_URL).origin]);
const staticOrigin = 'http://' + new URL(defaultProfile.homepage).hostname + ':8080';
const ticket = 'x-we1link-device-request';
const removable = ['connection','keep-alive','proxy-authenticate','proxy-authorization','proxy-connection',
  'te','trailer','transfer-encoding','upgrade',ticket];

function clean(headers) {
  const result = { ...headers };
  for (const key of removable) delete result[key];
  return result;
}

function target(value, method) {
  const url = URL.parse(value);
  if (!url || url.protocol !== 'http:' || !isIPv4(url.hostname) ||
      url.username || url.password || url.hash || !['GET','POST'].includes(method)) return null;
  if (!origins.has(url.origin) && !(url.origin === staticOrigin && method === 'GET' &&
      /^\/eportal\/.*\.(?:js|css|png|gif|jpe?g|ico|woff2?)$/i.test(url.pathname))) return null;
  return url;
}

// After the source channel has been closed, leave the partition blocked.
// The next adapter must use its own direct route, with no old connections.
async function restoreDirect(isolated, current) {
  await isolated.closeAllConnections();
  if (!current()) return false;
  await isolated.setProxy({ mode:'direct' });
  for (const origin of origins) {
    if (!current() || await isolated.resolveProxy(origin + '/') !== 'DIRECT') return false;
  }
  return current();
}

// Chromium has no per-partition source-address option. Only for a verified
// virtual default, bind this isolated viewer's approved requests to the same
// IPv4 as the portal overview. No system route or shared proxy is changed.
// The normal onBeforeRequest read filter and single-use action gate run first.
async function bindViewer(isolated, localAddress, current) {
  if (!isIPv4(localAddress) || !current()) throw new Error('Inactive device session');
  const permits = new Map();
  const submitted = new Set();
  const outgoing = new Set();
  const address = '127.0.0.1';
  let closed = false;
  const live = () => !closed && current();
  const server = http.createServer({ requestTimeout:10000, headersTimeout:5000 }, (req, res) => {
    const key = req.headers[ticket];
    const grant = permits.get(key);
    permits.delete(key);
    const url = target(req.url,req.method);
    if (!grant || grant.expires < performance.now() || !url || !live() ||
        req.socket.remoteAddress !== address || grant.method !== req.method ||
        grant.url !== url.href || req.headers.host !== url.host) {
      res.writeHead(403, { Connection:'close' }).end();
      return;
    }
    const headers = clean(req.headers);
    delete headers.authorization;
    const upstream = http.request(url, {
      localAddress, agent:false, family:4, headers, method:req.method, timeout:7000,
    }, incoming => {
      if (!live() || incoming.socket.localAddress !== localAddress) {
        incoming.destroy();
        res.destroy();
        return;
      }
      incoming.on('error', () => res.destroy());
      res.writeHead(incoming.statusCode, clean(incoming.headers));
      incoming.pipe(res);
    });
    outgoing.add(upstream);
    upstream.once('close', () => outgoing.delete(upstream));
    upstream.on('timeout', () => upstream.destroy());
    upstream.on('error', () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502, { Connection:'close' }).end();
    });
    req.on('error', () => upstream.destroy());
    res.on('close', () => upstream.destroy());
    // Never flush headers or a form body before confirming the actual
    // connected source and the still-live browser session.
    upstream.once('socket', socket => {
      socket.once('connect', () => {
        if (socket.localAddress !== localAddress || socket.remoteAddress !== url.hostname || !live()) {
          upstream.destroy();
          res.destroy();
          return;
        }
        req.pipe(upstream);
      });
    });
  });
  server.maxConnections = 24;
  server.on('connect', (_req, socket) => socket.destroy());
  server.on('upgrade', (_req, socket) => socket.destroy());
  server.on('clientError', (_err, socket) => socket.destroy());
  function close() {
    if (closed) return;
    closed = true;
    permits.clear();
    submitted.clear();
    isolated.webRequest.onBeforeRequest((_details, respond) => respond({ cancel:true }));
    isolated.webRequest.onBeforeSendHeaders(null);
    for (const request of outgoing) request.destroy();
    server.close();
    server.closeAllConnections();
  }
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, address, resolve);
    });
    server.on('error', close);
    server.unref();
    if (!live()) throw new Error('Expired device session');
    isolated.webRequest.onBeforeSendHeaders((request, reply) => {
      const url = target(request.url, request.method);
      const now = performance.now();
      for (const [key, permit] of permits) if (permit.expires < now) permits.delete(key);
      if (!live() || !url || permits.size >= 128) return reply({ cancel:true });
      if (request.method === 'POST') {
        if (!Number.isSafeInteger(request.id) || submitted.has(request.id) || submitted.size >= 32) return reply({ cancel:true });
        submitted.add(request.id);
      }
      const key = randomUUID();
      permits.set(key, { url:url.href, method:request.method, expires:now + 5000 });
      reply({ requestHeaders:{ ...request.requestHeaders, [ticket]:key } });
    });
    const proxy = address + ':' + server.address().port;
    await isolated.setProxy({ mode:'fixed_servers', proxyRules:proxy, proxyBypassRules:'<-loopback>' });
    for (const origin of [...origins,staticOrigin]) {
      if (await isolated.resolveProxy(origin + '/') !== 'PROXY ' + proxy || !live()) throw new Error('Device routing failed');
    }
    return close;
  } catch (error) {
    close();
    throw error;
  }
}

module.exports = { bindViewer, restoreDirect };
