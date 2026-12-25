# 当前状态

当前阶段目标：按「个人业务工作台」的新定位，先把十项业务 Skill 并行做出来并验证，再回放 2026-12、2026-11 两个月，最后才接进工作台；本阶段不大规模重构界面。（本人 2026-12-23 12:13 定，见 [DECIDED](docs/DECIDED.md) 和 [产品定义与开发路径](docs/design/2026-12-23-个人业务工作台-产品定义与开发路径.md)；同日第二轮定的「先把 skill 全部搭出来」沿用，范围定为十项。）

上一阶段目标：「项目」板块重构第一批（门 A～D）：把企微侧边栏、中台数据看板两个项目收进牛马之家的项目状态中心，按 [规划](docs/项目板块重构-行动规划-2026-11-29.md) §7 逐门验收。（常浩 2026-11-29「审核通过后开始进行开发」，规划 2026-11-30 第 12 轮评审通过。）原阶段目标「月度用户策略批 1」（#24、#32）顺延。

更新：2026-12-23。工作区 main；进入顺序见 [HANDOFF.md](HANDOFF.md)，第一次接手先看 [GLOSSARY.md](GLOSSARY.md)。

## 截图和冒烟脚本不再启动正式版 Chrome，改用 chrome-headless-shell（2026-12-25，Claude，常浩「把 niuma-home 那 4 个脚本也改了」；已提交、合并状态见 PR、无需发布）

- 时间：开工 `2026-12-25 15:25`（`date '+%F %H:%M'` 记录）。★ 来由：后台用正式版 Chrome 截图，会让用户点 Chrome 时弹「已不能再打开」，本仓库 4 个脚本是同样写法（#138）。
- 改了哪些文件：`scripts/headless-shell.mjs`（新：找 `chrome-headless-shell`，`NIUMA_CHROME` 可覆盖，找不到就报错）；`scripts/smoke-pages.mjs`、`scripts/make-extension-icons.mjs`、`docs/handoff/T11-UI/tools/shot.mjs`、`docs/handoff/T12/tools/shot.mjs`（改用它）；`tests/headless-shell.test.mjs`（新：查找规则，外加仓库脚本不写死正式版 Chrome）；`AGENTS.md`、`scripts/verify-release.sh`（各改一句说明）；`docs/LESSONS.md`（L-27）。
- 测试：`npm test` 原样结果 `ℹ pass 1048` / `ℹ fail 0`（改前 1044 条）。★
- 验证：4 个脚本各实跑一次，期间系统日志里 Google Chrome 的启动登记为 0；冒烟 25 项 0 项有问题（隔离服务、临时数据目录、假 lark-cli）；重新生成的 4 张插件图标和现有文件逐像素一致，图标文件没有改动。
- 截图：`~/Library/Application Support/NiumaHome/evidence/138-headless-shell-20261225/`（不入库）。
- 发布与回读：未发布（不需要，没有改运行代码）。
- 主线和唯一下一步没有变，见下面「定位升级为「个人业务工作台」」一节。
- 遗留问题、范围外发现：冒烟脚本用合成事件按 Esc，关不掉 ⌘K 面板，「自言自语抽屉」那张截图里面板一直盖在上面（2026-12-12 的截图也这样），这次没改。
- 本轮新坑：L-27。★

## 文档指路检查改用 agent-kit 共用的一份，删掉自己写的（2026-12-25，Claude，常浩点开任务卡派的；已提交、合并状态见 PR、无需发布）

- 时间：开工 `2026-12-25 00:33`（`date '+%F %H:%M'` 记录）。★ 来由：瘦身时三个仓库各写了一份「文档指到的文件和小节要在」，agent-kit#333 收成共用规则检查 `docrefs`，这里删掉重复的（#136）。
- 改了哪些文件：`tests/agents-doc.test.mjs`（删两条测试和对应样本，仓库外按标题引用的四节单独成一条，代码地图、AI 清单、建表和飞书身份、边界句没动）；`scripts/hooks.json`（说明里「只开两条」改成三条）。
- 以后去哪看：文档指到的文件或小节没了，推送前的规则检查会报「文件:行  引用：没有 xx」。看全部：`node ~/Documents/ChatGPT/个人/work/agent-kit/git-hooks/doc-refs.mjs .`。
- 测试：`npm test` 原样结果 `ℹ pass 1044` / `ℹ fail 0`（改前 1045 条）。★
- 验证：用本机已装的 agent-kit 推送前钩子，在临时克隆里把一份文档、一个小节改名后真推一次，被拦下并列出位置。独立审查的结论写在 PR 里。
- 截图：无（没有界面改动）。
- 发布与回读：未发布（不需要，没有改运行代码）。
- 主线和唯一下一步没有变，见下面「定位升级为「个人业务工作台」」一节。
- 遗留问题、范围外发现：CI 不跑共用规则检查，文档指路现在只在推送前查，写在 PR 里。
- 本轮新坑：无。★

## AGENTS.md 从 17,662 字节精简到 7,073，AI 明细搬进 docs/AI接入.md（2026-12-24，Claude，常浩点开任务卡派的；PR #135 已合并 `80cfedf`、无需发布）

- 时间：开工 `2026-12-24 22:19`（`date '+%F %H:%M'` 记录）。★ 来由：agent-kit#326 盘点后，常浩点开任务卡，要把 AGENTS.md 逐条分类精简（#134）。
- 改了哪些文件：`AGENTS.md`（只留机器查不了的；「分工」五条一字没动）；`docs/AI接入.md`（新增，原「AI 接入」一节的明细）；`GLOSSARY.md`（补 8 行，顶替删掉的目录树；`fixtures/` 里用户给的真实价格和演示价分开写了）；`tests/agents-doc.test.mjs`（新增 7 条检查）；`docs/API.md`、`server/ai-executor.mjs`（第 1 行注释）、`scripts/check-style.mjs`（报错文案）、`tests/handoff-format.test.mjs`（注释）里的指路改准；`scripts/import-feishu.mjs`（开头写明已执行过、没有预览）；`scripts/hooks.json`（AGENTS.md 上限 7,700 字节）。页面、接口、数据、授权都没动。
- 以后去哪找：AI 功能和工具的明细看 `docs/AI接入.md`；目录、页面和路由文件看 `GLOSSARY.md` 第二节。名字和代码对不上，测试会红；每个功能读什么、写到哪要自己核对。换飞书身份时，设置页显示的 App ID 没跟着换也会红。
- 测试：`npm test` 原样结果 `ℹ pass 1045` / `ℹ fail 0`（推送前钩子和 CI 都跑过）。★
- 验证：独立 Claude 只读审了一轮，结论通过（受审版本 `7dc3b83`，P0/P1 为 0）；它提的 P2/P3 补改在 `f620d59`，没有再送审，逐条写在 PR #135。
- 截图：无（没有界面改动）。
- 发布与回读：未发布（不需要，运行代码只改了一行注释）。主目录拉齐后核对常驻服务：`bash scripts/verify-release.sh` 输出「回读通过：nm-20261212-142246-c1c3910」，服务进程没换；`bash scripts/health-check.sh` 退出码 0，巡检记录「2026-12-24 22:52  通过」。
- 主线和唯一下一步没有变，见下一节。
- 遗留问题、范围外发现：无。
- 本轮新坑：无。★

## 定位升级为「个人业务工作台」，Skill 并行开发开工准备（2026-12-23，Claude，本人「直接执行 00.md 中的工作」，登记方式本人回「一起提交」；只改文档，产品定义经 PR #133 合并，本节与登记直接提交 main；无需发布）

- 时间：开工 `2026-12-23 12:13`。★ 来由：本人与 ChatGPT 重梳了定位和开发路径并认可，要求总控会话完成同频、开发路径落档和 Skill 并行开发的开工准备。
- 定了什么：[DECIDED](docs/DECIDED.md) 2026-12-23 新增 7 行（定位升级、四个产品边界、六个入口、五种状态、施工顺序、回放月份、项目线 Skill 分工）；同日上午第二轮的 4 行（产品卡、用户背景只认企微语料、先搭 skill、产品卡结构）是上一个会话写了没提交的，本人同意后这次一起提交。两处旧行的备注补了「已被取代」。
- 改了哪些文件：`docs/design/2026-12-23-个人业务工作台-产品定义与开发路径.md`、`docs/design/2026-12-23-个人业务工作台-登记增量建议.md`（#132、PR #133，已合并 `0eed959`）；`docs/DECIDED.md`（加 4 行 + 7 行，两行备注补取代说明）；`CURRENT.md`（本节、阶段目标、主线、唯一下一步；上一节的主线并到本节）。代码、导航、数据、授权都没动。
- 只在本机、不入库的：协作目录 `~/Sandbox/niuma-skill-wave1/`（指令包、分工表、交接格式、校验脚本、合成样本、验收规则、开工信号 `shared/READY.md`）；指令包压缩包和三链检查输出另存 `~/Library/Application Support/NiumaHome/evidence/skill-wave1-20261223/`。
- 测试：`node --test tests/handoff-format.test.mjs tests/style-rules.test.mjs` 原样结果 `ℹ pass 5` / `ℹ fail 0`；`npm run check:style` 输出「样式检查通过」。PR #133 推送前全量 `npm test` 原样结果 `ℹ pass 1038` / `ℹ fail 0`；本次提交的全量 `npm test` 由推送钩子跑，推上去就是过了。★
- 验证：`node ~/Sandbox/niuma-skill-wave1/control/chain-check/run.mjs` 原样结果「符合 36，不符 0」，其中 12 项是故意把样本改错看校验拦不拦得住。只证明合成样本能按格式交接，不代表任何 Skill 已开发或通过。独立审查两轮（Claude Fable 5.2 medium 子 agent，只读）：仓库文档复审通过（受审版本 `7ef3213`）；协作目录复审后又改的 4 处没有再送审。
- 截图：无（没有界面改动）。
- 发布与回读：未发布（不需要）。
- 遗留问题：① 十项 Skill 都还没开始做。② 真实回放缺料，见主线。③ 接入时要补的缺口见产品定义一页第二部分第 3 条。④ 上一节遗留的三项（产品卡 5 处公司文档互相打架、11 月 12–30 日价格与三个产品 12 月折扣缺失及双 11 两条规则不一致、`docs/策略规则/10-报告内容规格.md` 待改）没有变化。
- 本轮新坑：无。★

