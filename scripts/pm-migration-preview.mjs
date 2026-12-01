#!/usr/bin/env node
// 项目回填的迁移预览与差异报告（#108，门 A5；规划 docs/项目板块重构-行动规划-2026-11-29.md §8）。只读、不入库、不建提交（入库是门 B）。
// 两部分合成一份：飞书「功能清单 / 推进计划 / 使用反馈」由本脚本只读读取（server/pm-sidebar-feishu.mjs）；
// 其余来源由 Claude 一次性整理成带出处的清单 JSON，用 --checklist 传进来。
// 用法：
//   node scripts/pm-migration-preview.mjs --out <目录> [--checklist <清单.json> ...] [--raw <目录>]
//   --raw：用之前存下的飞书原始读取（<目录>/飞书原始读取.json），不再读飞书；不给就现读，并把原始读取存进 --out。
// 产出：<out>/迁移预览.json、<out>/差异报告.md（同一份输入跑两次，除了生成时间完全一样）。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { readSidebarTables, mapSidebar } from '../server/pm-sidebar-feishu.mjs';
import { evidenceError, createPmStore } from '../server/pm-store.mjs';
import { PM_TYPES, EVENT_TYPES, OWNER, fieldError } from '../server/pm-model.mjs';
import { openDb } from '../server/db.mjs';

const OBJECTS = [...Object.keys(PM_TYPES), 'event'];
const TIERS = ['已确认', '待验证', '未知'];
const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
// 飞书模块名带编号前缀（「M1 学情分析」），对名时去掉。
const norm = t => String(t ?? '').replace(/^[A-Z]\d+(?:-\d+)*\s*/, '').replace(/[\s，,。.、（）()「」“”"'：:；;/／+＋·-]/g, '').toLowerCase();

// 一份清单里的条目先查格式：对象类型、字段与取值、事件类型、证据定位、档位。证据按门 B 的口径查：常浩在页面确认入库（owner），
// 证据档位就是条目档位，「已确认」的核实人和时间在确认那一刻由服务端记，不要求清单里带（#112 审查 NMP112-P2-03）。
function check(items, project) {
  const problems = [];
  for (const it of items) {
    const at = `${project}｜${it.key}`;
    if (!it.key) problems.push({ at, problem: '没有自然键' });
    if (!OBJECTS.includes(it.object)) { problems.push({ at, problem: `没有这类对象：${it.object}` }); continue; }
    if (it.object === 'event') { if (!EVENT_TYPES.includes(it.values?.type)) problems.push({ at, problem: `没有这类事件：${it.values?.type}` }); }
    else for (const [k, v] of Object.entries(it.values || {})) { const err = fieldError(it.object, k, v); if (err) problems.push({ at, problem: err }); }
    if (!TIERS.includes(it.tier)) problems.push({ at, problem: `档位不对：${it.tier}` });
    if (it.evidence?.tier !== undefined && it.evidence.tier !== it.tier) problems.push({ at, problem: `条目档位「${it.tier}」和证据档位「${it.evidence.tier}」不一致` });
    const err = evidenceError({ ...it.evidence, tier: it.tier }, { agent: false, owner: true });
    if (err) problems.push({ at, problem: `证据：${err}` });
  }
  const keys = items.map(i => i.key), dup = keys.filter((k, i) => keys.indexOf(k) !== i);
  for (const k of new Set(dup)) problems.push({ at: `${project}｜${k}`, problem: '自然键重复' });
  return problems;
}

// 跨来源对名（企微侧边栏）：飞书功能清单是需求的权威来源；别的来源里同一个需求换了写法也会再出一条。
// 严格同层级（常浩 2026-11-30 回「都按推荐」定，NMP112-P2-04）：模块只对模块、功能点只对功能点、小需求只对小需求；
// 去掉编号前缀、空白、标点后同名且只有一条的记 sameAs（只作补充证据，不重复建）；同名有多条、字很像、或只在别的层级有同名的，列成「可能是同一条」请常浩判断，不自动选。
const grams = t => { const n = norm(t), out = new Set(); for (let i = 0; i < n.length - 1; i++) out.add(n.slice(i, i + 2)); return out; };
const dice = (a, b) => { const x = grams(a), y = grams(b); if (!x.size || !y.size) return 0; let hit = 0; for (const g of x) if (y.has(g)) hit++; return (2 * hit) / (x.size + y.size); };
export function linkSameRequirements(items, { threshold = 0.6 } = {}) {
  const feishu = items.filter(i => i.object === 'requirement' && i.key.startsWith('飞书'));
  const same = [], possible = [];
  for (const it of items) {
    if (it.object !== 'requirement' || it.key.startsWith('飞书')) continue;
    const level = it.values?.level ?? null;
    const pool = feishu.filter(f => (f.values?.level ?? null) === level);
    const hits = pool.filter(f => norm(f.values.title) === norm(it.values.title));
    if (hits.length === 1) { it.sameAs = hits[0].key; same.push({ key: it.key, sameAs: hits[0].key }); continue; }
    const elsewhere = feishu.filter(f => (f.values?.level ?? null) !== level && norm(f.values.title) === norm(it.values.title));
    const candidates = (hits.length ? hits.map(f => ({ key: f.key, title: f.values.title, score: 1 }))
      : [...elsewhere.map(f => ({ key: f.key, title: `${f.values.title}（${f.values.level ?? '未写层级'}）`, score: 1 })),
        ...pool.map(f => ({ key: f.key, title: f.values.title, score: Math.round(dice(it.values.title, f.values.title) * 100) / 100 })).filter(c => c.score >= threshold)])
      .sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : 1)).slice(0, 3);
    const why = hits.length > 1 ? `飞书里同名的有 ${hits.length} 条` : elsewhere.length ? `飞书里同名的那条层级不同（这条是${level ?? '未写层级'}）` : null;
    if (candidates.length) possible.push({ key: it.key, title: it.values.title, ...(why && { why }), candidates });
  }
  return { same, possible };
}

