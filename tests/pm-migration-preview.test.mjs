import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readBaseTable, readSidebarTables, mapSidebar, SIDEBAR_BASE } from '../server/pm-sidebar-feishu.mjs';
import { buildPreview, renderReport, linkSameRequirements } from '../scripts/pm-migration-preview.mjs';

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
  // 常浩 2026-11-30 定的「基础版」叶子（#117 审查 NMP117-P1-02）：承接父级自带的开发状态、上线日期、上线验收，证据指向同一条飞书记录。
  const base = get('飞书功能清单:tblF:recA:基础版');
  assert.deepEqual(base.values, { level: '小需求', title: '学情分析（基础版）', source: '飞书功能清单 M1-01（父级自带的状态）', workstream: '大学辅导、国际课程', acceptance: '未验收' });
  assert.deepEqual(base.refs, { parent: '飞书功能清单:tblF:recA', milestone: '飞书功能清单:tblF:版本:V1.0' });
  assert.deepEqual(base.external, { dev_status: { raw: '已上线', value: '已上线' }, launch_date: { raw: '2026-10-27T00:00:00.000+08:00', value: '2026-10-27' } });
  assert.deepEqual(base.evidence, a.evidence);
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

// ---------- #112 第 1 轮审查返修的回归测试 ----------
const PLAN_FIELDS = ['事项', '状态', '类型', '完成日期', '关联功能点'];
const FB_FIELDS = ['反馈内容', '处理状态', '涉及功能点', '提出日期'];
const tablePages = (byTable) => async (cmd, args) => ({ stdout: byTable[args[args.indexOf('--table-id') + 1]]() });

test('NMP112-P1-02 / P2-01：缺必要列整张表失败、缺可选列只提醒；表版本不是正整数整张失败', async () => {
  const T = SIDEBAR_BASE.tables;
  const noParent = FIELDS.filter(f => f !== '父记录');
  const r = await readSidebarTables({ run: tablePages({
    [T.功能清单]: () => page([rec('a')], { fields: noParent }),
    [T.推进计划]: () => page([{ id: 'p', 事项: 'x' }], { fields: PLAN_FIELDS }),
    [T.使用反馈]: () => page([{ id: 'u', 反馈内容: 'x' }], { fields: FB_FIELDS }) }) });
  assert.equal(r.tables.功能清单.ok, false);
  assert.match(r.tables.功能清单.error, /缺必要列：父记录/);
  assert.equal(r.tables.推进计划.ok, true);
  assert.deepEqual(r.tables.推进计划.warnings, ['缺可选列「产出 / 完成标志」，相关内容留空', '缺可选列「备注」，相关内容留空']);
  for (const [name, col] of [['推进计划', '关联功能点'], ['功能清单', '版本']]) {
    const fields = (name === '推进计划' ? PLAN_FIELDS : FIELDS).filter(f => f !== col);
    const one = await readSidebarTables({ run: async () => ({ stdout: page([{ id: 'x' }], { fields }) }) });
    assert.match(one.tables[name].error, new RegExp(`缺必要列：${col}`));
  }
  for (const rev of [null, '', 'v1', 0, 1.5]) await assert.rejects(readBaseTable('app', 't', { run: fakeRun(() => page([rec('a')], { rev })).run }), /表版本不是正整数/, String(rev));
});

