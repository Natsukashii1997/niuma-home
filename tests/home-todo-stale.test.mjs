// #128 首页待办先给旧结果、后台刷新：时间线与项目推进单次调用传 stale 时不等飞书；其他调用方行为不变。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, saveSetting } from '../server/db.mjs';
import { createConfiguredReader } from '../server/projects.mjs';
import { fingerprint } from '../server/local-records.mjs';
import { TIMELINE_SOURCE, REGION_SHEETS, createTimelineReader, mapLimit } from '../server/timeline.mjs';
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
  assert.deepEqual(read.state(), { refreshing: true, fetchedAt: new Date(1_000).toISOString() });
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

test('时间线表并发读：最多同时 limit 个，结果按原顺序；一个失败整体失败', async () => {
  let running = 0, peak = 0;
  const out = await mapLimit([5, 1, 4, 2, 3, 0], 2, async n => { running++; peak = Math.max(peak, running); await new Promise(r => setTimeout(r, n)); running--; return n * 10; });
  assert.deepEqual(out, [50, 10, 40, 20, 30, 0]);
  assert.equal(peak, 2);
  let started = 0;
  await assert.rejects(mapLimit([1, 2, 3, 4, 5], 2, async n => { started++; if (n === 1) throw new Error('坏表'); await new Promise(r => setTimeout(r, 5)); return n; }), /坏表/);
  assert.ok(started < 5, '失败后不再发新的读取');
});

test('首页待办：传 stale 给两个来源，返回 items / refreshing / 较旧的读取时间；refresh 两个都现读', async t => {
  const db = database(t), seen = [];
  const timeline = async opts => { seen.push(['timeline', opts]); return { anomalies: [] }; };
  timeline.state = () => ({ refreshing: false, fetchedAt: '2026-12-12T02:00:00.000Z' });
  const projects = { list: async opts => { seen.push(['projects', opts]); return []; }, state: () => ({ refreshing: true, fetchedAt: '2026-12-11T10:00:00.000Z' }) };
  const read = createTodoReader(db, { timeline, projects, now: () => Date.parse('2026-12-12T12:00:00+08:00') });
  assert.deepEqual(await read(), { items: [], refreshing: true, fetchedAt: '2026-12-11T10:00:00.000Z' });
  assert.deepEqual(seen, [['timeline', { stale: true }], ['projects', { stale: true }]]);
  seen.length = 0;
  await read({ refresh: true });
  assert.deepEqual(seen, [['timeline', { refresh: true }], ['projects', { refresh: true }]]);
});
