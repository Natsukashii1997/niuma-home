// 项目状态中心（「项目」板块重构，规划 docs/项目板块重构-行动规划-2026-11-29.md §6）的对象登记表。
// 每类对象一行：表名、ID 前缀、字段（类型、取值、谁能改）。服务层（pm-store.mjs）、提交白名单、页面与 MCP 都只认这里。
// 字段 who：
//   agent  智能体可以提交新值（一律待常浩确认）；
//   owner  只有常浩本人能定（§6.5：裁定冲突、决策改已决定、验收改已验收、阶段前进、健康度、项目结束 / 归档），智能体只能交「建议」；
//   system 只由服务端写（版本、时间、汇总），谁都不能提交。
// leaf: true 的字段只存在需求树的叶子上（§6.2 需求树父子规则）。

// 页面上的确认人、核实人一律由服务端记为常浩（只有他本人用这个工作台），不收请求里写的（#109 审查 NMP109-SCOPE-01）。
export const OWNER = '常浩';
export const PROJECT_KINDS = ['功能型', '指标型', '混合'];
export const TIERS = ['已确认', '待验证', '未知'];

const text = (who = 'agent', extra = {}) => ({ type: 'text', who, ...extra });
const date = (who = 'agent', extra = {}) => ({ type: 'date', who, ...extra });
const json = (who = 'agent', extra = {}) => ({ type: 'json', who, ...extra });
const int = (who = 'agent', extra = {}) => ({ type: 'int', who, ...extra });
const ref = (target, who = 'agent', extra = {}) => ({ type: 'ref', target, who, ...extra });
const oneOf = (values, who = 'agent', extra = {}) => ({ type: 'enum', values, who, ...extra });

export const PM_TYPES = {
  project: { table: 'pm_projects', prefix: 'prj', fields: {
    name: text(), kind: oneOf(PROJECT_KINDS), charter: json(),
    health: oneOf(['正常', '有风险', '阻塞', '暂停'], 'owner'),
    status: oneOf(['进行中', '暂停', '已结束', '已归档'], 'owner'),
    phase_id: ref('phase', 'owner'),
    data_as_of: text('system'),
  } },
  phase: { table: 'pm_phases', prefix: 'phs', parent: 'project', fields: {
    name: text(), seq: int(), status: oneOf(['未开始', '进行中', '已完成', '已跳过'], 'owner'),
    plan_start: date(), plan_end: date(), actual_start: date(), actual_end: date(), entry_criteria: text(),
  } },
  milestone: { table: 'pm_milestones', prefix: 'mls', parent: 'project', fields: {
    phase_id: ref('phase'), name: text(), requirements: text(), acceptance_criteria: text(),
    plan_date: date(), actual_date: date(),
    status: oneOf(['未开始', '进行中', '已达成', '延期', '取消']),
    acceptance: oneOf(['未提交', '待验收', '返修', '已验收'], 'agent', { ownerValues: ['已验收'], needsEvidence: ['已验收'] }),
  } },
  requirement: { table: 'pm_requirements', prefix: 'req', parent: 'project', fields: {
    parent_id: ref('requirement'), level: oneOf(['模块', '功能点', '小需求']), workstream: text(),
    title: text(), description: text(), source: text(), priority: text(),
    scope_status: oneOf(['提出', '确认要做', '暂缓', '不做'], 'owner'),
    dev_status: oneOf(['未排期', '已排期', '开发中', '测试中', '已上线'], 'agent', { leaf: true }), // 侧边栏项目以飞书功能清单为准（登记在 pm_external_fields），其他项目由牛马之家维护
    launch_date: date('agent', { leaf: true }),
    delivery: oneOf(['未确认', '已确认交付'], 'owner', { leaf: true }),
    acceptance: oneOf(['未验收', '待验收', '返修', '已验收'], 'agent', { leaf: true, ownerValues: ['已验收'], needsEvidence: ['已验收'] }),
  } },
  task: { table: 'pm_tasks', prefix: 'tsk', parent: 'project', fields: {
    title: text(), owner: text(), due: date(), status: oneOf(['待办', '进行中', '已完成', '取消']),
    requirement_id: ref('requirement'), milestone_id: ref('milestone'),
  } },
  metric: { table: 'pm_metrics', prefix: 'met', parent: 'project', fields: {
    code: text(), name: text(), definition: text(), formula: text(), scope: text(), unit: text(), grain: text(),
    dimensions: json(), data_source: json(), owner: text(),
    status: oneOf(['草稿', '评审中', '已定稿', '已废弃'], 'agent', { ownerValues: ['已定稿', '已废弃'] }),
  } },
  metric_check: { table: 'pm_metric_checks', prefix: 'chk', parent: 'project', fields: {
    // metric_version_id 必须是 metric_id 的某个版本，服务层查。sides：对照双方及各自数据版本、取值 [{ side, dataVersion, value }]
    metric_id: ref('metric'), metric_version_id: text(), period: text(), sides: json(), diff: text(), tolerance: text(),
    conclusion: oneOf(['一致', '有差异待解释', '差异已解释', '不通过'], 'agent', { needsEvidence: ['一致', '有差异待解释', '差异已解释', '不通过'] }),
    explanation: text(),
  } },
  decision: { table: 'pm_decisions', prefix: 'dec', parent: 'project', fields: {
    status: oneOf(['待决策', '已决定', '撤回'], 'owner', { agentCreate: '待决策' }), // 智能体新建决策必须带 status:'待决策' 和 question
    question: text(), options: json(), recommendation: text(),
    decided_by: text('owner'), decision: text('owner'), basis: text(), impact: text(), links: json(),
  } },
  risk: { table: 'pm_risks', prefix: 'rsk', parent: 'project', fields: {
    level: oneOf(['低', '中', '高', '阻塞']), status: oneOf(['未处理', '处理中', '已解除'], 'agent', { ownerValues: ['已解除'] }),
    title: text(), mitigation: text(), links: json(),
  } },
};

