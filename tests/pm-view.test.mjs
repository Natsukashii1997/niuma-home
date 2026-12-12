import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upcomingMilestones, openTasks, timeline, dataAsOf, leafStatus, latestChecks, dayOf, eventText, sortMetrics, diffText, IMPORT_EVENT_PREFIX, syncNote } from '../src/modules/pm/pm-view.js';

// 项目状态中心页面的纯计算：接下来的节点、推进记录筛选、数据截至、叶子状态（飞书为准 / 冲突）、每个指标最近一期对账。
test('接下来：没达成、没取消的里程碑按计划日期排，没写日期的在后；任务只要待办和进行中', () => {
  const ms = [{ name: 'a', status: '已达成', plan_date: '2026-11-01' }, { name: 'b', status: '未开始' }, { name: 'c', status: '进行中', plan_date: '2026-12-02' }, { name: 'd', status: '延期', plan_date: '2026-11-28' }, { name: 'e', status: '取消', plan_date: '2026-11-02' }];
  assert.deepEqual(upcomingMilestones(ms).map(m => m.name), ['d', 'c', 'b']);
  assert.deepEqual(openTasks([{ title: 'x', status: '已完成' }, { title: 'y', status: '待办' }, { title: 'z', status: '进行中', due: '2026-12-01' }]).map(t => t.title), ['z', 'y']);
});

test('推进记录：默认不含建档、同步和冲突，冲突单看，全部都含；新的在上，没注日期的放最后', () => {
  const t = (d) => `2026-11-${d}T02:00:00.000Z`, now = '2026-11-30T11:44:37.489Z';
  const ev = [
    { type: '创建', summary: '', occurred_at: now, recorded_at: now },
    { type: '回填', summary: '早', occurred_at: t(20), recorded_at: now },
    { type: '同步', summary: null, field: 'dev_status', after: '已上线', occurred_at: now, recorded_at: now },
    { type: '回填', summary: '没日期', occurred_at: now, recorded_at: now },
    { type: '冲突', summary: '两种说法', occurred_at: now, recorded_at: now },
    { type: '回填', summary: '晚', occurred_at: t(25), recorded_at: now },
  ];
  assert.deepEqual(timeline(ev).map(e => e.summary), ['晚', '早', '没日期']);
  assert.deepEqual(timeline(ev, 'conflict').map(e => e.summary), ['两种说法']);
  assert.equal(timeline(ev, 'all').length, 6);
  assert.equal(eventText(ev[2]), '同步：dev_status → 已上线');
  assert.equal(eventText(ev[1]), '早');
});

test('数据截至：取有日期的回填历史事件里最晚的北京日期，入库说明、建档、冲突、没注日期的不算；跨日按北京时间', () => {
  const now = '2026-11-30T12:00:00.000Z';
  const ev = [
    { type: '回填', summary: '画像上线', occurred_at: '2026-11-24T16:00:00.000Z', recorded_at: now }, // 北京 11-25
    { type: '回填', summary: `${IMPORT_EVENT_PREFIX}：建 3 个对象`, occurred_at: now, recorded_at: now },
    { type: '回填', summary: '没日期', occurred_at: now, recorded_at: now },
    { type: '创建', occurred_at: '2026-11-29T12:00:00.000Z', recorded_at: now },
    { type: '冲突', occurred_at: now, recorded_at: now },
  ];
  assert.equal(dataAsOf(ev), '2026-11-25');
  assert.equal(dataAsOf([]), null);
  assert.equal(dayOf('2026-12-31T16:30:00.000Z'), '2027-01-01');
  assert.equal(dayOf('2026-11-03'), '2026-11-03');
});

test('叶子状态：飞书为准的取飞书值，冲突没裁定的显示待裁定，裁定过的取裁定值，牛马之家自己维护的照常', () => {
  assert.deepEqual(leafStatus({ dev_status: { authority: 'pm-src-1', value: '已上线' } }), { text: '已上线', conflict: false, fromFeishu: true });
  assert.deepEqual(leafStatus({ dev_status: { authority: 'pm-src-1', conflict: { state: '冲突中' }, ruling: null } }), { text: '冲突待裁定', conflict: true });
  assert.equal(leafStatus({ dev_status: { authority: 'pm-src-1', conflict: { state: '已裁定' }, ruling: { value: '测试中' } } }).text, '测试中');
  assert.deepEqual(leafStatus({ dev_status: { authority: 'niuma', value: null } }), { text: '未排期', conflict: false, fromFeishu: false });
});

test('每个指标取最近一期对账', () => {
  const m = latestChecks([{ metric_id: 'm1', period: '2026-09', conclusion: '一致' }, { metric_id: 'm1', period: '2026-10', conclusion: '不通过' }, { metric_id: 'm2', period: '2026-10', conclusion: '一致' }]);
  assert.equal(m.get('m1').conclusion, '不通过');
  assert.equal(m.size, 2);
});

test('指标按编号的数字顺序排；对账差异显示成百分数', () => {
  assert.deepEqual(sortMetrics([{ code: '10' }, { code: '2' }, { code: 'x' }, { code: '1' }]).map(m => m.code), ['1', '2', '10', 'x']);
  assert.equal(diffText('0'), '0');
  assert.equal(diffText('0.01123780947820'), '1.12%');
  assert.equal(diffText('-1.7212358139118e-7'), '>-0.01%');
  assert.equal(diffText('口径不同，不比'), '口径不同，不比');
  assert.equal(diffText(null), '—');
});

test('数据读进来的时间：有来源写飞书同步，没有写入库，按北京时间（#128）', () => {
  assert.equal(syncNote({ lastSyncAt: '2026-11-30T16:21:27.627Z', created_at: '2026-11-30T13:21:27.561Z' }), '飞书同步 12.01');
  assert.equal(syncNote({ lastSyncAt: null, created_at: '2026-11-30T13:21:27.561Z' }), '入库 11.30');
  assert.equal(syncNote({}), '');
});
