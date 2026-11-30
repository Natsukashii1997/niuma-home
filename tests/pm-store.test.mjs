import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { openDb } from '../server/db.mjs';
import { PM_TYPES, agentMay } from '../server/pm-model.mjs';
import { createPmStore, rollupLabel, evidenceError } from '../server/pm-store.mjs';

function setup(t) {
  assert.ok(process.env.WORKDESK_DATA_DIR);
  const dir = mkdtempSync(path.join(process.env.WORKDESK_DATA_DIR, 'pm-store-')), db = openDb(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  let clock = Date.parse('2026-11-30T02:00:00Z');
  const store = createPmStore(db, { now: () => (clock += 1000) });
  const projectId = store.createDirect('project', null, { name: '企微侧边栏', kind: '功能型', status: '进行中', health: '正常' }, { by: '常浩' });
  return { db, store, projectId };
}
// 智能体交的证据：不带档位（按「待验证」）。
const ev = (n = 1) => ({ sourceSystem: '飞书消息', locator: { messageId: `om_${n}` }, excerpt: '开发回复：已上线' });
// 常浩核实过的证据（只有页面和迁移能直接写）。
const verified = (n = 1) => ({ ...ev(n), tier: '已确认', verifiedBy: '常浩', verifiedAt: '2026-11-30T01:00:00Z' });
const table = (n, revision = 1) => ({ sourceSystem: '飞书多维表格', locator: { appToken: 'app', tableId: 'tbl', recordId: `r${n}`, revision } });
let key = 0;
const submitOne = (store, projectId, item, extra = {}) => store.submit({ agent: 'agumon', projectId, idempotencyKey: `k-${++key}`, items: [item], ...extra });
const confirmOne = (store, projectId, item) => store.confirm(submitOne(store, projectId, item).id, { by: '常浩' }).results[0];

test('表结构与登记表一致：每个字段都有列，可改的行都带 version；v13 去掉的表不再建；推进事件只追加', t => {
  const { db, store, projectId } = setup(t);
  for (const [type, def] of Object.entries(PM_TYPES)) {
    const cols = new Set(db.prepare(`PRAGMA table_info(${def.table})`).all().map(c => c.name));
    for (const f of Object.keys(def.fields)) assert.ok(cols.has(f), `${def.table} 缺列 ${f}`);
    // 反过来：表里的每一列都要在登记表里（#108 发现对账的 sides / diff / tolerance 三个字段被同一行的注释吞掉，表里有列、登记表没有）
    for (const c of cols) if (!['id', 'project_id', 'version', 'created_at', 'updated_at'].includes(c)) assert.ok(def.fields[c], `${def.table} 的列 ${c} 不在 pm-model 登记表里`);
    assert.ok(cols.has('version'), `${def.table} 缺 version`);
    if (type !== 'project') assert.ok(cols.has('project_id'));
  }
  for (const gone of ['pm_workstreams', 'pm_task_links', 'pm_deliverables', 'pm_agent_scope']) assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(gone), undefined, `${gone} 不该再建`);
  const [e] = store.events(projectId);
  assert.equal(e.type, '创建');
  assert.throws(() => db.prepare("UPDATE pm_events SET summary='x' WHERE id=?").run(e.id), /只追加/);
  assert.throws(() => db.prepare('DELETE FROM pm_events WHERE id=?').run(e.id), /只追加/);
  const fix = store.correct(e.id, { summary: '项目名记错了', by: '常浩' });
  const list = store.events(projectId);
  assert.equal(list.find(x => x.id === e.id).corrected, true);
  assert.equal(list.find(x => x.id === fix).corrects_event_id, e.id);
});

test('需求树：父级汇总标签与未拆分；模块不能写叶子字段；带叶子字段的需求不能挂子项；不能挂出环', t => {
  assert.equal(rollupLabel([]), '未拆分');
  assert.equal(rollupLabel([{ scope_status: '不做' }]), '不纳入范围');
  assert.equal(rollupLabel([{ dev_status: '已上线' }, { dev_status: '已上线', scope_status: '暂缓' }, { scope_status: '不做' }]), '已上线');
  assert.equal(rollupLabel([{ dev_status: '已上线' }, { dev_status: '开发中' }]), '部分上线');
  assert.equal(rollupLabel([{ dev_status: '已排期' }, { dev_status: '未排期' }]), '推进中');
  assert.equal(rollupLabel([{ dev_status: '未排期' }, { dev_status: null, scope_status: '暂缓' }]), '未开始');
  const { store, projectId } = setup(t);
  const mod = store.createDirect('requirement', projectId, { level: '模块', title: '今日待办', workstream: '销售端' });
  const empty = store.createDirect('requirement', projectId, { level: '模块', title: '案例话术' });
  const a1 = store.createDirect('requirement', projectId, { level: '功能点', title: '录单', parent_id: mod, dev_status: '已上线' });
  store.createDirect('requirement', projectId, { level: '小需求', title: '排课', parent_id: mod, dev_status: '开发中', scope_status: '暂缓' });
  const [a, b] = store.requirementTree(projectId);
  assert.equal(a.rollup.label, '部分上线');
  assert.deepEqual(a.rollup.counts, { 已上线: 1, 开发中: 1 });
  assert.equal(a.rollup.paused, 1);
  assert.equal('dev_status' in a, false, '父级不带叶子字段');
  assert.equal(b.rollup.label, '未拆分');
  assert.equal(store.get('requirement', mod).dev_status, null);
  // 模块即使没有子项也不是叶子
  assert.throws(() => store.createDirect('requirement', projectId, { level: '模块', title: 'x', dev_status: '开发中' }), /模块即使没有子项/);
  assert.match(confirmOne(store, projectId, { op: 'update', type: 'requirement', id: empty, field: 'launch_date', value: '2026-12-01', baseVersion: 1 }).error, /模块即使没有子项/);
  // 带着开发状态的叶子不能直接挂子项
  assert.throws(() => store.createDirect('requirement', projectId, { level: '小需求', title: '录单-批量', parent_id: a1 }), /不能直接挂子项/);
  // 环：mod 挂到自己的下级下面
  const c1 = store.createDirect('requirement', projectId, { level: '功能点', title: '子', parent_id: empty });
  const c2 = store.createDirect('requirement', projectId, { level: '小需求', title: '孙', parent_id: c1 });
  assert.match(confirmOne(store, projectId, { op: 'update', type: 'requirement', id: empty, field: 'parent_id', value: c2, baseVersion: 1 }).error, /形成环/);
  assert.match(confirmOne(store, projectId, { op: 'update', type: 'requirement', id: c1, field: 'parent_id', value: c1, baseVersion: 1 }).error, /自己下面/);
});