**主线：十项业务 Skill 并行开发｜完成 1/5**（2026-12-23 12:13 按本人新决定重排；协作目录 `~/Sandbox/niuma-skill-wave1/`，开工信号 `shared/READY.md`）

- ✅ 同频与开工准备：产品定义落档（#132、PR #133 → `0eed959`）、分工表、交接格式、合成样本、开工信号；三条模拟链交接检查符合 36 项、不符 0 项
- ▶ 十项能力并行研发：S01–S10 由总控会话代开（本人 2026-12-23 交办）；S01 接旧思路稿，S02 续接 my-skills#81，其余新做；各会话交接写在协作目录 `results/Sxx/HANDOFF.md`
- ⏳ 链路回放与独立验收：先 2026-12 再 2026-11；第一批有完整成果后开 S11
- ⏳ 正式接入：本轮只出接入清单
- ⏳ 真实使用跟踪：本轮只出观察口径
- ❓ 产品卡：结构和读法本人已定；飞书「产品SKU标准档案」40 条仍全是「待核对」，等本人逐张核对（真实回放要用）
- ❓ 等本人定：企微原文能否进模型；思路稿要不要等审完再动手（没回之前：只用合成材料；不等审）
- 📌 背景卡取消后供给约束从哪来、带教方法文件进不进公开仓库：先按总控默认值（固定的读产品卡、当月临时的回放时问；先只放本机）
- 📌 真实回放缺料：11 月 12–30 日价格、三个产品 12 月折扣、双 11 两条规则不一致、成本口径、两个月的经营快照、实际投放结果；正式库的月度促销只录到 2026-10
- 📌 侧栏收成六个入口、营销战役放哪等 6 条：出样稿时逐条问
- 📌 2026-12-22 Skill 清单里不在本批的项：挂起

**唯一下一步**：总控会话收 S01–S10 第一批交接（`~/Sandbox/niuma-skill-wave1/results/Sxx/HANDOFF.md`）并做集成核验。

## 定位改为「业务定案台」，月度业务链的材料起草好、和 skill 开发对接（2026-12-23，Claude，本人看过候选方案后回「按推荐，对接。拿12月份和11月份做测试就可以了，不用看1月份」；只改文档，直接提交 main；无需发布）

- 时间：开工 `2026-12-23 06:53`（第一次取使用统计的时刻）。★ 来由：本人 2026-12-22 确认了 Skill 清单，策略、营销、项目管理三类 skill 的成品都要放进牛马之家，要求据此重做定位和功能结构。
- 定了什么：[DECIDED](docs/DECIDED.md) 2026-12-23 的 9 行。没定的两组：侧栏收成 6 个入口、营销战役放哪等 6 条，等链条跑通后逐条问；带教迁移等 4 条说法归并，改文档前再给本人看。
- 改了哪些文件：`docs/DECIDED.md`（加 9 行，旧行没动）；`docs/个人工作台-总体定位与需求总览.md`（开头加指向，原文没动）；`CURRENT.md`（本节、阶段目标、旧的「唯一下一步」标明已做完）。
- 只在本机、不入库的：方案全文、Skill 清单、测试备料在 `~/Library/Application Support/NiumaHome/evidence/定位重梳-20261223/`；能力卡、背景卡和当月活动的草稿在 `~/Library/Application Support/NiumaHome/inputs/`（新建目录，权限 0700）。
- 测试：`node --test tests/handoff-format.test.mjs tests/style-rules.test.mjs` 原样结果 `ℹ pass 5` / `ℹ fail 0`；`npm run check:style` 输出「样式检查通过」。全量 `npm test` 由推送钩子跑，推上去就是过了。★
- 验证：`node evidence/定位重梳-20261223/测试备料/verify.mjs` 全部通过：能力卡 7 个 SKU 各 5 项都能被策略 skill（my-skills#81 分支）的解析代码读到；两个月的背景卡过了工作台的保存校验（只在临时库预览）；当月活动用促销页的解析器跑，没有未识别的行。`rehearse.mjs` 在正式库的临时副本里把录入走了一遍：两个月的输入都从「研究假设版」升到「可执行策略版」，结果存在同目录 `录入演练结果.txt`。另派独立 Claude 只读复查两份草稿，提了 21 条，逐条对原文核过：19 条改了或标成待定，2 条查实有出处没改。没有写正式数据，没有写飞书。
- 截图：无（没有界面改动）。
- 发布与回读：未发布（不需要）。
- 遗留问题：① 能力卡有 5 处公司文档互相打架，已在卡上标「待定」，AI 不会读到。② 11 月 12 日到 30 日的价格、安心学Max 等三个产品 12 月的折扣没查到；双 11 活动有两条规则，工作台里录的和公司文档写得不一样，草稿里已列出。③ `docs/策略规则/10-报告内容规格.md` 第 439 行还写着能力卡进仓库，等改规则时一起改；主目录里未跟踪的旧空模板 `docs/策略输入/产品能力卡.md` 没动，不要再填它。
- 本轮新坑：L-26（清洗飞书文档时丢了删除线）。★

（这一节原来的主线「先搭齐 skill，再跑月度业务链」和唯一下一步，已并进最上面一节的主线；其中「产品卡 40 条待本人逐张核对」「侧栏收成 6 个入口等 6 条逐条问」「背景卡与当月活动草稿不再需要确认、正式库月度促销只录到 2026-10」三项原样带了过去。）

## 落实两条每周提案：STYLE-GUIDE 北京时间函数约定、check-style 加 shell 变量规则（2026-11-21 做、2026-12-22 变基，Claude（Hermes 派单 D20261121-3），常浩 11-19 日报第 4 件回「按推荐」；PR #94 待审查与合并；未发布，无需发布）

- 时间：开工 `2026-11-21 12:55`（派单到达时间，补记）；变基 `2026-12-22 14:59`（`date` 记录）。★ 来由：常浩采纳 W2026-10-23-12、W2026-10-30-2，派 Claude 照提案改并开 PR（#93）。
- 改了哪些文件：`docs/STYLE-GUIDE.md`（§7 北京时间那条末尾补 `mentorReplyTime`、`briefSyncTime` 的约定，不合并代码）；`scripts/check-style.mjs`（RULES 加 `shellvar`，扫描范围加 `scripts/*.sh`）；`tests/style-rules.test.mjs`（shellvar 正反样本）；`docs/LESSONS.md`（新增 L-25 bash 3.2 变量名坑，即前置提案 W2026-10-30-1 的内容；原写 L-24，变基时主干已占用，顺延）；`scripts/verify-release.sh`、`scripts/build-mac-app.sh`、`scripts/move-data-dir.sh`（8 行 `$NAME` 后紧跟中文或全角标点的改成 `${NAME}`）；`AGENTS.md`（check-style 说明加「shell 变量写法」）。
- 测试：变基后只跑相关文件：`node --test tests/style-rules.test.mjs tests/handoff-format.test.mjs` 原样结果 `ℹ pass 5` / `ℹ fail 0`；`node scripts/check-style.mjs` 输出「样式检查通过」；5 个 `scripts/*.sh` 都过 `bash -n`；`LANG=zh_CN.UTF-8 /bin/bash -uc` 复测：旧写法报 `NAME�: unbound variable` 退出 127，新写法正常退出 0。全量由推送钩子和 CI 跑，结果写在 PR 正文。★
- 验证：只改文档、检查脚本和 shell 输出文字，没有起服务；11-21 那次的完整测试日志在 `~/Library/Application Support/NiumaHome/evidence/weekly-proposals-20261121/npm-test.log`（变基前的版本，不代表现在）。
- 截图：无（无界面改动）。
- 发布与回读：未发布（不需要；合并后脚本随下次发布生效）。
- 与授权不一致之处、遗留问题、范围外发现：W2026-10-30-1 11-07 已采纳但一直没落地，本单补进 LESSONS 供 shellvar 规则引用；提案只列了 4 处，实际多出 move-data-dir.sh 4 行，一起改了。`scripts/hooks/` 下没有 `.sh` 文件，未纳入扫描。
- 本轮新坑：L-25。★

## 用量与性能体检 → 首页待办提速、页面打开计数、项目页标数据日期、暂停内部原声自动拉取（2026-12-12，Claude，常浩回「都按推荐」；PR #129 已合并 `c1c3910`；已发布 nm-20261212-142246-c1c3910 回读通过）

