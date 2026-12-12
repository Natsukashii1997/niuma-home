// #128 页面打开计数：只记页面名和时间，60 秒去重，无头浏览器打标记；汇总按北京时间算天数。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPageViewRecorder } from '../server/page-views.mjs';
import { summarize, KNOWN_PAGES } from '../scripts/page-usage.mjs';

const req = (page, { method = 'GET', ua = 'Mozilla/5.0 Chrome/140' } = {}) => ({ method, headers: { ...(page !== undefined && { 'x-niuma-page': page }), 'user-agent': ua } });

test('记页面打开：只认合法页面名与 GET，同页 60 秒内只记一次，无头浏览器打标记', async () => {
  let at = Date.parse('2026-12-12T09:00:00+08:00'); const lines = [];
  const record = createPageViewRecorder({ now: () => at, write: async (file, line) => { lines.push(JSON.parse(line)); } });
  assert.equal(record(req('home')), true);
  assert.equal(record(req('home')), false, '60 秒内同页不重复记');
  assert.equal(record(req('marketing/prices')), true);
  for (const bad of [undefined, '', 'pm/abc123', '../etc', 'a/b/c', 'Home', 'x'.repeat(40)]) assert.equal(record(req(bad)), false, String(bad));
  assert.equal(record(req('kb', { method: 'POST' })), false);
  assert.equal(record(req('home', { ua: 'Mozilla/5.0 HeadlessChrome/140' })), true, '无头浏览器单独计');
  at += 60_000;
  assert.equal(record(req('home')), true);
  assert.deepEqual(lines.map(l => [l.page, !!l.headless]), [['home', false], ['marketing/prices', false], ['home', true], ['home', false]]);
  assert.deepEqual(Object.keys(lines[0]).sort(), ['at', 'page']);
});

test('写不进日志不影响请求', async () => {
  const record = createPageViewRecorder({ write: async () => { throw new Error('磁盘满'); } });
  const errors = [], original = console.error; console.error = (...a) => errors.push(a.join(' '));
  try { assert.equal(record(req('home')), true); await new Promise(r => setImmediate(r)); } finally { console.error = original; }
  assert.match(errors[0], /页面打开计数写入失败/);
});

test('汇总：按北京时间算天数，默认去掉无头浏览器，没打开过的已知页面记 0，坏行跳过', () => {
  const now = Date.parse('2026-12-20T12:00:00+08:00');
  const lines = [
    JSON.stringify({ at: '2026-12-18T16:30:00.000Z', page: 'home' }), // 北京 12-19 00:30
    JSON.stringify({ at: '2026-12-19T02:00:00.000Z', page: 'home' }), // 北京 12-19 10:00，同一天
    JSON.stringify({ at: '2026-12-20T01:00:00.000Z', page: 'home' }),
    JSON.stringify({ at: '2026-12-20T01:00:00.000Z', page: 'kb', headless: true }),
    JSON.stringify({ at: '2026-11-01T01:00:00.000Z', page: 'pm' }), // 超出 14 天
    '{坏行',
  ];
  const rows = summarize(lines, { now });
  assert.deepEqual(rows[0], { page: 'home', days: 2, opens: 3, last: '2026-12-20 09:00' });
  assert.equal(rows.find(r => r.page === 'kb').opens, 0);
  assert.equal(rows.find(r => r.page === 'pm').opens, 0);
  assert.equal(summarize(lines, { now, withHeadless: true }).find(r => r.page === 'kb').opens, 1);
  assert.equal(rows.length, KNOWN_PAGES.length);
});

test('已知页面清单和冒烟路由一致', () => {
  const text = readFileSync(new URL('../scripts/smoke-pages.mjs', import.meta.url), 'utf8');
  const routes = JSON.parse(text.match(/const ROUTES = (\[[\s\S]*?\]);/)[1]);
  const pages = [...new Set(routes.map(r => r.split('/').slice(0, 2).join('/') || 'home'))];
  assert.deepEqual([...pages].sort(), [...KNOWN_PAGES].sort());
});

test('前端页面名：只取路由前两段里的英文段，编号、月份、中文不带；后台标签不带', async t => {
  const { pageHeader } = await import('../src/api.js');
  const saved = { location: globalThis.location, document: globalThis.document };
  t.after(() => { globalThis.location = saved.location; globalThis.document = saved.document; if (!saved.location) delete globalThis.location; if (!saved.document) delete globalThis.document; });
  globalThis.document = { visibilityState: 'visible' };
  const page = hash => { globalThis.location = { hash }; return pageHeader()['x-niuma-page']; };
  assert.equal(page(''), 'home');
  assert.equal(page('#/'), 'home');
  assert.equal(page('#/pm'), 'pm');
  assert.equal(page('#/marketing/plans/2026-09/%E5%A4%A7%E5%AD%A6'), 'marketing/plans');
  assert.equal(page('#/user/timeline/anomalies'), 'user/timeline');
  assert.equal(page('#/projects/rec123?x=1'), 'projects');
  globalThis.document = { visibilityState: 'hidden' };
  assert.deepEqual(pageHeader(), {});
});
