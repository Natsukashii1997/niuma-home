// 企微侧边栏项目的飞书多维表格「项目推进系统」（功能清单 / 推进计划 / 使用反馈）只读读取与映射（#108，规划 §8 第 1 条）。
// 门 A 只用来生成迁移预览（scripts/pm-migration-preview.mjs，不入库）；第二批每天同步也用同一个读取函数。
// 读：亚古兽 user 身份，翻页读到底；返回不完整、记录重复、读的过程中表版本变了，整张表标失败，不拿半张表出预览。
// 映射：自然键 = 表 ID + 记录 ID（模块、版本不是记录，用表 ID + 名称）；同一份输入映射两次结果完全一样。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { larkRun, AGUMON } from './lark-identity.mjs';
import { beijingText } from './v3-common.mjs';

const exec = promisify(execFile);
export const SIDEBAR_BASE = Object.freeze({
  appToken: 'XTPpbsyWza4rixsRuCwcALI8nOh',
  url: 'https://vm94j8bzy7.feishu.cn/base/XTPpbsyWza4rixsRuCwcALI8nOh',
  tables: Object.freeze({ 功能清单: 'tblsfV4mKschNic4', 推进计划: 'tblLyo4mGNrBFyAr', 使用反馈: 'tblOIWn2JU72U80r' }),
});
const PAGE = 200, MAX_PAGES = 50;
const bad = message => Object.assign(new Error(message), { status: 502 });