- 时间：开工 `2026-12-12 12:47`（worktree 建立时间）。★ 来由：常浩要求从第一性原理审视系统、先出有证据的方案不改代码；只读体检发现真实使用面很窄（40 天飞书调用日志：首页和自言自语 29 天有人开，业务 / 知识库 / 日报等页的读取都和发布冒烟同一小时出现）、首页待办冷读 8.1 秒、内部原声 547MB 没有读者；他回「都按推荐」。
- 改了哪些文件：`server/projects.mjs`、`server/timeline.mjs`（单次 stale 读法：快照单独放、不进共享缓存；进行中读取、失败原因按来源身份各记一份；state()）；`server/home-todo.mjs`、`server/routes/workspace.mjs`、`server/routes/user.mjs`（home/todo 返回 `{ items, refreshing, fetchedAt, refreshError }`）；`src/modules/home/HomePage.jsx`（卡片改 useFreshApi，标「正在更新 / 更新失败 · 显示 MM-DD HH:mm 的数据」）、`src/modules/statusbar/StatusBar.jsx`、`src/api.js`（useFreshApi 可不传路径；读接口带 `x-niuma-page`）；`server/page-views.mjs`、`server/index.mjs`、`scripts/page-usage.mjs`（页面打开计数与汇总）；`server/pm-store.mjs`、`src/modules/pm/*`（lastSyncAt、「飞书同步 11.30」）；`docs/API.md`、`docs/OPERATIONS.md`「页面打开计数」、`docs/LESSONS.md` L-24；测试 `tests/home-todo-stale.test.mjs`、`tests/page-views.test.mjs` 新增。
- 测试：`npm test` 原样结果 `ℹ pass 1038` / `ℹ fail 0`（`b796dc0`）；`npm run check:style` 通过；`npm run smoke` 25 项 0 问题；`node scripts/ui-baseline.mjs compare` 和基线一致；合并后主干检查 success。★
- 验证：正式库拷贝（隔离端口 5297～5299，关掉自动拉取）冷启动 home/todo 0.049 秒、约 6 秒后后台刷新完与现读逐条一致；去掉 lark-cli 时显示「更新失败 · 显示 12-10 18:54 的数据」、列表保留；状态栏在用户页随后台刷新重读 5 次后停；1440、1280 两个宽度。审查：ChatGPT 审查链 r1a268a931e50c 4 轮通过（返修 P1×3、P2×4，见 PR）；两处原有测试改动 Codex 复核通过。
- 截图：`~/Library/Application Support/NiumaHome/evidence/首页待办提速-20261212/`（before / after 冒烟、返修提示两张、并发试验调用记录）；正式环境冒烟 `evidence/smoke-nm-20261212-142246-c1c3910/`。
- 发布与回读：已交合并执行器合并 `c1c3910`；发布 `nm-20261212-142246-c1c3910`，自动回读 7 项通过、基线一致。线上：服务刚重启时 home/todo 第 1 次 0.056 秒（refreshing:true），第 5 次（约 6 秒）refreshing:false、无错误；`logs/page-views.jsonl` 已写入（验证请求标 headless，不计入统计）；`#/pm` 显示「飞书同步 11.30 · 健康度：未定」。回滚：`bash scripts/release-app.sh --use nm-20261207-161306-2fd368a`（页面计数日志留在数据目录，旧代码不读）。
- 正式设置：`internal_voice_auto` 经接口「预览 → 确认」从 1 改成 0，回读库值 0、状态接口 auto:false；已拉的 106 万条消息不动，打开开关会补拉。
- 与授权不一致之处、遗留问题、范围外发现：① 体检时我推荐「顺手把时间线 16 张表改 4 路并发读」，实测 12 次失败 2 次、原因未查清，已撤回（L-24）。② 首页第一次打开看到的是上次读到的待办，约 6 秒内自动换新。③ 体检里提的「审查按风险分档」（改 agent-kit 规则）没做，等常浩另议。④ 下一步（本主线）：2026-12-26 前后跑 `WORKDESK_DATA_DIR="$HOME/Library/Application Support/NiumaHome/data" node scripts/page-usage.mjs` 出用量表，拿真实打开天数找常浩定模块去留。已登记 DECIDED.md（两行）。
- 本轮新坑：L-24。★

## #115、#118、#119 送审收口并合并（2026-12-07，Claude 主导、Codex 写返修，协调会话转达「开始收口」；已合并，常浩回「发布」后已发布 nm-20261207-161306-2fd368a 回读通过）

- 时间：开工 `2026-12-07 13:37`。★ 三个 PR 12-01 晚停在送审前，今天按《工程流程》收口：同步 main、送 ChatGPT 复审（审查链 r1a230526da702，契约 v0.4）、合并前补改审查留下的 P2/P3、交合并执行器。
- 合并结果：#115 → `b2d69e0`（Closes #114、#120）；#118 → `4b1c12f`（Closes #55）；#119 → `4095910`（Closes #69）。三个都是出口「通过」、未决 P0/P1 为 0；通过后的补改都是 P2/P3，逐条写在各 PR 正文「审查结论与补改未复审」。动过的原有测试由 Codex 另审通过（change-review）。
- 改了哪些文件：见三个 PR 的改动清单。补改要点：迁移预览描述词去掉单字词、允许紧贴绝对路径；内部原声会话列表缩容跨页也走重来、巡检不把补拉中的窗口算缺口、巡检日期显式按 UTC+8；接口登记册按方法加模板去重、加路由写法守卫。
- 测试：`npm test` 原样结果 `ℹ pass 1021` / `ℹ fail 0`（#119 合入最新 main 后）；三次合并后主干检查都是 success。
- 验证：主目录已拉齐到 `4095910`；每日巡检从主目录运行，拉齐即生效，正式数据上手动跑一次 `scripts/health-check.sh`：退出 0，内部原声四项（上一周未到检查日、上月 11-01 至 11-30 成功、无失败窗口、无卡住运行）都正常，每日备份文件 0600、目录 0700。
- 截图：无界面改动。
- 发布与回读：常浩回「发布」。发布前主目录全量 1021 过、单独回读旧版通过；发布 `nm-20261207-161306-2fd368a`，回读 7 项全过、基线一致，`NIUMA_SMOKE=1` 页面冒烟 25 项 0 问题（证据 `evidence/smoke-nm-20261207-161306-2fd368a`）。线上核对：营销方案 3 份都带版本号；正式数据目录 0700、两个库 0600。保留策略按规则清掉旧快照 `nm-20261121-092438-e805e4c` 和一份 11-10 发布前备份。回滚：`bash scripts/release-app.sh --use nm-20261130-204430-fec3a53`。未验：拉取统计里的 listsUnstable 要等发布后第一次自动拉取才出现（不手动触发真实拉取）。
- 与授权不一致之处、遗留问题、范围外发现：Codex 在 #119 补改时擅自往 CURRENT.md 写交接，未采纳。审查链运行记录（agent-kit 协同/runs.jsonl）未记。
- 本轮新坑：无。

**现在停在哪（2026-11-30）**
- **改成先出页面（规划 v14，2026-11-30 晚，Claude）**：常浩回「改，先出页面」。A3 #111 按第 4 轮通过的回信交合并执行器合并 `67619ea`；A5 #112 下午已合并 `7189a19`。门 B 入库 + 门 C 只读主页并成一步，PR #117 已合并发布，正式库已入库（常浩回「你替我点入库」）：`http://127.0.0.1:5280/#/pm` 两个项目的主页（阶段、接下来、待你决策、需求树或指标表、风险、已定决策、推进记录、每条「出处」）。下一步：常浩试用，按他看到的差异逐条修；门 D（切换入口）等他用过再开。#115（报告口径）已于 12-07 合并 `b2d69e0`。
- 门 A 进度（2026-11-30 晚，Claude）：A2 页面接口 #110 审查通过（审查链 r1a22aba4d6202，5 轮），已按策略合并 `07990dd`；剩余 NMP110-P3-03 转 #113（门 C 验收项）。A3 MCP 四个工具 #111（分支 `claude/106-pm-mcp`）第 1 轮 4 条已修 `7b03dbc`，已送复审、等回信。A5 迁移预览 #112（`claude/108-pm-migration`）审满一个周期（3 轮）未过，常浩回「都按推荐」授权续审、两条规则定为「对名严格同层级」「采用基础版叶子」；返修代码在 `e47366d`（全量 962 过），**还缺新行为的回归测试、没重新生成报告、没登记 DECIDED、没送审**。驿窗把 A3 的两次送审都接到了 A5 的审查链 r1a22b302f2c02 上（会话级接续），回信内容按 NMP111 / NMP112 两套台账分开。迁移预览与差异报告在 `~/Library/Application Support/NiumaHome/evidence/项目回填-20261130/`。
- 项目板块重构改按**简化版（规划 v13）**做：常浩 11-30 看了 v12 说「我总觉得有点比想象中的复杂」，交 Antigravity 做简化审核，Claude 核实后常浩回「按简化版改」。砍掉汇报核对器、统一发送入口、亚古兽两个过渡发送工具、一次性确认码与浏览器会话、按项目授权、交付物表、任务多对多、文档版本巡检、六来源迁移程序；门 A 从 5 张单减到 4 张（#107 已关闭）。门 A1 底座 PR #109 已按 v13 改完，修完前三轮审查问题（后两轮主要是「证据只支撑它对应的那个值」：证据挂接记下证明的值、对象级证据不算字段的、智能体不能引用已有证据，测试 937 全过）。第 4 轮复审必须修的问题清零、剩页面手工挂证据入口 2 条，常浩回「授权再审一轮」，已删掉该入口并补项目检查，新一轮复审进行中（审查链 `r1a22852913b01`）。
- 项目板块重构：行动规划 v12 经 12 轮 ChatGPT 思维评审通过（审查链 `r1a22765010000`，未决 P0 0 / P1 0），规划和决策记录随本次 PR 合并；常浩 2026-11-29 定了营销战役落点、飞书表权威、第四批暂不定、确认不加口令（已登记 DECIDED.md）。门 A 接着开工，门 A 只出迁移预览和差异报告，不入库，不动现有项目页和首页。

**之前（2026-11-22 晚）**
- 内部原声状态接口提速（#97）：常浩 11-22 回「改」「合并并发布」，PR #98（`efb6022`）加了会话库索引 `chat_messages(from_role)`、统计拆成走索引的小查询，已发布 `nm-20261122-215608-efb6022`，回读 7 项通过。正式 5280 实测：发布前 7.6～11.7 秒，发布后第 1 次 12.5 秒（冷缓存），之后 1.3～1.9 秒（机器负载约 100），返回数字不变。回滚：`bash scripts/release-app.sh --use nm-20261121-114904-e99f1f4`（索引留在库里，旧代码照常能用）。
- 数码世界收藏的默认读取路径改到它的应用目录 `~/Library/Application Support/PersonalAIWorkbench/data`（#95）：PR #96（`488ab53`）随上面这次发布一起上线；发布脚本按新默认值重写服务配置，`WORKDESK_DIGIWORLD_DIR` 仍是新路径，`GET /api/v3/refs/digiworld` 发布后回读 200。
- 策略页时间线异常的说明文字已改：常浩回「文案也改」，PR #91（#90，`e99f1f4`）把「参与主线需求推导」改成「参与日程和月度用户策略」（同类 2 处一并改），回「合并并发布」后已发布 `nm-20261121-114904-e99f1f4`，回读通过，正式页面上核对过。第三批整改到此全部完成。
- 导出那组需求接口也下线了：常浩 11-21 看过改动确认回「改」，PR #89（#88，`b5a494b`）删掉 4 条 `/api/v3/needs/:id/strategy/export*` 和 `server/needs.mjs`，回「合并并发布」后已发布 `nm-20261121-103831-b5a494b`，回读通过；需求的后端代码全部移除，`v3_needs` 等数据不动。
- 第三批整改做完：常浩 2026-11-21 经驿窗回「都按推荐」，PR #85（#84，下线需求推导与手写草稿两组接口，`75d8c5e`）、#86（#82，内部原声三张表拆到 `internal-voice.db`，`eeb75c4`）、#87（#83，正式数据目录迁出工作区，`e805e4c`）已合并。
- 2026-11-21 09:24 已发布 `nm-20261121-092438-e805e4c`，随后维护窗口拆库、搬目录，停服务约 55 秒。正式数据目录现在是 `~/Library/Application Support/NiumaHome/data/`（主库 4.3MB + `internal-voice.db` 348MB），回读 7 项、每日巡检、页面冒烟 24 项都通过。正式 5280 现在是 `nm-20261122-215608-efb6022`（见第一条）；数据目录沿用新位置。
- 原数据目录 `data.migrated-20261121/`（约 340MB）：常浩 2026-11-22 回「删旧数据目录」，已移到废纸篓（没清空废纸篓，清空前还能拖回来）；新目录跑了一天多，巡检、备份都正常。
- 仓库里不带环境变量 `npm start` 现在读写的是新建的开发库，不是正式数据；命令行脚本操作正式数据要显式带 `WORKDESK_DATA_DIR`（[OPERATIONS](docs/OPERATIONS.md)「数据目录」）。
- 阶段目标相关、仍开着的 issue：#24、#26、#31、#32（批 1）；#49、#55（内部原声）；#69（发布前请求新接口、公共指纹函数两条没做）。