// 引用解析（NMP112-P1-01）：refs 里的值是同一项目某条的自然键就直接认；Claude 清单里需求的上级常写成名字（「学情分析」），
// 按名字在需求里找：自然键路径上的上级优先，其次同一来源文件里唯一对上的，再次全项目唯一对上的；对上多条或一条都没有，列成问题，不猜。
// 每种引用要指向哪类对象（第 2 轮 NMP112-P1-01）：自然键存在还不够，类型对不上也列成问题，不静默丢掉。
const REF_TYPES = { parent: 'requirement', requirement: 'requirement', requirements: 'requirement', milestone: 'milestone', phase: 'phase', metric: 'metric' };
const PARENT_REFS = ['parent', 'requirement'];
function resolveRefs(items, project) {
  const byKeyMap = new Map(items.map(i => [i.key, i])), problems = [];
  const reqs = items.filter(i => i.object === 'requirement');
  const pathOf = i => i.evidence?.locator?.path ?? null;
  for (const it of items) {
    it.resolved = {};
    for (const [name, v] of Object.entries(it.refs || {})) {
      const list = [].concat(v).filter(x => x != null && x !== '');
      const out = [];
      if (!REF_TYPES[name]) { if (list.length) problems.push({ at: `${project}｜${it.key}`, problem: `不认识的引用 ${name}，没处理` }); it.resolved[name] = Array.isArray(v) ? [] : null; continue; }
      for (const x of list) {
        if (byKeyMap.has(x)) {
          const target = byKeyMap.get(x);
          if (target.object !== REF_TYPES[name]) { problems.push({ at: `${project}｜${it.key}`, problem: `引用 ${name}「${x}」指向的是 ${target.object}，要的是 ${REF_TYPES[name]}` }); continue; }
          out.push(x); continue;
        }
        if (PARENT_REFS.includes(name)) {
          // 自然键带 JSON 路径的（如 …#$.sales.modules[0].feats[0].kids[1]），上级就是路径更短、又是它前缀的那条，最可靠；
          // 其次同一来源文件里唯一同名的，再次全项目唯一同名的。已经和飞书对上的（sameAs）都换成飞书那条，几条落到同一条就不算歧义。
          const eff = r => (r.sameAs ? byKeyMap.get(r.sameAs) : r);
          const titled = reqs.filter(r => r !== it && norm(r.values.title) === norm(x));
          const ancestor = titled.filter(r => it.key.startsWith(`${r.key}.`)).sort((m, n) => n.key.length - m.key.length).slice(0, 1).map(eff);
          const seen = new Set();
          const named = titled.map(eff).filter(r => r !== it && !seen.has(r.key) && seen.add(r.key));
          const local = named.filter(r => pathOf(r) && pathOf(r) === pathOf(it));
          const pick = ancestor.length ? ancestor : local.length === 1 ? local : named.length === 1 ? named : null;
          if (pick) { out.push(pick[0].key); continue; }
          problems.push({ at: `${project}｜${it.key}`, problem: named.length ? `引用「${x}」对上 ${named.length} 条需求，不知道是哪条` : `引用「${x}」找不到对应的需求` });
          continue;
        }
        problems.push({ at: `${project}｜${it.key}`, problem: `引用 ${name}「${x}」找不到对应的条目` });
      }
      it.resolved[name] = Array.isArray(v) ? out : out[0] ?? null;
    }
  }
  return problems;
}

