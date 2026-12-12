// #128 首页待办先给旧结果、后台刷新：时间线与项目推进单次调用传 stale 时不等飞书；其他调用方行为不变。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, saveSetting } from '../server/db.mjs';
import { createConfiguredReader } from '../server/projects.mjs';
import { fingerprint } from '../server/local-records.mjs';
import { TIMELINE_SOURCE, REGION_SHEETS, createTimelineReader } from '../server/timeline.mjs';
import { createTodoReader } from '../server/home-todo.mjs';
import { saveSnapshot } from '../server/v3-common.mjs';

const turn = () => new Promise(resolve => setImmediate(resolve));
function database(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'home-todo-stale-')), db = openDb(dir);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); }); return db;
}
const gate = () => { let open; const promise = new Promise(resolve => { open = resolve; }); return { promise, open }; };

test('单次 stale：服务重启后先回存下的快照，后台读一次；不传 stale 的调用照旧按过期现读', async t => {
  const db = database(t); let at = 10_000, calls = 0, value = 'new', hold = null;
  saveSnapshot(db, 'proj', { identity: fingerprint({ url: 'same' }), value: 'saved' }, new Date(1_000).toISOString());
  const read = createConfiguredReader(db, 'proj', () => ({ url: 'same' }), async () => { calls++; if (hold) await hold.promise; return value; }, { now: () => at, ttl: 100 });
  hold = gate();
  assert.equal(await read({ stale: true }), 'saved');
  assert.equal(calls, 1);
  assert.deepEqual(read.state(), { refreshing: true, fetchedAt: new Date(1_000).toISOString(), error: null });
  assert.equal(await read({ stale: true }), 'saved', '后台读取进行中，不重复发起');
  assert.equal(calls, 1);
  hold.open(); await turn();
  assert.equal(read.state().refreshing, false);
  assert.equal(await read({ stale: true }), 'new');
  assert.equal(calls, 1, '未过期不再读');
  at += 101; value = 'newer';
  assert.equal(await read(), 'newer', '不传 stale：过期就现读并等结果');
  assert.equal(calls, 2);
});

test('单次 stale：没有任何旧结果时现读；来源换了不借用另一来源的快照', async t => {
  const db = database(t); let source = 'a', calls = 0;
  saveSnapshot(db, 'proj2', { identity: fingerprint({ source: 'a' }), value: 'from-a' }, new Date(0).toISOString());
  const read = createConfiguredReader(db, 'proj2', () => ({ source }), async cfg => { calls++; return `live-${cfg.source}`; }, { now: () => 5_000, ttl: 100 });
  source = 'b';
  assert.equal(await read({ stale: true }), 'live-b');
  assert.equal(calls, 1);
});

const sheets = REGION_SHEETS.map((name, index) => ({ name, cols: ['A', 'B'], rows: index === 0 ? [{ row: 1, values: ['美西', 'Final时间'] }, { row: 2, values: ['UW', '11.7-11.21'] }] : [] }));

test('时间线 stale：重启后先回快照、后台刷新；失败后同一过期周期不再试；不传 stale 照旧', async t => {
  const db = database(t); let at = Date.parse('2026-12-12T12:00:00+08:00'), calls = 0, fail = false, hold = null;
  saveSetting(db, 'timeline_source', JSON.stringify(TIMELINE_SOURCE));
  const first = createTimelineReader(db, { now: () => at, readSheets: async () => sheets });
  const saved = await first();
  // 模拟服务重启：新读取器只有库里的快照
  at += 3_600_000;
  const reader = createTimelineReader(db, { now: () => at, readSheets: async () => { calls++; if (hold) await hold.promise; if (fail) throw Object.assign(new Error('飞书不通'), { status: 502 }); return sheets; } });
  hold = gate();
  const stale = await reader({ stale: true });
  assert.deepEqual(stale, saved);
  assert.equal(calls, 1);
  assert.equal(reader.state().refreshing, true);
  hold.open(); hold = null; await turn(); await turn();
  assert.equal(reader.state().refreshing, false);
  assert.equal(reader.state().fetchedAt, new Date(at).toISOString());
  // 过期后后台失败：旧快照照给，同一周期里不连着重试
  at += 600_001; fail = true;
  assert.ok(await reader({ stale: true }));
  await turn(); await turn();
  assert.equal(calls, 2);
  assert.ok(await reader({ stale: true }), '失败后仍回库里的快照');
  await turn();
  assert.equal(calls, 2, '同一过期周期不再试');
  // 不传 stale：过期现读，失败照旧抛错
  await assert.rejects(reader(), /飞书不通/);
  assert.equal(calls, 3);
  fail = false;
  assert.ok((await reader({ refresh: true })).agenda);
});

