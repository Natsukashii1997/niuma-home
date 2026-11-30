import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { openDb } from '../server/db.mjs';
import { match } from '../server/http.mjs';
import { createPmStore } from '../server/pm-store.mjs';
import { pmRoutes } from '../server/routes/pm.mjs';

// 项目状态中心页面接口（#105）：预览 → 确认；确认人由服务端定；部分确认；父级范围状态带叶子跟随；三种单步动作带 token 防过期。
async function setup(t) {
  assert.ok(process.env.WORKDESK_DATA_DIR);
  const dir = mkdtempSync(path.join(process.env.WORKDESK_DATA_DIR, 'pm-routes-')), db = openDb(dir);
  let clock = Date.parse('2026-11-30T02:00:00Z');
  const pm = createPmStore(db, { now: () => (clock += 1000) });
  const routes = pmRoutes({ pm });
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
  const projectId = pm.createDirect('project', null, { name: '企微侧边栏', kind: '功能型', status: '进行中', health: '正常' }, { by: '常浩' });
  return { db, pm, call, projectId };
}
const ev = n => ({ sourceSystem: '飞书消息', locator: { messageId: `om_${n}` }, url: `https://x.feishu.cn/m/${n}`, excerpt: '开发回复' });
let key = 0;

test('读：项目列表、项目、事件（按对象筛）、提交列表；没有的对象 404，参数不全 400', async t => {
  const { pm, call, projectId } = await setup(t);
  const r1 = pm.createDirect('requirement', projectId, { level: '功能点', title: '录单', dev_status: '开发中' });
  assert.deepEqual((await call('GET', '/api/v3/pm/projects')).body.map(p => p.id), [projectId]);
  const one = await call('GET', `/api/v3/pm/projects/${projectId}`);
  assert.equal(one.status, 200);
  assert.equal(one.body.requirements[0].title, '录单');
  assert.equal((await call('GET', '/api/v3/pm/projects/pm-prj-nope')).status, 404);
  const all = await call('GET', `/api/v3/pm/projects/${projectId}/events`);
  assert.equal(all.body.length, 2);
  const mine = await call('GET', `/api/v3/pm/projects/${projectId}/events?targetType=requirement&targetId=${r1}`);
  assert.deepEqual(mine.body.map(e => e.target_id), [r1]);
  assert.equal((await call('GET', `/api/v3/pm/projects/${projectId}/events?targetType=requirement`)).status, 400);
  pm.submit({ agent: 'agumon', projectId, idempotencyKey: `k${++key}`, items: [{ op: 'update', type: 'requirement', id: r1, field: 'title', value: '录单 2', baseVersion: 1 }] });
  assert.equal((await call('GET', `/api/v3/pm/projects/${projectId}/submissions?state=pending`)).body.length, 1);
  assert.equal((await call('GET', `/api/v3/pm/projects/${projectId}/submissions?state=decided`)).body.length, 0);
  assert.equal((await call('GET', '/api/v3/pm/metrics/pm-met-nope/versions')).status, 404);
});

test('智能体提交：预览列出对象名、字段现值、每条证据的来源 / 定位 / 链接 / 证明的值；确认人一律是常浩，不认请求里的 by', async t => {
  const { db, pm, call, projectId } = await setup(t);
  const m = pm.createDirect('milestone', projectId, { name: 'V1.6 上线', status: '进行中', acceptance: '待验收' });
  const sub = pm.submit({ agent: 'agumon', projectId, idempotencyKey: `k${++key}`, items: [{ op: 'update', type: 'milestone', id: m, field: 'status', value: '已达成', baseVersion: 1, evidence: [ev(1)], reason: '群里说已上线' }] });
  const pv = (await call('GET', `/api/v3/pm/submissions/${sub.id}`)).body;
  assert.equal(pv.origin, 'agent');
  const [item] = pv.items;
  assert.equal(item.targetLabel, 'V1.6 上线');
  assert.deepEqual(item.fieldNow, { value: '进行中', authority: 'niuma', version: 1 });
  assert.deepEqual(item.evidence, [{ new: true, sourceSystem: '飞书消息', locator: { messageId: 'om_1' }, url: 'https://x.feishu.cn/m/1', occurredAt: null, excerpt: '开发回复', tier: '待验证', proves: { field: 'status', value: '已达成' } }]);
  const done = await call('POST', `/api/v3/pm/submissions/${sub.id}/confirm`, { by: '亚古兽' });
  assert.equal(done.status, 200);
  assert.equal(done.body.results[0].state, 'confirmed');
  assert.equal(done.body.submission.state, 'decided');
  const e = db.prepare('SELECT confirmed_by FROM pm_events WHERE id=?').get(done.body.results[0].eventId);
  assert.equal(e.confirmed_by, '常浩');
  assert.equal(pm.get('milestone', m).status, '已达成');
  assert.equal((await call('POST', `/api/v3/pm/submissions/${sub.id}/confirm`, {})).status, 409);
  assert.equal((await call('POST', `/api/v3/pm/submissions/${sub.id}/confirm`, [1])).status, 400);
});