// 试入库（NMP112-P1-01）：在临时库里按真实服务层把这个项目的条目建一遍，建不成的列成问题；临时库用完就删，不碰正式库。
// 普通对象走 createDirect（字段、引用、需求树、交叉校验、要证据的取值都查）；飞书叶子的外部权威字段走正式的
// addSource → registerExternal → syncExternal（来源属于本项目、负责这个字段、目标是叶子都查），之后再在它下面挂子项会被需求树规则拦下。
// 引用的目标必须已经建好：没建成的报「依赖的 X 没建成」，存在但还没建的（顺序不对）也报，不当成空引用；
// 只作说明的引用（需求所属版本、里程碑关联的需求、决策关联的指标等）在全部建完后再查一遍目标都建成了。
// 事件不是对象：类型由格式检查查，引用由引用解析查类型，这里再查引用的目标建成了。和飞书对上（sameAs）的不重复建，引用它的改指向飞书那条。
const ORDER = ['phase', 'milestone', 'requirement', 'metric', 'metric_check', 'task', 'decision', 'risk'];
function dryRun(part) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pm-dryrun-')), db = openDb(dir), problems = [];
  try {
    const pm = createPmStore(db);
    const items = part.items, byKeyMap = new Map(items.map(i => [i.key, i]));
    const eff = k => (k && byKeyMap.get(k)?.sameAs) || k;
    const at = it => `${part.project}｜${it.key}`;
    const evidence = it => [{ ...it.evidence, tier: it.tier, ...(it.tier === '已确认' && { verifiedBy: OWNER, verifiedAt: new Date(0).toISOString() }) }];
    const proj = items.find(i => i.object === 'project');
    const projectId = pm.createDirect('project', null, { name: part.project, ...(proj?.values || {}) }, proj ? { evidence: evidence(proj) } : {});
    const ids = new Map(), failed = new Set(), sources = new Map();
    const stop = message => Object.assign(new Error(message), { status: 424 });
    const ref = (it, name) => {
      const k = eff(it.resolved?.[name]); if (!k) return null;
      if (failed.has(k)) throw stop(`依赖的「${k}」没建成`);
      if (!ids.has(k)) throw stop(`引用的「${k}」还没建（入库顺序不对）`);
      return ids.get(k);
    };
    const values = it => {
      const v = { ...it.values };
      for (const k of Object.keys(v)) if (v[k] === null) delete v[k];
      if (it.object === 'requirement') { const parent = it.resolved?.parent ? ref(it, 'parent') : ref(it, 'requirement'); if (parent) v.parent_id = parent; }
      if (it.object === 'milestone') { const ph = ref(it, 'phase'); if (ph) v.phase_id = ph; }
      if (it.object === 'task') { const r = ref(it, 'requirement'), m = ref(it, 'milestone'); if (r) v.requirement_id = r; if (m) v.milestone_id = m; }
      if (it.object === 'metric_check') { const m = ref(it, 'metric'); if (m) { v.metric_id = m; v.metric_version_id = pm.metricVersions(m)[0]?.id; } }
      return v;
    };
    // 外部权威字段：同一张飞书表登记一个来源，负责这张表映射出的外部字段。
    const external = (it, id) => {
      const fields = Object.keys(it.external || {}); if (!fields.length) return;
      const loc = it.evidence?.locator || {}, k = `${loc.appToken}|${loc.tableId}`;
      if (!sources.has(k)) sources.set(k, pm.addSource(projectId, { kind: '飞书多维表格', locator: { appToken: loc.appToken, tableId: loc.tableId }, fields }));
      for (const f of fields) {
        pm.registerExternal(it.object, id, f, sources.get(k));
        if (it.external[f].value != null) pm.syncExternal(it.object, id, f, { value: it.external[f].value, evidence: { ...it.evidence, tier: it.tier } });
      }
    };
    const create = it => {
      try { const id = pm.createDirect(it.object, projectId, values(it), { evidence: evidence(it) }); ids.set(it.key, id); external(it, id); }
      catch (e) { if (!e.status) throw e; failed.add(it.key); problems.push({ at: at(it), problem: `试入库失败：${e.message}` }); }
    };
    for (const type of ORDER) {
      let todo = items.filter(i => i.object === type && !i.sameAs);
      if (type !== 'requirement') { todo.forEach(create); continue; }
      // 需求按上级先建：一轮建不动（上级没建、也没失败）的就是引用成环。
      while (todo.length) {
        const ready = todo.filter(it => { const k = eff(it.resolved?.parent ?? it.resolved?.requirement); return !k || ids.has(k) || failed.has(k) || !byKeyMap.has(k); });
        if (!ready.length) { for (const it of todo) { failed.add(it.key); problems.push({ at: at(it), problem: '试入库失败：上级需求引用成环' }); } break; }
        ready.forEach(create);
        todo = todo.filter(it => !ready.includes(it));
      }
    }
    // 全部建完后，每条（含事件、只作说明的引用）引用的目标都要建成了。
    for (const it of items) {
      if (failed.has(it.key)) continue;
      for (const [name, v] of Object.entries(it.resolved || {})) for (const k of [].concat(v).filter(Boolean).map(eff)) {
        if (!ids.has(k)) problems.push({ at: at(it), problem: `引用 ${name} 的「${k}」${failed.has(k) ? '没建成' : '不在这次入库范围里'}` });
      }
    }
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
  return problems;
}