test('提交白名单：常浩专属回 422 提示改交建议；系统字段、外部权威字段（含建议）、新建项目都拒；决策必须以「待决策」带问题新建；引用要在同一项目', t => {
  const { store, projectId } = setup(t);
  const other = store.createDirect('project', null, { name: '中台数据看板', kind: '指标型' });
  const leaf = store.createDirect('requirement', projectId, { level: '小需求', title: '录单' });
  const p = store.get('project', projectId);
  const reject = (item, re) => assert.throws(() => submitOne(store, projectId, item), e => e.status === 422 && re.test(e.message));
  reject({ op: 'update', type: 'project', id: projectId, field: 'health', value: '阻塞', baseVersion: p.version }, /只能由常浩本人定.*op=suggest/);
  reject({ op: 'update', type: 'project', id: projectId, field: 'data_as_of', value: 'x', baseVersion: p.version }, /不接受提交/);
  reject({ op: 'suggest', type: 'project', id: projectId, field: 'data_as_of', value: 'x', baseVersion: p.version }, /不接受提交/);
  reject({ op: 'update', type: 'requirement', id: leaf, field: 'acceptance', value: '已验收', baseVersion: 1 }, /已验收.*只能由常浩本人定/);
  reject({ op: 'create', type: 'project', values: { name: 'x' } }, /不能新建项目/);
  reject({ op: 'create', type: 'requirement', values: { title: 'x', parent_id: store.createDirect('requirement', other, { title: '别的项目' }) } }, /不在这个项目里/);
  reject({ op: 'update', type: 'requirement', id: leaf, field: 'dev_status', value: '开发', baseVersion: 1 }, /只能取/);
  reject({ op: 'create', type: 'decision', values: { question: '营销战役放哪' } }, /待决策.*question/);
  reject({ op: 'create', type: 'decision', values: { status: '待决策' } }, /待决策.*question/);
  reject({ op: 'create', type: 'decision', values: { status: '已决定', question: 'x' } }, /待决策/);
  const src = store.addSource(projectId, { kind: '飞书多维表格', locator: { appToken: 'app', tableId: 'tbl' }, fields: ['dev_status'] });
  store.registerExternal('requirement', leaf, 'dev_status', src);
  reject({ op: 'update', type: 'requirement', id: leaf, field: 'dev_status', value: '已上线', baseVersion: 1 }, /外部来源为准/);
  reject({ op: 'suggest', type: 'requirement', id: leaf, field: 'dev_status', value: '已上线', baseVersion: 1 }, /外部来源为准.*只能附证据/);
  assert.equal(agentMay('decision', 'status', '已决定').ok, false);
  // 能交的：建议、待决策、附证据
  const s = store.submit({ agent: 'agumon', projectId, idempotencyKey: 'ok-1', items: [
    { op: 'suggest', type: 'project', id: projectId, field: 'health', value: '有风险', baseVersion: p.version, reason: '排课延期' },
    { op: 'create', type: 'decision', values: { status: '待决策', question: '营销战役放哪', options: ['营销页', '首页'] } },
    { op: 'evidence', type: 'requirement', id: leaf, field: 'dev_status', value: '已上线', baseVersion: 1, evidence: [ev()] },
  ] });
  assert.equal(s.state, 'pending');
  assert.deepEqual(s.items.map(i => i.state), ['pending', 'pending', 'pending']);
});

