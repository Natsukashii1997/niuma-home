// 页面打开计数（#128）：前端读接口时在请求头 x-niuma-page 带上当前页面（路由前两段），服务端记一行到
// <数据目录>/logs/page-views.jsonl：{ at, page, headless? }。只记页面名和时间，不记内容、参数和编号。
// 同一页面 60 秒内只记一次（打开一个页面会同时读好几个接口）。无头浏览器（发布冒烟、基线截图）标 headless，汇总时默认不算。
// 汇总：node scripts/page-usage.mjs（见脚本说明）。
import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { dataDir } from './db.mjs';

export const PAGE_VIEW_LOG = path.join(dataDir, 'logs', 'page-views.jsonl');
export const PAGE_PATTERN = /^[a-z][a-z-]{0,31}(?:\/[a-z][a-z-]{0,31})?$/;
const WINDOW_MS = 60_000;

export function createPageViewRecorder({ file = PAGE_VIEW_LOG, now = Date.now, write = appendLine } = {}) {
  const last = new Map();
  return function record(req) {
    const page = String(req.headers['x-niuma-page'] || '');
    if (req.method !== 'GET' || !PAGE_PATTERN.test(page)) return false;
    const headless = /HeadlessChrome/.test(String(req.headers['user-agent'] || ''));
    const key = `${page}|${headless}`, at = now();
    if (at - (last.get(key) ?? -Infinity) < WINDOW_MS) return false;
    last.set(key, at);
    // 记不上不影响接口本身，只在服务日志里留一句。
    write(file, JSON.stringify({ at: new Date(at).toISOString(), page, ...(headless && { headless: true }) }) + '\n').catch(error => console.error('页面打开计数写入失败', error.message));
    return true;
  };
}

async function appendLine(file, line) {
  await mkdir(path.dirname(file), { recursive: true });
  await appendFile(file, line);
}