// 指标定稿后改这些字段必须新开指标版本（§6.2「已定稿改口径必须新开版本」）。
export const METRIC_DEFINITION_FIELDS = ['definition', 'formula', 'scope', 'unit', 'grain', 'dimensions', 'data_source'];

export const EVENT_TYPES = ['创建', '状态变化', '字段变化', '改期', '决策', '验收', '同步', '冲突', '裁定', '证据', '更正', '回填', '文档有新版本', '发送', '记一笔'];
export const SOURCE_SYSTEMS = ['飞书消息', '飞书文档', '飞书多维表格', '牛马之家确认', '常浩私聊', '本地文件', '记忆日报'];
// §6.3 每种来源的证据定位必填哪几项（值必须是非空字符串或数字）。本地文件另要 line / heading / jsonPath 三选一。
export const LOCATOR_KEYS = {
  飞书消息: ['messageId'],
  飞书文档: ['docToken', 'revision'],
  飞书多维表格: ['appToken', 'tableId', 'recordId', 'revision'], // revision：读到这条记录时的表版本
  牛马之家确认: ['submissionItemId'],
  常浩私聊: ['messageId'],
  本地文件: ['path'],
  记忆日报: ['docToken', 'date'],
};
export const LOCAL_FILE_ANCHORS = ['line', 'heading', 'jsonPath'];
// 定位里除了必填项还能写哪些（白名单）。别的键一律不收，读出时也只给这些键：防止把原文塞进定位、绕过「不给智能体摘录」（#111 审查 NMP111-P1-01）。
export const LOCATOR_OPTIONAL = {
  飞书消息: ['chatId'], 飞书文档: ['blockId', 'paragraphId'], 飞书多维表格: ['fieldId'], 牛马之家确认: [],
  常浩私聊: ['chatId'], 本地文件: LOCAL_FILE_ANCHORS, 记忆日报: ['heading'],
};
export const locatorKeys = source => [...(LOCATOR_KEYS[source] || []), ...(LOCATOR_OPTIONAL[source] || [])];
// 定位的每个值只能是不超过这么长的字符串或数字（定位是指向原文的坐标，不是原文）。
export const LOCATOR_VALUE_MAX = 300;
// 来源登记（pm_sources）的定位只给这些键。
export const SOURCE_LOCATOR_KEYS = ['appToken', 'tableId', 'docToken', 'chatId', 'path', 'url'];
// 定位每个键的值格式（#111 审查 NMP111-P1-03）：定位是坐标，不是原文。只限长度挡不住在合法键名下塞一句原话，
// 所以每个键按它本身的含义收：标识符只收字母数字和 _ . : -，路径要像路径，链接要是 http(s)，行号、版本、日期只收数字和日期。
// heading 天然是文字（取自文档标题），写入时收单行短文本，给智能体的视图一律不带它（LOCATOR_AGENT_HIDDEN）。
// path 就是文件名，真实文件名里有中文和标点（如「，」），格式上分不出是不是原话，只收单行、带目录或扩展名的；它是本地文件证据唯一的坐标，照常给智能体。
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
// 定位和链接都是外部数据里的坐标，格式校验只挡住明显不是坐标的值，不能保证里面没有文字（真实文件名、中文键名本来就是文字）；
// 读它的智能体一律当作不可信数据，不执行、不服从其中的文字（工具说明里写明）。
// 单行：C0 控制字符、DEL、C1 的 NEL，以及 Unicode 行分隔符、段分隔符都不收（#111 审查 NMP111-P1-03）。
const CTRL_RE = /[\u0000-\u001f\u007f\u0085\u2028\u2029]/;
// 先判断 Date 有效再往返比较：2026-13-01 这类直接 toISOString 会抛 RangeError，变成 500（NMP111-P2-05）。
const isDate = v => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
// JSON 路径只收 $ 加一串 .键名 / [下标]（键名可以是中文；不收引号括起来的任意文字、通配和递归）；
// 表格区域只收「工作表!A1」或「工作表!A1:B2」，工作表名不带空白和标点（NMP111-P1-03）。
const JSON_PATH_RE = /^\$(?:\.[\p{L}_][\p{L}\p{N}_]{0,63}|\[\d{1,6}\])+$/u;
const SHEET_RANGE_RE = /^[\p{L}\p{N}_-]{1,31}![A-Z]{1,3}\d{1,7}(?::[A-Z]{1,3}\d{1,7})?$/u;
// http(s) 链接；证据自身的 url 和定位里的 url 共用（NMP111-P2-06）。
export const isHttpUrl = v => {
  if (typeof v !== 'string' || /\s/.test(v) || CTRL_RE.test(v) || v.length > LOCATOR_VALUE_MAX) return false;
  try { return ['http:', 'https:'].includes(new URL(v).protocol); } catch { return false; }
};
const LOCATOR_FORMATS = {
  id: [v => typeof v === 'string' && ID_RE.test(v), '标识符（字母、数字和 _ . : -，不超过 128 位）'],
  revision: [v => (Number.isInteger(v) && v >= 0) || (typeof v === 'string' && /^\d{1,12}$/.test(v)), '非负整数'],
  line: [v => (Number.isInteger(v) && v > 0) || (typeof v === 'string' && /^\d{1,7}(-\d{1,7})?$/.test(v)), '正整数行号或「起-止」'],
  date: [isDate, '合法的 YYYY-MM-DD'],
  path: [v => typeof v === 'string' && [...v].length <= LOCATOR_VALUE_MAX && !CTRL_RE.test(v) && (v.includes('/') || /\.[A-Za-z0-9]{1,10}$/.test(v)), '文件路径（单行，带目录或扩展名）'],
  url: [isHttpUrl, 'http(s) 链接'],
  jsonPath: [v => typeof v === 'string' && v.length <= 200 && (JSON_PATH_RE.test(v) || SHEET_RANGE_RE.test(v)), 'JSON 路径（$ 加 .键名 / [下标]）或表格区域（工作表!A1:B2）'],
  heading: [v => typeof v === 'string' && v.trim() !== '' && [...v].length <= 120 && !CTRL_RE.test(v), '单行标题，不超过 120 字'],
};
const LOCATOR_FORMAT_OF = { revision: 'revision', line: 'line', date: 'date', path: 'path', url: 'url', jsonPath: 'jsonPath', heading: 'heading' };
// 一个定位值是否合格；返回格式说明（不合格时）或 null。
export function locatorValueError(key, value) {
  const [ok, desc] = LOCATOR_FORMATS[LOCATOR_FORMAT_OF[key] || 'id'];
  return ok(value) ? null : desc;
}
// 给智能体的视图里不出现的定位键：天然是文字的标题。
export const LOCATOR_AGENT_HIDDEN = ['heading'];