test('证据门禁：定位按来源必填、不收空定位；智能体不能自标「已确认」；新建对账结论和已验收都要附证据', t => {
  const { store, projectId } = setup(t);
  assert.match(evidenceError({ sourceSystem: '飞书消息', locator: {} }), /定位缺：messageId/);
  assert.match(evidenceError({ sourceSystem: '飞书消息', locator: [] }), /要有定位/);
  assert.match(evidenceError({ sourceSystem: '飞书文档', locator: { docToken: 'd' } }), /revision/);
  assert.match(evidenceError({ sourceSystem: '本地文件', locator: { path: 'a.md' } }), /line \/ heading \/ jsonPath/);
  assert.equal(evidenceError({ sourceSystem: '本地文件', locator: { path: 'a.md', heading: '已定做法' } }), null);
  assert.match(evidenceError({ ...ev(), tier: '已确认' }), /核实人和核实时间/);
  assert.match(evidenceError(verified(), { agent: true }), /只由常浩在页面确认产生/);
  assert.match(evidenceError({ ...ev(), tier: '未知' }, { agent: true }), /不能自选档位/);
  assert.match(evidenceError({ sourceSystem: '飞书多维表格', locator: { appToken: 'a', tableId: 't', recordId: 'r' } }), /定位缺：revision/);
  const met = store.createDirect('metric', projectId, { code: 'M01', name: '续费率', formula: 'a/b', status: '已定稿' });
  const [v1] = store.metricVersions(met);
  const reject = (item, re) => assert.throws(() => submitOne(store, projectId, item), e => e.status === 422 && re.test(e.message));
  reject({ op: 'create', type: 'metric_check', values: { metric_id: met, metric_version_id: v1.id, conclusion: '一致' } }, /必须附证据/);
  reject({ op: 'create', type: 'metric_check', values: { metric_id: met, conclusion: '有差异待解释' } }, /必须附证据/);
  reject({ op: 'create', type: 'metric_check', values: { metric_id: met, conclusion: '一致' }, evidence: [{ sourceSystem: '本地文件', locator: {} }] }, /定位缺/);
  reject({ op: 'create', type: 'metric_check', values: { metric_id: met, conclusion: '一致' }, evidence: [verified()] }, /只由常浩/);
  assert.throws(() => store.createDirect('metric_check', projectId, { metric_id: met, conclusion: '一致' }), /必须至少挂一条证据/);
  assert.throws(() => store.createDirect('metric_check', projectId, { metric_id: met, metric_version_id: v1.id, conclusion: '一致' }, { evidenceCount: 1 }), /必须至少挂一条证据/, '自报证据数量不算');
  reject({ op: 'create', type: 'metric_check', values: { metric_id: met, conclusion: '一致' }, evidence: [{ ...ev(), tier: '未知' }] }, /不能自选档位/);
  const local = { sourceSystem: '本地文件', locator: { path: '路觅大盘10月指标核对.xlsx', line: 12 } };
  const r = confirmOne(store, projectId, { op: 'create', type: 'metric_check', values: { metric_id: met, metric_version_id: v1.id, period: '2026-10', conclusion: '一致' }, evidence: [local] });
  assert.equal(r.state, 'confirmed');
  assert.equal(store.assurance('metric_check', r.createdId, ''), '待验证', '智能体交的证据按待验证');
  // 对账绑的版本必须属于这个指标
  const met2 = store.createDirect('metric', projectId, { code: 'M02', name: '到课率' });
  assert.match(confirmOne(store, projectId, { op: 'create', type: 'metric_check', values: { metric_id: met2, metric_version_id: v1.id, conclusion: '一致' }, evidence: [local] }).error, /不是指标/);
  assert.match(confirmOne(store, projectId, { op: 'create', type: 'metric_check', values: { conclusion: '一致' }, evidence: [local] }).error, /必须写指标/);
  assert.match(confirmOne(store, projectId, { op: 'update', type: 'metric_check', id: r.createdId, field: 'metric_version_id', value: null, baseVersion: 1 }).error, /必须写指标/);
});

test('幂等：同一个 key 同内容返回同一个提交，内容不同报 409', t => {
  const { store, projectId } = setup(t);
  const item = { op: 'create', type: 'task', values: { title: '班主任全盘测试', status: '待办' } };
  const a = store.submit({ agent: 'agumon', projectId, idempotencyKey: 'same', items: [item] });
  const b = store.submit({ agent: 'agumon', projectId, idempotencyKey: 'same', items: [item] });
  assert.equal(a.id, b.id);
  assert.throws(() => store.submit({ agent: 'agumon', projectId, idempotencyKey: 'same', items: [{ ...item, values: { title: '别的' } }] }), e => e.status === 409);
  assert.throws(() => store.submit({ agent: 'claude-skill', projectId, idempotencyKey: 'same', items: [item] }), e => e.status === 409);
});

