// 项目状态中心页面的纯计算（不碰界面，单测在 tests/pm-view.test.mjs）。
import { beijingTime } from "../../constants.js";

export const IMPORT_EVENT_PREFIX = "常浩在页面确认迁移入库";
const DONE_MILESTONE = new Set(["已达成", "取消"]);
const OPEN_TASK = new Set(["待办", "进行中"]);

// 北京时间的日期（YYYY-MM-DD）；只写了日期的原样返回。
export const dayOf = (value) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : beijingTime(value).slice(0, 10));
const byDate = (a, b) => (a ? (b ? (a < b ? -1 : a > b ? 1 : 0) : -1) : b ? 1 : 0);

// 接下来要到的节点：没达成、没取消的里程碑，有计划日期的按日期排在前面，没写日期的放后面。
export function upcomingMilestones(milestones = []) {
  return milestones.filter((m) => !DONE_MILESTONE.has(m.status)).sort((a, b) => byDate(a.plan_date, b.plan_date));
}
export const openTasks = (tasks = []) => tasks.filter((t) => OPEN_TASK.has(t.status)).sort((a, b) => byDate(a.due, b.due));
export const openRisks = (risks = []) => risks.filter((r) => r.status !== "已解除");
export const activePhases = (phases = []) => phases.filter((p) => p.status === "进行中");

// 来源里没写日期的事件，服务端把发生时间记成入库那一刻（occurred_at 和 recorded_at 相同）：页面标「未注日期」，不当成当天发生。
export const undated = (e) => Boolean(e.occurred_at) && e.occurred_at === e.recorded_at;
// 系统自己记的（每个对象建档、入库时从飞书同步外部字段）只在「全部」里看。
const SYSTEM_EVENTS = new Set(["创建", "同步"]);

// 推进记录的三种看法：推进记录（回填的历史事件、决策、状态变化等，不含系统记录和冲突）、冲突、全部。
// 新的在上；没注日期的放在最后（它们的时间是入库时刻）。
export function timeline(events = [], view = "log") {
  const list = events.filter((e) => (view === "all" ? true : view === "conflict" ? e.type === "冲突" : !SYSTEM_EVENTS.has(e.type) && e.type !== "冲突"));
  const dated = list.filter((e) => !undated(e)).reverse(), rest = list.filter(undated).reverse();
  return [...dated, ...rest];
}

// 数据读进来的时间（#128）：有外部来源的写最后一次同步，没有的写入库时间。服务端还没有每日同步，
// 不标出来就看不出这些数据停在哪天。beijingTime 返回北京时间「YYYY-MM-DD HH:mm」，取月日。
export function syncNote(p) {
  const at = beijingTime(p.lastSyncAt || p.created_at || "");
  return at ? `${p.lastSyncAt ? "飞书同步" : "入库"} ${at.slice(5, 10).replace("-", ".")}` : ""; // 北京时间
}

// 数据截至：回填进来的历史事件里最晚的那天（系统记录、冲突、入库说明和没注日期的不算，它们的时间是入库时刻，不是业务发生的时间）。
export function dataAsOf(events = []) {
  const days = events.filter((e) => !SYSTEM_EVENTS.has(e.type) && e.type !== "冲突" && !undated(e) && !String(e.summary || "").startsWith(IMPORT_EVENT_PREFIX)).map((e) => dayOf(e.occurred_at)).filter(Boolean).sort();
  return days.at(-1) || null;
}

// 没写摘要的事件（如飞书同步）：按类型、字段、新值拼一句。
export function eventText(e) {
  if (e.summary) return e.summary;
  const after = e.after == null ? "" : typeof e.after === "string" ? e.after : JSON.stringify(e.after);
  return [e.type, e.field && `${e.field}${after ? ` → ${after}` : ""}`].filter(Boolean).join("：");
}

// 需求叶子的开发状态：以飞书为准的字段可能有冲突（两边都显示），或只有牛马之家自己的值。
export function leafStatus(leaf) {
  const v = leaf.dev_status || {};
  if (v.conflict && !v.ruling) return { text: "冲突待裁定", conflict: true };
  return { text: v.value ?? v.ruling?.value ?? "未排期", conflict: false, fromFeishu: Boolean(v.authority) && v.authority !== "niuma" };
}

// 指标表里每个指标最近一期的对账：同一个指标可能有几期，取期次最大的一条。
export function latestChecks(checks = []) {
  const out = new Map();
  for (const c of checks) { const old = out.get(c.metric_id); if (!old || String(c.period) > String(old.period)) out.set(c.metric_id, c); }
  return out;
}

// 指标按编号的数字顺序排（编号存成文字，「10」不能排在「2」前面）；不是数字的编号排在后面按文字排。
export function sortMetrics(metrics = []) {
  const n = (m) => (/^\d+$/.test(String(m.code ?? "")) ? Number(m.code) : Infinity);
  return [...metrics].sort((a, b) => n(a) - n(b) || String(a.code ?? "").localeCompare(String(b.code ?? "")));
}

// 对账差异：存的是相对差（新版 − 旧版）÷ 旧版，显示成百分数保留两位；不是数字的原样显示。
export function diffText(diff) {
  if (diff == null || diff === "") return "—";
  const x = Number(diff);
  if (!Number.isFinite(x)) return String(diff);
  if (x === 0) return "0";
  const pct = (x * 100).toFixed(2);
  return `${pct === "0.00" || pct === "-0.00" ? (x > 0 ? "<0.01" : ">-0.01") : pct}%`;
}
