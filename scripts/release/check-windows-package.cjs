'use strict';

// Static verification only. Extract the embedded archive without starting setup.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const asar = require('@electron/asar');
const { getPath7za } = require('app-builder-lib/out/toolsets/7zip');
const root = path.resolve(__dirname, '../..');
const { version } = require('../../package.json');
const repair = process.argv.includes('--fix1');
const release = path.join(root, repair ? 'artifacts/v1.2.1/fix1/package' : 'release');
const hash = contents => crypto.createHash('sha256').update(contents).digest('hex');

async function verify() {
  const name = 'We1Link-Setup-' + version + '.exe';
  const installer = path.join(release, name);
  const bytes = fs.readFileSync(installer);
  assert.equal(bytes.toString('ascii', 0, 2), 'MZ');
  assert.equal(bytes.readUInt32LE(bytes.readUInt32LE(60)), 0x4550);
  assert.ok(bytes.includes(Buffer.from('NullsoftInst')));
  const work = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'wl-package-'));
  try {
    const archive = path.join(work, 'app.7z');
    const start = bytes.indexOf(Buffer.from('377abcaf271c', 'hex'));
    assert.ok(start > 0);
    const end = start + 32 + Number(bytes.readBigUInt64LE(start + 12) + bytes.readBigUInt64LE(start + 20));
    assert.ok(end < bytes.length && end - start > 50000000);
    fs.writeFileSync(archive, bytes.subarray(start, end));
    const seven = await getPath7za();
    execFileSync(seven, ['t', archive], { windowsHide: true, stdio: 'inherit' });
    execFileSync(seven, ['x', archive, '-o' + work, '-y'], { windowsHide: true, stdio: 'inherit' });
    const file = name => fs.readFileSync(path.join(work, name));
    const exe = file('We1Link.exe');
    assert.equal(exe.readUInt16LE(exe.readUInt32LE(60) + 4), 0x8664);
    assert.deepEqual(file('resources/app.asar.unpacked/dist/We1Link.NetworkObserver.exe'), fs.readFileSync(path.join(root, 'dist/We1Link.NetworkObserver.exe')));
    const pkg = path.join(work, 'resources/app.asar');
    const entries = asar.listPackage(pkg).map(v => v.replaceAll('\\', '/'));
    assert.ok(!entries.some(v => /(^|\/)(?:\.env[^/]*|online-server|preview-window.cjs|we1link-upgrade.ini|upgrade-notice.json|[^/]*\.pfx)$/.test(v)));
    assert.equal(JSON.parse(asar.extractFile(pkg, 'package.json').toString()).version, version);
    for (const item of ['electron/upgrade-notice.cjs', 'electron/notice-reminders.cjs', 'electron/main.cjs', 'electron/preload.cjs', 'dist/index.html',
      ...fs.readdirSync(path.join(root, 'dist/assets')).map(name => 'dist/assets/' + name)]) {
      assert.equal(hash(asar.extractFile(pkg, path.normalize(item))), hash(fs.readFileSync(path.join(root, item))), item);
    }
    const files = fs.readdirSync(work, { recursive: true }).filter(entry => entry !== 'app.7z' && fs.statSync(path.join(work, entry)).isFile());
    for (const entry of files) {
      assert.equal(hash(file(entry)), hash(fs.readFileSync(path.join(release, 'win-unpacked', entry))), entry);
    }
    const sha = hash(bytes);
    fs.writeFileSync(installer + '.sha256', sha + '  ' + name + '\n');
    assert.equal(hash(fs.readFileSync(installer)), sha);
    if (repair) {
      assert.equal(version, '1.2.1');
      const fixName = name.replace(/\.exe$/, '-Fix1.exe');
      const dest = path.join(root, 'release', fixName);
      // Re-running verification is safe. Never overwrite an earlier package.
      for (const ext of ['', '.blockmap']) {
        if (!fs.existsSync(dest + ext)) fs.copyFileSync(installer + ext, dest + ext, fs.constants.COPYFILE_EXCL);
        assert.equal(hash(fs.readFileSync(dest + ext)), hash(fs.readFileSync(installer + ext)));
      }
      const checksum = sha + '  ' + fixName + '\n';
      if (!fs.existsSync(dest + '.sha256')) fs.writeFileSync(dest + '.sha256', checksum, { flag:'wx' });
      assert.equal(fs.readFileSync(dest + '.sha256','utf8'), checksum);
    }
    console.log(JSON.stringify({ version, arch: 'x64', sha, installerSize: bytes.length, payloadFiles: files.length, asarEntries: entries.length }));
  } finally {
    if (path.dirname(work) === require('node:os').tmpdir() && /^wl-package-\w+$/.test(path.basename(work))) {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
