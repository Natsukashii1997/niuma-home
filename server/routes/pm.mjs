import { route, readBody, respond, failure } from '../http.mjs';
import { randomBytes } from 'node:crypto';
import { OWNER } from '../pm-model.mjs';
import path from 'node:path';
import { dataDir } from '../db.mjs';
import { importSummary, confirmImport } from '../pm-import.mjs';

// 项目状态中心的页面接口（#105，规划 docs/项目板块重构-行动规划-2026-11-29.md §6.4、§6.5）。只给 #/pm 页面用，同源调用；
// 智能体只走 workdesk MCP（routes/agent.mjs），不调这里。写操作只有「预览 → 确认」：
// - 智能体的提交：看预览 → 确认 / 拒绝（可只选其中几项）；
// - 常浩在页面上直接改：先 changes/preview 生成一份页面提交当预览，再用同一个确认接口；
// - 处理冲突、核实证据、更正事件：actions/:kind/preview 给 token，confirm 带回 token。
// 确认人一律由服务端记为常浩，请求里写的 by 不认（#109 审查 NMP109-SCOPE-01）。
const body = async req => { const b = await readBody(req); if (!b || typeof b !== 'object' || Array.isArray(b)) throw failure(400, '请求内容要是 JSON 对象'); return b; };
// 门 B 入库读的迁移预览文件：正式环境放在 <数据目录>/pm-import/迁移预览.json（由 scripts/pm-migration-preview.mjs 生成后拷进去）。
export const PM_IMPORT_FILE = () => path.join(dataDir, 'pm-import', '迁移预览.json');
export function pmRoutes({ pm }, { importFile = PM_IMPORT_FILE() } = {}) {
  return [
    // 门 B：迁移入库。先看预览（各项目要建多少、冲突、建不成的条目），确认时带回预览的指纹 token。
    route('GET', '/api/v3/pm/import', respond(() => importSummary(pm, importFile))),
    route('POST', '/api/v3/pm/import/confirm', respond(async req => ({ results: confirmImport(pm, importFile, { token: (await body(req)).token }) }))),
    route('GET', '/api/v3/pm/projects', respond(() => pm.projects())),
    route('GET', '/api/v3/pm/projects/:id', respond((req, { params }) => pm.project(params.id))),
    route('GET', '/api/v3/pm/projects/:id/events', respond((req, { params, url }) => {
      pm.project(params.id);
      const targetType = url.searchParams.get('targetType'), targetId = url.searchParams.get('targetId');
      if (!targetType !== !targetId) throw failure(400, 'targetType 与 targetId 要一起给');
      return pm.events(params.id, targetType ? { targetType, targetId } : {});
    })),
    route('GET', '/api/v3/pm/evidence', respond((req, { url }) => {
      const targetType = url.searchParams.get('targetType'), targetId = url.searchParams.get('targetId');
      if (!targetType || !targetId) throw failure(400, '要给 targetType 与 targetId');
      return pm.evidenceOf(targetType, targetId);
    })),
    route('GET', '/api/v3/pm/projects/:id/submissions', respond((req, { params, url }) => { pm.project(params.id); return pm.submissions(params.id, { state: url.searchParams.get('state') || undefined }); })),
    route('GET', '/api/v3/pm/metrics/:id/versions', respond((req, { params }) => { if (!pm.get('metric', params.id)) throw failure(404, '没有这个指标'); return pm.metricVersions(params.id); })),
    route('GET', '/api/v3/pm/submissions/:id', respond((req, { params }) => pm.preview(params.id))),
    route('POST', '/api/v3/pm/projects/:id/changes/preview', respond(async (req, { params }) => {
      const b = await body(req);
      const sub = pm.submitOwner({ projectId: params.id, items: b.items, note: b.note, idempotencyKey: b.idempotencyKey ?? `page-${randomBytes(8).toString('hex')}` });
      return pm.preview(sub.id);
    })),
    route('POST', '/api/v3/pm/submissions/:id/confirm', respond(async (req, { params }) => {
      const { submission, results } = pm.confirm(params.id, { by: OWNER, only: (await body(req)).only });
      return { submission: pm.preview(submission.id), results };
    })),
    route('POST', '/api/v3/pm/submissions/:id/reject', respond(async (req, { params }) => pm.preview(pm.reject(params.id, { only: (await body(req)).only }).id))),
    route('POST', '/api/v3/pm/actions/:kind/preview', respond(async (req, { params }) => pm.previewAction(params.kind, await body(req)))),
    route('POST', '/api/v3/pm/actions/:kind/confirm', respond(async (req, { params }) => pm.confirmAction(params.kind, await body(req)))),
  ];
}
