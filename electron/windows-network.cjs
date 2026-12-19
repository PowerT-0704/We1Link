'use strict';

const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { isIPv4 } = require('node:net');
const { createInterface } = require('node:readline');

const isNetworkId = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
const types = ['wired', 'wireless'];
const wiredLink = value => value === '1' ? true : value === '0' ? false : null;
const isIndex = value => Number.isInteger(value) && value > 0 && value <= 0xffffffff;
const freeSsid = 'CDUTYB-WEB';
const campusSsid = value => value === 'WIFI-STU' || value === freeSsid || /^B\d{1,2}-\d{3,4}(?:-5G)?$/i.test(value);
const wifiStatuses = ['ok', 'denied', 'disabled', 'unavailable', 'busy', 'unsafe'];
const encode = text => Buffer.from(text, 'utf8').toString('base64');

function decode(value, maxBytes) {
  if (typeof value !== 'string' || value.length > 4 * Math.ceil(maxBytes / 3)) return null;
  const text = Buffer.from(value, 'base64').toString('utf8');
  return !text.includes('\0') && Buffer.byteLength(text) <= maxBytes && encode(text) === value ? text : null;
}

function parseRow(value = '') {
  const [networkId, index, type, name, addresses, rawSsid, saved] = value.split(',');
  if (!isNetworkId(networkId) || !/^\d+$/.test(index) || !isIndex(Number(index)) || !types.includes(type) || !addresses) return null;
  const ipv4 = addresses.split(' ').filter(isIPv4);
  if (!ipv4.length) return null;
  const networkName = (decode(name, 4096) ?? '').slice(0, 100);
  const ssid = type === 'wireless' ? decode(rawSsid, 32) : '';
  if (type === 'wireless' && !ssid) return null;
  // An old observer can report the SSID but cannot prove the active
  // connection is open. Require a fresh proof on both snapshots and routes.
  if ((ssid === freeSsid) !== (saved === 'open')) return null;
  return { networkId: networkId.toLowerCase(), index: Number(index), type,
    label: type === 'wireless' ? ssid : networkName, networkName, ssid, savedProfile: type === 'wireless' && saved === '1', addresses: ipv4 };
}

function wifiRows(payload, scan) {
  const rows = [];
  for (const line of payload ? payload.split(';') : []) {
    const fields = line.split(',');
    const index = Number(fields[0]);
    const ssid = decode(fields[1], 32);
    if (!/^\d+$/.test(fields[0]) || !isIndex(index) || ssid == null) return null;
    if (scan) {
      const profile = decode(fields[2], 1020);
      if (!campusSsid(ssid)) return null;
      if (fields.length === 3 && profile?.trim() && profile.length <= 255) {
        rows.push({ index, ssid, profile });
      } else if (fields.length === 4 && profile === '' && fields[3] === 'open' && ssid === freeSsid) {
        rows.push({ index, ssid, discovery: true });
      } else if (fields.length === 4 && profile === '' &&
          (fields[3] === 'manual' || (ssid === freeSsid && fields[3] === 'unsafe'))) {
        rows.push({ index, ssid, issue: fields[3] });
      } else return null;
    } else {
      if (fields.length !== 4 || !['0', '1'].includes(fields[2]) || !['0', '1'].includes(fields[3]) ||
          rows.some(row => row.index === index) || (fields[2] === '0' && ssid)) return null;
      rows.push({ index, ssid, connected: fields[2] === '1', busy: fields[3] === '1' });
    }
  }
  return rows;
}

class WindowsNetworkObserver extends EventEmitter {
  constructor(executable, spawnObserver = spawn) {
    super();
    this.executable = executable;
    this.spawnObserver = spawnObserver;
    this.rows = [];
    this.wireConnected = null;
    this.ready = false;
    this.nextRequest = 0;
    this.pending = new Map();
    this.wifiIssue = null;
    this.wifiRequest = null;
    this.wifiCandidates = null;
  }

