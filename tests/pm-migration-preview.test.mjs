import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readBaseTable, readSidebarTables, mapSidebar, SIDEBAR_BASE } from '../server/pm-sidebar-feishu.mjs';
import { buildPreview, renderReport } from '../scripts/pm-migration-preview.mjs';

// 门 A5 迁移预览（#108）：飞书三张表只读读取（翻页读到底、读不全整张失败）、按自然键映射、和 Claude 整理的清单合成预览与差异报告。
const FIELDS = ['编号', '功能点', '功能说明', '所属模块', '父记录', '开发状态', '实际上线日期', '计划上线', '版本', '上线验收', '业务线'];
const page = (rows, { rev = 7, more = false, fields = FIELDS, identity = 'user' } = {}) => JSON.stringify({ ok: true, identity, data: { fields, rev, has_more: more, record_id_list: rows.map(r => r.id), data: rows.map(r => fields.map(f => r[f] ?? null)) } });
const fakeRun = pages => { const calls = []; return { calls, run: async (cmd, args) => { calls.push(args); const off = Number(args[args.indexOf('--offset') + 1]); return { stdout: pages(off, args) }; } }; };
const rec = (id, extra = {}) => ({ id, 编号: id.toUpperCase(), 功能点: `功能${id}`, ...extra });

test('读取：翻页读到底；用亚古兽 user 身份；返回不完整、版本中途变了、记录重复、身份不对都整张失败', async () => {
  const many = Array.from({ length: 200 }, (_, i) => rec(`r${String(i).padStart(3, '0')}`));
  const ok = fakeRun(off => (off === 0 ? page(many, { more: true }) : page([rec('z1')])));
  const t = await readBaseTable('app', 'tbl1', { run: ok.run });
  assert.equal(t.rows.length, 201);
  assert.equal(t.rev, 7);
  assert.deepEqual(ok.calls.map(a => a[a.indexOf('--offset') + 1]), ['0', '200']);
  assert.ok(ok.calls.every(a => a.includes('--as') && a[a.indexOf('--as') + 1] === 'user' && a[a.indexOf('--profile') + 1] === 'cli_a965c429ef785bd3'));
  await assert.rejects(readBaseTable('app', 't', { run: fakeRun(off => (off === 0 ? page(many, { more: true }) : page([rec('z1')], { rev: 8 }))).run }), /版本或列变了/);
  await assert.rejects(readBaseTable('app', 't', { run: fakeRun(() => page([rec('a'), rec('a')])).run }), /重复/);
  await assert.rejects(readBaseTable('app', 't', { run: fakeRun(() => page([rec('a')], { identity: 'bot' })).run }), /user 身份/);
  await assert.rejects(readBaseTable('app', 't', { run: fakeRun(() => page([rec('a')], { more: true })).run }), /分页不可信/);
  await assert.rejects(readBaseTable('app', 't', { run: fakeRun(() => '{"ok":true,"identity":"user","data":{}}').run }), /分页不完整/);
  // 一张表失败不影响另外两张
  const mixed = await readSidebarTables({ run: async (cmd, args) => ({ stdout: args.includes(SIDEBAR_BASE.tables.推进计划) ? 'oops' : page([rec('a')]) }), now: () => 0 });
  assert.equal(mixed.tables.功能清单.ok, true);
  assert.equal(mixed.tables.推进计划.ok, false);
  assert.match(mixed.tables.推进计划.error, /不是 JSON/);
  assert.equal(mixed.readAt, '1970-01-01T00:00:00.000Z');
});

const raw = () => ({ appToken: 'app', tables: {
  功能清单: { tableId: 'tblF', ok: true, rev: 299, rows: [
    { id: 'recA', 编号: 'M1-01', 功能点: '学情分析', 所属模块: ['M1 学情分析'], 开发状态: ['已上线'], 实际上线日期: '2026-10-27T00:00:00.000+08:00', 版本: ['V1.0'], 上线验收: ['未验收'], 业务线: ['大学辅导', '国际课程'] },
    { id: 'recB', 编号: 'M1-01-01', 功能点: '画像全覆盖', 所属模块: ['M1 学情分析'], 父记录: [{ id: 'recA' }], 开发状态: ['未开始'], 计划上线: '2026-11-19T16:00:00.000Z', 版本: ['V1.1'], 上线验收: ['未验收'] },
    { id: 'recC', 编号: 'M1-01-02', 功能点: '编辑学员信息', 所属模块: ['M1 学情分析'], 父记录: [{ id: 'recA' }], 开发状态: ['待定'], 版本: ['待定'] },
    { id: 'recD', 编号: 'M2-01', 功能点: '待办提取', 所属模块: ['M2 今日待办'], 开发状态: ['开发中'], 计划上线: '2026-11-20T00:00:00.000+08:00', 版本: ['V1.1'] },
  ] },
  推进计划: { tableId: 'tblP', ok: true, rev: 68, rows: [
    { id: 'p1', 事项: '销售全员试用启动', 类型: ['里程碑'], 状态: ['已完成'], 完成日期: '2026-11-12T00:00:00.000+08:00', '产出 / 完成标志': '大学、国课全员参与' },
    { id: 'p2', 事项: '学情分析开放试用', 类型: ['功能上线'], 状态: ['已完成'], 完成日期: '2026-10-27T00:00:00.000+08:00', 关联功能点: [{ id: 'recA' }] },
    { id: 'p3', 事项: '编辑学员信息', 类型: ['开发迭代'], 状态: ['进行中'], 关联功能点: [{ id: 'recC' }, { id: 'recB' }] },
  ] },
  使用反馈: { tableId: 'tblU', ok: true, rev: 106, rows: [
    { id: 'u1', 提出日期: '2026-10-27T00:00:00.000+08:00', 反馈类型: ['用不了（必须解决）'], 处理状态: ['已解决'], 反馈内容: '提示未绑定', 处理结论: '后台已绑定', 涉及功能点: 'M1-01 学情分析' },
    { id: 'u2', 提出日期: '2026-11-01T00:00:00.000+08:00', 反馈类型: ['新需求'], 处理状态: ['待处理'], 反馈内容: '想要导出', 涉及功能点: 'M9-09 不存在' },
  ] },
} });