**当时的下一步**（已做完，#103 于 2026-12-22 关闭；现在的下一步看最上面一节）：A5 补回归测试（引用类型不对、目标还没建、外部来源登记、同名文件归属、source 不是登记名）→ 重跑报告 → DECIDED 登记两条规则 → 等 A3 回信后送 A5 复审（extra 写常浩授权）；A3、A5 通过后交合并执行器合并、拉齐主目录、关 #103。

下面各节按时间倒序，是每一轮的交接原文。标题里的「待合并 / 未提交 / 未发布」是写那一节时的状态，现状以上面这段和 git 为准：PR #44、#58、#59、#63、#68 都已合并。2026-11-12 及更早的各节在 [docs/history/CURRENT-through-20261112.md](docs/history/CURRENT-through-20261112.md)。

## 项目板块先出页面：门 B 入库 + 门 C 只读主页（2026-11-30，Claude，常浩回「改，先出页面」「合并」「你替我点入库」；PR #117 已合并 `fec3a53`；已发布 nm-20261130-204430-fec3a53 回读通过；正式库已入库）

- 时间：开工 `2026-11-30 19:30`。来由：常浩问项目板块为什么还没上线、是否过度施工；评估后他选「改，先出页面」。
- 改了哪些文件：`server/pm-import.mjs`（新：入库，和预览试建共用 `importPart`；页面入库预览与确认）；`scripts/pm-migration-preview.mjs`（试建改调 `importPart`，产出逐字节不变）；`server/pm-store.mjs`（可嵌套事务、`addEvent`、`evidenceOf`、项目视图每条带 `assurance`）；`server/routes/pm.mjs`、`server/app-routes.mjs`（`/api/v3/pm/import`、`/import/confirm`、`/evidence`）；`src/modules/pm/PmPage.jsx`、`pm-view.js`、`src/styles/63-pm.css`、`src/App.jsx`（`#/pm` 页面，不进侧栏）；`scripts/smoke-pages.mjs`（冒烟加 `pm`）；`docs/API.md`、`GLOSSARY.md`、规划 v14、`docs/DECIDED.md`（新增一行）。
- 测试：`npm test` 原样结果 `ℹ pass 987` / `ℹ fail 0`（审查第 1 轮返修后）；`npm run check:style` 通过；`npm run smoke` 24 项 0 项有问题；`node scripts/ui-baseline.mjs compare` 和基线一致。迁移预览用存档的飞书读取重算，`迁移预览.json` 和原来逐字节一致。
- 验证：隔离端口 5294、临时数据目录，放进真实 `迁移预览.json`，在页面上「预览入库 → 确认入库」：（第 1 轮）企微侧边栏建 254 个对象、114 条事件，跳过 1 条（「今日待办」对上 2 条需求）；中台数据看板建 169 个对象、52 条事件；入库 118 毫秒。审查第 1 轮指出两处数据丢失（和飞书对上的条目补充证据没入库、已定的「基础版」叶子没实现），修后按存档的飞书读取重新生成预览到 `evidence/项目回填-20261130b/`，试入：侧边栏 265 个对象、146 条事件（含 32 条补充证据事件），补出 11 个基础版叶子；看板不变。看了 1440、1280 两个宽度，两个项目页签、需求树展开、指标表、推进记录三种看法、出处弹窗；控制台无报错。替身通过（隔离库）；正式库未入。
- 截图：`~/Library/Application Support/NiumaHome/evidence/项目状态中心上线-20261130/`（正式环境两个项目主页）。
- 发布与回读：审查链 r1a22c506c5f01 第 1 轮返修（2 条 P1 数据丢失：sameAs 补充证据、基础版叶子；2 条 P2），第 2 轮通过（受审 `9eedb6d`）。合并执行器当日 30 个名额已满，常浩经驿窗回「合并」，`gh pr merge --squash --match-head-commit` 合并 `fec3a53`。发布 `nm-20261130-204430-fec3a53`，自动回读 7 项通过。重算后的迁移预览（`evidence/项目回填-20261130b/迁移预览.json`，sha256 前缀 e167cce41c51cab3）拷到正式数据目录 `pm-import/`。常浩回「你替我点入库」后，Claude 在正式 `#/pm` 点「预览入库 → 确认入库」，页面回读两个项目。逐项回读：企微侧边栏 阶段 5、里程碑 21、需求 135（预览 136 跳过 1）、任务 32、决策 68、风险 3，事件 475（创建 265、回填 99、证据 32、同步 63、冲突 16），基础版叶子 11；中台数据看板 里程碑 7、指标 67、对账 67、决策 18、风险 9，事件 222（创建 169、回填 47、冲突 6）。截图 `evidence/项目状态中心上线-20261130/`。回滚：`bash scripts/release-app.sh --use <上一个快照>`（入库数据留在库里，旧页面不读这些表）。
- 遗留：门 C 原定的「和 11-27 进度卡等资料逐项交叉核对」改为常浩试用时按差异逐条修；`待你决策` 里 28 条（侧边栏）、10 条（看板）都是迁移进来的「待决策」，是否都还在等决定要常浩看；健康度没有来源，显示「未定」。
- 本轮新坑：无。

## 项目板块重构改按简化版（v13）、门 A1 底座按新范围返修（2026-11-30，Claude，常浩回「重送 #109」「按简化版改」；PR #109 待复审；无需发布）

- 时间：开工 `2026-11-30 08:55`（常浩回「重送 #109」，取会话记录时间）。★ 来由：#109 第 1 轮 ChatGPT 审查返修（P1 1 条、P2 8 条）；同时常浩问「为什么这么复杂」，要求 GPT 审完后交 Antigravity 再审一轮方案（原话「我总觉得有点比想象中的复杂」）。Antigravity（Gemini 4 Neon 高档）认为方案明显过重；Claude 核实后采纳 8 条、不采纳 2 条（指标三表合一、去掉 version），常浩 09:24 回「按简化版改」。
- 改了哪些文件：`docs/项目板块重构-行动规划-2026-11-29.md`（v12→v13：§3、§6.1～§6.6、§7～§12）、`docs/design/2026-11-29-项目板块重构-思维评审.md`（补「简化审核（v13）」一节）、`docs/DECIDED.md`（加一行、v12 确认码那行注明被取代）、`docs/API.md`（数据形状一节按 v13 重写）、`server/db.mjs`（删 4 张未合并的新表、改 3 处列）、`server/pm-model.mjs`、`server/pm-store.mjs`、`tests/pm-store.test.mjs`、本文件。issue：#103、#104 改正文，#106 改标题并留言，#105、#108 留言，#107 关闭（不做）。
- 测试：`npm test` 原样结果 `ℹ pass 937` / `ℹ fail 0` / `ℹ skipped 0`（第 4 轮返修后；CI 在 Linux 上另有 13 项只能在 macOS 跑的既有测试被跳过）；`npm run check:style` 通过。★
- 验证：替身通过（隔离数据目录的单元测试）；没有界面、没有接上页面和 MCP，正式库没碰。Antigravity 引用的两条现状做了核对：业务通知技能写明私发常浩、他说「发」才对外发；月度用户策略的确认接口（`server/routes/user.mjs`）没有额外防护，只靠不进智能体工具。
- 截图：无。
- 发布与回读：无需发布（#109 合并后也只多出几张空表，发布另等常浩同意）。
- 与授权不一致之处、遗留问题、范围外发现：① 第 1 轮送审时说明里先出现了规划 PR #102 的链接，驿窗把被审单子认成了 #102；重送时改成先写 #109。② #109 分支原来基于没包含规划合并的 main，本轮变基到 `beaba12` 之后（提交号 486f58a→6e2fb56，内容不变）。③ 发给 Antigravity 的方案里 §6.6 以后几节为篇幅做了压缩转述，原样材料和它的回复存 `~/Library/Application Support/NiumaHome/evidence/项目重构-方案简化审核-20261130/`。④ v13 没有再送 ChatGPT 思维评审（简化是常浩在取舍上的决定）。
- 本轮新坑：无。★

## 项目板块重构：行动规划评审通过（2026-11-30，Claude，常浩 11-29「审核通过后开始进行开发」、回「都按推荐」「授权再审一轮」×2；PR 待合并；无需发布）

- 时间：开工 `2026-11-29 23:49`（接手会话开始时间，取会话创建时间）。★ 来由：常浩要把「项目」板块重构成他个人负责项目的统一状态中心，先出行动规划送 GPT 原对话审，通过后开发。
- 改了哪些文件：`docs/项目板块重构-行动规划-2026-11-29.md`（v7→v12：§6.6 统一事实入口逐轮返修；§11 写入常浩已定三条）、`docs/design/2026-11-29-项目板块重构-思维评审.md`（第 7～12 次接力经过与最终决策，状态改已退出）、`docs/DECIDED.md`（新增 3 行）、`CURRENT.md`（阶段目标、现在停在哪、本节）。
- 测试：`npm test` 原样结果 `ℹ pass 923` / `ℹ fail 0`（每次推送前钩子跑的全量）。★
- 验证：只改文档，无界面。规划依赖的外部行为做了只读核对：亚古兽两个定时任务的配置与执行台账（`~/.hermes/profiles/agumon/cron/`）、`sidebar_reports.py` 的检查 / 渲染 / 发群代码、`workdesk-gate` 插件、Hermes `cron/execution_identity.py`；Hermes 自带的运行身份测试本机跑了 2 项，1 项通过、1 项因测试环境缺 ruamel 依赖没跑起来（不是行为失败），所以规划把「门 C 打开豁免开关前在真实定时运行里实测五项」写成硬条件。记录：`~/Library/Application Support/NiumaHome/evidence/项目重构-豁免身份-20261130/`。
- 截图：无。
- 发布与回读：无需发布。
- 与授权不一致之处、遗留问题、范围外发现：① 原对话一度被父会话的旧接力占着，接手后先结束了那次接力（h1a227f04a0000）再送审。② 第四批（云端模型处理公司群消息）仍待常浩定，第三批跑稳后再问。
- 本轮新坑：无。★