// parts：[{ project, sources, items, conflicts, unknowns, questions?, valueMaps? }]
export function buildPreview(parts, { tryImport = true } = {}) {
  const projects = parts.map(p => {
    const items = [...p.items].map(i => ({ ...i })).sort(byKey);
    const matches = linkSameRequirements(items);
    const problems = [...check(items, p.project), ...resolveRefs(items, p.project)];
    const out = { project: p.project, sources: p.sources, items, matches, conflicts: p.conflicts || [], unknowns: p.unknowns || [], questions: p.questions || [], valueMaps: p.valueMaps || {} };
    out.problems = [...problems, ...(tryImport ? dryRun(out) : [])];
    return out;
  });
  return { note: '迁移预览：只出报告，不入库，不建提交；入库在门 B 由常浩在页面确认。条目都在临时库里按真实服务层试建过一遍，建不成的列在「格式与入库问题」', projects };
}

const countBy = (list, f) => list.reduce((m, x) => ((m[f(x)] = (m[f(x)] || 0) + 1), m), {});
const fmtCounts = c => Object.entries(c).sort().map(([k, n]) => `${k} ${n}`).join('、') || '无';
// 归属来源（NMP112-P2-02）：每条条目、冲突、未知恰好落进一个统计桶。飞书条目按自然键前缀；其余按对上的最长路径片段归，
// 最长的并列归「归属不明确」，一个都对不上归「跨来源或没写来源」。冲突、未知写了 source 的，source 是登记过的来源名就用，
// 不是就把它当文字再比一遍，不会因为名字对不上而从统计里消失。
// 内部按来源序号归属、按唯一的显示名出行（#114，NMP112-P2-07）：两个来源同名时显示名后面附路径区分，不会出两行相同统计；
// 标记要整段对上（边界规则见 hit），sales/summary.md 不会命中 old-sales/summary.md；同名又同路径的来源再附序号，显示名保证唯一（NMP115-P3-01）。
const OTHER = '（跨来源或没写来源）', AMBIGUOUS = '（归属不明确）';
function attribution(sources) {
  // 清单里来源的「路径」常是描述（「progress/2026-11-18、2026-11-24；drafts/…」），拆出里面的路径和文件名逐个比。
  const pieces = t => String(t ?? '').split(/[、；;，,\s（）()]+/).filter(x => /[/.]/.test(x) && x.length > 3);
  // 每个来源的标记：路径、拆出来的路径片段和文件名。条目文字里对上的标记取最长的那段比：最长的只属于一个来源才归它，
  // 并列最长的算「归属不明确」——这样完整路径自然优先于文件名，公共前缀（如 /Users/…/Application）也不会把所有来源都拉进来。
  const count = countBy(sources, s => s.name);
  const first = sources.map((s, i) => (count[s.name] > 1 ? `${s.name}（${s.path ?? `第 ${i + 1} 个`}）` : s.name)), seen = countBy(first, x => x);
  const labels = first.map((label, i) => (seen[label] > 1 ? `${label}（第 ${i + 1} 个）` : label));
  // 每个标记记着它出自哪段路径（base）：文件名、目录名这类短标记要靠它核对文本里那段路径是不是同一个文件（见 hit）。
  const marks = sources.map((s, i) => ({ name: labels[i], marks: [...new Map([s.path, ...pieces(s.path), ...pieces(s.name)].filter(Boolean)
    .flatMap(base => [[base, base], [path.basename(base), base]]).filter(([m]) => m.length > 3).map(([m, base]) => [`${m}\n${base}`, { m, base }])).values()] }));
  const find = raw => {
    const text = String(raw);
    const best = marks.map(m => ({ name: m.name, len: Math.max(0, ...m.marks.filter(x => hit(text, x.m, x.base)).map(x => x.m.length)) })).filter(m => m.len > 0);
    if (!best.length) return OTHER;
    const top = Math.max(...best.map(m => m.len)), winners = [...new Set(best.filter(m => m.len === top).map(m => m.name))];
    return winners.length === 1 ? winners[0] : AMBIGUOUS;
  };
  // 只认唯一的来源名；重名的名字分不出是哪个，当文字再比；文字也分不出（没有路径证据）的归「归属不明确」，不算没写来源（NMP115-P3-02）。
  const names = new Set(sources.filter(s => count[s.name] === 1).map(s => s.name));
  const byText = (x, raw) => { const found = find(raw); return found === OTHER && count[x?.source] > 1 ? AMBIGUOUS : found; };
  return {
    rows: labels, sourceOf: label => sources[labels.indexOf(label)],
    item: it => (it.key.startsWith('飞书') && names.has(it.key.split(':')[0]) ? it.key.split(':')[0] : find(`${it.evidence?.locator?.path ?? ''} ${it.key}`)),
    note: x => (x.source && names.has(x.source) ? x.source : byText(x, JSON.stringify(x))),
  };
}
// text 里有没有整段对上的 mark（NMP115-P2-01）。mark 是来源路径 base 本身或它的文件名 / 目录名。
// 后边界：以 / 结尾的目录标记后面照常跟文件名；带扩展名的标记后面不能再接 .xxx（summary.md 不命中 summary.md.bak）；
// 不带扩展名的（清单里 progress/2026-11-18 这种按文件名主干登记的）后面可以跟扩展名；标记以非汉字结尾时，后面紧贴汉字（x.md第26行）也算边界。
// 前边界：取文本里以这次命中结尾的整段路径，它和 base 必须有一个是另一个按目录层级的尾段：
// 文本只写了尾段（agumon/档案.md 对 /Users/…/agumon/档案.md）或只写文件名的算数；
// old-sales/summary.md 对 sales/summary.md、/archive/progress/ 对 /root/sidebar/progress/、/archive/root/sidebar/progress/ 对 /root/sidebar/progress/ 都不算。
// 中文描述可能紧贴在路径前面（来自agumon/x.md）：除了整段，只在「描述词 → ASCII 字母或数字」的交界处另试一次起点，截出的一段要带 /；
// old-agumon/x.md 没有这种交界照样不算，企微数字人docs/x.md、资料v2/档案.md 前面不是描述词，也不从目录名中间截断（#120）。
// 汉字文件名前紧贴汉字描述（来自档案.md）分不开，只能按整段比，这种写法认不出。
const PATH_CHAR = /[\p{L}\p{N}_.-]/u, NAME_CHAR = /[\p{L}\p{N}_-]/u, HAN = /\p{Script=Han}/u;
// 这里只把明确的描述词当作紧贴路径的提示；这是启发式，表外写法（如「参考agumon/x.md」）认不出，需要时往表里加词。
const PATH_DESCRIPTION_WORDS = ['来自', '出自', '引自', '见', '参见', '详见', '据', '根据', '说明', '对照', '比对', '按', '在'];
const ASCII_LETTER_OR_DIGIT = /^[A-Za-z0-9]$/;
const trimSlash = x => x.replace(/\/+$/, '');
// short 是不是 long 按目录层级的尾段；绝对路径（/ 开头）只能和自己相等。
const tailOf = (long, short) => long === short || (!short.startsWith('/') && long.endsWith(short) && long[long.length - short.length - 1] === '/');
function hit(text, mark, base) {
  const dir = mark.endsWith('/'), ext = /\.[^/.]+$/.test(mark), whole = trimSlash(base), hanEnd = HAN.test(mark.at(-1));
  const joins = c => NAME_CHAR.test(c) && (hanEnd || !HAN.test(c));
  for (let i = text.indexOf(mark); i >= 0; i = text.indexOf(mark, i + 1)) {
    const end = i + mark.length, after = text[end] ?? '', next = text[end + 1] ?? '';
    if (!dir && (joins(after) || (after === '.' && ext && NAME_CHAR.test(next)))) continue;
    let start = i;
    while (start > 0 && (PATH_CHAR.test(text[start - 1]) || text[start - 1] === '/')) start--;
    for (let k = start; k <= i; k++) {
      if (k > start && !(HAN.test(text[k - 1]) && ASCII_LETTER_OR_DIGIT.test(text[k])
        && PATH_DESCRIPTION_WORDS.some(word => text.slice(start, k).endsWith(word)))) continue;
      const token = trimSlash(text.slice(k, end));
      if (token && (k === start || token.includes('/')) && (tailOf(whole, token) || tailOf(token, whole))) return true;
    }
  }
  return false;
}