test('部分确认与部分拒绝：only 只处理选中的项；only 写了别的提交项 400；全部处理完提交才结束', async t => {
  const { pm, call, projectId } = await setup(t);
  const a = pm.createDirect('task', projectId, { title: 'A', status: '待办' }), b = pm.createDirect('task', projectId, { title: 'B', status: '待办' });
  const sub = pm.submit({ agent: 'agumon', projectId, idempotencyKey: `k${++key}`, items: [
    { op: 'update', type: 'task', id: a, field: 'status', value: '进行中', baseVersion: 1 },
    { op: 'update', type: 'task', id: b, field: 'status', value: '已完成', baseVersion: 1 }] });
  const [ia, ib] = sub.items.map(i => i.id);
  assert.equal((await call('POST', `/api/v3/pm/submissions/${sub.id}/confirm`, { only: ['pm-itm-x'] })).status, 400);
  assert.equal((await call('POST', `/api/v3/pm/submissions/${sub.id}/confirm`, { only: 'x' })).status, 400);
  const r = await call('POST', `/api/v3/pm/submissions/${sub.id}/confirm`, { only: [ia] });
  assert.deepEqual(r.body.results.map(x => [x.id, x.state]), [[ia, 'confirmed']]);
  assert.equal(r.body.submission.state, 'pending');
  const rj = await call('POST', `/api/v3/pm/submissions/${sub.id}/reject`, { only: [ib] });
  assert.deepEqual(rj.body.items.map(x => x.state), ['confirmed', 'rejected']);
  assert.equal(rj.body.state, 'decided');
  assert.equal(pm.get('task', b).status, '待办');
});

test('页面直接改：常浩能改 owner 字段、引用同项目已有证据、写「已确认」证据（核实人由服务端记）；system 字段和外部权威字段 422', async t => {
  const { db, pm, call, projectId } = await setup(t);
  const m = pm.createDirect('milestone', projectId, { name: 'V1.6', status: '已达成', acceptance: '待验收' });
  const old = pm.addEvidence(projectId, ev(9));
  const pv = await call('POST', `/api/v3/pm/projects/${projectId}/changes/preview`, { items: [
    { op: 'update', type: 'project', id: projectId, field: 'health', value: '有风险', baseVersion: 1, reason: '排期延后' },
    { op: 'update', type: 'milestone', id: m, field: 'acceptance', value: '已验收', baseVersion: 1, evidence: [{ id: old }, { ...ev(2), tier: '已确认', verifiedBy: '别人', verifiedAt: '2000-01-01T00:00:00Z' }] }] });
  assert.equal(pv.status, 200);
  assert.equal(pv.body.origin, 'page');
  assert.equal(pv.body.agent, '常浩');
  assert.equal(pv.body.items[1].evidence[0].id, old);
  assert.equal(pv.body.items[1].evidence[1].tier, '已确认');
  const r = await call('POST', `/api/v3/pm/submissions/${pv.body.id}/confirm`, {});
  assert.deepEqual(r.body.results.map(x => x.state), ['confirmed', 'confirmed']);
  assert.equal(pm.get('project', projectId).health, '有风险');
  assert.equal(pm.assurance('milestone', m, 'acceptance'), '已确认');
  const made = db.prepare("SELECT verified_by, verified_at FROM pm_evidence WHERE locator=?").get(JSON.stringify({ messageId: 'om_2' }));
  assert.equal(made.verified_by, '常浩');
  assert.notEqual(made.verified_at, '2000-01-01T00:00:00Z');
  const bad = await call('POST', `/api/v3/pm/projects/${projectId}/changes/preview`, { items: [{ op: 'update', type: 'project', id: projectId, field: 'data_as_of', value: 'x', baseVersion: 2 }] });
  assert.equal(bad.status, 422);
  assert.equal(bad.body.code, 'PM_NOT_ALLOWED');
  assert.equal(bad.body.errors.length, 1);
  const leaf = pm.createDirect('requirement', projectId, { level: '功能点', title: '录单' });
  pm.registerExternal('requirement', leaf, 'dev_status', pm.addSource(projectId, { kind: '飞书多维表格', locator: { tableId: 't' }, fields: ['dev_status'] }));
  const ext = await call('POST', `/api/v3/pm/projects/${projectId}/changes/preview`, { items: [{ op: 'update', type: 'requirement', id: leaf, field: 'dev_status', value: '已上线', baseVersion: 1 }] });
  assert.equal(ext.status, 422);
  assert.match(ext.body.error, /外部来源为准/);
  // 别的项目的证据不能引用
  const other = pm.createDirect('project', null, { name: '数据看板' });
  const foreign = pm.addEvidence(other, ev(5));
  assert.equal((await call('POST', `/api/v3/pm/projects/${projectId}/changes/preview`, { items: [{ op: 'evidence', type: 'project', id: projectId, baseVersion: 2, evidence: [{ id: foreign }] }] })).status, 422);
  // 同一个 idempotencyKey 换内容 409
  const k = { idempotencyKey: 'page-fixed', items: [{ op: 'update', type: 'task', id: pm.createDirect('task', projectId, { title: 'T' }), field: 'title', value: 'T2', baseVersion: 1 }] };
  assert.equal((await call('POST', `/api/v3/pm/projects/${projectId}/changes/preview`, k)).status, 200);
  assert.equal((await call('POST', `/api/v3/pm/projects/${projectId}/changes/preview`, { ...k, note: '改了' })).status, 409);
  assert.equal((await call('POST', `/api/v3/pm/projects/${projectId}/changes/preview`, { items: [{ op: 'suggest', type: 'project', id: projectId, field: 'health', value: '正常', baseVersion: 2 }] })).status, 422);
});