## 内部原声状态接口提速：统计走索引（2026-11-22，Claude，常浩回「改」「合并并发布」；PR #98 已合并 `efb6022`；已发布 nm-20261122-215608-efb6022 回读通过）

- 时间：开工 `2026-11-22 21:40`（只读排查从 21:3x 开始，改代码前没单独用 `date` 记，取证据目录首个文件时间）。★ 来由：状态接口 8～12 秒，期间同步 SQLite 让其他请求排队；只读排查查明是统计整表扫描 68 万行，和拆库无关（拆库前备份上同样 6.2 秒）。
- 改了哪些文件：`server/db.mjs`（`VOICE_SCHEMA` 加索引 `chat_messages_role`，只加不改）、`server/internal-voice.mjs`（统计拆成 5 个子查询 `STORED_SQL`，都走覆盖索引；去掉多余的 `?? 0`）、`tests/internal-voice.test.mjs`（新增 1 项：和原写法逐项对照、查询计划都走覆盖索引）。
- 测试：`npm test` 原样结果 `ℹ pass 923` / `ℹ fail 0`；`npm run check:style` 通过；CI 通过。★
- 验证：正式库副本上改前改后五项数字一致（替身）；发布后正式 5280 连测 5 次：12.5s（冷缓存）、1.76s、1.95s、1.33s、1.76s，第 1 次和第 5 次返回逐字节一致，数字和发布前相同；会话库里已有 `chat_messages_role` 索引；错误日志 0 字节。机器负载一直在 25～128 之间，负载低时会更快（副本上 sqlite3 命令行 0.2～0.3 秒）。
- 截图：无界面改动。
- 发布与回读：`nm-20261122-215608-efb6022`（同时带上 #96），回读 7 项通过；保留策略按常规清理了快照 `nm-20261120-104534-c8452f2` 和备份 `work-desk-20261107-231845-before-…db`。回滚：`bash scripts/release-app.sh --use nm-20261121-114904-e99f1f4`。证据：`~/Library/Application Support/NiumaHome/evidence/内部原声状态慢-20261122/`（README、timing.txt、改后实测.txt、改后分项实测.txt、发布后正式实测.txt、status-1～5.json）。
- 与授权不一致之处、遗留问题、范围外发现：① 主目录有别人的未跟踪文件，`release-app.sh` 要求工作区干净，改在本轮的干净 worktree（切到 `origin/main`）里发布，没动别人的文件。② 剩下的耗时主要是「会话数」COUNT(DISTINCT)，约 0.6 秒（副本），没再优化。③ 过渡期会话表还在主库时不建这个索引，统计照旧正确只是不变快；正式环境已拆库。
- 本轮新坑：无。★

## 旧数据目录移到废纸篓（2026-11-22，Claude，常浩回「删旧数据目录」；已提交；无需发布）

- 时间：开工 `2026-11-22 21:30`（`date '+%F %H:%M'` 记录）。★ 来由：#83 搬目录后旧目录 `data.migrated-20261121/` 改名留在仓库里，常浩 11-21 说先留着，今天说删。
- 改了哪些文件：`CURRENT.md`（本节，以及「现在停在哪」两行）。仓库里的 `data.migrated-20261121/` 用 `/usr/bin/trash` 移到废纸篓，没有 `rm`，也没清空废纸篓。
- 测试：未跑（只移动一个被 `.gitignore` 忽略的目录，没改代码）。★
- 验证：移动前确认服务配置 `WORKDESK_DATA_DIR` 指向 `~/Library/Application Support/NiumaHome/data`，正式服务（pid 16542）开着的库都在新目录，`lsof +D` 旧目录没有任何进程；脚本和 launchd 配置里没有引用旧目录；新主库 `quick_check` 为 ok，今天 08:42 每日巡检通过、每日备份已生成。移动后仓库里旧目录不在了，5280 首页 200，服务 pid 没变，错误日志 0 字节。
- 截图：无。
- 发布与回读：无需发布。
- 与授权不一致之处、遗留问题、范围外发现：废纸篓清空才真正释放约 340MB，这一步留给常浩；会话没有权限列出 `~/.Trash`，只能以 `trash` 命令返回 0、原位置已不存在为准。下面 11-21 那节「回退数据目录」的命令要用到这份旧目录，现在已不能用（新目录有每日备份和发布前备份）。
- 本轮新坑：无。★

## 数码世界收藏的默认读取路径改到应用目录（2026-11-22，Claude，数码世界会话派单，常浩 11-21 对搬迁回「按方案做」；PR #96 已合并 `488ab53`；未发布，服务配置已由数码世界搬迁时改好）

- 时间：开工 `2026-11-22 10:58`（取 issue #95 的创建时间）。★ 来由：数码世界数据目录迁出代码仓库（数码世界 `docs/DECIDED.md` 已登记，数码世界侧 PR digiworld#122）；`release-app.sh` 每次发布都用默认值重写服务配置，不改默认值的话搬迁后下次发布会指回旧路径，收藏导入报「读不到」。
- 改了哪些文件：`server/digiworld.mjs`（`digiworldDir()` 默认改为 `~/Library/Application Support/PersonalAIWorkbench/data`，环境变量照旧优先；新导出 `DEFAULT_DIGIWORLD_DIR`；注释和「读不到」报错改成写出实际读的路径）、`scripts/release-app.sh`（`DIGIWORLD_DIR` 默认同上，头部注释补这个变量）、`tests/v3-digiworld.test.mjs`（新增 2 项：`digiworldDir()` 默认与环境变量；在临时 HOME 里渲染发布脚本的服务配置模板，查默认值和环境变量）、`docs/OPERATIONS.md`（发布一节补「数码世界数据目录不沿用服务配置」）、`docs/tasks/V3-接口清单.md`、`GLOSSARY.md`（默认路径）。
- 测试：`npm test`（C locale）原样结果 `ℹ pass 919` / `ℹ fail 3`，3 项都是本机高负载（load 约 225）下的超时（`server-entry` 两项、`markdown-parser` 一项），单独重跑 `ℹ pass 7` / `ℹ fail 0`；`LANG=zh_CN.UTF-8` 下另有 `move-data-dir` 5 项失败，干净的 origin/main 同样失败，和本次无关（见 PR 范围外发现）；`tests/v3-digiworld.test.mjs` `ℹ pass 4` / `ℹ fail 0`；`npm run check:style` 通过。★
- 验证：发布脚本的默认值行和服务配置模板单独取出，在证据目录渲染两份（不设 / 设环境变量），`plutil -lint` 都是 OK，`WORKDESK_DIGIWORLD_DIR` 分别为新应用目录和给定值；真实 `~/Library/LaunchAgents/cn.niuma-home.server.plist` 没动（修改时间仍是 11-21 11:49）。证据：`~/Library/Application Support/NiumaHome/evidence/95-digiworld-dir-20261122/`。
- 截图：无界面改动。
- 发布与回读：未发布。#96 已合并（`488ab53`）；数码世界搬迁时，真实 plist 的 `WORKDESK_DIGIWORLD_DIR` 已改成 `~/Library/Application Support/PersonalAIWorkbench/data`，`GET /api/v3/refs/digiworld` 回读 200（11-22 晚上实测，2026-11-22 21:37 复核仍是 200）。下次发布时 `release-app.sh` 会按新的默认值重写 plist，值不变。
- 与授权不一致之处、遗留问题、范围外发现：「读不到」的报错原来写死 `digiworld/data/...`，改成显示实际读的路径（页面上能看到）。`docs/handoff/T10/发布回滚演练.md` 是历史记录，没改。
- 本轮新坑：无。★

## 策略页时间线异常的说明文字去掉「主线需求推导」（2026-11-21，Claude，常浩回「文案也改」「合并并发布」；PR #91 已合并；已发布 nm-20261121-114904-e99f1f4 回读通过）

- 时间：开工 `2026-11-21 11:30`（取 issue #90 的创建时间，开工时没单独用 `date` 记）。★ 来由：需求推导下线（#84、#88）后，这几句说明不再准确。
- 改了哪些文件：`src/modules/user/UserPage.jsx`（异常列表说明、裁定预览「影响」三种结果、裁定结果「不采用」、手填提示 B 格那句，以及一行注释；全部改成「日程和月度用户策略」，删掉「已采纳的相关需求会变成『待复核』」）、`server/timeline-rulings.mjs`（一行注释）。
- 测试：`npm test` 原样结果 `ℹ pass 919` / `ℹ fail 0`；`npm run check:style` 通过；界面基线对比 6 张一致（发布脚本切换前又比了一次，一致）；CI 通过。★
- 验证：合并前在隔离服务 5291 上看过（正式库只读副本，真实 lark-cli 只读读时间线，替身通过）。发布后在正式 5280 上 1440 宽打开「用户时间 → 异常」：列表说明显示「不作为确定日期进入日程和月度用户策略」，页面里没有「主线需求推导」「不参与推导」；第一条点「不采用 → 预览裁定」，「裁定」「影响」两行都是新文字，点「取消」关掉，正式库 `timeline-ruling` 记录仍是 0 条，错误日志为空。
- 截图：`~/Library/Application Support/NiumaHome/evidence/文案-20261121-时间线异常/`（隔离环境两张、正式 5280 一张，不入库）。
- 发布与回读：`nm-20261121-114904-e99f1f4`，回读 7 项通过。回滚：`bash scripts/release-app.sh --use nm-20261121-103831-b5a494b`。
- 与授权不一致之处、遗留问题、范围外发现：常浩点的是 3 处，搜同类又改了 2 处页面文字（「不采用：这一格不参与推导」「B 格仍不参与推导」），PR 里单列在「我顺手改的」。自言自语「已转主线需求」历史标签没动。
- 本轮新坑：无。★

