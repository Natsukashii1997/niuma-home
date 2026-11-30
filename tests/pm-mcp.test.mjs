import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { openDb } from '../server/db.mjs';
import { match } from '../server/http.mjs';
import { agentRoutes } from '../server/routes/agent.mjs';
import { issueAgentToken } from '../server/agent-access.mjs';
import { AGENT_TOOLS } from '../server/agent-tools.mjs';
import { createPmStore } from '../server/pm-store.mjs';

// 项目状态中心的四个 MCP 工具（#106，规划 §6.5、§6.6、§9）：快照带档位、冲突给两边、不给证据摘录；提交只建待确认；没有确认工具；调用都记 agent_calls。
const PM_TOOLS = ['pm_project_list', 'pm_project_get', 'pm_events', 'pm_update_submit'];
const caller = { platform: 'feishu', chatType: 'dm', userId: 'ou_owner' };
const EXCERPT = '开发群原话：录单已经上线了';

async function setup(t) {
  assert.ok(process.env.WORKDESK_DATA_DIR);
  const dir = mkdtempSync(path.join(process.env.WORKDESK_DATA_DIR, 'pm-mcp-')), db = openDb(dir);
  let clock = Date.parse('2026-11-30T02:00:00Z');
  const pm = createPmStore(db, { now: () => (clock += 1000) });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const found = match(agentRoutes(db, { pm }), req.method, url.pathname);
    if (!found) { res.writeHead(404); return res.end('{}'); }
    await found.handler(req, res, { params: found.params, url });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = issueAgentToken(db, 'agumon', PM_TOOLS);
  const tool = (name, args = {}, tk = token) => fetch(`${base}/api/v3/agent/tools/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tk}` }, body: JSON.stringify({ caller, arguments: args }) })
    .then(async r => ({ status: r.status, body: await r.json() }));
  // 一个有冲突、有已确认证据、有待决策的项目
  const projectId = pm.createDirect('project', null, { name: '企微侧边栏', kind: '功能型', status: '进行中', health: '正常' }, { by: '常浩' });
  const phase = pm.createDirect('phase', projectId, { name: '内测', seq: 1, status: '进行中' });
  const mod = pm.createDirect('requirement', projectId, { level: '模块', title: '今日待办' });
  const leaf = pm.createDirect('requirement', projectId, { level: '功能点', title: '录单', parent_id: mod });
  pm.registerExternal('requirement', leaf, 'dev_status', pm.addSource(projectId, { kind: '飞书多维表格', locator: { tableId: 'tbl' }, fields: ['dev_status'] }));
  pm.syncExternal('requirement', leaf, 'dev_status', { value: '开发中', evidence: { sourceSystem: '飞书多维表格', locator: { appToken: 'app', tableId: 'tbl', recordId: 'r1', revision: 3 } } });
  pm.raiseConflict('requirement', leaf, 'dev_status', { value: '已上线', evidenceId: pm.addEvidence(projectId, { sourceSystem: '飞书消息', locator: { messageId: 'om_1' }, url: 'https://x/om_1', excerpt: EXCERPT }) });
  const ms = pm.createDirect('milestone', projectId, { name: 'V1.6', phase_id: phase, status: '已达成', acceptance: '已验收' },
    { evidence: [{ sourceSystem: '常浩私聊', locator: { messageId: 'om_2' }, excerpt: EXCERPT, tier: '已确认', verifiedBy: '常浩', verifiedAt: '2026-11-29T00:00:00Z' }] });
  pm.createDirect('decision', projectId, { status: '待决策', question: '排课要不要做' });
  return { db, pm, tool, token, base, projectId, phase, mod, leaf, ms };
}

test('没有确认类工具：pm_* 只有四个，智能体工具里没有任何确认、拒绝、核实、裁定', () => {
  assert.deepEqual(Object.keys(AGENT_TOOLS).filter(n => n.startsWith('pm_')), PM_TOOLS);
  assert.deepEqual(Object.keys(AGENT_TOOLS).filter(n => /confirm|reject|verify|settle|ruling|approve|decide/.test(n)), []);
});