test('首页待办：传 stale 给两个来源，返回 items / refreshing / 较旧的读取时间；refresh 两个都现读', async t => {
  const db = database(t), seen = [];
  const timeline = async opts => { seen.push(['timeline', opts]); return { anomalies: [] }; };
  timeline.state = () => ({ refreshing: false, fetchedAt: '2026-12-12T02:00:00.000Z' });
  const projects = { list: async opts => { seen.push(['projects', opts]); return []; }, state: () => ({ refreshing: true, fetchedAt: '2026-12-11T10:00:00.000Z' }) };
  const read = createTodoReader(db, { timeline, projects, now: () => Date.parse('2026-12-12T12:00:00+08:00') });
  assert.deepEqual(await read(), { items: [], refreshing: true, fetchedAt: '2026-12-11T10:00:00.000Z', refreshError: null });
  assert.deepEqual(seen, [['timeline', { stale: true }], ['projects', { stale: true }]]);
  seen.length = 0;
  await read({ refresh: true });
  assert.deepEqual(seen, [['timeline', { refresh: true }], ['projects', { refresh: true }]]);
});

// ---- #128 审查第 1 轮返修 ----

test('NMH128-P2-01：快照在过期时间内，先 stale 读过，不传 stale 的调用仍现读（快照不进共享缓存）', async t => {
  const db = database(t); let calls = 0;
  saveSnapshot(db, 'proj3', { identity: fingerprint({ url: 'same' }), value: 'saved' }, new Date(9_950).toISOString());
  const read = createConfiguredReader(db, 'proj3', () => ({ url: 'same' }), async () => { calls++; return 'live'; }, { now: () => 10_000, ttl: 100 });
  assert.equal(await read({ stale: true }), 'saved');
  assert.equal(calls, 0, '快照未过期，不后台读');
  assert.equal(await read(), 'live', '不传 stale：内存里没有现读结果，照旧现读');
  assert.equal(calls, 1);
});

test('NMH128-P1-01：项目推进后台刷新失败时记下原因、旧结果照给；成功后清掉', async t => {
  const db = database(t); let at = 10_000, fail = true;
  saveSnapshot(db, 'proj4', { identity: fingerprint({ url: 'same' }), value: 'saved' }, new Date(1_000).toISOString());
  const read = createConfiguredReader(db, 'proj4', () => ({ url: 'same' }), async () => { if (fail) throw new Error('飞书不通'); return 'new'; }, { now: () => at, ttl: 100 });
  assert.equal(await read({ stale: true }), 'saved');
  await turn();
  assert.deepEqual(read.state(), { refreshing: false, fetchedAt: new Date(1_000).toISOString(), error: '飞书不通' });
  assert.equal(await read({ stale: true }), 'saved', '失败后再打开仍给上次成功的结果');
  at += 60_001; fail = false;
  assert.equal(await read({ stale: true }), 'saved');
  await turn();
  assert.equal(read.state().error, null);
  assert.equal(await read({ stale: true }), 'new');
});

