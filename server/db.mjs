import { DatabaseSync } from "node:sqlite";
import { ASSISTANT_PRESETS } from "./assistant-presets.mjs";
import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

// 数据库与图片都放在数据目录下，上云时整体拷走即可。
export const dataDir = path.resolve(process.env.WORKDESK_DATA_DIR || "data");

// revision 删除触发器单独导出：迁移回退（strategy-service rollbackMigration）临时摘掉后用同一条语句装回。
export const REVISION_NO_DELETE_TRIGGER = "CREATE TRIGGER IF NOT EXISTS strategy_revisions_no_delete BEFORE DELETE ON strategy_revisions BEGIN SELECT RAISE(ABORT, 'revision 写入后不可删除'); END;";

// 全部表结构在此定义；改表结构须先改 docs/API.md 并在派单中说明。
// 内部原声的会话三张表不在主库里：数据量大（几十万条客户会话原文），放在同一数据目录下的 internal-voice.db，
// 这样主库的发布前备份、每日备份只有几 MB，不再反复复制会话原文（#82）。结构仍定义在本文件。
export const VOICE_DB_FILE = "internal-voice.db";
export const VOICE_TABLES = ["chat_conversations", "chat_messages", "chat_pull_runs"];
function secureDbFiles(dir, names) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch (error) { console.warn(`无法收紧数据目录权限：${dir}（${error.message}）`); }
  for (const name of names) for (const suffix of ["", "-wal", "-shm"]) {
    const file = path.join(dir, `${name}${suffix}`);
    try { chmodSync(file, 0o600); } catch (error) {
      if (error.code !== "ENOENT") console.warn(`无法收紧数据库文件权限：${file}（${error.message}）`);
    }
  }
}
export const VOICE_SCHEMA = `
  -- 内部原声（#49）：公司企微会话存档只读拉取，只存大学辅导、国际课程销售的客户单聊全部消息与群里客户本人的发言。
  -- 会话：单聊 id 是会话 id，群聊 id 是群 chat_id；群的员工字段是首次发现它的员工。
  CREATE TABLE IF NOT EXISTS chat_conversations (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    staff_userid TEXT,
    staff_name TEXT,
    staff_dept TEXT,
    customer_id TEXT,
    customer_name TEXT,
    customer_remark TEXT,
    name TEXT,
    last_msg_time TEXT,
    updated_at TEXT NOT NULL
  );
  -- 消息：msg_time 是北京时间 YYYY-MM-DD HH:MM:SS（接口原样）；from_role 1 客户、2 员工；撤回记一行 revoke，content 是被撤回的 msg_id。
  CREATE TABLE IF NOT EXISTS chat_messages (
    msg_id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    msg_time TEXT NOT NULL,
    msg_type TEXT NOT NULL,
    from_id TEXT,
    from_role INTEGER,
    from_name TEXT,
    content TEXT NOT NULL DEFAULT '',
    file_name TEXT,
    file_url TEXT,
    run_id INTEGER,
    fetched_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS chat_messages_time ON chat_messages(msg_time);
  CREATE INDEX IF NOT EXISTS chat_messages_conversation ON chat_messages(conversation_id, msg_time);
  CREATE INDEX IF NOT EXISTS chat_messages_role ON chat_messages(from_role); -- 状态统计「客户消息数」走索引，不扫整表（#97）
  -- 拉取记录：trigger 为 weekly / monthly / manual；state 为 running / done / partial / failed；stats 是计数 JSON。
  CREATE TABLE IF NOT EXISTS chat_pull_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trigger TEXT NOT NULL,
    range_from TEXT NOT NULL,
    range_to TEXT NOT NULL,
    state TEXT NOT NULL,
    stats TEXT NOT NULL DEFAULT '{}',
    error TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT
  );
`;