test('父级范围状态改「不做 / 暂缓」：预览给每个叶子补跟随项；可逐个取消；父级没确认时跟随项不执行；父级被拒跟随项一起拒', async t => {
  const { pm, call, projectId } = await setup(t);
  const mod = pm.createDirect('requirement', projectId, { level: '模块', title: '今日待办' });
  const f = pm.createDirect('requirement', projectId, { level: '功能点', title: '提醒', parent_id: mod });
  const l1 = pm.createDirect('requirement', projectId, { level: '小需求', title: '早提醒', parent_id: f });
  const l2 = pm.createDirect('requirement', projectId, { level: '小需求', title: '晚提醒', parent_id: f });
  const l3 = pm.createDirect('requirement', projectId, { level: '功能点', title: '已不做', parent_id: mod, scope_status: '不做' });
  const pv = (await call('POST', `/api/v3/pm/projects/${projectId}/changes/preview`, { items: [{ op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '不做', baseVersion: 1 }] })).body;
  assert.deepEqual(pv.items.map(i => [i.targetId, i.cascadeOf]), [[mod, null], [l1, pv.items[0].id], [l2, pv.items[0].id]]);
  assert.ok(!pv.items.some(i => i.targetId === l3), '已经是「不做」的叶子不补');
  assert.match(pv.items[1].reason, /跟随父级「今日待办」/);
  // 只选叶子、没选父级：叶子先不动，仍待确认
  const r0 = await call('POST', `/api/v3/pm/submissions/${pv.id}/confirm`, { only: [pv.items[1].id] });
  assert.deepEqual(r0.body.results, []);
  // 父级 + 第一个叶子；第二个叶子常浩取消（拒掉）
  const r1 = await call('POST', `/api/v3/pm/submissions/${pv.id}/confirm`, { only: [pv.items[0].id, pv.items[1].id] });
  assert.deepEqual(r1.body.results.map(x => x.state), ['confirmed', 'confirmed']);
  await call('POST', `/api/v3/pm/submissions/${pv.id}/reject`, { only: [pv.items[2].id] });
  assert.equal(pm.get('requirement', mod).scope_status, '不做');
  assert.equal(pm.get('requirement', l1).scope_status, '不做');
  assert.equal(pm.get('requirement', l2).scope_status, null);
  // 智能体对父级只能交建议，跟随项也是建议；父级被拒，跟随项一起拒
  const sub = pm.submit({ agent: 'agumon', projectId, idempotencyKey: `k${++key}`, items: [{ op: 'suggest', type: 'requirement', id: f, field: 'scope_status', value: '暂缓', baseVersion: 1 }] });
  assert.deepEqual(sub.items.map(i => [i.op, i.targetId]), [['suggest', f], ['suggest', l1], ['suggest', l2]]);
  const rj = await call('POST', `/api/v3/pm/submissions/${sub.id}/reject`, { only: [sub.items[0].id] });
  assert.deepEqual(rj.body.items.map(i => i.state), ['rejected', 'rejected', 'rejected']);
  // 父级过期：跟随项失败，不单独生效
  const s2 = pm.submit({ agent: 'agumon', projectId, idempotencyKey: `k${++key}`, items: [{ op: 'suggest', type: 'requirement', id: f, field: 'scope_status', value: '暂缓', baseVersion: 1 }] });
  pm.confirm(pm.submitOwner({ projectId, idempotencyKey: `k${++key}`, items: [{ op: 'update', type: 'requirement', id: f, field: 'title', value: '提醒 2', baseVersion: 1 }] }).id, { by: '常浩' });
  const r2 = await call('POST', `/api/v3/pm/submissions/${s2.id}/confirm`, {});
  assert.deepEqual(r2.body.results.map(x => x.state), ['stale', 'failed', 'failed']);
  assert.equal(pm.get('requirement', l1).scope_status, '不做');
});

test('单步动作：处理冲突、核实证据、更正事件先预览给 token；预览后对象变了或 token 不对 409；确认人是常浩', async t => {
  const { db, pm, call, projectId } = await setup(t);
  const leaf = pm.createDirect('requirement', projectId, { level: '功能点', title: '录单' });
  pm.registerExternal('requirement', leaf, 'dev_status', pm.addSource(projectId, { kind: '飞书多维表格', locator: { tableId: 't' }, fields: ['dev_status'] }));
  const table = r => ({ sourceSystem: '飞书多维表格', locator: { appToken: 'a', tableId: 't', recordId: 'r1', revision: r } });
  pm.syncExternal('requirement', leaf, 'dev_status', { value: '开发中', evidence: table(1) });
  pm.raiseConflict('requirement', leaf, 'dev_status', { value: '已上线', evidenceId: pm.addEvidence(projectId, ev(3)) });
  const args = { type: 'requirement', id: leaf, field: 'dev_status', value: '已上线', reason: '开发群里确认已上线' };
  const pv = await call('POST', '/api/v3/pm/actions/settle/preview', args);
  assert.equal(pv.status, 200);
  assert.equal(pv.body.now.conflict.state, '冲突中');
  assert.deepEqual(pv.body.change, { 裁定: '已上线', 理由: '开发群里确认已上线' });
  assert.equal((await call('POST', '/api/v3/pm/actions/settle/confirm', { ...args, token: 'x' })).status, 409);
  // 预览之后外部又同步了一次（值没变、换了出处）：对象变了，要重新预览
  pm.syncExternal('requirement', leaf, 'dev_status', { value: '开发中', evidence: table(2) });
  const stale = await call('POST', '/api/v3/pm/actions/settle/confirm', { ...args, token: pv.body.token });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, 'PM_STALE');
  const pv2 = await call('POST', '/api/v3/pm/actions/settle/preview', { reason: args.reason, value: args.value, field: args.field, id: args.id, type: args.type });
  const ok = await call('POST', '/api/v3/pm/actions/settle/confirm', { ...args, token: pv2.body.token, by: '别人' });
  assert.equal(ok.status, 200);
  assert.equal(db.prepare('SELECT confirmed_by FROM pm_events WHERE id=?').get(ok.body.eventId).confirmed_by, '常浩');
  assert.equal(pm.fieldView('requirement', leaf, 'dev_status').ruling.value, '已上线');
  assert.equal((await call('POST', '/api/v3/pm/actions/settle/preview', { ...args, reason: '' })).status, 422);
  // 核实证据
  const e = pm.addEvidence(projectId, ev(4));
  const vp = await call('POST', '/api/v3/pm/actions/verify/preview', { evidenceId: e });
  assert.equal(vp.body.now.tier, '待验证');
  assert.equal((await call('POST', '/api/v3/pm/actions/verify/confirm', { evidenceId: e, token: vp.body.token })).status, 200);
  assert.equal(db.prepare('SELECT tier, verified_by FROM pm_evidence WHERE id=?').get(e).verified_by, '常浩');
  assert.equal((await call('POST', '/api/v3/pm/actions/verify/preview', { evidenceId: e })).status, 409);
  // 更正事件
  const [first] = pm.events(projectId);
  const cp = await call('POST', '/api/v3/pm/actions/correct/preview', { eventId: first.id, summary: '项目名记错了' });
  assert.equal((await call('POST', '/api/v3/pm/actions/correct/confirm', { eventId: first.id, summary: '改了说法', token: cp.body.token })).status, 409);
  assert.equal((await call('POST', '/api/v3/pm/actions/correct/confirm', { eventId: first.id, summary: '项目名记错了', token: cp.body.token })).status, 200);
  assert.equal(pm.events(projectId).find(x => x.id === first.id).corrected, true);
  assert.equal((await call('POST', '/api/v3/pm/actions/nope/preview', {})).status, 404);
  assert.equal((await call('POST', '/api/v3/pm/actions/verify/preview', {})).status, 400);
});