test('NMP112-P1-01 / P1-03 / P2-06：关联不存在的功能点不建引用；功能清单没读到时关联都列未知；编号重复不挂反馈；任务「延期」不丢；父级只有上线验收也交常浩定', () => {
  const r = raw();
  r.tables.推进计划.rows.push({ id: 'p4', 事项: '排课改版', 类型: ['开发迭代'], 状态: ['延期'], 关联功能点: [{ id: 'recGone' }] });
  r.tables.使用反馈.rows.push({ id: 'u3', 反馈内容: '没写编号', 处理状态: ['待处理'], 涉及功能点: '整体' });
  r.tables.功能清单.rows.push({ id: 'recE', 编号: 'M2-01', 功能点: '重复编号', 所属模块: ['M2 今日待办'], 开发状态: ['开发中'] });
  r.tables.使用反馈.rows.push({ id: 'u4', 反馈内容: '挂 M2-01', 处理状态: ['待处理'], 涉及功能点: 'M2-01 待办' });
  r.tables.功能清单.rows[0].开发状态 = null; r.tables.功能清单.rows[0].实际上线日期 = null; // 父级只剩上线验收
  const m = mapSidebar(r);
  const task = m.items.find(i => i.key === '飞书推进计划:tblP:p4');
  assert.equal(task.values.status, undefined);
  assert.match(task.note, /飞书状态「延期」/);
  assert.equal(task.refs.requirement, null);
  assert.ok(m.unknowns.some(u => /（任务）状态「延期」/.test(u.about) && u.source === '飞书推进计划'));
  assert.ok(m.unknowns.some(u => /recGone 不在功能清单里/.test(u.about)));
  assert.ok(m.unknowns.some(u => /没写能认出的功能点编号/.test(u.about)));
  assert.equal(m.items.find(i => i.key === '飞书使用反馈:tblU:u4').refs.requirement, null);
  assert.ok(m.conflicts.some(c => /编号 M2-01 有 2 条记录/.test(c.about) && c.source === '飞书功能清单'));
  assert.match(m.questions[0].affected[0], /M1-01「学情分析」验收：未验收/);
  assert.match(m.questions[0].options[0], /「<父级自然键>:基础版」/);
  const lost = raw(); lost.tables.功能清单 = { tableId: 'tblF', ok: false, error: '缺必要列：父记录' };
  const m2 = mapSidebar(lost);
  assert.deepEqual(m2.items.find(i => i.key === '飞书推进计划:tblP:p2').refs.requirements, []);
  assert.ok(m2.unknowns.some(u => /功能清单没读到/.test(u.why)));
});

const okEv = path => ({ sourceSystem: '本地文件', locator: { path, line: 1 } });
const table = n => ({ sourceSystem: '飞书多维表格', locator: { appToken: 'a', tableId: 't', recordId: `r${n}`, revision: 1 } });
test('NMP112-P1-01 / P2-03：预检解析引用（自然键、按路径找上级、歧义、找不到），在临时库里按真实服务层试建；证据按页面确认口径查', () => {
  const items = [
    { key: '飞书功能清单:t:模块:M1 学情分析', object: 'requirement', values: { level: '模块', title: 'M1 学情分析' }, evidence: table(1), tier: '待验证' },
    { key: 'f.json#$.a[0]', object: 'requirement', values: { level: '模块', title: '学情分析' }, evidence: okEv('/x/f.json'), tier: '待验证' },
    { key: 'f.json#$.a[0].feats[0]', object: 'requirement', values: { level: '功能点', title: '画像' }, refs: { requirement: '学情分析' }, evidence: okEv('/x/f.json'), tier: '已确认' },
    { key: 'f.json#$.b[0]', object: 'requirement', values: { level: '模块', title: '待办' }, evidence: okEv('/x/f.json'), tier: '待验证' },
    { key: 'f.json#$.c[0]', object: 'requirement', values: { level: '模块', title: '待办' }, evidence: okEv('/x/f.json'), tier: '待验证' },
    { key: 'g.md#1', object: 'requirement', values: { level: '小需求', title: '提速' }, refs: { requirement: '待办' }, evidence: okEv('/x/g.md'), tier: '待验证' },
    { key: 'g.md#2', object: 'requirement', values: { level: '小需求', title: '无主' }, refs: { requirement: '不存在' }, evidence: okEv('/x/g.md'), tier: '待验证' },
    { key: 'M-01', object: 'metric', values: { code: 'M-01', name: '新签', status: '已定稿' }, evidence: okEv('/x/m.md'), tier: '已确认' },
    { key: '对账:M-01', object: 'metric_check', values: { period: '2026-10', conclusion: '一致', sides: [{ side: '旧', value: 1 }], diff: '0' }, refs: { metric: 'M-01' }, evidence: okEv('/x/k.xlsx'), tier: '待验证' },
    { key: '对账:M-99', object: 'metric_check', values: { period: '2026-10', conclusion: '一致' }, refs: { metric: 'M-99' }, evidence: okEv('/x/k.xlsx'), tier: '待验证' },
    { key: 'd1', object: 'decision', values: { status: '已决定', question: 'Q', decision: '做' }, evidence: okEv('/x/d.md'), tier: '已确认' },
    { key: 'e1', object: 'event', values: { type: '闲聊', summary: 'x' }, evidence: okEv('/x/e.md'), tier: '待验证' },
    { key: 'e2', object: 'event', values: { type: '回填', summary: 'x' }, evidence: { ...okEv('/x/e.md'), tier: '未知' }, tier: '待验证' },
  ];
  const [p] = buildPreview([{ project: '试', sources: [], items, conflicts: [], unknowns: [] }]).projects;
  const by = k => p.problems.filter(x => x.at === `试｜${k}`).map(x => x.problem);
  assert.equal(p.items.find(i => i.key === 'f.json#$.a[0]').sameAs, '飞书功能清单:t:模块:M1 学情分析', '模块对模块');
  assert.deepEqual(by('f.json#$.a[0].feats[0]'), [], '按路径找到上级，「已确认」证据不要求清单带核实人');
  assert.equal(p.items.find(i => i.key === 'f.json#$.a[0].feats[0]').resolved.requirement, '飞书功能清单:t:模块:M1 学情分析', '按路径找到上级 a[0]，它和飞书模块对上了，落到飞书那条');
  assert.match(by('g.md#1').join(), /对上 2 条需求，不知道是哪条/);
  assert.match(by('g.md#2').join(), /找不到对应的需求/);
  assert.deepEqual(by('对账:M-01'), [], '指标和版本对得上，试建成功');
  assert.match(by('对账:M-99').join(), /引用 metric「M-99」找不到/);
  assert.match(by('对账:M-99').join(), /试入库失败：对账必须写指标/);
  assert.match(by('d1').join(), /试入库失败：决策改「已决定」要同时写决定内容/);
  assert.match(by('e1').join(), /没有这类事件：闲聊/);
  assert.match(by('e2').join(), /条目档位「待验证」和证据档位「未知」不一致/);
});