const SCHEMA = `
  -- 促销表：一行 = 某月某业务线的一个 SKU
  CREATE TABLE IF NOT EXISTS promos (
    id INTEGER PRIMARY KEY,
    month TEXT NOT NULL,              -- YYYY-MM
    line TEXT NOT NULL,               -- 大学辅导 / 国际课程 / 申诉服务
    sku TEXT NOT NULL,
    trial TEXT NOT NULL DEFAULT '无',
    price TEXT NOT NULL DEFAULT '无',
    new_deal TEXT NOT NULL DEFAULT '无',
    renewal TEXT NOT NULL DEFAULT '无',
    updated_at TEXT NOT NULL,
    special TEXT NOT NULL DEFAULT '无', -- 特殊活动：该 SKU 下不属于试听/正价/新签/续费的活动
    UNIQUE (month, line, sku)
  );

  -- 方案原文：每个 月份×业务线 一份，原样保存
  CREATE TABLE IF NOT EXISTS plans (
    month TEXT NOT NULL,
    line TEXT NOT NULL,
    raw_text TEXT NOT NULL,
    raw_html TEXT,
    saved_at TEXT NOT NULL,
    special TEXT NOT NULL DEFAULT '无', -- 整月特殊活动：不挂在某个 SKU 下面的活动块（如双11）
    PRIMARY KEY (month, line)
  );

  -- SKU 别名：方案里的写法 → 库中 SKU 名
  CREATE TABLE IF NOT EXISTS sku_aliases (
    line TEXT NOT NULL,
    alias TEXT NOT NULL,
    sku TEXT NOT NULL,
    PRIMARY KEY (line, alias)
  );

  -- 物料
  CREATE TABLE IF NOT EXISTS materials (
    id INTEGER PRIMARY KEY,
    month TEXT NOT NULL,
    line TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    skus TEXT NOT NULL DEFAULT '[]',  -- JSON 数组，可空
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  -- 物料图片：文件存在 data/images/ 下，这里只存相对文件名
  CREATE TABLE IF NOT EXISTS material_images (
    id INTEGER PRIMARY KEY,
    material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
    file TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  -- 助手：文案助手 / 从 Codex 导入的会话 / 新建
  CREATE TABLE IF NOT EXISTS assistants (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('copywriter', 'imported', 'custom')),
    instructions TEXT NOT NULL DEFAULT '',
    codex_thread_id TEXT,
    created_at TEXT NOT NULL,
    model TEXT,
    effort TEXT,
    preset TEXT,
    chatgpt_url TEXT
  );

  -- 简单配置：品牌表链接、日报文档链接、物料类型清单等
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- V3：外部只读来源的完整快照；失败时不替换。
  CREATE TABLE IF NOT EXISTS v3_snapshots (
    kind TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- V3：本人预览确认后的需求及策略，仅保存在工作台。
  CREATE TABLE IF NOT EXISTS v3_needs (
    id TEXT PRIMARY KEY,
    month TEXT NOT NULL,
    source_fingerprint TEXT NOT NULL,
    payload TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- V3：最近读取结果与成功水位，状态栏只读此表，不访问来源。
  CREATE TABLE IF NOT EXISTS v3_source_status (
    kind TEXT PRIMARY KEY,
    identity TEXT NOT NULL DEFAULT '',
    attempt_at INTEGER NOT NULL,
    success_at TEXT,
    error TEXT,
    extra TEXT NOT NULL DEFAULT '{}'
  );

  -- 猛鬼兽推送 Codex 重置：每个重置事件一行。sent / unknown / skipped 不再推；failed 最多试 3 次。
  CREATE TABLE IF NOT EXISTS codex_push (
    event_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    stage TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    message_id TEXT,
    updated_at TEXT NOT NULL
  );

  -- 智能体接入（workdesk MCP）：每个 agent 一个服务端凭据，只存哈希；tools 是允许调用的工具名 JSON 数组。
  CREATE TABLE IF NOT EXISTS agent_access (
    agent TEXT PRIMARY KEY,
    token_sha256 TEXT NOT NULL UNIQUE,
    tools TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );

  -- 智能体调用记录：哪个 agent 替谁（caller）在什么时候调了哪个工具，结果状态码。凭据不对的请求不记。
  CREATE TABLE IF NOT EXISTS agent_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent TEXT NOT NULL,
    tool TEXT NOT NULL,
    caller TEXT NOT NULL DEFAULT '{}',
    status INTEGER NOT NULL,
    error TEXT,
    at TEXT NOT NULL
  );

  -- 月度用户策略 v2（docs/策略规则/03-Schema-v2.md 第 7 节）：skill 只能创建 submission，常浩在页面确认后生成 revision。
  -- revision 写入后不可修改、不可删除（I-10），由触发器兜底。
  CREATE TABLE IF NOT EXISTS strategy_revisions (
    id TEXT PRIMARY KEY,
    month TEXT NOT NULL,
    schema_version TEXT NOT NULL,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    inputs TEXT NOT NULL,
    segment_index TEXT NOT NULL DEFAULT '{}',
    submission_id TEXT,
    confirmed_by TEXT,
    confirmed_from TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS strategy_revisions_no_update BEFORE UPDATE ON strategy_revisions BEGIN SELECT RAISE(ABORT, 'revision 写入后不可修改'); END;
  ${REVISION_NO_DELETE_TRIGGER}
  -- submission：pending / confirmed / rejected / stale；agent 来自凭据，declared 是 AI 自报，只作声明。
  CREATE TABLE IF NOT EXISTS strategy_submissions (
    id TEXT PRIMARY KEY,
    month TEXT NOT NULL,
    agent TEXT NOT NULL,
    declared TEXT,
    base_revision TEXT,
    input_fingerprint TEXT NOT NULL,
    schema_version TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    warnings TEXT NOT NULL DEFAULT '[]',
    submitted_at TEXT NOT NULL,
    state TEXT NOT NULL,
    decided_at TEXT,
    decided_from TEXT,
    reject_reason TEXT
  );

  -- 项目状态中心（「项目」板块重构，docs/项目板块重构-行动规划-2026-11-29.md §6；字段与取值见 server/pm-model.mjs）。
  -- 可改的当前状态行都带 version（每次确认 +1）；智能体只能经 pm_submissions 提交，常浩在页面确认后才写进来。
  CREATE TABLE IF NOT EXISTS pm_projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT, charter TEXT NOT NULL DEFAULT '{}',
    health TEXT, status TEXT, phase_id TEXT, data_as_of TEXT,
    version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pm_phases (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES pm_projects(id), name TEXT, seq INTEGER, status TEXT,
    plan_start TEXT, plan_end TEXT, actual_start TEXT, actual_end TEXT, entry_criteria TEXT,
    version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pm_milestones (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES pm_projects(id), phase_id TEXT, name TEXT, requirements TEXT, acceptance_criteria TEXT,
    plan_date TEXT, actual_date TEXT, status TEXT, acceptance TEXT,
    version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  -- 需求树：开发状态、上线日期、交付确认、验收只存在叶子上，父级显示由子项汇总（§6.2），不写库。
  CREATE TABLE IF NOT EXISTS pm_requirements (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES pm_projects(id), parent_id TEXT, level TEXT, workstream TEXT,
    title TEXT, description TEXT, source TEXT, priority TEXT, scope_status TEXT,
    dev_status TEXT, launch_date TEXT, delivery TEXT, acceptance TEXT,
    version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS pm_requirements_parent ON pm_requirements(project_id, parent_id);
  -- 任务：可选关联一个需求或一个里程碑（v13 不做多对多）。
  CREATE TABLE IF NOT EXISTS pm_tasks (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES pm_projects(id), title TEXT, owner TEXT, due TEXT, status TEXT,
    requirement_id TEXT, milestone_id TEXT,
    version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pm_metrics (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES pm_projects(id), code TEXT, name TEXT, definition TEXT, formula TEXT,
    scope TEXT, unit TEXT, grain TEXT, dimensions TEXT, data_source TEXT, owner TEXT, status TEXT,
    version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  -- 指标版本：每次口径变化一行，只追加；content 是该版本的定义快照。
  CREATE TABLE IF NOT EXISTS pm_metric_versions (
    id TEXT PRIMARY KEY, metric_id TEXT NOT NULL REFERENCES pm_metrics(id), version_no INTEGER NOT NULL, effective_at TEXT,
    change TEXT, reason TEXT, confirmed_by TEXT, content TEXT NOT NULL, created_at TEXT NOT NULL,
    UNIQUE (metric_id, version_no)
  );
  -- 对账：绑指标版本与双方数据版本（sides：[{ name, dataVersion, value }]）。
  CREATE TABLE IF NOT EXISTS pm_metric_checks (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES pm_projects(id), metric_id TEXT, metric_version_id TEXT, period TEXT,
    sides TEXT, diff TEXT, tolerance TEXT, conclusion TEXT, explanation TEXT,
    version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pm_decisions (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES pm_projects(id), status TEXT, question TEXT, options TEXT, recommendation TEXT,
    decided_by TEXT, decision TEXT, basis TEXT, impact TEXT, links TEXT,
    version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pm_risks (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES pm_projects(id), level TEXT, status TEXT, title TEXT, mitigation TEXT, links TEXT,
    version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  -- 推进事件：只追加，不改不删（触发器兜底）；记错的用「更正」事件指向原事件（corrects_event_id）。
  -- occurred_at 是事情发生的时间（回填取来源原始时间），recorded_at 是写进来的时间。
  CREATE TABLE IF NOT EXISTS pm_events (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, type TEXT NOT NULL, target_type TEXT, target_id TEXT, field TEXT,
    before TEXT, after TEXT, summary TEXT, occurred_at TEXT NOT NULL, recorded_at TEXT NOT NULL,
    confirmed_by TEXT, submission_item_id TEXT, corrects_event_id TEXT
  );
  CREATE INDEX IF NOT EXISTS pm_events_project ON pm_events(project_id, occurred_at);
  CREATE INDEX IF NOT EXISTS pm_events_target ON pm_events(target_type, target_id);
  CREATE TRIGGER IF NOT EXISTS pm_events_no_update BEFORE UPDATE ON pm_events BEGIN SELECT RAISE(ABORT, '推进事件只追加，不能修改'); END;
  CREATE TRIGGER IF NOT EXISTS pm_events_no_delete BEFORE DELETE ON pm_events BEGIN SELECT RAISE(ABORT, '推进事件只追加，不能删除'); END;
  -- 证据（§6.3）：locator 是定位 JSON（消息 ID / 文档 token + 版本 / 表 + 记录 + 表版本 / 文件 + 行号 / 确认记录 ID）；摘录只存本机库。
  CREATE TABLE IF NOT EXISTS pm_evidence (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, source_system TEXT NOT NULL, locator TEXT NOT NULL, url TEXT,
    occurred_at TEXT, collected_at TEXT NOT NULL, excerpt TEXT, verified_by TEXT, verified_at TEXT, tier TEXT NOT NULL
  );
  -- 证据挂接：field='' 是挂到对象本身（或事件）；挂到字段时 value 记这条证据证明的那个值（JSON），只在字段当前值等于它时才算这个字段的证据。
  CREATE TABLE IF NOT EXISTS pm_evidence_links (
    evidence_id TEXT NOT NULL REFERENCES pm_evidence(id), target_type TEXT NOT NULL, target_id TEXT NOT NULL, field TEXT NOT NULL DEFAULT '', value TEXT,
    PRIMARY KEY (evidence_id, target_type, target_id, field)
  );
  -- 来源登记：这个项目读哪个群、哪张表、哪份文档，负责哪些字段，同步到哪；上次同步成功时间记在这里（§3 新鲜度）。
  CREATE TABLE IF NOT EXISTS pm_sources (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL, locator TEXT NOT NULL, fields TEXT NOT NULL DEFAULT '[]',
    cursor TEXT, stale_days INTEGER, last_sync_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  -- 外部权威字段的三份数据（§3）：外部原始值（带证据）、冲突状态（无 / 冲突中）、常浩裁定；外加外部值上次变化时间。
  CREATE TABLE IF NOT EXISTS pm_external_fields (
    target_type TEXT NOT NULL, target_id TEXT NOT NULL, field TEXT NOT NULL, source_id TEXT NOT NULL,
    external_value TEXT, external_evidence_id TEXT,
    conflict_state TEXT NOT NULL DEFAULT '无', conflict_value TEXT, conflict_evidence_id TEXT,
    ruling_value TEXT, ruling_reason TEXT, ruling_at TEXT, ruling_external_value TEXT,
    last_change_at TEXT,
    PRIMARY KEY (target_type, target_id, field)
  );
  -- 待确认更新：一次提交一行，逐项在 pm_submission_items；idempotency_key 同 key 同内容返回同一条，内容不同报 409。
  -- origin：agent 是智能体经 MCP 交的（agent 列是凭据认定的名字）；page 是常浩在页面上直接改、先生成的预览（#105）。
  CREATE TABLE IF NOT EXISTS pm_submissions (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, agent TEXT NOT NULL, declared TEXT, idempotency_key TEXT NOT NULL UNIQUE,
    content_hash TEXT NOT NULL, note TEXT, submitted_at TEXT NOT NULL, state TEXT NOT NULL, decided_at TEXT,
    origin TEXT NOT NULL DEFAULT 'agent'
  );
  -- 提交项：op 为 create / update / evidence / suggest；base_version 是提交时看到的版本，确认时不等就标 stale，不覆盖。
  -- cascade_of：父级需求改「不做 / 暂缓」时，服务端给下面每个叶子补的跟随项，指向父级那一项（§6.2，#105）；
  -- guard：父级那一项记下当时的整棵子树（后代 ID），确认时子树变了就按过期处理。
  CREATE TABLE IF NOT EXISTS pm_submission_items (
    id TEXT PRIMARY KEY, submission_id TEXT NOT NULL REFERENCES pm_submissions(id), seq INTEGER NOT NULL, op TEXT NOT NULL,
    target_type TEXT NOT NULL, target_id TEXT, field TEXT, base_version INTEGER, value TEXT, evidence TEXT NOT NULL DEFAULT '[]',
    reason TEXT, state TEXT NOT NULL, decided_at TEXT, event_id TEXT, cascade_of TEXT, guard TEXT
  );

  -- V3：本地业务记录；外部原件只读，用户确认后保存本地版本。
  CREATE TABLE IF NOT EXISTS v3_documents (
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    payload TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (kind, id)
  );
`;

