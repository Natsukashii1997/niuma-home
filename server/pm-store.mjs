// 项目状态中心的服务层（规划 docs/项目板块重构-行动规划-2026-11-29.md §3、§6）：对象读写、推进事件、证据、
// 外部权威字段与冲突、待确认提交（版本检查、幂等、单项一个事务）、智能体项目授权。
// 写入只有两条路：常浩在页面确认提交（confirm），以及门 B 的迁移入库（同样走 submission）；智能体只能 submit。
import { createHash, randomBytes } from 'node:crypto';
import { failure } from './http.mjs';
import { PM_TYPES, TIERS, SOURCE_SYSTEMS, EVENT_TYPES, METRIC_DEFINITION_FIELDS, typeOf, fieldError, agentMay } from './pm-model.mjs';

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
  const tx = fn => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

  const row = (type, id) => decodeRow(type, db.prepare(`SELECT * FROM ${typeOf(type).table} WHERE id=?`).get(id));
  const must = (type, id) => { const r = row(type, id); if (!r) throw fail(404, `没有这个${type}：${id}`); return r; };
  const projectOf = (type, id) => (type === 'project' ? id : must(type, id).project_id);
  const children = id => db.prepare('SELECT * FROM pm_requirements WHERE parent_id=?').all(id);
  const external = (type, id, field) => db.prepare('SELECT * FROM pm_external_fields WHERE target_type=? AND target_id=? AND field=?').get(type, id, field);
  const evidenceFor = (type, id, field) => db.prepare("SELECT e.* FROM pm_evidence e JOIN pm_evidence_links l ON l.evidence_id=e.id WHERE l.target_type=? AND l.target_id=? AND (l.field=? OR l.field='')").all(type, id, field ?? '');

  function event(e) {
    if (!EVENT_TYPES.includes(e.type)) throw fail(422, `没有这类事件：${e.type}`);
    const id = newId('evt'), at = stamp();
    db.prepare('INSERT INTO pm_events (id,project_id,type,target_type,target_id,field,before,after,summary,occurred_at,recorded_at,confirmed_by,submission_item_id,corrects_event_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, e.projectId, e.type, e.targetType ?? null, e.targetId ?? null, e.field ?? null, e.before === undefined ? null : JSON.stringify(e.before), e.after === undefined ? null : JSON.stringify(e.after),
        e.summary ?? null, e.occurredAt ?? at, at, e.by ?? null, e.itemId ?? null, e.corrects ?? null);
    return id;
  }

  function addEvidence(projectId, ev) {
    if (!SOURCE_SYSTEMS.includes(ev.sourceSystem)) throw fail(422, `证据来源系统只能是：${SOURCE_SYSTEMS.join(' / ')}`);
    if (!ev.locator || typeof ev.locator !== 'object') throw fail(422, '证据要有定位（locator）');
    const tier = ev.tier ?? '待验证';
    if (!TIERS.includes(tier)) throw fail(422, `档位只能是：${TIERS.join(' / ')}`);
    if (ev.excerpt && [...ev.excerpt].length > 300) throw fail(422, '摘录不超过 300 字');
    const id = newId('evd');
    db.prepare('INSERT INTO pm_evidence (id,project_id,source_system,locator,url,occurred_at,collected_at,excerpt,verified_by,verified_at,tier) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, projectId, ev.sourceSystem, JSON.stringify(ev.locator), ev.url ?? null, ev.occurredAt ?? null, ev.collectedAt ?? stamp(), ev.excerpt ?? null, ev.verifiedBy ?? null, ev.verifiedAt ?? null, tier);
    return id;
  }
  const link = (evidenceId, type, id, field) => db.prepare('INSERT OR IGNORE INTO pm_evidence_links (evidence_id,target_type,target_id,field) VALUES (?,?,?,?)').run(evidenceId, type, id, field ?? '');
  // 提交项里的证据：已有证据给 { id }，新证据给完整字段；返回证据 ID 列表。
  const attach = (projectId, list, type, id, field) => (list || []).map(ev => {
    const evidenceId = ev.id ?? addEvidence(projectId, ev);
    if (ev.id && !db.prepare('SELECT 1 FROM pm_evidence WHERE id=? AND project_id=?').get(ev.id, projectId)) throw fail(422, `没有这条证据：${ev.id}`);
    link(evidenceId, type, id, field); return evidenceId;
  });

  // 直接建对象（只在事务里由 confirm 或测试夹具调用）。
  function insert(type, projectId, values, { by, occurredAt, itemId } = {}) {
    const t = typeOf(type), id = newId(t.prefix), at = stamp();
    const cols = Object.keys(values);
    for (const k of cols) { const err = fieldError(type, k, values[k]); if (err) throw fail(422, err); refCheck(type, k, values[k], projectId); }
    const base = type === 'project' ? ['id'] : ['id', 'project_id'];
    const names = [...base, ...cols, 'created_at', 'updated_at'];
    db.prepare(`INSERT INTO ${t.table} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`)
      .run(...(type === 'project' ? [id] : [id, projectId]), ...cols.map(k => encode(t.fields[k], values[k])), at, at);
    const pid = type === 'project' ? id : projectId;
    if (type === 'metric') db.prepare('INSERT INTO pm_metric_versions (id,metric_id,version_no,effective_at,change,reason,confirmed_by,content,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(newId('mtv'), id, 1, occurredAt ?? at, '首个版本', null, by ?? null, JSON.stringify(pick(values, METRIC_DEFINITION_FIELDS)), at);
    event({ projectId: pid, type: '创建', targetType: type, targetId: id, after: values, by, occurredAt, itemId });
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
  const pick = (obj, keys) => Object.fromEntries(keys.filter(k => obj[k] !== undefined).map(k => [k, obj[k]]));

  // 改一个字段：§6.2 的转换规则在这里查；返回事件 ID。调用方负责事务和版本检查。
  function apply(type, target, field, value, { by, reason, evidenceIds = [], itemId }) {
    const t = typeOf(type), f = t.fields[field];
    const err = fieldError(type, field, value); if (err) throw fail(422, err);
    refCheck(type, field, value, projectOf(type, target.id));
    if (type === 'requirement' && field === 'parent_id' && value === target.id) throw fail(422, '需求不能挂在自己下面');
    if (f.leaf && type === 'requirement' && children(target.id).length) throw fail(422, `${field} 只存在叶子需求上，「${target.title}」有子项，只显示汇总`);
    if (f.needsEvidence?.includes(value) && !evidenceIds.length && !evidenceFor(type, target.id, field).length) throw fail(422, `${type}.${field} 改为「${value}」必须至少挂一条证据`);
    if (type === 'phase' && field === 'status' && value === '进行中' && db.prepare("SELECT 1 FROM pm_phases WHERE project_id=? AND status='进行中' AND id<>?").get(target.project_id, target.id)) throw fail(422, '同一项目同一时刻最多一个进行中的阶段');
    if (type === 'milestone' && field === 'plan_date' && target.plan_date && !reason) throw fail(422, '改里程碑计划日期要写原因');
    if (type === 'project' && field === 'status' && value === '已结束' && !reason) {
      const last = db.prepare('SELECT id FROM pm_phases WHERE project_id=? ORDER BY seq DESC LIMIT 1').get(target.id);
      const open = last && db.prepare("SELECT 1 FROM pm_milestones WHERE phase_id=? AND (acceptance IS NULL OR acceptance<>'已验收') AND status<>'取消'").get(last.id);
      if (!last || open) throw fail(422, '项目结束要求最后阶段的里程碑都已验收，或写明理由');
    }
    if (type === 'project' && field === 'phase_id' && value && must('phase', value).project_id !== target.id) throw fail(422, '阶段不属于这个项目');
    const before = target[field] ?? null;
    if (type === 'metric' && METRIC_DEFINITION_FIELDS.includes(field) && target.status === '已定稿') {
      const last = db.prepare('SELECT MAX(version_no) AS n FROM pm_metric_versions WHERE metric_id=?').get(target.id).n;
      const content = { ...pick(target, METRIC_DEFINITION_FIELDS), [field]: value };
      db.prepare('INSERT INTO pm_metric_versions (id,metric_id,version_no,effective_at,change,reason,confirmed_by,content,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(newId('mtv'), target.id, last + 1, stamp(), `${field}：${JSON.stringify(before)} → ${JSON.stringify(value)}`, reason ?? null, by ?? null, JSON.stringify(content), stamp());
    }
    const changed = db.prepare(`UPDATE ${t.table} SET ${field}=?, version=version+1, updated_at=? WHERE id=? AND version=?`).run(encode(f, value), stamp(), target.id, target.version).changes;
    if (!changed) throw fail(409, '对象已被改过，请刷新后重试', { code: 'PM_STALE' });
    const kind = type === 'milestone' && field === 'plan_date' ? '改期' : type === 'decision' && field === 'status' ? '决策' : field === 'acceptance' ? '验收' : f.type === 'enum' ? '状态变化' : '字段变化';
    const eventId = event({ projectId: projectOf(type, target.id), type: kind, targetType: type, targetId: target.id, field, before, after: value, summary: reason, by, itemId });
    for (const e of evidenceIds) link(e, 'event', eventId, '');
    return eventId;
  }

  // ---------- 外部权威字段（§3） ----------
  function registerExternal(type, id, field, sourceId) {
    must(type, id);
    db.prepare('INSERT OR IGNORE INTO pm_external_fields (target_type,target_id,field,source_id) VALUES (?,?,?,?)').run(type, id, field, sourceId);
  }
  // 同步读到新的外部原始值：按 §3 第 3 条重新比对，不因为「变了」就解除冲突。known：这个字段可能的取值（判断不了的新值转「待核实」）。
  function syncExternal(type, id, field, { value, evidence, known }) {
    return tx(() => {
      const x = external(type, id, field); if (!x) throw fail(404, '这个字段没有登记外部来源');
      const target = must(type, id), projectId = projectOf(type, id), at = stamp();
      const old = parse(x.external_value), evidenceId = evidence ? addEvidence(projectId, evidence) : null;
      if (evidenceId) link(evidenceId, type, id, field);
      let state = x.conflict_state;
      const expected = x.ruling_value != null ? parse(x.ruling_value) : parse(x.conflict_value);
      if (state !== '无') {
        if (JSON.stringify(value) === JSON.stringify(expected)) state = '无';
        else if (known && !known.includes(value)) state = '待核实';
        else state = '冲突中';
      }
      const ruling = state === '无' ? { v: null, r: null, a: null, e: null } : { v: x.ruling_value, r: x.ruling_reason, a: x.ruling_at, e: x.ruling_external_value };
      db.prepare(`UPDATE pm_external_fields SET external_value=?, external_evidence_id=COALESCE(?, external_evidence_id), conflict_state=?, conflict_value=CASE WHEN ?='无' THEN NULL ELSE conflict_value END,
        conflict_evidence_id=CASE WHEN ?='无' THEN NULL ELSE conflict_evidence_id END, ruling_value=?, ruling_reason=?, ruling_at=?, ruling_external_value=?, last_sync_at=?,
        last_change_at=CASE WHEN external_value IS ? THEN last_change_at ELSE ? END WHERE target_type=? AND target_id=? AND field=?`)
        .run(JSON.stringify(value), evidenceId, state, state, state, ruling.v, ruling.r, ruling.a, ruling.e, at, JSON.stringify(value), at, type, id, field);
      if (JSON.stringify(old) !== JSON.stringify(value)) event({ projectId, type: '同步', targetType: type, targetId: id, field, before: old, after: value, summary: x.conflict_state !== state ? `冲突状态：${x.conflict_state} → ${state}` : undefined });
      return { state, target: target.id };
    });
  }
  // 证据所指的值与外部原始值相反：生成冲突（§3 第 1 条）。
  function raiseConflict(type, id, field, { value, evidenceId }) {
    const x = external(type, id, field); if (!x) throw fail(404, '这个字段没有登记外部来源');
    if (JSON.stringify(parse(x.external_value)) === JSON.stringify(value)) return { state: x.conflict_state };
    db.prepare("UPDATE pm_external_fields SET conflict_state='冲突中', conflict_value=?, conflict_evidence_id=? WHERE target_type=? AND target_id=? AND field=?").run(JSON.stringify(value), evidenceId ?? null, type, id, field);
    event({ projectId: projectOf(type, id), type: '冲突', targetType: type, targetId: id, field, before: parse(x.external_value), after: value });
    return { state: '冲突中' };
  }
  // 常浩处理冲突（§3 第 2 条）：external=判外部值对；否则人工裁定 { value, reason }。只由页面确认调用。
  function settleConflict(type, id, field, { externalIsRight, value, reason, by }) {
    return tx(() => {
      const x = external(type, id, field); if (!x || x.conflict_state === '无') throw fail(409, '这个字段没有待处理的冲突');
      if (externalIsRight) db.prepare("UPDATE pm_external_fields SET conflict_state='无', conflict_value=NULL, conflict_evidence_id=NULL, last_verified_at=? WHERE target_type=? AND target_id=? AND field=?").run(stamp(), type, id, field);
      else {
        if (!reason) throw fail(422, '人工裁定要写理由');
        db.prepare('UPDATE pm_external_fields SET ruling_value=?, ruling_reason=?, ruling_at=?, ruling_external_value=external_value, last_verified_at=? WHERE target_type=? AND target_id=? AND field=?').run(JSON.stringify(value), reason, stamp(), stamp(), type, id, field);
      }
      return event({ projectId: projectOf(type, id), type: '裁定', targetType: type, targetId: id, field, after: externalIsRight ? { 外部值正确: parse(x.external_value) } : { 裁定: value }, summary: reason, by });
    });
  }
  // 对外怎么给一个字段（§3 第 4 条）：没登记外部来源就是牛马之家的值；冲突中不返回单一当前值。
  function fieldView(type, id, field) {
    const x = external(type, id, field);
    if (!x) return { value: row(type, id)?.[field] ?? null, authority: 'niuma' };
    const base = { authority: x.source_id, external: parse(x.external_value), lastSyncAt: x.last_sync_at, lastChangeAt: x.last_change_at, lastVerifiedAt: x.last_verified_at };
    if (x.conflict_state === '无') return { ...base, value: parse(x.external_value) };
    return { ...base, conflict: { state: x.conflict_state, claimed: parse(x.conflict_value), evidenceId: x.conflict_evidence_id }, ruling: x.ruling_value == null ? null : { value: parse(x.ruling_value), reason: x.ruling_reason, at: x.ruling_at, externalAtRuling: parse(x.ruling_external_value) } };
  }

  // ---------- 提交与确认（§6.4、§6.5） ----------
  function checkItem(projectId, it, i, agent) {
    const at = `第 ${i + 1} 项`;
    if (!OPS.includes(it.op)) return `${at}：op 只能是 ${OPS.join(' / ')}`;
    if (!PM_TYPES[it.type]) return `${at}：没有这类对象 ${it.type}`;
    if (it.op === 'create') {
      if (it.type === 'project') return `${at}：智能体不能新建项目`;
      if (!it.values || typeof it.values !== 'object') return `${at}：create 要给 values`;
      for (const [k, v] of Object.entries(it.values)) {
        const err = fieldError(it.type, k, v) ?? refError(it.type, k, v, projectId); if (err) return `${at}：${err}`;
        const f = typeOf(it.type).fields[k];
        if (f.agentCreate !== undefined && v === f.agentCreate) continue;
        const may = agentMay(it.type, k, v); if (!may.ok) return `${at}：${may.reason}`;
      }
      return null;
    }
    const target = it.id && row(it.type, it.id);
    if (!target) return `${at}：没有这个对象 ${it.type} ${it.id}`;
    if (projectOf(it.type, it.id) !== projectId) return `${at}：对象不属于这个项目`;
    if (it.op === 'evidence') return (it.evidence || []).length ? null : `${at}：evidence 要给证据`;
    if (!Number.isInteger(it.baseVersion)) return `${at}：要写提交时看到的 baseVersion`;
    const err = fieldError(it.type, it.field, it.value) ?? refError(it.type, it.field, it.value, projectId); if (err) return `${at}：${err}`;
    if (it.op === 'suggest') return typeOf(it.type).fields[it.field].who === 'system' ? `${at}：${it.type}.${it.field} 不接受提交` : null;
    const may = agentMay(it.type, it.field, it.value, { external: !!external(it.type, it.id, it.field) });
    return may.ok ? null : `${at}：${may.reason}${may.suggest ? '（改用 op=suggest）' : ''}`;
  }

  function submit({ agent, projectId, idempotencyKey, items, note, declared }) {
    if (!agent) throw fail(400, '缺少提交方');
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) throw fail(400, '要给 idempotencyKey');
    must('project', projectId);
    if (!Array.isArray(items) || !items.length) throw fail(400, 'items 不能为空');
    const contentHash = hash({ projectId, items, note: note ?? null });
    const existing = db.prepare('SELECT * FROM pm_submissions WHERE idempotency_key=?').get(idempotencyKey);
    if (existing) {
      if (existing.agent !== agent || existing.content_hash !== contentHash) throw fail(409, '同一个 idempotencyKey 已提交过不同内容', { code: 'PM_IDEMPOTENCY_CONFLICT' });
      return submission(existing.id);
    }
    const errors = items.map((it, i) => checkItem(projectId, it, i, agent)).filter(Boolean);
    if (errors.length) throw fail(422, errors.join('；'), { code: 'PM_NOT_ALLOWED', errors });
    const id = newId('sub'), at = stamp();
    tx(() => {
      db.prepare('INSERT INTO pm_submissions (id,project_id,agent,declared,idempotency_key,content_hash,note,submitted_at,state) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, projectId, agent, declared ? JSON.stringify(declared) : null, idempotencyKey, contentHash, note ?? null, at, 'pending');
      items.forEach((it, i) => db.prepare('INSERT INTO pm_submission_items (id,submission_id,seq,op,target_type,target_id,field,base_version,value,evidence,reason,state) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(newId('itm'), id, i, it.op, it.type, it.id ?? null, it.field ?? null, it.baseVersion ?? null, JSON.stringify(it.op === 'create' ? it.values : it.value ?? null), JSON.stringify(it.evidence || []), it.reason ?? null, 'pending'));
    });
    return submission(id);
  }

  function submission(id) {
    const s = db.prepare('SELECT * FROM pm_submissions WHERE id=?').get(id); if (!s) throw fail(404, '没有这个提交', { code: 'SUBMISSION_NOT_FOUND' });
    const items = db.prepare('SELECT * FROM pm_submission_items WHERE submission_id=? ORDER BY seq').all(id).map(it => {
      const target = it.target_id ? row(it.target_type, it.target_id) : null;
      const stale = it.state === 'pending' && it.op !== 'create' && it.op !== 'evidence' && target && target.version !== it.base_version;
      return { id: it.id, op: it.op, type: it.target_type, targetId: it.target_id, field: it.field, baseVersion: it.base_version, value: parse(it.value), evidence: parse(it.evidence), reason: it.reason,
        state: stale ? 'stale' : it.state, current: target && it.field ? { value: target[it.field] ?? null, version: target.version } : null, eventId: it.event_id };
    });
    return { id: s.id, projectId: s.project_id, agent: s.agent, declared: parse(s.declared), note: s.note, submittedAt: s.submitted_at, state: s.state, decidedAt: s.decided_at, items };
  }

  // 常浩确认：逐项一个事务，版本对不上的标「过期」不覆盖；任一步失败只回滚这一项。only：只确认这些提交项（默认全部待确认的）。
  function confirm(id, { by, only } = {}) {
    if (!by) throw fail(400, '确认要写确认人');
    const s = submission(id);
    if (s.state !== 'pending') throw fail(409, `这个提交已是 ${s.state}`);
    const results = [];
    for (const it of s.items) {
      if (it.state !== 'pending' && it.state !== 'stale') continue;
      if (only && !only.includes(it.id)) continue;
      const done = state => { db.prepare('UPDATE pm_submission_items SET state=?, decided_at=?, event_id=? WHERE id=?').run(state.state, stamp(), state.eventId ?? null, it.id); results.push({ id: it.id, ...state }); };
      try {
        tx(() => {
          if (it.op === 'create') {
            const created = insert(it.type, s.projectId, it.value, { by, itemId: it.id });
            attach(s.projectId, it.evidence, it.type, created, '');
            return done({ state: 'confirmed', createdId: created, eventId: db.prepare("SELECT id FROM pm_events WHERE target_id=? AND type='创建'").get(created).id });
          }
          const target = must(it.type, it.targetId);
          if (it.op === 'evidence') {
            const ids = attach(s.projectId, it.evidence, it.type, it.targetId, it.field);
            if (it.field && it.value != null && external(it.type, it.targetId, it.field)) raiseConflict(it.type, it.targetId, it.field, { value: it.value, evidenceId: ids[0] });
            return done({ state: 'confirmed', eventId: event({ projectId: s.projectId, type: '证据', targetType: it.type, targetId: it.targetId, field: it.field, after: ids, by, itemId: it.id }) });
          }
          if (target.version !== it.baseVersion) return done({ state: 'stale' });
          if (external(it.type, it.targetId, it.field)) throw fail(422, `${it.type}.${it.field} 以外部来源为准，不能在牛马之家改`);
          const evidenceIds = attach(s.projectId, it.evidence, it.type, it.targetId, it.field);
          done({ state: 'confirmed', eventId: apply(it.type, target, it.field, it.value, { by, reason: it.reason, evidenceIds, itemId: it.id }) });
        });
      } catch (error) {
        if (!error.status) throw error;
        db.prepare("UPDATE pm_submission_items SET state='failed', decided_at=? WHERE id=?").run(stamp(), it.id);
        results.push({ id: it.id, state: 'failed', error: error.message });
      }
    }
    const left = db.prepare("SELECT COUNT(*) AS n FROM pm_submission_items WHERE submission_id=? AND state='pending'").get(id).n;
    if (!left) db.prepare("UPDATE pm_submissions SET state='decided', decided_at=? WHERE id=?").run(stamp(), id);
    return { submission: submission(id), results };
  }

  function reject(id, { only } = {}) {
    const s = submission(id); if (s.state !== 'pending') throw fail(409, `这个提交已是 ${s.state}`);
    for (const it of s.items) if ((it.state === 'pending' || it.state === 'stale') && (!only || only.includes(it.id))) db.prepare("UPDATE pm_submission_items SET state='rejected', decided_at=? WHERE id=?").run(stamp(), it.id);
    if (!db.prepare("SELECT 1 FROM pm_submission_items WHERE submission_id=? AND state='pending'").get(id)) db.prepare("UPDATE pm_submissions SET state='decided', decided_at=? WHERE id=?").run(stamp(), id);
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
      if (!kids.length && r.level !== '模块') return { ...r, leaf: true, dev_status: fieldView('requirement', r.id, 'dev_status'), launch_date: fieldView('requirement', r.id, 'launch_date') };
      const leaves = []; const walk = n => (n.leaf ? leaves.push(n) : n.children.forEach(walk)); kids.forEach(walk);
      const flat = leaves.map(l => ({ scope_status: l.scope_status, dev_status: l.dev_status.value ?? l.dev_status.ruling?.value ?? null }));
      const counts = {}; for (const l of flat) if (l.scope_status !== '不做') counts[l.dev_status ?? '未排期'] = (counts[l.dev_status ?? '未排期'] || 0) + 1;
      const { dev_status, launch_date, delivery, acceptance, ...rest } = r;
      return { ...rest, leaf: false, children: kids, rollup: { label: rollupLabel(flat), counts, paused: flat.filter(l => l.scope_status === '暂缓').length } };
    };
    return (byParent.get('') || []).map(build);
  }

  function project(id) {
    const p = must('project', id);
    const list = (type, order = 'created_at, id') => db.prepare(`SELECT * FROM ${typeOf(type).table} WHERE project_id=? ORDER BY ${order}`).all(id).map(r => decodeRow(type, r));
    return { ...p, phases: list('phase', 'seq, id'), milestones: list('milestone', 'plan_date, id'), workstreams: list('workstream'), requirements: requirementTree(id), tasks: list('task'),
      metrics: list('metric', 'code, id'), metricChecks: list('metric_check'), deliverables: list('deliverable'),
      decisions: list('decision'), pendingDecisions: list('decision').filter(d => d.status === '待决策'), risks: list('risk') };
  }
  const projects = () => db.prepare('SELECT * FROM pm_projects ORDER BY created_at, id').all().map(r => decodeRow('project', r));
  const metricVersions = metricId => db.prepare('SELECT * FROM pm_metric_versions WHERE metric_id=? ORDER BY version_no').all(metricId).map(v => ({ ...v, content: parse(v.content) }));

  // ---------- 智能体授权（§6.5） ----------
  function setScope(agent, projectId, { read = false, submit: canSubmit = false, excerpt = false } = {}) {
    must('project', projectId);
    db.prepare('INSERT INTO pm_agent_scope (agent,project_id,can_read,can_submit,can_read_excerpt) VALUES (?,?,?,?,?) ON CONFLICT(agent,project_id) DO UPDATE SET can_read=excluded.can_read, can_submit=excluded.can_submit, can_read_excerpt=excluded.can_read_excerpt')
      .run(agent, projectId, +read, +canSubmit, +excerpt);
  }
  function scope(agent, projectId) {
    const r = db.prepare('SELECT * FROM pm_agent_scope WHERE agent=? AND project_id=?').get(agent, projectId);
    return { read: !!r?.can_read, submit: !!r?.can_submit, excerpt: !!r?.can_read_excerpt };
  }
  const readableProjects = agent => db.prepare('SELECT project_id FROM pm_agent_scope WHERE agent=? AND can_read=1').all(agent).map(r => r.project_id);

  return {
    projects, project, get: row, requirementTree, metricVersions, events, correct, assurance, fieldView,
    addEvidence: (projectId, ev) => tx(() => addEvidence(projectId, ev)), linkEvidence: link,
    createDirect: (type, projectId, values, opts) => tx(() => insert(type, projectId, values, opts)),
    registerExternal, syncExternal, raiseConflict: (...a) => tx(() => raiseConflict(...a)), settleConflict,
    submit, submission, confirm, reject, setScope, scope, readableProjects,
  };
}
