'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {compareSnapshots, validSnapshot} = require('./policy_snapshot');
const item = (id,title,benefit='') => ({id,title,benefit});
const snapshot = (items,fetchedAt='2026-12-17T00:00:00.000Z',catalogRows=20) =>
  ({schemaVersion:1,fetchedAt,catalogRows,items});
const before = snapshot([item('a','출산','100'),item('b','육아'),item('c','보육')]);
const after = snapshot([item('a','출산','200'),item('b','육아'),item('d','신생아')],
  '2026-12-18T00:00:00.000Z');
test('compare new, updated, unchanged and absent by source ID', () => {
  const changes=compareSnapshots(before,after);
  assert.deepEqual(changes.added,['d']);
  assert.deepEqual(changes.updated,[{id:'a',fields:['benefit']}]);
  assert.deepEqual(changes.notInLatest,['c']);
  assert.equal(changes.unchangedCount,1);
  assert.equal(changes.previousFetchedAt,before.fetchedAt);
});
test('first collection never labels everything new', () => {
  const c=compareSnapshots(null,after);
  assert.equal(c.status,'no_baseline');
  assert.deepEqual(c.added,[]);
});
test('reject duplicated ids and invalid timestamp', () => {
  assert.equal(validSnapshot(snapshot([item('a','출산'),item('a','보육')])),false);
  assert.equal(validSnapshot(snapshot([item('a','출산')],'invalid')),false);
  assert.throws(()=>compareSnapshots(before,snapshot([])),/INVALID_NEW_SNAPSHOT/);
});
test('reject rollback and suspicious removal', () => {
  assert.throws(()=>compareSnapshots(before,before),/NON_MONOTONIC_SNAPSHOT/);
  assert.throws(()=>compareSnapshots(before,snapshot([item('a','출산')],
    '2026-12-18T00:00:00.000Z')),/SUSPICIOUS_CATALOG_SHRINK/);
  assert.throws(()=>compareSnapshots(before,{...after,catalogRows:10}),/SUSPICIOUS_CATALOG_SHRINK/);
});
test('stable result ignores item order', () => {
  const c=compareSnapshots(before,{...after,items:after.items.slice().reverse()});
  assert.deepEqual(c,compareSnapshots(before,after));
});