export function openVoiceDb(dir = dataDir) {
  secureDbFiles(dir, [VOICE_DB_FILE]);
  const db = new DatabaseSync(path.join(dir, VOICE_DB_FILE));
  secureDbFiles(dir, [VOICE_DB_FILE]);
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(VOICE_SCHEMA);
  secureDbFiles(dir, [VOICE_DB_FILE]);
  return db;
}

// 给定主库连接，返回存会话三张表的连接：和主库同目录的 internal-voice.db，每个主库连接只开一次。
// 过渡期兼容：主库里还留着 chat_messages 表（迁移脚本 scripts/migrate-voice-db.mjs 还没跑）时，继续用主库，
// 这样新代码可以先发布、数据后迁移，中间内部原声照常能用；迁移后重启服务即切到新库。
const voiceDbs = new WeakMap();
export function voiceDbFor(db) {
  if (!voiceDbs.has(db)) {
    const legacy = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_messages'").get();
    voiceDbs.set(db, legacy ? db : openVoiceDb(path.dirname(db.prepare("PRAGMA database_list").get().file)));
  }
  return voiceDbs.get(db);
}

export function openDb(dir = dataDir) {
  secureDbFiles(dir, ["work-desk.db", VOICE_DB_FILE]);
  mkdirSync(path.join(dir, "images"), { recursive: true });
  const db = new DatabaseSync(path.join(dir, "work-desk.db"));
  secureDbFiles(dir, ["work-desk.db", VOICE_DB_FILE]);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;"); // 备份或命令行同时读写时等锁 5 秒，不直接报 SQLITE_BUSY（#49 审查）
  db.exec(SCHEMA);
  db.exec("BEGIN IMMEDIATE");
  try {
    const columns = new Set(db.prepare("PRAGMA table_info(assistants)").all().map((column) => column.name));
    for (const column of ["model", "effort", "preset", "chatgpt_url"]) {
      if (!columns.has(column)) db.exec(`ALTER TABLE assistants ADD COLUMN ${column} TEXT`);
    }
    for (const table of ["promos", "plans"]) {
      const names = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name));
      if (!names.has("special")) db.exec(`ALTER TABLE ${table} ADD COLUMN special TEXT NOT NULL DEFAULT '无'`);
    }
    const submissionColumns = new Set(db.prepare("PRAGMA table_info(strategy_submissions)").all().map((column) => column.name));
    if (!submissionColumns.has("reject_reason")) db.exec("ALTER TABLE strategy_submissions ADD COLUMN reject_reason TEXT"); // 拒绝时常浩写的一句原因（#30）
    // 项目状态中心 #105 补的三列（#109 合并时还没有；正式库那时还没建 pm_* 表，这里只补开发库）
    const pmSubmission = new Set(db.prepare("PRAGMA table_info(pm_submissions)").all().map((column) => column.name));
    if (!pmSubmission.has("origin")) db.exec("ALTER TABLE pm_submissions ADD COLUMN origin TEXT NOT NULL DEFAULT 'agent'");
    const pmItem = new Set(db.prepare("PRAGMA table_info(pm_submission_items)").all().map((column) => column.name));
    if (!pmItem.has("cascade_of")) db.exec("ALTER TABLE pm_submission_items ADD COLUMN cascade_of TEXT");
    if (!pmItem.has("guard")) db.exec("ALTER TABLE pm_submission_items ADD COLUMN guard TEXT");
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); db.close(); throw error; }
  seed(db);
  secureDbFiles(dir, ["work-desk.db", VOICE_DB_FILE]);
  return db;
}