test('确认：版本对上才写，写一次 version+1 并记事件；版本过期标 stale 不覆盖；附证据也查版本；同一项不会被确认两次', t => {
  const { store, projectId } = setup(t);
  const task = store.createDirect('task', projectId, { title: '两轮访谈验收', status: '待办' });
  const s1 = submitOne(store, projectId, { op: 'update', type: 'task', id: task, field: 'status', value: '进行中', baseVersion: 1 });
  const s2 = submitOne(store, projectId, { op: 'update', type: 'task', id: task, field: 'status', value: '已完成', baseVersion: 1 });
  const s3 = submitOne(store, projectId, { op: 'evidence', type: 'task', id: task, field: 'status', value: '待办', baseVersion: 1, evidence: [ev()] });
  assert.throws(() => store.confirm(s1.id, {}), /确认人/);
  const r1 = store.confirm(s1.id, { by: '常浩' });
  assert.equal(r1.results[0].state, 'confirmed');
  assert.equal(store.get('task', task).version, 2);
  assert.equal(store.submission(s2.id).items[0].state, 'stale', '预览时就显示过期');
  assert.equal(store.confirm(s2.id, { by: '常浩' }).results[0].state, 'stale');
  assert.equal(store.get('task', task).status, '进行中', '过期提交不覆盖');
  assert.equal(store.confirm(s3.id, { by: '常浩' }).results[0].state, 'stale', '附证据时对象已变也算过期');
  const changes = store.events(projectId, { targetType: 'task', targetId: task });
  assert.deepEqual(changes.map(e => [e.type, e.after]), [['创建', { title: '两轮访谈验收', status: '待办' }], ['状态变化', '进行中']]);
  assert.equal(changes[1].confirmed_by, '常浩');
  assert.throws(() => store.confirm(s1.id, { by: '常浩' }), e => e.status === 409);
  // 只确认其中一项后再确认同一项：不重复建对象
  const s4 = store.submit({ agent: 'agumon', projectId, idempotencyKey: 'twice', items: [
    { op: 'create', type: 'task', values: { title: '销售侧栏完整功能使用测试', status: '待办' } },
    { op: 'create', type: 'task', values: { title: '别的', status: '待办' } },
  ] });
  const first = s4.items[0].id;
  store.confirm(s4.id, { by: '常浩', only: [first] });
  assert.deepEqual(store.confirm(s4.id, { by: '常浩', only: [first] }).results, []);
  assert.equal(store.project(projectId).tasks.filter(x => x.title === '销售侧栏完整功能使用测试').length, 1);
});

test('确认一项是一个事务：中途失败整体回滚，不留半条；失败状态单独落库；其他项照常', t => {
  const { db, store, projectId } = setup(t);
  const leaf = store.createDirect('requirement', projectId, { level: '模块', title: '今日待办' });
  const task = store.createDirect('task', projectId, { title: 't', status: '待办' });
  const before = { evidence: db.prepare('SELECT COUNT(*) n FROM pm_evidence').get().n, events: db.prepare('SELECT COUNT(*) n FROM pm_events').get().n };
  const s = store.submit({ agent: 'agumon', projectId, idempotencyKey: 'tx', items: [
    // 两条证据先写进去，随后改字段时违反规则（模块不能写叶子字段）：整项回滚
    { op: 'update', type: 'requirement', id: leaf, field: 'dev_status', value: '开发中', baseVersion: 1, evidence: [ev(1), ev(2)] },
    { op: 'update', type: 'task', id: task, field: 'status', value: '已完成', baseVersion: 1 },
  ] });
  const r = store.confirm(s.id, { by: '常浩' });
  assert.deepEqual(r.results.map(x => x.state), ['failed', 'confirmed']);
  assert.match(r.results[0].error, /模块即使没有子项/);
  assert.equal(store.get('requirement', leaf).dev_status, null);
  assert.equal(store.get('requirement', leaf).version, 1);
  assert.equal(store.submission(s.id).items[0].state, 'failed');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM pm_evidence').get().n, before.evidence, '失败项的证据一并回滚');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM pm_events').get().n, before.events + 1, '只有成功那项的事件');
});

