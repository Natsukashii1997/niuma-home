# 接口约定

全部为 JSON；出错返回 `{ error: "中文说明", code?: "错误码" }` 与相应状态码；未实现返回 501 `{ error, task }`。
字段名用 camelCase；月份 `YYYY-MM`；业务线取值：大学辅导 / 国际课程 / 申诉服务（促销表只有大学辅导 / 国际课程；方案原文另有申诉服务：无固定 SKU，内容记为整月特殊活动，不进方案汇总，2026-10-19 起）。

## 请求来源要求（2026-10-23，全部 `/api/` 路由）

- Host 必须是本机（`127.0.0.1` / `localhost` / `[::1]`，可带端口）；浏览器带 `Origin` 时必须等于 `http://<Host>`（Vite 开发页代理保留页面 Host，5281 也能过）。不满足返回 `403 ORIGIN_REJECTED`。不带 `Origin` 的本机请求（curl、脚本）照旧放行。
- `chrome-extension://` 来源只能访问 `/api/v3/kb/collect*`，并仍须带配对码 `x-niuma-collect-code`（见「知识库 · 快捷收藏」）。
- 请求正文：写了 `content-type` 的必须是 `application/json`，否则 `415`（浏览器跨站简单请求带的 `text/plain` 会被拒）；不带 content-type 的（curl、脚本）按 JSON 解析；超过 2MB 返回 `413`。
- 处理失败：带状态码的预期拒绝原样返回；其余返回 `500 { error: "服务内部错误，详情见服务日志", code: "INTERNAL" }`，细节只进服务日志。

## 智能体接入（workdesk MCP，2026-11-02，第一期只读）

给亚古兽等智能体用的通用接口。智能体跑 `server/mcp-workdesk.mjs`（stdio MCP），它只做协议转换，授权和记录都在这里。

- 凭据：每个 agent 一个，请求头 `Authorization: Bearer wdk_…`；库里只存 sha256（`agent_access`）。签发 / 轮换 / 撤销：`node scripts/agent-token.mjs issue <agent> <工具,工具> [--write-env <.env>]`、`revoke <agent>`、`list`（`WORKDESK_DATA_DIR` 指向要改的数据目录）。再签发即作废旧凭据。凭据缺失或无效 `401 AGENT_UNAUTHORIZED`，不记调用。
- `GET /api/v3/agent/tools` → `{ agent, tools: [{ name, description, inputSchema }] }`，只列本 agent 被授权的工具。
- `POST /api/v3/agent/tools/:tool` 请求 `{ arguments, caller }` → `{ result }`。`caller` 是提问人，必须带非空 `userId`（如 `{ platform, chatType, userId }`），由 agent 一侧可信地填入（Hermes 由插件按飞书发送人覆盖写入），缺了 `400 CALLER_REQUIRED`；未授权 `403 TOOL_FORBIDDEN`；没有这个工具 `404 TOOL_UNKNOWN`；参数不对 `400`。凭据通过之后的每次调用（含被拒的）都记进 `agent_calls`（agent、工具、caller、状态码、错误、时间）。
- MCP 侧：调用参数里的 `_caller` 被取出作为 `caller` 上送；服务端拒绝时返回 `isError: true` 和中文原因。环境变量 `WORKDESK_AGENT_TOKEN`（必填）、`WORKDESK_URL`（默认 `http://127.0.0.1:5280`）。

| 工具 | 参数 | 返回 |
|---|---|---|
| `mentor_trainees` | 无 | `{ today, trainees: [{ name, role, log, logCount, latestLog, unanswered, path: { plan, start, end, day, days, pass, reviewer, lines: [{ name, stages: [{ id, title, from, to, status, late?, review?, passRule?, record }] }] } | null }] }` |
| `mentor_questions` | `name`，`since?`（YYYY-MM-DD） | `{ name, log, logs: [{ date, title, src }], items: [{ id, kind, text, date, log, src, reply: { text, state, at } | null }] }`；查无此人 `404` |
| `project_list` | 无 | `[{ id, name, status, phase, completion, tasks: { total, done }, nodes: [{ title, phase, owner, done, start, due, doneAt, overdue, gate, milestone, deliverables }] }]` |
| `pm_project_list` | 无 | 项目状态中心的项目（`pm-` 开头，和 `project_list` 不混用）：`[{ id, name, kind, status, health, phase: { id, name } \| null, dataAsOf, version, pendingDecisions, openRisks, conflicts, pendingSubmissions }]` |
| `pm_project_get` | `projectId` | 项目快照（规划 §6.6，智能体出项目内容先取它）：`{ readAt, dataAsOf, sources: [{ id, kind, locator, fields, lastSyncAt }], project, phases, milestones, requirements, tasks, metrics, metricChecks, decisions, pendingDecisions, risks, conflicts, pendingSubmissions, recentEvents }`。每个对象带 `version`（提交时作 `baseVersion`）和 `tiers`（每个有值字段的档位；冲突中的字段给 `{ state, external, conflict }` 两边各自的档位，不给单一档位）；指标带 `versions`（全部口径版本 `{ id, version_no, effective_at, change, reason, confirmed_by, content }`，对账的 `metric_version_id` 在里面找得到）；需求树父级 `rollup` 里冲突中又没裁定的叶子单独计 `conflicts`、`counts` 记作「冲突中」，不当成未排期；只要还有没裁定的冲突，`label` 就是「待裁定」，另给 `settledLabel`（已定部分按常规规则的汇总，没有冲突时不出现这个键）；以外部来源为准的字段换成 `{ value \| external, externalEvidence, conflict?, ruling?, lastSyncAt }`，冲突中不给 `value`；需求树父级只有 `rollup`，不带叶子字段；`conflicts` 列出全部冲突中的字段。证据只给 `{ id, sourceSystem, locator, url, tier, occurredAt }`，不给摘录；`locator` 和来源的定位读出时也按白名单和值格式过滤，`heading` 不给（见数据形状一节「证据」）。没有这个项目 `404` |
| `pm_events` | `projectId`，`since?`（`YYYY-MM-DD` 按北京时间当天 0 点，或带时区的 ISO 时间；日期不合法 400）、`targetType?` + `targetId?`、`limit?`（1～200，默认 50） | 按真实发生时间取最近的 `limit` 条、再按时间先后返回（筛选、排序、条数都在 SQL 里做），每条带 `evidence`（同上，不含摘录）；`targetType`、`targetId` 要一起给 |
| `pm_update_submit` | `projectId`、`idempotencyKey`、`items`，`note?`、`declared?` | 只建待确认提交（服务层 `submit`，提交方取凭据的 agent）：`{ id, projectId, state: "pending", agent, submittedAt, items: [{ id, op, type, targetId, field, state, cascadeOf, hints? }] }`；提交项格式和白名单见「项目状态中心 · 数据形状」；白名单外 `422 PM_NOT_ALLOWED`（带 `errors`），同键不同内容 `409 PM_IDEMPOTENCY_CONFLICT` |
| `strategy_month` | `month`（YYYY-MM） | 同 `GET /api/v3/user-strategy?month=`；未准备返回 `{ month, status: "未准备" }` |
| `strategy_facts` | `month` | 月度用户策略 v2 的事实底稿：`{ month, schemaVersion, inputFingerprint, baseRevision, rules: { versions, sources, barriers }, coverage, evidence, windows, anomalies, bizcard, revision }`；`evidence` 只列与目标月相关的事件。快照缺原格信息 `409 TIMELINE_RESYNC` |
| `strategy_submit` | `month`、`document`、`idempotencyKey`、`inputFingerprint`、`baseRevision?`、`declared?` | 只创建待确认 submission：`{ id, month, state: "pending", agent, declared, baseRevision, submittedAt, warnings, stale }`；同键同内容返回原 submission（`repeated: true`），同键不同内容 `409 IDEMPOTENCY_CONFLICT`，校验不过 `422 STRATEGY_INVALID`（不保存） |
| `strategy_submission` | `id` 或 `idempotencyKey`（二选一） | `{ id, month, state, agent, declared, baseRevision, submittedAt, decidedAt, decidedFrom, rejectReason }`；按 `idempotencyKey` 查只查当前凭据对应 agent 自己的提交（不跨 agent），用于提交结果不明又没拿到 id 时；查不到 `404 SUBMISSION_NOT_FOUND`（没有这次提交）；两个都没给、都给或为空 `400`（#41） |

数据与页面同源（同一组服务、同一份缓存），不另外读飞书。写入工具只有 `strategy_submit` 和 `pm_update_submit`，都只能创建待确认的提交；确认、拒绝、核实证据、处理冲突都不是智能体工具（2026-11-30 #106 加 `pm_*` 四个）。`project_list` 的描述改成「管培实践项目（只读，过渡期保留）」，返回不变。

## 月度用户策略 v2（批 1，2026-11-08，docs/策略规则/）

skill 经 `strategy_submit` 提交，常浩在页面预览、确认后生成不可变 revision（触发器禁止修改、删除）。规则：`docs/策略规则/03-Schema-v2.md` 第 4、7 节，`07-业务背景卡.md`。

- `GET /api/v3/strategy-v2?month=` → `{ month, revision: { id, content, createdAt, confirmedFrom, submissionId } | null, submissions: [待确认摘要], bizcard }`；`content.inputs` 是服务端在确认时记录的输入（时间线快照指纹、输入指纹、背景卡指纹、规则版本、引用的 Evidence 版本），skill 填的会被覆盖
- `GET /api/v3/strategy-v2/revisions?month=` → `[{ id, month, submission_id, confirmed_by, confirmed_from, created_at, snapshot }]`（新的在前；`snapshot` 是确认时记录的时间线快照指纹，#30 加）
- `GET /api/v3/strategy-v2/revisions/:id` → `{ id, month, content, createdAt, confirmedBy, confirmedFrom, submissionId }`：版本详情，页面「看差异」与回退前查看用（#30）
- `GET /api/v3/strategy-v2/submissions?month=` → `[submission 摘要]`（全部状态，新的在前）；摘要含 `rejectReason`（#30，页面「提交记录」用）
- `GET /api/v3/strategy-v2/evidence?month=` → `{ month, snapshot, evidence, windows }`：只列当前正式版本与待确认提交引用到的 Evidence 及其窗口，页面显示关联事件、研判依据和「依据已变化」用；快照缺原格信息 `409 TIMELINE_RESYNC`（#30）
- `GET /api/v3/strategy-v2/submissions/:id/preview` → `{ submission, document, stale, errors, warnings, changed, manualChanges: [{ id, before, after }], diff: { scenarios, claims } }`
- `POST /api/v3/strategy-v2/submissions/:id/confirm` 请求 `{ confirm: true, acceptManual?: [claimId], keepStale?: [claimId] }` → `{ revision: { id, createdAt }, keptManual }`。基础版本、输入指纹或 schema 不一致：转 stale，`409 SUBMISSION_STALE`。常浩手写（`origin=manual`）的 Claim 只有列进 `acceptManual` 的才被替换（提交删掉的手写内容也会恢复）；手写内容依据已变化时须列进 `keepStale` 明确保留，否则 `422`（I-06）。skill 不能新建 `origin=manual` 的内容（提交时 `422`）。确认后同月其余待确认提交转 stale。
- `POST /api/v3/strategy-v2/submissions/:id/reject` 请求 `{ confirm: true, reason? }` → submission 摘要（`state: "rejected"`）；`reason` 是常浩写的一句原因，可空，不超过 200 字，存在 `reject_reason` 列（#30）
- `POST /api/v3/strategy-v2/:month/rollback` 请求 `{ confirm: true, revisionId }` → `{ revision: { id, createdAt } }`：把旧版本内容写成新的 revision（`confirmed_from: "rollback:<旧版本>"`），历史不改写，同月待确认提交转 stale
- `POST /api/v3/strategy-v2/:month/bizcard/preview` 请求背景卡 `{ 字段: [{ text, type, basis, countries?, relation? }] }` → `{ previewId, expiresAt, before, value }`；`POST /api/v3/strategy-v2/:month/bizcard/confirm` 请求 `{ confirm: true, previewId }`。字段只允许五个；类型为 事实记录 / 业务观察 / 管理判断，事实记录须写出处；新条目在预览时分配 `id`（`B-` + 8 位），Evidence 身份按条目 id，删改别的条目不影响。`countries`（适用国家，时间线认识的国家代码数组，英国写 `uk`；服务端转小写、去重、排序）、`relation`（适用人群 新签 / 续费 / 通用）可选，填了才存、才进 Evidence 和 Evidence 版本；没填或和 Claim 的情境对不上时，这条证据撑不起 `inferred + weak` 以上的障碍和购买准备度（07 第 2 节）。

## 旧写入口保存保护（2026-10-22）

以下 9 个写入口必须带 `X-Workdesk-Request-Id`（8–128 位字母、数字、`_`、`-`）：助手新建、助手 PATCH、会话导入；物料新建、PATCH、DELETE、上传图片、删除图片；方案 PUT。每次用户操作在发送前持久保存编号和原草稿，同一操作恢复时沿用编号。

其中助手 PATCH、物料 PATCH/DELETE、上传/删除图片、方案 PUT 还必须带 `X-Workdesk-Base-Version`（64 位小写十六进制）。版本来自读取结果或方案解析结果的 `writeVersion`，与最新业务内容不符时停止，不自动换基线覆盖。

- 同编号、同方法/路径、同内容与同基线返回原结果；同编号但请求变化返回 `409 WRITE_ID_REUSED`。版本变化返回 `409 WRITE_CONFLICT`。
- 缺少编号返回 `428 WRITE_ID_REQUIRED`；缺少有效基线返回 `428 WRITE_BASE_REQUIRED`。旧页面需刷新采用保护，已有内容不受影响。
- `GET /api/legacy-writes/:requestId` → `{ id, scope, fingerprint, result, completedAt }`，只读完成回执。`404 WRITE_RECEIPT_UNKNOWN` 只表示未查到回执，不代表操作未执行。未知结果先核对；用户显式重试时只发送原编号、原请求、原基线。已知冲突保持停止，刷新也不解除。
- 回执与 SQLite 业务写入在同一事务；回执与业务回读一致后才清理浏览器操作记录。图片删除/上传失败做文件补偿；这是可捕获异常保护，不保证强制断电时文件系统与数据库原子一致。
- 新版 `/api/v3` 的既有预览/确认合同仍适用；此段不替代它们。