// 只补缺，不覆盖本人已改的内容。
function seed(db) {
  const now = new Date().toISOString();
  for (const line of ["国际课程", "大学辅导"]) db.prepare("INSERT OR IGNORE INTO sku_aliases (line, alias, sku) VALUES (?, ?, ?)").run(line, "课时卡", "灵活学Lite");
  if (!db.prepare("SELECT 1 FROM assistants WHERE kind = 'copywriter'").get()) {
    db.prepare("INSERT INTO assistants (name, kind, created_at) VALUES (?, 'copywriter', ?)").run("文案助手", now);
  }
  // 预设助手：已有的文案助手认领 copywriter 预设；其余预设没有就新建；说明只在为空时填入。
  db.prepare("UPDATE assistants SET preset = 'copywriter' WHERE kind = 'copywriter' AND preset IS NULL").run();
  for (const p of ASSISTANT_PRESETS) {
    if (!db.prepare("SELECT 1 FROM assistants WHERE preset = ?").get(p.key)) db.prepare("INSERT INTO assistants (name, kind, instructions, preset, created_at) VALUES (?, 'custom', ?, ?, ?)").run(p.name, p.instructions, p.key, now);
    else db.prepare("UPDATE assistants SET instructions = ? WHERE preset = ? AND instructions = ''").run(p.instructions, p.key);
  }
}