test('映射：模块 / 功能点 / 小需求按父记录分层；叶子带外部权威字段，父级自带的状态交常浩定；版本成里程碑；推进计划分里程碑、事件、任务；反馈成事件', () => {
  const m = mapSidebar(raw());
  const get = k => m.items.find(i => i.key === k);
  assert.deepEqual(get('飞书功能清单:tblF:模块:M1 学情分析').values, { level: '模块', title: 'M1 学情分析' });
  const a = get('飞书功能清单:tblF:recA');
  assert.equal(a.values.level, '功能点');
  assert.equal(a.values.workstream, '大学辅导、国际课程');
  assert.equal(a.external, undefined, '有子项的不带叶子字段');
  assert.deepEqual(a.parentOwn, { 开发状态: '已上线', 实际上线日期: '2026-10-27', 上线验收: '未验收', 计划上线: null, 版本: 'V1.0' });
  assert.deepEqual(a.evidence.locator, { appToken: 'app', tableId: 'tblF', recordId: 'recA', revision: 299 });
  const b = get('飞书功能清单:tblF:recB');
  assert.equal(b.values.level, '小需求');
  assert.equal(b.refs.parent, '飞书功能清单:tblF:recA');
  assert.deepEqual(b.external.dev_status, { raw: '未开始', value: '已排期' });
  assert.equal(b.values.acceptance, '未验收');
  assert.deepEqual(get('飞书功能清单:tblF:recC').external.dev_status, { raw: '待定', value: '未排期' });
  assert.deepEqual(m.valueMaps, { '「未开始」：排进了具体版本记「已排期」，否则「未排期」｜未开始 → 已排期': 1, '「待定」记「未排期」｜待定 → 未排期': 1 });
  assert.equal(m.questions.length, 1);
  assert.match(m.questions[0].affected[0], /M1-01「学情分析」已上线 2026-10-27/);
  // 版本 V1.1：两条记录的计划上线换算成北京日期都是 11-20，不算冲突；「待定」不成里程碑
  assert.deepEqual(get('飞书功能清单:tblF:版本:V1.1').values, { name: 'V1.1', plan_date: '2026-11-20' });
  assert.equal(get('飞书功能清单:tblF:版本:待定'), undefined);
  assert.deepEqual(get('飞书推进计划:tblP:p1').values, { name: '销售全员试用启动', acceptance_criteria: '大学、国课全员参与', status: '已达成', actual_date: '2026-11-12' });
  assert.equal(get('飞书推进计划:tblP:p2').object, 'event');
  assert.deepEqual(get('飞书推进计划:tblP:p2').refs.requirements, ['飞书功能清单:tblF:recA']);
  const task = get('飞书推进计划:tblP:p3');
  assert.deepEqual([task.object, task.values.status, task.refs.requirement], ['task', '进行中', '飞书功能清单:tblF:recC']);
  assert.equal(get('飞书使用反馈:tblU:u1').refs.requirement, '飞书功能清单:tblF:recA');
  assert.match(get('飞书使用反馈:tblU:u1').values.summary, /用不了（必须解决），已解决）：提示未绑定；处理：后台已绑定/);
  assert.ok(m.unknowns.some(u => /M9-09/.test(u.about)));
  assert.ok(m.unknowns.some(u => /关联了 2 个功能点/.test(u.about)));
  assert.ok(m.unknowns.some(u => /版本是「待定」/.test(u.about)));
  // 计划上线不一致时列成冲突
  const r2 = raw(); r2.tables.功能清单.rows[3].计划上线 = '2026-11-25T00:00:00.000+08:00';
  assert.equal(mapSidebar(r2).conflicts[0].about, '版本「V1.1」的计划上线日期不一致');
});

