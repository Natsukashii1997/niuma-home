import { useCallback, useEffect, useRef, useState } from "react";

// 读取接口。返回的 reload() 用于报错后「重新读取」。
// 后端给演示口径的数据时（价格、营收：数据里 origin 为 "demo"，并带响应头 x-workdesk-data-origin: demo），照常显示，
// 同时标 isSample，页面据此显示「示例」，不当成真实业务数据。
// （早期「接口回 501 就显示前端自带示例」的机制已退役，2026-11-20 #73 删除；没实现的接口现在按普通读取失败显示。）
const isDemo = (body) => Boolean(body) && (body.origin === "demo" || (Array.isArray(body) && body.some((x) => x?.origin === "demo")));

// 读取共享（2026-10-23 审核第 4 条）：同一路径常被一个页面里的多个组件同时读（首页横条和卡片都读 codex-reset，月度促销页三处读 /api/plans）。
// 进行中的请求共用一个 fetch；完成的结果 3 秒内复用；reload() 强制重读；apiSend 发出的任何写请求都让缓存失效，避免写后读到旧值。
const RECENT_MS = 3000;

// 页面打开计数（#128）：读接口时带上当前页面（路由前两段里的英文段，如 home、marketing/prices；编号、月份等不带），
// 服务端据此按页面记打开时间（server/page-views.mjs）。页面在后台时不带，避免轮询把没在看的页面也算进去。
export function pageHeader() {
  if (typeof location === "undefined" || (typeof document !== "undefined" && document.visibilityState === "hidden")) return {};
  const parts = location.hash.replace(/^#\/?/, "").split(/[/?]/).filter(Boolean);
  const page = [];
  for (const part of parts.slice(0, 2)) { if (!/^[a-z][a-z-]{0,31}$/.test(part)) break; page.push(part); }
  return { "x-niuma-page": page.join("/") || "home" };
}
// 没有页面信息（后台标签、测试环境）时和原来一样只传路径。
const readFetch = (path) => { const headers = pageHeader(); return Object.keys(headers).length ? fetch(path, { headers }) : fetch(path); };
const inflight = new Map(), recent = new Map();
export function invalidateReads() { recent.clear(); }
export function readShared(path, force = false) {
  if (!force) {
    const hit = recent.get(path);
    if (hit && Date.now() - hit.at < RECENT_MS) return hit.promise;
    if (inflight.has(path)) return inflight.get(path);
  }
  const promise = readFetch(path).then(async (r) => ({ ok: r.ok, status: r.status, demo: r.headers.get("x-workdesk-data-origin") === "demo", body: await r.json().catch(() => null) }));
  inflight.set(path, promise);
  promise.then(() => recent.set(path, { at: Date.now(), promise }), () => {}).finally(() => { if (inflight.get(path) === promise) inflight.delete(path); });
  return promise;
}

export function useApi(path) {
  const [state, setState] = useState({ loading: true });
  const [tick, setTick] = useState(0);
  const force = useRef(false);
  const reload = useCallback(() => { force.current = true; setTick((t) => t + 1); }, []);
  useEffect(() => {
    if (!path) return;
    let alive = true;
    const forced = force.current;
    force.current = false;
    setState({ loading: true });
    readShared(path, forced)
      .then((r) => {
        if (!alive) return;
        const { body } = r;
        const demo = r.demo || isDemo(body);
        if ((r.ok || r.status === 501) && demo && body) setState({ data: body, isSample: true, task: (!Array.isArray(body) && body.task) || "演示数据" });
        else if (!r.ok) setState({ error: body?.error || `读取失败（${r.status}）`, status: r.status, code: body?.code });
        else setState({ data: body });
      })
      .catch((e) => alive && setState({ error: e.message }));
    return () => {
      alive = false;
    };
  }, [path, tick]);
  return { ...state, reload };
}

// 写请求。失败时抛出的错误带 status、code、receipt（后端的收据），由写操作流程判断是「预览失效」还是「结果不明」。
// 网络中断（fetch 本身失败）没有 status：请求可能已经到达后端，一律按结果不明处理。
export async function apiSend(method, path, body, options = {}) {
  let r;
  try {
    r = await fetch(path, {
      method,
      headers: { "content-type": "application/json", ...options.headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } finally { if (method !== "GET") invalidateReads(); } // 写过就不复用旧读取结果
  const data = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(data?.error || `请求失败（${r.status}）`), { status: r.status, code: data?.code, receipt: data?.receipt, body: data });
  return data;
}

// 回读用：和 useApi 同一口径；其他失败照常抛错。
export async function apiRead(path) {
  const r = await readFetch(path);
  const body = await r.json().catch(() => null);
  if (r.ok || (r.status === 501 && r.headers.get("x-workdesk-data-origin") === "demo" && body)) return body;
  throw Object.assign(new Error(body?.error || `读取失败（${r.status}）`), { status: r.status, code: body?.code });
}

// 先展示完整快照，后台读取结束后回读；失败保留内容，停止轮询并显示原因。
export function useFreshApi(path, { refreshPath = `${path}?refresh=1`, refreshMethod = 'GET' } = {}) {
  const [state, setState] = useState({ loading: true });
  const [request, setRequest] = useState({ tick: 0, force: false });
  const reload = useCallback(() => setRequest(r => ({ tick: r.tick + 1, force: true })), []);
  useEffect(() => {
    if (!path) return undefined; // 不传路径就不读（状态栏只在用户页读待办）
    let active = true, timer;
    setState(s => ({ ...s, loading: !s.data, busy: true, error: undefined }));
    async function read(force) {
      try {
        const data = force ? await apiSend(refreshMethod, refreshPath) : await apiRead(path);
        if (!active) return;
        setState({ data, busy: !!data.refreshing });
        if (data.refreshing) timer = setTimeout(() => read(false), 1500);
      } catch (error) {
        if (active) setState(s => ({ ...s, loading: false, busy: false, error: error.message }));
      }
    }
    read(request.force);
    return () => { active = false; clearTimeout(timer); };
  }, [path, refreshPath, refreshMethod, request]);
  return { ...state, reload };
}
