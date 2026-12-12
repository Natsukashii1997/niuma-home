#!/usr/bin/env node
// 页面打开汇总（#128）：读 <数据目录>/logs/page-views.jsonl，按页面列出最近 N 天里打开过几天、几次、最近一次（北京时间）。
// 默认不算无头浏览器（发布冒烟、基线截图）的打开；--with-headless 一起算。只读，不改任何数据。
// 用法：WORKDESK_DATA_DIR="$HOME/Library/Application Support/NiumaHome/data" node scripts/page-usage.mjs [--days 14] [--with-headless] [--json]
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { beijingText } from '../server/v3-common.mjs';

// 已知页面：和 scripts/smoke-pages.mjs 的 ROUTES 取前两段一致（tests/page-views.test.mjs 核对），没打开过的也列出来，记 0。
export const KNOWN_PAGES = ['home', 'user/timeline', 'user/strategy', 'user/playbook', 'marketing/plans', 'marketing/prices', 'marketing/materials', 'marketing/brief',
  'voice', 'projects/board', 'projects/campaign', 'projects/overview', 'pm', 'mentor', 'mentor/path', 'brand', 'business', 'assistants', 'reports', 'kb', 'settings'];

export function summarize(lines, { days = 14, withHeadless = false, now = Date.now() } = {}) {
  const since = now - days * 86_400_000, stats = new Map(KNOWN_PAGES.map(page => [page, { page, days: new Set(), opens: 0, last: null }]));
  for (const line of lines) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const at = Date.parse(row?.at);
    if (!Number.isFinite(at) || at < since || at > now || typeof row.page !== 'string' || (row.headless && !withHeadless)) continue;
    const s = stats.get(row.page) || stats.set(row.page, { page: row.page, days: new Set(), opens: 0, last: null }).get(row.page);
    s.days.add(beijingText(at).slice(0, 10)); s.opens++;
    if (!s.last || at > s.last) s.last = at;
  }
  return [...stats.values()].map(s => ({ page: s.page, days: s.days.size, opens: s.opens, last: s.last ? beijingText(s.last) : null }))
    .sort((a, b) => b.days - a.days || b.opens - a.opens || a.page.localeCompare(b.page));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2), flag = name => args.includes(name);
  const days = Number(args[args.indexOf('--days') + 1]) || 14;
  const { PAGE_VIEW_LOG } = await import('../server/page-views.mjs');
  const lines = existsSync(PAGE_VIEW_LOG) ? readFileSync(PAGE_VIEW_LOG, 'utf8').split('\n').filter(Boolean) : [];
  const rows = summarize(lines, { days, withHeadless: flag('--with-headless') });
  if (flag('--json')) { console.log(JSON.stringify({ file: PAGE_VIEW_LOG, days, rows }, null, 2)); process.exit(0); }
  console.log(`页面打开汇总：最近 ${days} 天${flag('--with-headless') ? '（含无头浏览器）' : ''}，来源 ${PAGE_VIEW_LOG}${lines.length ? '' : '（还没有记录）'}`);
  for (const r of rows) console.log(`${r.page.padEnd(20)} 打开 ${String(r.days).padStart(2)} 天  ${String(r.opens).padStart(4)} 次  最近 ${r.last || '—'}`);
}