// ---------- #110 第 1 轮审查返修的回归测试（编号见 PR） ----------
const page = (call, projectId, items, extra = {}) => call('POST', `/api/v3/pm/projects/${projectId}/changes/preview`, { items, ...extra }).then(r => r.body);
const confirmAll = (call, sub, body = {}) => call('POST', `/api/v3/pm/submissions/${sub.id}/confirm`, body).then(r => r.body);

test('NMP110-P1-01：决策改「已决定」必须同一项里带决定内容和依据；缺一样整项失败、什么都不写；决策人记常浩', async t => {
  const { pm, call, projectId } = await setup(t);
  const d = pm.createDirect('decision', projectId, { status: '待决策', question: '排课要不要做' });
  const only = await confirmAll(call, await page(call, projectId, [{ op: 'update', type: 'decision', id: d, field: 'status', value: '已决定', baseVersion: 1 }]));
  assert.equal(only.results[0].state, 'failed');
  assert.match(only.results[0].error, /决定内容（decision）和依据（basis）/);
  const half = await confirmAll(call, await page(call, projectId, [{ op: 'update', type: 'decision', id: d, values: { status: '已决定', decision: '做' }, baseVersion: 1 }]));
  assert.equal(half.results[0].state, 'failed');
  assert.deepEqual([pm.get('decision', d).status, pm.get('decision', d).decision], ['待决策', null], '整项回滚，决定内容也没写进去');
  const full = await confirmAll(call, await page(call, projectId, [{ op: 'update', type: 'decision', id: d, values: { status: '已决定', decision: '做，放 V1.2', basis: '11-29 会上定' }, baseVersion: 1 }]));
  assert.equal(full.results[0].state, 'confirmed');
  const row = pm.get('decision', d);
  assert.deepEqual([row.status, row.decision, row.basis, row.decided_by], ['已决定', '做，放 V1.2', '11-29 会上定', '常浩']);
  assert.equal((await confirmAll(call, await page(call, projectId, [{ op: 'create', type: 'decision', values: { status: '已决定', question: 'Q' } }]))).results[0].state, 'failed');
  const made = await confirmAll(call, await page(call, projectId, [{ op: 'create', type: 'decision', values: { status: '已决定', question: 'Q', decision: 'A', basis: 'B' } }]));
  assert.equal(pm.get('decision', made.results[0].createdId).decided_by, '常浩');
  // 智能体只交状态建议：常浩确认时同样拦住
  const d2 = pm.createDirect('decision', projectId, { status: '待决策', question: 'Q2' });
  const s = pm.submit({ agent: 'agumon', projectId, idempotencyKey: `k${++key}`, items: [{ op: 'suggest', type: 'decision', id: d2, field: 'status', value: '已决定', baseVersion: 1 }] });
  assert.equal((await confirmAll(call, s)).results[0].state, 'failed');
  assert.equal((await call('POST', `/api/v3/pm/projects/${projectId}/changes/preview`, { items: [{ op: 'update', type: 'decision', id: d2, field: 'status', value: '已决定', values: { decision: 'x' }, baseVersion: 1 }] })).status, 422);
});

const tree = pm => (projectId) => {
  const mod = pm.createDirect('requirement', projectId, { level: '模块', title: 'M' });
  const f = pm.createDirect('requirement', projectId, { level: '功能点', title: 'F', parent_id: mod });
  const l = pm.createDirect('requirement', projectId, { level: '小需求', title: 'L', parent_id: f });
  return { mod, f, l };
};

test('NMP110-P1-02：同一份提交里在跟随的子树下新建需求要写明范围状态；预览后子树变了，父级那一项按过期处理、跟随项不执行', async t => {
  const { pm, call, projectId } = await setup(t);
  const { mod, f, l } = tree(pm)(projectId);
  const bad = await call('POST', `/api/v3/pm/projects/${projectId}/changes/preview`, { items: [
    { op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '不做', baseVersion: 1 },
    { op: 'create', type: 'requirement', values: { level: '小需求', title: 'L2', parent_id: f } }] });
  assert.equal(bad.status, 422);
  assert.match(bad.body.error, /要写明 scope_status/);
  assert.equal((await call('POST', `/api/v3/pm/projects/${projectId}/changes/preview`, { items: [
    { op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '不做', baseVersion: 1 },
    { op: 'create', type: 'requirement', values: { level: '小需求', title: 'L2', parent_id: f, scope_status: '不做' } }] })).status, 200);
  const pv = await page(call, projectId, [{ op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '不做', baseVersion: 1 }]);
  assert.deepEqual(pv.items.map(i => i.targetId), [mod, l]);
  // 预览之后另一份提交在 F 下加了个叶子：M 的版本没变，但子树变了
  pm.confirm(pm.submitOwner({ projectId, idempotencyKey: `k${++key}`, items: [{ op: 'create', type: 'requirement', values: { level: '小需求', title: 'L3', parent_id: f } }] }).id, { by: '常浩' });
  const r = await confirmAll(call, pv);
  assert.deepEqual(r.results.map(x => x.state), ['stale', 'failed']);
  assert.equal(pm.get('requirement', mod).scope_status, null);
  assert.equal(pm.get('requirement', l).scope_status, null);
});