test('NMP112-P2-04：同名对账只在同一层级里对；飞书同名有多条不自动选', () => {
  const items = [
    { key: '飞书功能清单:t:模块:M1 学情分析', object: 'requirement', values: { level: '模块', title: 'M1 学情分析' } },
    { key: '飞书功能清单:t:r1', object: 'requirement', values: { level: '功能点', title: '复制' } },
    { key: '飞书功能清单:t:r2', object: 'requirement', values: { level: '小需求', title: '复制' } },
    { key: 'a', object: 'requirement', values: { level: '功能点', title: '学情分析' } },
    { key: 'b', object: 'requirement', values: { level: '小需求', title: '复制' } },
  ];
  const { same, possible } = linkSameRequirements(items);
  assert.deepEqual(same, [{ key: 'b', sameAs: '飞书功能清单:t:r2' }], '严格同层级：小需求只对小需求（常浩 2026-11-30 定）');
  assert.equal(items.find(i => i.key === 'a').sameAs, undefined, '功能点不和模块自动对');
  assert.match(possible.find(x => x.key === 'a').why, /层级不同/);
  // 同一层级里同名多条：不自动选
  const dup = [...items.slice(0, 2), { key: '飞书功能清单:t:r3', object: 'requirement', values: { level: '功能点', title: '复制' } }, { key: 'c', object: 'requirement', values: { level: '功能点', title: '复制' } }];
  const r = linkSameRequirements(dup);
  assert.deepEqual(r.same, []);
  assert.equal(r.possible.find(x => x.key === 'c').why, '飞书里同名的有 2 条');
});

test('NMP112-P2-02：逐来源列原始读取条数、映射出的条目、冲突、未知；跨来源或没写来源的单列一行', () => {
  const m = mapSidebar(raw());
  const claude = { project: '企微侧边栏', sources: [{ name: '进度卡片（progress/2026-11-18.json）', path: 'progress/2026-11-18.json', version: '11-18', read: '完整', itemCount: 3 }],
    items: [{ key: 'progress/2026-11-18.json#$.done[0]', object: 'event', values: { type: '回填', summary: 'x' }, evidence: okEv('/a/sidebar/progress/2026-11-18.json'), tier: '待验证' }],
    conflicts: [{ about: '日期不一致', sides: [{ value: 'a', key: 'progress/2026-11-18.json#$.done[0]' }, { value: 'b', key: 'x' }] }], unknowns: [{ about: '项目成功标准', why: '来源缺失' }] };
  const md = renderReport(buildPreview([{ ...claude, sources: [...m.sources, ...claude.sources], items: [...m.items, ...claude.items], conflicts: [...m.conflicts, ...claude.conflicts], unknowns: [...m.unknowns, ...claude.unknowns], questions: m.questions, valueMaps: m.valueMaps }]), { generatedAt: 'x' });
  assert.match(md, /\| 来源 \| 读到的版本 \/ 截至 \| 读取 \| 原始读取 \| 映射出的条目（按对象） \| 冲突 \| 未知 \|/);
  assert.match(md, /\| 飞书功能清单 \| 表版本 299 \| 完整 \| 4 \| 9：milestone 2、requirement 7 \| 0 \| 1 \|/);
  assert.match(md, /\| 进度卡片（progress\/2026-11-18\.json） \| 11-18 \| 完整 \| 3 \| 1：event 1 \| 1 \| 0 \|/);
  assert.match(md, /\| （跨来源或没写来源） \| — \| — \| — \| 0 \| 0 \| 1 \|/);
  assert.match(md, /〔飞书推进计划〕/);
});

