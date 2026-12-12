// 项目状态中心的服务层（规划 docs/项目板块重构-行动规划-2026-11-29.md §3、§6）：对象读写、推进事件、证据、
// 外部权威字段与冲突、待确认提交（版本检查、幂等、单项一个事务）。v13 不做按项目授权（规划 §6.5）。
// 写入只有两条路：常浩在页面确认提交（confirm），以及门 B 的迁移入库（同样走 submission）；智能体只能 submit。
// 常浩在页面上直接改的内容也先生成一份提交（origin=page，submitOwner）当预览，再走同一个 confirm（#105）。
import { createHash, randomBytes } from 'node:crypto';
import { failure } from './http.mjs';
import { PM_TYPES, TIERS, SOURCE_SYSTEMS, LOCATOR_KEYS, LOCAL_FILE_ANCHORS, SOURCE_LOCATOR_KEYS, LOCATOR_AGENT_HIDDEN, locatorKeys, locatorValueError, isHttpUrl, EVENT_TYPES, METRIC_DEFINITION_FIELDS, OWNER, typeOf, fieldError, agentMay } from './pm-model.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = (status, message, extra) => Object.assign(failure(status, message), extra);
const encode = (f, v) => (v === undefined ? null : f?.type === 'json' ? JSON.stringify(v) : v);
const decodeRow = (type, row) => {
  if (!row) return null;
  const out = { ...row, type };
  for (const [name, f] of Object.entries(typeOf(type).fields)) if (f.type === 'json' && typeof out[name] === 'string') out[name] = JSON.parse(out[name]);
  return out;
};
const parse = text => (text == null ? null : JSON.parse(text));
const OPS = ['create', 'update', 'evidence', 'suggest'];
// 父级需求改成这两种范围状态时，下面的叶子默认跟随（§6.2 需求树父子规则）。
const CASCADE_SCOPES = ['不做', '暂缓'];
const filled = v => (typeof v === 'string' && v.trim() !== '') || (typeof v === 'number' && Number.isFinite(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// §6.3 证据本身合不合格（来源、定位、档位、摘录）；agent=true 表示智能体交来的，不能自标「已确认」；
// owner=true 表示常浩在页面上交的，「已确认」的核实人和时间由服务端在确认时记，不要求请求里带。返回错误说明或 null。
export function evidenceError(ev, { agent = false, owner = false } = {}) {
  if (!ev || typeof ev !== 'object') return '证据格式不对';
  if (!SOURCE_SYSTEMS.includes(ev.sourceSystem)) return `证据来源系统只能是：${SOURCE_SYSTEMS.join(' / ')}`;
  const loc = ev.locator;
  if (!loc || typeof loc !== 'object' || Array.isArray(loc)) return '证据要有定位（locator）';
  const miss = LOCATOR_KEYS[ev.sourceSystem].filter(k => !filled(loc[k]));
  if (miss.length) return `「${ev.sourceSystem}」证据的定位缺：${miss.join('、')}`;
  if (ev.sourceSystem === '本地文件' && !LOCAL_FILE_ANCHORS.some(k => filled(loc[k]))) return `本地文件证据要写 ${LOCAL_FILE_ANCHORS.join(' / ')} 之一`;
  const extra = Object.keys(loc).filter(k => !locatorKeys(ev.sourceSystem).includes(k));
  if (extra.length) return `「${ev.sourceSystem}」证据的定位只能写 ${locatorKeys(ev.sourceSystem).join('、')}，不收 ${extra.join('、')}（原文放 excerpt）`;
  // 每个值按键本身的格式收（#111 审查 NMP111-P1-03）：合法键名下放一句原话也不收。
  const bad = Object.entries(loc).map(([k, v]) => [k, locatorValueError(k, v)]).filter(([, e]) => e);
  if (bad.length) return `证据定位的值格式不对（定位只写坐标，原文放 excerpt）：${bad.map(([k, e]) => `${k} 要是${e}`).join('；')}`;
  const tier = ev.tier ?? '待验证';
  if (!TIERS.includes(tier)) return `档位只能是：${TIERS.join(' / ')}`;
  if (agent && tier !== '待验证') return tier === '已确认' ? '「已确认」档位只由常浩在页面确认产生，智能体交的证据一律「待验证」' : '智能体交的证据一律「待验证」，不能自选档位';
  if (tier === '已确认' && !owner && (!filled(ev.verifiedBy) || !filled(ev.verifiedAt))) return '「已确认」证据要写核实人和核实时间';
  if (ev.excerpt && [...ev.excerpt].length > 300) return '摘录不超过 300 字';
  // 证据自身的链接和定位里的 url 一样只收 http(s)（#111 审查 NMP111-P2-06）。
  if (ev.url != null && !isHttpUrl(ev.url)) return '证据链接要是 http(s) 链接（不含空白，不超过 300 字）';
  return null;
}

// 时间统一成 UTC 的 ISO 字符串，排序、筛选按真实时间（#111 审查 NMP111-P2-02）。只写日期的按北京时间当天 0 点；
// 带时间的必须写时区（Z 或 ±hh:mm），日期本身要合法。不合格返回 null。
export function toInstant(value) {
  if (typeof value !== 'string') return null;
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  // 显式判断 Date 有效，再按日期往返校验（#111 审查 NMP111-P2-04：原来拿年份当真假，0001-01-01 换成 UTC 落到公元 0 年被误判）。
  if (d) { const t = new Date(`${value}T00:00:00+08:00`); return !Number.isNaN(t.getTime()) && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value ? t.toISOString() : null; }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const t = new Date(value);
  if (Number.isNaN(t.getTime())) return null;
  // 日期部分要和写的一致（防 2026-02-30 这类被顺延）：按它自己的时区换回来比。
  const off = value.endsWith('Z') ? 0 : (value.slice(-6, -5) === '-' ? -1 : 1) * (Number(value.slice(-5, -3)) * 60 + Number(value.slice(-2)));
  return new Date(t.getTime() + off * 60000).toISOString().slice(0, 10) === value.slice(0, 10) ? t.toISOString() : null;
}

// §6.2 需求树父级汇总：先去掉「不做」的子项，再按剩下的判断；只用于展示，不写库。
export function rollupLabel(children) {
  if (!children.length) return '未拆分';
  const kept = children.filter(c => c.scope_status !== '不做');
  if (!kept.length) return '不纳入范围';
  const launched = kept.filter(c => c.dev_status === '已上线').length;
  if (launched === kept.length) return '已上线';
  if (launched > 0) return '部分上线';
  if (kept.some(c => ['已排期', '开发中', '测试中'].includes(c.dev_status))) return '推进中';
  return '未开始';
}

export function createPmStore(db, { now = Date.now, newId = prefix => `pm-${prefix}-${randomBytes(6).toString('hex')}` } = {}) {
  const stamp = () => new Date(now()).toISOString();
  // 可嵌套：外层开事务，里层用保存点。门 B 入库把整批放在一个外层事务里（失败整批不留），单条建不成只退回那一条的保存点。
  // depth 只在这里加减一次：fn 出错和提交本身出错各走各的回滚，不会重复递减（#117 审查 NMP117-P2-01）。
  let depth = 0;
  const tx = fn => {
    const sp = depth ? `pm_sp${depth}` : null;
    const undo = () => { try { db.exec(sp ? `ROLLBACK TO ${sp}; RELEASE ${sp}` : 'ROLLBACK'); } catch { /* 原错误更要紧 */ } };
    db.exec(sp ? `SAVEPOINT ${sp}` : 'BEGIN IMMEDIATE');
    depth++;
    let r;
    try { r = fn(); } catch (e) { depth--; undo(); throw e; }
    depth--;
    try { db.exec(sp ? `RELEASE ${sp}` : 'COMMIT'); } catch (e) { undo(); throw e; }
    return r;
  };

  const row = (type, id) => decodeRow(type, db.prepare(`SELECT * FROM ${typeOf(type).table} WHERE id=?`).get(id));
  const must = (type, id) => { const r = row(type, id); if (!r) throw fail(404, `没有这个${type}：${id}`); return r; };
  const projectOf = (type, id) => (type === 'project' ? id : must(type, id).project_id);
  const children = id => db.prepare('SELECT * FROM pm_requirements WHERE parent_id=?').all(id);
  const external = (type, id, field) => db.prepare('SELECT * FROM pm_external_fields WHERE target_type=? AND target_id=? AND field=?').get(type, id, field);
  // 字段当前值（登记了外部来源的取外部原始值），JSON 形式，用来和证据挂接时记下的值比。
  const currentJson = (type, id, field) => { const x = external(type, id, field); return JSON.stringify((x ? parse(x.external_value) : row(type, id)?.[field]) ?? null); };
  // 某个字段的证据：只算挂在这个字段上、证明的值等于字段当前值的；field 为空时是对象本身的证据。对象级证据不算任何字段的证据。
  const evidenceFor = (type, id, field) => (field
    ? db.prepare('SELECT e.* FROM pm_evidence e JOIN pm_evidence_links l ON l.evidence_id=e.id WHERE l.target_type=? AND l.target_id=? AND l.field=? AND l.value=?').all(type, id, field, currentJson(type, id, field))
    : db.prepare("SELECT e.* FROM pm_evidence e JOIN pm_evidence_links l ON l.evidence_id=e.id WHERE l.target_type=? AND l.target_id=? AND l.field=''").all(type, id));

  function event(e) {
    if (!EVENT_TYPES.includes(e.type)) throw fail(422, `没有这类事件：${e.type}`);
    const id = newId('evt'), at = stamp();
    const occurred = e.occurredAt == null ? at : toInstant(e.occurredAt);
    if (!occurred) throw fail(422, `事件发生时间不合法：${e.occurredAt}（写 YYYY-MM-DD，或带时区的 ISO 时间）`);
    db.prepare('INSERT INTO pm_events (id,project_id,type,target_type,target_id,field,before,after,summary,occurred_at,recorded_at,confirmed_by,submission_item_id,corrects_event_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, e.projectId, e.type, e.targetType ?? null, e.targetId ?? null, e.field ?? null, e.before === undefined ? null : JSON.stringify(e.before), e.after === undefined ? null : JSON.stringify(e.after),
        e.summary ?? null, occurred, at, e.by ?? null, e.itemId ?? null, e.corrects ?? null);
    return id;
  }

  // owner：常浩在页面上确认的证据，「已确认」的核实人记 OWNER、核实时间记这次确认的时间，请求里带的一概不认。
  function addEvidence(projectId, ev, { agent = false, owner = false } = {}) {
    must('project', projectId);
    if (owner) { const { verifiedBy, verifiedAt, ...rest } = ev; ev = rest.tier === '已确认' ? { ...rest, verifiedBy: OWNER, verifiedAt: stamp() } : rest; }
    const err = evidenceError(ev, { agent }); if (err) throw fail(422, err);
    const tier = agent ? '待验证' : ev.tier ?? '待验证';
    const id = newId('evd');
    db.prepare('INSERT INTO pm_evidence (id,project_id,source_system,locator,url,occurred_at,collected_at,excerpt,verified_by,verified_at,tier) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, projectId, ev.sourceSystem, JSON.stringify(ev.locator), ev.url ?? null, ev.occurredAt ?? null, ev.collectedAt ?? stamp(), ev.excerpt ?? null, ev.verifiedBy ?? null, ev.verifiedAt ?? null, tier);
    return id;
  }
  // 挂证据：挂到字段时必须写明证明的值（value，原值，存成 JSON）；挂到对象或事件时 field 为空、不带值。
  const link = (evidenceId, type, id, field, value) => db.prepare('INSERT OR REPLACE INTO pm_evidence_links (evidence_id,target_type,target_id,field,value) VALUES (?,?,?,?,?)').run(evidenceId, type, id, field ?? '', field ? JSON.stringify(value ?? null) : null);
  // 提交项里的证据：已有证据给 { id }，新证据给完整字段；返回证据 ID 列表。
  // field 为 null：这批证据不支撑对象的当前值（例如证明的是另一个值），只挂到事件上；field 为 ''：挂到对象本身；否则挂到字段，value 是它证明的值。
  // agent：智能体交来的，一律新建、一律「待验证」，不能引用已有证据（提交时已拦，这里再兜一次）。
  const attach = (projectId, list, type, id, field, { agent = false, owner = false, value } = {}) => (list || []).map(ev => {
    if (ev.id && agent) throw fail(422, '智能体不能引用已有证据，请附新的证据记录');
    if (ev.id && !db.prepare('SELECT 1 FROM pm_evidence WHERE id=? AND project_id=?').get(ev.id, projectId)) throw fail(422, `没有这条证据：${ev.id}`);
    const evidenceId = ev.id ?? addEvidence(projectId, ev, { agent, owner });
    if (field !== null) link(evidenceId, type, id, field, value); return evidenceId;
  });
  const linkAll = (ids, eventId) => { for (const e of ids) link(e, 'event', eventId, ''); };
  // 字段值变了：旧值的证据不再挂在这个字段上（它们仍挂在当时的事件上），keep 是这次新附的证据。
  const unlinkField = (type, id, field, keep = []) => db.prepare(`DELETE FROM pm_evidence_links WHERE target_type=? AND target_id=? AND field=? ${keep.length ? `AND evidence_id NOT IN (${keep.map(() => '?').join(',')})` : ''}`).run(type, id, field, ...keep);

  // 建对象（在事务里由 confirm、页面或迁移调用）。evidence 是实际的证据记录（或已有证据 { id }），和对象在同一事务里挂上：
  // 挂到对象和「创建」事件；要证据的取值按实际挂上的条数判断，不收调用方自报的数量。
  function insert(type, projectId, values, { by, occurredAt, itemId, evidence = [], agent = false, owner = false } = {}) {
    const t = typeOf(type), id = newId(t.prefix), at = stamp();
    const cols = Object.keys(values);
    if (!Array.isArray(evidence)) throw fail(422, 'evidence 要是数组');
    for (const k of cols) {
      const err = fieldError(type, k, values[k]); if (err) throw fail(422, err); refCheck(type, k, values[k], projectId);
      if (t.fields[k].needsEvidence?.includes(values[k]) && !evidence.length) throw fail(422, `${type}.${k} 为「${values[k]}」必须至少挂一条证据`);
    }
    if (type === 'requirement') treeCheck(null, values);
    crossCheck(type, values);
    const base = type === 'project' ? ['id'] : ['id', 'project_id'];
    const names = [...base, ...cols, 'created_at', 'updated_at'];
    db.prepare(`INSERT INTO ${t.table} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`)
      .run(...(type === 'project' ? [id] : [id, projectId]), ...cols.map(k => encode(t.fields[k], values[k])), at, at);
    const pid = type === 'project' ? id : projectId;
    if (type === 'metric') db.prepare('INSERT INTO pm_metric_versions (id,metric_id,version_no,effective_at,change,reason,confirmed_by,content,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(newId('mtv'), id, 1, occurredAt ?? at, '首个版本', null, by ?? null, JSON.stringify(pick(values, METRIC_DEFINITION_FIELDS)), at);
    const eventId = event({ projectId: pid, type: '创建', targetType: type, targetId: id, after: values, by, occurredAt, itemId });
    const ids = attach(pid, evidence, type, id, '', { agent, owner });
    linkAll(ids, eventId);
    // 要证据的字段明确挂到字段上、记下证明的值；对象级挂接不算任何字段的证据。
    for (const k of cols) if (t.fields[k].needsEvidence?.includes(values[k])) for (const e of ids) link(e, type, id, k, values[k]);
    return id;
  }
  // 引用字段（父需求、所属阶段、工作线……）必须指向同一项目里存在的对象。
  function refCheck(type, field, value, projectId) {
    const f = typeOf(type).fields[field];
    if (f.type !== 'ref' || value == null) return;
    const target = row(f.target, value);
    if (!target || (f.target === 'project' ? target.id : target.project_id) !== projectId) throw fail(422, `${type}.${field} 指向的 ${f.target} 不在这个项目里：${value}`);
  }
  const refError = (...a) => { try { refCheck(...a); return null; } catch (e) { if (!e.status) throw e; return e.message; } };
  const LEAF_FIELDS = Object.entries(typeOf('requirement').fields).filter(([, f]) => f.leaf).map(([k]) => k);
  // 需求树结构（§6.2）：叶子字段只在叶子上（模块不算叶子）；父项不能是带着叶子字段的需求；不能挂出环。target 为 null 表示新建。
  function treeCheck(target, next) {
    const level = next.level !== undefined ? next.level : target?.level;
    const parentId = next.parent_id !== undefined ? next.parent_id : target?.parent_id;
    const hasKids = target ? children(target.id).length > 0 : false;
    for (const k of LEAF_FIELDS) {
      if (next[k] == null) continue;
      if (level === '模块') throw fail(422, `${k} 只存在叶子需求上，模块即使没有子项也只显示「未拆分」`);
      if (hasKids) throw fail(422, `${k} 只存在叶子需求上，「${target.title}」有子项，只显示汇总`);
    }
    if (target && next.level === '模块' && LEAF_FIELDS.some(k => target[k] != null || external('requirement', target.id, k))) throw fail(422, `「${target.title}」带着开发状态等叶子字段（或登记了外部来源），先清掉再改成模块`);
    if (next.parent_id == null) return;
    if (target && next.parent_id === target.id) throw fail(422, '需求不能挂在自己下面');
    const parent = row('requirement', parentId);
    if (LEAF_FIELDS.some(k => parent[k] != null) || LEAF_FIELDS.some(k => external('requirement', parent.id, k))) throw fail(422, `「${parent.title}」带着开发状态等叶子字段（或登记了外部来源），不能直接挂子项；先拆开或清掉`);
    for (let p = parent, n = 0; p && target && n < 1000; p = p.parent_id ? row('requirement', p.parent_id) : null, n++) if (p.id === target.id) throw fail(422, '需求不能挂到自己的下级下面（会形成环）');
  }
  // 跨字段的完整性（§6.1）：任务最多关联一个需求或一个里程碑；对账必须绑指标和该指标的某个版本。obj 是改后的整行。
  function crossCheck(type, obj) {
    // 决策改「已决定」：决定内容和依据必须同时在（§6.1「决定」）；页面上一项里一起改（values），不能只改状态。
    if (type === 'decision' && obj.status === '已决定' && (!filled(obj.decision) || !filled(obj.basis))) throw fail(422, '决策改「已决定」要同时写决定内容（decision）和依据（basis），在同一项里一起改');
    if (type === 'task' && obj.requirement_id != null && obj.milestone_id != null) throw fail(422, '任务只能关联一个需求或一个里程碑，不能两个都填');
    if (type === 'metric_check') {
      if (obj.metric_id == null || obj.metric_version_id == null) throw fail(422, '对账必须写指标（metric_id）和指标版本（metric_version_id）');
      const v = db.prepare('SELECT metric_id FROM pm_metric_versions WHERE id=?').get(obj.metric_version_id);
      if (!v || v.metric_id !== obj.metric_id) throw fail(422, `对账的指标版本 ${obj.metric_version_id} 不是指标 ${obj.metric_id} 的版本`);
    }
  }
  // §6.2 只提示、不拦的规则（v13）：页面在预览里显示。
  function hints(type, target, field, value) {
    const out = [];
    // 挪到范围状态已是「不做 / 暂缓」的父级下面：父级同值重提不会再跟随（NMP110-P2-01），这里提醒单独设范围状态（NMP110-P2-12）。
    if (type === 'requirement' && field === 'parent_id' && value) {
      for (let p = row('requirement', value); p; p = p.parent_id ? row('requirement', p.parent_id) : null) {
        if (CASCADE_SCOPES.includes(p.scope_status)) { out.push(`挪到的「${p.title}」范围状态是「${p.scope_status}」，挪进去的需求不会自动跟随，要就单独改它的范围状态`); break; }
      }
    }
    if (type === 'phase' && field === 'status' && value === '进行中') {
      const earlier = db.prepare("SELECT name FROM pm_phases WHERE project_id=? AND seq<? AND (status IS NULL OR status NOT IN ('已完成','已跳过'))").all(target.project_id, target.seq ?? 0);
      if (earlier.length) out.push(`前面的阶段还没完成：${earlier.map(p => p.name).join('、')}`);
    }
    if (type === 'project' && field === 'phase_id' && value) { const ph = row('phase', value); if (ph && ph.status !== '进行中') out.push(`「${ph.name}」现在是「${ph.status ?? '未填'}」，不是进行中`); }
    if (type === 'project' && field === 'status' && value === '已结束') {
      const last = db.prepare('SELECT id FROM pm_phases WHERE project_id=? ORDER BY seq DESC LIMIT 1').get(target.id);
      const open = last ? db.prepare("SELECT name FROM pm_milestones WHERE phase_id=? AND (acceptance IS NULL OR acceptance<>'已验收') AND (status IS NULL OR status<>'取消')").all(last.id) : [];
      if (!last) out.push('项目还没有阶段'); else if (open.length) out.push(`最后阶段还有未验收的里程碑：${open.map(m => m.name).join('、')}`);
    }
    return out;
  }
  const pick = (obj, keys) => Object.fromEntries(keys.filter(k => obj[k] !== undefined).map(k => [k, obj[k]]));

  // 改一个对象的一个或几个字段（changes：{ 字段: 新值 }）：§6.2 的转换规则在这里查；返回最后一条事件的 ID。调用方负责事务。
  // 几个字段一起改时先拼出最终的整行，对最终状态做一次结构和交叉校验（不看中间状态，和字段顺序无关），
  // 再用一条 UPDATE 写进去、版本只 +1；已定稿指标的口径字段改几个都只新开一个完整版本。每个字段各记一条事件，都挂这次的证据。
  function apply(type, target, changes, { by, reason, evidenceIds = [], itemId }) {
    const t = typeOf(type), fields = Object.keys(changes), projectId = projectOf(type, target.id);
    if (!fields.length) throw fail(422, '没有要改的字段');
    for (const field of fields) { const err = fieldError(type, field, changes[field]); if (err) throw fail(422, err); refCheck(type, field, changes[field], projectId); }
    const next = { ...target, ...changes };
    if (type === 'requirement') treeCheck(target, changes);
    crossCheck(type, next);
    const changing = fields.filter(f => !same(target[f] ?? null, changes[f]));
    for (const field of fields) {
      const value = changes[field];
      // 要证据的取值：值要变时只认这次附上的证据（旧值的证据不支撑新值）；值没变时认已挂在这个字段上的。
      if (t.fields[field].needsEvidence?.includes(value) && !evidenceIds.length && (changing.includes(field) || !evidenceFor(type, target.id, field).length)) throw fail(422, `${type}.${field} 改为「${value}」必须至少挂一条证据`);
    }
    if (type === 'phase' && changes.status === '进行中' && db.prepare("SELECT 1 FROM pm_phases WHERE project_id=? AND status='进行中' AND id<>?").get(target.project_id, target.id)) throw fail(422, '同一项目同一时刻最多一个进行中的阶段');
    if (type === 'milestone' && 'plan_date' in changes && target.plan_date && !reason) throw fail(422, '改里程碑计划日期要写原因');
    const defs = changing.filter(f => METRIC_DEFINITION_FIELDS.includes(f));
    if (type === 'metric' && defs.length && target.status === '已定稿') {
      const last = db.prepare('SELECT MAX(version_no) AS n FROM pm_metric_versions WHERE metric_id=?').get(target.id).n;
      db.prepare('INSERT INTO pm_metric_versions (id,metric_id,version_no,effective_at,change,reason,confirmed_by,content,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(newId('mtv'), target.id, last + 1, stamp(), defs.map(f => `${f}：${JSON.stringify(target[f] ?? null)} → ${JSON.stringify(changes[f])}`).join('；'), reason ?? null, by ?? null, JSON.stringify(pick(next, METRIC_DEFINITION_FIELDS)), stamp());
    }
    const changed = db.prepare(`UPDATE ${t.table} SET ${fields.map(f => `${f}=?`).join(', ')}, version=version+1, updated_at=? WHERE id=? AND version=?`)
      .run(...fields.map(f => encode(t.fields[f], changes[f])), stamp(), target.id, target.version).changes;
    if (!changed) throw fail(409, '对象已被改过，请刷新后重试', { code: 'PM_STALE' });
    let eventId;
    for (const field of fields) {
      if (changing.includes(field)) unlinkField(type, target.id, field, evidenceIds);
      const f = t.fields[field];
      const kind = type === 'milestone' && field === 'plan_date' ? '改期' : type === 'decision' && field === 'status' ? '决策' : field === 'acceptance' ? '验收' : f.type === 'enum' ? '状态变化' : '字段变化';
      eventId = event({ projectId, type: kind, targetType: type, targetId: target.id, field, before: target[field] ?? null, after: changes[field], summary: reason, by, itemId });
      linkAll(evidenceIds, eventId);
    }
    return eventId;
  }

  // ---------- 来源与外部权威字段（§3，v13 两种处理） ----------
  function addSource(projectId, { kind, locator, fields = [], staleDays = null }) {
    must('project', projectId);
    if (!filled(kind) || !locator || typeof locator !== 'object' || Array.isArray(locator) || !Object.keys(locator).length) throw fail(422, '来源要写类型和定位');
    // 写入时就按来源定位白名单和值格式收，不只靠读出时过滤（#111 审查 NMP111-P1-03）。
    const extra = Object.keys(locator).filter(k => !SOURCE_LOCATOR_KEYS.includes(k));
    if (extra.length) throw fail(422, `来源定位只能写 ${SOURCE_LOCATOR_KEYS.join('、')}，不收 ${extra.join('、')}`);
    const bad = Object.entries(locator).map(([k, v]) => [k, locatorValueError(k, v)]).filter(([, e]) => e);
    if (bad.length) throw fail(422, `来源定位的值格式不对：${bad.map(([k, e]) => `${k} 要是${e}`).join('；')}`);
    const id = newId('src'), at = stamp();
    db.prepare('INSERT INTO pm_sources (id,project_id,kind,locator,fields,stale_days,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').run(id, projectId, kind, JSON.stringify(locator), JSON.stringify(fields), staleDays, at, at);
    return id;
  }
  // 登记一个字段以外部来源为准：字段要存在、来源要属于同一项目并负责这个字段；需求上只能登记叶子字段，且目标得是叶子。
  function registerExternal(type, id, field, sourceId) {
    const target = must(type, id), f = typeOf(type).fields[field];
    if (!f || f.who === 'system') throw fail(422, `${type} 没有可登记外部来源的字段 ${field}`);
    const src = db.prepare('SELECT * FROM pm_sources WHERE id=?').get(sourceId);
    if (!src) throw fail(422, `没有这个来源：${sourceId}`);
    if (src.project_id !== projectOf(type, id)) throw fail(422, '来源不属于这个对象所在的项目');
    if (!parse(src.fields).includes(field)) throw fail(422, `来源没有登记负责字段 ${field}`);
    if (type === 'requirement') {
      if (!f.leaf) throw fail(422, `需求上只有叶子字段能以外部来源为准，${field} 不是`);
      if (target.level === '模块' || children(id).length) throw fail(422, `「${target.title}」不是叶子需求，不能登记外部来源`);
    }
    db.prepare('INSERT OR IGNORE INTO pm_external_fields (target_type,target_id,field,source_id) VALUES (?,?,?,?)').run(type, id, field, sourceId);
  }
  // 同步读到外部原始值（§3 第 3 条）：有冲突时，新值等于裁定值（没有裁定时为冲突证据所指的值）才解除并清掉裁定，否则保持冲突。
  // 新值要带对应的证据；值变了又没给新证据，原来那条证据不再挂在新值上。
  function syncExternal(type, id, field, { value, evidence }) {
    return tx(() => {
      const x = external(type, id, field); if (!x) throw fail(404, '这个字段没有登记外部来源');
      must(type, id); const projectId = projectOf(type, id), at = stamp();
      const old = parse(x.external_value), changed = !same(old, value) || x.external_value == null;
      // 出处和当前那条一样（同一来源、同一定位）就沿用，不另建一条，也不算换证据。
      const cur = x.external_evidence_id && db.prepare('SELECT source_system, locator FROM pm_evidence WHERE id=?').get(x.external_evidence_id);
      const sameSource = evidence && cur && !changed && cur.source_system === evidence.sourceSystem && cur.locator === JSON.stringify(evidence.locator);
      const evidenceId = evidence && !sameSource ? addEvidence(projectId, evidence) : null;
      if (changed) unlinkField(type, id, field, evidenceId ? [evidenceId] : []);
      if (evidenceId) link(evidenceId, type, id, field, value);
      const expected = x.ruling_value != null ? parse(x.ruling_value) : parse(x.conflict_value);
      const state = x.conflict_state !== '无' && same(value, expected) ? '无' : x.conflict_state;
      const cleared = state === '无' && x.conflict_state !== '无';
      db.prepare(`UPDATE pm_external_fields SET external_value=?, external_evidence_id=?, conflict_state=?, last_change_at=?
        ${cleared ? ', conflict_value=NULL, conflict_evidence_id=NULL, ruling_value=NULL, ruling_reason=NULL, ruling_at=NULL, ruling_external_value=NULL' : ''}
        WHERE target_type=? AND target_id=? AND field=?`)
        .run(JSON.stringify(value), evidenceId ?? (changed ? null : x.external_evidence_id), state, changed ? at : x.last_change_at, type, id, field);
      db.prepare('UPDATE pm_sources SET last_sync_at=?, updated_at=? WHERE id=?').run(at, at, x.source_id);
      // 外部值变了也算对象变了：版本 +1，提交时基于旧外部值的待确认项（含附证据）确认时会标过期。
      if (changed) db.prepare(`UPDATE ${typeOf(type).table} SET version=version+1, updated_at=? WHERE id=?`).run(at, id);
      if (changed || cleared || evidenceId) {
        const summary = [cleared && '外部值与裁定一致，冲突解除', !changed && evidenceId && '外部值没变，换了出处'].filter(Boolean).join('；') || undefined;
        const eventId = event({ projectId, type: '同步', targetType: type, targetId: id, field, before: old, after: value, summary });
        if (evidenceId) link(evidenceId, 'event', eventId, '');
      }
      return { state };
    });
  }
  // 证据所指的值与外部原始值相反：生成冲突（§3 第 1 条）。必须有证据；新冲突不继承上一次的裁定。
  function raiseConflict(type, id, field, { value, evidenceId }) {
    const x = external(type, id, field); if (!x) throw fail(404, '这个字段没有登记外部来源');
    if (!evidenceId || !db.prepare('SELECT 1 FROM pm_evidence WHERE id=? AND project_id=?').get(evidenceId, projectOf(type, id))) throw fail(422, '生成冲突要有这个项目里的证据');
    const bad = fieldError(type, field, value); if (bad) throw fail(422, bad);
    if (same(parse(x.external_value), value)) return { state: x.conflict_state };
    db.prepare("UPDATE pm_external_fields SET conflict_state='冲突中', conflict_value=?, conflict_evidence_id=?, ruling_value=NULL, ruling_reason=NULL, ruling_at=NULL, ruling_external_value=NULL WHERE target_type=? AND target_id=? AND field=?")
      .run(JSON.stringify(value), evidenceId, type, id, field);
    const eventId = event({ projectId: projectOf(type, id), type: '冲突', targetType: type, targetId: id, field, before: parse(x.external_value), after: value });
    link(evidenceId, 'event', eventId, '');
    return { state: '冲突中' };
  }
  // 常浩处理冲突（§3 第 2 条）：externalIsRight=判外部值对（冲突和裁定一起清掉）；否则人工裁定 { value, reason }。只由页面确认调用。
  const settleConflict = (...a) => tx(() => settle(...a));
  function settle(type, id, field, { externalIsRight, value, reason, by }) {
    {
      const x = external(type, id, field); if (!x || x.conflict_state === '无') throw fail(409, '这个字段没有待处理的冲突');
      if (externalIsRight) db.prepare("UPDATE pm_external_fields SET conflict_state='无', conflict_value=NULL, conflict_evidence_id=NULL, ruling_value=NULL, ruling_reason=NULL, ruling_at=NULL, ruling_external_value=NULL WHERE target_type=? AND target_id=? AND field=?").run(type, id, field);
      else {
        if (!reason) throw fail(422, '人工裁定要写理由');
        db.prepare('UPDATE pm_external_fields SET ruling_value=?, ruling_reason=?, ruling_at=?, ruling_external_value=external_value WHERE target_type=? AND target_id=? AND field=?').run(JSON.stringify(value), reason, stamp(), type, id, field);
      }
      return event({ projectId: projectOf(type, id), type: '裁定', targetType: type, targetId: id, field, after: externalIsRight ? { 外部值正确: parse(x.external_value) } : { 裁定: value }, summary: reason, by });
    }
  }
  // 对外怎么给一个字段（§3 第 4 条）：没登记外部来源就是牛马之家的值；冲突中不返回单一当前值。
  function fieldView(type, id, field) {
    const x = external(type, id, field);
    if (!x) return { value: row(type, id)?.[field] ?? null, authority: 'niuma' };
    const src = db.prepare('SELECT last_sync_at FROM pm_sources WHERE id=?').get(x.source_id);
    const base = { authority: x.source_id, external: parse(x.external_value), externalEvidenceId: x.external_evidence_id, lastSyncAt: src?.last_sync_at ?? null, lastChangeAt: x.last_change_at };
    if (x.conflict_state === '无') return { ...base, value: parse(x.external_value) };
    return { ...base, conflict: { state: x.conflict_state, claimed: parse(x.conflict_value), evidenceId: x.conflict_evidence_id }, ruling: x.ruling_value == null ? null : { value: parse(x.ruling_value), reason: x.ruling_reason, at: x.ruling_at, externalAtRuling: parse(x.ruling_external_value) } };
  }

  // ---------- 提交与确认（§6.4、§6.5） ----------
  // owner=true：常浩在页面上的改动（submitOwner）。和智能体的区别只在白名单：常浩能改 owner 字段、能引用同项目的已有证据、
  // 能直接写「已确认」档位的证据（核实人由服务端记为常浩）；system 字段、外部权威字段照样不能直接改。
  function checkItem(projectId, it, i, { owner = false } = {}) {
    const at = `第 ${i + 1} 项`;
    if (!it || typeof it !== 'object') return `${at}：格式不对`;
    if (!OPS.includes(it.op)) return `${at}：op 只能是 ${OPS.join(' / ')}`;
    if (owner && it.op === 'suggest') return `${at}：页面上直接用 update，不用 suggest`;
    if (!PM_TYPES[it.type]) return `${at}：没有这类对象 ${it.type}`;
    if (it.evidence !== undefined && !Array.isArray(it.evidence)) return `${at}：evidence 要是数组`;
    for (const ev of it.evidence || []) {
      if (ev?.id) {
        if (!owner) return `${at}：智能体不能引用已有证据（${ev.id}），请附新的证据记录（按「待验证」）`;
        if (!db.prepare('SELECT 1 FROM pm_evidence WHERE id=? AND project_id=?').get(ev.id, projectId)) return `${at}：这个项目里没有这条证据：${ev.id}`;
        continue;
      }
      const err = evidenceError(ev, { agent: !owner, owner }); if (err) return `${at}：${err}`;
    }
    const hasEvidence = (it.evidence || []).length > 0;
    if (it.op === 'create') {
      if (it.type === 'project') return `${at}：${owner ? '新建项目不走提交' : '智能体不能新建项目'}`;
      if (!it.values || typeof it.values !== 'object' || Array.isArray(it.values)) return `${at}：create 要给 values`;
      const fields = typeOf(it.type).fields;
      if (!owner && it.type === 'decision' && (it.values.status !== fields.status.agentCreate || !filled(it.values.question))) return `${at}：智能体新建决策要写 status:「待决策」和 question`;
      for (const [k, v] of Object.entries(it.values)) {
        const err = fieldError(it.type, k, v) ?? refError(it.type, k, v, projectId); if (err) return `${at}：${err}`;
        if (fields[k].who === 'system') return `${at}：${it.type}.${k} 不接受提交`;
        if (fields[k].needsEvidence?.includes(v) && !hasEvidence) return `${at}：${it.type}.${k} 为「${v}」必须附证据`;
        if (owner || (fields[k].agentCreate !== undefined && v === fields[k].agentCreate)) continue;
        const may = agentMay(it.type, k, v); if (!may.ok) return `${at}：${may.reason}`;
      }
      return null;
    }
    const target = it.id && row(it.type, it.id);
    if (!target) return `${at}：没有这个对象 ${it.type} ${it.id}`;
    if (projectOf(it.type, it.id) !== projectId) return `${at}：对象不属于这个项目`;
    if (!Number.isInteger(it.baseVersion)) return `${at}：要写提交时看到的 baseVersion`;
    if (it.op === 'evidence') {
      if (!hasEvidence) return `${at}：evidence 要给证据`;
      if (it.field == null) return it.value === undefined ? null : `${at}：挂到对象本身的证据不写 value`;
      if (it.value === undefined) return `${at}：附到字段的证据要写明它证明的值（value）`;
      const bad = fieldError(it.type, it.field, it.value); if (bad) return `${at}：${bad}`;
      return typeOf(it.type).fields[it.field].who === 'system' ? `${at}：${it.type}.${it.field} 由服务端维护，不接受证据` : null;
    }
    // 一项改多个字段（values，update / suggest）：逐个字段按单字段的规则查；确认时在同一个事务里一起改（决策改「已决定」就靠它）。
    if (it.values !== undefined) {
      if (it.field !== undefined || it.value !== undefined) return `${at}：values 和 field / value 只能二选一`;
      if (!it.values || typeof it.values !== 'object' || Array.isArray(it.values) || !Object.keys(it.values).length) return `${at}：values 要是不空的对象`;
      for (const [field, value] of Object.entries(it.values)) { const err = checkItem(projectId, { ...it, values: undefined, field, value }, i, { owner }); if (err) return err; }
      return null;
    }
    const err = fieldError(it.type, it.field, it.value) ?? refError(it.type, it.field, it.value, projectId); if (err) return `${at}：${err}`;
    const isExternal = !!external(it.type, it.id, it.field);
    if (owner) {
      if (typeOf(it.type).fields[it.field].who === 'system') return `${at}：${it.type}.${it.field} 不接受提交`;
      return isExternal ? `${at}：${it.type}.${it.field} 以外部来源为准，在牛马之家只能附证据或处理冲突` : null;
    }
    if (it.op === 'suggest') {
      if (typeOf(it.type).fields[it.field].who === 'system') return `${at}：${it.type}.${it.field} 不接受提交`;
      return isExternal ? `${at}：${it.type}.${it.field} 以外部来源为准，只能附证据（op=evidence），不能提交新值或建议` : null;
    }
    const may = agentMay(it.type, it.field, it.value, { external: isExternal });
    return may.ok ? null : `${at}：${may.reason}${may.suggest ? '（改用 op=suggest）' : ''}`;
  }

  // 叶子后代（§6.2）：没有子项、又不是模块的需求。
  function leavesUnder(id) {
    const out = [];
    for (const c of children(id)) { if (children(c.id).length) out.push(...leavesUnder(c.id)); else if (c.level !== '模块') out.push(c); }
    return out;
  }
  // 父级需求改「不做 / 暂缓」：给下面每个叶子补一条跟随项（同一个 op、同一个值，基础版本取现在的），常浩确认时可以逐个取消。
  // 只有父级的范围状态真的变了才补（同值重提不覆盖叶子后来的单独修改）；已经是这个值的叶子、这次提交里单独改了范围状态的叶子不补；
  // 同一份提交里上下几级父级都在改，叶子跟最近的那一级，和提交项的顺序无关。父级那一项记下当时的整棵子树（guard），确认时复核。
  const scopeChange = it => (it.type === 'requirement' && ['update', 'suggest'].includes(it.op) ? (it.field === 'scope_status' ? it.value : it.field === undefined ? it.values?.scope_status : undefined) : undefined);
  const descendants = id => children(id).flatMap(c => [c.id, ...descendants(c.id)]);
  // 跟随用的子树快照：每个后代的 ID、父项、层级、当时算不算可跟随的叶子（没有子项、不是模块）和范围状态（决定要不要补跟随项）。
  // 确认时重算，不一样就过期。这份提交自己会带来的变化不算：
  // - 自己新建的需求（ignore：ID → 新建时写的父项）本身不进快照、也不算谁的子项，但它下面的节点照样往下查（外部挂在它下面的会被发现）；
  //   它现在的父项和新建时写的不一样（被外部挪过），就当普通节点算进去，快照对不上；
  // - 自己单独改范围状态的节点（own）不比范围状态。
  // 这样不管提交项的顺序、分几次确认结果都一样，预览后外部带来的结构变化又都能发现（#110 审查 NMP110-P1-02、P2-11）。
  function subtree(id, { ignore = new Map(), own = [] } = {}) {
    const skipped = c => ignore.has(c.id) && ignore.get(c.id) === c.parent_id;
    const kids = n => children(n).flatMap(c => (skipped(c) ? kids(c.id) : [c]));
    const walk = n => kids(n).flatMap(c => [c.id, ...walk(c.id)]);
    return walk(id).sort().map(d => { const r = row('requirement', d); return { id: d, parent_id: r.parent_id, level: r.level ?? null, leaf: !kids(d).length && r.level !== '模块', scope_status: own.includes(d) ? '本提交单独改' : r.scope_status ?? null }; });
  }
  function withCascade(items) {
    const out = items.map((it, seq) => ({ ...it, seq }));
    const explicit = new Set(items.filter(it => scopeChange(it) !== undefined).map(it => it.id));
    const cascading = new Map();
    for (const [seq, it] of items.entries()) {
      const value = scopeChange(it);
      if (!CASCADE_SCOPES.includes(value) || row('requirement', it.id).scope_status === value) continue;
      cascading.set(it.id, seq);
    }
    const own = [...explicit].sort();
    for (const [id, seq] of cascading) out[seq].guard = { own, subtree: subtree(id, { own }) };
    // 同一份提交里既改父级范围状态、又改它子树的结构（挪节点、改层级、把别的节点挪进来）：跟随范围会跟着提交项的顺序变，要求分两次提交。
    for (const [seq, it] of items.entries()) {
      if (it.type !== 'requirement' || !['update', 'suggest'].includes(it.op)) continue;
      const changes = it.field !== undefined ? { [it.field]: it.value } : it.values || {};
      const cur = row('requirement', it.id);
      // 只拦真的会变的：表单带着原值整份提交时，同值的父项、层级不算结构变化（NMP110-P3-02）。
      if (!(('parent_id' in changes && changes.parent_id !== cur.parent_id) || ('level' in changes && changes.level !== cur.level))) continue;
      for (const [id] of cascading) {
        const tree = [id, ...descendants(id)];
        if ((it.id !== id && tree.includes(it.id)) || (changes.parent_id != null && tree.includes(changes.parent_id))) throw fail(422, `第 ${seq + 1} 项：改了「${row('requirement', id).title}」子树的结构（父项或层级），又在同一份提交里改它的范围状态。请分两次提交：先提交并确认结构调整，再重新预览、确认范围状态（顺序反过来，挪进来的叶子不会跟随）`, { code: 'PM_NOT_ALLOWED' });
      }
    }
    // 同一份提交里在要跟随的子树下新建需求、又没写范围状态：新需求确认前不在树里，跟不上，要求写明或分两次提交。
    for (const [seq, it] of items.entries()) {
      if (it.op !== 'create' || it.type !== 'requirement' || it.values?.scope_status !== undefined || !it.values?.parent_id) continue;
      for (const [id] of cascading) if (id === it.values.parent_id || descendants(id).includes(it.values.parent_id)) throw fail(422, `第 ${seq + 1} 项：在要改成「${scopeChange(items[cascading.get(id)])}」的「${row('requirement', id).title}」下面新建需求，要写明 scope_status，或分两次提交`, { code: 'PM_NOT_ALLOWED' });
    }
    const nearest = leaf => { for (let p = leaf.parent_id ? row('requirement', leaf.parent_id) : null; p; p = p.parent_id ? row('requirement', p.parent_id) : null) if (cascading.has(p.id)) return p.id; return null; };
    for (const [id, seq] of [...cascading].sort((a, b) => a[1] - b[1])) {
      const it = items[seq], value = scopeChange(it), parent = row('requirement', id);
      for (const leaf of leavesUnder(id)) {
        if (explicit.has(leaf.id) || leaf.scope_status === value || nearest(leaf) !== id) continue;
        out.push({ op: it.op, type: 'requirement', id: leaf.id, field: 'scope_status', value, baseVersion: leaf.version, reason: `跟随父级「${parent.title}」改为「${value}」`, cascadeOf: seq, seq: out.length });
      }
    }
    return out;
  }

  function record({ agent, origin, projectId, idempotencyKey, items, note, declared }) {
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) throw fail(400, '要给 idempotencyKey');
    must('project', projectId);
    if (!Array.isArray(items) || !items.length) throw fail(400, 'items 不能为空');
    const contentHash = hash({ projectId, items, note: note ?? null });
    const existing = db.prepare('SELECT * FROM pm_submissions WHERE idempotency_key=?').get(idempotencyKey);
    if (existing) {
      if (existing.agent !== agent || existing.origin !== origin || existing.content_hash !== contentHash) throw fail(409, '同一个 idempotencyKey 已提交过不同内容', { code: 'PM_IDEMPOTENCY_CONFLICT' });
      return submission(existing.id);
    }
    const errors = items.map((it, i) => checkItem(projectId, it, i, { owner: origin === 'page' })).filter(Boolean);
    if (errors.length) throw fail(422, errors.join('；'), { code: 'PM_NOT_ALLOWED', errors });
    // 常浩在页面上交的证据：请求里写的核实人、核实时间一概不存，「已确认」的在确认那一刻由服务端记（addEvidence owner）。
    const own = ev => { if (origin !== 'page' || ev.id) return ev; const { verifiedBy, verifiedAt, ...rest } = ev; return rest; };
    const expanded = withCascade(items);
    const id = newId('sub'), at = stamp();
    tx(() => {
      db.prepare('INSERT INTO pm_submissions (id,project_id,agent,declared,idempotency_key,content_hash,note,submitted_at,state,origin) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(id, projectId, agent, declared ? JSON.stringify(declared) : null, idempotencyKey, contentHash, note ?? null, at, 'pending', origin);
      const ids = [];
      for (const it of expanded) {
        ids[it.seq] = newId('itm');
        db.prepare('INSERT INTO pm_submission_items (id,submission_id,seq,op,target_type,target_id,field,base_version,value,evidence,reason,state,cascade_of,guard) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(ids[it.seq], id, it.seq, it.op, it.type, it.id ?? null, it.field ?? null, it.baseVersion ?? null, JSON.stringify(it.op === 'create' || it.values !== undefined ? it.values : it.value ?? null), JSON.stringify((it.evidence || []).map(own)), it.reason ?? null, 'pending', it.cascadeOf === undefined ? null : ids[it.cascadeOf], it.guard ? JSON.stringify(it.guard) : null);
      }
    });
    return submission(id);
  }
  // 智能体提交（MCP 的 pm_update_submit）：agent 来自凭据。
  function submit({ agent, projectId, idempotencyKey, items, note, declared }) {
    if (!filled(agent)) throw fail(400, '缺少提交方');
    return record({ agent, origin: 'agent', projectId, idempotencyKey, items, note, declared });
  }
  // 常浩在页面上的改动：先生成提交当预览，确认走同一个 confirm。idempotencyKey 由页面每次打开预览时生成。
  const submitOwner = ({ projectId, idempotencyKey, items, note }) => record({ agent: OWNER, origin: 'page', projectId, idempotencyKey, items, note });
  const submissions = (projectId, { state } = {}) => db.prepare(`SELECT id FROM pm_submissions WHERE project_id=? ${state ? 'AND state=?' : ''} ORDER BY submitted_at DESC, id DESC`).all(...[projectId, ...(state ? [state] : [])]).map(r => submission(r.id));

  function submission(id) {
    const s = db.prepare('SELECT * FROM pm_submissions WHERE id=?').get(id); if (!s) throw fail(404, '没有这个提交', { code: 'SUBMISSION_NOT_FOUND' });
    const items = db.prepare('SELECT * FROM pm_submission_items WHERE submission_id=? ORDER BY seq').all(id).map(it => {
      const target = it.target_id ? row(it.target_type, it.target_id) : null;
      const stale = it.state === 'pending' && it.op !== 'create' && target && target.version !== it.base_version;
      const value = parse(it.value);
      const changes = it.op === 'update' || it.op === 'suggest' ? (it.field ? { [it.field]: value } : value) : {};
      return { id: it.id, op: it.op, type: it.target_type, targetId: it.target_id, field: it.field, baseVersion: it.base_version, value, evidence: parse(it.evidence), reason: it.reason, cascadeOf: it.cascade_of, guard: parse(it.guard),
        state: stale ? 'stale' : it.state, current: target && it.field ? { value: target[it.field] ?? null, version: target.version } : null, eventId: it.event_id,
        hints: it.state === 'pending' && target ? Object.entries(changes).flatMap(([f, v]) => hints(it.target_type, target, f, v)) : [] };
    });
    return { id: s.id, projectId: s.project_id, agent: s.agent, origin: s.origin, declared: parse(s.declared), note: s.note, submittedAt: s.submitted_at, state: s.state, decidedAt: s.decided_at, items };
  }

  // 确认前给常浩看的预览（#105）：每项的对象名、字段现在的值（外部权威字段给外部值和冲突），每条证据的来源、定位、链接和它证明的值；
  // 引用的已有证据查出原记录。跟随项标出跟的是哪一项。
  const label = (type, r) => r && (r.name ?? r.title ?? r.question ?? r.code ?? r.id);
  function preview(id) {
    const s = submission(id);
    const evidenceView = (it, ev) => {
      const proves = it.op === 'create' || it.value == null && !it.field ? null : it.field ? { field: it.field, value: it.value } : { values: it.value };
      if (!ev.id) return { new: true, sourceSystem: ev.sourceSystem, locator: ev.locator, url: ev.url ?? null, occurredAt: ev.occurredAt ?? null, excerpt: ev.excerpt ?? null, tier: s.origin === 'page' ? ev.tier ?? '待验证' : '待验证', proves };
      const e = db.prepare('SELECT * FROM pm_evidence WHERE id=?').get(ev.id);
      return { new: false, id: ev.id, sourceSystem: e?.source_system, locator: parse(e?.locator), url: e?.url ?? null, occurredAt: e?.occurred_at ?? null, excerpt: e?.excerpt ?? null, tier: e?.tier, proves };
    };
    return { ...s, items: s.items.map(it => {
      const target = it.targetId ? row(it.type, it.targetId) : null;
      const fieldNow = !target ? null : it.field ? { ...fieldView(it.type, it.targetId, it.field), version: target.version }
        : it.op !== 'evidence' && it.value && typeof it.value === 'object' ? { fields: Object.fromEntries(Object.keys(it.value).map(f => [f, fieldView(it.type, it.targetId, f)])), version: target.version } : null;
      return { ...it, targetLabel: label(it.type, target), fieldNow,
        evidence: (it.evidence || []).map(ev => evidenceView(it, ev)) };
    }) };
  }

  // 常浩确认：逐项一个事务，版本对不上的标「过期」不覆盖；任一步失败只回滚这一项。only：只确认这些提交项（默认全部待确认的）。
  // 每项进事务后重读状态，状态只从 pending 改走（条件更新），重复确认不会重复执行、也不会把已确认改回去。
  function confirm(id, { by, only } = {}) {
    if (!by) throw fail(400, '确认要写确认人');
    const s = submission(id);
    if (s.state !== 'pending') throw fail(409, `这个提交已是 ${s.state}`);
    const results = [];
    const mark = (itemId, state, eventId) => db.prepare("UPDATE pm_submission_items SET state=?, decided_at=?, event_id=? WHERE id=? AND state='pending'").run(state, stamp(), eventId ?? null, itemId).changes === 1;
    const agent = s.origin !== 'page', owner = !agent;
    if (only !== undefined && (!Array.isArray(only) || only.some(x => !s.items.some(it => it.id === x)))) throw fail(400, 'only 要是这个提交里的提交项 ID 列表');
    for (const it of s.items) {
      if (it.state !== 'pending' && it.state !== 'stale') continue;
      if (only && !only.includes(it.id)) continue;
      let outcome;
      try {
        outcome = tx(() => {
          if (db.prepare('SELECT state FROM pm_submission_items WHERE id=?').get(it.id).state !== 'pending') return { skipped: true };
          const done = r => { if (!mark(it.id, r.state, r.eventId)) throw fail(409, '这一项已被处理过'); return r; };
          // 跟随项只在父级那一项已确认时执行：父级还待确认（这次没选）就先不动；父级过期、失败、被拒，跟随项不执行。
          const parentState = it.cascadeOf && db.prepare('SELECT state FROM pm_submission_items WHERE id=?').get(it.cascadeOf).state;
          if (parentState === 'pending') return { skipped: true };
          if (parentState && parentState !== 'confirmed') throw fail(409, '跟随的父级那一项没有确认，这一项不执行');
          if (it.op === 'create') {
            const values = it.type === 'decision' && it.value.status === '已决定' && !filled(it.value.decided_by) ? { ...it.value, decided_by: by } : it.value;
            const created = insert(it.type, s.projectId, values, { by, itemId: it.id, evidence: it.evidence || [], agent, owner });
            return done({ state: 'confirmed', createdId: created, eventId: db.prepare("SELECT id FROM pm_events WHERE target_id=? AND type='创建'").get(created).id });
          }
          const target = must(it.type, it.targetId);
          if (target.version !== it.baseVersion) return done({ state: 'stale' });
          // 父级范围状态那一项：预览之后子树变了（新增、移走了需求，或有节点的层级变了、叶子集合因此变了），跟随项就不全了，整项按过期处理，要重新预览。
          if (it.guard) {
            const ignore = new Map(db.prepare("SELECT e.target_id, i.value FROM pm_events e JOIN pm_submission_items i ON i.id=e.submission_item_id WHERE i.submission_id=? AND e.type='创建' AND e.target_type='requirement'").all(s.id).map(r => [r.target_id, parse(r.value)?.parent_id ?? null]));
            if (JSON.stringify(subtree(it.targetId, { ignore, own: it.guard.own })) !== JSON.stringify(it.guard.subtree)) return done({ state: 'stale' });
          }
          if (it.op === 'evidence') {
            // 证据证明的值和当前值不同时，不挂在字段上（它不支撑当前值）；外部权威字段由此生成冲突。
            const x = it.field ? external(it.type, it.targetId, it.field) : null;
            const current = x ? parse(x.external_value) : it.field ? target[it.field] ?? null : null;
            // 附到字段的证据写明了证明的值（提交时必填）：等于确认时的当前值才挂到字段；对象本身的证据挂到对象。
            const supportsCurrent = !it.field || same(it.value, current);
            const ids = attach(s.projectId, it.evidence, it.type, it.targetId, supportsCurrent ? (it.field ?? '') : null, { agent, owner, value: current });
            if (!supportsCurrent && x) raiseConflict(it.type, it.targetId, it.field, { value: it.value, evidenceId: ids[0] });
            const eventId = event({ projectId: s.projectId, type: '证据', targetType: it.type, targetId: it.targetId, field: it.field, after: { evidence: ids, value: it.value ?? null }, by, itemId: it.id });
            linkAll(ids, eventId);
            return done({ state: 'confirmed', eventId });
          }
          // 一项里的字段一起改（apply 按最终状态校验、版本只 +1）；事件按字段记，状态那条排最后；决策改「已决定」没写决策人就记确认人。
          const changes = it.field ? { [it.field]: it.value } : { ...it.value };
          if (it.type === 'decision' && changes.status === '已决定' && changes.decided_by === undefined && !filled(target.decided_by)) changes.decided_by = by;
          const fields = Object.keys(changes).sort((a, b) => (a === 'status') - (b === 'status'));
          for (const f of fields) if (external(it.type, it.targetId, f)) throw fail(422, `${it.type}.${f} 以外部来源为准，不能在牛马之家改`);
          // 这一项附的证据挂到这一项改的每个字段上，记下各自证明的值。
          const evidenceIds = attach(s.projectId, it.evidence, it.type, it.targetId, null, { agent, owner });
          for (const f of fields) for (const e of evidenceIds) link(e, it.type, it.targetId, f, changes[f]);
          const ordered = Object.fromEntries(fields.map(f => [f, changes[f]]));
          return done({ state: 'confirmed', eventId: apply(it.type, target, ordered, { by, reason: it.reason, evidenceIds, itemId: it.id }) });
        });
      } catch (error) {
        if (!error.status) throw error;
        // 业务事务已回滚；失败状态单独落库，同样只从 pending 改走。
        if (mark(it.id, 'failed')) results.push({ id: it.id, state: 'failed', error: error.message });
        continue;
      }
      if (!outcome.skipped) results.push({ id: it.id, ...outcome });
    }
    const left = db.prepare("SELECT COUNT(*) AS n FROM pm_submission_items WHERE submission_id=? AND state='pending'").get(id).n;
    if (!left) db.prepare("UPDATE pm_submissions SET state='decided', decided_at=? WHERE id=? AND state='pending'").run(stamp(), id);
    return { submission: submission(id), results };
  }

  // 拒绝：父级那一项被拒，它的跟随项一并拒掉。
  function reject(id, { only } = {}) {
    const s = submission(id); if (s.state !== 'pending') throw fail(409, `这个提交已是 ${s.state}`);
    if (only !== undefined && (!Array.isArray(only) || only.some(x => !s.items.some(it => it.id === x)))) throw fail(400, 'only 要是这个提交里的提交项 ID 列表');
    tx(() => {
      const stateOf = itemId => db.prepare('SELECT state FROM pm_submission_items WHERE id=?').get(itemId).state;
      // 只有这次真的会被拒掉的父级（还待确认）才带上它的跟随项；已确认的父级不连带拒叶子。
      const picked = new Set((only ?? s.items.map(it => it.id)).filter(x => stateOf(x) === 'pending'));
      for (const it of s.items) if (it.cascadeOf && picked.has(it.cascadeOf)) picked.add(it.id);
      for (const itemId of picked) db.prepare("UPDATE pm_submission_items SET state='rejected', decided_at=? WHERE id=? AND state='pending'").run(stamp(), itemId);
      if (!db.prepare("SELECT 1 FROM pm_submission_items WHERE submission_id=? AND state='pending'").get(id)) db.prepare("UPDATE pm_submissions SET state='decided', decided_at=? WHERE id=? AND state='pending'").run(stamp(), id);
    });
    return submission(id);
  }

  // 更正：记错的事件不改不删，追加一条指向它的「更正」事件，界面上原事件划线。
  function correct(eventId, { summary, by }) {
    const e = db.prepare('SELECT * FROM pm_events WHERE id=?').get(eventId); if (!e) throw fail(404, '没有这条事件');
    if (!summary) throw fail(422, '更正要写明哪里记错了');
    return event({ projectId: e.project_id, type: '更正', targetType: e.target_type, targetId: e.target_id, field: e.field, summary, by, corrects: eventId });
  }
  function events(projectId, { targetType, targetId } = {}) {
    const list = db.prepare(`SELECT * FROM pm_events WHERE project_id=? ${targetType ? 'AND target_type=? AND target_id=?' : ''} ORDER BY occurred_at, recorded_at, id`).all(...[projectId, ...(targetType ? [targetType, targetId] : [])]);
    const corrected = new Set(db.prepare('SELECT corrects_event_id FROM pm_events WHERE project_id=? AND corrects_event_id IS NOT NULL').all(projectId).map(r => r.corrects_event_id));
    return list.map(e => ({ ...e, before: parse(e.before), after: parse(e.after), corrected: corrected.has(e.id) }));
  }
  // 「已确认」没有证据时降为「待验证」（§6.3）。
  function assurance(type, id, field) {
    const list = evidenceFor(type, id, field);
    if (!list.length) return '待验证';
    return list.some(e => e.tier === '已确认') ? '已确认' : list.some(e => e.tier === '待验证') ? '待验证' : '未知';
  }

  // ---------- 读 ----------
  function requirementTree(projectId) {
    const all = db.prepare('SELECT * FROM pm_requirements WHERE project_id=? ORDER BY created_at, id').all(projectId);
    const byParent = new Map();
    for (const r of all) { const k = r.parent_id ?? ''; byParent.set(k, [...(byParent.get(k) || []), r]); }
    const build = r => {
      const kids = (byParent.get(r.id) || []).map(build);
      if (!kids.length && r.level !== '模块') return { ...r, leaf: true, assurance: assurance('requirement', r.id), dev_status: fieldView('requirement', r.id, 'dev_status'), launch_date: fieldView('requirement', r.id, 'launch_date') };
      const leaves = []; const walk = n => (n.leaf ? leaves.push(n) : n.children.forEach(walk)); kids.forEach(walk);
      // 冲突中又没裁定的叶子没有单一值：不当成「未排期」算进汇总，单独计数；剩下的全是冲突时标「待裁定」（#111 审查 NMP111-P2-01）。
      const flat = leaves.map(l => ({ scope_status: l.scope_status, dev_status: l.dev_status.value ?? l.dev_status.ruling?.value ?? null, conflict: !!l.dev_status.conflict && !l.dev_status.ruling }));
      const counts = {}; for (const l of flat) if (l.scope_status !== '不做') { const k = l.conflict ? '冲突中' : l.dev_status ?? '未排期'; counts[k] = (counts[k] || 0) + 1; }
      const conflicts = flat.filter(l => l.conflict && l.scope_status !== '不做').length;
      // 还有没裁定的冲突时标签一律「待裁定」，已定部分的汇总另给 settledLabel（#111 审查 NMP111-P2-03：原来只要有一个已定叶子，
      // 冲突叶子就被排除在外，A 已上线、B 冲突会标「已上线」，像是全部上线了）。
      const settledLabel = rollupLabel(flat.filter(l => !l.conflict || l.scope_status === '不做'));
      const label = conflicts ? '待裁定' : settledLabel;
      const { dev_status, launch_date, delivery, acceptance, ...rest } = r;
      return { ...rest, leaf: false, assurance: assurance('requirement', r.id), children: kids, rollup: { label, ...(conflicts && { settledLabel }), counts, conflicts, paused: flat.filter(l => l.scope_status === '暂缓').length } };
    };
    return (byParent.get('') || []).map(build);
  }

  function project(id) {
    const p = must('project', id);
    // 每条带 assurance（对象本身证据的档位，§6.3：没有证据的「已确认」降为「待验证」），页面据此标「待验证」。
    const list = (type, order = 'created_at, id') => db.prepare(`SELECT * FROM ${typeOf(type).table} WHERE project_id=? ORDER BY ${order}`).all(id).map(r => ({ ...decodeRow(type, r), assurance: assurance(type, r.id) }));
    // lastSyncAt：这个项目外部来源最后一次同步的时间，没有来源为 null；页面据此标「飞书同步 / 入库」日期（#128）。
    const lastSyncAt = db.prepare('SELECT MAX(last_sync_at) AS at FROM pm_sources WHERE project_id=?').get(id)?.at ?? null;
    return { ...p, lastSyncAt, phases: list('phase', 'seq, id'), milestones: list('milestone', 'plan_date, id'), requirements: requirementTree(id), tasks: list('task'),
      metrics: list('metric', 'code, id'), metricChecks: list('metric_check'),
      decisions: list('decision'), pendingDecisions: list('decision').filter(d => d.status === '待决策'), risks: list('risk') };
  }
  const projects = () => db.prepare('SELECT * FROM pm_projects ORDER BY created_at, id').all().map(r => decodeRow('project', r));
  const metricVersions = metricId => db.prepare('SELECT * FROM pm_metric_versions WHERE metric_id=? ORDER BY version_no').all(metricId).map(v => ({ ...v, content: parse(v.content) }));

  // ---------- 给智能体的视图（#106，规划 §6.5「字段级读取」、§6.6 快照） ----------
  // 证据只给来源、定位、链接、档位和时间，不给摘录原文。
  // 定位按来源的白名单再滤一遍（写入时已拦，读出时不只靠写入时的校验）。
  // 只留白名单里、格式合格的键，天然是文字的 heading 不给（#111 审查 NMP111-P1-03）。
  const cleanLocator = (source, loc, keys = locatorKeys(source)) => Object.fromEntries(Object.entries(loc || {}).filter(([k, v]) => keys.includes(k) && !LOCATOR_AGENT_HIDDEN.includes(k) && !locatorValueError(k, v)));
  const evidenceRef = e => e && { id: e.id, sourceSystem: e.source_system, locator: cleanLocator(e.source_system, parse(e.locator)), url: isHttpUrl(e.url) ? e.url : null, tier: e.tier, occurredAt: e.occurred_at };
  const evidenceById = id => (id ? evidenceRef(db.prepare('SELECT * FROM pm_evidence WHERE id=?').get(id)) : null);
  const eventEvidence = eventId => db.prepare("SELECT e.* FROM pm_evidence e JOIN pm_evidence_links l ON l.evidence_id=e.id WHERE l.target_type='event' AND l.target_id=? AND l.field=''").all(eventId).map(evidenceRef);
  // 一个对象给智能体的样子：除 project_id、时间戳外的列原样给；登记了外部来源的字段换成 fieldView（冲突中不给单一值）；
  // tiers 给每个有值字段的档位（没有支撑当前值的证据就是「待验证」）。
  function agentRow(type, r) {
    const { project_id, created_at, updated_at, ...rest } = r;
    const out = { ...rest }, tiers = {};
    for (const [field, f] of Object.entries(typeOf(type).fields)) {
      if (f.who === 'system') continue;
      if (external(type, r.id, field)) { const v = fieldView(type, r.id, field); out[field] = { ...v, externalEvidence: evidenceById(v.externalEvidenceId), ...(v.conflict && { conflict: { ...v.conflict, evidence: evidenceById(v.conflict.evidenceId) } }) }; }
      // 冲突中的字段不给单一档位：两边各给各的，并写明冲突中（NMP111-P2-01）。
      const x = external(type, r.id, field);
      if (x && x.conflict_state !== '无') tiers[field] = { state: x.conflict_state, external: assurance(type, r.id, field), conflict: evidenceById(x.conflict_evidence_id)?.tier ?? '未知' };
      else if (r[field] != null || x) tiers[field] = assurance(type, r.id, field);
    }
    return { ...out, tiers };
  }
  const listOf = (type, projectId, order = 'created_at, id') => db.prepare(`SELECT * FROM ${typeOf(type).table} WHERE project_id=? ORDER BY ${order}`).all(projectId).map(r => agentRow(type, decodeRow(type, r)));
  function agentTree(projectId) {
    const byId = new Map(listOf('requirement', projectId).map(r => [r.id, r]));
    const attach = nodes => nodes.map(n => {
      const r = byId.get(n.id);
      return n.leaf ? { ...r, leaf: true } : { ...Object.fromEntries(Object.entries(r).filter(([k]) => !['dev_status', 'launch_date', 'delivery', 'acceptance'].includes(k))), tiers: Object.fromEntries(Object.entries(r.tiers).filter(([k]) => !['dev_status', 'launch_date', 'delivery', 'acceptance'].includes(k))), leaf: false, rollup: n.rollup, children: attach(n.children) };
    });
    return attach(requirementTree(projectId));
  }
  const conflictsOf = projectId => db.prepare("SELECT x.* FROM pm_external_fields x JOIN pm_sources s ON s.id=x.source_id WHERE s.project_id=? AND x.conflict_state<>'无' ORDER BY x.target_type, x.target_id, x.field").all(projectId)
    .map(x => { const v = fieldView(x.target_type, x.target_id, x.field); return { type: x.target_type, id: x.target_id, label: label(x.target_type, row(x.target_type, x.target_id)), field: x.field, external: v.external, conflict: { state: v.conflict.state, claimed: v.conflict.claimed, evidence: evidenceById(v.conflict.evidenceId) }, ruling: v.ruling }; });
  const sourcesOf = projectId => db.prepare('SELECT * FROM pm_sources WHERE project_id=? ORDER BY created_at, id').all(projectId).map(src => ({ id: src.id, kind: src.kind, locator: cleanLocator(null, parse(src.locator), SOURCE_LOCATOR_KEYS), fields: parse(src.fields), lastSyncAt: src.last_sync_at }));
  // 筛选、排序、条数都在 SQL 里做（事件只追加，不全量读）：取发生时间最晚的 limit 条，再按时间正序返回。since 先换成 UTC。
  function agentEvents(projectId, { since, targetType, targetId, limit = 50 } = {}) {
    const from = since == null ? null : toInstant(since);
    if (since != null && !from) throw fail(400, 'since 要是合法的 YYYY-MM-DD，或带时区的 ISO 时间');
    const where = ['project_id=?', ...(targetType ? ['target_type=?', 'target_id=?'] : []), ...(from ? ['occurred_at>=?'] : [])];
    const rows = db.prepare(`SELECT * FROM pm_events WHERE ${where.join(' AND ')} ORDER BY occurred_at DESC, recorded_at DESC, id DESC LIMIT ?`).all(projectId, ...(targetType ? [targetType, targetId] : []), ...(from ? [from] : []), limit).reverse();
    const corrected = new Set(rows.length ? db.prepare(`SELECT corrects_event_id FROM pm_events WHERE corrects_event_id IN (${rows.map(() => '?').join(',')})`).all(...rows.map(e => e.id)).map(r => r.corrects_event_id) : []);
    return rows.map(({ project_id, ...e }) => ({ ...e, before: parse(e.before), after: parse(e.after), corrected: corrected.has(e.id), evidence: eventEvidence(e.id) }));
  }
  // 项目快照（§6.6）：智能体出项目内容一律先取这一份；冲突字段给两边和裁定，不给单一值；每个字段带档位。
  function snapshot(projectId) {
    const p = decodeRow('project', must('project', projectId));
    const phase = p.phase_id ? row('phase', p.phase_id) : null;
    const decisions = listOf('decision', projectId);
    return {
      readAt: stamp(), dataAsOf: p.data_as_of, sources: sourcesOf(projectId),
      project: { ...agentRow('project', p), phase: phase && { id: phase.id, name: phase.name, status: phase.status } },
      phases: listOf('phase', projectId, 'seq, id'), milestones: listOf('milestone', projectId, 'plan_date, id'),
      requirements: agentTree(projectId), tasks: listOf('task', projectId),
      // 指标带全部口径版本：对账引用的是哪一版、那一版的定义和变更原因都查得到（NMP111-P1-02）。
      metrics: listOf('metric', projectId, 'code, id').map(m => ({ ...m, versions: metricVersions(m.id).map(({ metric_id, created_at, ...v }) => v) })), metricChecks: listOf('metric_check', projectId),
      decisions, pendingDecisions: decisions.filter(d => d.status === '待决策'), risks: listOf('risk', projectId),
      conflicts: conflictsOf(projectId),
      pendingSubmissions: db.prepare("SELECT COUNT(*) AS n FROM pm_submissions WHERE project_id=? AND state='pending'").get(projectId).n,
      recentEvents: agentEvents(projectId, { limit: 20 }),
    };
  }
  const projectSummaries = () => projects().map(p => {
    const phase = p.phase_id ? row('phase', p.phase_id) : null;
    const count = sql => db.prepare(sql).get(p.id).n;
    return { id: p.id, name: p.name, kind: p.kind, status: p.status, health: p.health, phase: phase && { id: phase.id, name: phase.name }, dataAsOf: p.data_as_of, version: p.version,
      pendingDecisions: count("SELECT COUNT(*) AS n FROM pm_decisions WHERE project_id=? AND status='待决策'"),
      openRisks: count("SELECT COUNT(*) AS n FROM pm_risks WHERE project_id=? AND (status IS NULL OR status<>'已解除')"),
      conflicts: conflictsOf(p.id).length,
      pendingSubmissions: count("SELECT COUNT(*) AS n FROM pm_submissions WHERE project_id=? AND state='pending'") };
  });

  // 常浩在页面核实一条证据：档位升为「已确认」，记核实人和时间（§6.3）。
  const verifyEvidence = (...a) => tx(() => verify(...a));
  function verify(evidenceId, { by }) {
    if (!filled(by)) throw fail(400, '核实要写核实人');
    const e = db.prepare('SELECT * FROM pm_evidence WHERE id=?').get(evidenceId); if (!e) throw fail(404, '没有这条证据');
    db.prepare("UPDATE pm_evidence SET tier='已确认', verified_by=?, verified_at=? WHERE id=?").run(by, stamp(), evidenceId);
    return event({ projectId: e.project_id, type: '证据', targetType: 'evidence', targetId: evidenceId, after: { 档位: '已确认' }, by });
  }

  // 常浩在页面上的三种单步动作（#105）：处理冲突、核实证据、更正事件。先预览，确认时带回预览给的 token；
  // token 绑定动作内容和对象当前的样子，预览之后有变化就 409，要重新预览。确认人一律是 OWNER。
  const str = (v, name) => { if (!filled(v)) throw fail(400, `要给 ${name}`); return v; };
  // 一条证据给常浩看的全貌：来源、定位、链接、摘录、档位、核实人，以及它挂在哪些对象字段上、证明的是什么值。
  // 单步动作的预览和 token 都用它：证据档位、挂接变了，预览就过期。
  const evidenceFull = id => {
    const e = id && db.prepare('SELECT * FROM pm_evidence WHERE id=?').get(id);
    if (!e) return null;
    const links = db.prepare('SELECT target_type, target_id, field, value FROM pm_evidence_links WHERE evidence_id=? ORDER BY target_type, target_id, field').all(id)
      .map(l => ({ targetType: l.target_type, targetId: l.target_id, field: l.field || null, proves: parse(l.value) }));
    return { id: e.id, sourceSystem: e.source_system, locator: parse(e.locator), url: e.url, occurredAt: e.occurred_at, excerpt: e.excerpt, tier: e.tier, verifiedBy: e.verified_by, verifiedAt: e.verified_at, links };
  };
  const ACTIONS = {
    settle: {
      keys: ['type', 'id', 'field', 'externalIsRight', 'value', 'reason'],
      look({ type, id, field, externalIsRight, value, reason }) {
        typeOf(str(type, 'type')); str(id, 'id'); str(field, 'field'); must(type, id);
        if (externalIsRight !== undefined && typeof externalIsRight !== 'boolean') throw fail(400, 'externalIsRight 只能是 true 或 false');
        const x = external(type, id, field); if (!x || x.conflict_state === '无') throw fail(409, '这个字段没有待处理的冲突');
        if (!externalIsRight) {
          if (!filled(reason)) throw fail(422, '人工裁定要写理由');
          const bad = fieldError(type, field, value ?? null) ?? refError(type, field, value ?? null, projectOf(type, id)); if (bad) throw fail(422, bad);
        }
        const v = fieldView(type, id, field);
        return { now: { ...v, externalEvidence: evidenceFull(v.externalEvidenceId), conflictEvidence: evidenceFull(v.conflict?.evidenceId) }, change: externalIsRight ? { 外部值正确: parse(x.external_value) } : { 裁定: value ?? null, 理由: reason } };
      },
      run: a => settle(a.type, a.id, a.field, { externalIsRight: a.externalIsRight === true, value: a.value ?? null, reason: a.reason, by: OWNER }),
    },
    verify: {
      keys: ['evidenceId'],
      look({ evidenceId }) {
        const e = evidenceFull(str(evidenceId, 'evidenceId')); if (!e) throw fail(404, '没有这条证据');
        if (e.tier === '已确认') throw fail(409, '这条证据已经是「已确认」');
        return { now: e, change: { 档位: '已确认', 核实人: OWNER } };
      },
      run: a => verify(a.evidenceId, { by: OWNER }),
    },
    correct: {
      keys: ['eventId', 'summary'],
      look({ eventId, summary }) {
        const e = db.prepare('SELECT * FROM pm_events WHERE id=?').get(str(eventId, 'eventId')); if (!e) throw fail(404, '没有这条事件');
        if (!filled(summary)) throw fail(422, '更正要写明哪里记错了');
        // 已有的更正也算事件现在的样子：确认一次之后同一个 token 就对不上了，重复点不会再记一条。
        const corrections = db.prepare('SELECT id, summary FROM pm_events WHERE corrects_event_id=? ORDER BY recorded_at, id').all(eventId);
        const evidence = db.prepare("SELECT evidence_id FROM pm_evidence_links WHERE target_type='event' AND target_id=? ORDER BY evidence_id").all(eventId).map(l => evidenceFull(l.evidence_id));
        return { now: { ...e, before: parse(e.before), after: parse(e.after), evidence, corrections }, change: { 更正: summary } };
      },
      run: a => correct(a.eventId, { summary: a.summary, by: OWNER }),
    },
  };
  const actionOf = kind => { const a = ACTIONS[kind]; if (!a) throw fail(404, `没有这种动作：${kind}`); return a; };
  // 只认这个动作自己的参数（请求里多写的 by 之类一概不收），按固定顺序算 token。
  const tokenOf = (kind, args, now) => hash({ kind, args, now });
  function previewAction(kind, input = {}) {
    const a = actionOf(kind), args = pick(input, a.keys);
    const { now, change } = a.look(args);
    return { kind, args, now, change, token: tokenOf(kind, args, now) };
  }
  function confirmAction(kind, { token, ...input } = {}) {
    const a = actionOf(kind), args = pick(input, a.keys);
    return tx(() => {
      const { now } = a.look(args);
      if (token !== tokenOf(kind, args, now)) throw fail(409, '预览之后内容或对象有变化，请重新预览', { code: 'PM_STALE' });
      return { eventId: a.run(args) };
    });
  }

  return {
    projects, project, get: row, requirementTree, metricVersions, events, correct, assurance, fieldView,
    addEvidence: (projectId, ev) => tx(() => addEvidence(projectId, ev)),
    // 页面与迁移直接建对象：只接 by、occurredAt 和实际证据，其余参数一概不认。
    createDirect: (type, projectId, values, { by, occurredAt, evidence } = {}) => tx(() => insert(type, projectId, values, { by, occurredAt, evidence })),
    // 迁移回填历史事件（门 B）：事件本身和它的证据在同一事务里写；不改任何对象。
    addEvent: (projectId, { type, summary, occurredAt, targetType, targetId, by, evidence = [] }) => tx(() => {
      must('project', projectId);
      // 事件挂的对象必须属于同一项目（#117 审查 NMP117-P2-02）。
      if (targetType && projectOf(targetType, targetId) !== projectId) throw fail(422, `事件挂的${targetType}不属于这个项目`);
      const eventId = event({ projectId, type, summary, occurredAt, targetType, targetId, by });
      linkAll(attach(projectId, evidence, 'event', eventId, null), eventId);
      return eventId;
    }),
    // 给已有对象补挂证据（门 B：别的来源里和飞书对上的同一条需求，证据挂到飞书那条上，不重复建；#117 审查 NMP117-P1-01）。
    // 证据挂到对象本身，另记一条「证据」事件挂同一批证据；每条证据都是新记录，几个来源互不覆盖。
    attachEvidence: (type, id, evidence, { by, summary, occurredAt } = {}) => tx(() => {
      const pid = projectOf(type, id);
      if (!Array.isArray(evidence) || !evidence.length) throw fail(422, '要附至少一条证据');
      const eventId = event({ projectId: pid, type: '证据', targetType: type, targetId: id, summary, occurredAt, by });
      linkAll(attach(pid, evidence, type, id, ''), eventId);
      return eventId;
    }),
    transaction: fn => tx(fn),
    // 页面「出处」：挂在这个对象（或事件）上的全部证据，含摘录（只给同源页面，智能体视图不走这里）。
    evidenceOf: (type, id) => db.prepare('SELECT DISTINCT evidence_id FROM pm_evidence_links WHERE target_type=? AND target_id=? ORDER BY evidence_id').all(type, id).map(l => evidenceFull(l.evidence_id)),
    addSource, registerExternal, syncExternal, raiseConflict: (...a) => tx(() => raiseConflict(...a)), settleConflict, previewAction, confirmAction,
    submit, submitOwner, submission, submissions, preview, confirm, reject, verifyEvidence,
    snapshot, projectSummaries, agentEvents,
  };
}