test('§6.2 规则：已验收必须有证据；同一项目一个进行中阶段；改计划日期要原因；指标定稿后改口径新开版本；阶段顺序和项目结束只提示不拦', t => {
  const { store, projectId } = setup(t);
  const leaf = store.createDirect('requirement', projectId, { level: '小需求', title: '录单' });
  assert.match(confirmOne(store, projectId, { op: 'suggest', type: 'requirement', id: leaf, field: 'acceptance', value: '已验收', baseVersion: 1 }).error, /至少挂一条证据/);
  assert.equal(confirmOne(store, projectId, { op: 'suggest', type: 'requirement', id: leaf, field: 'acceptance', value: '已验收', baseVersion: 1, evidence: [ev()] }).state, 'confirmed');
  const p1 = store.createDirect('phase', projectId, { name: '内测', seq: 1, status: '进行中' });
  const p2 = store.createDirect('phase', projectId, { name: '推广', seq: 2, status: '未开始' });
  assert.match(confirmOne(store, projectId, { op: 'suggest', type: 'phase', id: p2, field: 'status', value: '进行中', baseVersion: 1 }).error, /最多一个进行中/);
  // 上一阶段没完成就前进：预览里提示，确认照样能过
  assert.equal(confirmOne(store, projectId, { op: 'suggest', type: 'phase', id: p1, field: 'status', value: '已跳过', baseVersion: 1 }).state, 'confirmed');
  const p3 = store.createDirect('phase', projectId, { name: '复盘', seq: 3, status: '未开始' });
  const sp = submitOne(store, projectId, { op: 'suggest', type: 'phase', id: p3, field: 'status', value: '进行中', baseVersion: 1 });
  assert.match(store.submission(sp.id).items[0].hints[0], /前面的阶段还没完成：推广/);
  assert.equal(store.confirm(sp.id, { by: '常浩' }).results[0].state, 'confirmed');
  const sx = submitOne(store, projectId, { op: 'suggest', type: 'project', id: projectId, field: 'phase_id', value: p2, baseVersion: 1 });
  assert.match(store.submission(sx.id).items[0].hints[0], /不是进行中/);
  const m = store.createDirect('milestone', projectId, { name: '今日待办上线', phase_id: p3, plan_date: '2026-11-20' });
  assert.match(confirmOne(store, projectId, { op: 'update', type: 'milestone', id: m, field: 'plan_date', value: '2026-12-08', baseVersion: 1 }).error, /原因/);
  assert.equal(confirmOne(store, projectId, { op: 'update', type: 'milestone', id: m, field: 'plan_date', value: '2026-12-08', baseVersion: 1, reason: '开发资源调整' }).state, 'confirmed');
  assert.equal(store.events(projectId, { targetType: 'milestone', targetId: m }).at(-1).type, '改期');
  const se = submitOne(store, projectId, { op: 'suggest', type: 'project', id: projectId, field: 'status', value: '已结束', baseVersion: store.get('project', projectId).version });
  assert.match(store.submission(se.id).items[0].hints[0], /未验收的里程碑：今日待办上线/);
  assert.equal(store.confirm(se.id, { by: '常浩' }).results[0].state, 'confirmed', '常浩确认后照样能结束');
  const met = store.createDirect('metric', projectId, { code: 'M01', name: '续费率', formula: 'a/b', status: '已定稿' });
  assert.equal(confirmOne(store, projectId, { op: 'update', type: 'metric', id: met, field: 'formula', value: 'a/(b+c)', baseVersion: 1, reason: '评审改口径' }).state, 'confirmed');
  assert.deepEqual(store.metricVersions(met).map(v => [v.version_no, v.content.formula]), [[1, 'a/b'], [2, 'a/(b+c)']]);
});

test('外部权威字段：冲突中不给单一当前值；与裁定或冲突值一致才解除并清裁定，否则保持冲突；判外部值对也清裁定，新冲突不继承旧裁定', t => {
  const { store, projectId } = setup(t);
  const src = store.addSource(projectId, { kind: '飞书多维表格', locator: { appToken: 'app', tableId: 'tbl' }, fields: ['dev_status'], staleDays: 2 });
  const leaf = store.createDirect('requirement', projectId, { level: '小需求', title: '录单' });
  store.registerExternal('requirement', leaf, 'dev_status', src);
  assert.throws(() => store.registerExternal('requirement', leaf, 'launch_date', 'src-nope'), /没有这个来源/);
  store.syncExternal('requirement', leaf, 'dev_status', { value: '开发中', evidence: table(1) });
  let view = store.fieldView('requirement', leaf, 'dev_status');
  assert.equal(view.value, '开发中');
  assert.ok(view.externalEvidenceId, '外部原始值带证据');
  assert.ok(view.lastSyncAt, '同步时间记在来源上');
  // 群里开发回复已上线 → 冲突
  store.confirm(submitOne(store, projectId, { op: 'evidence', type: 'requirement', id: leaf, field: 'dev_status', value: '已上线', baseVersion: store.get('requirement', leaf).version, evidence: [ev()] }).id, { by: '常浩' });
  view = store.fieldView('requirement', leaf, 'dev_status');
  assert.equal(view.conflict.state, '冲突中');
  assert.equal('value' in view, false, '冲突中不返回单一当前值');
  assert.equal(view.external, '开发中');
  // 外部值变成冲突证据所指的值 → 解除；值变了没给新证据，旧证据不再挂在新值上
  assert.equal(store.syncExternal('requirement', leaf, 'dev_status', { value: '已上线' }).state, '无');
  view = store.fieldView('requirement', leaf, 'dev_status');
  assert.equal(view.value, '已上线');
  assert.equal(view.externalEvidenceId, null);
  // 人工裁定后：外部值变成别的仍不一致 → 保持冲突，裁定有效；变成裁定值 → 解除并清裁定
  const leaf2 = store.createDirect('requirement', projectId, { level: '小需求', title: '排课' });
  store.registerExternal('requirement', leaf2, 'dev_status', src);
  store.syncExternal('requirement', leaf2, 'dev_status', { value: '开发中', evidence: table(2) });
  assert.throws(() => store.raiseConflict('requirement', leaf2, 'dev_status', { value: '已上线' }), /要有这个项目里的证据/);
  store.raiseConflict('requirement', leaf2, 'dev_status', { value: '已上线', evidenceId: store.addEvidence(projectId, ev(2)) });
  store.settleConflict('requirement', leaf2, 'dev_status', { value: '已上线', reason: '群里卢文确认已上线', by: '常浩' });
  assert.equal(store.syncExternal('requirement', leaf2, 'dev_status', { value: '测试中', evidence: table(2) }).state, '冲突中');
  view = store.fieldView('requirement', leaf2, 'dev_status');
  assert.equal(view.ruling.value, '已上线');
  assert.equal(view.external, '测试中');
  assert.equal(store.syncExternal('requirement', leaf2, 'dev_status', { value: '已上线', evidence: table(2) }).state, '无');
  assert.equal(store.fieldView('requirement', leaf2, 'dev_status').ruling, undefined);
  const evs = store.events(projectId, { targetType: 'requirement', targetId: leaf2 });
  assert.ok(evs.some(e => e.type === '裁定'));
  assert.equal(evs.at(-1).summary, '外部值与裁定一致，冲突解除');
  // 回归：人工裁定 A → 判外部值对 → 新冲突 B → 外部同步成 B，应解除（不拿旧裁定比）
  const leaf3 = store.createDirect('requirement', projectId, { level: '小需求', title: '学情' });
  store.registerExternal('requirement', leaf3, 'dev_status', src);
  store.syncExternal('requirement', leaf3, 'dev_status', { value: '开发中', evidence: table(3) });
  store.raiseConflict('requirement', leaf3, 'dev_status', { value: '测试中', evidenceId: store.addEvidence(projectId, ev(3)) });
  store.settleConflict('requirement', leaf3, 'dev_status', { value: '测试中', reason: '先按测试中', by: '常浩' });
  store.settleConflict('requirement', leaf3, 'dev_status', { externalIsRight: true, by: '常浩' });
  assert.equal(store.fieldView('requirement', leaf3, 'dev_status').value, '开发中');
  store.raiseConflict('requirement', leaf3, 'dev_status', { value: '已上线', evidenceId: store.addEvidence(projectId, ev(4)) });
  assert.equal(store.fieldView('requirement', leaf3, 'dev_status').ruling, null, '新冲突不继承旧裁定');
  assert.equal(store.syncExternal('requirement', leaf3, 'dev_status', { value: '已上线', evidence: table(3) }).state, '无');
});