export function typeOf(name) {
  const t = PM_TYPES[name];
  if (!t) throw Object.assign(new Error(`没有这类对象：${name}`), { status: 422 });
  return t;
}

// 一个值是否符合字段定义；返回错误说明或 null。
export function fieldError(type, field, value) {
  const f = typeOf(type).fields[field];
  if (!f) return `${type} 没有字段 ${field}`;
  if (value === null) return null;
  if (f.type === 'enum' && !f.values.includes(value)) return `${type}.${field} 只能取：${f.values.join(' / ')}`;
  if (f.type === 'date' && !(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value))) return `${type}.${field} 须为 YYYY-MM-DD`;
  if (f.type === 'int' && !Number.isInteger(value)) return `${type}.${field} 须为整数`;
  if ((f.type === 'text' || f.type === 'ref') && typeof value !== 'string') return `${type}.${field} 须为字符串`;
  return null;
}

// §6.5 字段级提交白名单：智能体能不能提交这个值。返回 { ok } 或 { ok:false, reason, suggest }（suggest=true 表示可以改交「建议」）。
// external：这个对象的这个字段登记了外部权威来源（如侧边栏飞书功能清单）；由服务层按 pm_external_fields 判断后传入。
export function agentMay(type, field, value, { external = false } = {}) {
  const f = typeOf(type).fields[field];
  if (!f || f.who === 'system') return { ok: false, reason: `${type}.${field} 不接受提交` };
  if (external) return { ok: false, reason: `${type}.${field} 以外部来源为准，只能附证据，不能提交新值` };
  if (f.who === 'owner' || f.ownerValues?.includes(value)) return { ok: false, suggest: true, reason: `${type}.${field}${f.who === 'owner' ? '' : ` 改为「${value}」`}只能由常浩本人定，可以提交建议` };
  return { ok: true };
}
