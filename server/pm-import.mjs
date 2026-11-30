// 项目回填入库（门 B，规划 docs/项目板块重构-行动规划-2026-11-29.md §7、§8）。
// 迁移预览（scripts/pm-migration-preview.mjs 生成的 迁移预览.json）里每个项目的条目，按真实服务层建一遍：
// 预览时在临时库里试建（dryRun），常浩在页面确认后在正式库里真建，两边是同一段代码，预览里「建不成」的条目入库时同样跳过。
// 普通对象走 createDirect（字段、引用、需求树、交叉校验、要证据的取值都查）；飞书叶子的外部权威字段走正式的
// addSource → registerExternal → syncExternal；事件走 addEvent，挂上它引用的对象；预览里列出的冲突记成「冲突」事件，两边说法都写进去，不挑。
// 引用的目标必须已经建好：没建成的报「依赖的 X 没建成」，存在但还没建的（顺序不对）也报，不当成空引用。和飞书对上（sameAs）的不重复建，引用它的改指向飞书那条。
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { OWNER } from './pm-model.mjs';
import { failure } from './http.mjs';

const ORDER = ['phase', 'milestone', 'requirement', 'metric', 'metric_check', 'task', 'decision', 'risk'];
const REF_TARGET = { parent: 'requirement', requirement: 'requirement', requirements: 'requirement', milestone: 'milestone', phase: 'phase', metric: 'metric' };

// 把一个项目的条目建进 pm。verifiedAt：「已确认」证据的核实时间（入库那一刻，核实人是常浩）。返回 { projectId, created, events, problems }。
export function importPart(pm, part, { verifiedAt, by } = {}) {
  const problems = [];
  const items = part.items, byKeyMap = new Map(items.map(i => [i.key, i]));
  const eff = k => (k && byKeyMap.get(k)?.sameAs) || k;
  const at = it => `${part.project}｜${it.key}`;
  const evidence = it => [{ ...it.evidence, tier: it.tier, ...(it.tier === '已确认' && { verifiedBy: OWNER, verifiedAt }) }];
  const when = it => it.values?.occurredAt ?? it.evidence?.occurredAt ?? undefined;
  const proj = items.find(i => i.object === 'project');
  const projectId = pm.createDirect('project', null, { name: part.project, ...(proj?.values || {}) }, { by, ...(proj && { evidence: evidence(proj), occurredAt: when(proj) }) });
  const ids = new Map(), failed = new Set(), sources = new Map();
  const stop = message => Object.assign(new Error(message), { status: 424 });
  const ref = (it, name) => {
    const k = eff(it.resolved?.[name]); if (!k) return null;
    if (failed.has(k)) throw stop(`依赖的「${k}」没建成`);
    if (!ids.has(k)) throw stop(`引用的「${k}」还没建（入库顺序不对）`);
    return ids.get(k);
  };
  const values = it => {
    const v = { ...it.values };
    for (const k of Object.keys(v)) if (v[k] === null) delete v[k];
    if (it.object === 'requirement') { const parent = it.resolved?.parent ? ref(it, 'parent') : ref(it, 'requirement'); if (parent) v.parent_id = parent; }
    if (it.object === 'milestone') { const ph = ref(it, 'phase'); if (ph) v.phase_id = ph; }
    if (it.object === 'task') { const r = ref(it, 'requirement'), m = ref(it, 'milestone'); if (r) v.requirement_id = r; if (m) v.milestone_id = m; }
    if (it.object === 'metric_check') { const m = ref(it, 'metric'); if (m) { v.metric_id = m; v.metric_version_id = pm.metricVersions(m)[0]?.id; } }
    return v;
  };
  // 外部权威字段：同一张飞书表登记一个来源，负责这张表映射出的外部字段。
  const external = (it, id) => {
    const fields = Object.keys(it.external || {}); if (!fields.length) return;
    const loc = it.evidence?.locator || {}, k = `${loc.appToken}|${loc.tableId}`;
    if (!sources.has(k)) sources.set(k, pm.addSource(projectId, { kind: '飞书多维表格', locator: { appToken: loc.appToken, tableId: loc.tableId }, fields }));
    for (const f of fields) {
      pm.registerExternal(it.object, id, f, sources.get(k));
      if (it.external[f].value != null) pm.syncExternal(it.object, id, f, { value: it.external[f].value, evidence: { ...it.evidence, tier: it.tier } });
    }
  };
  // 一条对象（连同它的外部字段）在一个保存点里建：外部字段登记失败时对象也不留。
  const create = it => {
    try { pm.transaction(() => { const id = pm.createDirect(it.object, projectId, values(it), { by, occurredAt: when(it), evidence: evidence(it) }); external(it, id); ids.set(it.key, id); }); }
    catch (e) { if (!e.status) throw e; failed.add(it.key); problems.push({ at: at(it), problem: `试入库失败：${e.message}` }); }
  };
  for (const type of ORDER) {
    let todo = items.filter(i => i.object === type && !i.sameAs);
    if (type !== 'requirement') { todo.forEach(create); continue; }
    // 需求按上级先建：一轮建不动（上级没建、也没失败）的就是引用成环。
    while (todo.length) {
      const ready = todo.filter(it => { const k = eff(it.resolved?.parent ?? it.resolved?.requirement); return !k || ids.has(k) || failed.has(k) || !byKeyMap.has(k); });
      if (!ready.length) { for (const it of todo) { failed.add(it.key); problems.push({ at: at(it), problem: '试入库失败：上级需求引用成环' }); } break; }
      ready.forEach(create);
      todo = todo.filter(it => !ready.includes(it));
    }
  }
  // 全部建完后，每条（含事件、只作说明的引用）引用的目标都要建成了；引用没建成的事件不入库。
  const broken = new Set();
  for (const it of items) {
    if (failed.has(it.key)) continue;
    for (const [name, v] of Object.entries(it.resolved || {})) for (const k of [].concat(v).filter(Boolean).map(eff)) {
      if (!ids.has(k)) { broken.add(it.key); problems.push({ at: at(it), problem: `引用 ${name} 的「${k}」${failed.has(k) ? '没建成' : '不在这次入库范围里'}` }); }
    }
  }
  // 和飞书对上的条目（sameAs）不重复建，但它的证据是同一需求的补充证据，挂到飞书那条上（#117 审查 NMP117-P1-01）。
  let events = 0;
  for (const it of items.filter(i => i.sameAs)) {
    const target = ids.get(it.sameAs);
    if (!target) { problems.push({ at: at(it), problem: `补充证据没挂上：对上的「${it.sameAs}」没建成` }); continue; }
    try { pm.attachEvidence(it.object, target, evidence(it), { by, occurredAt: when(it), summary: `补充证据：${it.values?.title ?? it.key}（来自 ${it.key}）` }); events++; }
    catch (e) { if (!e.status) throw e; problems.push({ at: at(it), problem: `补充证据没挂上：${e.message}` }); }
  }
  for (const it of items.filter(i => i.object === 'event' && !broken.has(i.key))) {
    const target = Object.entries(it.resolved || {}).flatMap(([name, v]) => [].concat(v).filter(Boolean).map(k => [REF_TARGET[name], ids.get(eff(k))])).find(([t, id]) => t && id);
    try { pm.addEvent(projectId, { type: it.values.type, summary: it.values.summary, occurredAt: when(it), by, evidence: evidence(it), ...(target && { targetType: target[0], targetId: target[1] }) }); events++; }
    catch (e) { if (!e.status) throw e; problems.push({ at: at(it), problem: `试入库失败：${e.message}` }); }
  }
  // 预览里列出的冲突：两边（或几边）的说法原样记进一条「冲突」事件，等常浩裁定。
  for (const c of part.conflicts || []) {
    const sides = (c.sides || []).map(s => `「${typeof s.value === 'string' ? s.value : JSON.stringify(s.value)}」`).join(' 对 ');
    pm.addEvent(projectId, { type: '冲突', summary: `${c.about}：${sides}${c.note ? `。${c.note}` : ''}`, by }); events++;
  }
  return { projectId, created: ids.size + 1, events, problems };
}

