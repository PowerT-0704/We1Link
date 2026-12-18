'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertJournal } = require('./build.cjs');
const { journalEntries } = require('../../src/journal.ts');
const { version } = require('../../package.json');

test('bundled upgrade notes are complete and match the package before release', () => {
  assert.doesNotThrow(() => assertJournal(version, journalEntries));
  for (const bad of [[], journalEntries.slice(1), [...journalEntries, journalEntries.at(-1)],
    [{ ...journalEntries[0], items: [' '] }], [{ ...journalEntries[0], title: '' }]]) {
    assert.throws(() => assertJournal(version, bad), /journal/);
  }
});
