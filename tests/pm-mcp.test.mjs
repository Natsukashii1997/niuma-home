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
  assert.deepEqual([mod.rollup.label, mod.rollup.conflicts, mod.rollup.counts], ['待裁定', 1, { 冲突中: 1 }], '冲突中的叶子不当成未排期（NMP111-P2-01）');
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

// ---------- #111 第 1 轮审查返修的回归测试 ----------
test('NMP111-P1-01：证据定位不收白名单外的键、不收超长值；读出时定位也只给白名单里的键', async t => {
  const { db, pm, tool, projectId, ms } = await setup(t);
  for (const extra of [{ excerpt: EXCERPT }, { quote: EXCERPT }, { rawText: EXCERPT }]) {
    const r = await tool('pm_update_submit', { projectId, idempotencyKey: `x-${Object.keys(extra)[0]}`, items: [{ op: 'evidence', type: 'milestone', id: ms, baseVersion: 1, evidence: [{ sourceSystem: '飞书消息', locator: { messageId: 'om_z', ...extra } }] }] });
    assert.equal(r.status, 422, JSON.stringify(extra));
    assert.match(r.body.error, /定位只能写 messageId、chatId/);
  }
  const long = await tool('pm_update_submit', { projectId, idempotencyKey: 'x-long', items: [{ op: 'evidence', type: 'milestone', id: ms, baseVersion: 1, evidence: [{ sourceSystem: '本地文件', locator: { path: '/a', heading: '长'.repeat(301) } }] }] });
  assert.equal(long.status, 422);
  // 绕过写入校验直接塞进库里的（旧数据、手工改库），读出时也滤掉
  db.prepare("UPDATE pm_evidence SET locator=? WHERE locator=?").run(JSON.stringify({ messageId: 'om_1', rawText: EXCERPT }), JSON.stringify({ messageId: 'om_1' }));
  db.prepare("UPDATE pm_sources SET locator=? WHERE project_id=?").run(JSON.stringify({ tableId: 'tbl', note: EXCERPT }), projectId);
  const snap = (await tool('pm_project_get', { projectId })).body.result;
  assert.ok(!JSON.stringify(snap).includes(EXCERPT));
  assert.deepEqual(snap.sources[0].locator, { tableId: 'tbl' });
  const evs = (await tool('pm_events', { projectId })).body.result;
  assert.ok(!JSON.stringify(evs).includes(EXCERPT));
});

test('NMP111-P1-02：快照里指标带全部口径版本，每条对账引用的版本都找得到', async t => {
  const { pm, tool, projectId } = await setup(t);
  const met = pm.createDirect('metric', projectId, { code: 'M-01', name: '新签金额', formula: 'A', status: '已定稿' });
  const v1 = pm.metricVersions(met)[0].id;
  const chk = (version, n) => pm.createDirect('metric_check', projectId, { metric_id: met, metric_version_id: version, period: `2026-${n}`, conclusion: '一致' }, { evidence: [{ sourceSystem: '本地文件', locator: { path: '/k.xlsx', line: n }, excerpt: EXCERPT }] });
  chk(v1, 10);
  pm.confirm(pm.submitOwner({ projectId, idempotencyKey: 'm2', items: [{ op: 'update', type: 'metric', id: met, field: 'formula', value: 'B', baseVersion: 1, reason: '口径调整' }] }).id, { by: '常浩' });
  const v2 = pm.metricVersions(met)[1].id;
  chk(v2, 11);
  const snap = (await tool('pm_project_get', { projectId })).body.result;
  const m = snap.metrics.find(x => x.id === met);
  assert.deepEqual(m.versions.map(v => [v.version_no, v.content.formula, v.reason]), [[1, 'A', null], [2, 'B', '口径调整']]);
  for (const c of snap.metricChecks) assert.ok(m.versions.some(v => v.id === c.metric_version_id), c.period);
  assert.ok(!JSON.stringify(snap).includes(EXCERPT));
});

test('NMP111-P2-01：冲突中的字段档位两边各给，不给单一档位', async t => {
  const { pm, tool, projectId, leaf } = await setup(t);
  const extEv = pm.fieldView('requirement', leaf, 'dev_status').externalEvidenceId;
  pm.verifyEvidence(extEv, { by: '常浩' });
  const snap = (await tool('pm_project_get', { projectId })).body.result;
  assert.deepEqual(snap.requirements[0].children[0].tiers.dev_status, { state: '冲突中', external: '已确认', conflict: '待验证' });
});

test('NMP111-P2-02：事件时间统一成 UTC，按真实时间排序和筛选；since 严格校验；只取需要的条数', async t => {
  const { pm, tool, projectId } = await setup(t);
  const p2 = pm.createDirect('project', null, { name: '时区' });
  pm.createDirect('task', p2, { title: '东八区早上' }, { occurredAt: '2026-11-30T00:30:00+08:00' }); // UTC 11-29 16:30
  pm.createDirect('task', p2, { title: 'UTC 晚上' }, { occurredAt: '2026-11-29T20:00:00Z' });        // UTC 11-29 20:00
  pm.createDirect('task', p2, { title: '只写日期' }, { occurredAt: '2026-11-29' });                   // 北京 11-29 0 点 = UTC 11-28 16:00
  const all = (await tool('pm_events', { projectId: p2 })).body.result.filter(e => e.target_type === 'task');
  assert.deepEqual(all.map(e => e.after.title), ['只写日期', '东八区早上', 'UTC 晚上']);
  assert.deepEqual(all.map(e => e.occurred_at), ['2026-11-28T16:00:00.000Z', '2026-11-29T16:30:00.000Z', '2026-11-29T20:00:00.000Z']);
  // 项目本身的「创建」事件发生在 11-30（测试时钟），是最晚的一条
  const tasks = r => r.body.result.map(e => e.after?.title ?? e.after?.name);
  assert.deepEqual(tasks(await tool('pm_events', { projectId: p2, limit: 2 })), ['UTC 晚上', '时区']);
  assert.deepEqual(tasks(await tool('pm_events', { projectId: p2, since: '2026-11-29T18:00:00+00:00' })), ['UTC 晚上', '时区']);
  assert.deepEqual(tasks(await tool('pm_events', { projectId: p2, since: '2026-11-30' })), ['东八区早上', 'UTC 晚上', '时区'], '北京 11-30 0 点（UTC 11-29 16:00）之后');
  for (const bad of ['2026-99-99', '2026-02-30', '2026-11-29T20:00:00', '2026-11-29x', '昨天']) assert.equal((await tool('pm_events', { projectId: p2, since: bad })).status, 400, bad);
  assert.throws(() => pm.createDirect('task', p2, { title: 'x' }, { occurredAt: '2026-13-01' }), /事件发生时间不合法/);
});
