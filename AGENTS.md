# work-desk 协作约定（Codex / Claude 必读）

个人工作台「牛马之家」，只有本人使用。进入顺序：[HANDOFF.md](HANDOFF.md) → 本文件 → [CURRENT.md](CURRENT.md)（当前状态与唯一下一步）。需求以 [REQUIREMENTS.md](REQUIREMENTS.md) 为准。所有面向用户的文字用简体中文。

本文件只留机器查不了的东西。动效、图标库、依赖、监听、表结构和飞书身份写在哪、接口与 AI 清单对不对得上，都由 `npm test` 查，以报错为准。

## 做什么事之前读哪份

| 要做的事 | 先读 |
|---|---|
| 第一次接手；找某个页面对应哪些文件；看不懂 `v3`、策略、Agent、Voice 这些词指什么 | [GLOSSARY.md](GLOSSARY.md) |
| 实现接口、改数据、接外部来源 | [docs/API.md](docs/API.md)；[OPERATIONS](docs/OPERATIONS.md)「接口占位机制」「写接口与接外部来源」 |
| 改界面、交互、文案，或判断某处算不算已定 | [docs/DECIDED.md](docs/DECIDED.md) 已定内容登记表；[docs/STYLE-GUIDE.md](docs/STYLE-GUIDE.md)；改完先 `npm run build`，再 `node scripts/ui-baseline.mjs compare` 和基线截图对比（发布脚本切换前自动跑） |
| 改 AI 功能，或开放给智能体的工具 | [docs/AI接入.md](docs/AI接入.md) |
| 排障、发布、改样式或脚本 | 先 `grep -n 关键词 docs/LESSONS.md` |
| 发布、回读、回滚、巡检、每周整理 | [OPERATIONS](docs/OPERATIONS.md) 对应节 |
| 写交接、验收别人的交接 | [docs/templates/handoff.md](docs/templates/handoff.md) 骨架；[OPERATIONS](docs/OPERATIONS.md)「交接写法」「报告与验收」 |
| 开分支、提 PR、合并 | `/Users/nat/Documents/ChatGPT/个人/work/agent-kit/工程流程.md` |

## 分工

- **以用户每轮明确授权的范围为准**。接手的一方（Claude 或 Codex）前后端都可以做，含接口、测试、发布和交接；授权外的预留功能不做。
- 改动现有视觉要先问用户，保留原有风格基调、配色与强调色；大的视觉调整先给方向或样稿再动手。只动用户点名的部分，改完对照改前截图逐项核对颜色与强调（[LESSONS](docs/LESSONS.md) L-01）。
- 用户提过的功能入口（如 Voice、自言自语）暂时没有落点时，推荐「补上查看位置 / 保持现状」，不把「下线」列为推荐（用户 2026-10-23）。
- 看到的相关问题、重复实现、死代码可以顺手修和整理，碰到已定内容先问。原来的「范围外的问题记进交接，不顺手修」常浩 2026-11-20 删掉了。
- 并行的会话各开独立 worktree，不在同一目录改代码。做不到时，测试记录写明「工作区含他人未提交改动」，提交用 `git commit -- <自己的文件>`，不带别人的改动，不动别人的未跟踪文件（[LESSONS](docs/LESSONS.md) L-07）。

## 运行

```sh
npm install && npm run build && npm start   # http://127.0.0.1:5280（开发目录直接起服务；正式环境见「发布」）
npm run dev                                 # 开发页 http://127.0.0.1:5281，/api 转给 5280
npm test                                    # 自动使用临时数据目录，不碰 data/
npm run smoke                               # 页面冒烟，先 npm run build；隔离服务加 chrome-headless-shell 只读打开全部路由
git config core.hooksPath scripts/hooks     # 装提交、推送前的必经检查（每个克隆、每台电脑各一次；不用 --no-verify 绕过）
```