export function savePromo(db, p) {
  db.prepare(`
    INSERT INTO promos (month, line, sku, trial, price, new_deal, renewal, special, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (month, line, sku) DO UPDATE SET
      trial = excluded.trial, price = excluded.price, new_deal = excluded.new_deal,
      renewal = excluded.renewal, special = excluded.special, updated_at = excluded.updated_at
  `).run(p.month, p.line, p.sku, p.trial, p.price, p.newDeal, p.renewal, p.special || "无", new Date().toISOString());
}

export function listPromos(db) {
  return db
    .prepare(`
      SELECT month, line, sku, trial, price, new_deal AS newDeal, renewal, special, updated_at AS updatedAt
      FROM promos ORDER BY month DESC, line, id
    `)
    .all();
}

export function listPlans(db) {
  return db.prepare("SELECT month, line, special, saved_at AS savedAt FROM plans ORDER BY month DESC, line").all();
}

export function getPlan(db, month, line) {
  return db
    .prepare("SELECT month, line, raw_text AS rawText, raw_html AS rawHtml, special, saved_at AS savedAt FROM plans WHERE month = ? AND line = ?")
    .get(month, line);
}

export function listPlanAliases(db) {
  return db.prepare("SELECT line, alias, sku FROM sku_aliases").all();
}