## 营销 · 促销表（已实现）

`GET /api/promos` → `Promo[]`，按月份倒序

```ts
type Promo = { month: string; line: string; sku: string; trial: string; price: string; newDeal: string; renewal: string;
  special: string;                  // 特殊活动：该 SKU 下不属于试听/正价/新签活动/续费活动的条目，没有为「无」
  updatedAt: string };
```

固定 SKU（`server/plan-parser.mjs` 的 `PROMO_SKUS`）：大学辅导 = 灵活学Lite、安心学Max、学考无忧Pass、补考护航Pass、选课指导、论文稳Pass、先修班课；国际课程 = 灵活学Lite、安心学Max。「课时卡」两条线都记作灵活学Lite。

## 营销 · 方案（T01）

- `GET /api/plans` → `{ month, line, special, savedAt, writeVersion }[]`（已实现）；`special` 是该 业务线×月份 的整月特殊活动，没有为「无」
- `GET /api/plans/:month/:line` → `{ month, line, rawText, rawHtml, special, savedAt, writeVersion }`；无则 404（已实现）
- `POST /api/plans/parse` 请求 `{ month, line?, rawText }` → `ParseResult`；只解析，不写库。`line` 省略时按原文【…板块】识别业务线并与该业务线对比（前端不再选业务线，2026-10-19）

```ts
type ParseResult = {
  writeVersion: string;            // 当前月份与业务线的保存基线；PUT 时原样带入版本头
  line: string | null;              // 从【…板块】识别出的业务线；与请求不一致时前端提示
  rows: Array<{
    sku: string;                    // 已按 sku_aliases 换成库中名称
    alias?: string;                 // 原文写法（发生别名替换时）
    trial: string; price: string; newDeal: string; renewal: string; special: string;
    status: "new" | "changed" | "same";   // 对比库中「同月同业务线」已有行；若本月无数据则对比上一个有数据的月份
    changed?: Array<"trial" | "price" | "newDeal" | "renewal" | "special">;
    previous?: Partial<Promo>;      // 对比对象，用于悬停显示旧值
  }>;                              // 按固定 SKU 清单排序；原文没提到的 SKU 也有一行，各栏「无」
  special: string;                  // 整月特殊活动：不是固定 SKU 的编号块（如「双11活动」）连同子项原文，多块空行分隔；没有为「无」
  removed: string[];                // 库中该 月份×业务线 有、本次原文没有的 SKU（确认后将删除）
  unrecognized: Array<{ lineNo: number; text: string }>;
};
```

- 解析规则：标题行（编号行，或不带列表符号、不带冒号的单独一行）是固定 SKU（「A/B」合写拆成两行、字段相同）→ SKU 块；SKU 下「试听/正价/新签活动/续费活动：」进对应栏（也认「新签：」「续费（新价格用户）：」「学科正价：」这类变体，变体的标签留在值里，同栏多条换行连接），其他「标签：内容」进该 SKU 的 `special`；不是固定 SKU 的编号行、或空行后的单独一行开一个整月特殊活动块，块里各行（含新签、续费）原样进整月 `special`，但块里出现试听或正价时视为清单外 SKU，记未识别。
- `PUT /api/plans/:month/:line` 请求 `{ rawText, rawHtml?, rows, special }`（rows、special 为本人确认后的解析结果，须与原文重新解析一致）→ `{ inserted, updated, removed, writeVersion }`；rows 可为空（申诉服务），此时 special 不能为「无」
  - 单事务：保存原文；按 rows 覆盖该 月份×业务线 的促销行（不在 rows 内的删除）。

## 营销 · 物料（T03）

```ts
type Material = { id: number; month: string; line: string; name: string; type: string; skus: string[]; note: string; images: Array<{ id: number; url: string }>; createdAt: string; writeVersion: string };
```

- `GET /api/materials?month=&line=&type=` → `Material[]`
- `POST /api/materials` 请求 `{ month, line, name, type, skus?, note? }` → `Material`
- `PATCH /api/materials/:id` → `Material`
- `DELETE /api/materials/:id` → `{ ok: true, id }`（同时删除图片文件）
- `POST /api/materials/:id/images` 请求体为图片二进制，`content-type: image/*`，可选 `?name=` → `{ id, url, materialId, writeVersion }`
- `DELETE /api/materials/:id/images/:imageId` → `{ ok: true, materialId, writeVersion }`
- `GET /api/images/:file` → 图片文件（只允许 data/images 下的文件名）

## 助手（T04）

- `GET /api/v3/assistants/:id/knowledge` → 读取该助手已保存的知识。
- `POST /api/v3/assistants/:id/knowledge/preview` → 预览添加或删除知识的变化。
- `POST /api/v3/assistants/:id/knowledge` → 确认添加知识。
- `DELETE /api/v3/assistants/:id/knowledge` → 确认删除知识。

```ts
type Assistant = { id: number; name: string; kind: "copywriter" | "imported" | "custom"; instructions: string; codexThreadId: string | null; createdAt: string; writeVersion: string;
  model: string | null; effort: string | null;   // T08 新增；null = 跟随 Codex 默认配置（不把解析出的默认值写进数据库）
  preset: "copywriter" | "interview" | "performance" | "notice" | null;   // 2026-10-18：预设助手（文案 / 面试 / 绩效 / 通知），启动时只补缺，说明为空才填初稿
  chatgptUrl: string | null };   // 2026-11-04（#15）：绑定的 ChatGPT 会话链接；有值时对话经 ChatGPT 桥收发，见下文「ChatGPT 桥」
type CodexModel = { id: string; model: string; displayName: string; description: string; isDefault: boolean;
  defaultEffort: string; efforts: Array<{ value: string; description: string }> };   // T08，来自 app-server model/list，不含隐藏模型
type Message = { role: "user" | "assistant"; text: string; at?: string };
```

- `GET /api/assistants` → `Assistant[]`（已实现）
- `POST /api/assistants` 请求 `{ name, instructions }` → `Assistant`（kind = custom）
- `PATCH /api/assistants/:id` 请求 `{ name?, instructions?, model?, effort?, chatgptUrl? }` → `Assistant`（`POST` 也可带 `chatgptUrl`）
  - #15：`chatgptUrl` 须为 `https://chatgpt.com/c/<会话ID>`（或项目里的 `/g/<项目>/c/<会话ID>`），存时去掉查询参数和锚点；传 `null` 或空串解绑。`writeVersion` 只在绑了链接时把它算进去，没绑的助手版本号与改前一致。
  - T08：`model` / `effort` 可传 `null` 恢复默认；`model` 须在模型列表中，`effort` 须为该模型支持的强度；`model` 为 `null` 时 `effort` 也须为 `null`；助手回复中返回 409。
- `GET /api/assistants/:id/messages[?threadId=历史ID]` → `Message[]`（从 Codex 会话读取历史；历史 ID 必须属于本助手）
- `GET /api/assistants/:id/conversations` → `{ currentThreadId, items:[{threadId,name,savedAt,current}] }`。当前会话与本地保留的历史会话。
- `POST /api/assistants/:id/conversations/new` 请求 `{expectedThreadId}`；`POST /api/assistants/:id/conversations/select` 请求 `{expectedThreadId,threadId}`。返回同上形状；仅切换本地关联，不删除旧会话、不调用模型。新会话首条消息才采用最新已保存知识。回复中或当前关联已变化返回409；跨助手历史ID拒绝。
- `POST /api/assistants/:id/messages` 请求 `{ text, expectedThreadId? }` → 流式返回（`text/event-stream`，事件 `delta` / `done` / `error`）
- `GET /api/codex/sessions` → `{ threadId, name, updatedAt, cwd }[]`（本机 Codex 会话，已导入的标 `imported: true`）
- `POST /api/assistants/import` 请求 `{ threadIds: string[] }` → `Assistant[]`
- `GET /api/codex/models` → `CodexModel[]`（T08，缓存 10 分钟；读取失败返回错误，不返回空数组）
- `GET /api/assistants/:id/runtime` → `{ model: string, effort: string | null } | null`（T08，当前会话实际生效值，取自 `thread/resume`；无会话时为 `null`）
- 发送消息（T08 规则，2026-10-15 校准）：每轮向 `turn/start` 显式传入解析后的 `model` 与 `effort`。`model` 为 `null` 时，用 `config/read`（`includeLayers: false`，不传 `cwd`，排除项目配置层）只读解析非项目有效配置；配置未指定模型时取 `CodexModel.isDefault`；强度为空时取对应模型的 `defaultEffort`（显式选了模型、强度为空时同样如此）。默认值读取失败、模型不可用或强度不受支持时，以 SSE `error` 事件返回原因，且不发起 `turn/start`。
- 页面上保存值（`Assistant.model / effort`）与生效值（runtime）分开显示；保存后不提前宣称已生效。

## 首页 · 日报周报 · 日历 · 配置

- `GET /api/calendar/today` → `{ time, title, place }[]`（T06）
- `GET /api/settings` → `Record<string, string>`（已实现；未配置或已清空的键不出现）
- `POST /api/settings/:key/preview` 请求 `{ value }` → `{ previewId, expiresAt, key, before, value }`（V3 键已实现；下列旧四键由 T11-1 接入，同一形状，`before` 为当前值或 `null`）
- `PUT /api/settings/:key` 请求 `{ previewId, confirm: true }` → `{ key, value }`。预览 10 分钟有效；旧值已变返回 409，预览失效返回 409；同一令牌重复确认返回同一回执，不重复写入；事务内写入并回读一致才返回成功。
  - **T11-1 起，旧四键也只接受令牌确认**；直接 `{ value }` 返回 400（`请先预览配置，再确认保存`）且不写库。T07 原「请求 `{ value }` 直接保存」作废，前端由 Claude 同步改为预览 → 确认 → 回读。

配置键：`brand_base_url`、`report_doc_url`、`material_types`（JSON 字符串数组）、`weekly_doc_url`（T05B，可选）。
`weekly_doc_url` 是唯一允许空值的键：`value` 为空字符串表示清空，删除该行，返回 `{ key, value: "" }`。其余键空值仍返回 400。
链接校验：`report_doc_url` 保存时沿用 T07 原规则（HTTPS 飞书域名，不限路径），读取时才要求是 `/docx/<token>` 或 `/wiki/<token>`；`weekly_doc_url` 保存和读取都要求 HTTPS 飞书 `/docx/<token>` 或 `/wiki/<token>`，不含账号、端口、空白（2026-10-14 校准，见 docs/handoff/T05B/合同冲突核查.md）。

### 日报周报（T05，T05B 补充）

```ts
type Report = {
  id: string; kind: "日报" | "周报"; date: string; title: string; body: string;
  // T05B 新增，均为可选，旧调用方可忽略：
  source?: "daily" | "weekly";       // 来自哪个来源角色；单文档模式均为 "daily"
  startDate?: string; endDate?: string; // 日期范围（周报）；date = startDate
  week?: number; weekYear?: number;  // 「第N周 YYYY.W」中的 N 与 YYYY
  warnings?: string[];               // 周次与日期不一致等提示，仍收录
};
type ReportSource = {
  role: "daily" | "weekly"; url: string; ok: boolean;
  count: number;                     // 本来源收录篇数
  ignored: number;                   // 双来源模式下不属于本角色而未收录的篇数
  unrecognized: Array<{ lineNo: number; title: string }>;
  fetchedAt?: string; status?: number; error?: string; // 失败时给出 status 与 error
};
```

- `GET /api/reports` → `Report[]`，按 `date` 倒序，同日先日报后周报。**兼容旧调用**：任一已配置来源失败时整体返回错误，不返回部分结果。
- `GET /api/reports?withSources=1` → `{ reports: Report[], sources: ReportSource[] }`（T05B）。
  - 部分来源失败：200；正式服务开启旧快照优先时，`reports` 保留失败来源上次完整结果，来源标记 `ok:false,retained:true,stale:true,error`，不记读取成功。没有完整旧结果的来源不提供篇目。
  - 全部失败且没有可用完整旧结果：返回日报来源的错误状态码，body 为 `{ error, sources }`；仍有旧结果时200并明确各来源失败状态。
  - 理由：双来源后需要表达「部分成功」，数组形状无法表达；用查询参数新增形状，旧路径与旧形状不变。
- `refresh=1` 可与上述两种调用组合：重读全部已配置来源（同一链接只读一次）。
- `GET /api/reports/:id` → 单篇。ID 以 `w-` 开头时属于周报来源，否则属于日报来源（单文档模式下全部属于日报来源）。所属来源读取失败时返回该来源的错误，不返回 404。
- `POST /api/reports/source-preview` 请求 `{ role: "daily" | "weekly", url }` → `{ url, sameAsDaily: boolean, count, latest?: { title, date }, unrecognized }`。只读试读，不写库、不影响缓存。读取失败时返回相应错误状态码与 `{ error }`。

读取模式与链接比较：两条链接规范化后（`URL` 解析，主机名小写，去掉查询参数、`#` 及末尾 `/`）相同，或未配置 `weekly_doc_url`，为**单文档模式**：只读日报文档，日报周报都从中识别。否则为**双来源模式**：每个来源只收录本角色的篇目。

ID：日报来源及单文档模式沿用 T05 算法（无前缀）；周报来源为 `w-` + `sha256("周报|" + date + "|" + title)` 前 20 位 + `-` + 同键序号。合并后有重复 ID 时返回 500。

缓存：按规范化链接分别缓存10分钟，来源变化不沿用旧来源数据。正式服务过期先给完整旧结果并标 `stale:true,refreshing:true`，后台成功后更新；后台失败保留旧结果/旧成功时间，记录本次失败并冷却60秒，手动刷新可重试。页面每1.5秒回读正在更新的来源，结束后停止。底层关闭旧快照优先模式时保持原契约：读取失败清缓存、下次请求重试。Markdown对飞书转义列表统一解析，避免索引不推进导致周报卡死。

## 本地项目与历史战役 · 删除与恢复（T10-B2，软删除）

