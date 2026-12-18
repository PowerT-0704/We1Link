'use strict';

const { declaration, contractFor } = require('./device-declaration.cjs');
const { admission } = require('./device-request.cjs');
const { isIPv4 } = require('node:net');
const { createHash } = require('node:crypto');
const rosterDigests = new WeakMap();

// This function is also evaluated in the list frame. It never invokes a
// handler. First identify public labels, then check the pinned controls only.
function readBindings(parse, expected) {
  const visible = el => el.getClientRects().length > 0;
  const all = selectors => Array.from(document.querySelectorAll(selectors));
  if (all('input[type=password]').some(visible)) return null;
  const buttons = all('input[type=button],input[type=submit],a,button,[role=button]')
    .filter(el => visible(el) && String(el.value || el.textContent).trim() === '下线');
  if (!buttons.length || buttons.length > 32 || buttons.some(el => el.tagName !== 'INPUT' ||
      el.type !== 'button' || el.disabled || el.form)) return null;
  const calls = buttons.map(el => el.getAttribute('onclick')?.trim()
    .match(/^(?:return\s+)?([a-z_$][\w$]*)\(\s*(['"])([a-f\d]{12,128})\2\s*\)\s*;?\s*$/i));
  if (!calls[0] || calls.some(call => call?.[1] !== calls[0][1])) return null;
  const fn = Object.getOwnPropertyDescriptor(window, calls[0][1])?.value;
  const shape = typeof fn === 'function' && parse(Function.prototype.toString.call(fn));
  if (!shape) return { parsed:false };
  if (!expected) return { shape };
  if (Object.keys(shape).some(k => expected[k] !== shape[k])) return null;
  const controls = all('[id]');
  const field = id => {
    const matches = controls.filter(el => el.id === id);
    const el = matches[0];
    if (matches.length !== 1 || el.tagName !== 'INPUT' || !['hidden','text'].includes(el.type) ||
        /password|credential|token|cookie|secret/i.test(el.name)) return null;
    return el;
  };
  const owner = field(shape.ownerControl);
  if (!owner) return null;
  const rows = [];
  for (const [i, button] of buttons.entries()) {
    let row = button.parentElement;
    const time = /\b\d\d-\d\d\s+\d\d:\d\d:\d\d\b/g;
    while (row && row !== document.body && !row.textContent.match(time)) row = row.parentElement;
    if (!row || row === document.body || buttons.filter(other => row.contains(other)).length !== 1) return null;
    const text = row.textContent;
    const dates = text.match(time) || [];
    const ips = [...new Set(text.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g))];
    const macs = [...new Set((text.match(/\b(?:[a-f\d]{2}[:-]?){5}[a-f\d]{2}\b/ig) || [])
      .map(mac => mac.replace(/[:-]/g,'').toLowerCase()))];
    const id = calls[i][3];
    const ref = field(shape.rowPrefix + id);
    if (ips.length !== 1 || macs.length !== 1 || dates.length !== 1 || !ref || ref === owner) return null;
    rows.push({ id, ip:ips[0], mac:macs[0], startedAt:dates[0].replace(/\s+/g,' '), value:ref.value });
  }
  return { owner:owner.value, rows };
}

// Only the public, pinned form declaration can name a field. Never use a
// button's DOM lookup key as the field value or infer the action from a URL.
async function inspectFrame(frame, expected, diagnostic) {
  const documentUrl = frame.url;
  const inspect = shape => frame.executeJavaScript('(' + readBindings.toString() + ')(' +
    declaration.toString() + ',' + JSON.stringify(shape) + ')');
  const first = await inspect(null);
  const shape = first?.shape;
  diagnostic?.({ buttons:!!first, parsed:!!shape });
  if (!contractFor(shape, documentUrl, '', expected) || frame.url !== documentUrl) return null;
  diagnostic?.({ declaration:true });
  const data = await inspect(shape);
  if (frame.url !== documentUrl || !Array.isArray(data?.rows)) return null;
  if (diagnostic && Array.isArray(data.rows)) {
    const atom = value => typeof value === 'string' && /^[A-Za-z0-9@_.-]{1,256}$/.test(value);
    diagnostic({ ownerValid:atom(data.owner), simpleKeys:data.rows.every(row => atom(row.value)),
      keyEqualsIp:data.rows.every(row => row.value === row.ip),
      keyEqualsHandle:data.rows.every(row => row.value === row.id),
      keyEqualsMac:data.rows.every(row => row.value?.toLowerCase() === row.mac) });
    diagnostic({ numericOwner:/^\d+$/.test(data.owner), operatorAccount:/^\d+@(ct|cm|cu)$/i.test(data.owner),
      opaqueKey:/^[a-f\d]{12,}$/i.test(data.owner) });
  }
  const contract = contractFor(shape, documentUrl, data.owner, expected);
  if (diagnostic) {
    // Validate the public shape against synthetic fields on a non-routable
    // origin. Never reconstruct the real request, even for a local check.
    const example = structuredClone(contract);
    example.endpoint = 'https://check.invalid' + new URL(example.endpoint).pathname;
    example.target.owner = 'exampleOwner';
    const decision = require('./device-request.cjs').assessRequest({
      contract:example, frameMatches:true, approved:true, method:'POST', ownId:'192.0.2.23', peerIds:['192.0.2.24'],
      url:example.endpoint + '?' + new URLSearchParams(example.query),
      body:example.target.name + '=exampleOwner:192.0.2.23',
    });
    diagnostic({ declaredShapeAccepted:decision.allowed });
  }
  return bindRoster(data, contract);
}

function bindRoster(data, contract) {
  if (!contract || !Array.isArray(data?.rows) || !data.rows.length || data.rows.length > 32 ||
      typeof data.owner !== 'string' || !data.owner || contract.target.owner !== data.owner) return null;
  for (const key of ['id','ip','mac','value']) {
    const values = data.rows.map(row => typeof row?.[key] === 'string' && row[key].toLowerCase());
    if (!values.every(Boolean) || new Set(values).size !== values.length) return null;
  }
  // The current page addresses the row by its IPv4, not its button ID.
  // Never accept even a unique hidden value pointing at a different IP.
  if (data.rows.some(row => !isIPv4(row.ip) || row.value !== row.ip ||
      !/^[\da-f]{12,128}$/i.test(row.id) || !/^[\da-f]{12}$/.test(row.mac) ||
      !/^\d\d-\d\d \d\d:\d\d:\d\d$/.test(row.startedAt))) return null;
  const rows = structuredClone(data.rows);
  const sessions = rows.map(({ id, ip, mac, startedAt }) => Object.freeze({ id, ip, mac, startedAt }));
  const digest = createHash('sha256').update(JSON.stringify([data.owner, contract,
    rows.map(r => [r.id,r.ip,r.mac,r.startedAt,r.value]).sort()])).digest('hex');
  const locked = structuredClone(contract);
  // These closures live only for the validation interval. No request is
  // constructed or sent. Only the plain session projections may leave it.
  const binding = {
    sessions:Object.freeze(sessions),
    same:other => rosterDigests.get(other) === digest,
    // The management control uses the numeric student ID. Only the already
    // authenticated broadband account may supply that projection. The full
    // account (including carrier) stays bound in HandoffSession.
    belongsTo(account) {
      if (typeof account !== 'string') return false;
      const student = /^(\d{4,24})@(?:ct|cm|cu)$/i.exec(account)?.[1];
      return !!student && locked.target.owner === student;
    },
    arm(target, { original, account, valid } = {}) {
      if (!target || !binding.belongsTo(account) || original === binding || !binding.same(original) ||
          typeof valid !== 'function' || valid() !== true) return null;
      const row = rows.find(r => r.id === target.id && r.mac === target.mac &&
        r.ip === target.ip && r.startedAt === target.startedAt);
      if (!row) return null;
      return admission({ contract:locked, ownId:row.value, peerIds:rows.filter(r => r !== row).map(r => r.value), valid });
    },
  };
  rosterDigests.set(binding, digest);
  return Object.freeze(binding);
}

module.exports = { inspectFrame, bindRoster, readBindings };
