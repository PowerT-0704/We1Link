'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const asar = require('@electron/asar');
const root = path.resolve(__dirname, '..');
const { version, build } = require('../package.json');
const release = path.join(root, 'release');
const file = 'We1Link-Setup-' + version + '.exe';
const setup = path.join(release, file);
const sha = data => createHash('sha256').update(data).digest('hex');
const archive = path.join(release, 'win-unpacked', 'resources', 'app.asar');
const pkg = JSON.parse(asar.extractFile(archive, 'package.json'));
assert.equal(pkg.version, version);
assert.equal(pkg.name, 'we1link');
assert.equal(pkg.campusLinkOnlineUrl, 'https://w3f7.cn');
assert.equal(build.appId, 'cn.w3f7.we1link');
const list = asar.listPackage(archive).map(s => s.replace(/\\/g, '/'));
assert.ok(!list.some(s => /\/(?:updates\.cjs|legacy-data\.cjs|settings\.json|\.env.*|CampusLink\.NetworkObserver\.exe|\.git|online-server|tests)$/.test(s)));
assert.ok(!list.some(s => /\/(?:server|backend|admin|deployment|iis|cloud)(?:\/|$)|\.(?:db|sqlite|sql|key|pem|pfx|zip|7z)$/i.test(s)));
const modules = fs.readdirSync(path.join(root, 'electron')).filter(name =>
  /\.(?:cjs|json)$/.test(name) && !['legacy-data.cjs', 'updates.cjs'].includes(name));
for (const item of [...modules.map(name => 'electron/' + name), 'dist/index.html', 'dist/brand.svg',
  ...fs.readdirSync(path.join(root, 'dist', 'assets')).map(s => 'dist/assets/' + s)]) {
  assert.equal(sha(asar.extractFile(archive, path.normalize(item))), sha(fs.readFileSync(path.join(root, item))), item);
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'we1link-check-'));
try {
  const cache = path.join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache', '7zip@1.0.0');
  const seven = fs.readdirSync(cache, { recursive: true }).find(name => /[\\/]7za\.exe$/i.test(name));
  assert.ok(seven, 'electron-builder 7za cache unavailable');
  const artifacts = ['We1Link.exe', 'resources/app.asar', 'resources/app.asar.unpacked/dist/We1Link.NetworkObserver.exe',
    ...['We1Link-LICENSE.txt', 'Campus-Link-LICENSE.txt', 'scu-net-auto-login-MIT.txt', 'README.md']
      .map(name => 'resources/app.asar.unpacked/assets/licenses/' + name)];
  const extract = spawnSync(path.join(cache, seven), ['x', '-y', '-o' + temp, setup, ...artifacts.map(s => path.normalize(s))],
    { windowsHide: true, encoding: 'utf8' });
  // 7za recognizes the embedded 7z payload. The NSIS wrapper has a trailing stub.
  if (extract.status !== 0 && !(extract.status === 1 && extract.stdout.includes('There are data after the end of archive'))) throw new Error(extract.stderr + extract.stdout);
  for (const item of artifacts) {
    const source = path.join(release, 'win-unpacked', item);
    const payload = fs.readFileSync(path.join(temp, item));
    assert.equal(sha(payload), sha(fs.readFileSync(source)), 'installer payload ' + item);
    if (item.endsWith('.exe')) assert.equal(payload.readUInt16LE(payload.readUInt32LE(60) + 4), 0x8664, 'PE x64 ' + item);
  }
  const observer = spawnSync(path.join(release, 'win-unpacked', artifacts[2]), [], { input: 'S\n', encoding: 'utf8', timeout: 10000, windowsHide: true });
  assert.equal(observer.status, 0);
  assert.match(observer.stdout, /^S\t/m);
  console.log('Observer emitted native snapshot. Event subscriptions', observer.stdout.split(/\r?\n/)[0]);
  const digest = sha(fs.readFileSync(setup));
  fs.writeFileSync(setup + '.sha256', digest + '  ' + file + '\n', 'ascii');
  console.log('Verified x64 release and embedded payload', file, digest);
} finally {
  if (path.dirname(temp) === os.tmpdir() && path.basename(temp).startsWith('we1link-check-')) fs.rmSync(temp, { recursive: true, force: true });
}
