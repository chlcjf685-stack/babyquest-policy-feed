// Collect only public policy data. Never print a credential, URL, response body,
// or raw network error. The application never receives the API key.
'use strict';
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const OUTPUT = path.join(__dirname, '..', 'assets', 'content', 'policy_snapshot.json');
const RELEVANT = /임신|임산부|임부|산모|출산|신생아|영유아|영아|육아|양육|부모급여|아동수당|첫만남|보육|아이돌봄|어린이집|난임|모유수유|산후|다자녀|예방접종|태아|임산|유아|아기|아동돌봄/;
const LIMIT = 500;
const MAX_PAGES = 100;
function fail(code) { throw new Error(code); }
function getKey() {
  let key = (process.env.BABYQUEST_PUBLIC_API_KEY || '').trim();
  // A long-running Windows worker may predate creation of the user variable.
  if (!key && process.platform === 'win32') {
    try {
      key = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        '[Environment]::GetEnvironmentVariable("BABYQUEST_PUBLIC_API_KEY","User")'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 5000 }).trim();
      if (key) console.log('Credential source: Windows user environment (value hidden).');
    } catch { fail('USER_ENVIRONMENT_UNAVAILABLE'); }
  } else if (key) console.log('Credential source: process environment (value hidden).');
  if (!key) fail('KEY_NOT_CONFIGURED');
  if (/%[\da-f]{2}/i.test(key)) {
    try { key = decodeURIComponent(key); } catch { fail('KEY_ENCODING_INVALID'); }
  }
  if (key.length > 512 || !/^[A-Za-z0-9+/=_-]+$/.test(key)) fail('KEY_FORMAT_INVALID');
  return key;
}
function requestPage(key, method, page, perPage, id) {
  if (!['serviceList', 'serviceDetail', 'supportConditions'].includes(method)) fail('UNSUPPORTED_METHOD');
  const url = new URL('https://api.odcloud.kr/api/gov24/v3/' + method);
  url.searchParams.set('page', String(page));
  url.searchParams.set('perPage', String(perPage));
  url.searchParams.set('returnType', 'JSON');
  if (id) url.searchParams.set('cond[서비스ID::EQ]', id);
  url.searchParams.set('serviceKey', key);
  return new Promise((resolve, reject) => {
    const error = code => reject(new Error(code));
    const req = https.get(url, { headers: { Accept: 'application/json' }, timeout: 15000 }, res => {
      if (res.statusCode !== 200) {
        res.resume();
        return error('HTTP_' + res.statusCode);
      }
      const parts = [];
      let length = 0;
      res.on('data', part => {
        length += part.length;
        if (length > 16 * 1024 * 1024) {
          error('RESPONSE_TOO_LARGE');
          req.destroy();
          return;
        }
        parts.push(part);
      });
      res.on('aborted', () => error('RESPONSE_ABORTED'));
      res.on('error', () => error('RESPONSE_ERROR'));
      res.on('end', () => {
        try {
          const r = JSON.parse(Buffer.concat(parts).toString('utf8'));
          if (!r || !Array.isArray(r.data) || r.page !== page ||
              !Number.isSafeInteger(r.currentCount) || r.currentCount !== r.data.length ||
              !Number.isSafeInteger(r.matchCount) || r.matchCount < 0 ||
              !Number.isSafeInteger(r.perPage) || r.perPage < 1 ||
              r.data.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
            return error('UNEXPECTED_API_SCHEMA');
          }
          resolve(r);
        } catch { error('INVALID_JSON'); }
      });
    });
    req.on('timeout', () => { error('NETWORK_TIMEOUT'); req.destroy(); });
    req.on('error', err => {
      const code = ['ENOTFOUND','EAI_AGAIN','ECONNRESET','ECONNREFUSED','ETIMEDOUT','CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(err.code) ? err.code : 'NETWORK_ERROR';
      error(code);
    });
  });
}
function normalizeText(value, key) {
  if (typeof value !== 'string') return '';
  // Data comes from a public API, but reject unexpected binary/oversized content.
  return value.replaceAll(key, '[redacted]').replace(/\u0000/g, '').trim().slice(0, 12000);
}
function govUrl(value, key) {
  if (typeof value !== 'string' || value.includes(key)) return '';
  try {
    const u = new URL(value);
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password ||
        !(u.hostname === 'gov.kr' || u.hostname.endsWith('.gov.kr') || u.hostname.endsWith('.go.kr')) ||
        [...u.searchParams.keys()].some(k => /key|token|auth/i.test(k))) return '';
    // Preserve an official HTTPS address only.
    u.protocol = 'https:';
    return u.toString();
  } catch { return ''; }
}
function mapRow(row, key) {
  const t = name => normalizeText(row[name], key);
  return {
    id: t('서비스ID'), title: t('서비스명'), type: t('지원유형'),
    summary: t('서비스목적요약'), eligibility: t('지원대상'), selection: t('선정기준'),
    benefit: t('지원내용'), applicationMethod: t('신청방법'), applicationPeriod: t('신청기한'),
    officialUrl: govUrl(row['상세조회URL'], key), agency: t('소관기관명'),
    agencyType: t('소관기관유형'), category: t('서비스분야'),
    contact: t('전화문의'), sourceUpdatedAt: t('수정일시')
  };
}
async function collect() {
  const key = getKey();
  // Verify credentials with a minimal request before bulk pagination.
  const first = await requestPage(key, 'serviceList', 1, 1);
  if (!first.currentCount || !first.data[0]['서비스ID'] || !first.data[0]['서비스명']) fail('NO_VALID_PUBLIC_RECORDS');
  console.log('serviceList: authenticated; matched count = ' + first.matchCount);
  if (process.argv.includes('--probe')) {
    const id = first.data[0]['서비스ID'];
    for (const method of ['serviceDetail', 'supportConditions']) {
      const r = await requestPage(key, method, 1, 1, id);
      console.log(method + ': HTTP 200, records = ' + r.currentCount);
    }
    return;
  }
  const all = new Map();
  let expected, pageSize, totalRows = 0, complete = false;
  const seen = new Set();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = await requestPage(key, 'serviceList', page, LIMIT);
    expected ??= r.matchCount;
    pageSize ??= r.perPage;
    if (expected !== r.matchCount || pageSize !== r.perPage || r.currentCount > pageSize ||
        r.currentCount !== Math.min(pageSize, Math.max(0, expected - totalRows))) fail('INCOMPLETE_OR_CHANGED_CATALOG');
    totalRows += r.currentCount;
    for (const row of r.data) {
      const item = mapRow(row, key);
      if (!item.id || !item.title || seen.has(item.id)) fail('INVALID_OR_DUPLICATE_SERVICE_ID');
      seen.add(item.id);
      if (RELEVANT.test(item.title)) all.set(item.id, item);
    }
    if (totalRows >= expected) { complete = true; break; }
    if (page % 10 === 0) console.log('Public catalog rows scanned: ' + totalRows);
  }
  if (!complete || totalRows !== expected || !all.size) fail('CATALOG_NOT_COMPLETE');
  const snapshot = {
    schemaVersion: 1, source: '행정안전부 대한민국 공공서비스(혜택) 정보',
    sourceUrl: 'https://www.data.go.kr/data/15113968/openapi.do',
    fetchedAt: new Date().toISOString(), catalogRows: totalRows,
    scope: '서비스명 육아 관련 키워드 기준 선별; 지원 자격 판정 아님',
    items: [...all.values()].sort((a,b) => a.title.localeCompare(b.title,'ko') || a.id.localeCompare(b.id))
  };
  const { compareSnapshots } = require('./policy_snapshot');
  let previous = null;
  if (fs.existsSync(OUTPUT)) {
    try { previous = JSON.parse(fs.readFileSync(OUTPUT, 'utf8')); }
    catch { fail('PREVIOUS_SNAPSHOT_UNREADABLE'); }
  }
  snapshot.changes = compareSnapshots(previous, snapshot);
  const output = JSON.stringify(snapshot, null, 2) + '\n';
  if (output.includes(key) || output.includes(encodeURIComponent(key))) fail('SECRET_IN_OUTPUT');
  const temp = OUTPUT + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(temp, output, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temp, OUTPUT);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
  console.log('SUCCESS: ' + snapshot.items.length + ' childcare-related public benefits; ' + totalRows + ' scanned; fetchedAt ' + snapshot.fetchedAt);
}
if (require.main === module) collect().catch(err => {
  // Never expose an arbitrary exception string: it could contain a URL or secret.
  const message = /^[A-Z0-9_]+$/.test(err.message || '') ? err.message : 'COLLECTION_FAILED';
  console.error('Policy refresh failed: ' + message + '. Existing snapshot retained.');
  process.exitCode = 1;
});
module.exports = { mapRow, govUrl };
