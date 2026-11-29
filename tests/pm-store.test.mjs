import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { openDb } from '../server/db.mjs';
import { PM_TYPES, agentMay } from '../server/pm-model.mjs';
import { createPmStore, rollupLabel } from '../server/pm-store.mjs';

function setup(t) {
  assert.ok(process.env.WORKDESK_DATA_DIR);
  const dir = mkdtempSync(path.join(process.env.WORKDESK_DATA_DIR, 'pm-store-')), db = openDb(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  let clock = Date.parse('2026-11-30T02:00:00Z');
  const store = createPmStore(db, { now: () => (clock += 1000) });
  const projectId = store.createDirect('project', null, { name: '企微侧边栏', kind: '功能型', status: '进行中', health: '正常' }, { by: '常浩' });
  return { db, store, projectId };
}
const ev = (n = 1) => ({ sourceSystem: '飞书消息', locator: { messageId: `om_${n}` }, tier: '已确认', excerpt: '开发回复：已上线' });
let key = 0;
const submitOne = (store, projectId, item, extra = {}) => store.submit({ agent: 'agumon', projectId, idempotencyKey: `k-${++key}`, items: [item], ...extra });

test('表结构与登记表一致：每个字段都有列，可改的行都带 version；推进事件只追加', t => {
  const { db, store, projectId } = setup(t);
  for (const [type, def] of Object.entries(PM_TYPES)) {
    const cols = new Set(db.prepare(`PRAGMA table_info(${def.table})`).all().map(c => c.name));
    for (const f of Object.keys(def.fields)) assert.ok(cols.has(f), `${def.table} 缺列 ${f}`);
    assert.ok(cols.has('version'), `${def.table} 缺 version`);
    if (type !== 'project') assert.ok(cols.has('project_id'));
  }
  const [e] = store.events(projectId);
  assert.equal(e.type, '创建');
  assert.throws(() => db.prepare("UPDATE pm_events SET summary='x' WHERE id=?").run(e.id), /只追加/);
  assert.throws(() => db.prepare('DELETE FROM pm_events WHERE id=?').run(e.id), /只追加/);
  const fix = store.correct(e.id, { summary: '项目名记错了', by: '常浩' });
  const list = store.events(projectId);
  assert.equal(list.find(x => x.id === e.id).corrected, true);
  assert.equal(list.find(x => x.id === fix).corrects_event_id, e.id);
});

test('需求树父级汇总：五种标签、未拆分、暂缓计入分母；汇总不写库', t => {
  assert.equal(rollupLabel([]), '未拆分');
  assert.equal(rollupLabel([{ scope_status: '不做' }]), '不纳入范围');
  assert.equal(rollupLabel([{ dev_status: '已上线' }, { dev_status: '已上线', scope_status: '暂缓' }, { scope_status: '不做' }]), '已上线');
  assert.equal(rollupLabel([{ dev_status: '已上线' }, { dev_status: '开发中' }]), '部分上线');
  assert.equal(rollupLabel([{ dev_status: '已排期' }, { dev_status: '未排期' }]), '推进中');
  assert.equal(rollupLabel([{ dev_status: '未排期' }, { dev_status: null, scope_status: '暂缓' }]), '未开始');
  const { store, projectId } = setup(t);
  const mod = store.createDirect('requirement', projectId, { level: '模块', title: '今日待办' });
  store.createDirect('requirement', projectId, { level: '模块', title: '案例话术' });
  store.createDirect('requirement', projectId, { level: '小需求', title: '录单', parent_id: mod, dev_status: '已上线' });
  store.createDirect('requirement', projectId, { level: '小需求', title: '排课', parent_id: mod, dev_status: '开发中', scope_status: '暂缓' });
  const [a, b] = store.requirementTree(projectId);
  assert.equal(a.rollup.label, '部分上线');
  assert.deepEqual(a.rollup.counts, { 已上线: 1, 开发中: 1 });
  assert.equal(a.rollup.paused, 1);
  assert.equal('dev_status' in a, false, '父级不带叶子字段');
  assert.equal(b.rollup.label, '未拆分');
  assert.equal(store.get('requirement', mod).dev_status, null);
});

test('提交白名单：只能常浩定的回 422 并提示改交建议；系统字段、外部权威字段、新建项目都拒；引用要在同一项目', t => {
  const { store, projectId } = setup(t);
  const other = store.createDirect('project', null, { name: '中台数据看板', kind: '指标型' });
  const leaf = store.createDirect('requirement', projectId, { level: '小需求', title: '录单' });
  const p = store.get('project', projectId);
  const reject = (item, re) => assert.throws(() => submitOne(store, projectId, item), e => e.status === 422 && re.test(e.message));
  reject({ op: 'update', type: 'project', id: projectId, field: 'health', value: '阻塞', baseVersion: p.version }, /只能由常浩本人定.*op=suggest/);
  reject({ op: 'update', type: 'project', id: projectId, field: 'data_as_of', value: 'x', baseVersion: p.version }, /不接受提交/);
  reject({ op: 'update', type: 'requirement', id: leaf, field: 'acceptance', value: '已验收', baseVersion: 1 }, /已验收.*只能由常浩本人定/);
  reject({ op: 'create', type: 'project', values: { name: 'x' } }, /不能新建项目/);
  reject({ op: 'create', type: 'requirement', values: { title: 'x', parent_id: store.createDirect('requirement', other, { title: '别的项目' }) } }, /不在这个项目里/);
  reject({ op: 'update', type: 'requirement', id: leaf, field: 'dev_status', value: '开发', baseVersion: 1 }, /只能取/);
  store.registerExternal('requirement', leaf, 'dev_status', 'src-feishu');
  reject({ op: 'update', type: 'requirement', id: leaf, field: 'dev_status', value: '已上线', baseVersion: 1 }, /外部来源为准/);
  assert.equal(agentMay('decision', 'status', '已决定').ok, false);
  // 能交的：建议、待决策、附证据
  const s = store.submit({ agent: 'agumon', projectId, idempotencyKey: 'ok-1', items: [
    { op: 'suggest', type: 'project', id: projectId, field: 'health', value: '有风险', baseVersion: p.version, reason: '排课延期' },
    { op: 'create', type: 'decision', values: { status: '待决策', question: '营销战役放哪', options: ['营销页', '首页'] } },
    { op: 'evidence', type: 'requirement', id: leaf, field: 'dev_status', value: '已上线', evidence: [ev()] },
  ] });
  assert.equal(s.state, 'pending');
  assert.deepEqual(s.items.map(i => i.state), ['pending', 'pending', 'pending']);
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

test('确认：版本对上才写，写一次 version+1 并记事件；版本过期标 stale 不覆盖', t => {
  const { store, projectId } = setup(t);
  const task = store.createDirect('task', projectId, { title: '两轮访谈验收', status: '待办' });
  const s1 = submitOne(store, projectId, { op: 'update', type: 'task', id: task, field: 'status', value: '进行中', baseVersion: 1 });
  const s2 = submitOne(store, projectId, { op: 'update', type: 'task', id: task, field: 'status', value: '已完成', baseVersion: 1 });
  assert.throws(() => store.confirm(s1.id, {}), /确认人/);
  const r1 = store.confirm(s1.id, { by: '常浩' });
  assert.equal(r1.results[0].state, 'confirmed');
  assert.equal(store.get('task', task).version, 2);
  assert.equal(store.submission(s2.id).items[0].state, 'stale', '预览时就显示过期');
  const r2 = store.confirm(s2.id, { by: '常浩' });
  assert.equal(r2.results[0].state, 'stale');
  assert.equal(store.get('task', task).status, '进行中', '过期提交不覆盖');
  const changes = store.events(projectId, { targetType: 'task', targetId: task });
  assert.deepEqual(changes.map(e => [e.type, e.after]), [['创建', { title: '两轮访谈验收', status: '待办' }], ['状态变化', '进行中']]);
  assert.equal(changes[1].confirmed_by, '常浩');
  assert.throws(() => store.confirm(s1.id, { by: '常浩' }), e => e.status === 409);
});

test('确认一项是一个事务：中途失败整体回滚，不留半条；其他项照常', t => {
  const { db, store, projectId } = setup(t);
  const leaf = store.createDirect('requirement', projectId, { level: '小需求', title: '录单' });
  const task = store.createDirect('task', projectId, { title: 't', status: '待办' });
  const before = { evidence: db.prepare('SELECT COUNT(*) n FROM pm_evidence').get().n, events: db.prepare('SELECT COUNT(*) n FROM pm_events').get().n };
  const s = store.submit({ agent: 'agumon', projectId, idempotencyKey: 'tx', items: [
    // 第一条证据合法、第二条来源系统不对：第一条证据已插入后才失败
    { op: 'suggest', type: 'requirement', id: leaf, field: 'acceptance', value: '已验收', baseVersion: 1, evidence: [ev(1), { ...ev(2), sourceSystem: '微信' }] },
    { op: 'update', type: 'task', id: task, field: 'status', value: '已完成', baseVersion: 1 },
  ] });
  const r = store.confirm(s.id, { by: '常浩' });
  assert.deepEqual(r.results.map(x => x.state), ['failed', 'confirmed']);
  assert.match(r.results[0].error, /来源系统/);
  assert.equal(store.get('requirement', leaf).acceptance, null);
  assert.equal(store.get('requirement', leaf).version, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM pm_evidence').get().n, before.evidence, '失败项的证据一并回滚');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM pm_events').get().n, before.events + 1, '只有成功那项的事件');
});

test('§6.2 转换规则：已验收必须有证据；叶子字段不能写在父级；同一项目一个进行中阶段；改计划日期要原因；指标定稿后改口径自动新开版本', t => {
  const { store, projectId } = setup(t);
  const leaf = store.createDirect('requirement', projectId, { level: '小需求', title: '录单' });
  const confirmOne = item => store.confirm(submitOne(store, projectId, item).id, { by: '常浩' }).results[0];
  assert.match(confirmOne({ op: 'suggest', type: 'requirement', id: leaf, field: 'acceptance', value: '已验收', baseVersion: 1 }).error, /至少挂一条证据/);
  assert.equal(confirmOne({ op: 'suggest', type: 'requirement', id: leaf, field: 'acceptance', value: '已验收', baseVersion: 1, evidence: [ev()] }).state, 'confirmed');
  const mod = store.createDirect('requirement', projectId, { level: '模块', title: '学情分析' });
  store.createDirect('requirement', projectId, { level: '小需求', title: '提需', parent_id: mod });
  assert.match(confirmOne({ op: 'update', type: 'requirement', id: mod, field: 'dev_status', value: '开发中', baseVersion: 1 }).error, /只存在叶子需求上/);
  const p1 = store.createDirect('phase', projectId, { name: '内测', seq: 1, status: '进行中' });
  const p2 = store.createDirect('phase', projectId, { name: '推广', seq: 2, status: '未开始' });
  assert.match(confirmOne({ op: 'suggest', type: 'phase', id: p2, field: 'status', value: '进行中', baseVersion: 1 }).error, /最多一个进行中/);
  assert.ok(p1);
  const m = store.createDirect('milestone', projectId, { name: '今日待办上线', plan_date: '2026-11-20' });
  assert.match(confirmOne({ op: 'update', type: 'milestone', id: m, field: 'plan_date', value: '2026-12-08', baseVersion: 1 }).error, /原因/);
  assert.equal(confirmOne({ op: 'update', type: 'milestone', id: m, field: 'plan_date', value: '2026-12-08', baseVersion: 1, reason: '开发资源调整' }).state, 'confirmed');
  assert.equal(store.events(projectId, { targetType: 'milestone', targetId: m }).at(-1).type, '改期');
  const met = store.createDirect('metric', projectId, { code: 'M01', name: '续费率', formula: 'a/b', status: '已定稿' });
  assert.equal(confirmOne({ op: 'update', type: 'metric', id: met, field: 'formula', value: 'a/(b+c)', baseVersion: 1, reason: '评审改口径' }).state, 'confirmed');
  assert.deepEqual(store.metricVersions(met).map(v => [v.version_no, v.content.formula]), [[1, 'a/b'], [2, 'a/(b+c)']]);
});

test('外部权威字段的冲突三分支：与裁定或冲突值一致自动解除；仍不一致保持冲突、裁定有效；新取值转待核实；冲突中不给单一当前值', t => {
  const { store, projectId } = setup(t);
  const known = ['未排期', '已排期', '开发中', '测试中', '已上线'];
  const leaf = store.createDirect('requirement', projectId, { level: '小需求', title: '录单' });
  store.registerExternal('requirement', leaf, 'dev_status', 'src-feishu-功能清单');
  store.syncExternal('requirement', leaf, 'dev_status', { value: '开发中', known, evidence: { sourceSystem: '飞书多维表格', locator: { table: 't', record: 'r1', version: 3 } } });
  assert.deepEqual(store.fieldView('requirement', leaf, 'dev_status').value, '开发中');
  // 群里开发回复已上线 → 冲突
  const s = submitOne(store, projectId, { op: 'evidence', type: 'requirement', id: leaf, field: 'dev_status', value: '已上线', evidence: [ev()] });
  store.confirm(s.id, { by: '常浩' });
  let view = store.fieldView('requirement', leaf, 'dev_status');
  assert.equal(view.conflict.state, '冲突中');
  assert.equal('value' in view, false, '冲突中不返回单一当前值');
  assert.equal(view.external, '开发中');
  // 分支一：外部值变成冲突证据所指的值 → 自动解除
  assert.equal(store.syncExternal('requirement', leaf, 'dev_status', { value: '已上线', known }).state, '无');
  assert.equal(store.fieldView('requirement', leaf, 'dev_status').value, '已上线');
  // 再造一个冲突并人工裁定
  const leaf2 = store.createDirect('requirement', projectId, { level: '小需求', title: '排课' });
  store.registerExternal('requirement', leaf2, 'dev_status', 'src-feishu-功能清单');
  store.syncExternal('requirement', leaf2, 'dev_status', { value: '开发中', known });
  store.raiseConflict('requirement', leaf2, 'dev_status', { value: '已上线' });
  store.settleConflict('requirement', leaf2, 'dev_status', { value: '已上线', reason: '群里卢文确认已上线', by: '常浩' });
  // 分支二：变成另一个已知但仍不一致的值 → 保持冲突，裁定继续有效
  assert.equal(store.syncExternal('requirement', leaf2, 'dev_status', { value: '测试中', known }).state, '冲突中');
  view = store.fieldView('requirement', leaf2, 'dev_status');
  assert.equal(view.ruling.value, '已上线');
  assert.equal(view.external, '测试中');
  // 分支三：出现新的取值 → 待核实，裁定仍在
  assert.equal(store.syncExternal('requirement', leaf2, 'dev_status', { value: '灰度中', known }).state, '待核实');
  assert.equal(store.fieldView('requirement', leaf2, 'dev_status').ruling.value, '已上线');
  // 最后外部值与裁定一致 → 解除，裁定结束
  assert.equal(store.syncExternal('requirement', leaf2, 'dev_status', { value: '已上线', known }).state, '无');
  assert.equal(store.fieldView('requirement', leaf2, 'dev_status').ruling, undefined);
  assert.ok(store.events(projectId, { targetType: 'requirement', targetId: leaf2 }).some(e => e.type === '裁定'));
});

test('证据：已确认没有证据降为待验证；摘录超过 300 字拒绝；智能体项目授权默认没有', t => {
  const { store, projectId } = setup(t);
  const leaf = store.createDirect('requirement', projectId, { level: '小需求', title: '录单' });
  assert.equal(store.assurance('requirement', leaf, 'delivery'), '待验证');
  const id = store.addEvidence(projectId, ev());
  store.linkEvidence(id, 'requirement', leaf, 'delivery');
  assert.equal(store.assurance('requirement', leaf, 'delivery'), '已确认');
  assert.throws(() => store.addEvidence(projectId, { ...ev(), excerpt: '字'.repeat(301) }), /300/);
  assert.deepEqual(store.scope('agumon', projectId), { read: false, submit: false, excerpt: false });
  store.setScope('agumon', projectId, { read: true, submit: true });
  assert.deepEqual(store.scope('agumon', projectId), { read: true, submit: true, excerpt: false });
  assert.deepEqual(store.readableProjects('agumon'), [projectId]);
  assert.deepEqual(store.readableProjects('claude-skill'), []);
});