来源：`docs/handoff/T10/删除接口约定.md`（Codex 实现，Claude 2026-10-18 收入本文件）。只允许操作本机创建的项目（`local-project`）和本机历史战役归档；飞书来源、当前战役一律拒绝。软删除只写生命周期记录，原内容全文保留，可恢复。

| 对象 | 方法与地址 | 用途 |
|---|---|---|
| 本地项目 | `GET /api/v3/local-projects` | `{ items }`，只列未删除本地项目 |
| 本地项目 | `GET /api/v3/local-projects?deleted=true` | `{ items }`，已删除对象，每项带 `deletion` |
| 本地项目 | `POST /api/v3/local-projects/preview` | 预览新建本地项目 |
| 本地项目 | `POST /api/v3/local-projects/confirm` | 确认新建本地项目 |
| 本地项目 | `POST /api/v3/local-projects/:id/remove-preview` | 请求 `{}`，返回删除预览 |
| 本地项目 | `DELETE /api/v3/local-projects/:id` | 请求 `{ previewId, confirm: true }` |
| 本地项目 | `POST /api/v3/local-projects/:id/restore-preview` | 请求 `{}`，返回恢复预览 |
| 本地项目 | `POST /api/v3/local-projects/:id/restore` | 请求 `{ previewId, confirm: true }` |
| 历史战役 | `GET /api/v3/campaigns/history` | 既有 `{ items }`，默认隐藏已删除 |
| 历史战役 | `GET /api/v3/campaigns/history?deleted=true` | 已删除归档，每项带 `deletion` |
| 历史战役 | `POST /api/v3/campaigns/history/:id/remove-preview` | 请求 `{}` |
| 历史战役 | `DELETE /api/v3/campaigns/history/:id` | 请求 `{ previewId, confirm: true }` |
| 历史战役 | `POST /api/v3/campaigns/history/:id/restore-preview` | 请求 `{}` |
| 历史战役 | `POST /api/v3/campaigns/history/:id/restore` | 请求 `{ previewId, confirm: true }` |

- 预览 → `{ previewId, expiresAt, action, kind, id, before, value }`，`value` 是将被操作的完整当前对象；有效期 10 分钟。
- 确认 → `{ ok: true, id, kind, action, deleted, revision, at }`；单事务写入并回读一致才返回。同一令牌重复确认返回原回执。前端确认后**必须重新读取默认列表和 `deleted=true` 列表**核对对象位置，不以回执代替回读。
- `/api/v3/projects` 默认隐藏已删除本地项目。恢复只恢复原 ID；项目恢复遇同名或同 ID 冲突拒绝，历史战役允许不同 ID 同名。
- 错误体 `{ error, code }`：

| HTTP / code | 含义 |
|---|---|
| `400 LOCAL_DELETE_INPUT_INVALID` | 请求体不合约 |
| `403 LOCAL_SOURCE_REQUIRED` | 非本地对象、飞书记录或来源含糊 |
| `409 LOCAL_SOURCE_CONFLICT` | 本地与已知飞书来源同 ID 冲突 |
| `404 LOCAL_OBJECT_NOT_FOUND` | 对象不存在 |
| `409 LOCAL_OBJECT_DELETED` | 已删除对象不能再编辑或再次删除 |
| `409 LOCAL_OBJECT_NOT_DELETED` | 对象未删除，不能恢复 |
| `409 LOCAL_DELETE_PREVIEW_STALE` | 预览过期、对象/动作不符或期间内容/生命周期变化 |
| `409 LOCAL_RESTORE_CONFLICT` | 恢复内容变化或项目名称冲突 |
| `409 CAMPAIGN_CURRENT_PROTECTED` | 当前战役不能经历史删除路径操作 |
| `409 CAMPAIGN_ARCHIVED` | 已归档战役不能由旧编辑令牌重建为当前战役 |
| `500 LOCAL_DELETE_READBACK_FAILED` | 写后回读不一致，不能宣称成功 |

## 营销 · 价格档案（2026-10-21 图片价格与稳分系列）

- `GET /api/v3/price/skus` → `[{ id, line, name, label, groupId?, groupLabel?, aliases?, unitOrig, tiers, origin }]`。四个主分组、六个产品：`uni-lite` 大学辅导·灵活学Lite；稳分系列（`groupId: uni-score`）含 `uni-max` 安心学Max、`uni-exam-pass` 学考无忧Pass、`uni-resit-pass` 补考护航Pass；`intl-lite` 国际课程·课程课时卡、`intl-comp` 国际课程·竞赛课时卡。SKU 档案按业务线和名称或 aliases 匹配；intl-lite 兼容旧名称“灵活学Lite”“课时卡”的已保存价格。
- 读取顺序：本地已保存矩阵 → 用户提供的价格截图档案（`fixtures/v3-provided-prices.json`）→ 演示。`origin` 为 `local` / `provided` / `demo` / `empty`。五张新图价仅作内置来源快照，不自动写业务记录或伪造需求；大学灵活学Lite演示价格保持原样。不读飞书 SKU 表。
- `GET /api/v3/price/schemes?sku=` → `{ sku, unitOrig, tiers, floorMargin, costPerHour, costOrigin, schemes, origin, source? }`。`costOrigin` 独立标记成本及毛利参数是否已确认（`local` / `demo`），不能因成本未确认把用户图价标成演示；`source` 仅用于未被本地保存覆盖的图片档案。
- `POST /api/v3/price/schemes/preview?sku=` body `{ unitOrig, tiers, schemes }` → 预览；`PUT /api/v3/price/schemes?sku=` body `{ previewId, confirm: true }` → 保存，再 GET 回读。整张矩阵一起保存，仍检查原价、严格升序档位、每格正数总价、非负整数赠课；空方案或未填满不能保存。
- 方案状态新增 `已记录`：表示价格档案，不代表已生效；可同时留空 from/to，也可填完整有效起止期。其余状态继续要求合法日期。2026-10-21用户要求移除「关联需求」「破底线原因」：所有价格方案不再需要这两个输入或必填校验，旧客户端提交的 needId/need/breachReason 在预览时移除；毛利偏低仍可在表格提示，但不阻挡保存。已记录档案不进入月度政策或自动生成的设计 Brief。
- 图片未给生效期，不沿用演示双11日期。学考无忧Pass 30课时的95折、85折分别保存为34,913、31,238元，按源图取整金额。
- 首页交付月 `GET /api/v3/months/:month` → `{ month, campaign, steps: [prices, materials, brief, campaign] }`，每步 `{ key, label, state: todo / part / done, meta, href }`。「价格方案」一步（2026-11-20，#72）：当月生效中、结构完整的本地方案算有效；草稿、结构不完整（待复核）会让这一步停在 part；低于毛利底线的方案照样算有效，只在 `meta` 里写「N 套低于毛利底线」；成本或毛利仍是演示口径时最多到 part。不再读关联需求和破底线原因，也不再读需求列表与时间线。

## 猛鬼兽推送 · Codex 重置（2026-10-19）

- 开关是 V3 配置键 `codex_push_enabled`：`"0"` 关（默认）/ `"1"` 开，走上面的预览 → 确认 → 回读；其他值返回 400。
- `GET /api/v3/codex-push` → `{ enabled, interval, sender, recipient, enabledSince, lastCheck: { at, error } | null, nextCheck, baseline, lastPush: { eventId, status, stage, summary, attempts, error, at } | null }`
  - 时间均为北京时间文字 `YYYY-MM-DD HH:mm`；`nextCheck` 关闭时为 `null`，刚开启尚未检查时为 `"10 分钟内"`。
  - `baseline: true` 表示已开启、还没完成第一次成功检查（第一次成功检查只把已有事件记为不推）。
  - `lastPush.status`：`sent` 已发出 / `failed` 飞书明确拒绝（`error` 为原因，最多试 3 次）/ `unknown` 超时或输出无法确认，不自动重发，需到飞书核对。跳过的事件不出现在这里。
- 规则（server/codex-push.mjs，服务启动后每 10 分钟看一次开关）：开着且距上次检查满 4 小时才读 aihot.news；同一重置事件只推一次（表 `codex_push`，重启不重推）；一次检查发现多条新事件只推最新一条；关闭期间出现的事件在重新开启时记为基线，不补推。
- 发送：`lark-cli --profile cli_a96f5f9ac63adcd4 im +messages-send --as bot --user-id <本人 open_id> --msg-type interactive --content <卡片 2.0 JSON> --idempotency-key codex-reset-<事件哈希>`，不在代码里写 token。

## 业务 · 营收完成度与图表（飞书只读）

- `GET /api/v3/business/revenue[?refresh=1]` → `{ period, timePct, updatedAt, source, groups: { label, items }[], stale, refreshing, sourceError, fetchedAt }`；只读飞书多维表格《策略数据表单》的仪表盘「当月策略盘」（`server/revenue.mjs`，按组件名找组件）：6 个进度组件给 `current/target`，「总转化率趋势」给本月 `rate` 与上月 `lastMonthRate`（本月还没有转化率时不返回 `conv`）。`period` 为「YYYY 年 M 月」，`timePct` 为当月已过天数占比。缓存10分钟，先给上次完整结果（含重启前快照）、过期后台重读；失败保留完整结果及旧更新时间并明确 `sourceError`，60秒冷却后才自动重试。营收 `refresh=1`、品牌 `POST /api/v3/brand/refresh` 强制重读；页面在 `refreshing` 时每1.5秒回读，完成或失败后停止。无完整结果时组件缺失/数据不全报502。品牌同样返回这四个新状态字段；品牌版本选择按table ID保持，所选版本消失回到最新版本。
- `GET /api/v3/business/charts[?refresh=1]` → `{ source, period: "YYYY-MM", updatedAt: "YYYY-MM-DD HH:mm", charts, stale, refreshing, sourceError? }`。仅 codex/user 读取同一「当月策略盘」，独立于上方指标缓存；完整枚举所有分页并按源布局读取 5 张折线图与 9 张占比图（后续新增 line/pie 自动纳入，当前 14 张缺失/重名/改变统计口径导致不完整时明确报错）。所有图保留 `id/name/type/sourceType/unit/sourceTable/filter/dimension/measure`；`unit` 为 currency 或 percent。折线为 `categories + series[{name,values}]`，年份是独立系列，缺月为 null；占比为 `items[{label,value}] + total + pieAvailable`，空类别显示「未填写」，零值不丢，负值/缺失值保留为明细并停止画占比。大学地区图 CLI 类型 unknown 已按真实一维实收金额结果核对并作为 pie 展示。
  - 图表按原组件配置中的字段、聚合和筛选读取；趋势与占比分别来自原图各自的数据表，不自行统一为上方营收卡口径，不派生同比/环比。完整批次成功才保存 `business-charts-v1` 快照，缓存 10 分钟；过期返回明确 stale 的旧快照并后台更新，刷新失败回传 sourceError，保持原更新时间，60 秒后才后台重试；`refresh=1` 显式现读，失败返回错误。页面在 refreshing 期间每 2 秒回读缓存，完成后更新图形。无成功快照时首次读取失败报错，不显示空图。跨月读取拒绝混合月份结果。
  - 飞书错误码 1 或限流在单个只读请求上有限重试一次；权限拒绝、无效结构不重试。持续失败提示具体图名和错误码。占比含任意缺失值时 `total=null`，显示「数据不完整」；页面占比图和列表按金额降序展示全部分类，完整数值保留源顺序。

- 一般项 `{ key, name, current, target }`；比率项 `{ key, name, rate, lastMonthRate }`（0–1 的小数），前端按「有 `rate` 即比率项」显示大号百分比和「上月 x%」，不画进度条。2026-10-18 起「总进度」组第 4 项为 `conv`「总转化率」。

## 品牌数据（2026-10-18，只读）

来源是设置里的 `brand_base_url`（留空读默认品牌表）。飞书表里每一版是一张表，表名形如 `V2026.09.01`；只读这些版本表，物料、数据汇总等其他表不读，不写飞书。

- `GET /api/v3/brand` → `{ source, readAt, versions: [{ version, table, date, items: [{ id, sort, dim, line, name, value, owner, check? }] }] }`。`versions` 最新版在前；`date` 取自表名；`check` 是「数据核对」（只有最新版有：新增 / 删减 / 保留）。有旧结果时先返回旧结果，超过十分钟后台再读。
- `POST /api/v3/brand/refresh` → 同上，现读。
- 版本之间的对比（更新、改名、下线）由页面按 `id` 计算，接口只给原始数据。没读完整（分页中断、表版本变化）返回 502，不保存半截快照。

## 知识库 · 画布（2026-10-18）

知识库页的「同步飞书」调用 `POST /api/v3/kb/refresh`，等待强制读取并直接采用响应中的目录与文档详情；普通 `GET /api/v3/kb/tree` 仍用于初始缓存读取。同步期间保留当前内容并禁止写操作，成功更新目录和同步时间（同一分钟也必须替换），失败保留上次内容和时间并提示；`sourceError` 单独提示部分详情未完整读取。存在写队列、未知写入锁或正在编辑目录名称时，禁止发起同步。

知识库页是书柜：根目录下的目录是分组（书柜的一层），其余根节点横放在柜顶「待上架」。拖动整理**拖完即写**（用户确认，不走预览确认），但每次只写一项、写锁、身份核验、目录指纹、写后回读、结果不明锁住，和目录整理共用同一套操作记录。

- `POST /api/v3/kb/quick` 请求 `{ ops: [op] }`（恰好一项；`op` 与 `/api/v3/kb/preview` 相同：`move` / `rename` / `mkdir`）→ 与 `/api/v3/kb/confirm` 相同的回执（`state`、`completed`、`created`、`tree`…）。只读目录结构生成计划（不读正文），然后走确认路径。结果不明返回 `409 KB_RESULT_UNKNOWN` 并附 `receipt`，核对沿用 `operations/:id/reconcile`。
- `GET /api/v3/kb/layout` → `{ order: string[] }`；`PUT /api/v3/kb/layout` 请求 `{ order }`（不重复的节点 ID，最多 200 个）。分组顺序只存本机，不写飞书（飞书不支持调同级顺序）；排过序的根目录节点也视为分组。
- `GET /api/v3/kb/tree` 的 `docs[id]` 新增 `shortcut: boolean`（是不是快捷方式节点）。`space` 与 `spaceId` 来自实际空间元数据，读取时核验与配置一致；界面名称与画布状态跟随该身份。