  start() {
    const child = this.spawnObserver(this.executable, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell: false });
    this.child = child;
    child.stdin.on('error', () => {});
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      if (this.child !== child) return;
      const fields = line.split('\t');
      const [kind, first, data, extra = ''] = fields;
      if (['A', 'V', 'J'].includes(kind)) {
        if (this.wifiRequest?.kind === kind && this.wifiRequest.id === first) {
          this.wifiRequest.finish(wifiStatuses.includes(data) ? data : 'unavailable', extra);
        }
        return;
      }
      if (kind === 'W') this.nativeEvents = Number(first) === 3 && data === '1';
      if ((!this.nativeEvents || kind === 'E') && !this.fallback) {
        this.fallback = setInterval(() => this.refresh(), 3000);
        this.fallback.unref();
      }
      if (kind === 'E' && (this.ready || this.wireConnected !== null)) {
        this.resetWifi();
        this.rows = [];
        this.ready = false;
        this.wireConnected = null;
        this.emit('change');
      }
      if (kind === 'L') {
        const connected = wiredLink(first);
        if (connected !== this.wireConnected) {
          this.wifiCandidates = null;
          this.wireConnected = connected;
          this.emit('change');
        }
      }
      if (kind === 'D' && this.rows.some(row => row.index === Number(first))) {
        this.rows = this.rows.filter(row => row.index !== Number(first));
        this.emit('change');
      }
      if (kind === 'S') {
        const rows = (first || '').split(';').map(parseRow).filter(Boolean).sort((left, right) => left.index - right.index);
        const connected = wiredLink(data);
        const issue = ['denied', 'unavailable', 'unsafe'].includes(extra) ? extra : null;
        const changed = !this.ready || connected !== this.wireConnected || issue !== this.wifiIssue || JSON.stringify(rows) !== JSON.stringify(this.rows);
        if (connected !== this.wireConnected || issue === 'unsafe') this.wifiCandidates = null;
        this.wifiIssue = issue;
        this.ready = true;
        this.rows = rows;
        this.wireConnected = connected;
        if (this.nativeEvents && this.fallback) {
          clearInterval(this.fallback);
          this.fallback = null;
        }
        if (changed) this.emit('change');
        else this.emit('route');
      }
      if (kind === 'R') this.pending.get(first)?.(parseRow(data),
        data === '' && ['virtual','mismatch'].includes(extra) ? extra : 'missing');
      if (kind === 'M') this.pending.get('mac-' + first)?.(data, fields.length === 4 ? extra : '');
    });
    const unavailable = () => {
      if (this.child !== child) return;
      this.child = null;
      this.resetWifi();
      this.ready = false;
      this.rows = [];
      this.wireConnected = null;
      clearInterval(this.fallback);
      this.fallback = null;
      for (const finish of this.pending.values()) finish(null);
      this.emit('change');
    };
    child.once('error', unavailable);
    child.once('exit', unavailable);
  }

  refresh() {
    if (this.child?.stdin.writable) this.child.stdin.write('S\n');
  }

  localMacs() {
    return this.requestLocalMacs(false);
  }

  localInterfaces() {
    return this.requestLocalMacs(true);
  }

  requestLocalMacs(withTypes) {
    if (!this.ready || !this.child?.stdin.writable || this.pending.size >= 8) return Promise.resolve(null);
    const id = String(++this.nextRequest);
    return new Promise(resolve => {
      const finish = (value, media = '') => {
        clearTimeout(timer);
        this.pending.delete('mac-' + id);
        if (!this.ready || typeof value !== 'string' || !/^[0-9a-f]{12}(,[0-9a-f]{12}){0,255}$/i.test(value)) return resolve(null);
        const macs = value.toLowerCase().split(',');
        if (!withTypes) return resolve(macs);
        // An old observer has no medium column. Never infer it from active
        // routes, which omit disconnected adapters and their permanent MACs.
        const labels = media.split(',');
        if (labels.length !== macs.length || labels.some(label => label !== 'both' && !types.includes(label))) return resolve(null);
        resolve(macs.flatMap((mac, index) =>
          (labels[index] === 'both' ? types : [labels[index]]).map(type => ({ mac, type }))));
      };
      const timer = setTimeout(() => finish(null), 1100);
      this.pending.set('mac-' + id, finish);
      this.child.stdin.write('M\t' + id + '\n');
    });
  }

  route(address, interfaceIndex) {
    return this.routeDetail(address, interfaceIndex).then(result => result.row);
  }

  routeDetail(address, interfaceIndex) {
    if (!this.ready || !isIPv4(address) || !this.child?.stdin.writable ||
        (interfaceIndex !== undefined && !isIndex(interfaceIndex))) return Promise.resolve({ row:null, reason:'missing' });
    if (this.pending.size >= 8) return Promise.resolve({ row:null, reason:'busy' });
    const id = String(++this.nextRequest);
    return new Promise(resolve => {
      const finish = (result, reason = 'missing') => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (!this.ready || this.wireConnected === null) return resolve({ row:null, reason:'missing' });
        if (!result) return resolve({ row:null, reason });
        if ((interfaceIndex !== undefined && result.index !== interfaceIndex) ||
            (result.type === 'wired' ? !this.wireConnected : this.wireConnected && interfaceIndex === undefined)) {
          return resolve({ row:null, reason:'mismatch' });
        }
        // A disconnect or profile change may arrive before the reply to R.
        const current = this.rows.find(row => row.index === result.index && row.networkId === result.networkId &&
          row.type === result.type && row.ssid === result.ssid && (!row.savedProfile || result.savedProfile));
        resolve(current && result.addresses.every(ip => current.addresses.includes(ip))
          ? { row:result, reason:'ready' } : { row:null, reason:'stale' });
      };
      const timer = setTimeout(() => finish(null,'timeout'), 450);
      this.pending.set(id, finish);
      this.child.stdin.write(['R', id, address, ...(interfaceIndex === undefined ? [] : [interfaceIndex])].join('\t') + '\n');
    });
  }

  resetWifi() {
    this.wifiIssue = null;
    this.wifiCandidates = null;
    this.wifiRequest?.finish('unavailable');
  }

  requestWifi(kind, timeout, fields = []) {
    if (!this.ready || !this.child?.stdin.writable) return Promise.resolve({ status: 'unavailable' });
    if (this.wifiRequest) return Promise.resolve({ status: 'busy' });
    const id = String(++this.nextRequest);
    return new Promise(resolve => {
      const finish = (status, payload = '') => {
        if (this.wifiRequest?.id !== id) return;
        clearTimeout(timer);
        this.wifiRequest = null;
        resolve({ status, payload });
      };
      const timer = setTimeout(() => finish('unavailable'), timeout);
      this.wifiRequest = { kind, id, finish };
      this.child.stdin.write([kind, id, ...fields].join('\t') + '\n', error => {
        if (error) finish('unavailable');
      });
    });
  }

  async wifiState() {
    const { status, payload } = await this.requestWifi('A', 3000);
    const interfaces = status === 'ok' ? wifiRows(payload, false) : [];
    if (status === 'ok' && !interfaces?.length) return { status: 'unavailable', interfaces: [] };
    return { status, interfaces };
  }

  async wifiScan() {
    const wire = this.wireConnected;
    const { status, payload } = await this.requestWifi('V', 6000);
    if (status !== 'busy') this.wifiCandidates = null;
    if (status !== 'ok') return { status, networks: [] };
    const networks = wifiRows(payload, true);
    if (!networks || wire === null || wire !== this.wireConnected || !this.ready) return { status: 'unavailable', networks: [] };
    this.wifiCandidates = { expires: performance.now() + 30000, networks: networks.map(row => ({ ...row })) };
    return { status, networks };
  }

  async wifiJoin(candidate, expectedSsid = '') {
    const { index, ssid, profile, discovery } = candidate ?? {};
    const scan = this.wifiCandidates;
    if (!scan || performance.now() >= scan.expires || this.wireConnected === null || this.wifiIssue === 'unsafe' ||
        (ssid === freeSsid && scan.networks.some(row => row.issue === 'unsafe' ||
          (discovery && row.index === index && row.ssid === ssid && row.profile))) ||
        !scan.networks.some(row => !row.issue && row.index === index && row.ssid === ssid &&
          row.profile === profile && row.discovery === discovery) ||
        typeof expectedSsid !== 'string' || expectedSsid === ssid || (expectedSsid && !campusSsid(expectedSsid))) return false;
    const fields = [index, encode(ssid), discovery ? '' : encode(profile), encode(expectedSsid), this.wireConnected ? '1' : '0'];
    if (discovery) fields.push('open');
    const { status } = await this.requestWifi('J', 14000, fields);
    return status === 'ok' && this.ready && this.wifiCandidates === scan;
  }

  stop() {
    this.resetWifi();
    clearInterval(this.fallback);
    this.child?.stdin.end();
    this.child = null;
    this.ready = false;
    this.wireConnected = null;
    for (const finish of this.pending.values()) finish(null);
  }
}

module.exports = { WindowsNetworkObserver, isNetworkId, types };