test('NMP110-P2-01 / P2-02：父级范围状态没变就不补跟随项；上下两级同时改，叶子跟最近一级，和提交项顺序无关', async t => {
  const { pm, call, projectId } = await setup(t);
  const { mod, f, l } = tree(pm)(projectId);
  for (const order of [0, 1]) {
    const items = [{ op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '不做', baseVersion: pm.get('requirement', mod).version },
      { op: 'update', type: 'requirement', id: f, field: 'scope_status', value: '暂缓', baseVersion: pm.get('requirement', f).version }];
    const pv = await page(call, projectId, order ? items.reverse() : items);
    const follow = pv.items.find(i => i.targetId === l);
    assert.equal(follow.value, '暂缓', `顺序 ${order}：L 跟最近的 F`);
    assert.equal(follow.cascadeOf, pv.items.find(i => i.targetId === f).id);
    await call('POST', `/api/v3/pm/submissions/${pv.id}/reject`, {});
  }
  await confirmAll(call, await page(call, projectId, [{ op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '不做', baseVersion: 1 }]));
  assert.equal(pm.get('requirement', l).scope_status, '不做');
  await confirmAll(call, await page(call, projectId, [{ op: 'update', type: 'requirement', id: l, field: 'scope_status', value: '确认要做', baseVersion: pm.get('requirement', l).version }]));
  const again = await page(call, projectId, [{ op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '不做', baseVersion: pm.get('requirement', mod).version }]);
  assert.deepEqual(again.items.map(i => i.targetId), [mod], '父级已经是「不做」，不再覆盖叶子后来的单独修改');
});

test('NMP110-P2-07：只确认了父级、之后拒父级：父级已确认不连带拒叶子，叶子仍待确认', async t => {
  const { pm, call, projectId } = await setup(t);
  const { mod } = tree(pm)(projectId);
  const pv = await page(call, projectId, [{ op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '暂缓', baseVersion: 1 }]);
  await confirmAll(call, pv, { only: [pv.items[0].id] });
  const rj = (await call('POST', `/api/v3/pm/submissions/${pv.id}/reject`, { only: [pv.items[0].id] })).body;
  assert.deepEqual(rj.items.map(i => i.state), ['confirmed', 'pending']);
});

test('NMP110-P2-04：页面交「已确认」证据不用带核实人和时间；核实时间是确认那一刻，不是预览时', async t => {
  const { db, pm, call, projectId } = await setup(t);
  const m = pm.createDirect('milestone', projectId, { name: 'V1.6', acceptance: '待验收' });
  const pv = await page(call, projectId, [{ op: 'update', type: 'milestone', id: m, field: 'acceptance', value: '已验收', baseVersion: 1, evidence: [{ sourceSystem: '常浩私聊', locator: { messageId: 'om_ok' }, tier: '已确认' }] }]);
  assert.equal(pv.items[0].evidence[0].tier, '已确认');
  assert.equal(pv.items[0].evidence[0].verifiedBy, undefined);
  const before = new Date().toISOString();
  const r = await confirmAll(call, pv);
  assert.equal(r.results[0].state, 'confirmed');
  const e = db.prepare('SELECT tier, verified_by, verified_at FROM pm_evidence WHERE locator=?').get(JSON.stringify({ messageId: 'om_ok' }));
  assert.equal(e.verified_by, '常浩');
  assert.ok(e.verified_at > pv.submittedAt, '核实时间晚于预览生成时间');
  assert.ok(before);
});