export function renderReport(preview, { generatedAt }) {
  const out = [`# 项目回填 · 迁移预览与差异报告`, '', `生成时间：${generatedAt}（只有迁移预览.json 保证同一输入逐字节一致，本报告带生成时间）。${preview.note}。`, ''];
  const total = preview.projects.reduce((n, p) => n + p.items.length, 0);
  out.push('## 总数', '', '| 项目 | 条目 | 其中新增 | 和飞书对上的需求 | 可能是同一条 | 按对象（新增） | 冲突 | 未知 | 要常浩定的规则 | 格式与入库问题 |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const p of preview.projects) {
    const fresh = p.items.filter(i => !i.sameAs);
    out.push(`| ${p.project} | ${p.items.length} | ${fresh.length} | ${p.matches.same.length} | ${p.matches.possible.length} | ${fmtCounts(countBy(fresh, i => i.object))} | ${p.conflicts.length} | ${p.unknowns.length} | ${p.questions.filter(q => !q.decided).length + (Object.keys(p.valueMaps).length ? 1 : 0) + (p.matches.possible.length ? 1 : 0)} | ${p.problems.length} |`);
  }
  out.push('', `合计 ${total} 条。牛马之家里两个项目还没有任何记录，没对上飞书的都算新增；对上的只作同一需求的补充证据。档位：${fmtCounts(countBy(preview.projects.flatMap(p => p.items), i => i.tier))}。`, '');
  for (const p of preview.projects) {
    const a = attribution(p.sources);
    out.push(`## ${p.project}`, '', '### 逐来源', '', '| 来源 | 读到的版本 / 截至 | 读取 | 原始读取 | 映射出的条目（按对象） | 冲突 | 未知 |', '|---|---|---|---|---|---|---|');
    const itemsBy = countBy(p.items, a.item), conflictsBy = countBy(p.conflicts, a.note), unknownsBy = countBy(p.unknowns, a.note);
    const rows = [...a.rows, ...[AMBIGUOUS, OTHER].filter(b => itemsBy[b] || conflictsBy[b] || unknownsBy[b])];
    for (const name of rows) {
      const s = a.sourceOf(name) || {};
      const mine = p.items.filter(i => a.item(i) === name);
      out.push(`| ${name} | ${s.version ?? '—'} | ${s.read ?? '—'} | ${s.rowCount ?? s.itemCount ?? '—'} | ${mine.length ? `${mine.length}：${fmtCounts(countBy(mine, i => i.object))}` : '0'} | ${conflictsBy[name] || 0} | ${unknownsBy[name] || 0} |`);
    }
    if (p.questions.length || Object.keys(p.valueMaps).length || p.matches.possible.length) {
      out.push('', '### 映射规则（已定的标「已定」，其余要常浩定）', '');
      for (const q of p.questions) {
        out.push(`- **${q.about}**`, `  - 涉及：${q.affected.join('；')}`, `  - 选项：${q.options.map((o, i) => `${i + 1}. ${o}`).join('；')}`, `  - 推荐：${q.recommendation}`, ...(q.decided ? [`  - **已定**：${q.decided}`] : []));
      }
      if (p.matches.possible.length) {
        out.push(`- **${p.matches.possible.length} 条需求和飞书功能清单的某条名字很像、同名有多条、或同名的层级不同**，是不是同一条要常浩判断（推荐：逐条看，是同一条就并到飞书那条，不重复建）。对名规则**已定**：严格同层级自动对（常浩 2026-11-30 回「都按推荐」），层级不同的只列在这里：`);
        for (const m of p.matches.possible) out.push(`  - 「${m.title}」（${m.key}）≈ ${m.candidates.map(c => `「${c.title}」${c.score}`).join('、')}${m.why ? `（${m.why}）` : ''}`);
      }
      if (Object.keys(p.valueMaps).length) out.push(`- **推断出来的取值对应**（预览里先按这样映射，确认或改掉再入库）：${Object.entries(p.valueMaps).map(([k, n]) => `${k}（${n} 条）`).join('；')}`);
    }
    out.push('', `### 冲突（${p.conflicts.length}，两边都保留，没有挑）`, '');
    for (const c of p.conflicts) out.push(`- 〔${a.note(c)}〕${c.about}：${c.sides.map(s => `「${typeof s.value === 'string' ? s.value : JSON.stringify(s.value)}」（${s.key}）`).join(' 对 ')}${c.note ? `。${c.note}` : ''}`);
    if (!p.conflicts.length) out.push('- 无');
    out.push('', `### 未知（${p.unknowns.length}）`, '');
    for (const u of p.unknowns) out.push(`- 〔${a.note(u)}〕${u.about}：${u.why}`);
    if (!p.unknowns.length) out.push('- 无');
    out.push('', `### 格式与入库问题（${p.problems.length}）`, '');
    for (const x of p.problems) out.push(`- ${x.at}：${x.problem}`);
    if (!p.problems.length) out.push('- 无');
    out.push('');
  }
  return out.join('\n');
}