test('同一份输入跑两次结果完全一样；行顺序打乱也一样（按自然键）；读失败的表不出条目，来源里写明失败', () => {
  const once = JSON.stringify(mapSidebar(raw()));
  assert.equal(JSON.stringify(mapSidebar(raw())), once);
  const shuffled = raw(); shuffled.tables.功能清单.rows.reverse(); shuffled.tables.使用反馈.rows.reverse();
  assert.deepEqual(buildPreview([{ project: 'x', sources: [], ...mapSidebar(shuffled) }]).projects[0].items, buildPreview([{ project: 'x', sources: [], ...mapSidebar(raw()) }]).projects[0].items);
  const failed = raw(); failed.tables.使用反馈 = { tableId: 'tblU', ok: false, error: '飞书返回的分页不完整' };
  const m = mapSidebar(failed);
  assert.ok(!m.items.some(i => i.key.startsWith('飞书使用反馈')));
  assert.equal(m.sources.find(s => s.name === '飞书使用反馈').read, '失败：飞书返回的分页不完整');
});

test('合成预览：查对象类型、字段取值、证据定位、档位、自然键重复；报告逐来源列版本、条数、冲突、未知', () => {
  const sidebar = mapSidebar(raw());
  const claude = { project: '中台数据看板', sources: [{ name: '公式评审定稿_v2.md', path: '/x/公式评审定稿_v2.md', version: '2026-11-25 16:51', read: '完整', itemCount: 2 }],
    items: [
      { key: 'M-01', object: 'metric', values: { code: 'M-01', name: '新签金额', status: '已定稿' }, evidence: { sourceSystem: '本地文件', locator: { path: '/x/公式评审定稿_v2.md', line: 12 } }, tier: '已确认' },
      { key: 'M-02', object: 'metric', values: { code: 'M-02', status: '定稿了' }, evidence: { sourceSystem: '本地文件', locator: { path: '/x/公式评审定稿_v2.md' } }, tier: '确认' },
      { key: 'M-02', object: 'widget', values: {}, evidence: {}, tier: '未知' },
    ], conflicts: [{ about: 'M-01 公式两版不同', sides: [{ value: 'A', key: 'v1' }, { value: 'B', key: 'v2' }] }], unknowns: [{ about: '对账表没有数据版本', why: '表里没写' }] };
  const preview = buildPreview([{ project: '企微侧边栏', ...sidebar }, claude]);
  const problems = preview.projects[1].problems.map(p => p.problem);
  assert.ok(problems.some(p => /metric.status 只能取/.test(p)));
  assert.ok(problems.some(p => /本地文件证据要写 line/.test(p)));
  assert.ok(problems.some(p => /档位不对/.test(p)));
  assert.ok(problems.some(p => /没有这类对象：widget/.test(p)));
  assert.ok(problems.some(p => /自然键重复/.test(p)));
  assert.deepEqual(preview.projects[0].problems, [], '飞书映射出来的条目格式全对');
  const md = renderReport(preview, { generatedAt: '2026-11-30T10:00:00Z' });
  assert.match(md, /\| 飞书功能清单 \| 表版本 299 \| 完整 \| /);
  assert.match(md, /\| 公式评审定稿_v2\.md \| 2026-11-25 16:51 \| 完整 \| metric 1、widget 1|metric 2/);
  assert.match(md, /M-01 公式两版不同：「A」（v1） 对 「B」（v2）/);
  assert.match(md, /对账表没有数据版本：表里没写/);
  assert.match(md, /推断出来的取值对应/);
  assert.match(md, /推荐：补「基础版」叶子/);
  assert.equal(renderReport(preview, { generatedAt: '2026-11-30T10:00:00Z' }), md);
});

test('跨来源对名：别的来源里和飞书功能清单同名的需求记 sameAs（去掉编号前缀、空白和标点），很像的列成「可能是同一条」，不算新增', async () => {
  const { linkSameRequirements } = await import('../scripts/pm-migration-preview.mjs');
  const items = [
    { key: '飞书功能清单:t:模块:M1 学情分析', object: 'requirement', values: { title: 'M1 学情分析' } },
    { key: '飞书功能清单:t:r1', object: 'requirement', values: { title: '学员画像侧边栏展示' } },
    { key: 'a', object: 'requirement', values: { title: '学情分析' } },
    { key: 'b', object: 'requirement', values: { title: '学员画像在侧边栏展示' } },
    { key: 'c', object: 'requirement', values: { title: '班主任排课' } },
    { key: 'd', object: 'task', values: { title: '学情分析' } },
  ];
  const { same, possible } = linkSameRequirements(items);
  assert.deepEqual(same, [{ key: 'a', sameAs: '飞书功能清单:t:模块:M1 学情分析' }]);
  assert.deepEqual(possible.map(p => [p.key, p.candidates[0].key]), [['b', '飞书功能清单:t:r1']]);
  assert.equal(items.find(i => i.key === 'd').sameAs, undefined, '只对需求');
  const md = renderReport(buildPreview([{ project: '企微侧边栏', sources: [], items, conflicts: [], unknowns: [] }]), { generatedAt: 'x' });
  assert.match(md, /\| 企微侧边栏 \| 6 \| 5 \| 1 \| 1 \|/);
  assert.match(md, /「学员画像在侧边栏展示」（b）≈ 「学员画像侧边栏展示」/);
});