// ---------- #112 第 2 次审查返修（常浩授权续审）的回归测试 ----------
test('NMP112-P1-01（续）：引用目标类型不对、不认识的引用名都报；飞书叶子外部字段按正式路径登记，之后在它下面挂子项被拦；只作说明的引用目标没建成也报', () => {
  const items = [
    { key: 'ph', object: 'phase', values: { name: '内测', seq: 1 }, evidence: okEv('/x/a.md'), tier: '待验证' },
    { key: 'r0', object: 'requirement', values: { level: '功能点', title: '需求' }, evidence: okEv('/x/a.md'), tier: '待验证' },
    { key: 'm1', object: 'milestone', values: { name: '错挂' }, refs: { phase: 'r0' }, evidence: okEv('/x/a.md'), tier: '待验证' },
    { key: 'm2', object: 'milestone', values: { name: '怪引用' }, refs: { owner: 'ph' }, evidence: okEv('/x/a.md'), tier: '待验证' },
    { key: '飞书功能清单:t:leaf', object: 'requirement', values: { level: '功能点', title: '录单' }, external: { dev_status: { raw: '已上线', value: '已上线' }, launch_date: { raw: null, value: '2026-11-04' } }, evidence: table(9), tier: '待验证' },
    { key: 'k1', object: 'requirement', values: { level: '小需求', title: '录单改进' }, refs: { requirement: '飞书功能清单:t:leaf' }, evidence: okEv('/x/a.md'), tier: '待验证' },
    { key: 'bad', object: 'decision', values: { status: '已决定', question: 'Q' }, evidence: okEv('/x/a.md'), tier: '待验证' },
    { key: 'e1', object: 'event', values: { type: '回填', summary: 'x' }, refs: { requirement: 'k1' }, evidence: okEv('/x/a.md'), tier: '待验证' },
  ];
  const [p] = buildPreview([{ project: '试', sources: [], items, conflicts: [], unknowns: [] }]).projects;
  const by = k => p.problems.filter(x => x.at === `试｜${k}`).map(x => x.problem).join('；');
  assert.match(by('m1'), /引用 phase「r0」指向的是 requirement，要的是 phase/);
  assert.match(by('m2'), /不认识的引用 owner/);
  assert.equal(by('飞书功能清单:t:leaf'), '', '外部字段登记成功');
  assert.match(by('k1'), /试入库失败：.*带着开发状态等叶子字段（或登记了外部来源），不能直接挂子项/);
  assert.match(by('e1'), /引用 requirement 的「k1」没建成/);
});

test('NMP112-P2-02（续）：同名文件按完整路径区分，分不出的归「归属不明确」；source 不是登记名的冲突照样落进一行；每条恰好计一次', () => {
  const sources = [{ name: '销售总结', path: 'sales/summary.md', version: 'v', read: '完整' }, { name: '班主任总结', path: 'class/summary.md', version: 'v', read: '完整' }];
  const items = [
    { key: 'class/summary.md#1', object: 'event', values: { type: '回填', summary: 'a' }, evidence: okEv('/root/class/summary.md'), tier: '待验证' },
    { key: 'other/summary.md#1', object: 'event', values: { type: '回填', summary: 'b' }, evidence: okEv('/root/other/summary.md'), tier: '待验证' },
    { key: 'summary.md#2', object: 'event', values: { type: '回填', summary: 'c' }, evidence: okEv('summary.md'), tier: '待验证' },
  ];
  const conflicts = [{ source: '班主任访谈', about: '时间不一致', sides: [{ value: 'x', key: 'class/summary.md#1' }, { value: 'y', key: 'z' }] }];
  const md = renderReport(buildPreview([{ project: '试', sources, items, conflicts, unknowns: [] }]), { generatedAt: 'x' });
  assert.match(md, /\| 销售总结 \| v \| 完整 \| — \| 0 \| 0 \| 0 \|/);
  assert.match(md, /\| 班主任总结 \| v \| 完整 \| — \| 1：event 1 \| 1 \| 0 \|/);
  // 只写了文件名、两个来源都可能的，分不出；别的目录下的同名文件两个都不是（#115 NMP115-P2-01 起不再算「分不出」）
  assert.match(md, /\| （归属不明确） \| — \| — \| — \| 1：event 1 \| 0 \| 0 \|/);
  assert.match(md, /\| （跨来源或没写来源） \| — \| — \| — \| 1：event 1 \| 0 \| 0 \|/);
});