export function comparePlan(db, month, line, parsed) {
  const all = listPromos(db).filter((row) => row.line === line);
  const current = all.filter((row) => row.month === month);
  const previousMonth = all.find((row) => row.month < month)?.month;
  const baseline = current.length ? current : all.filter((row) => row.month === previousMonth);
  const fields = ["trial", "price", "newDeal", "renewal", "special"];
  const rows = parsed.rows.map((row) => {
    const previous = baseline.find((old) => old.sku === row.sku);
    const changed = previous ? fields.filter((key) => row[key] !== previous[key]) : [];
    return { ...row, status: !previous ? "new" : changed.length ? "changed" : "same", changed, ...(previous && { previous }) };
  });
  return { ...parsed, rows, removed: current.filter((old) => !rows.some((row) => row.sku === old.sku)).map((row) => row.sku) };
}

export function savePlan(db, month, line, { rawText, rawHtml = "", rows, special = "无" }) {
  db.exec("SAVEPOINT plan_write");
  try {
    const existing = db.prepare("SELECT sku FROM promos WHERE month = ? AND line = ?").all(month, line);
    const oldSkus = new Set(existing.map((row) => row.sku));
    const newSkus = new Set(rows.map((row) => row.sku));
    const updated = rows.filter((row) => oldSkus.has(row.sku)).length;
    const removed = existing.filter((row) => !newSkus.has(row.sku)).length;
    db.prepare(`
      INSERT INTO plans (month, line, raw_text, raw_html, special, saved_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (month, line) DO UPDATE SET raw_text = excluded.raw_text,
        raw_html = excluded.raw_html, special = excluded.special, saved_at = excluded.saved_at
    `).run(month, line, rawText, rawHtml, special, new Date().toISOString());
    db.prepare("DELETE FROM promos WHERE month = ? AND line = ?").run(month, line);
    for (const row of rows) savePromo(db, { ...row, month, line });
    db.exec("RELEASE SAVEPOINT plan_write");
    return { inserted: rows.length - updated, updated, removed };
  } catch (error) {
    db.exec("ROLLBACK TO SAVEPOINT plan_write; RELEASE SAVEPOINT plan_write");
    throw error;
  }
}