test('pm_project_list 与 pm_project_get：快照带版本与档位，冲突字段给两边不给单一值，证据只给定位与链接、没有摘录', async t => {
  const { tool, projectId, phase, leaf, ms } = await setup(t);
  const list = await tool('pm_project_list');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.result, [{ id: projectId, name: '企微侧边栏', kind: '功能型', status: '进行中', health: '正常', phase: null, dataAsOf: null, version: 1, pendingDecisions: 1, openRisks: 0, conflicts: 1, pendingSubmissions: 0 }]);
  const snap = (await tool('pm_project_get', { projectId })).body.result;
  assert.ok(!JSON.stringify(snap).includes(EXCERPT), '快照里不能有证据摘录原文');
  assert.equal(snap.project.version, 1);
  assert.equal(snap.project.tiers.health, '待验证');
  assert.equal(snap.phases[0].id, phase);
  const m = snap.milestones.find(x => x.id === ms);
  assert.equal(m.tiers.acceptance, '已确认');
  const [mod] = snap.requirements;
  assert.equal(mod.leaf, false);
  assert.equal(mod.rollup.label, '未开始'); // 冲突中的叶子没有单一值，汇总时按未排期算（#109 的规则）
  assert.ok(!('dev_status' in mod));
  const [l] = mod.children;
  assert.equal(l.id, leaf);
  assert.equal(l.dev_status.value, undefined, '冲突中不给单一值');
  assert.equal(l.dev_status.external, '开发中');
  assert.equal(l.dev_status.conflict.claimed, '已上线');
  assert.deepEqual(l.dev_status.conflict.evidence, { id: l.dev_status.conflict.evidenceId, sourceSystem: '飞书消息', locator: { messageId: 'om_1' }, url: 'https://x/om_1', tier: '待验证', occurredAt: null });
  assert.equal(l.dev_status.externalEvidence.locator.recordId, 'r1');
  assert.deepEqual(snap.conflicts.map(c => [c.id, c.label, c.field, c.external, c.conflict.claimed]), [[leaf, '录单', 'dev_status', '开发中', '已上线']]);
  assert.deepEqual(snap.pendingDecisions.map(d => d.question), ['排课要不要做']);
  assert.equal(snap.sources[0].lastSyncAt !== null, true);
  assert.ok(snap.recentEvents.length > 0 && snap.recentEvents.length <= 20);
  assert.equal((await tool('pm_project_get', { projectId: 'pm-prj-nope' })).status, 404);
  assert.equal((await tool('pm_project_get', {})).status, 400);
});

test('pm_events：按对象、按时间、按条数筛；事件带证据定位，不带摘录；参数不对 400', async t => {
  const { tool, projectId, leaf, ms } = await setup(t);
  const all = (await tool('pm_events', { projectId })).body.result;
  assert.ok(!JSON.stringify(all).includes(EXCERPT));
  const created = all.find(e => e.target_id === ms && e.type === '创建');
  assert.deepEqual(created.evidence.map(e => [e.sourceSystem, e.tier]), [['常浩私聊', '已确认']]);
  const mine = (await tool('pm_events', { projectId, targetType: 'requirement', targetId: leaf })).body.result;
  assert.deepEqual([...new Set(mine.map(e => e.type))], ['创建', '同步', '冲突']);
  assert.equal((await tool('pm_events', { projectId, limit: 2 })).body.result.length, 2);
  assert.equal((await tool('pm_events', { projectId, since: '2099-01-01' })).body.result.length, 0);
  assert.equal((await tool('pm_events', { projectId, targetType: 'requirement' })).status, 400);
  assert.equal((await tool('pm_events', { projectId, limit: 0 })).status, 400);
  assert.equal((await tool('pm_events', { projectId, since: '昨天' })).status, 400);
  assert.equal((await tool('pm_events', { projectId: 'pm-prj-nope' })).status, 404);
});

