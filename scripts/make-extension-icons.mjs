// 由 browser-extension/niuma-collect/icons/icon.svg 生成收藏插件图标 icon-16/32/48/128.png（manifest 的 icons 与 action.default_icon 引用）。
// 不加依赖：chrome-headless-shell 截出 512 透明底大图，再用 sips 缩到各尺寸。浏览器怎么找见 scripts/headless-shell.mjs。
// 要带 --enable-gpu：chrome-headless-shell 默认用软件渲染，边缘像素和完整版 Chrome 出的图有细微差别。
// 用法：node scripts/make-extension-icons.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { headlessShellPath } from "./headless-shell.mjs";

const DIR = resolve("browser-extension/niuma-collect/icons");
const chromePath = headlessShellPath();
const work = mkdtempSync(join(tmpdir(), "niuma-icon-"));
const big = join(work, "icon-512.png");
execFileSync(chromePath, ["--headless=new", "--enable-gpu", `--user-data-dir=${join(work, "profile")}`, "--no-first-run", "--hide-scrollbars",
  "--default-background-color=00000000", "--window-size=512,512", `--screenshot=${big}`, pathToFileURL(join(DIR, "icon.svg")).href], { stdio: "ignore" });
for (const size of [16, 32, 48, 128]) {
  execFileSync("sips", ["-z", String(size), String(size), big, "--out", join(DIR, `icon-${size}.png`)], { stdio: "ignore" });
}
rmSync(work, { recursive: true, force: true });
console.log(`已生成 ${DIR}/icon-16.png、icon-32.png、icon-48.png、icon-128.png`);
