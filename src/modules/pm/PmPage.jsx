import { useEffect, useRef, useState } from "react";
import { PixelIcon } from "../../ui/bitmap.jsx";
import { apiSend, useApi } from "../../api.js";
import { href } from "../../router.js";
import { Button, Card, Empty, Loadable, Modal, PageHeader, PhaseSteps, Segmented, StatStrip, Tabs, Tag } from "../../ui/components.jsx";
import { WriteBox, useWriteFlow } from "../../ui/write-flow.jsx";
import { activePhases, dataAsOf, syncNote, dayOf, diffText, eventText, latestChecks, sortMetrics, leafStatus, openRisks, openTasks, timeline, undated, upcomingMilestones } from "./pm-view.js";

// 项目状态中心（#/pm，规划 docs/项目板块重构-行动规划-2026-11-29.md §7；常浩 2026-11-30 回「改，先出页面」：门 B 入库和门 C 只读主页并成一步）。
// 两个公司项目（企微侧边栏、中台数据看板）的阶段、接下来的节点、待常浩决策、需求树或指标表、风险、推进记录；每条能点「出处」看证据。
// 只读试用：现有「项目」页和首页不动，这一页不进侧栏；唯一的写入是第一次的「确认入库」（预览 → 确认 → 回读）。
export default function PmPage({ route = [] }) {
  const list = useApi("/api/v3/pm/projects");
  const imp = useApi("/api/v3/pm/import");
  const reload = () => { list.reload(); imp.reload(); };
  return (
    <>
      <PageHeader title="项目状态中心" subtitle="两个公司项目的阶段、待决策、推进记录和每条的出处；试用期只读，现有「项目」页照常" />
      <Loadable state={imp} name="迁移预览">{(s) => (s.available && s.projects.some((p) => !p.imported) ? <ImportPanel summary={s} onSaved={list.reload} onDone={reload} /> : null)}</Loadable>
      <Loadable state={list} name="项目" big>{(projects) => (projects.length ? <Projects projects={projects} active={route[0]} /> : <Empty>两个项目还没入库：在上面看过迁移预览后点「确认入库」。</Empty>)}</Loadable>
    </>
  );
}

function Projects({ projects, active }) {
  const id = projects.some((p) => p.id === active) ? active : projects[0].id;
  const items = projects.map((p) => ({ key: p.id, label: p.name, href: href("pm", p.id), desc: `${p.kind || "未写类型"}项目` }));
  return <><Tabs items={items} active={id} /><ProjectHome key={id} id={id} /></>;
}

// ---------- 入库（门 B）----------
const OBJECT_TEXT = { project: "项目", phase: "阶段", milestone: "里程碑", requirement: "需求", task: "任务", metric: "指标", metric_check: "对账", decision: "决策", risk: "风险", event: "历史事件" };
const counts = (m) => Object.entries(m).map(([k, n]) => `${OBJECT_TEXT[k] || k} ${n}`).join("、");