test('NMH128-P2-02：A 来源读取中切到 B，A 失败不清 B 的快照、不把 A 的状态报给 B，B 自己能刷新', async t => {
  const db = database(t); let at = Date.parse('2026-12-12T12:00:00+08:00');
  const A = JSON.stringify({ ...TIMELINE_SOURCE, token: 'SourceA' }), B = JSON.stringify({ ...TIMELINE_SOURCE, token: 'SourceB' });
  saveSetting(db, 'timeline_source', A);
  await createTimelineReader(db, { now: () => at, readSheets: async () => sheets })();
  const holdA = gate(), holdB = gate(), calls = [];
  const reader = createTimelineReader(db, { now: () => at, readSheets: async ({ source }) => {
    calls.push(source.token);
    if (source.token === 'SourceA') { await holdA.promise; throw Object.assign(new Error('A 读取失败'), { status: 502 }); }
    await holdB.promise; return sheets;
  } });
  at += 3_600_000;
  assert.ok(await reader({ stale: true }), 'A：先回快照');
  assert.deepEqual(calls, ['SourceA']);
  const bValue = { marker: 'B', agenda: [] }, bAt = at - 60_000 * 20;
  saveSnapshot(db, 'timeline', { identity: B, value: bValue }, new Date(bAt).toISOString());
  saveSetting(db, 'timeline_source', B);
  assert.deepEqual(await reader({ stale: true }), bValue, 'B：回 B 的快照');
  assert.deepEqual(calls, ['SourceA', 'SourceB'], 'B 不加入 A 的读取，自己发起');
  assert.equal(reader.state().refreshing, true);
  holdA.open(); await turn(); await turn();
  assert.deepEqual(reader.state(), { refreshing: true, fetchedAt: new Date(bAt).toISOString(), error: null }, 'A 的失败不算到 B 头上');
  assert.deepEqual(await reader({ stale: true }), bValue, 'B 的快照还在');
  holdB.open(); await turn(); await turn();
  assert.equal(reader.state().refreshing, false);
  assert.equal(reader.state().fetchedAt, new Date(at).toISOString());
  assert.deepEqual(calls, ['SourceA', 'SourceB']);
});

test('NMH128-P1-01：时间线后台刷新失败时记下原因，成功后清掉；首页待办把原因带出去', async t => {
  const db = database(t); let at = Date.parse('2026-12-12T12:00:00+08:00'), fail = false;
  saveSetting(db, 'timeline_source', JSON.stringify(TIMELINE_SOURCE));
  const reader = createTimelineReader(db, { now: () => at, readSheets: async () => { if (fail) throw Object.assign(new Error('飞书不通'), { status: 502 }); return sheets; } });
  await reader();
  at += 600_001; fail = true;
  await reader({ stale: true }); await turn(); await turn();
  assert.equal(reader.state().error, '飞书不通');
  const todo = createTodoReader(db, { timeline: Object.assign(async opts => reader(opts), { state: reader.state }), projects: { list: async () => [], state: () => ({ refreshing: false, fetchedAt: null, error: null }) } });
  const body = await todo();
  assert.equal(body.refreshError, '时间线：飞书不通');
  assert.equal(body.refreshing, false);
  at += 600_001; fail = false;
  await reader({ stale: true }); await turn(); await turn();
  assert.equal(reader.state().error, null);
  assert.equal((await todo()).refreshError, null);
});