test('#114 NMP112-P2-07：两个来源同名时各出一行、按路径区分，不重复统计；路径要整段对上，不命中更长路径里的一截', () => {
  const sources = [{ name: '总结', path: 'sales/summary.md', version: 'v', read: '完整' }, { name: '总结', path: 'class/summary.md', version: 'v', read: '完整' }];
  const ev = (key, file) => ({ key, object: 'event', values: { type: '回填', summary: key }, evidence: okEv(file), tier: '待验证' });
  const items = [ev('a#1', '/root/sales/summary.md'), ev('b#1', '/root/class/summary.md'), ev('b#2', '/root/class/summary.md'), ev('c#1', '/root/old-sales/summary.mdx')];
  const conflicts = [{ source: '总结', about: '同名来源', sides: [{ value: 'x', key: 'class/summary.md#1' }, { value: 'y', key: 'z' }] }];
  const md = renderReport(buildPreview([{ project: '试', sources, items, conflicts, unknowns: [] }]), { generatedAt: 'x' });
  assert.match(md, /\| 总结（sales\/summary\.md） \| v \| 完整 \| — \| 1：event 1 \| 0 \| 0 \|/);
  assert.match(md, /\| 总结（class\/summary\.md） \| v \| 完整 \| — \| 2：event 2 \| 1 \| 0 \|/, '重名的 source 当文字再比，按路径归到对的那行');
  assert.match(md, /\| （跨来源或没写来源） \| — \| — \| — \| 1：event 1 \| 0 \| 0 \|/, 'old-sales/summary.mdx 不算 sales/summary.md');
  assert.equal((md.match(/^\| 总结/gm) || []).length, 2);
  // 来源登记成目录（以 / 结尾，真实清单多是这样）：目录下的文件照常归它
  const dirMd = renderReport(buildPreview([{ project: '试', sources: [{ name: '进度卡片', path: '/root/sidebar/progress/、/root/sidebar/drafts/', version: 'v', read: '完整' }, { name: '群导出', path: '/root/sidebar/progress-1127/', version: 'v', read: '完整' }],
    items: [ev('p#1', '/root/sidebar/progress/2026-11-18.json'), ev('g#1', '/root/sidebar/progress-1127/group-sales.md')], conflicts: [], unknowns: [] }]), { generatedAt: 'x' });
  assert.match(dirMd, /\| 进度卡片 \| v \| 完整 \| — \| 1：event 1 \| 0 \| 0 \|/);
  assert.match(dirMd, /\| 群导出 \| v \| 完整 \| — \| 1：event 1 \| 0 \| 0 \|/);
});

test('#114 NMP112-P2-08：已定的规则不计入总表「要常浩定的规则」，详情照旧标「已定」', () => {
  const sources = [{ name: '清单', path: 'a/list.md', version: 'v', read: '完整' }];
  const q = (about, decided) => ({ about, affected: ['x'], options: ['甲', '乙'], recommendation: '甲', ...(decided && { decided }) });
  const md = renderReport(buildPreview([{ project: '试', sources, items: [], conflicts: [], unknowns: [], questions: [q('父级自带状态', '常浩 2026-11-30 定'), q('还没定的')] }]), { generatedAt: 'x' });
  assert.match(md, /^\| 试 \| 0 \| 0 \| 0 \| 0 \| 无 \| 0 \| 0 \| 1 \| 0 \|$/m);
  assert.match(md, /\*\*已定\*\*：常浩 2026-11-30 定/);
});