## 知识库 · 快捷收藏（T12）

在设置键 `kb_collect_space` 指定的知识库中，为一篇飞书文档创建**快捷方式**；原文不移动、不复制。归类规则在设置键 `kb_collect_rules`：`[{ nodeToken, title, keywords: string[] }]`，用现有 V3 设置的预览 → 确认 → 回读来修改。规则为 `[]` 时全部放根目录，不沿用其他空间的目录。

**一键收藏（用户 2026-10-18 确认）**：快捷收藏不走「先预览、后确认」，点击即创建；仍然只创建一次、不自动重试、写后回读、结果不明时锁住并核对。入口只有 Chrome 扩展「牛马之家 · 收藏」（飞书文档页右下角按钮）；知识库页的粘贴框已删除（用户 2026-10-18），页面只保留「最近收藏」。

- `POST /api/v3/kb/collect` 请求 `{ url, requestId, targetNodeToken? }`。
  - `requestId`：客户端生成的 UUID。同一 `requestId` 重复请求，返回同一结果，不重复创建（双击、扩展重发都靠它）。
  - 目录：带 `targetNodeToken` 时用它（必须在规则表里）。不带时自动归类（用户 2026-10-18 改）：只命中一个目录才放进它；命中多个或都没命中，算「不明确」，放在知识空间根目录（书柜顶上的「待上架」），由用户在画布上拖进分组。规则表仍保留一个无关键词的目录，但不再用来兜底。匹配用原文标题及其上级目录标题，不区分大小写。
  - 查重：目标空间里已有指向同一原文的快捷方式，或原文本身就在目标空间里，都不创建。
  - 这篇文档有结果不明、尚未核对的记录时，不创建，返回 `409 COLLECT_PENDING` 并附 `receipt`。

```ts
// 200
{
  status: "created" | "duplicate";
  operationId: string;          // duplicate 时也给，便于记录
  title: string; objType: string; location: string;   // location：知识库名或「我的文档库」
  parentNodeToken: string; parentTitle: string;       // created：新建位置；duplicate：已在的位置
  url: string;                  // created：新快捷方式链接；duplicate：已有节点链接
  duplicateKind?: "shortcut" | "inSpace";
  reason: "chosen" | "matched" | "unclear" | "first" | "fallback"; // 用户所选 / 唯一命中 / 不明确放根目录；first、fallback 只出现在 2026-10-18 之前的旧记录
  matched: Array<{ nodeToken: string; title: string; keywords: string[] }>;
  at: string;
}
```

- 实现补充（Codex 交付，Claude 2026-10-18 确认）：
  - 结果不明的锁是**整个目标空间**的写锁（与知识库整理共用），期间同一空间里其他文档的收藏、整理也返回 `409 COLLECT_PENDING`，附的是那条未核对记录的回执；核对后解锁。
  - 原请求的 `requestId` 永远重放原来的回执（含 502）；核对确认 `verified` 后，用新的 `requestId` 再收藏会得到 `duplicate`。
  - 旧版文档（`obj_type: doc`）可以查重，但新建快捷方式不支持，提交前返回 `422 COLLECT_SOURCE_UNSUPPORTED`，零创建、不留锁。
  - 输入链接本身是快捷方式时，归一到它指向的原文。
  - 规则：允许 `[]` 表示不自动分类；非空表的 `nodeToken` 不重复，恰好一个无关键词目录；关键词不分大小写去重、去首尾空白后计数。规则预览时逐个核对目录在收藏目标空间里存在；预览后空间被改则规则确认失败，需重新预览。
- `GET /api/v3/kb/collect/recent` → `{ items: Array<{ operationId, title, parentTitle, url?, status: "ok" | "duplicate" | "unknown" | "failed", at }> }`，当前收藏目标空间最近 50 条，只读本地记录；其他空间的历史记录保留但不混入当前列表。
- 结果不明后的核对沿用 `GET /api/v3/kb/operations/:id`、`POST /api/v3/kb/operations/:id/reconcile`。核对返回 `state: "verified"` 表示快捷方式已建好并指向原文，其余视为没有建成。
- 错误体 `{ error, code, receipt? }`：

| HTTP / code | 含义 |
|---|---|
| `400 COLLECT_URL_INVALID` | 不是飞书文档链接 |
| `404 COLLECT_SOURCE_UNREADABLE` | 原文档读不到（无权限或不存在） |
| `422 COLLECT_SOURCE_UNSUPPORTED` | 不是知识库节点（如云盘文档），首跑验证前暂不支持 |
| `400 COLLECT_TARGET_INVALID` | 所选目录不在规则表或已不存在 |
| `409 COLLECT_PENDING` | 这篇文档上次结果不明，先核对；附 `receipt` |
| `403 COLLECT_PAIRING_REQUIRED` | 扩展请求没有带对配对码（见下） |
| `502 COLLECT_RESULT_UNKNOWN` | 已提交但结果不明，附 `receipt`；不自动重试，先核对 |

### 扩展配对码

- 配对码：64 位小写十六进制，首次读取时由后端生成，存在工作台数据目录里，不写日志、不出现在错误信息里。
- 来源校验：`Origin` 以 `chrome-extension://` 开头的请求，必须带请求头 `X-Niuma-Collect-Code` 且等于配对码，否则 `403 COLLECT_PAIRING_REQUIRED`；带其他外来 `Origin` 的请求一律 `403`；同源（牛马之家页面）或没有 `Origin` 的请求照常处理。适用于 `POST /api/v3/kb/collect`，且配对码校验排在链接校验之前（扩展用空链接请求检查配对：得到 `400 COLLECT_URL_INVALID` 即配对正确，不会写入）。不加任何跨域放行响应头。
- `GET /api/v3/kb/collect/pairing` → `{ code, createdAt }`：只给牛马之家页面（扩展来源一律 `403`）。
- `Host` 也要是本机地址（`127.0.0.1`、`localhost`、`[::1]`，任意端口），否则即使没有 `Origin` 也 `403`。`recent`、`pairing` 系列只给本站页面。
- 重新生成走预览 → 确认 → 回读：`POST /api/v3/kb/collect/pairing/preview` → `{ previewId, expiresAt }`；`POST /api/v3/kb/collect/pairing/rotate` `{ previewId, confirm: true }` → `{ code, createdAt }`，旧码立即失效。

## 项目推进 · 来源（2026-10-19）

- `GET /api/v3/projects` 读飞书「AI管培工作台 / 📑 任务事项」表（`tblc3pkZfjaOnOwY`；原「🅰️ 项目推进」表只是空白模板）。只放「项目类型」为产品项目的项目，营销战役在营销页。
- 节点新增字段：`startDate`、`doneDate`（实际完成时间）、`overdue`（飞书「逾期状态」公式原文）、`deliverables: [{ title, url? }]`、`milestone`。「是否完成」勾选框为空按未完成（`statusKnown` 恒为 true），与飞书「任务完成度」同一口径。
- 项目新增：`completion`（飞书「任务完成度」，0–1）、`taskCount` / `taskDone`（含子项的全部任务）；`phases` 按飞书「环节阶段」选项顺序；`phase` 为第一个还有未完成节点的阶段（不含「监控」），全部完成为 -1。

## 管培带教 · 提问回复（2026-10-21）

- `GET /api/v3/mentor` 每人新增 `items: [{ id, kind: "提问", text, date, log, src, reply }]`：`id` 是飞书文档里原话所在段落的 block ID，`src` 是 `文档链接#blockId`；`reply` 为本机回复记录 `{ state: "sent" | "sending" | "unknown", as, text, display, commentId?, at, error? }` 或 null。
- 只列提问，旧快照中普通卡点陈述不再列出；实际含问句的旧条目保留原文及原段落 ID。兼容字段 `blocks` 返回空数组，`asks` 为提问摘要。完整日志证据、历史回复和周记录不删除。
- `POST /api/v3/mentor/:name/items/:id/answer` 请求 `{}` → `{ text, generatedAt, model, trace }`：亚古兽只读这条所在那天的日志作答，执行方按「设置 → AI 接入」（功能 `mentor-answer`）；`trace` 是留痕（见下文「AI 接入」）；`**…**` 为重点。不保存、不发送。
- `POST /api/v3/mentor/:name/items/:id/reply/preview` 请求 `{ text, as: "user" | "bot" }` → `{ previewId, expiresAt, value: { quote, date, log, doc, as, text, display } }`；`text` 去掉 `**` 记号后发送。这一条结果不明时返回 409 `REPLY_UNKNOWN`。
- `POST /api/v3/mentor/:name/items/:id/reply` 请求 `{ previewId, confirm: true }` → 回复记录（`state: "sent"`）。用 `lark-cli drive +add-comment --block-id <id>` 在原话那一段挂评论（user = 常浩本人，bot = 亚古兽应用；2026-11-02 前为猛鬼兽），只发一次，再按评论编号回读核对；同一预览重复确认返回同一回执。授权被拒（确定没执行）清掉记录；其他失败或回读不一致记为 `unknown` 并返回 502 `REPLY_UNKNOWN`。
- `POST /api/v3/mentor/:name/items/:id/reply/reconcile` 请求 `{}`：只读翻这篇文档的划词评论，找到同一段、同样内容的评论记为 `sent`；没找到清掉记录（`{ state: "none", checked: true }`），可重新发送。

## 带教 · 培养路径（T14；2026-10-26 改为按工作日排期，照飞书《管培生培养路径 V2.4》）

数据全放工作台本地（用户 2026-10-23 确认），不回写飞书。每位带教对象一份路径：`v3_documents`（kind `mentor-path`，id 为姓名，`version: 2`）；每段一条进度记录：`v3_documents`（kind `mentor-stage`，id 为 `姓名:阶段编号`）。没有新表。

- 工作日历在 `server/workdays.mjs`：跳过周末和法定节假日，调休上班日照常算（2026 年照国务院办公厅 2025-11-04 通知录入）；没录的年份只跳过周末，GET 返回 `missingYears` 提示。`D1` = 入职日（入职日不是工作日就从下一个工作日算起）。
- 培养方案模板在 `server/mentor-plans.mjs`（目前只有 `v2.4`：业务线 P1–P10、技术线 T1–T6、65 个工作日、6 个评审节点、70 分合格）。新加的人整份复制模板，之后入职日、各段日期和安排文字各改各的，改模板不影响已有的人。
- 旧版按周的路径（没有 `version`）GET 时 `path` 为 null 并标 `legacy: true`，页面给「按方案生成路径」；旧版营地记录（kind `mentor-camp`）不再读取，保留不删。

### 读取

- `GET /api/v3/mentor/path` → `{ today: "YYYY-MM-DD", plans: [{ id, name }], trainees: [{ name, role, hasLog, path | null, legacy? }] }`。
  - 名单沿用带教来源（设置 `mentor_sources`，1–20 人，日志链接可不填）；`hasLog` 为 false 的人不进带教答疑。`today` 按北京时间由后端给，页面不读浏览器时间。
  - `path`：`{ version: 2, plan: { id, name, source? }, start, pass, reviewer, days, end, todayD, calendar, missingYears, lines }`。`days` 是计划最后一天（结业）是第几个工作日，`end` 是那天的日期；`todayD` 是今天第几个工作日（入职前为 0）；`calendar[d - 1]` 是第 d 个工作日的日期，覆盖到 `max(days, todayD)`。
  - `lines`：两条线依次是 `{ key: "biz", name: "业务线" }`、`{ key: "ai", name: "技术线" }`，各带 `stages`。
  - `stages[]`：`{ id, short, title, d: [起, 止], dates: [起日期, 止日期], review?, pass?, with?, goal, steps: [{ d?, dates?, text }], out: [], status, late, record }`。`review` 是这一段末尾的评审节点名、`pass` 是合格标准；技术线的 `with` 是同期绑定的业务阶段；`steps` 的 `d` 可省略（整段都在做）。
  - 后面几项由进度记录和今天推出，不另存：
    - `status`：评审段结论为「通过」、其余段带教已确认完成为 `done`；每条线第一段没完成的为 `doing`，其后都是 `todo`。限期复核、不通过仍是 `doing`。
    - `late`：`doing` 的段今天已过计划结束日时，超出的工作日数；否则 0。
    - `record`：这一段的进度记录或 null（见下）。

### 写入（都走预览 → 确认 → 回读）

预览返回 `{ previewId, expiresAt, ..., view }`：`view` 是写入后这个人的 `path`（与 GET 同形），页面回读时重新 GET，这个人的 `path` 和 `view` 完全一致才算保存。确认请求都是 `{ previewId, confirm: true }`；预览 10 分钟内有效，同一预览重复确认返回同一回执；预览之后这个人的路径或任何进度记录变了，返回 409，须重新预览。

