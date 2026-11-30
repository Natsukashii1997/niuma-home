// 项目状态中心的页面接口（规划 docs/项目板块重构-行动规划-2026-11-29.md v13 §6.5，#105）。
// 只给本机页面用（同源由 index.mjs 的 checkOrigin 统一把关）；智能体走 workdesk MCP（#106），那里没有确认、拒绝、核实、裁定。
// 确认人由服务端定为常浩本人，不读请求里的 by（#109 审查 SCOPE-01）。
import { route, readBody, respond } from '../http.mjs';

const OWNER = '常浩';

export function pmRoutes(pm) {
  return [
    route('GET', '/api/v3/pm/projects', respond(() => pm.projects())),
    route('GET', '/api/v3/pm/projects/:id', respond((req, { params }) => pm.project(params.id))),
    route('GET', '/api/v3/pm/projects/:id/events', respond((req, { params, url }) => {
      const targetType = url.searchParams.get('targetType'), targetId = url.searchParams.get('targetId');
      return pm.events(params.id, targetType && targetId ? { targetType, targetId } : {});
    })),
    route('GET', '/api/v3/pm/projects/:id/submissions', respond((req, { params, url }) => pm.submissions(params.id, { state: url.searchParams.get('state') || undefined }))),
    route('GET', '/api/v3/pm/objects/:type/:id', respond((req, { params }) => pm.object(params.type, params.id))),
    route('GET', '/api/v3/pm/metrics/:id/versions', respond((req, { params }) => pm.metricVersions(params.id))),
    // 预览 → 确认：预览列出每项现在的值、要改成的值、证据出处和它证明的值、提示、父级跟随的叶子；确认逐项一个事务。
    route('GET', '/api/v3/pm/submissions/:id/preview', respond((req, { params }) => pm.preview(params.id))),
    route('POST', '/api/v3/pm/submissions/:id/confirm', respond(async (req, { params }) => {
      const { only, follow } = await readBody(req);
      return pm.confirm(params.id, { by: OWNER, only, follow });
    })),
    route('POST', '/api/v3/pm/submissions/:id/reject', respond(async (req, { params }) => pm.reject(params.id, { only: (await readBody(req)).only }))),
    // 常浩在页面核实一条证据（升为「已确认」），或处理外部权威字段的冲突。
    route('POST', '/api/v3/pm/evidence/:id/verify', respond((req, { params }) => ({ eventId: pm.verifyEvidence(params.id, { by: OWNER }) }))),
    route('POST', '/api/v3/pm/conflicts/settle', respond(async req => {
      const { type, id, field, externalIsRight, value, reason } = await readBody(req);
      return { eventId: pm.settleConflict(type, id, field, { externalIsRight: externalIsRight === true, value, reason, by: OWNER }) };
    })),
  ];
}