test('NMP110-P2-03 / P2-05 / P2-06：更正重复确认 409；冲突裁定的预览展开两边证据，证据档位变了 token 失效；引用字段的裁定查同项目', async t => {
  const { pm, call, projectId } = await setup(t);
  const [first] = pm.events(projectId);
  const cp = (await call('POST', '/api/v3/pm/actions/correct/preview', { eventId: first.id, summary: '项目名记错了' })).body;
  assert.equal((await call('POST', '/api/v3/pm/actions/correct/confirm', { eventId: first.id, summary: '项目名记错了', token: cp.token })).status, 200);
  assert.equal((await call('POST', '/api/v3/pm/actions/correct/confirm', { eventId: first.id, summary: '项目名记错了', token: cp.token })).status, 409);
  assert.equal(pm.events(projectId).filter(e => e.corrects_event_id === first.id).length, 1);
  // 冲突证据档位变了
  const leaf = pm.createDirect('requirement', projectId, { level: '功能点', title: '录单' });
  pm.registerExternal('requirement', leaf, 'dev_status', pm.addSource(projectId, { kind: '飞书多维表格', locator: { tableId: 't' }, fields: ['dev_status'] }));
  pm.syncExternal('requirement', leaf, 'dev_status', { value: '开发中', evidence: { sourceSystem: '飞书多维表格', locator: { appToken: 'a', tableId: 't', recordId: 'r', revision: 1 } } });
  const claim = pm.addEvidence(projectId, { sourceSystem: '飞书消息', locator: { messageId: 'om_c' }, excerpt: '开发说上线了' });
  pm.raiseConflict('requirement', leaf, 'dev_status', { value: '已上线', evidenceId: claim });
  const args = { type: 'requirement', id: leaf, field: 'dev_status', value: '已上线', reason: '开发确认' };
  const sp = (await call('POST', '/api/v3/pm/actions/settle/preview', args)).body;
  assert.deepEqual([sp.now.conflictEvidence.excerpt, sp.now.conflictEvidence.tier, sp.now.externalEvidence.locator.recordId], ['开发说上线了', '待验证', 'r']);
  pm.verifyEvidence(claim, { by: '常浩' });
  assert.equal((await call('POST', '/api/v3/pm/actions/settle/confirm', { ...args, token: sp.token })).status, 409);
  // 核实证据的预览给出它挂在哪
  const vp = (await call('POST', '/api/v3/pm/actions/verify/preview', { evidenceId: pm.fieldView('requirement', leaf, 'dev_status').externalEvidenceId })).body;
  assert.deepEqual(vp.now.links.find(l => l.targetType === 'requirement'), { targetType: 'requirement', targetId: leaf, field: 'dev_status', proves: '开发中' });
  // 引用字段的裁定：指向别的项目的阶段 422
  const mine = pm.createDirect('phase', projectId, { name: '内测', seq: 1 });
  const other = pm.createDirect('phase', pm.createDirect('project', null, { name: '别的' }), { name: '外项目阶段', seq: 1 });
  const ms = pm.createDirect('milestone', projectId, { name: 'X' });
  pm.registerExternal('milestone', ms, 'phase_id', pm.addSource(projectId, { kind: '飞书多维表格', locator: { tableId: 't2' }, fields: ['phase_id'] }));
  pm.syncExternal('milestone', ms, 'phase_id', { value: mine, evidence: { sourceSystem: '飞书多维表格', locator: { appToken: 'a', tableId: 't2', recordId: 'r2', revision: 1 } } });
  pm.raiseConflict('milestone', ms, 'phase_id', { value: mine + 'x', evidenceId: pm.addEvidence(projectId, { sourceSystem: '飞书消息', locator: { messageId: 'om_p' } }) });
  const ref = await call('POST', '/api/v3/pm/actions/settle/preview', { type: 'milestone', id: ms, field: 'phase_id', value: other, reason: '裁定' });
  assert.equal(ref.status, 422);
  assert.match(ref.body.error, /不在这个项目里/);
});

test('NMP110-P3-01：system 字段不接受附证据', async t => {
  const { call, projectId } = await setup(t);
  const r = await call('POST', `/api/v3/pm/projects/${projectId}/changes/preview`, { items: [{ op: 'evidence', type: 'project', id: projectId, field: 'data_as_of', value: 'x', baseVersion: 1, evidence: [ev(1)] }] });
  assert.equal(r.status, 422);
  assert.match(r.body.error, /由服务端维护/);
});

// ---------- #110 第 2 轮审查返修的回归测试 ----------
test('NMP110-P1-02（第 2 轮）：预览后子树里有节点从「模块」改成「功能点」（叶子集合变了），父级那一项过期，不漏跟随', async t => {
  const { pm, call, projectId } = await setup(t);
  const m = pm.createDirect('requirement', projectId, { level: '模块', title: 'M' });
  const c = pm.createDirect('requirement', projectId, { level: '模块', title: 'C', parent_id: m });
  const pv = await page(call, projectId, [{ op: 'update', type: 'requirement', id: m, field: 'scope_status', value: '不做', baseVersion: 1 }]);
  assert.deepEqual(pv.items.map(i => i.targetId), [m], 'C 是模块，预览时不是叶子');
  assert.deepEqual(pv.items[0].guard.subtree, [{ id: c, parent_id: m, level: '模块', leaf: false, scope_status: null }]);
  await confirmAll(call, await page(call, projectId, [{ op: 'update', type: 'requirement', id: c, field: 'level', value: '功能点', baseVersion: 1 }]));
  const r = await confirmAll(call, pv);
  assert.deepEqual(r.results.map(x => x.state), ['stale']);
  assert.equal(pm.get('requirement', m).scope_status, null);
});

test('NMP110-P2-08 / P2-09：一项改几个字段版本只 +1、按最终状态校验（和字段顺序无关）；定稿指标一次改几个口径只新开一个完整版本', async t => {
  const { pm, call, projectId } = await setup(t);
  const d = pm.createDirect('decision', projectId, { status: '待决策', question: 'Q' });
  await confirmAll(call, await page(call, projectId, [{ op: 'update', type: 'decision', id: d, values: { status: '已决定', decision: '做', basis: '会上定' }, baseVersion: 1 }]));
  assert.equal(pm.get('decision', d).version, 2, '4 个字段（含自动补的决策人）一次确认，版本只 +1');
  assert.deepEqual(pm.events(projectId, { targetType: 'decision', targetId: d }).filter(e => e.type !== '创建').map(e => e.field), ['decision', 'basis', 'decided_by', 'status']);
  // 已决定 → 撤回，同时清掉内容：最终状态合法就过
  const back = await confirmAll(call, await page(call, projectId, [{ op: 'update', type: 'decision', id: d, values: { status: '撤回', decision: null, basis: null }, baseVersion: 2 }]));
  assert.equal(back.results[0].state, 'confirmed');
  // 任务从关联需求改成关联里程碑：中间状态两个都填，最终只有一个
  const req = pm.createDirect('requirement', projectId, { level: '功能点', title: 'R' });
  const ms = pm.createDirect('milestone', projectId, { name: 'M' });
  const task = pm.createDirect('task', projectId, { title: 'T', requirement_id: req });
  const sw = await confirmAll(call, await page(call, projectId, [{ op: 'update', type: 'task', id: task, values: { requirement_id: null, milestone_id: ms }, baseVersion: 1 }]));
  assert.equal(sw.results[0].state, 'confirmed');
  assert.deepEqual([pm.get('task', task).requirement_id, pm.get('task', task).milestone_id, pm.get('task', task).version], [null, ms, 2]);
  // 最终状态不合法照样拦
  const both = await confirmAll(call, await page(call, projectId, [{ op: 'update', type: 'task', id: task, values: { requirement_id: req }, baseVersion: 2 }]));
  assert.equal(both.results[0].state, 'failed');
  // 定稿指标改两个口径字段：只多一个版本，内容是改完的完整口径
  const met = pm.createDirect('metric', projectId, { code: 'M-01', name: '新签金额', definition: '旧定义', formula: 'a+b', status: '已定稿' });
  await confirmAll(call, await page(call, projectId, [{ op: 'update', type: 'metric', id: met, values: { definition: '新定义', formula: 'a+b-c' }, baseVersion: 1 }]));
  const versions = pm.metricVersions(met);
  assert.equal(versions.length, 2);
  assert.deepEqual([versions[1].version_no, versions[1].content.definition, versions[1].content.formula], [2, '新定义', 'a+b-c']);
  assert.match(versions[1].change, /definition：.*；formula：/);
  assert.equal(pm.get('metric', met).version, 2);
});