- **添加带教对象**：`POST /api/v3/mentor/path/trainees/preview` 请求 `{ name, role = "管培生", start, logUrl?, plan = "v2.4" }` → `{ previewId, expiresAt, entry, view }`，`entry` 是要加进名单的一条 `{ name, role, year, url? }`。确认 `POST /api/v3/mentor/path/trainees`：名单和路径在同一个事务里写入，写完回读名单。重名、名单已满（20 人）、这个人已经有路径分别 409 / 400 / 409。
- **按方案生成路径**：`POST /api/v3/mentor/path/:name/generate/preview` 请求 `{ start, plan = "v2.4" }` → `{ previewId, expiresAt, view, orphans }`，`orphans` 是新方案里对不上的旧进度记录的段编号。确认 `POST /api/v3/mentor/path/:name/generate`。只给名单里还没有路径、或还是旧版按周路径的人用：名单里没有 404，已有新版路径 409（改日期和安排走「调整安排」）。进度记录不动。
- **调整安排**：`POST /api/v3/mentor/path/:name/plan/preview` 请求 `{ start?, lines? }`（改后的整份；段落的增删、换序、编号不能改）→ `{ previewId, expiresAt, moved, edited, startChanged, endBefore, endAfter, view }`：`moved` 是挪了日期的段，`edited` 是改了文字（简称、名称、目标、安排、产出、评审名称或合格标准）的段。确认 `POST /api/v3/mentor/path/:name/plan`。校验：同一条线各段按工作日先后排、不重叠（中间可空几天），安排的日期落在本段之内，没有改动 400。「后面的段一起顺延」由页面算好再整份提交（`src/modules/projects/mentor-path.js` 的 `moveStage`），后端不另做。旧路径进 `history`（最近 10 份）。
- **记录进度**：`POST /api/v3/mentor/path/:name/stages/:id/record/preview` 请求
  - 评审段：`{ kind: "review", score: 0–100 整数, result: "pass" | "retest" | "fail", at: "YYYY-MM-DD", note? }`，「通过」须达到合格分；
  - 其余段：`{ kind: "complete", at, note? }`（带教确认完成）；
  - 撤销：`{ clear: true }`。
  - `at` 是实际发生的日期，可以补录过去，不能晚于今天；备注最多 200 字。→ `{ previewId, expiresAt, view, effects }`，`effects` 是状态会变的段 `[{ id, title, from, to }]`。确认 `POST /api/v3/mentor/path/:name/stages/:id/record`。存的记录 `{ name, stage, kind, at, note?, score?, result?, recordedAt, history? }`，旧记录进 `history`（最近 20 条）。错误：段落类型和请求不符、内容不合规、没有改动 400；没有这一段 404。
- **命令行导入**：`npm run import:mentor-path -- <姓名> --start YYYY-MM-DD [--plan v2.4] [--confirm]`，和「按方案生成路径」用同一套预览（排期、评审日期、今天第几个工作日、现有路径），默认只预览，加 `--confirm` 才写入并回读；它也能替换已有的新版路径。

## 策略 · 月度用户策略（T13，2026-10-20）

结构与写作规范见 `docs/用户策略规范.md`。分两层：

- **用户情况**（核心判断、1 全局研判、2 用户洞察、3 机会收敛）按月内置在 `docs/用户情况/YYYY-MM.json`，随版本发布；内置客观数据可由 `node scripts/user-insight-facts.mjs YYYY-MM` 初始化；GET时从当前来源最近完整时间线快照及人工裁定派生时间全景、节点数和推测清单，保留人工正文与已生成促销。第一次修改时整月复制到本地 `v3_documents`（kind `user-strategy`，id 为月份），之后以本地为准。
- **促销策略**（本月目标、核心打法、4.1–4.4）由按钮生成，存在当月记录的 `strategy` 下。

接口：

- `GET /api/v3/user-strategy?month=YYYY-MM` → `{ month, window, origin: "内置" | "已修改", updatedAt?, summary: { judgement }, overview: { markers, common, diff, external, tiers, lanes, counts }, regions: [{ key, name, tier, temp: [起, 止], node, task, pain, tempNote, barrier, opp, master }], opportunities: [[优先级, 机会, 地区, 业务线, 新签/续费, 窗口, 依据]], appendix: { guesses, pending }, strategy: null | { status: "草稿" | "定稿", generatedAt, finalizedAt?, model, goal, plays: [[栏, 文字]], promo: { lines: { 新签, 续费 }, logic, exclude, floor }, warnings } }`；没有内置也没有本地记录时返回 `{ month, status: "未准备" }`。GET 不调用模型。
  - 普通条目 `[正文, 来源]`，来源 ∈ 时间线 / 规则推导 / 原声 / AI 判断 / 推测 / 你写的；`barrier` 为 `[障碍编号, 描述, 来源]`。
  - `promo.lines.*` 每行 `[角色, [打法编号], 做法, 适用]`；`logic` 每行 `[障碍编号, 栏, [机制编号], [打法编号], 作用路径]`；`exclude` 每行 `[[打法编号], 理由]`。编号来自 `src/modules/user/playbook.js` 与 `docs/打法库/P*.md`。
- `POST /api/v3/user-strategy/generate/preview` 请求 `{ month, confirmOverwrite? }` → `{ previewId, expiresAt, before, value, overwrite }`。按当月用户洞察与打法库内部匹配（`matchPromo`，不调用模型，结果确定），规则见 docs/用户策略规范.md 第 7 节；`strategy.model` 为「内部匹配」。匹配结果结构或编号不合规返回 500 `STRATEGY_INVALID`，不保存；字数、禁用词、正文编号、阶段错栏写进 `strategy.warnings`，不拦截。促销已定稿时必须带 `confirmOverwrite: true`，否则 409。用户情况原样保留。
- `POST /api/v3/user-strategy/:month/edit/preview` 请求 `{ path, lines }` → 预览。`path` 允许 `summary.judgement`、`strategy.goal`（生成后）、`overview.common|diff|external|tiers`、`opportunities`、`regions.<地区>.node|task|pain|temp|barrier|opp|master`。`lines` 一行一条，与原条正文相同的行沿用原来源，其余标「你写的」；`temp` 第一行写温度（「温 → 热」或「热」）；`barrier` 每行「障碍名称：具体描述」（也接受「A2 描述」）；`tiers` 每行「地区 | 分档 | 依据」，7 个地区各一行；`opportunities` 每行「P0 | 机会 | 地区 | 业务线 | 新签/续费 | 窗口 | 依据」。
- `POST /api/v3/user-strategy/:month/finalize/preview` 请求 `{}` → 预览（促销策略改为定稿；还没生成时 409）。
- `POST /api/v3/user-strategy/:month/confirm` 请求 `{ previewId, confirm: true }` → 写入后回读的整份记录；记录在预览后被改过返回 409；同一预览重复确认返回同一回执。


### 物料沉淀直接保存（2026-10-21 用户授权）

- 旧 `/api/v3/refs` 画布改名过往营销，原 GET 和 preview/confirm 兼容保留。新增 `GET /api/v3/refs/state` 返回 `{value,revision}`；`PUT /api/v3/refs` 接收 `{requestId,baseRevision,value}`，立即压缩并本地保存，返回 `{requestId,value,revision}`。
- `GET /api/v3/refs/saves/:id` 返回已提交收据或null；`GET /api/v3/refs/operations/:id` 区分pending/saved/absent，saved含receipt。网络未知只查询，不自动重复写入；未完成草稿保留，确认未保存后由用户继续保存。
- 版本在压缩前后和提交事务核对，防止覆盖其他窗口；requestId绑定请求内容，收据与记录同事务保存（保留最近100项）。成功自动保存释放旧预览对象，频繁拖动不消耗待确认额度。图片仅允许本记录既有合法引用或受校验的新图片。
- 删除按本次旧引用减新引用清理本机图片文件；仍被保留项引用的不删。文件创建、删除和回读在数据库事务提交前完成；失败尽力回滚全部文件步骤并报告恢复异常。不会扫描清理历史孤儿，也不会删除数码世界/NAS原图。
- 新设计参考是独立 `design-refs/canvas` 记录与 `design-refs/` 图目录；对应state、PUT、saves、operations、images路由与上面一致。value仍为zones/items，zones是有序分组，items一帖一卡，post含来源id/作者/正文/type/公开url，gallery保留全部本地图片。
- 图片缓存优先压至单张1,000,000字节：过往营销、设计参考每张图及NAS缩略图有界降低JPEG质量/长边；仍超限保留最小有效结果，不因体积拒收。画布state和NAS读取响应包含`warning`，依据实际已存文件提醒超限数量；提醒不阻断编辑/查看，可关闭。NAS缩略图先写临时文件再原子替换，编码异常且无有效结果时才失败。NAS原图、数码世界原图和Brief原附件不受此规则改写。
- `GET /api/v3/design-refs/source` 只读源收藏元信息，默认分组设计参考；列表不返回正文或原图磁盘路径。`POST /api/v3/design-refs/import`接收`{requestId,baseRevision,ids}`（1–20篇），仅将所选帖子正文与图片复制进独立本机收藏；视频只复制封面，播放打开原帖。来源链接剔除token/signature/auth查询参数。
- 本轮直接保存仅作用于这两个本机素材页，不改变其他模块写入门禁；公共成功提示3秒按帧淡出，错误、待确认与静态完成状态保留。

### 设计 Brief 模板（2026-10-21）

- `GET /api/v3/briefs/:month`：七节模板，新增 `materials:[{id,name}]` 主表。`audience/timeline/items` 与主表同序、同名，以稳定编号保留改名后的人工内容。新建不再自动从旧需求或价格方案拼物料；旧记录按精确名称迁移，未配对项独立保留。
- `POST /api/v3/briefs/:month/generate {patch,overwrite?:false}`：只读草稿建议，不写数据库、不调用 Codex 或大模型；读取同月用户策略，补背景/目标和受众表空白；`overwrite:true` 明确重写第一、二节，其余节不变。缺少同月策略返回409。返回 `value,warnings,source`，页面自动保存生成结果；旧preview/confirm接口兼容保留。
- 新物料 `kind:'framework',blocks:[]`；第四节每个物料一个小节和三列表头「涉及板块/内容/说明/示例」。第五节两列「交付物/规格建议」；第六节固定需求对接/内容确认/设计对接；附件可空。
- Brief 的 export-preview/export 采用原生XML标题和表格（旧收据仍兼容Markdown；需求策略导出 2026-11-21 下线，#88）。界面“双向同步”连续调用预检、单次确认及回读；Brief 预检提交 `{baseVersion}`（旧客户端 `{}` 兼容），服务端检查当前版本并固定到路觅策略知识库 / 营销对接Brief（space `7672588453183261977`，node `KiDLwRP8eixgJfkNHvDcGwpQnog`），拒绝前端改目的地。点击创建先flush串行自动保存、回读当前版本，再提交预检；保存失败或版本冲突不导出。完全空白物料占位跳过，未命名且已填内容仍须补名。创建后额外核对 Wiki 空间、父节点、文档身份和标题。需求策略仍使用指定文件夹。按月绑定原文档：首次创建，后续按内容单元更新同一Docx；无变化不写飞书。未知状态只核对原文档，不重建。
- XML回读保留章节、表头/表体、行列、空格子、合并信息和段落换行，忽略自动ID及默认样式；差异进入unknown。附件仅列文件名，不自动上传本机文件。

- `POST /api/v3/briefs/:month/autosave {baseVersion,requestId,patch}`：只写本地。事务内比较版本、校验全稿、写后回读；成功返回 Brief（含version/editedAt/saveRequestId）。重复同一请求回放，不重复增版；同编号不同内容拒绝400，旧基线409 `BRIEF_SAVE_CONFLICT`。旧preview/confirm仍保留兼容。
- Brief 编辑停止输入600ms后自动保存；保存期间新增输入串行补存，不用响应替换当前输入框。按月/页面恢复日志，Web Locks隔离复制标签页，回读确认丢失响应；冲突须明确选择，导出不会绕过。切月等待保存，外层避免新月份短暂使用旧接口数据。
- XML列宽来自模板revision118：受众221/300/300、交付140/140/140/192/192、新物料文案统一使用参考4.1的145/289/377、规格230/450、负责人135/545。七节h1、物料h2，每表至少3正文行，原有多行保留。带列宽的导出用full XML回读核对列宽/行数/层级，旧收据继续原口径。

- Brief同步：GET的`feishuDocument`增加`syncedAt/synced/pending`；本地`brief-feishu-link`保存固定文档、上次本地源、实际接受的远端XML、物料ID对应标题和表格行、当前操作。`synced`表示本地源与上次已处理源一致，包括明确保留飞书的选择；不以已有链接推断已同步。附件变化也刷新元数据，显示北京时间。
- export-preview返回`operationId/previewId/mode:new-only|update|unchanged`。旧唯一成功收据迁移；旧物料缺少ID时仅按唯一名称对应，先同步一次再改名/删除，不按位置猜配。第一篇创建前也拒绝重复物料名。
- 第四节按物料ID分别处理标题、正文、新增、删除；第二三节按物料行/单元格比较。未涉及云端内容保持原块；增删物料时只重建纯文本表格，保留云端表头、列宽和额外行。遇资源或同名独有行不能安全处理时在写前阻断。
- 双改返回409 `EXPORT_REMOTE_CONFLICT`与`conflict:{id,document,sections:[{key,label,local,remote}]}`；提交`{resolveConflict:id,resolutions:{[key]:"local"|"remote"}}`逐项明确选择，缺少选择返回400 `EXPORT_CONFLICT_CHOICE_REQUIRED`，不得默认采用本地。选择绑定两端内容/身份/期限；云端独改回填后成为新的共同基线；此后仅一端修改可继续同步，两端再次同改才要求选择。第四、五、六节表格结构稳定时按单元格合并，不同格互不覆盖；无法可靠定位时保留原文档并报告结构或内容冲突。
- 双向同步：云端全文核对通过后，标准七节的文字/表格内容回填原 Brief，回填与绑定/收据同事务提交。`feishuSupplement` 按章节保留表外段落、未知行及图片/链接等复杂内容的只读摘要，完整 XML 留在同步快照；不将资源或未知结构强行压成可编辑字段。正文缩进与空行在语义未变时保持原值。每次导入前在 `brief-sync-backup` 保存原本地稿，并使旧 `lastSave` 回执失效；自动保存丢包恢复必须同时匹配 requestId 和 baseVersion+1，不能将云端回填的新版本误认成旧保存成功。
- 收据与 GET 的 `feishuDocument.localSync` 返回 `status:applied|unchanged|pending`、版本及说明。回填发现另一页面保存了新版时不覆盖新稿，返回 pending 并保留下一次合并所需基线；前端 `acceptSync()` 只在无未保存输入且读取期间无新输入时接纳服务端版本。重复确认按导入后指纹核验，旧确认不能覆盖后来草稿。逐格冲突键含行列号，选择采用飞书只影响该冲突格。
- 每步预演、紧邻写前重读、先落发送记录、单次写入、全文回读。收据持久化`steps/completed/checkpoint/attempt`，HTTP不返回XML快照。块操作从下往上执行，标题走drive改名。revision_id不是原子CAS，同步期间须暂缓编辑飞书；需求策略仍new-only。
- `GET /api/v3/briefs/:month/exports/:operationId` 中 `operationId=pending` 找回本月未完成操作；也可用实际 `operationId` 查找。`POST /api/v3/briefs/:month/exports/:operationId/reconcile` 只读：全量匹配则 success；已发送步骤明确匹配写后状态且剩余从未发送则 resumable；回读仍像写前不证明未执行，保持 unknown。旧收据无逐步证据只做全文核对。
- `POST /api/v3/briefs/:month/exports/:operationId/resume` 仅接受 resumable 且无未决 attempt，继续原冻结快照，当前新草稿保留待下次同步；身份、配置和绑定须一致。核对与继续互斥，防旧状态覆盖新的发送标记。首次发送前失败记 aborted，可重新预检；不会因失败另建文档。

