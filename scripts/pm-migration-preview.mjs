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
import { readSidebarTables, mapSidebar } from '../server/pm-sidebar-feishu.mjs';
import { evidenceError } from '../server/pm-store.mjs';
import { PM_TYPES, fieldError } from '../server/pm-model.mjs';

const OBJECTS = [...Object.keys(PM_TYPES), 'event'];
const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

// 一份清单（飞书映射结果或 Claude 整理的）里的条目先查格式：对象类型、字段与取值、证据定位。不合格的不丢，列进 problems。
function check(list, project) {
  const problems = [];
  for (const it of list.items) {
    const at = `${project}｜${it.key}`;
    if (!it.key) problems.push({ at, problem: '没有自然键' });
    if (!OBJECTS.includes(it.object)) { problems.push({ at, problem: `没有这类对象：${it.object}` }); continue; }
    if (it.object !== 'event') for (const [k, v] of Object.entries(it.values || {})) { const err = fieldError(it.object, k, v); if (err) problems.push({ at, problem: err }); }
    const err = evidenceError(it.evidence, { agent: false });
    if (err) problems.push({ at, problem: `证据：${err}` });
    if (!['已确认', '待验证', '未知'].includes(it.tier)) problems.push({ at, problem: `档位不对：${it.tier}` });
  }
  const keys = list.items.map(i => i.key), dup = keys.filter((k, i) => keys.indexOf(k) !== i);
  for (const k of new Set(dup)) problems.push({ at: `${project}｜${k}`, problem: '自然键重复' });
  return problems;
}

// parts：[{ project, sources, items, conflicts, unknowns, questions?, valueMaps? }]
export function buildPreview(parts) {
  const projects = parts.map(p => ({
    project: p.project,
    sources: p.sources,
    items: [...p.items].sort(byKey),
    conflicts: p.conflicts || [], unknowns: p.unknowns || [], questions: p.questions || [], valueMaps: p.valueMaps || {},
    problems: check(p, p.project),
  }));
  return { note: '迁移预览：只出报告，不入库，不建提交；入库在门 B 由常浩在页面确认', projects };
}

const countBy = (list, f) => list.reduce((m, x) => ((m[f(x)] = (m[f(x)] || 0) + 1), m), {});
const fmtCounts = c => Object.entries(c).sort().map(([k, n]) => `${k} ${n}`).join('、') || '无';
const sourceOf = it => {
  const l = it.evidence?.locator || {};
  return it.key.startsWith('飞书') ? it.key.split(':')[0] : l.path ? path.basename(l.path) : '未知来源';
};

export function renderReport(preview, { generatedAt }) {
  const out = [`# 项目回填 · 迁移预览与差异报告`, '', `生成时间：${generatedAt}。${preview.note}。`, ''];
  const total = preview.projects.reduce((n, p) => n + p.items.length, 0);
  out.push('## 总数', '', '| 项目 | 新增条目 | 按对象 | 冲突 | 未知 | 要常浩定的规则 | 格式问题 |', '|---|---|---|---|---|---|---|');
  for (const p of preview.projects) out.push(`| ${p.project} | ${p.items.length} | ${fmtCounts(countBy(p.items, i => i.object))} | ${p.conflicts.length} | ${p.unknowns.length} | ${p.questions.length + (Object.keys(p.valueMaps).length ? 1 : 0)} | ${p.problems.length} |`);
  out.push('', `合计 ${total} 条，全部是新增（牛马之家里两个项目还没有任何记录）。档位：${fmtCounts(countBy(preview.projects.flatMap(p => p.items), i => i.tier))}。`, '');
  for (const p of preview.projects) {
    out.push(`## ${p.project}`, '', '### 逐来源', '', '| 来源 | 读到的版本 / 截至 | 读取 | 条目（按对象） |', '|---|---|---|---|');
    const items = countBy(p.items, sourceOf);
    for (const s of p.sources) {
      const name = s.name, mine = p.items.filter(i => sourceOf(i) === name || (s.path && path.basename(s.path) === sourceOf(i)));
      out.push(`| ${name} | ${s.version ?? '未知'} | ${s.read ?? '未知'} | ${mine.length ? fmtCounts(countBy(mine, i => i.object)) : `${s.itemCount ?? s.rowCount ?? 0} 条原始记录，未单独计数`} |`);
    }
    const listed = new Set(p.sources.flatMap(s => [s.name, s.path && path.basename(s.path)]));
    const extra = Object.keys(items).filter(k => !listed.has(k));
    if (extra.length) out.push('', `另有条目的证据指向：${extra.map(k => `${k}（${items[k]}）`).join('、')}。`);
    if (p.questions.length || Object.keys(p.valueMaps).length) {
      out.push('', '### 要常浩定的映射规则', '');
      for (const q of p.questions) {
        out.push(`- **${q.about}**`, `  - 涉及：${q.affected.join('；')}`, `  - 选项：${q.options.map((o, i) => `${i + 1}. ${o}`).join('；')}`, `  - 推荐：${q.recommendation}`);
      }
      if (Object.keys(p.valueMaps).length) out.push(`- **推断出来的取值对应**（预览里先按这样映射，确认或改掉再入库）：${Object.entries(p.valueMaps).map(([k, n]) => `${k}（${n} 条）`).join('；')}`);
    }
    out.push('', `### 冲突（${p.conflicts.length}，两边都保留，没有挑）`, '');
    for (const c of p.conflicts) out.push(`- ${c.about}：${c.sides.map(s => `「${typeof s.value === 'string' ? s.value : JSON.stringify(s.value)}」（${s.key}）`).join(' 对 ')}${c.note ? `。${c.note}` : ''}`);
    if (!p.conflicts.length) out.push('- 无');
    out.push('', `### 未知（${p.unknowns.length}）`, '');
    for (const u of p.unknowns) out.push(`- ${u.about}：${u.why}`);
    if (!p.unknowns.length) out.push('- 无');
    out.push('', `### 格式问题（${p.problems.length}）`, '');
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