test('NMP110-P2-10：处理冲突时 externalIsRight 只能是布尔值，"false"、0、null 都 400，冲突不动', async t => {
  const { pm, call, projectId } = await setup(t);
  const leaf = pm.createDirect('requirement', projectId, { level: '功能点', title: '录单' });
  pm.registerExternal('requirement', leaf, 'dev_status', pm.addSource(projectId, { kind: '飞书多维表格', locator: { tableId: 't' }, fields: ['dev_status'] }));
  pm.syncExternal('requirement', leaf, 'dev_status', { value: '开发中', evidence: { sourceSystem: '飞书多维表格', locator: { appToken: 'a', tableId: 't', recordId: 'r', revision: 1 } } });
  pm.raiseConflict('requirement', leaf, 'dev_status', { value: '已上线', evidenceId: pm.addEvidence(projectId, ev(8)) });
  for (const bad of ['false', 0, null, 'true']) {
    const base = { type: 'requirement', id: leaf, field: 'dev_status', externalIsRight: bad };
    assert.equal((await call('POST', '/api/v3/pm/actions/settle/preview', base)).status, 400, `预览 ${JSON.stringify(bad)}`);
    assert.equal((await call('POST', '/api/v3/pm/actions/settle/confirm', { ...base, token: 'x' })).status, 400, `确认 ${JSON.stringify(bad)}`);
  }
  assert.equal(pm.fieldView('requirement', leaf, 'dev_status').conflict.state, '冲突中');
  const ok = (await call('POST', '/api/v3/pm/actions/settle/preview', { type: 'requirement', id: leaf, field: 'dev_status', externalIsRight: true })).body;
  assert.equal((await call('POST', '/api/v3/pm/actions/settle/confirm', { type: 'requirement', id: leaf, field: 'dev_status', externalIsRight: true, token: ok.token })).status, 200);
  assert.equal(pm.fieldView('requirement', leaf, 'dev_status').value, '开发中');
});

// ---------- #110 第 3 轮审查返修的回归测试 ----------
test('NMP110-P1-02（第 3 轮）：预览时叶子已经是目标值没补跟随项，预览后它被改成别的范围状态，父级那一项过期', async t => {
  const { pm, call, projectId } = await setup(t);
  const { mod, l } = tree(pm)(projectId);
  await confirmAll(call, await page(call, projectId, [{ op: 'update', type: 'requirement', id: l, field: 'scope_status', value: '不做', baseVersion: 1 }]));
  const pv = await page(call, projectId, [{ op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '不做', baseVersion: 1 }]);
  assert.deepEqual(pv.items.map(i => i.targetId), [mod], 'L 已经是「不做」，不补');
  await confirmAll(call, await page(call, projectId, [{ op: 'update', type: 'requirement', id: l, field: 'scope_status', value: '确认要做', baseVersion: 2 }]));
  assert.deepEqual((await confirmAll(call, pv)).results.map(x => x.state), ['stale']);
  assert.equal(pm.get('requirement', mod).scope_status, null);
});

test('NMP110-P2-11：同一份提交里新建（写明范围状态）和改父级，不管顺序、不管分几次确认结果都一样；自己单独改叶子范围状态也不让父级过期', async t => {
  const { pm, call, projectId } = await setup(t);
  for (const order of ['建在前', '父在前', '分两次']) {
    const { mod, f, l } = tree(pm)(projectId);
    const create = { op: 'create', type: 'requirement', values: { level: '小需求', title: `新-${order}`, parent_id: f, scope_status: '不做' } };
    const parent = { op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '不做', baseVersion: 1 };
    const pv = await page(call, projectId, order === '父在前' ? [parent, create] : [create, parent]);
    if (order === '分两次') {
      const c = pv.items.find(i => i.op === 'create');
      assert.equal((await confirmAll(call, pv, { only: [c.id] })).results[0].state, 'confirmed');
    }
    const r = await confirmAll(call, pv);
    assert.ok(r.results.every(x => x.state === 'confirmed'), `${order}：${JSON.stringify(r.results.map(x => x.state))}`);
    assert.deepEqual([pm.get('requirement', mod).scope_status, pm.get('requirement', l).scope_status], ['不做', '不做'], order);
  }
  // 同一份提交里先单独改叶子（不跟随，保留「确认要做」），再改父级：父级不过期，叶子保留单独的值
  const { mod, l } = tree(pm)(projectId);
  const pv = await page(call, projectId, [
    { op: 'update', type: 'requirement', id: l, field: 'scope_status', value: '确认要做', baseVersion: 1 },
    { op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '暂缓', baseVersion: 1 }]);
  assert.equal(pv.items.length, 2);
  assert.deepEqual((await confirmAll(call, pv)).results.map(x => x.state), ['confirmed', 'confirmed']);
  assert.deepEqual([pm.get('requirement', mod).scope_status, pm.get('requirement', l).scope_status], ['暂缓', '确认要做']);
});