test('#115 NMP115-P2-01：文件名、扩展名后缀、绝对路径起点都不能绕过完整路径的边界', () => {
  const ev = (key, file) => ({ key, object: 'event', values: { type: '回填', summary: key }, evidence: okEv(file), tier: '待验证' });
  const sources = [{ name: '总结', path: 'sales/summary.md', version: 'v', read: '完整' }, { name: '进度', path: '/root/sidebar/progress/', version: 'v', read: '完整' }];
  const items = [ev('a#1', '/root/sales/summary.md'), ev('b#1', '/root/old-sales/summary.md'), ev('c#1', '/root/sales/summary.md.bak'),
    ev('d#1', '/root/sidebar/progress/2026-11-18.json'), ev('e#1', '/archive/root/sidebar/progress/file.json'), ev('f#1', '/archive/progress/file.json')];
  const md = renderReport(buildPreview([{ project: '试', sources, items, conflicts: [], unknowns: [] }]), { generatedAt: 'x' });
  assert.match(md, /\| 总结 \| v \| 完整 \| — \| 1：event 1 \| 0 \| 0 \|/, '只有 sales/summary.md 本身归它；old-sales/summary.md、summary.md.bak 不算');
  assert.match(md, /\| 进度 \| v \| 完整 \| — \| 1：event 1 \| 0 \| 0 \|/, '只有 /root/sidebar/progress/ 下的文件归它；别的父目录下的同名目录不算');
  assert.match(md, /\| （跨来源或没写来源） \| — \| — \| — \| 4：event 4 \| 0 \| 0 \|/);
  // 清单里按文件名主干登记的（没有扩展名），后面照常可以跟扩展名
  const stem = renderReport(buildPreview([{ project: '试', sources: [{ name: '卡片', path: 'progress/2026-11-18、2026-11-24', version: 'v', read: '完整' }],
    items: [ev('g#1', '/root/progress/2026-11-18.json')], conflicts: [], unknowns: [] }]), { generatedAt: 'x' });
  assert.match(stem, /\| 卡片 \| v \| 完整 \| — \| 1：event 1 \| 0 \| 0 \|/);
});

test('#115 NMP115-P3-01、P3-02：同名同路径的来源各自显示自己的版本；重名来源没有路径证据时归「归属不明确」', () => {
  const sources = [{ name: '总结', path: 'sales/summary.md', version: 'v1', read: '完整' }, { name: '总结', path: 'sales/summary.md', version: 'v2', read: '完整' }];
  const conflicts = [{ source: '总结', about: '没有路径证据', sides: [{ value: 'x', key: 'k1' }, { value: 'y', key: 'k2' }] }];
  const md = renderReport(buildPreview([{ project: '试', sources, items: [], conflicts, unknowns: [] }]), { generatedAt: 'x' });
  assert.match(md, /\| 总结（sales\/summary\.md）（第 1 个） \| v1 \|/);
  assert.match(md, /\| 总结（sales\/summary\.md）（第 2 个） \| v2 \|/);
  assert.match(md, /\| （归属不明确） \| — \| — \| — \| 0 \| 1 \| 0 \|/);
  assert.doesNotMatch(md, /跨来源或没写来源/);
});

test('#115 NMP115-P2-01（第 2 轮）：中文描述紧贴路径前后也能认出来源；认出来以后按原规则比，不会因为没认出而整条算给同一条里的另一个来源', () => {
  const sources = [{ name: '档案', path: '/Users/a/agumon/销售侧边栏-项目档案.md', version: 'v', read: '完整' }, { name: '群导出', path: '/root/progress-1127/group-ht.md', version: 'v', read: '完整' }];
  const note = (about, key) => ({ about, sides: [{ value: '甲', key }, { value: '乙', key: '无' }] });
  const conflicts = [note('前面紧贴', '来自agumon/销售侧边栏-项目档案.md'), note('前后都紧贴', '说明agumon/销售侧边栏-项目档案.md第26行'), note('仿冒前缀', 'old-agumon/销售侧边栏-项目档案.md'),
    note('跨来源', '来自agumon/销售侧边栏-项目档案.md；group-ht.md 第 135 行')];
  const md = renderReport(buildPreview([{ project: '试', sources, items: [], conflicts, unknowns: [] }]), { generatedAt: 'x' });
  // 紧贴的两条和跨来源那条都认出是档案（跨来源那条按「对上的最长标记」：档案的文件名比 group-ht.md 长）；old-agumon 不算
  assert.match(md, /\| 档案 \| v \| 完整 \| — \| 0 \| 3 \| 0 \|/);
  assert.match(md, /\| 群导出 \| v \| 完整 \| — \| 0 \| 0 \| 0 \|/);
  assert.match(md, /\| （跨来源或没写来源） \| — \| — \| — \| 0 \| 1 \| 0 \|/);
  // ASCII 文件名后面紧贴汉字也算边界
  const ascii = renderReport(buildPreview([{ project: '试', sources: [{ name: '档案', path: '/Users/a/agumon/x.md', version: 'v', read: '完整' }],
    items: [], conflicts: [note('后面紧贴', '说明agumon/x.md第26行'), note('扩展名后缀', '来自agumon/x.md.bak'), note('新增描述词', '参见agumon/x.md')], unknowns: [] }]), { generatedAt: 'x' });
  assert.match(ascii, /\| 档案 \| v \| 完整 \| — \| 0 \| 2 \| 0 \|/, '「参见」后紧贴路径也能识别来源');
});