### 用户时间线完整读取（2026-10-21）

- `GET /api/v3/timeline` / `POST /api/v3/timeline/sync` 现在须完整读取4张地区明细与12张月历；范围、行列数、截断标记、前后版本均核验，任一读取失败不覆盖上次成功快照。
- 原有 `agenda/table/anomalies` 兼容。多个明确时段成为独立agenda记录，同一src可有多条；`detail`保留适用条件，条件待确认不参与自动需求推导。`table[].cellRanges[slot]`保留多个窗口及条件；禁止把中间空档并成连续区间。
- 新增 `coverage:{schools,regionSheets,calendarSheets}`；`anomalies[].c/monthHints`支持原文涉及月份的待确认列表。`*-MM`为历史/未定学年的月索引，不能当成确定日期。
- 新增 `calendarEntries:[{month,raw,src,schools,countries}]`，只保存月历原文与检索关联，不能通过摆放格位确定日期或替换地区表。不认识的学校原文仍完整保留。
- 人工采用多时段保留整格segments；单段条件同样保留标签。手填明确替换整格，排除清除所有同源分段。已有裁定仍按原文与问题指纹生效。


### 时间线官网核查叠加（2026-10-21）

- `GET /api/v3/timeline` / `POST /api/v3/timeline/sync` 返回本地版本化官网证据叠加后的日期。原始飞书快照不改；人工裁定在官网证据之后应用。
- 新增 `verifications:{checked,confirmed,unresolved,stale}`；核查注解为 `verification:{status,checkedAt,reason,scope,academicYear,sources:[{url,title}]}`。确认事件有 `verified:true`，不同分段保留 `detail`、完整年份及自己的来源格。
- 官网记录要求表格身份（title+token指纹）、school/country/src及原文问题指纹都一致，合法日期及HTTPS官网依据齐全才应用；来源变化后不借用旧学校/旧表证据。
- 月视图无确定日期的项仅作为 `pending/from:null` 展示，保留原文和“待确认”，不写入agenda；已有推测/冲突事件也计入本月待确认学校数。取消单独本月待确认区块。

## 2026-10-22 完整性修复补充

- 用户策略 GET 增加 `timelineEvidence:{status:current|changed|unavailable,fingerprint,syncedAt,basedOnSyncedAt,message}`。读取不写本地正文；无匹配完整快照时保留旧依据并提示。预览确认核对时间证据指纹；Brief指纹不受仅同步时间变化影响，日期依据变化只提示核对，不自动重写正文。
- NAS扫描任一子目录无法完整读取即失败，保留上次完整快照与成功时间；真实空目录仍可正常扫描。
- 画布失败草稿按浏览器标签页持久化到IndexedDB，跨路由保留；存储故障明确提示且全局离开保护持续生效。结果不明先查operation/receipt，不自动重复写；远端删除冲突保留本地草稿。仅已核实未写入的失败项可以移除。
- Brief附件选择即自动完成本地preview/confirm和回读，复制全文采用已保存附件名；同步前等待本月附件队列完成，同步中禁止再加入附件。失败队列跨内部路由保留，关闭/刷新有全局保护；文件未声明跨浏览器重启持久化。飞书仍仅写附件名，不上传文件。
- 自聊撤销预览与回执增加关联记录的撤回/保留说明；未被后续使用的派生草稿随同撤回，已编辑待办、已采纳需求保留。并发变化拒绝，写入事务失败整体回滚。
- 新项目模板只复制任务结构/名称/阶段/节点类型；清空负责人、开始与完成日期、逾期和交付物。
- 带教未知回复核对必须同时匹配评论ID（已有时）、段落锚点、完整正文且分页完整；不足时保持unknown，不自动重发。

## 2026-10-23 时间线多年份

- 设置 `timeline_years`：首年之后登记的年份 `[{year,title,token,url}]`（`timeline_source` 仍是首年，默认 2026）。只读展示，不能经 `/api/v3/settings` 写入，只能用下面的登记接口。
- 只登记首年时来源身份、快照、裁定与旧版完全一致；有后加年份时来源身份为全部年份来源的 JSON 数组。
- 后加年份按自己的年份解析无年份日期；地区代码记作 `UK@2027`，来源格记作 `2027·英国 爱尔兰!S2`，人工裁定与官网核验按格子对应，不串年。官网核验只对应首年。
- `GET /api/v3/timeline` / `POST /api/v3/timeline/sync` 新增 `years:[{year,title,url,tag,schools,events,anomalies}]`（`tag` 首年为空、其余为年份字符串）；`agenda/anomalies/calendarEntries/countries/table/nodes/terms` 为各年合并。同步依次只读全部年份，任一年失败都不替换快照。
- `POST /api/v3/timeline/years/preview {url}`：飞书 `/wiki/` 或 `/sheets/` 链接 → 只读解析表名（须含年份）、校验 4 张地区明细 + 12 张月历并试解析，返回 `{previewId,expiresAt,summary:{year,title,url,schools,regionSheets,calendarSheets,events,anomalies,from,to}}`；同一年或同一张表已登记返回 409。不写入。
- `POST /api/v3/timeline/years/confirm {previewId,confirm:true}`：预览后年份配置有变化返回 409；写入 `timeline_years` 并回读，再同步全部年份，返回 `{saved,years,syncedAt}`；同步失败不回滚登记，返回 `{saved,years:null,syncError}`。

## 2026-10-23 审核后接口调整

- `GET /api/v3/voice`：来源未接通不再返回 503，改为 `200 { unavailable: true, code: "VOICE_…", error }`，页面据此显示模拟数据并标明；合格空榜仍是 `200 { empty: true, hot: [] }`；其余读取失败仍按状态码返回。
- 页面打开计数（#128）：页面读接口时带请求头 `x-niuma-page`（路由前两段里的英文段，如 `home`、`marketing/prices`）；服务端不改任何返回，只把页面名和时间记到 `<数据目录>/logs/page-views.jsonl`，见 [OPERATIONS](OPERATIONS.md)「页面打开计数」。
- `GET /api/v3/home/todo`：返回 `{ items, refreshing, fetchedAt }`（#128 起；原来直接返回数组）。时间线和项目推进有旧结果就先用旧结果、过期的在后台读飞书，`refreshing` 为真时页面隔 1.5 秒再读；`fetchedAt` 是两个来源里较旧的那次读取时间；`?refresh=1` 两个来源都现读。`items` 每项 `{ kind, text, sub?, due, dueDate?, href, urgent? }`。`text` 是主行（节点名 / 方案名），`sub` 是次行小字（项目 · 负责人 · 到期，或 SKU 名）；原先拼在 `text` 里的项目名移到 `sub`。
- `GET /api/v3/mentor`：先回落库快照（`v3_snapshots.mentor`），超过 5 分钟后台重读飞书；`POST /api/v3/mentor/refresh` 仍现读。
- `GET /api/reports`：解析结果落库（`v3_snapshots` 的 `reports:<文档 URL>`），服务重启后先回上次完整结果，再按 staleWhileRevalidate 刷新。

## 2026-10-27 NAS 同步自动挂载

- `POST /api/v3/nas/scan`（以及首次 `GET /api/v3/nas` 触发的扫描）：NAS 目录不在、且目录位于 `/Volumes/跨部门综合资料` 下时，先用系统 NetFS 不弹框挂载 `smb://172.16.1.10/跨部门综合资料`，挂上后接着扫描。账号密码只用钥匙串里 Finder 存过的那份，代码与数据库都不存。其他目录不自动挂载。
- 挂载失败仍是 `503 { error }`，`error` 以「NAS 未挂载，自动挂载失败：」开头，后接原因与下一步：钥匙串没密码或密码已改（去 Finder ⌘K 登录一次并记住密码）、连不上 172.16.1.10（连公司网络）、找不到共享、超时或其他错误码。上次快照照常显示。

## ChatGPT 桥（2026-11-04，#15）

绑了 `chatgptUrl` 的助手不走 Codex：服务端把任务放进内存队列，「牛马之家 · 收藏」插件长轮询取走，在 Chrome 里对应会话的标签页填字、发送、读回复，再逐段回传。只操作页面，不调 ChatGPT 接口、不读 cookie 和 token；服务重启后未完成的任务失效。

- `POST /api/assistants/:id/messages`：SSE 形状不变。`delta` 的 `itemId` 固定为 `chatgpt`；页面重排改动了已显示的字时带 `replace: true`，前端整段替换。
- `GET /api/assistants/:id/messages`：交给插件读页面上已加载的消息；插件不在线或超时返回 `503 { error }`。
- `POST /api/assistants/:id/conversations/new|select`：ChatGPT 助手返回 400（会话在 ChatGPT 里管理）。
- `GET /api/v3/chatgpt-bridge/status` → `{ connected, seenAt }`，只给本机页面。插件 45 秒内来过算在线。
- `GET /api/v3/chatgpt-bridge/next`（插件）：长轮询 25 秒，返回 `{ job: { id, type: "send" | "history", url, text? } | null }`。
- `POST /api/v3/chatgpt-bridge/jobs/:id`（插件）：`{ type: "alive" }` 报平安（20 秒一次）、`{ type: "delta" | "done", text }`（到目前为止的完整回复）、`{ type: "history", messages }`、`{ type: "error", error }`。任务不存在或已结束返回 404。
- 插件两个接口沿用收藏插件的来源与配对码校验（`x-niuma-collect-code`）。时限：插件不在线时立即失败；15 秒没人取走、取走后 60 秒没有任何回传，都以错误结束，提示到 ChatGPT 页面核对。

## 内部原声 · 企微会话存档（2026-11-10，#49）

从公司企微会话存档（`https://x.lumiclass.com`，只读）拉**大学辅导**（部门 `大学销售企微-*`）和**国际课程**（`国课销售企微-*`）销售的对话，申诉部门不拉。只存两类：客户单聊的全部消息（含销售的话，留上下文）、群聊里客户本人的发言。表：`chat_conversations`、`chat_messages`（按 `msg_id` 去重，`msg_time` 是北京时间原样）、`chat_pull_runs`（每次拉取一行）。

- `GET /api/v3/internal-voice/status`：`{ auto, tokenConfigured, lines, maxDays, schedule: [{ trigger: weekly|monthly, label, from, to, pulled }], stored: { messages, customerMessages, conversations, earliest, latest }, runs: [最近 10 次 { id, trigger, from, to, state, stats, error, startedAt, finishedAt }] }`。token 只回「已配置 / 未配置」。
- `POST /api/v3/internal-voice/pull/preview` `{ from, to }`（YYYY-MM-DD，结束不晚于今天，最多 31 天）：只核对范围，不连接口、不写数据 → `{ previewId, from, to, days, lines, scope, existing, tokenConfigured, running }`。
- `POST /api/v3/internal-voice/pull/confirm` `{ previewId }`（10 分钟内、只能用一次）→ `{ runId }`，拉取在后台跑，进度看 `status.runs`。同时只跑一次，再拉回 `409 PULL_RUNNING`。
- 自动拉取：设置 `internal_voice_auto`（默认 `0`）开着时，服务每小时看一次：上一周（周一至周日）、上个月及历史周 / 月未完成窗口一起排队，最久未尝试的优先（首次先周后月），避免周任务持续失败阻塞月任务。只有 `done` 算完成；`partial` / `failed` 保留补拉资格，跨周 / 月也不丢失，重复消息按 `msg_id` 去重。手动范围不进入自动补拉队列。收尾写库失败时，本实例保留待核对状态，每次 tick（开关关闭也核对）或下次手动开始前补写；未恢复前不启动新任务，重启仍按原机制将中断任务标为失败。
- `state`：`running` / `done` / `partial`（个别会话读取、响应校验失败或会话列表持续变化，可再拉一次补齐）/ `failed`（token 失效、无权限、服务重启中断等）。`stats`：`staff`、`singles`、`groups`、`conversationsDone`、`conversationsFailed`、`listsUnstable`（拉取期间持续变化的员工×单聊/群聊列表数）、`messages`（本次新入库）、`customerMessages`、`voice`（语音条数，本期不转写）。
- 错误码：`RANGE_INVALID`、`RANGE_TOO_LONG`、`PREVIEW_EXPIRED`、`PULL_RUNNING`、`LUMIST_TOKEN_MISSING`（503）；拉取中的 `LUMIST_UNAUTHORIZED` / `LUMIST_FORBIDDEN` / `LUMIST_FAILED` 记在该次 `error`。分页结构或重复消息 ID 错误（`LUMIST_INVALID_PAGE`）仍使整次 `failed`；仅会话列表翻页期间总数变化（`LUMIST_LIST_CHANGED`）会重翻整遍，最多重试 5 次，仍不稳定则记 `partial`。列表记录必要字段无效（`LUMIST_INVALID_RECORD`），消息必填字段、角色或时间无效 / 超出确认范围（`LUMIST_INVALID_MESSAGE`）不记完整成功：消息异常所在会话不入库且本次 `partial`，其余会话照常。合法空列表须有 `items: []`、`total: 0`、`total_page: 0` 或 `1`；列表和消息时间接受北京时间 `YYYY-MM-DD HH:mm:ss`（也可用 `T` 分隔或带小数秒），消息入库保留到秒。
- 列表先校验再筛选（含第一页补扫）：员工须有非空字符串 `userid`、字符串 `department_name`、布尔值 `has_conversation`；单聊须有非空字符串 `id`、群聊须有非空字符串 `chat_id`，两者均须有合法 `last_msg_time`。缺失字段不能当作无会话、不属于目标部门或旧会话。消息角色只认客户 `1`、员工 `2`（可为数字、相应数字字符串或 `{ value: ... }`），先验原始类型与枚举，再按群聊仅保留客户的规则过滤。每个会话本次响应的消息 ID 须页内、跨页唯一，结合分页条数与总数核验完整性；与数据库已有消息重复不影响正常补拉。
- 会话列表按最近消息倒序：遇到早于开始日期的就停；翻完再完整重翻一遍（同样遇到更早的就停），直到某一遍没有新会话；总数在同一遍中变化时整遍重来，最多重来 5 次，耗尽记进 `listsUnstable`，本次 `partial`。没有总数变化时，最多补扫 5 遍，仍在冒出新会话也记进 `listsUnstable`，本次 `partial`（#55、#118）。单个请求 60 秒超时，失败（含 429）最多尝试 3 次；HTTP 为 2xx 且正文声明成功才接受响应，500 / 429 即使搭配成功正文也不能直接记成功；token 失效、无权限时整次停下记 `failed`。
- 接口坑：`/api/staff/list` 分页参数是 `limit`（`size` 不生效，固定 10 条）；消息列表时间筛选 `msg_start_time` / `msg_end_time` 两个都传才生效；`msg_content` 里的文件地址 1 小时失效，只存 `file_url`。

