import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { openDb } from '../server/db.mjs';
import { match, unmatched } from '../server/http.mjs';
import { appRoutes } from '../server/app-routes.mjs';

const API_METHOD_PATH = /\b(GET|POST|PUT|PATCH|DELETE)\s+`?(\/api\/[^\s`|]*)/g;
const PARAMETER_EXAMPLES = { month: '2026-11', line: '大学辅导', id: 'x1', tool: 'tool', key: 'key', file: 'file.png', imageId: 'img1', requestId: 'request1', kind: 'kind', operationId: 'op1' };

// 读取接口文档中的方法与路径；查询串、可选查询片段不参与路由匹配。
function documentedApiRoutes(source) {
  const found = new Map();
  API_METHOD_PATH.lastIndex = 0;
  let item;
  while ((item = API_METHOD_PATH.exec(source))) {
    let path = item[2].replace(/\[[^\]]*\].*$/, '').replace(/[),.;]+$/, '').split('?')[0];
    path = path.replace(/:([A-Za-z_]\w*)/g, (_, key) => PARAMETER_EXAMPLES[key] || 'x1');
    found.set(`${item[1]} ${path}`, { method: item[1], path });
    const alternative = source.slice(API_METHOD_PATH.lastIndex).match(/^\|([A-Za-z0-9_-]+)/);
    if (alternative) {
      const altPath = `${path.slice(0, path.lastIndexOf('/') + 1)}${alternative[1]}`;
      found.set(`${item[1]} ${altPath}`, { method: item[1], path: altPath });
    }
  }
  return [...found.values()];
}

function unmatchedDocumentedRoutes(source, routes) {
  return documentedApiRoutes(source).filter(({ method, path }) => !match(routes, method, path));
}

// 文档保留的历史接口：下线原因与文档章节同步，不能用宽泛规则排除。
const excludedDocumentedRoutes = [
  { method: 'GET', path: '/api/v3/needs', reason: '需求推导接口已于 #84 下线，文档历史节保留记录。' },
  { method: 'POST', path: '/api/v3/needs/x1/preview', reason: '需求推导接口已于 #84 下线，文档历史节保留记录。' },
  { method: 'POST', path: '/api/v3/needs/x1/adopt', reason: '需求推导接口已于 #84 下线，文档历史节保留记录。' },
  { method: 'PATCH', path: '/api/v3/needs/x1/strategy', reason: '需求推导接口已于 #84 下线，文档历史节保留记录。' },
  { method: 'GET', path: '/api/v3/manual-needs', reason: '手写需求草稿接口已于 #84 下线，文档历史节保留记录。' },
  { method: 'POST', path: '/api/v3/manual-needs/preview', reason: '手写需求草稿接口已于 #84 下线，文档历史节保留记录。' },
  { method: 'POST', path: '/api/v3/manual-needs/x1/remove-preview', reason: '手写需求草稿接口已于 #84 下线，文档历史节保留记录。' },
  { method: 'POST', path: '/api/v3/manual-needs/confirm', reason: '手写需求草稿接口已于 #84 下线，文档历史节保留记录。' },
  { method: 'POST', path: '/api/v3/needs/x1/strategy/export-preview', reason: '需求策略导出接口已于 #88 下线，文档历史节保留记录。' },
  { method: 'POST', path: '/api/v3/needs/x1/strategy/export', reason: '需求策略导出接口已于 #88 下线，文档历史节保留记录。' },
  { method: 'GET', path: '/api/v3/needs/x1/strategy/exports/op1', reason: '需求策略导出接口已于 #88 下线，文档历史节保留记录。' },
  { method: 'POST', path: '/api/v3/needs/x1/strategy/exports/op1/reconcile', reason: '需求策略导出接口已于 #88 下线，文档历史节保留记录。' },
];

