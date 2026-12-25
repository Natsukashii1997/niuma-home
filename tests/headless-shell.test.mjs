// 无头浏览器的查找规则（#138）：只用 chrome-headless-shell 或 NIUMA_CHROME，找不到就报错，脚本里不写死正式版 Chrome。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { headlessShellPath } from '../scripts/headless-shell.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tempRoot = (t) => { const dir = mkdtempSync(join(tmpdir(), 'niuma-shell-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const addBuild = (root, name) => {
  const dir = join(root, name, 'chrome-headless-shell-mac-arm64');
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, 'chrome-headless-shell');
  writeFileSync(bin, '');
  return bin;
};

test('装了多个版本时按版本号取最大的，不按文字排序', (t) => {
  const root = tempRoot(t);
  addBuild(root, 'chromium_headless_shell-999');
  const newest = addBuild(root, 'chromium_headless_shell-1248');
  mkdirSync(join(root, 'chromium_headless_shell-1300', 'chrome-headless-shell-mac-arm64'), { recursive: true }); // 没下载完的版本跳过
  addBuild(root, 'chromium-9999'); // 完整版 Chromium 不算
  assert.equal(headlessShellPath({ env: { PLAYWRIGHT_BROWSERS_PATH: root } }), newest);
});

test('NIUMA_CHROME 优先；指的文件不存在就报错，不悄悄换别的', (t) => {
  const root = tempRoot(t);
  addBuild(root, 'chromium_headless_shell-1248');
  const own = join(root, 'my-browser');
  writeFileSync(own, '');
  assert.equal(headlessShellPath({ env: { PLAYWRIGHT_BROWSERS_PATH: root, NIUMA_CHROME: own } }), own);
  assert.throws(() => headlessShellPath({ env: { PLAYWRIGHT_BROWSERS_PATH: root, NIUMA_CHROME: join(root, 'missing') } }), /NIUMA_CHROME/);
});

test('一个都没有时报错并给出安装命令', (t) => {
  const root = tempRoot(t);
  for (const dir of [root, join(root, 'missing')]) {
    assert.throws(() => headlessShellPath({ env: { PLAYWRIGHT_BROWSERS_PATH: dir } }), /npx playwright install chromium-headless-shell/);
  }
});

test('仓库里的脚本不写死正式版 Chrome 的路径', () => {
  const files = execFileSync('git', ['ls-files', '-z', '--', '*.mjs', '*.js', '*.cjs', '*.sh', '*.py'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter((f) => f && f !== 'tests/headless-shell.test.mjs');
  assert.ok(files.includes('scripts/smoke-pages.mjs'));
  assert.deepEqual(files.filter((f) => readFileSync(join(ROOT, f), 'utf8').includes('/Applications/Google Chrome.app')), []);
});