test('证据档位：没有证据按待验证；常浩核实后才是已确认；摘录超过 300 字拒绝', t => {
  const { db, store, projectId } = setup(t);
  const leaf = store.createDirect('requirement', projectId, { level: '小需求', title: '录单' });
  assert.equal(store.assurance('requirement', leaf, 'delivery'), '待验证');
  // 挂证据只有两条路：提交附证据（常浩确认），或建对象时一起附；不再有单独的手工挂接入口
  assert.equal(store.linkEvidence, undefined);
  const r = confirmOne(store, projectId, { op: 'evidence', type: 'requirement', id: leaf, field: 'delivery', value: null, baseVersion: 1, evidence: [ev()] });
  const id = db.prepare("SELECT evidence_id FROM pm_evidence_links WHERE target_type='event' AND target_id=?").get(r.eventId).evidence_id;
  assert.equal(store.events(projectId, { targetType: 'requirement', targetId: leaf }).at(-1).type, '证据', '挂证据有事件');
  assert.equal(store.assurance('requirement', leaf, 'delivery'), '待验证');
  assert.throws(() => store.verifyEvidence(id, {}), /核实人/);
  store.verifyEvidence(id, { by: '常浩' });
  assert.equal(store.assurance('requirement', leaf, 'delivery'), '已确认');
  assert.equal(store.addEvidence(projectId, verified(9)).startsWith('pm-evd-'), true, '带核实人和时间的已确认证据可以直接写（页面、迁移用）');
  assert.throws(() => store.addEvidence(projectId, { ...ev(), excerpt: '字'.repeat(301) }), /300/);
  assert.throws(() => store.addEvidence('pm-prj-nope', ev()), /没有这个project/, '不能给不存在的项目建证据');
});