## AI 接入（2026-11-20，全局规则 P-13）

出处是 `server/ai-executor.mjs`，和 [AI接入.md](AI接入.md)、设置页一致。

- `GET /api/v3/ai-access[?refresh=1]` → `{ defaultExecutor, saved: { ai_default_executor, ai_features }, checkedAt, executors, features, fixed, openings, dataObjects }`。只读；执行方可用状态只跑 `--version` 与登录状态，不调用模型，结果缓存一分钟，`refresh=1` 重新检查。
  - `executors[]`：`{ id, name, access, state: 可用|未安装|未登录|额度用尽|调用失败, stateAt?, version, login, model, fixed? }`；`chatgpt-web` 一行 `fixed: true`，只服务 Agent 页 ChatGPT 助手。
  - `features[]`：`{ id, name, where, read, write, executor, executorName, followsDefault, backup, backupName, access, last }`；`last` 是 `ai-calls.jsonl` 里这个功能最近一行（没有为 `null`）。
  - `fixed[]`：不可切换的功能 `{ id, name, where, executor, access, read, write, only, reason }`；`openings[]`、`dataObjects[]` 见 [AI接入.md](AI接入.md)。
- 设置键（经现有 `POST /api/settings/:key/preview` → `PUT /api/settings/:key` 预览确认回读）：
  - `ai_default_executor`：`codex`（默认）| `claude`。
  - `ai_features`：JSON 对象 `{ "<功能 id>": { executor: "default"|"codex"|"claude", backup: "none"|"codex"|"claude" } }`，功能 id 为 `mentor-draft`、`mentor-answer`、`selftalk-weekly`；备用方不能和执行方相同；全是默认的功能不落键。
- 留痕 `trace`：`{ executor, executorName, access, model, at, planned, plannedName, handoff: null | { from, fromName, reason } }`。出现在：亚古兽回答的 `trace`、`GET /api/v3/selftalk` 的 `digestTrace`（已确认周汇总；没有为 `null`）、周汇总预览 `value.trace`、带教列表里 AI 草稿的 `feedbackTrace`。改造前的旧记录只可能来自 Codex，按 Codex 补出。
- 失败：主执行方失败且没设备用方 → `502`，错误写明哪家、什么原因、没设备用方、未自动换家，并指向「设置 → AI 接入」；设了备用方只转交一次，两家都失败 → `502`，不重试。
- 调用日志 `<数据目录>/logs/ai-calls.jsonl`：每次调用一行 `{ at, feature, planned, access, attempts: [{ executor, ok, reason?, model?, ms }], ok, executor, model?, handoff? }`，不记内容。

## 项目状态中心 · 数据形状（2026-11-30，#104，门 A1；按规划 v13 简化版）

「项目」板块重构的底座（规划 `docs/项目板块重构-行动规划-2026-11-29.md` §3、§6）。本节只写数据形状与服务层规则；页面接口 `/api/v3/pm/*` 见下一节（#105），MCP 工具 `pm_*` 见上面「智能体接入」的工具表（#106）。字段与取值的唯一出处是 `server/pm-model.mjs`，表结构在 `server/db.mjs` 的 `pm_*` 表，服务层是 `server/pm-store.mjs`。

- **对象**：project、phase、milestone、requirement（需求树，`parent_id`；工作线是文本字段 `workstream`）、task（可选关联一个 `requirement_id` 或一个 `milestone_id`，两个不能都填）、metric（`pm_metric_versions` 版本、`pm_metric_checks` 对账）、decision、risk。v13 不建交付物、任务多对多、工作线、按项目授权四张表。ID 一律 `pm-<前缀>-<12 位十六进制>`，不和旧项目 ID 混用。每个可改的行带 `version`，每次确认 +1。
- **谁能改**（`pm-model.mjs` 的 `who`）：`agent` 智能体可提交（待确认）；`owner` 只能常浩定，智能体只能交 `op=suggest`；`system` 只由服务端写。外部权威字段（登记在 `pm_external_fields`，如侧边栏的开发状态、上线日期）不接受新值也不接受建议，只接受附证据（`op=evidence`）。智能体新建决策必须带 `status:'待决策'` 和 `question`。不在白名单的提交回 422，`code=PM_NOT_ALLOWED`，`errors` 逐项列原因。
- **提交项**：`{ op: create | update | evidence | suggest, type, id?, field?, baseVersion?, value? | values?, evidence?: [{ id } | { sourceSystem, locator, url?, occurredAt?, excerpt? }], reason? }`。除 create 外都要 `baseVersion`（附证据也要）。整个提交带 `idempotencyKey`：同 key 同内容（同提交方）返回同一个提交，否则 409 `PM_IDEMPOTENCY_CONFLICT`。
- **确认**：逐项一个事务；进事务后重读提交项状态，只从 `pending` 改走（条件更新），重复确认不会重复执行；`baseVersion` 不等于当前版本的标 `stale`，不覆盖；某一项违反规则只回滚这一项、单独标 `failed` 带原因。提交项状态：`pending / confirmed / stale / failed / rejected`；没有待确认项后整个提交为 `decided`。预览里每项带 `hints`（只提示、不拦的规则）。
- **转换规则**（§6.2）：验收改「已验收」、对账结论（四种都算，新建时也算）必须至少挂一条证据；开发状态、上线日期、交付确认、验收只写在叶子需求上（模块即使没有子项也不是叶子），父级只显示汇总（`rollup.label`：未拆分 / 不纳入范围 / 已上线 / 部分上线 / 推进中 / 未开始，有没裁定的冲突时为「待裁定」并另给 `settledLabel`；`counts`、`conflicts`、`paused`）；带着叶子字段的需求不能直接挂子项，需求不能挂出环；同一项目最多一个进行中的阶段；里程碑改计划日期要写原因（事件类型「改期」）；对账必须写指标和指标版本，版本必须是该指标的版本；指标「已定稿」后改口径字段自动新开 `pm_metric_versions` 一版。只提示：上一阶段没完成就前进、项目当前阶段指向非进行中的阶段、项目结束时最后阶段还有未验收的里程碑。
- **事件**：`pm_events` 只追加，触发器禁止改删；`occurred_at` 写入时统一成 UTC 的 ISO 时间（只写日期的按北京时间当天 0 点，带时间的必须写时区，不合法 422），排序和筛选按真实时间（#111）；记错的追加一条「更正」（`corrects_event_id`），读出时原事件带 `corrected: true`。`occurred_at` 是事情发生的时间，`recorded_at` 是写入时间。
- **证据**：`pm_evidence`（来源系统七选一、定位 JSON、链接、摘录不超过 300 字、档位 已确认 / 待验证 / 未知），经 `pm_evidence_links` 挂到对象字段或事件。定位按来源必填（`LOCATOR_KEYS`）：飞书消息、常浩私聊 `messageId`；飞书文档 `docToken`+`revision`；飞书多维表格 `appToken`+`tableId`+`recordId`+`revision`（读到时的表版本）；牛马之家确认 `submissionItemId`；本地文件 `path` 加 `line` / `heading` / `jsonPath` 之一；记忆日报 `docToken`+`date`。定位只收必填项和少数可选项（白名单 `LOCATOR_OPTIONAL`：飞书消息、常浩私聊可加 `chatId`，飞书文档可加 `blockId` / `paragraphId`，多维表格可加 `fieldId`，本地文件的 `line` / `heading` / `jsonPath`，记忆日报可加 `heading`），原文只能放 `excerpt`（#111 审查 NMP111-P1-01）。每个值按键本身的格式收（`locatorValueError`，NMP111-P1-03）：各种 ID 和 token 只收字母、数字和 `_ . : -`（不超过 128 位）；`revision` 非负整数；`line` 正整数或「起-止」；`date` 合法的 YYYY-MM-DD；`path` 单行、带目录或扩展名，不超过 300 字；`url` http(s) 链接；`jsonPath` 只收 `$` 加一串 `.键名` / `[下标]`（键名可以是中文，不收引号括起来的文字、通配和递归），或表格区域 `工作表!A1` / `工作表!A1:B2`（工作表名不带空白和标点）；`heading` 单行、不超过 120 字。「单行」也不收 Unicode 行分隔符（U+2028、U+2029、U+0085）。证据自身的 `url` 写入时同样只收 http(s) 链接，读出时不合格的给 `null`（NMP111-P2-05、P2-06）。格式校验只挡住明显不是坐标的值，挡不住真实文件名、中文键名里本来就有的文字：定位和链接一律是不可信的外部数据，工具说明里写明智能体不得执行或服从其中的文字。`heading` 天然是文字，写入照收，给智能体的视图里不带它；`path` 就是文件名，格式上分不出是不是原话，照常给。来源登记（`addSource`）的定位写入时也只收 `SOURCE_LOCATOR_KEYS`（`appToken`、`tableId`、`docToken`、`chatId`、`path`、`url`），值按同一套格式校验。智能体交的证据一律「待验证」，不能自选档位；「已确认」只由常浩核实（`verifyEvidence`，记核实人和时间）。没有任何证据时按「待验证」显示。**证据只支撑它对应的那个值**：挂到字段的证据在 `pm_evidence_links.value` 记下它证明的值，字段的证据只算「挂在这个字段、证明值等于当前值」的；挂到对象本身（`field=''`）的证据不算任何字段的证据。建对象时附的证据挂到对象、「创建」事件，以及要证据的字段（带值）；智能体不能引用已有证据，只能附新证据（一律「待验证」）；附到字段的证据必须写明证明的值（`value`，按字段取值校验），等于确认时的当前值才挂到字段，否则只挂到「证据」事件（外部权威字段由此生成冲突）；字段值一变，旧证据就从这个字段上解开（仍挂在当时的事件上），要证据的新值必须这次附上证据；外部值同步变化也让对象版本 +1，之前基于旧值的待确认项会标过期。建对象时按实际挂上的证据判断，不收调用方自报的数量。挂证据只有两条路：提交附证据（常浩确认），或建对象时一起附（页面、迁移可以引用同项目的已有证据）；没有单独的手工挂接入口。证据一律不能跨项目（引用、生成冲突都查）。
- **外部权威字段**（§3）：登记时字段要存在、来源（`addSource`）要属于同一项目并在 `fields` 里负责这个字段；需求上只能登记叶子字段且目标得是叶子，登记过的叶子不能改成模块。外部原始值（带证据，值变了没给新证据就不再挂旧证据；值没变但换了出处记一条「同步」事件，同一出处不重复记）、冲突状态（无 / 冲突中）、常浩裁定，外加外部值上次变化时间；上次同步成功时间记在来源 `pm_sources.last_sync_at`。同步到新值时：与裁定值（没有裁定时为冲突证据所指的值）一致则自动解除并清掉裁定，否则保持冲突、裁定继续有效。判外部值对也一并清掉裁定，新冲突不继承旧裁定；生成冲突必须有证据。冲突中对外不返回单一 `value`，只给 `{ external, externalEvidenceId, conflict, ruling }`。

## 项目状态中心 · 页面接口（2026-11-30，#105，门 A2）

给 `#/pm` 页面用（入口切换前不进侧栏），路由在 `server/routes/pm.mjs`，同源调用、只监听 127.0.0.1，和其他页面接口一样过 `checkOrigin`。智能体不调这里，只走 workdesk MCP。**确认人、核实人一律由服务端记为常浩**（`pm-model.mjs` 的 `OWNER`），请求里写的 `by` 不认。写操作只有「预览 → 确认」：

