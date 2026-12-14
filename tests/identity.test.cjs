'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { campusNotes, noteForWindow } = require('../src/campusNotes.ts');
const { firstRelease, journalEntries } = require('../src/journal.ts');
const manifest = require('../package.json');
const { releaseNotes } = require('../scripts/release/publish.cjs');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
function storage() {
  const entries = new Map();
  return { getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value) };
}

test('personal attribution and MIT text agree across the project and release metadata', () => {
  assert.equal(manifest.author, 'PowerT0704');
  assert.equal(manifest.build.copyright, '© 2026 PowerT0704');
  assert.equal(manifest.license, 'MIT');
  const license = read('LICENSE');
  assert.match(license, /Copyright \(c\) 2026 PowerT0704\n/);
  assert.equal(read('assets/licenses/We1Link-LICENSE.txt'), license);
  assert.ok(manifest.build.asarUnpack.includes('assets/licenses/**/*'));
  assert.match(read('assets/licenses/Campus-Link-LICENSE.txt'), /NingMeng123/);
  assert.match(read('assets/licenses/scu-net-auto-login-MIT.txt'), /LFWQSP2641/);
  const generated = releaseNotes(manifest.version, []);
  assert.ok(generated.includes(manifest.build.productName));
  assert.ok(generated.includes(manifest.author));
  assert.doesNotMatch(generated, /NingMeng123|Campus Link|开发团队/);
});

test('first release announcement and journal share the same feature list', () => {
  assert.equal(journalEntries[0].version, manifest.version);
  assert.equal(journalEntries.find(entry => entry.version === '0.1.0'), firstRelease);
  assert.ok(journalEntries.every(entry => !('history' in entry) && !('scope' in entry)));
  const log = read('CHANGELOG.md').split('## v0.1.0')[1];
  assert.match(log, /首版公告/);
  assert.equal(firstRelease.items.length, 9);
  for (const item of firstRelease.items) assert.ok(log.includes(item));
  assert.doesNotMatch(firstRelease.items.join(' '), /岚连|重要更新回顾/);
});

test('all 14 two-line notes are distinct and fit the sidebar copy budget', () => {
  assert.equal(campusNotes.length, 14);
  assert.equal(new Set(campusNotes.map(lines => lines.join(' '))).size, 14);
  for (const lines of campusNotes) {
    assert.equal(lines.length, 2);
    for (const line of lines) assert.match(line, /^[^。\r\n]{1,9}$/u);
  }
});

test('a window keeps its note, and all other notes are reachable on the next window', () => {
  const count = campusNotes.length;
  for (let previous = 0; previous < count; previous++) {
    const choices = new Set();
    for (let draw = 0; draw < count - 1; draw++) {
      const localStorage = storage();
      const initial = { localStorage, sessionStorage: storage() };
      const first = noteForWindow(initial, () => previous / count);
      assert.equal(first, campusNotes[previous]);
      assert.equal(noteForWindow(initial, () => assert.fail('same window redrew')), first);
      const next = noteForWindow({ localStorage, sessionStorage: storage() }, () => (draw + 0.5) / (count - 1));
      assert.notEqual(next, first);
      choices.add(next);
    }
    assert.equal(choices.size, count - 1);
  }
});

test('sidebar remains usable when browser storage is unavailable', () => {
  const blocked = { get sessionStorage() { throw new Error('unavailable'); } };
  assert.equal(noteForWindow(blocked, () => 0), campusNotes[0]);
});