test('证据只支撑它对应的那个值：值变了旧证据不再挂在字段上；创建、附证据、同步的证据都挂到事件；同出处不重复记', t => {
  const { db, store, projectId } = setup(t);
  const eventLinks = eventId => db.prepare("SELECT evidence_id FROM pm_evidence_links WHERE target_type='event' AND target_id=?").all(eventId).map(r => r.evidence_id);
  // 创建时附的证据挂到「创建」事件
  const met = store.createDirect('metric', projectId, { code: 'M01', name: '续费率' });
  const [v1] = store.metricVersions(met);
  const local = { sourceSystem: '本地文件', locator: { path: '对账.xlsx', line: 3 } };
  const c = confirmOne(store, projectId, { op: 'create', type: 'metric_check', values: { metric_id: met, metric_version_id: v1.id, conclusion: '一致' }, evidence: [local] });
  assert.equal(eventLinks(c.eventId).length, 1);
  // 附证据：支撑当前值的挂字段 + 事件；证明另一个值的只挂事件
  const leaf = store.createDirect('requirement', projectId, { level: '小需求', title: '录单', acceptance: '待验收' });
  const e1 = confirmOne(store, projectId, { op: 'evidence', type: 'requirement', id: leaf, field: 'acceptance', value: '待验收', baseVersion: 1, evidence: [ev(1)] });
  assert.equal(eventLinks(e1.eventId).length, 1);
  assert.equal(store.assurance('requirement', leaf, 'acceptance'), '待验证');
  const e2 = confirmOne(store, projectId, { op: 'evidence', type: 'requirement', id: leaf, field: 'acceptance', value: '返修', baseVersion: 1, evidence: [ev(2)] });
  assert.equal(eventLinks(e2.eventId).length, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM pm_evidence_links WHERE target_type='requirement' AND target_id=? AND field='acceptance'").get(leaf).n, 1, '证明别的值的证据不挂字段');
  // 值变了：旧证据不支撑新值，要证据的新值必须这次附上
  store.verifyEvidence(eventLinks(e1.eventId)[0], { by: '常浩' });
  assert.equal(store.assurance('requirement', leaf, 'acceptance'), '已确认');
  assert.match(confirmOne(store, projectId, { op: 'suggest', type: 'requirement', id: leaf, field: 'acceptance', value: '已验收', baseVersion: 1 }).error, /至少挂一条证据/, '旧值的证据不算');
  assert.equal(confirmOne(store, projectId, { op: 'update', type: 'requirement', id: leaf, field: 'acceptance', value: '返修', baseVersion: 1 }).state, 'confirmed');
  assert.equal(store.assurance('requirement', leaf, 'acceptance'), '待验证', '旧值的已确认证据不再挂在新值上');
  // 外部字段：已确认的 E1 → 外部值变了且没新证据 → 指针为空、档位待验证
  const src = store.addSource(projectId, { kind: '飞书多维表格', locator: { appToken: 'app', tableId: 'tbl' }, fields: ['dev_status'] });
  const leaf2 = store.createDirect('requirement', projectId, { level: '小需求', title: '排课' });
  store.registerExternal('requirement', leaf2, 'dev_status', src);
  store.syncExternal('requirement', leaf2, 'dev_status', { value: '开发中', evidence: { ...table(1), tier: '已确认', verifiedBy: '常浩', verifiedAt: '2026-11-30T01:00:00Z' } });
  assert.equal(store.assurance('requirement', leaf2, 'dev_status'), '已确认');
  const count = () => store.events(projectId, { targetType: 'requirement', targetId: leaf2 }).filter(e => e.type === '同步').length;
  store.syncExternal('requirement', leaf2, 'dev_status', { value: '开发中', evidence: { ...table(1), tier: '已确认', verifiedBy: '常浩', verifiedAt: '2026-11-30T01:00:00Z' } });
  assert.equal(count(), 1, '同一出处、值没变：不另记');
  store.syncExternal('requirement', leaf2, 'dev_status', { value: '开发中', evidence: table(1, 2) });
  assert.equal(count(), 2, '值没变但换了出处：记一笔');
  assert.equal(store.events(projectId, { targetType: 'requirement', targetId: leaf2 }).at(-1).summary, '外部值没变，换了出处');
  store.syncExternal('requirement', leaf2, 'dev_status', { value: '测试中' });
  assert.equal(store.fieldView('requirement', leaf2, 'dev_status').externalEvidenceId, null);
  assert.equal(store.assurance('requirement', leaf2, 'dev_status'), '待验证');
});

test('外部来源登记：来源要同项目且负责这个字段；需求上只登记叶子字段、目标得是叶子；登记过的叶子不能改成模块；任务只能关联一个对象', t => {
  const { store, projectId } = setup(t);
  const other = store.createDirect('project', null, { name: '中台数据看板', kind: '指标型' });
  const srcA = store.addSource(projectId, { kind: '飞书多维表格', locator: { appToken: 'app', tableId: 'tbl' }, fields: ['dev_status'] });
  const srcB = store.addSource(other, { kind: '飞书多维表格', locator: { appToken: 'app2', tableId: 'tbl2' }, fields: ['dev_status'] });
  const leaf = store.createDirect('requirement', projectId, { level: '小需求', title: '录单' });
  const mod = store.createDirect('requirement', projectId, { level: '模块', title: '今日待办' });
  const parent = store.createDirect('requirement', projectId, { level: '功能点', title: '有子项' });
  store.createDirect('requirement', projectId, { level: '小需求', title: '子', parent_id: parent });
  assert.throws(() => store.registerExternal('requirement', leaf, 'dev_status', srcB), /不属于这个对象所在的项目/);
  assert.throws(() => store.registerExternal('requirement', leaf, 'launch_date', srcA), /没有登记负责字段 launch_date/);
  assert.throws(() => store.registerExternal('requirement', leaf, 'nope', srcA), /没有可登记外部来源的字段/);
  const srcT = store.addSource(projectId, { kind: '飞书多维表格', locator: { appToken: 'app', tableId: 'tbl' }, fields: ['dev_status', 'title'] });
  assert.throws(() => store.registerExternal('requirement', leaf, 'title', srcT), /只有叶子字段/);
  assert.throws(() => store.registerExternal('requirement', mod, 'dev_status', srcA), /不是叶子需求/);
  assert.throws(() => store.registerExternal('requirement', parent, 'dev_status', srcA), /不是叶子需求/);
  store.registerExternal('requirement', leaf, 'dev_status', srcA);
  assert.match(confirmOne(store, projectId, { op: 'update', type: 'requirement', id: leaf, field: 'level', value: '模块', baseVersion: 1 }).error, /登记了外部来源/);
  const req = store.createDirect('requirement', projectId, { level: '小需求', title: '排课' });
  const m = store.createDirect('milestone', projectId, { name: '上线' });
  assert.throws(() => store.createDirect('task', projectId, { title: 't', requirement_id: req, milestone_id: m }), /只能关联一个/);
  const task = store.createDirect('task', projectId, { title: 't', requirement_id: req });
  assert.match(confirmOne(store, projectId, { op: 'update', type: 'task', id: task, field: 'milestone_id', value: m, baseVersion: 1 }).error, /只能关联一个/);
});

test('证据和它证明的值绑在一起：对象级证据不算字段的证据；智能体不能引用已有证据；附到字段要写明证明的值；外部值变了，之前的提交标过期', t => {
  const { store, projectId } = setup(t);
  // 建对象时附的已确认证据：只算对象本身和「要证据」的字段（记下证明的值），不算其他字段
  const req = store.createDirect('requirement', projectId, { level: '小需求', title: '录单', acceptance: '已验收', delivery: '已确认交付' }, { evidence: [verified(1)] });
  assert.equal(store.assurance('requirement', req, ''), '已确认', '对象本身有证据');
  assert.equal(store.assurance('requirement', req, 'acceptance'), '已确认', '已验收要证据，证据明确挂在这个字段、这个值上');
  assert.equal(store.assurance('requirement', req, 'delivery'), '待验证', '对象级证据不算交付确认的证据');
  // 改了值：旧值的证据不支撑新值
  assert.equal(confirmOne(store, projectId, { op: 'update', type: 'requirement', id: req, field: 'acceptance', value: '返修', baseVersion: 1 }).state, 'confirmed');
  assert.equal(store.assurance('requirement', req, 'acceptance'), '待验证');
  assert.equal(store.assurance('requirement', req, ''), '已确认', '对象级证据还在，只是不算字段的');
  // 引用已有证据（即使已核实）一律拒绝，要附新证据
  const other = store.createDirect('requirement', projectId, { level: '小需求', title: '排课' });
  const e1 = store.addEvidence(projectId, verified(5));
  const reject = (item, re) => assert.throws(() => submitOne(store, projectId, item), e => e.status === 422 && re.test(e.message));
  reject({ op: 'suggest', type: 'requirement', id: other, field: 'acceptance', value: '已验收', baseVersion: 1, evidence: [{ id: e1 }] }, /不能引用已有证据/);
  reject({ op: 'evidence', type: 'requirement', id: other, field: 'acceptance', value: null, baseVersion: 1, evidence: [{ id: e1 }] }, /不能引用已有证据/);
  // 附到字段的证据：必须写明证明的值，值要合法
  reject({ op: 'evidence', type: 'requirement', id: other, field: 'acceptance', baseVersion: 1, evidence: [ev(6)] }, /写明它证明的值/);
  reject({ op: 'evidence', type: 'requirement', id: other, field: 'dev_status', value: '随便写的状态', baseVersion: 1, evidence: [ev(6)] }, /只能取/);
  reject({ op: 'evidence', type: 'requirement', id: other, value: '已上线', baseVersion: 1, evidence: [ev(6)] }, /不写 value/);
  // 外部字段：提交后、确认前外部值变了 → 版本 +1，这条附证据标过期，不会挂到新值上
  const src = store.addSource(projectId, { kind: '飞书多维表格', locator: { appToken: 'app', tableId: 'tbl' }, fields: ['dev_status'] });
  store.registerExternal('requirement', other, 'dev_status', src);
  store.syncExternal('requirement', other, 'dev_status', { value: '开发中', evidence: table(7) });
  const v = store.get('requirement', other).version;
  const sub = submitOne(store, projectId, { op: 'evidence', type: 'requirement', id: other, field: 'dev_status', value: '开发中', baseVersion: v, evidence: [ev(7)] });
  store.syncExternal('requirement', other, 'dev_status', { value: '测试中', evidence: table(7, 2) });
  assert.equal(store.get('requirement', other).version, v + 1);
  assert.equal(store.confirm(sub.id, { by: '常浩' }).results[0].state, 'stale');
  assert.equal(store.fieldView('requirement', other, 'dev_status').value, '测试中', '没有生成冲突');
  assert.throws(() => store.raiseConflict('requirement', other, 'dev_status', { value: '乱写', evidenceId: store.addEvidence(projectId, ev(8)) }), /只能取/);
});

test('证据不能跨项目：建对象引用别的项目的证据、用别的项目的证据生成冲突，都拒绝', t => {
  const { store, projectId } = setup(t);
  const other = store.createDirect('project', null, { name: '中台数据看板', kind: '指标型' });
  const foreign = store.addEvidence(other, verified(1));
  assert.throws(() => store.createDirect('requirement', projectId, { level: '小需求', title: '录单', acceptance: '已验收' }, { evidence: [{ id: foreign }] }), /没有这条证据/);
  const src = store.addSource(projectId, { kind: '飞书多维表格', locator: { appToken: 'app', tableId: 'tbl' }, fields: ['dev_status'] });
  const leaf = store.createDirect('requirement', projectId, { level: '小需求', title: '排课' });
  store.registerExternal('requirement', leaf, 'dev_status', src);
  store.syncExternal('requirement', leaf, 'dev_status', { value: '开发中', evidence: table(1) });
  assert.throws(() => store.raiseConflict('requirement', leaf, 'dev_status', { value: '已上线', evidenceId: foreign }), /这个项目里的证据/);
  assert.equal(store.fieldView('requirement', leaf, 'dev_status').value, '开发中');
});