// 路由按注册顺序取第一个匹配（http.mjs 的 match）。这里用完整路由表查两件事：没有重复注册；每条路由用自己的样例路径都能命中自己，
// 即没有被排在前面的路由抢走（L-20 那类问题，#74）。新增路由组后不用改这个测试。
test('完整路由表：没有重复的「方法 + 路径」，每条路由都能命中自己', t => {
  assert.ok(process.env.WORKDESK_DATA_DIR, '必须使用隔离数据');
  const dir = mkdtempSync(path.join(process.env.WORKDESK_DATA_DIR, 'app-routes-')), db = openDb(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const all = appRoutes(db), keys = all.map(r => `${r.method} ${r.pattern}`);
  assert.ok(all.length > 150, `路由数异常：${all.length}`);
  assert.deepEqual(keys.filter((key, i) => keys.indexOf(key) !== i), [], '重复注册');
  const shadowed = all.filter(r => match(all, r.method, r.pattern.replace(/:(\w+)/g, 'x1'))?.handler !== r.handler).map(r => `${r.method} ${r.pattern}`);
  assert.deepEqual(shadowed, [], '被前面的路由抢走');
});

test('API 文档中的在用接口都已接入完整路由表', t => {
  assert.ok(process.env.WORKDESK_DATA_DIR, '必须使用隔离数据');
  const dir = mkdtempSync(path.join(process.env.WORKDESK_DATA_DIR, 'documented-api-routes-')), db = openDb(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const routes = appRoutes(db), source = readFileSync(new URL('../docs/API.md', import.meta.url), 'utf8');
  const documented = documentedApiRoutes(source), documentedKeys = new Set(documented.map(({ method, path }) => `${method} ${path}`));
  for (const excluded of excludedDocumentedRoutes) {
    const key = `${excluded.method} ${excluded.path}`;
    assert.ok(documentedKeys.has(key), `排除项已不在文档中：${key}`);
    assert.equal(match(routes, excluded.method, excluded.path), null, `排除项仍命中 appRoutes：${key}（${excluded.reason}）`);
  }
  const excludedKeys = new Set(excludedDocumentedRoutes.map(({ method, path }) => `${method} ${path}`));
  const missing = unmatchedDocumentedRoutes(source, routes).filter(({ method, path }) => !excludedKeys.has(`${method} ${path}`));
  assert.deepEqual(missing, [], `文档接口没有接入 appRoutes：${missing.map(({ method, path }) => `${method} ${path}`).join('、')}`);
});

test('API 文档路由检查能报出未注册的新接口', () => {
  const synthetic = '新增接口：`GET /api/v3/__not_registered__`';
  assert.deepEqual(unmatchedDocumentedRoutes(synthetic, []), [
    { method: 'GET', path: '/api/v3/__not_registered__' },
  ]);
});

// #84（2026-11-20）需求推导与手写草稿两组接口下线；#88（2026-11-21）策略导出那组也下线。
test('完整路由表：下线的 12 条需求接口匹配不到并回 501', t => {
  assert.ok(process.env.WORKDESK_DATA_DIR, '必须使用隔离数据');
  const dir = mkdtempSync(path.join(process.env.WORKDESK_DATA_DIR, 'app-routes-needs-')), db = openDb(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const all = appRoutes(db);
  const removed = [
    ['GET', '/api/v3/needs'], ['POST', '/api/v3/needs/n1/preview'], ['POST', '/api/v3/needs/n1/adopt'], ['PATCH', '/api/v3/needs/n1/strategy'],
    ['GET', '/api/v3/manual-needs'], ['POST', '/api/v3/manual-needs/preview'], ['POST', '/api/v3/manual-needs/m1/remove-preview'], ['POST', '/api/v3/manual-needs/confirm'],
    ['POST', '/api/v3/needs/n1/strategy/export-preview'], ['POST', '/api/v3/needs/n1/strategy/export'],
    ['GET', '/api/v3/needs/n1/strategy/exports/op1'], ['POST', '/api/v3/needs/n1/strategy/exports/op1/reconcile'],
  ];
  for (const [method, pathname] of removed) {
    assert.equal(match(all, method, pathname), null, `${method} ${pathname} 应已下线`);
    let status; unmatched(method, pathname)({}, { writeHead: code => { status = code; }, end() {} });
    assert.equal(status, 501, `${method} ${pathname} 走 v3 兜底`);
  }
});
