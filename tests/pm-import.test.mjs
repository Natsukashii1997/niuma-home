import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { openDb } from '../server/db.mjs';
import { match } from '../server/http.mjs';
import { createPmStore } from '../server/pm-store.mjs';
import { pmRoutes } from '../server/routes/pm.mjs';
import { buildPreview } from '../scripts/pm-migration-preview.mjs';

// 门 B 迁移入库（先出页面的合并做法）：页面看入库预览 → 带指纹确认 → 两个项目入正式库；和预览的试建是同一段代码。
const okEv = (p, extra = {}) => ({ sourceSystem: '本地文件', locator: { path: p, line: 1 }, occurredAt: '2026-11-20', excerpt: '原文', ...extra });
const parts = () => [
  { project: '企微侧边栏', sources: [{ name: '档案', path: '/x/档案.md' }], items: [
    { key: 'p', object: 'project', values: { name: '企微侧边栏', kind: '功能型' }, evidence: okEv('/x/档案.md'), tier: '已确认' },
    { key: 'ph1', object: 'phase', values: { name: 'V1.1 今日待办', seq: 1, status: '进行中' }, evidence: okEv('/x/档案.md'), tier: '待验证' },
    { key: 'm1', object: 'requirement', values: { level: '模块', title: '学情分析' }, evidence: okEv('/x/档案.md'), tier: '待验证' },
    { key: 'm1.f1', object: 'requirement', values: { level: '功能点', title: '画像' }, refs: { requirement: 'm1' }, evidence: okEv('/x/档案.md'), tier: '已确认' },
    { key: 'bad', object: 'requirement', values: { level: '小需求', title: '无主' }, refs: { requirement: '不存在' }, evidence: okEv('/x/档案.md'), tier: '待验证' },
    { key: 'e1', object: 'event', values: { type: '回填', summary: '画像上线', occurredAt: '2026-11-25' }, refs: { requirement: 'm1.f1' }, evidence: okEv('/x/卡片.json'), tier: '待验证' },
  ], conflicts: [{ about: '班主任端开放时间', sides: [{ value: '12-31', key: 'a' }, { value: '11-25', key: 'b' }] }], unknowns: [{ about: '版本待定', why: '没排期' }] },
  { project: '中台数据看板', sources: [], items: [
    { key: 'M-01', object: 'metric', values: { code: '1', name: '成交金额', status: '评审中' }, evidence: okEv('/x/定稿.md'), tier: '已确认' },
    { key: '对账:1', object: 'metric_check', values: { period: '2026-10', conclusion: '一致', diff: '0' }, refs: { metric: 'M-01' }, evidence: okEv('/x/对账.xlsx'), tier: '待验证' },
  ], conflicts: [], unknowns: [] },
];

async function setup(t, { preview = buildPreview(parts()) } = {}) {
  assert.ok(process.env.WORKDESK_DATA_DIR);
  const dir = mkdtempSync(path.join(process.env.WORKDESK_DATA_DIR, 'pm-import-')), db = openDb(dir);
  const file = path.join(dir, '迁移预览.json');
  if (preview) writeFileSync(file, JSON.stringify(preview, null, 1));
  const pm = createPmStore(db);
  const routes = pmRoutes({ pm }, { importFile: file });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const found = match(routes, req.method, url.pathname);
    if (!found) { res.writeHead(404); return res.end('{}'); }
    await found.handler(req, res, { params: found.params, url });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, body) => fetch(base + p, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }) })
    .then(async r => ({ status: r.status, body: await r.json() }));
  return { db, pm, call, file };
}

test('入库预览：没有文件时说明没有；有文件时列每个项目要建的条数、档位、冲突、未知和试建不成的条目', async t => {
  const none = await setup(t, { preview: null });
  assert.equal((await none.call('GET', '/api/v3/pm/import')).body.available, false);
  const { call } = await setup(t);
  const s = (await call('GET', '/api/v3/pm/import')).body;
  assert.equal(s.available, true);
  assert.match(s.token, /^[0-9a-f]{64}$/);
  const [side, board] = s.projects;
  assert.equal(side.project, '企微侧边栏');
  assert.equal(side.imported, false);
  assert.equal(side.fresh, 6);
  assert.deepEqual(side.byObject, { event: 1, phase: 1, project: 1, requirement: 3 });
  assert.equal(side.conflicts, 1);
  assert.equal(side.unknowns, 1);
  assert.ok(side.problems.some(p => p.at.endsWith('｜bad')));
  assert.deepEqual(board.byObject, { metric: 1, metric_check: 1 });
});