test('NMH128-P1-02 / P2-02：A、B 同时在读，B 先失败、A 后失败，当前来源 B 的失败原因不被盖掉；切回 A 不重复发起 A 的读取', async t => {
  const db = database(t); let at = Date.parse('2026-12-12T12:00:00+08:00');
  const A = JSON.stringify({ ...TIMELINE_SOURCE, token: 'SourceA' }), B = JSON.stringify({ ...TIMELINE_SOURCE, token: 'SourceB' });
  saveSetting(db, 'timeline_source', A);
  await createTimelineReader(db, { now: () => at, readSheets: async () => sheets })();
  const holdA = gate(), holdB = gate(), calls = [];
  const reader = createTimelineReader(db, { now: () => at, readSheets: async ({ source }) => {
    calls.push(source.token);
    await (source.token === 'SourceA' ? holdA : holdB).promise;
    throw Object.assign(new Error(`${source.token} 读取失败`), { status: 502 });
  } });
  at += 3_600_000;
  await reader({ stale: true }); // A 后台读取开始
  saveSnapshot(db, 'timeline', { identity: B, value: { marker: 'B', agenda: [], anomalies: [] } }, new Date(at - 1_200_000).toISOString());
  saveSetting(db, 'timeline_source', B);
  await reader({ stale: true }); // B 后台读取开始
  assert.deepEqual(calls, ['SourceA', 'SourceB']);
  holdB.open(); await turn(); await turn();
  // B 已结束、A 还在读：切回 A 不应再发起一次 A
  saveSetting(db, 'timeline_source', A);
  assert.equal(reader.state().refreshing, true, 'A 仍在读');
  const joined = reader(); // 不传 stale：加入 A 进行中的读取
  joined.catch(() => {});
  assert.deepEqual(calls, ['SourceA', 'SourceB'], 'A 不重复读取');
  saveSetting(db, 'timeline_source', B);
  holdA.open(); await assert.rejects(joined, /SourceA 读取失败/); await turn();
  assert.equal(reader.state().error, 'SourceB 读取失败', 'A 后失败不盖掉 B 的失败原因');
  assert.equal(reader.state().refreshing, false);
  const todo = createTodoReader(db, { timeline: Object.assign(async opts => reader(opts), { state: reader.state }), projects: { list: async () => [], state: () => ({ refreshing: false, fetchedAt: null, error: null }) } });
  assert.equal((await todo()).refreshError, '时间线：SourceB 读取失败');
  saveSetting(db, 'timeline_source', A);
  assert.equal(reader.state().error, 'SourceA 读取失败');
});

test('NMH128-P1-03 / P2-04：项目推进 A、B 来源各记失败和进行中读取，B 先结束不清 A，切回 A 不重复读，B 的失败原因不被 A 盖掉', async t => {
  const db = database(t); let source = 'A', at = 10_000;
  const holds = { A: gate(), B: gate() }, calls = [];
  for (const s of ['A', 'B']) saveSnapshot(db, 'proj5', { identity: fingerprint({ source: s }), value: `saved-${s}` }, new Date(1_000).toISOString());
  const read = createConfiguredReader(db, 'proj5', () => ({ source }), async cfg => { calls.push(cfg.source); await holds[cfg.source].promise; throw new Error(`${cfg.source} 读取失败`); }, { now: () => at, ttl: 100 });
  // 快照表每种只存一份：最后存的是 B；A 来源先现读起一个进行中的读取
  const joinedA = read(); joinedA.catch(() => {});
  assert.deepEqual(calls, ['A']);
  source = 'B';
  assert.equal(await read({ stale: true }), 'saved-B', 'B：回 B 的快照并后台读');
  assert.deepEqual(calls, ['A', 'B']);
  holds.B.open(); await turn(); await turn();
  assert.equal(read.state().error, 'B 读取失败');
  source = 'A';
  assert.equal(read.state().refreshing, true, 'B 结束不清 A 的进行中读取');
  const again = read(); again.catch(() => {});
  assert.deepEqual(calls, ['A', 'B'], '切回 A 加入原来的读取，不重复读');
  holds.A.open();
  await assert.rejects(joinedA, /A 读取失败/); await assert.rejects(again, /A 读取失败/); await turn();
  assert.equal(read.state().error, 'A 读取失败');
  source = 'B';
  assert.equal(read.state().error, 'B 读取失败', 'A 后失败不盖掉 B 的失败原因');
  assert.equal(read.state().refreshing, false);
  const todo = createTodoReader(db, { timeline: Object.assign(async () => ({ anomalies: [] }), { state: () => ({ refreshing: false, fetchedAt: null, error: null }) }), projects: { list: async opts => read(opts), state: () => read.state() } });
  assert.equal((await todo()).refreshError, '项目推进：B 读取失败');
});