// 读一张表的全部记录和全部列。返回 { rows: [{ id, ...列 }], rev, fields }；不完整就抛错。
export async function readBaseTable(appToken, tableId, { run = exec } = {}) {
  const rows = [], ids = new Set();
  let rev, fields;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { stdout } = await larkRun(run, AGUMON, ['base', '+record-list', '--as', 'user', '--base-token', appToken, '--table-id', tableId, '--format', 'json', '--limit', String(PAGE), '--offset', String(page * PAGE)],
      { shell: false, encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
    let result; try { result = JSON.parse(stdout); } catch { throw bad('飞书返回的不是 JSON'); }
    const d = result?.data;
    if (result?.ok !== true || result.identity !== 'user') throw bad('飞书没有用 user 身份返回成功');
    if (!d || !Array.isArray(d.fields) || !Array.isArray(d.data) || !Array.isArray(d.record_id_list) || d.record_id_list.length !== d.data.length || typeof d.has_more !== 'boolean' || d.rev === undefined) throw bad('飞书返回的分页不完整');
    if (rev !== undefined && (rev !== d.rev || JSON.stringify(fields) !== JSON.stringify(d.fields))) throw bad('读取期间表格有改动（版本或列变了），请重读');
    rev = d.rev; fields = d.fields;
    d.data.forEach((values, i) => {
      const id = d.record_id_list[i];
      if (typeof id !== 'string' || ids.has(id) || !Array.isArray(values) || values.length !== fields.length) throw bad('记录重复或列数不对');
      ids.add(id); rows.push({ id, ...Object.fromEntries(fields.map((f, j) => [f, values[j]])) });
    });
    if (!d.has_more) return { rows, rev, fields };
    if (d.data.length !== PAGE) throw bad('还有下一页，但这一页不满，分页不可信');
  }
  throw bad(`超过 ${MAX_PAGES * PAGE} 条，没读完`);
}

// 三张表各读一次；一张失败不影响另外两张，失败的整张标 ok:false。
export async function readSidebarTables({ run, now = Date.now } = {}) {
  const tables = {};
  for (const [name, tableId] of Object.entries(SIDEBAR_BASE.tables)) {
    try { tables[name] = { tableId, ok: true, ...(await readBaseTable(SIDEBAR_BASE.appToken, tableId, { run })) }; }
    catch (error) { tables[name] = { tableId, ok: false, error: error.message }; }
  }
  return { readAt: new Date(now()).toISOString(), appToken: SIDEBAR_BASE.appToken, tables };
}

// ---------- 映射 ----------
const one = v => (Array.isArray(v) ? (v.length ? (typeof v[0] === 'object' ? v[0].name ?? v[0].id ?? v[0].text : v[0]) : null) : v ?? null);
const all = v => (Array.isArray(v) ? v.map(x => (typeof x === 'object' ? x.name ?? x.text ?? x.id : x)) : v == null || v === '' ? [] : [v]);
const day = v => (v ? beijingText(v).slice(0, 10) : null);
const links = v => (Array.isArray(v) ? v.map(x => x?.id).filter(Boolean) : []);
const code = text => (typeof text === 'string' ? text.match(/^[A-Z]\d+(?:-\d+)*/)?.[0] ?? null : null);

// 飞书开发状态 → 牛马之家的取值。前五个同名直接对上；「未开始」「待定」是推断，报告里单列请常浩确认。
const DEV = { 已上线: '已上线', 开发中: '开发中', 测试中: '测试中', 已排期: '已排期', 未排期: '未排期' };
function devStatus(raw, version) {
  if (raw == null) return { value: null, inferred: false };
  if (DEV[raw]) return { value: DEV[raw], inferred: false };
  if (raw === '未开始') return { value: version && version !== '待定' ? '已排期' : '未排期', inferred: true, rule: '「未开始」：排进了具体版本记「已排期」，否则「未排期」' };
  if (raw === '待定') return { value: '未排期', inferred: true, rule: '「待定」记「未排期」' };
  return { value: null, inferred: true, rule: `没有对应取值：${raw}` };
}
const ACCEPT = { 未验收: '未验收', 待验收: '待验收', 返修: '返修', 已验收: '已验收' };
const PLAN_STATUS = { 已完成: '已达成', 进行中: '进行中', 未开始: '未开始', 延期: '延期', 取消: '取消' };
const TASK_STATUS = { 已完成: '已完成', 进行中: '进行中', 未开始: '待办', 取消: '取消' };

// read：readSidebarTables 的返回。返回 { sources, items, conflicts, unknowns, questions, valueMaps }，条目格式同 Claude 整理的清单；
// questions 是映射规则本身要常浩定的事（带选项和推荐），valueMaps 是推断出来的取值对应及条数。
export function mapSidebar(read) {
  const { appToken, tables } = read;
  const items = [], conflicts = [], unknowns = [], questions = [], valueMaps = {};
  const ev = (name, row, occurredAt) => ({ sourceSystem: '飞书多维表格', locator: { appToken, tableId: tables[name].tableId, recordId: row.id, revision: tables[name].rev }, url: `${SIDEBAR_BASE.url}?table=${tables[name].tableId}&record=${row.id}`, ...(occurredAt && { occurredAt }) });
  const key = (name, id) => `飞书${name}:${tables[name].tableId}:${id}`;
  const sources = Object.entries(tables).map(([name, t]) => ({ name: `飞书${name}`, path: `${SIDEBAR_BASE.url}?table=${t.tableId}`, version: t.ok ? `表版本 ${t.rev}` : '未读到', read: t.ok ? '完整' : `失败：${t.error}`, rowCount: t.ok ? t.rows.length : 0 }));
  const count = (rule, raw, value) => { const k = `${rule}｜${raw} → ${value}`; valueMaps[k] = (valueMaps[k] || 0) + 1; };

  // 功能清单 → 模块 / 功能点 / 小需求；版本 → 里程碑。
  const byCode = new Map();
  if (tables.功能清单.ok) {
    const rows = [...tables.功能清单.rows].sort((a, b) => String(a.编号).localeCompare(String(b.编号)) || a.id.localeCompare(b.id));
    const ids = new Set(rows.map(r => r.id));
    const parentOf = r => links(r.父记录)[0] ?? null;
    const hasKids = new Set(rows.map(parentOf).filter(Boolean));
    for (const r of rows) if (r.编号) byCode.set(r.编号, key('功能清单', r.id));
    const modules = new Map(), versions = new Map();
    for (const r of rows) {
      const m = one(r.所属模块);
      if (m && !modules.has(m)) modules.set(m, r);
      const v = one(r.版本);
      if (v) versions.set(v, [...(versions.get(v) || []), r]);
    }
    for (const [m, first] of modules) items.push({ key: `飞书功能清单:${tables.功能清单.tableId}:模块:${m}`, object: 'requirement', values: { level: '模块', title: m }, refs: {}, evidence: ev('功能清单', first), tier: '待验证', note: '模块不是一条记录，取自「所属模块」列，证据指向该模块编号最小的那条' });
    for (const [v, list] of [...versions].sort(([a], [b]) => a.localeCompare(b))) {
      if (v === '待定') { unknowns.push({ about: `功能清单里 ${list.length} 条的版本是「待定」`, why: '没有排进具体版本，不生成里程碑' }); continue; }
      const plans = [...new Set(list.map(r => day(r.计划上线)).filter(Boolean))];
      if (plans.length > 1) conflicts.push({ about: `版本「${v}」的计划上线日期不一致`, sides: plans.map(p => ({ value: p, key: list.filter(r => day(r.计划上线) === p).map(r => r.编号).join('、') })), note: '同一版本下各条记录的「计划上线」不同，不挑一个' });
      items.push({ key: `飞书功能清单:${tables.功能清单.tableId}:版本:${v}`, object: 'milestone', values: { name: v, ...(plans.length === 1 && { plan_date: plans[0] }) }, refs: {}, evidence: ev('功能清单', list[0]), tier: '待验证', note: `版本取自「版本」列，${list.length} 条记录；状态不从记录推导，留空` });
    }
    for (const r of rows) {
      const parent = parentOf(r), m = one(r.所属模块), v = one(r.版本);
      if (parent && !ids.has(parent)) unknowns.push({ about: `${r.编号} 的父记录 ${parent} 不在功能清单里`, why: '父记录可能被删了，暂挂到模块下' });
      const level = parent && ids.has(parent) ? '小需求' : '功能点';
      const values = { level, title: r.功能点 ?? r.编号, ...(r.功能说明 && { description: r.功能说明 }), ...(all(r.业务线).length && { workstream: all(r.业务线).join('、') }), source: `飞书功能清单 ${r.编号}` };
      const refs = { parent: level === '小需求' ? key('功能清单', parent) : m ? `飞书功能清单:${tables.功能清单.tableId}:模块:${m}` : null, ...(v && v !== '待定' && { milestone: `飞书功能清单:${tables.功能清单.tableId}:版本:${v}` }) };
      const item = { key: key('功能清单', r.id), object: 'requirement', values, refs, evidence: ev('功能清单', r), tier: '待验证' };
      const dev = devStatus(one(r.开发状态), v), launch = day(r.实际上线日期), accept = one(r.上线验收);
      if (hasKids.has(r.id)) {
        // 父级不存开发状态等叶子字段（§6.2），飞书上自带的值只作对照。
        item.parentOwn = { 开发状态: one(r.开发状态), 实际上线日期: launch, 上线验收: accept, 计划上线: day(r.计划上线), 版本: v };
      } else {
        item.external = { dev_status: { raw: one(r.开发状态), value: dev.value }, launch_date: { raw: r.实际上线日期 ?? null, value: launch } };
        if (dev.inferred) count(dev.rule, one(r.开发状态), dev.value);
        if (accept != null) { if (ACCEPT[accept]) values.acceptance = ACCEPT[accept]; else unknowns.push({ about: `${r.编号} 上线验收「${accept}」`, why: '没有对应取值' }); }
      }
      items.push(item);
    }
    // 飞书上有子项的功能点自己也带开发状态、上线日期（基础版先上线，子项是后续改进）。牛马之家父级只显示汇总（§6.2），
    // 这些值放不进去，交常浩定怎么承接，不在预览里自己选。
    const own = rows.filter(x => hasKids.has(x.id) && (one(x.开发状态) || x.实际上线日期));
    if (own.length) questions.push({ about: `${own.length} 个有子项的功能点在飞书上自带开发状态 / 上线日期，牛马之家父级不存这些字段`,
      affected: own.map(r => `${r.编号}「${r.功能点}」${one(r.开发状态) ?? ''}${day(r.实际上线日期) ? ` ${day(r.实际上线日期)}` : ''}（子项：${rows.filter(x => parentOf(x) === r.id).map(x => one(x.开发状态)).join(' / ')}）`),
      options: ['每个这样的功能点下补一个「基础版」叶子承接它自己的状态和日期（飞书记录 ID 相同，同步时写到这个叶子上）', '不承接，只看子项汇总（父级「已上线」的事实丢掉）', '父级改成叶子、子项挪成并列功能点'],
      recommendation: '补「基础版」叶子：不丢事实，也不破坏「叶子才有状态」的规则；第二批每天同步按同一条记录 ID 更新' });
  }

  // 推进计划：类型「里程碑」→ 里程碑；已完成的其他事项 → 事件；没完成的 → 任务。
  if (tables.推进计划.ok) {
    for (const r of [...tables.推进计划.rows].sort((a, b) => a.id.localeCompare(b.id))) {
      const type = one(r.类型), status = one(r.状态), done = day(r.完成日期);
      const related = links(r.关联功能点);
      const relatedKeys = related.map(id => key('功能清单', id));
      if (type === '里程碑') {
        items.push({ key: key('推进计划', r.id), object: 'milestone', values: { name: r.事项, ...(r['产出 / 完成标志'] && { acceptance_criteria: r['产出 / 完成标志'] }), ...(PLAN_STATUS[status] && { status: PLAN_STATUS[status] }), ...(status === '已完成' && done && { actual_date: done }) }, refs: { requirements: relatedKeys }, evidence: ev('推进计划', r, done), tier: '待验证', ...(r.备注 && { note: `备注：${r.备注}` }) });
      } else if (status === '已完成') {
        items.push({ key: key('推进计划', r.id), object: 'event', values: { type: '回填', summary: `${type ?? '事项'}：${r.事项}${r['产出 / 完成标志'] ? `（${r['产出 / 完成标志']}）` : ''}`, occurredAt: done }, refs: { requirements: relatedKeys }, evidence: ev('推进计划', r, done), tier: '待验证', ...(r.备注 && { note: `备注：${r.备注}` }) });
        if (!done) unknowns.push({ about: `推进计划「${r.事项}」标已完成但没有完成日期`, why: '事件发生时间未知' });
      } else {
        items.push({ key: key('推进计划', r.id), object: 'task', values: { title: r.事项, ...(TASK_STATUS[status] && { status: TASK_STATUS[status] }) }, refs: { requirement: relatedKeys[0] ?? null }, evidence: ev('推进计划', r), tier: '待验证', ...(r.备注 && { note: `备注：${r.备注}` }) });
        if (related.length > 1) unknowns.push({ about: `推进计划「${r.事项}」关联了 ${related.length} 个功能点`, why: '任务只能关联一个需求（v13），只挂第一个，其余写在这里' });
      }
      if (!PLAN_STATUS[status] && status != null) unknowns.push({ about: `推进计划「${r.事项}」状态「${status}」`, why: '没有对应取值' });
    }
  }

  // 使用反馈 → 事件，挂到涉及的功能点上。
  if (tables.使用反馈.ok) {
    for (const r of [...tables.使用反馈.rows].sort((a, b) => a.id.localeCompare(b.id))) {
      const at = day(r.提出日期) ?? day(r.提交时间), c = code(r.涉及功能点);
      items.push({ key: key('使用反馈', r.id), object: 'event', values: { type: '回填', summary: `使用反馈（${all(r.反馈类型).join('、') || '未分类'}，${one(r.处理状态) ?? '未知状态'}）：${r.反馈内容 ?? ''}${r.处理结论 ? `；处理：${r.处理结论}` : ''}`, occurredAt: at }, refs: { requirement: c ? byCode.get(c) ?? null : null }, evidence: ev('使用反馈', r, at), tier: '待验证' });
      if (c && !byCode.has(c)) unknowns.push({ about: `使用反馈涉及的功能点 ${c} 在功能清单里找不到`, why: '可能是停用的编号' });
    }
  }
  // 同一件事报一次。
  const seen = new Set();
  return { sources, items, conflicts, unknowns: unknowns.filter(u => !seen.has(u.about) && seen.add(u.about)), questions, valueMaps };
}