test('pm_update_submit：只建待确认提交，正式数据不变；提交方取凭据；白名单外 422 带逐项原因；同键换内容 409；调用都记 agent_calls', async t => {
  const { db, pm, tool, projectId, ms, leaf } = await setup(t);
  const ok = await tool('pm_update_submit', { projectId, idempotencyKey: 'k1', declared: { executor: 'claude' }, items: [
    { op: 'update', type: 'milestone', id: ms, field: 'name', value: 'V1.6 正式版', baseVersion: 1, evidence: [{ sourceSystem: '飞书消息', locator: { messageId: 'om_9' } }] },
    { op: 'suggest', type: 'project', id: projectId, field: 'health', value: '有风险', baseVersion: 1 }] });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.result.state, 'pending');
  assert.equal(ok.body.result.agent, 'agumon');
  assert.deepEqual(ok.body.result.items.map(i => [i.op, i.state]), [['update', 'pending'], ['suggest', 'pending']]);
  assert.equal(pm.get('milestone', ms).name, 'V1.6');
  assert.equal(pm.get('project', projectId).health, '正常');
  assert.equal((await tool('pm_update_submit', { projectId, idempotencyKey: 'k1', items: [{ op: 'suggest', type: 'project', id: projectId, field: 'health', value: '阻塞', baseVersion: 1 }] })).status, 409);
  const denied = await tool('pm_update_submit', { projectId, idempotencyKey: 'k2', items: [
    { op: 'update', type: 'project', id: projectId, field: 'health', value: '阻塞', baseVersion: 1 },
    { op: 'update', type: 'requirement', id: leaf, field: 'dev_status', value: '已上线', baseVersion: 3 },
    { op: 'evidence', type: 'requirement', id: leaf, field: 'dev_status', value: '已上线', baseVersion: 3, evidence: [{ sourceSystem: '飞书消息', locator: { messageId: 'om_3' }, tier: '已确认', verifiedBy: '常浩', verifiedAt: 'x' }] }] });
  assert.equal(denied.status, 422);
  assert.equal(denied.body.code, 'PM_NOT_ALLOWED');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pm_submissions WHERE idempotency_key='k2'").get().n, 0);
  assert.equal((await tool('pm_update_submit', { projectId: 'pm-prj-nope', idempotencyKey: 'k3', items: [{}] })).status, 404);
  assert.equal((await tool('pm_update_submit', { idempotencyKey: 'k4', items: [{}] })).status, 400);
  const calls = db.prepare('SELECT agent, tool, status FROM agent_calls ORDER BY id').all().map(c => [c.agent, c.tool, c.status]);
  assert.deepEqual(calls, [['agumon', 'pm_update_submit', 200], ['agumon', 'pm_update_submit', 409], ['agumon', 'pm_update_submit', 422], ['agumon', 'pm_update_submit', 404], ['agumon', 'pm_update_submit', 400]]);
});

test('凭据：没授权 pm_* 的 agent 调用 403 并记录；提交方不能冒充页面（origin 一律 agent）', async t => {
  const { db, tool, projectId, ms } = await setup(t);
  const other = issueAgentToken(db, 'claude-skill', ['project_list']);
  assert.equal((await tool('pm_project_get', { projectId }, other)).status, 403);
  const page = issueAgentToken(db, 'page', ['pm_update_submit']);
  const r = await tool('pm_update_submit', { projectId, idempotencyKey: 'kp', items: [{ op: 'update', type: 'milestone', id: ms, field: 'acceptance', value: '已验收', baseVersion: 1, evidence: [{ sourceSystem: '飞书消息', locator: { messageId: 'om_7' } }] }] }, page);
  assert.equal(r.status, 422, '凭据名叫 page 也只按智能体白名单：已验收只能交建议');
  assert.equal(db.prepare("SELECT tool, status FROM agent_calls WHERE agent='claude-skill'").get().status, 403);
});