// 入库成功（回读到两个项目）时下面的项目立刻刷新出来；成功提示关掉后入库框收起。
function ImportPanel({ summary, onSaved, onDone }) {
  const flow = useWriteFlow();
  const last = useRef(flow.phase);
  useEffect(() => { if (last.current === "saved" && flow.phase === "idle") onDone(); last.current = flow.phase; }, [flow.phase]); // 只看阶段变化
  const todo = summary.projects.filter((p) => !p.imported);
  const preview = () => flow.preview(() => apiSend("GET", "/api/v3/pm/import"));
  const confirm = () => flow.confirm(
    (p) => apiSend("POST", "/api/v3/pm/import/confirm", { token: p.token }),
    async (receipt) => {
      const names = (await apiSend("GET", "/api/v3/pm/projects")).map((p) => p.name);
      const ok = receipt.results.every((r) => names.includes(r.project));
      if (ok) onSaved();
      return ok;
    },
  );
  return (
    <Card title="迁移入库" className="pm-import" extra={flow.phase === "idle" && <Button variant="primary" onClick={preview}>预览入库</Button>}>
      <p className="small muted pm-import-note">从飞书功能清单、亚古兽项目档案、进度卡片、指标评审定稿等来源整理出的迁移预览，确认后建进牛马之家；飞书表照常维护，不会被改。</p>
      <div className="table-wrap">
        <table className="grid compact pm-import-table">
          <thead><tr><th>项目</th><th className="r">要建</th><th className="r">已确认</th><th className="r">待验证</th><th className="r">冲突</th><th className="r">跳过</th><th>其中</th></tr></thead>
          <tbody>
            {todo.map((p) => (
              <tr key={p.project}>
                <td>{p.project}</td><td className="r">{p.fresh}</td><td className="r">{p.tiers["已确认"] || 0}</td><td className="r">{p.tiers["待验证"] || 0}</td>
                <td className="r">{p.conflicts}</td><td className="r">{p.problems.length}</td><td className="small">{counts(p.byObject)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <WriteBox flow={flow} title="入库前预览" confirmLabel="确认入库" savedText="已入库，回读到两个项目，下面已刷新" onConfirm={confirm} onRepreview={preview} onReread={() => { flow.resolve(); onDone(); }}>
        {(p) => (
          <ul className="pm-import-list">
            {p.projects.filter((x) => !x.imported).map((x) => (
              <li key={x.project}>
                <strong>{x.project}</strong>：建 {x.fresh} 条（{counts(x.byObject)}），{x.conflicts} 处冲突两边都留着、记进推进记录等你裁定；
                {x.problems.length ? `跳过 ${x.problems.length} 条对不上的（${x.problems.map((y) => y.problem).join("；")}）` : "没有要跳过的"}。
              </li>
            ))}
            <li className="muted">已确认的条目核实人记为常浩；待验证的照旧标「待验证」。同名项目已入库的不会再入。</li>
          </ul>
        )}
      </WriteBox>
    </Card>
  );
}

// ---------- 项目主页（门 C，只读）----------
function ProjectHome({ id }) {
  const state = useApi(`/api/v3/pm/projects/${id}`);
  const events = useApi(`/api/v3/pm/projects/${id}/events`);
  const [source, setSource] = useState(null); // { type, id, title }：正在看出处的那一条
  const show = (type, obj, title) => setSource({ type, id: obj.id, title });
  return (
    <Loadable state={state} name="项目" big>{(p) => (
      <div className="pm-home">
        <Overview p={p} events={events.data || []} />
        <div className="pm-cols cols-5-7">
          <Upcoming p={p} show={show} />
          <PendingDecisions list={p.pendingDecisions} show={show} />
        </div>
        {p.kind === "指标型" ? <Metrics p={p} show={show} /> : <RequirementTree list={p.requirements} show={show} />}
        <div className="pm-cols cols-6-6">
          <Risks list={p.risks} show={show} />
          <Decided list={p.decisions} show={show} />
        </div>
        <Loadable state={events} name="推进记录">{(list) => <Timeline list={list} show={show} />}</Loadable>
        {source && <SourceModal target={source} onClose={() => setSource(null)} />}
      </div>
    )}</Loadable>
  );
}

function Overview({ p, events }) {
  const phases = activePhases(p.phases);
  const conflicts = events.filter((e) => e.type === "冲突").length;
  const asOf = dataAsOf(events);
  return (
    <>
      <StatStrip items={[
        { label: "当前阶段", value: phases.length || "—", unit: phases.length ? "个进行中" : "", foot: phases.map((x) => x.name).join("、") || (p.phases.length ? "没有进行中的阶段" : "这个项目没有分阶段") },
        { label: "待你决策", value: p.pendingDecisions.length, foot: p.pendingDecisions[0]?.question || "没有待决策的事", tone: p.pendingDecisions.length ? "signal" : undefined },
        { label: "未解除风险", value: openRisks(p.risks).length, foot: `高或阻塞 ${openRisks(p.risks).filter((r) => ["高", "阻塞"].includes(r.level)).length} 条` },
        { label: "待裁定冲突", value: conflicts, foot: conflicts ? "几处说法不一致，见推进记录「冲突」" : "没有冲突" },
        { label: "数据截至", value: asOf ? asOf.slice(5).replace("-", ".") : "—", foot: [syncNote(p), `健康度：${p.health || "未定"}`].filter(Boolean).join(" · ") },
      ]} />
      {p.phases.length > 0 && <PhaseSteps items={p.phases.map((x) => ({ key: x.id, name: x.name, state: x.status === "已完成" ? "done" : x.status === "进行中" ? "cur" : "todo", note: [x.status, x.plan_end && `计划 ${x.plan_end.slice(5)}`].filter(Boolean).join(" · ") }))} />}
    </>
  );
}

// 每条右侧的「出处」和档位：已确认的不标，待验证 / 未知的标出来。
function Tail({ type, obj, title, show }) {
  return (
    <span className="pm-tail">
      {obj.assurance && obj.assurance !== "已确认" && <span className="pm-tier">{obj.assurance}</span>}
      <button type="button" className="pm-src" onClick={() => show(type, obj, title)}>出处</button>
    </span>
  );
}

const MS_TONE = { 延期: "red", 进行中: "blue" };
function Upcoming({ p, show }) {
  const ms = upcomingMilestones(p.milestones), tasks = openTasks(p.tasks);
  return (
    <Card title="接下来" extra={<span className="small muted">{ms.length} 个节点 · {tasks.length} 件待办</span>}>
      {!ms.length && !tasks.length ? <p className="small muted">没有未完成的节点和待办。</p> : (
        <ul className="pm-list">
          {ms.map((m) => (
            <li key={m.id}>
              <span className="pm-date mono">{m.plan_date ? m.plan_date.slice(5) : "未定"}</span>
              <span className="pm-main"><strong>{m.name}</strong>{m.requirements && <span className="small muted">{m.requirements}</span>}</span>
              <Tag tone={MS_TONE[m.status] || "neutral"}>{m.status || "未写状态"}</Tag>
              <Tail type="milestone" obj={m} title={m.name} show={show} />
            </li>
          ))}
          {tasks.map((t) => (
            <li key={t.id}>
              <span className="pm-date mono">{t.due ? t.due.slice(5) : "未定"}</span>
              <span className="pm-main"><span>{t.title}</span><span className="small muted">{t.owner ? `负责：${t.owner}` : "没写负责人"}</span></span>
              <Tag>{t.status}</Tag>
              <Tail type="task" obj={t} title={t.title} show={show} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function PendingDecisions({ list, show }) {
  return (
    <Card title="待你决策" extra={<span className="small muted">{list.length} 件</span>}>
      {!list.length ? <p className="small muted">没有待你决策的事。</p> : (
        <ul className="pm-list">
          {list.map((d) => (
            <li key={d.id}>
              <span className="pm-main"><strong>{d.question}</strong>{d.recommendation && <span className="small muted">推荐：{d.recommendation}</span>}</span>
              <Tail type="decision" obj={d} title={d.question} show={show} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// 需求树（功能型）：模块 → 功能点 → 小需求。模块默认收起，显示汇总；叶子的开发状态以飞书功能清单为准。
const ROLLUP_TONE = { 已上线: "green", 部分上线: "blue", 待裁定: "orange" };
function RequirementTree({ list, show }) {
  const [open, setOpen] = useState(() => new Set());
  const toggle = (rid) => setOpen((s) => { const n = new Set(s); n.has(rid) ? n.delete(rid) : n.add(rid); return n; });
  const leaves = (n) => (n.leaf ? 1 : n.children.reduce((k, c) => k + leaves(c), 0));
  const row = (n, depth) => {
    const st = n.leaf ? leafStatus(n) : null;
    return (
      <li key={n.id} className={`pm-req depth-${depth}`}>
        <div className="pm-req-row">
          {n.leaf ? <span className="pm-twist" aria-hidden="true" /> : (
            <button type="button" className="pm-twist" aria-expanded={open.has(n.id)} aria-label={open.has(n.id) ? "收起" : "展开"} onClick={() => toggle(n.id)}><PixelIcon name={open.has(n.id) ? "down" : "right"} /></button>
          )}
          <span className="pm-main"><span className={depth === 0 ? "pm-req-title is-module" : "pm-req-title"}>{n.title}</span>{n.workstream && depth === 0 && <span className="small muted">{n.workstream}</span>}</span>
          {n.scope_status && n.scope_status !== "确认要做" && <Tag tone="neutral">{n.scope_status}</Tag>}
          {st ? <Tag tone={st.conflict ? "orange" : st.text === "已上线" ? "green" : st.text === "开发中" || st.text === "测试中" ? "blue" : "neutral"}>{st.text}</Tag>
            : <Tag tone={ROLLUP_TONE[n.rollup?.label] || "neutral"}>{n.rollup?.label || "—"} · {leaves(n)} 项</Tag>}
          <Tail type="requirement" obj={n} title={n.title} show={show} />
        </div>
        {!n.leaf && open.has(n.id) && <ul>{n.children.map((c) => row(c, depth + 1))}</ul>}
      </li>
    );
  };
  return (
    <Card title="需求" extra={<span className="small muted">开发状态以飞书功能清单为准，两边不一致标「冲突待裁定」</span>} className="pm-row">
      {!list.length ? <p className="small muted">还没有需求。</p> : <ul className="pm-tree">{list.map((n) => row(n, 0))}</ul>}
    </Card>
  );
}

// 指标表（指标型）：编号、名称、负责部门、口径状态、最近一期对账结论。
const CHECK_TONE = { 一致: "green", 差异已解释: "blue", 有差异待解释: "amber", 不通过: "red" };
function Metrics({ p, show }) {
  const checks = latestChecks(p.metricChecks);
  const period = [...checks.values()][0]?.period;
  return (
    <Card title="指标" extra={<span className="small muted">{p.metrics.length} 项 · 对账 {period || "—"}</span>} className="pm-row">
      <div className="table-wrap pm-metrics">
        <table className="grid compact">
          <thead><tr><th className="r">编号</th><th>指标</th><th>负责</th><th>口径</th><th>对账结论</th><th className="r">差异</th><th className="pm-act" /></tr></thead>
          <tbody>
            {sortMetrics(p.metrics).map((m) => {
              const c = checks.get(m.id);
              return (
                <tr key={m.id}>
                  <td className="r">{m.code}</td>
                  <td><strong>{m.name}</strong>{m.definition && <div className="small muted pm-clip" title={m.definition}>{m.definition}</div>}</td>
                  <td className="small">{m.owner || "—"}</td>
                  <td><Tag>{m.status || "未写"}</Tag></td>
                  <td>{c ? <Tag tone={CHECK_TONE[c.conclusion] || "neutral"}>{c.conclusion || "未写"}</Tag> : <span className="small muted">没有对账</span>}</td>
                  <td className="r small" title={c?.diff ?? undefined}>{diffText(c?.diff)}</td>
                  <td className="pm-act"><Tail type="metric" obj={m} title={`#${m.code} ${m.name}`} show={show} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

const RISK_TONE = { 阻塞: "red", 高: "red", 中: "amber" };
function Risks({ list, show }) {
  const open = openRisks(list);
  return (
    <Card title="风险" extra={<span className="small muted">未解除 {open.length} 条</span>}>
      {!open.length ? <p className="small muted">没有未解除的风险。</p> : (
        <ul className="pm-list">
          {open.map((r) => (
            <li key={r.id}>
              <Tag tone={RISK_TONE[r.level] || "neutral"}>{r.level || "未定"}</Tag>
              <span className="pm-main"><span>{r.title}</span>{r.mitigation && <span className="small muted pm-clip" title={r.mitigation}>应对：{r.mitigation}</span>}</span>
              <Tail type="risk" obj={r} title={r.title} show={show} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// 已定的决策：最近的在上，默认 8 条，可展开全部。
function Decided({ list, show }) {
  const [all, setAll] = useState(false);
  const done = list.filter((d) => d.status === "已决定").reverse();
  const shown = all ? done : done.slice(0, 8);
  return (
    <Card title="已定的决策" extra={done.length > 8 && <Button onClick={() => setAll((v) => !v)}>{all ? "收起" : `展开全部 ${done.length} 条`}</Button>}>
      {!done.length ? <p className="small muted">还没有已定的决策。</p> : (
        <ul className="pm-list">
          {shown.map((d) => (
            <li key={d.id}>
              <span className="pm-main"><span>{d.question}</span><span className="small muted pm-clip" title={d.decision}>{d.decision}</span></span>
              <Tail type="decision" obj={d} title={d.question} show={show} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// 推进记录：默认看历史事件、决策和变化（不含建档、同步这类系统记录），冲突单看。
const VIEWS = [["log", "推进记录"], ["conflict", "冲突"], ["all", "全部（含系统记录）"]];
const EVENT_TONE = { 冲突: "orange", 决策: "blue", 状态变化: "blue" };
function Timeline({ list, show }) {
  const [view, setView] = useState("log");
  const [limit, setLimit] = useState(40);
  const rows = timeline(list, view);
  return (
    <Card title="推进记录" extra={<Segmented options={VIEWS} value={view} onChange={(v) => { setView(v); setLimit(40); }} />} className="pm-row">
      {!rows.length ? <p className="small muted">{view === "conflict" ? "没有冲突。" : "还没有推进记录。"}</p> : (
        <>
          <ul className="pm-list pm-timeline">
            {rows.slice(0, limit).map((e) => (
              <li key={e.id}>
                <span className={`pm-date mono${undated(e) ? " is-undated" : ""}`}>{undated(e) ? "未注日期" : dayOf(e.occurred_at) || "—"}</span>
                <span className="pm-type">{e.type !== "回填" && <Tag tone={EVENT_TONE[e.type] || "neutral"}>{e.type}</Tag>}</span>
                <span className="pm-main"><span>{eventText(e)}</span></span>
                <Tail type="event" obj={e} title={eventText(e)} show={show} />
              </li>
            ))}
          </ul>
          {rows.length > limit && <div className="pm-more"><Button onClick={() => setLimit((n) => n + 80)}>再看 {Math.min(80, rows.length - limit)} 条（共 {rows.length} 条）</Button></div>}
        </>
      )}
    </Card>
  );
}

// 出处：挂在这一条上的证据（来源、定位、原文摘录、档位、谁核实的）。
const LOC_TEXT = { path: "文件", line: "行", jsonPath: "位置", heading: "小节", messageId: "消息", chatId: "会话", docToken: "文档", revision: "版本", appToken: "多维表格", tableId: "数据表", recordId: "记录", date: "日期" };
function SourceModal({ target, onClose }) {
  const state = useApi(`/api/v3/pm/evidence?targetType=${encodeURIComponent(target.type)}&targetId=${encodeURIComponent(target.id)}`);
  return (
    <Modal open onClose={onClose} title={`出处 · ${target.title}`} icon="link" wide>
      <Loadable state={state} name="出处">{(list) => (!list.length ? <p className="small muted">这一条没有挂出处（入库或系统自动记的）。</p> : (
        <ul className="pm-evidence">
          {list.map((e) => (
            <li key={e.id}>
              <div className="pm-ev-head">
                <Tag tone={e.tier === "已确认" ? "green" : "neutral"}>{e.tier}</Tag>
                <strong>{e.sourceSystem}</strong>
                {e.occurredAt && <span className="small muted mono">{dayOf(e.occurredAt) || e.occurredAt}</span>}
                {e.verifiedBy && <span className="small muted">核实：{e.verifiedBy}</span>}
              </div>
              <dl className="pm-ev-loc">
                {Object.entries(e.locator || {}).map(([k, v]) => <div key={k}><dt>{LOC_TEXT[k] || k}</dt><dd className="mono">{String(v)}</dd></div>)}
              </dl>
              {e.excerpt && <blockquote className="pm-ev-quote">{e.excerpt}</blockquote>}
              {e.url && <a className="small" href={e.url} target="_blank" rel="noreferrer">打开原文 <PixelIcon name="external" /></a>}
            </li>
          ))}
        </ul>
      ))}</Loadable>
    </Modal>
  );
}