test('#115：单字描述词不从「数据」「现在」的末字截出来源路径', () => {
  const sources = [{ name: '文档来源', path: '/root/docs/x.md', version: 'v', read: '完整' }];
  const conflicts = ['数据docs/x.md', '现在docs/x.md'].map((key, i) => ({ about: `反例${i + 1}`, sides: [{ value: '甲', key }, { value: '乙', key: '无' }] }));
  const md = renderReport(buildPreview([{ project: '试', sources, items: [], conflicts, unknowns: [] }]), { generatedAt: 'x' });
  assert.match(md, /\| 文档来源 \| v \| 完整 \| — \| 0 \| 0 \| 0 \|/);
  assert.match(md, /\| （跨来源或没写来源） \| — \| — \| — \| 0 \| 2 \| 0 \|/);
});

test('#115：描述词后紧贴绝对路径或单独文件名都能归到来源', () => {
  const conflict = key => ({ about: '路径提示', sides: [{ value: '甲', key }, { value: '乙', key: '无' }] });
  const absolute = renderReport(buildPreview([{ project: '试', sources: [{ name: '绝对路径来源', path: '/Users/a/agumon/x.md', version: 'v1', read: '完整' }],
    items: [], conflicts: [conflict('来自/Users/a/agumon/x.md')], unknowns: [] }]), { generatedAt: 'x' });
  assert.match(absolute, /\| 绝对路径来源 \| v1 \| 完整 \| — \| 0 \| 1 \| 0 \|/);
  const filename = renderReport(buildPreview([{ project: '试', sources: [{ name: '文件名来源', path: '/root/x.md', version: 'v2', read: '完整' }],
    items: [], conflicts: [conflict('来自x.md')], unknowns: [] }]), { generatedAt: 'x' });
  assert.match(filename, /\| 文件名来源 \| v2 \| 完整 \| — \| 0 \| 1 \| 0 \|/);
  assert.doesNotMatch(filename, /跨来源或没写来源/);
});

const migrationReportWithConflict = (name, path, about) => renderReport(buildPreview([{ project: '试',
  sources: [{ name, path, version: 'v', read: '完整' }], items: [], conflicts: [{ about, sides: [] }], unknowns: [] }]), { generatedAt: 'x' });

test('#120：中文目录名紧接 ASCII 字母时，不从目录中间截断归属来源', () => {
  const md = migrationReportWithConflict('企微目录', '/root/docs/x.md', '企微数字人docs/x.md');
  assert.match(md, /\| 企微目录 \| v \| 完整 \| — \| 0 \| 0 \| 0 \|/, '真实目录名「企微数字人docs」不应匹配 docs/x.md');
  assert.match(md, /\| （跨来源或没写来源） \| — \| — \| — \| 0 \| 1 \| 0 \|/);
});

test('#120：中文目录名紧接 ASCII 数字时，不从目录中间截断归属来源', () => {
  const md = migrationReportWithConflict('版本目录', '/root/v2/档案.md', '资料v2/档案.md');
  assert.match(md, /\| 版本目录 \| v \| 完整 \| — \| 0 \| 0 \| 0 \|/, '真实目录名「资料v2」不应匹配 v2/档案.md');
  assert.match(md, /\| （跨来源或没写来源） \| — \| — \| — \| 0 \| 1 \| 0 \|/);
});
