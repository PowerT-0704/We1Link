'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { UpgradeNotice } = require('../electron/upgrade-notice.cjs');
const { journalEntries, upgradeEntries } = require('../src/journal.ts');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'we1link-upgrade-'));
  const resources = path.join(directory, 'resources');
  fs.mkdirSync(resources);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const marker = path.join(resources, 'we1link-upgrade.ini');
  const write = (from, to) => fs.writeFileSync(marker, '[Upgrade]\r\nFrom=' + from + '\r\nTo=' + to + '\r\n', 'ascii');
  const start = (version = '1.2.1', freshInstall = false) => new UpgradeNotice({ directory, resources, version, freshInstall });
  return { directory, write, start };
}

test('offline release notes are ordered, unique and only cover the upgraded interval', () => {
  const versions = journalEntries.map(entry => entry.version);
  assert.deepEqual(versions, [...new Set(versions)].sort((a, b) => b.localeCompare(a, 'en', { numeric: true })));
  assert.deepEqual(upgradeEntries('1.2.0', '1.2.1').map(entry => entry.version), ['1.2.1']);
  assert.deepEqual(upgradeEntries('1.1.1', '1.2.1').map(entry => entry.version), ['1.2.1', '1.2.0']);
  assert.deepEqual(upgradeEntries('1.2.9', '1.3.4').map(entry => entry.version),
    ['1.3.4', '1.3.3', '1.3.2', '1.3.1', '1.3.0', '1.2.10']);
  assert.deepEqual(upgradeEntries('1.3.3', '1.3.4').map(entry => entry.version), ['1.3.4']);
  assert.deepEqual(upgradeEntries('1.2.1', '1.2.1'), []);
  assert.deepEqual(upgradeEntries('1.2.1', '1.0.0'), []);
});

test('an exact installer transition survives hidden launches, renderer refreshes and restarts until confirmed', t => {
  const { write, start } = fixture(t);
  write('1.2.0', '1.2.1');
  const before = start();
  const expected = { from: '1.2.0', to: '1.2.1' };
  assert.deepEqual(before.pending(), expected);
  assert.deepEqual(before.pending(), expected);
  assert.equal(before.acknowledge('1.2.0'), false);
  const next = start();
  assert.deepEqual(next.pending(), expected);
  assert.equal(next.acknowledge('1.2.1'), true);
  assert.equal(next.acknowledge('1.2.1'), false);
  assert.equal(start().pending(), null);
});

for (const [label, from, to, fresh] of [
  ['clean user', '1.2.0', '1.2.1', true], ['no previous version'], ['same version', '1.2.1', '1.2.1'],
  ['downgrade', '1.3.0', '1.2.1'], ['other installer', '1.1.0', '1.2.0'],
  ['invalid version', '01.2.0', '1.2.1'], ['injected marker', '1.2.0\r\nFrom=1.1.1', '1.2.1'],
]) {
  test(label + ' does not announce an unproven upgrade', t => {
    const { write, start } = fixture(t);
    if (from) write(from, to);
    assert.equal(start('1.2.1', fresh).pending(), null);
    assert.equal(start().pending(), null);
  });
}

test('a skipped release is combined with unconfirmed history and rollback never lowers the saved version', t => {
  const { start } = fixture(t);
  assert.equal(start('1.1.1').pending(), null);
  assert.deepEqual(start('1.2.0').pending(), { from: '1.1.1', to: '1.2.0' });
  assert.equal(start('1.1.0').pending(), null);
  const current = start('1.2.1');
  assert.deepEqual(current.pending(), { from: '1.1.1', to: '1.2.1' });
  assert.equal(current.acknowledge('1.2.1'), true);
  assert.equal(start('1.1.1').pending(), null);
  assert.equal(start('1.2.1').pending(), null);
  assert.deepEqual(start('1.10.0').pending(), { from: '1.2.1', to: '1.10.0' });
});

test('corrupt history and unavailable storage do not block startup or replay old markers', t => {
  const { write, start, directory } = fixture(t);
  write('1.2.0', '1.2.1');
  fs.writeFileSync(path.join(directory, 'upgrade-notice.json'), '{');
  assert.equal(start().pending(), null);
  const file = path.join(directory, 'upgrade-notice.json');
  assert.equal(new UpgradeNotice({ directory: file, resources: directory, version: '1.2.1' }).pending(), null);
});