## 下线单条需求策略导出飞书接口和 needs.mjs（2026-11-21，Claude，常浩看过改动确认回「改」、看过 PR 回「合并并发布」；PR #89 已合并；已发布 nm-20261121-103831-b5a494b 回读通过）

- 时间：开工 `2026-11-21 10:05`（取 issue #88 的创建时间，开工时没单独用 `date` 记）。★ 来由：审 PR #85 时发现保留导出那组只是把 `needs.mjs` 拖着，按全局规则第 15 节单独发改动确认（改 11-20 定的「保留导出」）。
- 改了哪些文件：`server/routes/user.mjs`（删 4 条路由）、`server/feishu-export.mjs`（删 `createStrategyExportService`）、删 `server/needs.mjs`、`server/storage-kinds.mjs`、`server/app-routes.mjs`（注释）；测试 7 个文件（删 5 个只测导出 / 需求服务的用例，裁定和推测日期两个用例改成直接核对日程，路由测试改成 12 条都回 501）；`GLOSSARY.md`、`docs/API.md`、`REQUIREMENTS.md`、`docs/tasks/V3-接口清单.md`。
- 测试：`npm test` 原样结果 `ℹ pass 919` / `ℹ fail 0`；`npm run check:style` 通过；`npm run build` 通过；CI 通过。★
- 验证：真实环境（正式 5280）：发布前后 8 个接口（内部原声状态、设置、交付月、月度策略 v2、方案、时间线、Brief、首页待办）逐字节一致；4 条导出接口发布后回 501；`v3_needs` 仍是 12 行；只读页面冒烟 24 项全过，错误日志为空。
- 截图：冒烟截图在证据目录 `smoke/`（不入库）；无界面改动。
- 发布与回读：`nm-20261121-103831-b5a494b`，回读 7 项通过。回滚：`bash scripts/release-app.sh --use nm-20261121-092438-e805e4c`。证据：`~/Library/Application Support/NiumaHome/evidence/发布-20261121-下线导出接口/`（发布日志、前后接口返回、`对照.txt`）。
- 与授权不一致之处、遗留问题、范围外发现：① 策略页时间线异常那块 3 处说明文字还写「参与主线需求推导」，改页面文案要常浩点头，没动。② 自言自语接口仍接受 `tag: "need"`、写 `selftalk-need` 记录，已没有代码读它；抽屉里「已转主线需求」标签照常显示。
- 本轮新坑：无。★

## 第三批整改收尾：合并三个 PR、发布、拆库、正式数据目录迁出工作区（2026-11-21，Claude，常浩 11-20 回「都按推荐」、11-21 经驿窗回「都按推荐」；PR #85、#86、#87 已合并；已发布 nm-20261121-092438-e805e4c 回读通过）

- 时间：开工 `2026-11-20 23:55`（接手会话启动时间，开工时没单独用 `date` 记）。★ 来由：上一会话做到一半因上下文到 50% 交接，常浩回「开始」启动本会话。
- 改了哪些文件：PR #87（#83）：`scripts/move-data-dir.sh`（新：默认只预览，`--confirm` 停服务、确认没有进程开着库、备份、复制、核对、切换、原目录改名）、`scripts/release-app.sh`（数据目录默认沿用当前服务配置）、`.gitignore`、`tests/move-data-dir.test.mjs`、`AGENTS.md`、`HANDOFF.md`、`docs/OPERATIONS.md`（新增「数据目录」「数据目录迁移」）、三个命令行脚本的头注释。PR #85 审查后没改代码；#86、#87 变基时解决了 `GLOSSARY.md`、`AGENTS.md` 各一处冲突（两边内容都保留）。
- 测试：各 PR 变基到最新 main 后重跑 `npm test`：#85 `ℹ pass 913` / `ℹ fail 0`；#86 `ℹ pass 917` / `ℹ fail 0`；#87 `ℹ pass 924` / `ℹ fail 0`；CI 各自通过。`npm run check:style` 通过。★
- 验证：① 迁移脚本先在正式数据的只读副本上演练（替身）；② 再装一次性 launchd 任务 `cn.niuma-home.rehearsal`（端口 5297、空数据）演练真实的停止、切换、启动、回读和回退命令，全部通过，演练完已卸载删除。③ 真实环境（正式 5280）：发布后内部原声状态与发布前逐字节一致；拆库 30 秒，三张表行数一致；搬目录 19 秒，29 个文件 355,427,593 字节、19 张表行数一致；服务进程开的是新目录的库；8 个接口里 6 个前后逐字节一致，带教接口差一天日志（「最近 30 天」窗口随重启从 10-22 移到 10-23），`/api/v3/kb` 本来就回 501（路径不对，前后相同）；每日巡检通过；只读页面冒烟第二次 24 项全过。
- 截图：冒烟截图在证据目录 `smoke-2/`（不入库）；无界面改动。
- 发布与回读：`nm-20261121-092438-e805e4c`，回读 7 项通过（切换到新数据目录后又回读一次，通过）。回滚代码：`bash scripts/release-app.sh --use nm-20261120-231427-1f378ef`。回退数据目录（会丢掉迁移之后的写入）：`mv data.migrated-20261121 data && WORKDESK_DATA_DIR="$PWD/data" bash scripts/release-app.sh --use nm-20261121-092438-e805e4c`；那份旧目录里的主库还没拆库，回退后服务按过渡期兼容继续用主库里的会话表。证据：`~/Library/Application Support/NiumaHome/evidence/维护窗口-20261121/`（README 说明每个文件）、`…/数据目录迁移-20261121-092613/`、`…/数据目录迁移-准备-20261120/`。
- 与授权不一致之处、遗留问题、范围外发现：① 第一次冒烟时 Codex 冷启动读模型 / 会话列表超过 60 秒，错误日志记了两条「Codex 请求超时」；和数据目录无关，原样存进证据目录后清空了正式错误日志（免得明早巡检误报），之后再请求是 38 秒、23 秒，没超时。Agent 页首次打开偏慢，没处理。② 第一次 launchd 演练用了中文目录名，`ps` 把非 ASCII 字符转义，`verify-release.sh` 第 1 项「运行中的进程是这份快照」对不上；正式快照路径是纯英文，不受影响，没改脚本。③ 今天的每日备份（08:38）是拆库前的大主库，明天起备份的是拆完的主库；会话库不做例行备份（常浩定）。④ `data.migrated-20261121/` 和导出那组接口的去留等常浩定。
- 本轮新坑：无。★

## 项目整体评估后的两批改动：价格判定、v3 兜底、路由装配与存储登记、词汇表、文档收口（2026-11-20，Claude，常浩看过评估后回「第一、二批都做」，看过 PR 后回「合并」；PR #76、#77、#78、#79 已合并；已发布 `nm-20261120-231427-1f378ef`，回读通过）

- 时间：开工 `2026-11-20 19:15`（会话创建时间）。来由：常浩要一份「新人接手的认知成本」评估和一份整体方案与完成度评估（后者由 Fable 5.2 High 子代理做），看完后选了前两批动手。
- 改了哪些文件：
  - PR #76（#72）：`server/routes/delivery.mjs`（价格环节不再看关联需求和破底线原因，交付月接口不再读需求列表）、`server/home-todo.mjs`（低于底线的待办去掉「需填原因」）、`docs/API.md`、两份测试。
  - PR #77（#73，从 #69 拆出）：`server/http.mjs` 新增 `unmatched`，删 `server/routes/v3.mjs`；`src/api.js` 删掉没人用的示例参数；OPERATIONS、AGENTS、LESSONS L-20 同步。
  - PR #78（#74）：新增 `server/app-routes.mjs`、`server/storage-kinds.mjs`、`server/routes/mentor.mjs`、`server/routes/kb.mjs`、`GLOSSARY.md` 和两份测试；`failure` / `readBody` / `respond` 收进 `server/http.mjs`。
  - 本 PR（#75）：CURRENT.md 顶部加「现在停在哪」和「唯一下一步」，2026-11-12 及更早的 73 节原样移到 `docs/history/CURRENT-through-20261112.md`；HANDOFF.md 只留长期有效的事实，原文存 `docs/history/HANDOFF-20261023.md`；根目录两份 10-15 的旧交接移到 `docs/history/`。
- 测试：各分支各跑 `npm test`，原样结果：#76 `ℹ pass 921` / `ℹ fail 0`；#77 `ℹ pass 920` / `ℹ fail 0`；#78 `ℹ pass 924` / `ℹ fail 0`；本 PR `ℹ pass 924` / `ℹ fail 0`。合并前 #77、#78 各变基到最新 main 后重跑：#77 `ℹ pass 921` / `ℹ fail 0`，#78 `ℹ pass 924` / `ℹ fail 0`，CI 也各自通过。`npm run check:style` 通过；#77 另跑 `npm run build` 通过。
- 验证：合并前只在隔离临时数据目录里跑自动测试；#78 重构前后各导出一次路由清单，197 条逐条一致。发布后在正式 5280 上验证（真实环境）：逐个请求 43 个接口，40 个 200、`/api/v3/agent/tools` 无凭据 401、没注册的 `/api/v3/no-such-route` 回 501、`/api/no-such-route` 回 404，都符合预期；用应用内浏览器打开首页、策略、价格档案、项目、带教、知识库、Agent、设置 8 页，控制台无报错，页面发出的 31 个接口请求全部 200，页面版本号 `1f378ef`。首页交付月和待办两个接口发布前后返回逐字节一致。**没验到的**：#76 的新口径（活动方案不看关联需求、低于底线不挡完成、待办文字去掉「需填原因」）在正式数据里触发不了，因为正式库现在没有生效中的本地价格方案、成本仍是演示口径；这三条只有替身通过。
- 截图：无（没有界面改动；#76 改了首页两处文字，没截图）。
- 发布与回读：`nm-20261120-231427-1f378ef`，`verify-release.sh` 7 项通过；发布前备份 `backups/work-desk-20261120-231458-before-nm-20261120-231427-1f378ef.db`。回滚命令见文件头。证据（发布日志、发布前后接口返回、状态码清单）：`~/Library/Application Support/NiumaHome/evidence/发布-20261120-评估整改/`。
- 与授权不一致之处、遗留问题、范围外发现：
  - 第一批里的「每日巡检加异机备份」没做：本机没有挂载 NAS 也没有第二块盘，项目里唯一已知的 NAS 路径是跨部门共享盘，业务库里有企微客户会话原文，不能放上去。等常浩定一个只有他能访问的位置。
  - #76 之外还有一处要常浩定：低于毛利底线的方案是否继续作为「紧急」待办长期挂在首页（现在除了改价或改成历史没有办法消掉）。
  - 评估里列出但没做的：后端十几处各写各的「预览 → 确认」收敛成一个实现、统一代码格式、文件改名、内部原声三张表拆库、正式数据目录迁出工作区、12 条没有页面入口的需求接口去留。
  - 规则冲突（按全局规则第 16 节报告，未处理）：项目 AGENTS.md「分工」写「范围外的问题记进交接，不顺手修」，全局 CLAUDE.md 第 3 节写可以直接修相关问题。
