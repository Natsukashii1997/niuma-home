// 截图、冒烟用的无头浏览器：Playwright 装在本机的 chrome-headless-shell。
// 不启动正式版 Chrome：后台实例会被 macOS 登记成用户在用的 Chrome，它退出时用户点 Chrome 会弹「已不能再打开」（docs/LESSONS.md L-27）。
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const INSTALL = "npx playwright install chromium-headless-shell";

// 缓存位置照 Playwright 的规则：设了 PLAYWRIGHT_BROWSERS_PATH 就只看它，否则按系统看默认目录
const cacheRoot = (env, platform) => env.PLAYWRIGHT_BROWSERS_PATH
  || (platform === "darwin" ? join(homedir(), "Library/Caches/ms-playwright") : join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "ms-playwright"));

/** 返回可执行文件路径：NIUMA_CHROME 优先，其次版本号最大的 chrome-headless-shell；找不到就报错，不退回正式版 Chrome。 */
export function headlessShellPath({ env = process.env, platform = process.platform } = {}) {
  if (env.NIUMA_CHROME) {
    if (existsSync(env.NIUMA_CHROME)) return env.NIUMA_CHROME;
    throw new Error(`NIUMA_CHROME 指的文件不存在：${env.NIUMA_CHROME}`);
  }
  const root = cacheRoot(env, platform);
  const revision = (name) => Number(name.split("-")[1]);
  const builds = existsSync(root) ? readdirSync(root).filter((n) => /^chromium_headless_shell-\d+$/.test(n)).sort((a, b) => revision(b) - revision(a)) : [];
  for (const build of builds) {
    for (const sub of readdirSync(join(root, build))) {
      const bin = join(root, build, sub, "chrome-headless-shell");
      if (existsSync(bin)) return bin;
    }
  }
  throw new Error(`找不到 chrome-headless-shell（看过 ${root}）。先运行 ${INSTALL}，或用 NIUMA_CHROME 指定路径`);
}