test('确认入库：指纹对不上 409；对上了两个项目入库，需求树、事件挂到对象、冲突记成事件、已确认证据核实人是常浩；建不成的跳过；不重复入库', async t => {
  const { db, pm, call } = await setup(t);
  const s = (await call('GET', '/api/v3/pm/import')).body;
  const stale = await call('POST', '/api/v3/pm/import/confirm', { token: 'x'.repeat(64) });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, 'PM_STALE');
  assert.equal(pm.projects().length, 0);

  const r = await call('POST', '/api/v3/pm/import/confirm', { token: s.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.results.map(x => x.project), ['企微侧边栏', '中台数据看板']);
  const [side] = r.body.results;
  assert.ok(side.problems.some(p => p.at.endsWith('｜bad')));
  const projects = pm.projects();
  assert.deepEqual(projects.map(p => p.name), ['企微侧边栏', '中台数据看板']);
  const one = pm.project(projects[0].id);
  assert.equal(one.kind, '功能型');
  assert.equal(one.phases[0].name, 'V1.1 今日待办');
  assert.equal(one.requirements.length, 1);
  assert.equal(one.requirements[0].title, '学情分析');
  assert.deepEqual(one.requirements[0].children.map(c => c.title), ['画像']);
  // 页面标档位、点「出处」：已确认的条目档位是已确认，待验证的照旧；出处带定位和摘录。
  const leaf = one.requirements[0].children[0];
  assert.equal(leaf.assurance, '已确认');
  assert.equal(one.requirements[0].assurance, '待验证');
  assert.equal(one.phases[0].assurance, '待验证');
  const src = (await call('GET', `/api/v3/pm/evidence?targetType=requirement&targetId=${leaf.id}`)).body;
  assert.deepEqual(src.map(e => [e.sourceSystem, e.locator.path, e.excerpt, e.tier, e.verifiedBy]), [['本地文件', '/x/档案.md', '原文', '已确认', '常浩']]);
  assert.equal((await call('GET', '/api/v3/pm/evidence?targetType=requirement')).status, 400);
  const events = pm.events(projects[0].id);
  const filled = events.find(e => e.summary === '画像上线');
  assert.equal(filled.target_type, 'requirement');
  assert.equal(filled.target_id, one.requirements[0].children[0].id);
  assert.equal(filled.occurred_at.slice(0, 10), '2026-11-24'); // 北京时间 11-25 0 点
  assert.ok(events.some(e => e.type === '冲突' && e.summary.includes('「12-31」 对 「11-25」')));
  assert.ok(events.some(e => e.type === '回填' && e.summary.startsWith('常浩在页面确认迁移入库')));
  const confirmed = db.prepare("SELECT verified_by, verified_at FROM pm_evidence WHERE tier='已确认'").all();
  assert.ok(confirmed.length >= 2 && confirmed.every(e => e.verified_by === '常浩' && e.verified_at));
  const board = pm.project(projects[1].id);
  assert.equal(board.metrics[0].name, '成交金额');
  assert.equal(board.metricChecks[0].metric_id, board.metrics[0].id);
  assert.equal(board.metricChecks[0].metric_version_id, pm.metricVersions(board.metrics[0].id)[0].id);

  const again = await call('POST', '/api/v3/pm/import/confirm', { token: s.token });
  assert.equal(again.status, 409);
  assert.equal(pm.projects().length, 2);
  assert.ok((await call('GET', '/api/v3/pm/import')).body.projects.every(p => p.imported));
});