- 本轮新坑：无。

## ui-preflight 扫出的界面问题：修掉 3 处显示问题，工具栏折行与策略页表头按常浩选的处理（2026-11-20，Claude，常浩回「牛马修，你另起会话吧」，工具栏回「按推荐办」，表头回「改成『覆盖明细』」；PR #68 已合并 `481923b`（常浩回「合」，经 agent-hud 转达），未发布）

- 时间：开工 `2026-11-20 12:24`（取 worktree 里第一条命令的时间，开工时没单独用 `date` 记）。★ 来由：常浩 11-20 用新 skill `ui-preflight` 扫 main `c8452f2` 的 22 页，扫出 5 类问题，母会话派本会话修。
- 改了哪些文件：`src/styles/80-review-p1.css`（读取失败框 `.state-error` 允许换行，原因至少留 200px：窄卡里原因、按钮各占一行，不再一字一行）；`src/styles/20-home.css`（待我处理卡只在读取失败时放开固定高度，报错框按自身高度放全；有列表时仍跟同行 Codex 板块走）；`src/styles/42-settings.css`（AI 接入表「执行方」列 150→160px，「仅支持 ChatGPT 网页」一行放下）；`src/styles/51-strategy-v2.css`（「版本与留痕」表去掉单元格 96px 下限，1280 宽不再多出 9px 横向滚动）；`docs/LESSONS.md`（L-23）。第二轮（常浩回「按推荐办」）：`src/styles/85-kb-v3.css`（品牌页搜索框 `flex: 100 1 240px; max-width: 360px`，剩余宽度先给它：1280 收到约 320px、筛选条一行，1440 仍 360px）；`src/modules/voice/VoicePage.jsx`（筛选条加类名 `voice-filter`，只给排除用）；`docs/design/pages.json`（顶层 `preflight.ignore` 排除 `.voice-filter`、`.report-toolbar`：这两处允许换行）；`docs/DECIDED.md`（登记这一条）。第三轮（表头改动确认后）：`src/modules/user/StrategyV2.jsx`（第 6 列表头改「覆盖明细」、悬停显示全称；图例加一项口径）；`src/styles/51-strategy-v2.css`（图例这一项左边加一条分隔线）；`docs/DECIDED.md` 再登记一行。
- 测试：`npm test` 原样结果 `ℹ pass 915` / `ℹ fail 0`。★ `npm run check:style` 通过；`npm run build && node scripts/ui-baseline.mjs compare` 6 张「和基线一致」。
- 验证：worktree 起隔离服务 5297（正式库 `sqlite3 -readonly .backup` 的副本、假 lark-cli / codex / claude、断外网），ui-preflight 改前 6 页、改后全部 22 页 × 1280 / 1440 复扫；首页、设置、策略三页另在 WKWebView 探针里量过（报错框三块都在卡内、标签高 21px 一行、版本表 scrollWidth = clientWidth）。全部 22 页复扫剩下的不通过：策略页表头（待定，见下）、Voice / 品牌 / 日报工具栏折行（待定，见下）、设计 Brief 标题框差 2px（改前就有、不在本次清单）；没有因本轮改动新增的问题。
- 截图：`~/Library/Application Support/NiumaHome/evidence/ui-preflight-fix-20261120/`（`before/`、`after1/`、`after-all/` 三份 ui-preflight 报告与标注图，`wkwebview/` 六张，`npm-test.log`；不入库）。
- 发布与回读：未发布。
- 与授权不一致之处、遗留问题、范围外发现：① 策略页优先级表第 6 列表头折 3 行：属已定内容（`b25c138`），单独发了改动确认，常浩回「改成『覆盖明细』」（经 agent-hud 转达）后改；22 页复扫策略页两宽度全过，WKWebView 表头一行。同一列数据格（如「23 / 17 / 6 / 0」）在 1280 下也折 2 行，main 上就有、ui-preflight 不查数据格，没改，列给常浩。② 工具栏折行：常浩回「按推荐办」（经 agent-hud 插件转达），品牌页改为一行，Voice 与日报页允许换行并在 ui-preflight 里排除；第二轮复扫三页 × 两宽度全过，品牌页搜索框 Chromium 1280 / 1440 为 319 / 360px，WKWebView 为 309 / 360px，都是一行；npm test 915 / 0，基线一致。排除是整块排除，这两条工具栏里别的截断问题以后也查不到了。③ 待我处理卡在 Codex 板块也读取失败时（两张都只剩报错框）整行会比原来高约 40px；Codex 正常时板块 234px，报错态的待我处理约 209px，行高不变（Codex 正常状态隔离环境断网拍不到，是按高度推算的）。④ 首页 Agent 卡四个小字说明、设置页飞书链接的省略号（⚠️ 提示）是改前就有的，没动。
- 本轮新坑：L-23。★

## AI 接入写进设置、能切换（2026-11-20，Claude，全局规则 P-13；常浩回「按计划开工」、选设置栏 A 版「一张总表」、回「合并」「先挪开再发布」；PR #64 已合并 `c8452f2`，已发布 nm-20261120-104534-c8452f2 回读通过）

- 时间：开工 `2026-11-20 09:55`（取 worktree 建立时间，开工时没单独用 `date` 记）。★ 来由：常浩 11-07 定 P-13（11-20 补「备用执行方」，agent-kit#93），母会话派本会话给牛马之家补齐。
- 改了哪些文件：`server/ai-executor.mjs`（新：执行方、功能清单、对外开放、数据对象的唯一出处；Codex / Claude 两个本机 CLI 执行方；可用状态检查；调用日志 `logs/ai-calls.jsonl`；`GET /api/v3/ai-access` 的数据）；`server/ai-draft.mjs`（按设置选执行方，失败没设备用方就报错指向设置，设了只转交一次，返回留痕）；`server/mentor.mjs`、`server/selftalk.mjs`（传功能编号、存与返回留痕 `trace` / `digestTrace` / `feedbackTrace`）；`server/v3-settings.mjs`（设置键 `ai_default_executor`、`ai_features`）；`server/routes/workspace.mjs`（接口）；`src/modules/settings/AiAccessCard.jsx` + `SettingsPage.jsx` + `src/styles/42-settings.css`（设置栏 A 版）；`src/ui/components.jsx` 的 `AiTrace`、`ProjectsPage.jsx`（亚古兽回答下显示留痕、说明文字改成「调用一次 AI」）、`SelfTalk.jsx`（周汇总与预览显示留痕）；`scripts/ui-baseline-setup.mjs`（基线环境也把 `claude` 换成假命令）；`AGENTS.md`「AI 接入」一节按实际改写、`docs/API.md` 补「AI 接入」；两项测试的 selftalk 返回字段断言加 `digestTrace`；新测试 `tests/ai-access.test.mjs`。
- 测试：`npm test` 原样结果 `ℹ pass 915` / `ℹ fail 0`。★ `npm run check:style` 通过；`npm run smoke` 24 项 0 项有问题（证据 `evidence/smoke-20261120-0229`）；`node scripts/ui-baseline.mjs compare` 6 张「和基线一致」。
- 验证：worktree 里另起隔离服务 5291（临时数据目录；预览工具起的服务跑的是主工作区代码，所以用命令起），真实 Chrome 面板 1440 与 1280 两个宽度，截图自查两轮：① 设置页把默认执行方切到 Claude（预览→确认→回读一致），带教页点「亚古兽回答」，只读林瑶 10-28 那天的飞书日志，留痕显示「Claude · 本机 CLI · claude-fable-5-2」，设置页「最近一次产出」同步；② PATH 去掉 codex、默认改回 Codex、亚古兽回答备用方设 Claude，设置页标「Codex 未安装」，回答由 Claude 产出，留痕写「原定 Codex，未安装，已转交」；③ 自言自语周汇总行内编辑备用方的预览、确认、回读。都没有发送飞书评论、没有写正式数据。
- 截图：`~/Library/Application Support/NiumaHome/evidence/ai-access-20261120/`（9 张 + `ai-calls.jsonl` + README，不入库）。三版预览：https://claude.ai/artifact/RfE6TYFH9DUbz9tsHB7CAc
- 发布与回读：已发布 `nm-20261120-104534-c8452f2`，`release-app.sh` 基线对比与回读 7 项全过（日志 `evidence/ai-access-20261120/release.log`）。主工作区有别人 11-09 未提交的 `docs/策略规则/README.md` 一行改动和 19 个未跟踪文件，常浩同意后用带标记的 stash 暂存、发布、按 SHA 放回，前后状态、改动行、未跟踪文件哈希逐一比对一致后删掉 stash（`evidence/ai-access-20261120/release-park/`）。正式 5280 的 `GET /api/v3/ai-access?refresh=1`：Codex、Claude 都是「可用」（launchd 下 `claude auth status` 能读到登录），默认仍是 Codex、三个功能都没设备用方，行为与发布前相同；截图 `prod-settings-5280.jpg`。正式服务里没有实跑 Claude 产出（要改正式设置，未做）。上一份正式快照是 11-10 的 `nm-20261110-172402-6ec82cd`，所以这次同时上线了之后合进 main 的 #44、#54、#56、#57、#58、#59、#60、#61、#63（带代码的是 #58 服务入口与内部原声、#59 基线对比，其余是文档和人设）。回滚：`bash scripts/release-app.sh --use nm-20261110-172402-6ec82cd`。
- 与授权不一致之处、遗留问题、范围外发现：① 「带教草稿」在 `ef3fc94` 之后页面已没有入口，只剩接口，功能清单如实写「页面暂无入口」，没补入口。② Agent 页两种助手标「仅支持 Codex / ChatGPT 网页」，没加 Claude 助手（常浩同意另议）。③ 设置页没进基线截图（带检查时间和本机状态），已登记 DECIDED.md 说明原因。④ `codex.mjs` 注释写按 codex-cli 0.160.1 协议，本机已是 0.166.0，没动。⑤ AGENTS.md 旧「AI 接入」说「本身不调用模型」、「Claude、Codex 用量」「ChatGPT 网页桥算数据对象」与现状不符，已按实际改写。已登记 DECIDED.md。
- 本轮新坑：L-22（spawn 的工作目录不存在也报 ENOENT，被误判「未安装」）。★