// ---------- 门 B：常浩在页面确认入库 ----------
const fingerprint = text => createHash('sha256').update(text).digest('hex');
const countBy = (list, f) => list.reduce((m, x) => ((m[f(x)] = (m[f(x)] || 0) + 1), m), {});

function readPreview(file) {
  if (!file || !existsSync(file)) return null;
  const text = readFileSync(file, 'utf8');
  return { text, token: fingerprint(text), preview: JSON.parse(text) };
}

// 给页面看的入库预览：每个项目要建几条、各类多少、档位、冲突、未知、预览里试建不成的条目；牛马之家里已经有同名项目的标出来（不会再入库）。
export function importSummary(pm, file) {
  const got = readPreview(file);
  if (!got) return { available: false, file };
  const existing = new Set(pm.projects().map(p => p.name));
  return {
    available: true, file, token: got.token,
    projects: got.preview.projects.map(p => {
      const fresh = p.items.filter(i => !i.sameAs);
      return { project: p.project, imported: existing.has(p.project), items: p.items.length, fresh: fresh.length, merged: p.items.length - fresh.length,
        byObject: countBy(fresh, i => i.object), tiers: countBy(fresh, i => i.tier), conflicts: (p.conflicts || []).length, unknowns: (p.unknowns || []).length,
        sources: (p.sources || []).map(s => ({ name: s.name, version: s.version ?? null })), problems: p.problems || [] };
    }),
  };
}

// 确认入库：token 必须等于页面看到的那份预览的指纹（文件改过就要重新看）；只入还没有同名项目的；整批一个事务，出意外整批不留。
export function confirmImport(pm, file, { token, now = () => new Date().toISOString() } = {}) {
  const got = readPreview(file);
  if (!got) throw failure(404, '没有找到迁移预览文件');
  if (token !== got.token) throw Object.assign(failure(409, '迁移预览文件在你看过之后变了，请刷新后重新确认'), { code: 'PM_STALE' });
  const existing = new Set(pm.projects().map(p => p.name));
  const todo = got.preview.projects.filter(p => !existing.has(p.project));
  if (!todo.length) throw failure(409, '这两个项目都已经入库，不会重复入库');
  const verifiedAt = now();
  return pm.transaction(() => todo.map(part => {
    // 预览里列为有问题的条目（格式不对、引用对不上、试建不成）一律不入库：引用对不上的需求照建会变成没有上级的孤立节点。
    const flagged = new Set((part.problems || []).map(x => x.at.slice(part.project.length + 1)));
    const r = importPart(pm, { ...part, items: part.items.filter(i => i.object === 'project' || !flagged.has(i.key)) }, { verifiedAt, by: OWNER });
    const skipped = [...(part.problems || []), ...r.problems.filter(x => !part.problems?.some(y => y.at === x.at))];
    pm.addEvent(r.projectId, { type: '回填', by: OWNER, summary: `常浩在页面确认迁移入库：建 ${r.created} 个对象、${r.events} 条事件，跳过 ${skipped.length} 条预览里列为有问题的（迁移预览指纹 ${got.token.slice(0, 12)}）` });
    return { project: part.project, projectId: r.projectId, created: r.created, events: r.events, problems: skipped };
  }));
}