隔离数据：`WORKDESK_DATA_DIR=$(mktemp -d) PORT=5290 npm start`，再 `WORKDESK_API_PORT=5290 npm run dev`。

正式数据不在仓库里（#83）：正式数据目录是 `~/Library/Application Support/NiumaHome/data/`，以服务配置里的 `WORKDESK_DATA_DIR` 为准；测试和开发验证不得写入。仓库里的 `data/` 只是开发用的本地库，不带环境变量直接 `npm start` 读写的是它。命令行脚本要操作正式数据时必须显式带 `WORKDESK_DATA_DIR`，写法见 [OPERATIONS](docs/OPERATIONS.md)「数据目录」。

## 规则

- 接口路径与数据形状以 [docs/API.md](docs/API.md) 为准；改接口时同步更新文档，并在交接里说明理由。
- 目录骨架不要改动：页面、路由、服务、存储各在哪，见 [GLOSSARY.md](GLOSSARY.md) 第二、三节。
- 表结构只在 `server/db.mjs` 里改；已有列不改名、不删。
- 视觉以 [docs/STYLE-GUIDE.md](docs/STYLE-GUIDE.md)（v2 位图风）为准：新样式先用已有变量和类。
- 所有写入真实数据的操作必须「先预览、后确认」。唯一例外：知识库快捷收藏（T12，只新建指向原文的快捷方式）用户 2026-10-18 确认点击即收藏，但仍须只写一次、不自动重试、写后回读、结果不明时锁住核对。
- 访问飞书一律用本机 `lark-cli`，默认亚古兽应用 `cli_a965c429ef785bd3`；只有自言自语（读常浩与猛鬼兽的私聊）和 Codex 重置推送留在猛鬼兽 `cli_a96f5f9ac63adcd4`（常浩 2026-11-02 定）。读写资源用 user 身份，带教评论可选 bot，推送用 bot；不回退其他机器人，不在代码里写 token。
- 只监听 127.0.0.1。
- 验证用的备份、日志等证据放 `~/Library/Application Support/NiumaHome/evidence/<目录名>/`，不要只留在 `/tmp`（会被系统清理）；私人数据库与完整日志不进仓库。

## Agent skills

- Issue tracker：需求、规格与任务用本仓库 GitHub Issues，见 `docs/agents/issue-tracker.md`。
- Triage labels：五个默认分流标签，见 `docs/agents/triage-labels.md`。
- Domain docs：single-context，根目录 `GLOSSARY.md` 与 `docs/adr/`（用到时再建），见 `docs/agents/domain.md`。

## AI 接入

- 要模型产出的功能走本机 CLI（Codex 或 Claude，默认 Codex），在「设置 → AI 接入」切换，没设备用方时失败不换家；Agent 页两个助手固定、不可切换。外部智能体经 workdesk MCP 只能读和提交待确认稿（如 `my-skills` 的 `monthly-user-strategy`），确认与拒绝只在页面。
- 功能清单、不可用时怎么办、留痕、对外开放、数据对象和安全目标，见 [docs/AI接入.md](docs/AI接入.md)。
- 改了 AI 功能，`server/ai-executor.mjs`（设置页和接口都读它）、`server/agent-tools.mjs` 和这份文档一起改：功能名、工具名和默认执行方对不上测试会红，读什么、写到哪要自己核对。

## 发布

- 正式环境是 launchd 常驻服务 `cn.niuma-home.server`（端口 5280）；只在用户同意后发布，在主工作区（`main`）执行 `bash scripts/release-app.sh`。发布流程、回读、回滚、每日巡检、每周整理见 [OPERATIONS](docs/OPERATIONS.md) 对应节。

## 交接格式

每轮完成后，在 CURRENT.md 顶部新增一节（旧节保留在下面，过长时归档到 `docs/history/`），骨架照抄 [docs/templates/handoff.md](docs/templates/handoff.md)（缺行测试会红；加没加这一节机器不查）；没做就写「未做」。