async function main(argv) {
  const args = { checklists: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') args.out = argv[++i];
    else if (argv[i] === '--checklist') args.checklists.push(argv[++i]);
    else if (argv[i] === '--raw') args.raw = argv[++i];
    else throw new Error(`不认识的参数：${argv[i]}`);
  }
  if (!args.out) throw new Error('要给 --out <目录>');
  mkdirSync(args.out, { recursive: true });
  const raw = args.raw ? JSON.parse(readFileSync(path.join(args.raw, '飞书原始读取.json'), 'utf8')) : await readSidebarTables();
  if (!args.raw) writeFileSync(path.join(args.out, '飞书原始读取.json'), JSON.stringify(raw, null, 1));
  const lists = args.checklists.map(f => JSON.parse(readFileSync(f, 'utf8')));
  // 飞书部分并进企微侧边栏那份清单；没给侧边栏清单就单独成一份。
  const sidebar = mapSidebar(raw);
  const parts = lists.map(l => ({ ...l, conflicts: l.conflicts || [], unknowns: l.unknowns || [] }));
  const mine = parts.find(p => p.project === '企微侧边栏');
  if (mine) Object.assign(mine, { sources: [...sidebar.sources, ...mine.sources], items: [...sidebar.items, ...mine.items], conflicts: [...sidebar.conflicts, ...mine.conflicts], unknowns: [...sidebar.unknowns, ...mine.unknowns], questions: [...sidebar.questions, ...(mine.questions || [])], valueMaps: sidebar.valueMaps });
  else parts.unshift({ project: '企微侧边栏', ...sidebar });
  const preview = buildPreview(parts);
  writeFileSync(path.join(args.out, '迁移预览.json'), JSON.stringify(preview, null, 1));
  writeFileSync(path.join(args.out, '差异报告.md'), renderReport(preview, { generatedAt: new Date().toISOString() }));
  const failed = Object.entries(raw.tables).filter(([, t]) => !t.ok).map(([n, t]) => `${n}：${t.error}`);
  console.log(`已写 ${args.out}：${preview.projects.map(p => `${p.project} ${p.items.length} 条`).join('，')}${failed.length ? `；飞书读取失败：${failed.join('；')}` : ''}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exit(1); });
