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