test('入库整批一个事务：中途出意外整批不留；单条建不成只退回那一条（保存点），其余照常', async t => {
  const { db, pm } = await setup(t, { preview: null });
  const before = db.prepare('SELECT COUNT(*) AS n FROM pm_events').get().n;
  assert.throws(() => pm.transaction(() => { pm.createDirect('project', null, { name: '临时' }); throw new Error('意外'); }), /意外/);
  assert.equal(pm.projects().length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pm_events').get().n, before);
  pm.transaction(() => {
    const p = pm.createDirect('project', null, { name: '保存点' });
    assert.throws(() => pm.transaction(() => { pm.createDirect('requirement', p, { level: '模块', title: '会退回' }); pm.createDirect('requirement', p, { level: '模块', title: 1 }); }), /须为字符串/);
    pm.createDirect('requirement', p, { level: '模块', title: '留下' });
  });
  const [p] = pm.projects();
  assert.deepEqual(pm.project(p.id).requirements.map(r => r.title), ['留下']);
  // 事务深度在业务出错后复原：之后的嵌套调用照常走保存点，外层照常提交（NMP117-P2-01）。
  pm.transaction(() => pm.transaction(() => pm.createDirect('requirement', p.id, { level: '模块', title: '之后' })));
  assert.deepEqual(pm.project(p.id).requirements.map(r => r.title), ['留下', '之后']);
});

// #117 审查 NMP117-P1-01 / P1-02：和飞书对上的条目证据挂到飞书那条（几个来源互不覆盖）；「基础版」叶子带飞书外部字段入库。
test('入库：对上飞书的条目不重复建、证据挂到飞书那条且几条都在；基础版叶子承接父级自带的开发状态和上线日期；事件挂别的项目对象被拦', async t => {
  const fs = rec => ({ sourceSystem: '飞书多维表格', locator: { appToken: 'app', tableId: 'tblF', recordId: rec, revision: 299 } });
  const preview = buildPreview([{ project: '企微侧边栏', sources: [], conflicts: [], unknowns: [], items: [
    { key: '飞书功能清单:tblF:模块:M1 学情分析', object: 'requirement', values: { level: '模块', title: 'M1 学情分析' }, evidence: fs('recA'), tier: '待验证' },
    { key: '飞书功能清单:tblF:recA', object: 'requirement', values: { level: '功能点', title: '学情分析' }, refs: { parent: '飞书功能清单:tblF:模块:M1 学情分析' }, evidence: fs('recA'), tier: '待验证' },
    { key: '飞书功能清单:tblF:recA:基础版', object: 'requirement', values: { level: '小需求', title: '学情分析（基础版）', acceptance: '未验收' }, refs: { parent: '飞书功能清单:tblF:recA' }, evidence: fs('recA'), tier: '待验证',
      external: { dev_status: { raw: '已上线', value: '已上线' }, launch_date: { raw: '2026-10-27', value: '2026-10-27' } } },
    { key: '卡片.json#$.a[0]', object: 'requirement', values: { level: '功能点', title: '学情分析' }, evidence: okEv('/x/卡片.json', { excerpt: '卡片里写的' }), tier: '已确认' },
    { key: '档案.md#3', object: 'requirement', values: { level: '功能点', title: '学情 分析' }, evidence: okEv('/x/档案.md', { excerpt: '档案里写的' }), tier: '待验证' },
  ] }]);
  assert.deepEqual(preview.projects[0].items.filter(i => i.sameAs).map(i => i.key).sort(), ['卡片.json#$.a[0]', '档案.md#3']);
  const { pm, call, db } = await setup(t, { preview });
  const s = (await call('GET', '/api/v3/pm/import')).body;
  const r = await call('POST', '/api/v3/pm/import/confirm', { token: s.token });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.results[0].problems, []);
  const [p] = pm.projects();
  const [feat] = pm.project(p.id).requirements[0].children;
  assert.equal(feat.title, '学情分析');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pm_requirements WHERE level='功能点'").get().n, 1, '对上的不重复建');
  const src = pm.evidenceOf('requirement', feat.id);
  assert.ok(src.some(e => e.excerpt === '卡片里写的' && e.tier === '已确认' && e.verifiedBy === '常浩'));
  assert.ok(src.some(e => e.excerpt === '档案里写的' && e.tier === '待验证'));
  assert.ok(src.some(e => e.sourceSystem === '飞书多维表格'), '飞书自己的证据还在');
  assert.equal(feat.assurance, '已确认', '补充证据里有已确认的，飞书那条的档位跟着升');
  assert.equal(pm.events(p.id).filter(e => e.type === '证据' && e.target_id === feat.id).length, 2);
  const [base] = feat.children;
  assert.equal(base.title, '学情分析（基础版）');
  assert.equal(base.leaf, true);
  assert.equal(base.dev_status.value, '已上线');
  assert.notEqual(base.dev_status.authority, 'niuma', '开发状态以飞书为准');
  assert.equal(base.launch_date.value, '2026-10-27');
  assert.equal(base.acceptance, '未验收');
  assert.equal(feat.rollup.label, '已上线');
  // 事件挂的对象必须属于同一项目（NMP117-P2-02）
  const other = pm.createDirect('project', null, { name: '别的项目' });
  assert.throws(() => pm.addEvent(other, { type: '回填', summary: 'x', targetType: 'requirement', targetId: feat.id }), /不属于这个项目/);
});