## 05 覆盖率校准：补旧版差异 27 格的逐项原因（2026-11-20，Claude，#32，常浩清 PR 积压时回「按建议」：PR #44 补上逐项原因再合；已提交、PR #44 待合并，无需发布）

- 时间：开工 `2026-11-20 06:21`（取证据目录的创建时间，开工时没有单独用 `date` 记）。★ 来由：PR #44 的 Codex 审查（11-11）「修完再合」，05 第 6 节要求与旧版不一致的月份逐个查原因，原校准只给了 33/60、28/60 两个汇总数。
- 改了哪些文件：`docs/策略规则/05-需求生命周期.md`（第 6 节「校准结论」加「旧版差异逐项原因」表和一段说明，变更记录那行补一句）；`docs/策略规则/README.md`（延期事项那行注明已补齐）。只改规则文档，不改代码、阈值、窗口和默认矩阵。
- 测试：`npm test` 原样结果 `ℹ pass 905` / `ℹ fail 0`。★
- 验证：在证据目录另拷的数据副本上重算 60 格，覆盖率、档位、旧档、考试类比率与 11-09 保存的 `result.json` 全部一致；不一致 27 格、只算考试类一致 28 格，与原校准相同。文档里每类的格数和格子用脚本结果核对过。没有启动服务，没有碰 5280 和正式数据。
- 截图：无（无界面改动）。
- 发布与回读：未发布（只改文档，无需发布）。
- 与授权不一致之处、遗留问题、范围外发现：① 11 格与口径无关：默认矩阵把香港、澳洲、加拿大的「高」直接给主战场，旧版没有这样给；只记为观察，没有加进修订候选，要不要复核第 7 节默认矩阵等常浩定。② 原因 C 的 3 格是按旧版理由判断的，不是算出来的。③ 逐项表和脚本在本机 `~/Library/Application Support/NiumaHome/evidence/2026-11-20-pr44-diff27/`，不入库。④ #32 其余验收项、#24 能否验收不在本轮范围。
- 本轮新坑：无。★


## 亚古兽人设：思维内核用法段修改、规程补两条（2026-11-19，Claude，#62，常浩看过改动确认和两轮试跑后回「装」；PR 待合并，已装到亚古兽）

- 时间：开工 `2026-11-19 23:15`（`date` 记录）。★ 来由：常浩 12:27 说亚古兽分析项目纪要「本末倒置」；完整经过和试跑记录见 digital-twin#244 及其 CURRENT。
- 改了哪些文件：`docs/亚古兽/角色配置-V3/SOUL.md`「思维内核」用法段（去掉「模型在思考里用，不在回答里摆」，加「结果要在回答里看得到」五样和「先定主线，再取证」）；`HERMES.md` 第 2 节加「按能力缺口带教」、第 3 节加「先加载 `thinking-mainline`」。底线逐字未改。
- 顺带同步：源文件此前比安装副本旧，缺销售侧边栏内容（第 8 节一句、第 9 节，digital-twin 11-19 装的），这次一并补齐；现在两份源文件与 `~/.hermes/profiles/agumon/` 下的安装副本逐字一致。
- 测试：`npm test` 原样结果 `ℹ pass 844` / `ℹ fail 0`；第一次推送没跑测试，本节缺「开工」「本轮新坑」两行，CI 的交接骨架检查失败，补齐后重跑。
- 回滚：把 `~/Library/Application Support/DigitalTwin/evidence/agumon-thinking-install-20261119/` 里的 `SOUL.before.md`、`HERMES.before.md` 拷回，`hermes -p agumon curator restore business-analysis-coaching`，重启 `ai.hermes.gateway-agumon`。
- 遗留：常浩要在飞书发 `/new` 才用上新人设。
- 本轮新坑：无（只改文档也要跑 `npm test`，交接格式检查在里面；属已有规则 G-03）。

## 接入基线截图对比与已定内容登记表（2026-11-19，Claude，常浩批准的复盘提案 P3 一批，由主会话派出；分支 `claude/ui-baseline` 开 PR #59；常浩 11-19 确认基线：不入库、策略页先不进基线，登记表都对；未发布）

- 时间：开工 `2026-11-19 05:05`（`date '+%F %H:%M'` 记录）。★ 来由：月度复盘里「补数据时顺带把定稿版式改掉、再恢复」出现过三次；把起步骨架（my-skills `8a984b4`）的基线截图对比和 `docs/DECIDED.md` 接进来，并拍候选基线给常浩确认。
- 改了哪些文件：新增 `scripts/ui-baseline.mjs`、`scripts/ui-baseline.spec.mjs`（骨架原件，加了 setup / style / clock / ready 四个可选项、单像素阈值 0.02、减少动态效果、关 LCD 子像素文字）、`scripts/ui-baseline-setup.mjs`（隔离服务：临时数据、假 lark-cli 与 codex、端口 5296，给培养路径写固定演示进度）、`scripts/ui-baseline-preload.mjs`（只给隔离服务：固定服务端时间、断外网）、`docs/design/pages.json`（3 页 × 1280 / 1440，基线目录指本机，见下面 11-19 收尾）、`docs/design/baseline.css`（截图时藏状态栏和 Agent 页模型列表报错条）、`docs/DECIDED.md`（首批 18 行，待常浩确认）、`tests/ui-baseline.test.mjs`（骨架自测，CI 没有 Chromium 时跳过）、`tests/release-ui-baseline.test.mjs`（发布脚本里对比的位置）；改 `scripts/release-app.sh`（新快照建好后先比基线，不一致删快照、不切换）、`scripts/check-style.mjs`（`ALLOWED_DEPS` 加 `@playwright/test`，理由：只给基线截图用、不进页面代码）、`package.json` / `package-lock.json`（`@playwright/test` 1.64.0，对应本机已缓存的 Chromium 1248）、`AGENTS.md`（导航表加一行指向 `docs/DECIDED.md`）、`docs/OPERATIONS.md`「发布」（加基线对比一条，改正原来写反的「先备份再生成快照」顺序）、`docs/LESSONS.md`（L-21）。
- 测试：`npm test` 原样结果 `ℹ pass 843` / `ℹ fail 0`（`ℹ skipped 0`，本机有 Chromium，骨架自测真跑了）；`npm run check:style` 样式检查通过；基线对比见「验证」。★
- 验证：隔离端口 5296 + 临时数据目录，看了策略、促销打法、Agent、培养路径四页的 1280 / 1440；同一版本连比三次都过；用 `git archive` + `vite build` 模拟一份发布快照（不跑 release-app.sh、不碰 launchd），原样对比通过，把 `--panel` 改成米色后 8 张全部失败。日志在 `~/Library/Application Support/NiumaHome/evidence/ui-baseline/verify-20261119/final/`。
- 截图：基线图在本机 `~/Library/Application Support/NiumaHome/ui-baseline/`（6 张，不入库）；另存一份 1280 宽给主会话做确认页。
- 11-19 常浩确认后的收尾（主会话）：`scripts/ui-baseline.mjs` 加可选项 `baseline`（基线目录，不写默认 `docs/design/baseline/`，不能在 /tmp），`pages.json` 指到本机持久目录、去掉策略页；`.gitignore` 加 `docs/design/baseline/` 防误提交；`docs/DECIDED.md` 改为已确认并加 11-19 一行；`docs/OPERATIONS.md`「发布」、`release-app.sh` 注释写明基线位置；两份测试补断言（基线目录、/tmp 报错、策略页不在清单）。仓库内那份基线副本移走后，`npm run build && node scripts/ui-baseline.mjs compare` 从本机目录读，6 张一致。
- 发布与回读：未发布。
- 与授权不一致之处、遗留问题、范围外发现：① 基线 PNG 不入库（常浩 11-19 定，同 10-23 那条），放本机持久目录；换电脑或目录被清掉时发布前检查会因「缺基线」拦下，要在 main 上重拍。骨架（my-skills project-starter）还没有 `baseline` 这个可选项，要不要带回骨架另议。② 业务、知识库、时间线、首页依赖飞书或本机数据，隔离环境没有演示数据，没进基线清单。③ 没接 CI：基线是在 macOS 上拍、常浩在 macOS 上确认的，Ubuntu 的字体渲染不同，CI 里比必然失败；装 Chromium 每次还要多 1～2 分钟。
- 本轮新坑：L-21。★

## 安全审计 PR #58 刷新（2026-11-17，Codex，常浩授权变基、验证与推送；待合并）

- 时间：开工 `2026-11-17 18:00`。
- 改了哪些文件：本轮只新增本节交接；现有审计实现与 900 项测试逐项复核，无缺失回归需补写。
- 测试：`npm test` 原样 `ℹ tests 900` / `ℹ pass 900` / `ℹ fail 0`，退出 0；`npm run build` 退出 0。main 原声实现对照回归失败，完整原样日志位于 `~/Library/Application Support/NiumaHome/evidence/2026-11-17-refresh/`。
- 验证：最新 origin/main `0ad8449`，rebase 无需重放、无冲突；只用隔离数据库与合成上游。结论为可直接合并。
- 截图：无，未改界面。
- 发布与回读：本轮更新指定审计分支与 PR #58，目标运行环境尚未采用。
- 遗留问题：构建已有 >500 kB 警告；没有合并阻断项。
- 本轮新坑：无。