export function listAssistants(db) {
  return db
    .prepare("SELECT id, name, kind, preset, instructions, codex_thread_id AS codexThreadId, chatgpt_url AS chatgptUrl, created_at AS createdAt, model, effort FROM assistants ORDER BY id")
    .all();
}

export function getAssistant(db, id) { return listAssistants(db).find((row) => row.id === Number(id)); }

export function saveAssistant(db, { name, instructions = "", model = null, effort = null, chatgptUrl = null }, id) {
  if (id) db.prepare("UPDATE assistants SET name = ?, instructions = ?, model = ?, effort = ?, chatgpt_url = ? WHERE id = ?").run(name, instructions, model, effort, chatgptUrl, id);
  else id = Number(db.prepare("INSERT INTO assistants (name, kind, instructions, chatgpt_url, created_at) VALUES (?, 'custom', ?, ?, ?)").run(name, instructions, chatgptUrl, new Date().toISOString()).lastInsertRowid);
  return getAssistant(db, id);
}

export function bindAssistantThread(db, id, threadId) {
  db.prepare("UPDATE assistants SET codex_thread_id = ? WHERE id = ? AND codex_thread_id IS NULL").run(threadId, id);
  return getAssistant(db, id);
}

export function assistantDirectory(db, id) {
  const file = db.prepare("PRAGMA database_list").all().find((row) => row.name === "main").file;
  return path.join(path.dirname(file), "assistants", String(id));
}

