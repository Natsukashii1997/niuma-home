import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import { toPromo } from "../server/feishu-import.mjs";
import { openDb, openVoiceDb, savePromo, listPromos, listPlans } from "../server/db.mjs";

const fields = ["月份", "业务线", "续费活动", "SKU名称", "正价价格", "新签活动", "试听价格", "填写日期"];
const row = ["09", ["大学辅导"], "", ["学考无忧Pass"], "1门85折，2门及以上8折", "无", "¥599", "2026-09-01T00:00:00.000+08:00"];

test("飞书行转换：月份带年份、选项去数组、空值填「无」", () => {
  assert.deepEqual(toPromo(fields, row), {
    month: "2026-09",
    line: "大学辅导",
    sku: "学考无忧Pass",
    trial: "¥599",
    price: "1门85折，2门及以上8折",
    newDeal: "无",
    renewal: "无",
  });
});

test("重复导入按 月份+业务线+SKU 覆盖，不重复插入", () => {
  const db = openDb(mkdtempSync(path.join(tmpdir(), "work-desk-")));
  savePromo(db, toPromo(fields, row));
  savePromo(db, { ...toPromo(fields, row), price: "单门8折" });
  const rows = listPromos(db);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].price, "单门8折");
});

test("建库时补齐预置数据：课时卡别名、文案助手，重复打开不重复插入", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "work-desk-"));
  openDb(dir);
  const db = openDb(dir);
  assert.deepEqual(db.prepare("SELECT line, alias, sku FROM sku_aliases").all().map((r) => ({ ...r })), [
    { line: "国际课程", alias: "课时卡", sku: "灵活学Lite" },
    { line: "大学辅导", alias: "课时卡", sku: "灵活学Lite" },
  ]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM assistants WHERE kind = 'copywriter'").get().n, 1);
});

test("旧库升级：promos、plans 补上特殊活动列，已有行记「无」，其余列不动", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "work-desk-"));
  mkdirSync(path.join(dir, "images"), { recursive: true });
  const old = new DatabaseSync(path.join(dir, "work-desk.db"));
  old.exec(`CREATE TABLE promos (id INTEGER PRIMARY KEY, month TEXT NOT NULL, line TEXT NOT NULL, sku TEXT NOT NULL,
    trial TEXT NOT NULL DEFAULT '无', price TEXT NOT NULL DEFAULT '无', new_deal TEXT NOT NULL DEFAULT '无',
    renewal TEXT NOT NULL DEFAULT '无', updated_at TEXT NOT NULL, UNIQUE (month, line, sku));
    CREATE TABLE plans (month TEXT NOT NULL, line TEXT NOT NULL, raw_text TEXT NOT NULL, raw_html TEXT, saved_at TEXT NOT NULL, PRIMARY KEY (month, line));
    INSERT INTO promos (month, line, sku, price, updated_at) VALUES ('2026-09', '大学辅导', '选课指导', '¥599', 't');
    INSERT INTO plans VALUES ('2026-09', '大学辅导', '原文', NULL, 't');`);
  old.close();
  const db = openDb(dir);
  assert.deepEqual({ ...listPromos(db)[0], updatedAt: "t" }, { month: "2026-09", line: "大学辅导", sku: "选课指导", trial: "无", price: "¥599", newDeal: "无", renewal: "无", special: "无", updatedAt: "t" });
  assert.deepEqual(listPlans(db).map((r) => ({ ...r })), [{ month: "2026-09", line: "大学辅导", special: "无", savedAt: "t" }]);
  db.close();
  openDb(dir).close(); // 再次打开不重复加列
});

test("打开数据库时收紧数据目录、主库和会话库权限；已有宽权限也收紧", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "work-desk-mode-"));
  const db = openDb(dir); t.after(() => db.close());
  openVoiceDb(dir).close();
  const mode = file => statSync(file).mode & 0o777;
  assert.equal(mode(dir), 0o700);
  assert.equal(mode(path.join(dir, "work-desk.db")), 0o600);
  assert.equal(mode(path.join(dir, "internal-voice.db")), 0o600);
  chmodSync(dir, 0o755); chmodSync(path.join(dir, "work-desk.db"), 0o644);
  const reopened = openDb(dir); t.after(() => reopened.close());
  assert.equal(mode(dir), 0o700);
  assert.equal(mode(path.join(dir, "work-desk.db")), 0o600);
});

test("打开启用 WAL 的数据库时，收紧初始化后生成的 -wal 和 -shm 文件", t => {
  const dir = mkdtempSync(path.join(tmpdir(), "work-desk-wal-mode-"));
  const db = openDb(dir);
  db.exec("PRAGMA journal_mode=WAL;");
  db.prepare("INSERT INTO settings (key,value) VALUES ('wal-test','1')").run();
  db.close();
  const main = path.join(dir, 'work-desk.db');
  for (const suffix of ['-wal', '-shm']) if (existsSync(main + suffix)) chmodSync(main + suffix, 0o644);
  const reopened = openDb(dir); t.after(() => reopened.close());
  for (const suffix of ['-wal', '-shm']) if (existsSync(main + suffix)) assert.equal(statSync(main + suffix).mode & 0o777, 0o600, suffix);
});