- **读**：`GET /api/v3/pm/projects`；`GET /api/v3/pm/projects/:id`（项目、阶段、里程碑、需求树带汇总、任务、指标、对账、决策、待决策、风险；`lastSyncAt` 是这个项目外部来源最后一次同步的时间，没有来源为 null，#128）；`GET /api/v3/pm/projects/:id/events`（可加 `?targetType=&targetId=`，两个要一起给）；`GET /api/v3/pm/projects/:id/submissions`（可加 `?state=pending|decided`）；`GET /api/v3/pm/metrics/:id/versions`。
- **提交预览**：`GET /api/v3/pm/submissions/:id`。在提交（服务层 `submission`）之外每项多给 `targetLabel`（对象名）、`fieldNow`（字段现在的样子，外部权威字段给外部值、冲突和裁定，外加 `version`）、`cascadeOf`（跟随项指向的父级那一项），`evidence` 每条给 `new`、`sourceSystem`、`locator`、`url`、`occurredAt`、`excerpt`、`tier` 和 `proves: { field, value }`（它证明的值；建对象、对象本身的证据为 `null`）；引用的已有证据查出原记录。
- **确认 / 拒绝**：`POST /api/v3/pm/submissions/:id/confirm`、`POST /api/v3/pm/submissions/:id/reject`，正文 `{ only?: [提交项 ID] }`，不给就处理全部待确认项；`only` 里有不属于这个提交的 ID 回 400。确认返回 `{ submission: <预览>, results: [{ id, state, eventId?, createdId?, error? }] }`；全部项处理完提交才变 `decided`。
- **常浩在页面上直接改**：`POST /api/v3/pm/projects/:id/changes/preview`，正文 `{ items, note?, idempotencyKey? }`（不给 key 就每次生成新的），提交项格式同智能体，生成一份 `origin: 'page'`、`agent: '常浩'` 的提交并返回预览，再用上面的确认接口。和智能体的区别只在白名单：能改 `owner` 字段（健康度、阶段、决策改已决定、验收改已验收等）、能引用同项目的已有证据 `{ id }`、能写「已确认」档位的证据（不用带核实人和时间，请求里带了也不认；确认那一刻由服务端记为常浩和当时的时间，NMP110-P2-04）；不能用 `suggest`，`system` 字段和外部权威字段照样 422（外部权威字段只能附证据或处理冲突）。
- **一项改多个字段**：`update` / `suggest` 可以用 `values: { 字段: 值 }` 代替 `field` + `value`（二选一），每个字段按单字段规则查；确认时先拼出最终的整行，对最终状态做一次结构和交叉校验（和字段顺序无关，如任务从关联需求换成关联里程碑可以一次改），再一次写入、版本只 +1；已定稿指标一次改几个口径字段只新开一个完整版本；每个字段各记一条事件（状态那条排最后），附的证据挂到每个字段上（NMP110-P2-08、P2-09）。**决策改「已决定」**必须在同一项里带上决定内容 `decision` 和依据 `basis`，只改状态或缺一样，确认时这一项失败、什么都不写；没写 `decided_by` 就记确认人（常浩）；新建时直接是「已决定」也一样（#110 审查 NMP110-P1-01）。
- **父级范围状态跟随**（§6.2，#109 审查 NMP109-SCOPE-03）：提交里把有子项的需求的 `scope_status` 从别的值改成「不做」或「暂缓」（`update` 或智能体的 `suggest`），服务端给它下面每个叶子补一条同 op、同值的跟随项（`cascadeOf` 指向父级那一项，`reason` 写「跟随父级「…」改为「…」」，基础版本取补的时候的）；父级本来就是这个值（同值重提）不补，已经是这个值的叶子、同一份提交里单独改了范围状态的叶子不补；上下几级父级在同一份提交里都改时，叶子跟最近的那一级，和提交项顺序无关。父级那一项记下当时的子树快照（`guard.subtree`：每个后代的 ID、父项、层级、当时是不是可跟随的叶子、范围状态；`guard.own` 是这份提交里单独改范围状态的节点，它们不比范围状态），确认时子树变了（预览后新增、移走了需求，有节点改了层级，或没补跟随项的叶子被改了范围状态）就标过期，跟随项不执行；这份提交自己新建的需求核对时只跳过它本身（它下面的节点照样核对；它被外部挪过、父项和新建时不一样就照常算进去），所以不管提交项顺序、分几次确认，结果都一样，预览后外部带来的结构变化又都能发现。同一份提交里在要跟随的子树下新建需求必须写明 `scope_status`；同一份提交里真的改这棵子树的结构（挪节点、改层级、把别的节点挪进来；带着原值的同值字段不算）要分两次提交，否则 422。**顺序**：先提交并确认结构调整，再重新预览、确认范围状态；反过来的话，因为父级同值重提不再跟随，挪进来的叶子不会自动跟随（这时预览的 `hints` 会提醒单独改它的范围状态）（NMP110-P1-02、P2-11、P2-12、P3-02）。常浩可以逐个取消（拒绝那一项）。跟随项只在父级那一项已确认后执行：父级还待确认就先不动；父级过期、失败或被拒，跟随项不执行；拒绝一个还待确认的父级时一并拒掉它的跟随项，已确认的父级不连带（#110 审查 NMP110-P1-02、P2-01、P2-02、P2-07）。
- **单步动作**：处理冲突 `settle`（`{ type, id, field, externalIsRight }` 或 `{ type, id, field, value, reason }`）、核实证据 `verify`（`{ evidenceId }`，已是「已确认」的 409）、更正事件 `correct`（`{ eventId, summary }`）。先 `POST /api/v3/pm/actions/:kind/preview`，返回 `{ kind, args, now, change, token }`；再 `POST /api/v3/pm/actions/:kind/confirm`，正文是同样的参数加 `token`。token 绑定动作参数（只认上面列的键）和对象当前的样子，预览之后对象变了（如外部又同步了一次）或参数不同回 409 `PM_STALE`，要重新预览。`now` 里的证据都展开成全貌（来源、定位、链接、摘录、档位、核实人、挂在哪些字段上证明什么值）：`settle` 给外部值和冲突两边的证据，`verify` 给这条证据的挂接，`correct` 给事件的证据和已有的更正，所以证据档位变了、同一个更正已确认过，旧 token 都会失效（NMP110-P2-03、P2-05）。人工裁定引用字段（如 `phase_id`）查目标在同一项目里（NMP110-P2-06）。`externalIsRight` 只能是布尔值，其他值 400（NMP110-P2-10）。system 字段不接受附证据（NMP110-P3-01）。
- **出处**（2026-11-30，先出页面）：`GET /api/v3/pm/evidence?targetType=&targetId=`，挂在这个对象或事件上的全部证据（来源、定位、链接、摘录、档位、核实人、挂在哪些字段上），两个参数缺一个回 400；只给同源页面，智能体视图不走这里。`GET /api/v3/pm/projects/:id` 里每条对象（含需求树的每个节点）多给 `assurance`：对象本身证据的档位（没有证据的按「待验证」）。
- **迁移入库（门 B）**（2026-11-30，常浩回「改，先出页面」，门 B 和门 C 并成一步）：`GET /api/v3/pm/import` 读 `<数据目录>/pm-import/迁移预览.json`（`scripts/pm-migration-preview.mjs` 生成后拷进去），没有文件回 `{ available: false }`；有文件回 `{ available, token, projects: [{ project, imported, items, fresh, merged, byObject, tiers, conflicts, unknowns, sources, problems }] }`，`token` 是文件内容的 sha256，`imported` 表示已有同名项目。`POST /api/v3/pm/import/confirm`，正文 `{ token }`：token 和文件现在的指纹对不上回 409 `PM_STALE`；两个项目都已入库回 409；否则把还没有同名项目的逐个建进正式库，整批一个事务（中途出意外整批不留），返回 `{ results: [{ project, projectId, created, events, problems }] }`。入库和预览试建是同一段代码（`server/pm-import.mjs` 的 `importPart`）：预览里列为有问题的条目一律跳过；和飞书对上（`sameAs`）的不重复建，它的证据作为补充证据挂到飞书那条上（另记一条「证据」事件，几个来源互不覆盖，#117 审查 NMP117-P1-01）；飞书上有子项又自带开发状态 / 上线日期 / 上线验收的功能点，映射时在下面补一个「基础版」叶子承接这些值（自然键 `<父级自然键>:基础版`，常浩 2026-11-30 定，NMP117-P1-02）；飞书叶子的外部字段走 `addSource → registerExternal → syncExternal`；历史事件挂到它引用的对象；预览里的冲突记成「冲突」事件（各方说法原样写进摘要）；「已确认」证据核实人记常浩、核实时间记入库时刻；每个项目最后记一条「回填」事件写明建了多少、跳过多少和预览指纹。服务层为此加了可嵌套事务（外层 BEGIN、里层保存点）`transaction(fn)`、只追加的 `addEvent`（事件挂的对象必须属于同一项目）和 `attachEvidence(type, id, evidence)`（给已有对象补挂证据）。
- 422 的白名单错误带 `code: 'PM_NOT_ALLOWED'` 和逐项的 `errors`（`respond` 现在会把服务层给的 `errors` 原样带出）。

## 需求接口下线（2026-11-20 #84，2026-11-21 #88）

「主线需求」页面 2026-10 已去掉，没有调用方的两组接口下线，请求会走 v3 兜底回 `501`：

- 需求推导：`GET /api/v3/needs`、`POST /api/v3/needs/:id/preview`、`POST /api/v3/needs/:id/adopt`、`PATCH /api/v3/needs/:id/strategy`。
- 手写需求草稿：`GET /api/v3/manual-needs`、`POST /api/v3/manual-needs/preview`、`POST /api/v3/manual-needs/:id/remove-preview`、`POST /api/v3/manual-needs/confirm`。

2026-11-21 单条需求策略导出飞书那组也下线（#88），同样回 `501`：

- `POST /api/v3/needs/:id/strategy/export-preview`、`POST /api/v3/needs/:id/strategy/export`、`GET /api/v3/needs/:id/strategy/exports/:operationId`、`POST /api/v3/needs/:id/strategy/exports/:operationId/reconcile`。
- `server/needs.mjs` 一并删除；写飞书的通用能力（`feishu-export.mjs` 的 `createFeishuExporter`、`createFeishuClient`）Brief 同步仍在用，不受影响。
- 数据不动：`v3_needs` 表和已有记录、`v3_documents` 里的 `manual-need`、`selftalk-need`、`feishu-export` 旧记录都保留，没有代码再读写需求。

## 其他已注册接口

以下接口按对应路由模块补登记；说明只概括处理函数当前行为。

### NAS 物料

- `GET /api/v3/nas/thumb/:id` → 读取指定 NAS 物料的缩略图。
- `GET /api/v3/nas/original/:id` → 读取指定 NAS 物料的原图。

### 本地助手

- `GET /api/v3/local-assistants` → 列出本地助手，可用 `?deleted=true` 查看已删除项。
- `POST /api/v3/local-assistants/:id/remove-preview` → 预览删除本地助手。
- `DELETE /api/v3/local-assistants/:id` → 确认删除本地助手。
- `POST /api/v3/local-assistants/:id/restore-preview` → 预览恢复本地助手。
- `POST /api/v3/local-assistants/:id/restore` → 确认恢复本地助手。

### 工作台状态与配置

- `GET /api/v3/status` → 读取各数据源状态。
- `GET /api/v3/settings` → 读取工作台设置项（默认值、已保存值与只读字段）。
- `GET /api/v3/codex-reset` → 读取 Codex 重置信息。

### 策略背景卡

- `POST /api/v3/strategy-v2/:month/bizcard/confirm` → 确认保存指定月份的背景卡。

### 时间线异常裁定

- `POST /api/v3/timeline/anomalies/:key/preview` → 预览指定时间线异常的裁定。
- `POST /api/v3/timeline/anomalies/confirm` → 确认保存时间线异常裁定。

### 飞书项目推进

- `POST /api/v3/projects/sync` → 强制重新读取飞书项目列表。
- `POST /api/v3/projects/:id/preview` → 预览更新指定飞书项目。
- `PATCH /api/v3/projects/:id` → 确认更新指定飞书项目。
- `PATCH /api/v3/projects` → 按请求体中的 `id` 确认更新项目。

### 带教记录与草稿

- `POST /api/v3/mentor/:name/records/preview` → 预览保存指定人员的带教记录。
- `POST /api/v3/mentor/:name/records` → 确认保存指定人员的带教记录。
- `POST /api/v3/mentor/:name/draft/preview` → 预览保存指定人员的带教草稿。
- `POST /api/v3/mentor/:name/draft` → 确认保存指定人员的带教草稿。

### 知识库整理

- `POST /api/v3/kb/preview` → 预览知识库目录操作。
- `POST /api/v3/kb/confirm` → 确认执行知识库目录操作。

### 当前营销战役

- `GET /api/v3/campaigns/current` → 读取当前营销战役。
- `POST /api/v3/campaigns/current/preview` → 预览修改当前营销战役。
- `PATCH /api/v3/campaigns/current` → 确认修改当前营销战役。
- `POST /api/v3/campaigns/current/archive-preview` → 预览归档当前营销战役。
- `POST /api/v3/campaigns/current/archive` → 确认归档当前营销战役。

### 设计 Brief

- `POST /api/v3/briefs/:month/preview` → 预览保存指定月份的 Brief。
- `PUT /api/v3/briefs/:month` → 确认保存指定月份的 Brief。
- `GET /api/v3/briefs/:month/attachments` → 列出指定月份 Brief 的附件。
- `POST /api/v3/briefs/:month/attachments/preview` → 预览添加 Brief 附件。
- `POST /api/v3/briefs/:month/attachments/confirm` → 确认添加 Brief 附件。
- `POST /api/v3/briefs/:month/attachments/:id/remove-preview` → 预览移除 Brief 附件。
- `GET /api/v3/briefs/:month/attachments/:id/file` → 读取 Brief 附件文件。
- `POST /api/v3/briefs/:month/export-preview` → 预览同步 Brief 到飞书。
- `POST /api/v3/briefs/:month/export` → 确认同步 Brief 到飞书。

### 自言自语

- `POST /api/v3/selftalk/sync` → 强制读取自言自语记录。
- `POST /api/v3/selftalk/digest/preview` → 预览生成周汇总。
- `POST /api/v3/selftalk/digest` → 确认保存周汇总。
- `POST /api/v3/selftalk/:id/preview` → 预览修改指定记录。
- `PATCH /api/v3/selftalk/:id` → 确认修改指定记录。
- `PATCH /api/v3/selftalk` → 按请求体中的 `id` 确认修改记录。

### 设计参考与过往营销画布

- `GET /api/v3/design-refs/state` → 读取设计参考画布及版本。
- `GET /api/v3/design-refs/operations/:id` → 查询设计参考保存操作状态。
- `GET /api/v3/design-refs/saves/:id` → 查询设计参考保存回执。
- `PUT /api/v3/design-refs` → 保存设计参考画布。
- `GET /api/v3/design-refs/images/:file` → 读取设计参考图片。
- `GET /api/v3/refs` → 读取过往营销画布。
- `POST /api/v3/refs/preview` → 预览修改过往营销画布。
- `POST /api/v3/refs` → 确认保存过往营销画布。
- `GET /api/v3/refs/images/:file` → 读取过往营销画布图片。
- `GET /api/v3/refs/digiworld` → 列出数码世界设计收藏。
- `GET /api/v3/refs/digiworld/:id/images/:n` → 读取指定收藏条目的图片。