test('NMP110-P2-11：同一份提交里既改父级范围状态、又改它子树的结构（挪节点、改层级、挪进来），要求分两次提交', async t => {
  const { pm, call, projectId } = await setup(t);
  const { mod, f, l } = tree(pm)(projectId);
  const outside = pm.createDirect('requirement', projectId, { level: '功能点', title: '外面' });
  const parent = { op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '不做', baseVersion: 1 };
  for (const move of [
    { op: 'update', type: 'requirement', id: l, field: 'parent_id', value: outside, baseVersion: 1 },
    { op: 'update', type: 'requirement', id: f, field: 'level', value: '模块', baseVersion: 1 },
    { op: 'update', type: 'requirement', id: outside, values: { parent_id: f }, baseVersion: 1 }]) {
    const r = await call('POST', `/api/v3/pm/projects/${projectId}/changes/preview`, { items: [move, parent] });
    assert.equal(r.status, 422, JSON.stringify(move));
    assert.match(r.body.error, /请分两次提交/);
  }
});

// ---------- #110 第 4 轮（新授权周期第 1 轮）审查返修的回归测试 ----------
test('NMP110-P1-02（第 4 轮）：本提交自建的需求下面被外部挂了新需求、或自建需求被外部挪进子树，父级那一项都过期', async t => {
  const { pm, call, projectId } = await setup(t);
  // A：自建 C 在 M 下，先确认 C，外部在 C 下建 X，再确认 M → stale
  {
    const { mod } = tree(pm)(projectId);
    const pv = await page(call, projectId, [
      { op: 'create', type: 'requirement', values: { level: '功能点', title: 'C', parent_id: mod, scope_status: '不做' } },
      { op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '不做', baseVersion: 1 }]);
    const c = (await confirmAll(call, pv, { only: [pv.items[0].id] })).results[0].createdId;
    await confirmAll(call, await page(call, projectId, [{ op: 'create', type: 'requirement', values: { level: '小需求', title: 'X', parent_id: c, scope_status: '确认要做' } }]));
    assert.deepEqual((await confirmAll(call, pv)).results.map(x => x.state), ['stale', 'failed'], '父级过期，L 的跟随项不执行');
    assert.equal(pm.get('requirement', mod).scope_status, null);
  }
  // B：自建 C 在子树外，先确认 C，外部把 C 挪进 M 的子树，再确认 M → stale
  {
    const { mod, f } = tree(pm)(projectId);
    const outside = pm.createDirect('requirement', projectId, { level: '模块', title: '外面' });
    const pv = await page(call, projectId, [
      { op: 'create', type: 'requirement', values: { level: '小需求', title: 'C2', parent_id: outside } },
      { op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '不做', baseVersion: 1 }]);
    const c = (await confirmAll(call, pv, { only: [pv.items[0].id] })).results[0].createdId;
    await confirmAll(call, await page(call, projectId, [{ op: 'update', type: 'requirement', id: c, field: 'parent_id', value: f, baseVersion: 1 }]));
    assert.deepEqual((await confirmAll(call, pv)).results.map(x => x.state), ['stale', 'failed']);
    assert.equal(pm.get('requirement', mod).scope_status, null);
  }
  // 对照：自建 C 下面没有外部变化时照常通过（P2-11 的行为不变）
  {
    const { mod } = tree(pm)(projectId);
    const pv = await page(call, projectId, [
      { op: 'create', type: 'requirement', values: { level: '功能点', title: 'C3', parent_id: mod, scope_status: '不做' } },
      { op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '不做', baseVersion: 1 }]);
    await confirmAll(call, pv, { only: [pv.items[0].id] });
    assert.ok((await confirmAll(call, pv)).results.every(x => x.state === 'confirmed'));
  }
});

test('NMP110-P3-02 / P2-12：同值的父项、层级不算结构变化；真改结构时 422 写明先调结构再改范围状态；挪到已「不做」的父级下有提示', async t => {
  const { pm, call, projectId } = await setup(t);
  const { mod, f } = tree(pm)(projectId);
  const same = await call('POST', `/api/v3/pm/projects/${projectId}/changes/preview`, { items: [
    { op: 'update', type: 'requirement', id: f, values: { title: 'F 改名', level: '功能点', parent_id: mod }, baseVersion: 1 },
    { op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '不做', baseVersion: 1 }] });
  assert.equal(same.status, 200, JSON.stringify(same.body));
  await call('POST', `/api/v3/pm/submissions/${same.body.id}/reject`, {});
  const real = await call('POST', `/api/v3/pm/projects/${projectId}/changes/preview`, { items: [
    { op: 'update', type: 'requirement', id: f, field: 'level', value: '模块', baseVersion: 1 },
    { op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '不做', baseVersion: 1 }] });
  assert.equal(real.status, 422);
  assert.match(real.body.error, /先提交并确认结构调整，再重新预览、确认范围状态/);
  await confirmAll(call, await page(call, projectId, [{ op: 'update', type: 'requirement', id: mod, field: 'scope_status', value: '不做', baseVersion: 1 }]));
  const stray = pm.createDirect('requirement', projectId, { level: '小需求', title: '游离' });
  const mv = await page(call, projectId, [{ op: 'update', type: 'requirement', id: stray, field: 'parent_id', value: f, baseVersion: 1 }]);
  assert.match(mv.items[0].hints.join(), /「M」范围状态是「不做」，挪进去的需求不会自动跟随/);
});