export function importAssistants(db, sessions) {
  db.exec("SAVEPOINT assistant_import");
  try {
    const result = sessions.map((session) => {
      const existing = listAssistants(db).find((row) => row.codexThreadId === session.threadId);
      if (existing) return existing;
      const id = Number(db.prepare("INSERT INTO assistants (name, kind, codex_thread_id, created_at) VALUES (?, 'imported', ?, ?)")
        .run(session.name, session.threadId, new Date().toISOString()).lastInsertRowid);
      return getAssistant(db, id);
    });
    db.exec("RELEASE SAVEPOINT assistant_import"); return result;
  } catch (error) { db.exec("ROLLBACK TO SAVEPOINT assistant_import; RELEASE SAVEPOINT assistant_import"); throw error; }
}

export function getSettings(db) {
  return Object.fromEntries(db.prepare("SELECT key, value FROM settings").all().map((r) => [r.key, r.value]));
}

export function saveSetting(db, key, value) {
  if (key === "weekly_doc_url" && value === "") {
    db.prepare("DELETE FROM settings WHERE key = ?").run(key);
    return { key, value };
  }
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
  return { key, value };
}

export function materialImageDir(db) {
  const file = db.prepare("PRAGMA database_list").all().find((row) => row.name === "main").file;
  return path.join(path.dirname(file), "images");
}

export function listMaterialImages(db, materialId) {
  return db.prepare("SELECT id, file FROM material_images WHERE material_id = ? ORDER BY sort, id").all(materialId);
}

export function materialImageUrl(file) { return `/api/images/${encodeURIComponent(file)}`; }

function materialRow(db, row) {
  return row && { ...row, skus: JSON.parse(row.skus), images: listMaterialImages(db, row.id).map(({ id, file }) => ({ id, url: materialImageUrl(file) })) };
}

const materialColumns = "id, month, line, name, type, skus, note, created_at AS createdAt";

export function listMaterials(db, { month = "", line = "", type = "" } = {}) {
  return db.prepare(`SELECT ${materialColumns} FROM materials
    WHERE (? = '' OR month = ?) AND (? = '' OR line = ?) AND (? = '' OR type = ?)
    ORDER BY month DESC, id DESC`).all(month, month, line, line, type, type).map((row) => materialRow(db, row));
}

export function getMaterial(db, id) {
  return materialRow(db, db.prepare(`SELECT ${materialColumns} FROM materials WHERE id = ?`).get(id));
}

export function saveMaterial(db, value, id) {
  const args = [value.month, value.line, value.name, value.type, JSON.stringify(value.skus), value.note];
  if (id) db.prepare("UPDATE materials SET month = ?, line = ?, name = ?, type = ?, skus = ?, note = ? WHERE id = ?").run(...args, id);
  else id = Number(db.prepare("INSERT INTO materials (month, line, name, type, skus, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(...args, new Date().toISOString()).lastInsertRowid);
  return getMaterial(db, id);
}

export function addMaterialImage(db, materialId, file) {
  const id = Number(db.prepare(`INSERT INTO material_images (material_id, file, sort, created_at)
    VALUES (?, ?, (SELECT COALESCE(MAX(sort), -1) + 1 FROM material_images WHERE material_id = ?), ?)`)
    .run(materialId, file, materialId, new Date().toISOString()).lastInsertRowid);
  return { id, url: materialImageUrl(file) };
}

export function hasMaterialImageFile(db, file) {
  return !!db.prepare("SELECT 1 FROM material_images WHERE file = ?").get(file);
}

export function deleteMaterial(db, id, imageId, removeFiles) {
  db.exec("SAVEPOINT material_delete");
  try {
    if (imageId) db.prepare("DELETE FROM material_images WHERE material_id = ? AND id = ?").run(id, imageId);
    else db.prepare("DELETE FROM materials WHERE id = ?").run(id);
    removeFiles();
    db.exec("RELEASE SAVEPOINT material_delete");
  } catch (error) { db.exec("ROLLBACK TO SAVEPOINT material_delete; RELEASE SAVEPOINT material_delete"); throw error; }
}
