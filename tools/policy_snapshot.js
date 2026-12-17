'use strict';
// Pure, offline comparison of validated public snapshots. Source absence is
// not proof that a benefit has legally ended.
const FIELDS = Object.freeze(['title','type','summary','eligibility','selection',
  'benefit','applicationMethod','applicationPeriod','officialUrl','agency',
  'agencyType','category','contact','sourceUpdatedAt']);
function validSnapshot(s) {
  if (!s || s.schemaVersion !== 1 || !Array.isArray(s.items) ||
      !Number.isSafeInteger(s.catalogRows) || s.catalogRows < s.items.length ||
      !s.items.length || typeof s.fetchedAt !== 'string' ||
      !Number.isFinite(Date.parse(s.fetchedAt))) return false;
  const ids = new Set();
  for (const i of s.items) {
    if (!i || typeof i.id !== 'string' || !i.id.trim() ||
        typeof i.title !== 'string' || !i.title.trim() || ids.has(i.id) ||
        FIELDS.some(f => i[f] != null && typeof i[f] !== 'string')) return false;
    ids.add(i.id);
  }
  return true;
}
function compareSnapshots(previous, next) {
  if (!validSnapshot(next)) throw new Error('INVALID_NEW_SNAPSHOT');
  if (!validSnapshot(previous)) return {
    status: 'no_baseline', previousFetchedAt: null, added: [], updated: [],
    notInLatest: [], unchangedCount: 0,
  };
  if (Date.parse(next.fetchedAt) <= Date.parse(previous.fetchedAt)) {
    throw new Error('NON_MONOTONIC_SNAPSHOT');
  }
  // A large sudden drop can be caused by upstream changes or bad filtering.
  // Preserve last known-good data pending investigation rather than publish.
  if (next.catalogRows < previous.catalogRows * 0.7 ||
      next.items.length < previous.items.length * 0.5) {
    throw new Error('SUSPICIOUS_CATALOG_SHRINK');
  }
  const old = new Map(previous.items.map(i => [i.id, i]));
  const fresh = new Map(next.items.map(i => [i.id, i]));
  const added = [], updated = [], notInLatest = [];
  let unchangedCount = 0;
  for (const [id, item] of fresh) {
    const prev = old.get(id);
    if (!prev) added.push(id);
    else {
      const fields = FIELDS.filter(f => (prev[f] ?? '') !== (item[f] ?? ''));
      if (fields.length) updated.push({id, fields});
      else unchangedCount++;
    }
  }
  for (const id of old.keys()) if (!fresh.has(id)) notInLatest.push(id);
  return {status:'compared',previousFetchedAt:previous.fetchedAt,
    added:added.sort(),updated:updated.sort((a,b)=>a.id.localeCompare(b.id)),
    notInLatest:notInLatest.sort(),unchangedCount};
}
module.exports = {compareSnapshots,validSnapshot};
