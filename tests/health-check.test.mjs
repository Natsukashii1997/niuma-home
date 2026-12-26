import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { VOICE_SCHEMA } from '../server/db.mjs';

const ymd = (daysAgo, sep = '-') => {
  const d = new Date(Date.now() + 8 * 60 * 60 * 1000); d.setUTCHours(12, 0, 0, 0); d.setUTCDate(d.getUTCDate() - daysAgo);
  return [d.getUTCFullYear(), String(d.getUTCMonth() + 1).padStart(2, '0'), String(d.getUTCDate()).padStart(2, '0')].join(sep);
};
// 巡检脚本读 launchd 配置用 /usr/libexec/PlistBuddy、算昨天用 BSD 的 date -v，只在 macOS 上能跑；CI 是 Linux，跳过。
const macOnly = { skip: process.platform !== 'darwin' && '依赖 macOS 的 PlistBuddy 和 BSD date' };
const monthLog = daysAgo => `${ymd(daysAgo).slice(0, 7)}.log`;

// 在临时 HOME / base 里跑真实的 health-check.sh；只把外部边界换成桩：
// verify-release.sh、sqlite3、df、osascript。不碰真实服务、数据库，也不弹通知。
function scenario(t, { verifyExit, verifyOut, sqlite, freeKb, backupFail = false, failVoiceQuery = false, logLines = [], dailyBackups = 0, launchdLines = 0, voiceAuto = '', voiceWeekly = '', voiceMonthly = '', voiceGaps = '0|', voiceStuck = '0', monthlyEligible = '0', weekEligible = monthlyEligible }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-health-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (file, text, mode = 0o644) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text, { mode }); };
  put('repo/scripts/health-check.sh', fs.readFileSync(new URL('../scripts/health-check.sh', import.meta.url)));
  put('repo/scripts/verify-release.sh', `printf '%s\\n' "${verifyOut}"\nexit ${verifyExit}\n`);
  // .backup 真的落一个文件（或按需失败）；其余查询返回固定文本
  put('bin/sqlite3', `#!/bin/sh\ncase "$*" in *internal_voice_auto*) printf '%s' "${voiceAuto}";; *HC_LABEL_上一周成功记录*) ${failVoiceQuery ? 'echo "sqlite error" >&2; exit 1' : `printf "%s" "${voiceWeekly}"`};; *HC_LABEL_上一周检查日期*) printf '%s' "${weekEligible}";; *HC_LABEL_上月成功记录*) printf '%s' "${voiceMonthly}";; *HC_LABEL_上月检查日期*) printf '%s' "${monthlyEligible}";; *HC_LABEL_历史窗口数量*) printf '%s' "${voiceGaps.split('|')[0]}";; *HC_LABEL_历史窗口列表*) printf '%s' "${voiceGaps.split('|').slice(1).join('|')}";; *HC_LABEL_卡住运行数量*) printf '%s' "${voiceStuck}";; *".backup "*) f=$(printf '%s' "$*" | sed "s/.*\\.backup '\\(.*\\)'.*/\\1/"); ${backupFail ? 'echo "Error: unable to open database file"; exit 1' : 'printf "db" > "$f"'};; *) printf '%s\\n' "${sqlite}";; esac\n`, 0o755);
  put('bin/df', `#!/bin/sh\nprintf 'Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/x 1 1 ${freeKb} 1%% /\\n'\n`, 0o755);
  put('bin/osascript', `#!/bin/sh\ncat > /dev/null\nprintf '%s\\n' "$@" >> "${path.join(root, 'notify.txt')}"\n`, 0o755);
  put('data/work-desk.db', 'db');
  put('home/Library/LaunchAgents/cn.niuma-home.server.plist', `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>EnvironmentVariables</key><dict><key>WORKDESK_DATA_DIR</key><string>${path.join(root, 'data')}</string></dict></dict></plist>\n`);
  put('base/backups/work-desk-20261001-120000-before-nm-20261001-120000-c118a0b.db', '');
  for (let i = 1; i <= dailyBackups; i++) put(`base/backups/work-desk-${ymd(i, '')}-daily.db`, '');
  for (const [daysAgo, text] of logLines) fs.appendFileSync((fs.mkdirSync(path.join(root, 'base/evidence/health'), { recursive: true }), path.join(root, 'base/evidence/health', monthLog(daysAgo))), `${ymd(daysAgo)} 08:30  ${text}\n`);
  if (launchdLines) put('base/evidence/health/launchd.log', Array.from({ length: launchdLines }, (_, i) => `第 ${i + 1} 行`).join('\n') + '\n');
  const result = spawnSync('/bin/bash', [path.join(root, 'repo/scripts/health-check.sh')], {
    encoding: 'utf8', env: { ...process.env, HOME: path.join(root, 'home'), NIUMA_BASE: path.join(root, 'base'), NIUMA_LABEL: 'cn.niuma-home.server', PATH: `${path.join(root, 'bin')}:${process.env.PATH}` },
  });
  const read = file => fs.existsSync(path.join(root, file)) ? fs.readFileSync(path.join(root, file), 'utf8') : '';
  const backups = fs.readdirSync(path.join(root, 'base/backups')).sort();
  const dailyFile = fs.readdirSync(path.join(root, 'base/backups')).find(f => f === `work-desk-${ymd(0, '')}-daily.db`);
  return { ...result, root, backups, backupDirMode: fs.statSync(path.join(root, 'base/backups')).mode & 0o777, dailyMode: dailyFile ? fs.statSync(path.join(root, 'base/backups', dailyFile)).mode & 0o777 : null, log: read(`base/evidence/health/${monthLog(0)}`), launchd: read('base/evidence/health/launchd.log'), notify: read('notify.txt') };
}

test('巡检全部通过：做今日备份并只留 7 份、裁剪 launchd.log，退出码 0，日志记「通过」，不弹通知', macOnly, t => {
  const r = scenario(t, { verifyExit: 0, verifyOut: '✓ launchd 指向 nm-x', sqlite: 'ok', freeKb: 10 * 1024 * 1024, logLines: [[1, '通过']], dailyBackups: 9, launchdLines: 600 });
  t.diagnostic(r.stdout + r.stderr);
  assert.equal(r.status, 0);
  assert.equal(r.backupDirMode, 0o700);
  assert.equal(r.dailyMode, 0o600);
  assert.match(r.stdout, /✓ 每日备份 work-desk-\d{8}-daily\.db 回读 ok/);
  assert.match(r.stdout, /✓ 昨天（\d{4}-\d{2}-\d{2}）有巡检记录/);
  const daily = r.backups.filter(f => f.endsWith('-daily.db'));
  assert.deepEqual(daily, [ymd(6, ''), ymd(5, ''), ymd(4, ''), ymd(3, ''), ymd(2, ''), ymd(1, ''), ymd(0, '')].sort().map(d => `work-desk-${d}-daily.db`), '最老的 3 份被清掉，发布前备份不动');
  assert.ok(r.backups.includes('work-desk-20261001-120000-before-nm-20261001-120000-c118a0b.db'));
  assert.equal(r.launchd.split('\n').filter(Boolean).length, 300);
  assert.match(r.log, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} {2}通过\n$/m);
  assert.equal(r.notify, '');
});

test('内部原声巡检补查月度拉取、历史缺口和卡住运行：各项分别报告', macOnly, t => {
  const base = { verifyExit: 0, verifyOut: '✓', sqlite: 'ok', freeKb: 10 * 1024 * 1024, voiceAuto: '1', voiceWeekly: '有', monthlyEligible: '1' };
  const good = scenario(t, { ...base, voiceMonthly: '2026-11-01 至 2026-11-30' });
  assert.match(good.stdout, /上个月月度拉取：2026-11-01 至 2026-11-30/);
  assert.match(good.stdout, /没有已记录的失败窗口/);
  assert.match(good.stdout, /没有卡住的运行/);
  const bad = scenario(t, { ...base, voiceMonthly: '', voiceGaps: '4|2026-10-01 至 2026-10-07（weekly）\n2026-09-01 至 2026-09-30（monthly）', voiceStuck: '2' });
  assert.match(bad.log, /上个月月度拉取还没完整成功/);
  assert.match(bad.log, /有 4 个已记录的周 \/ 月窗口跑过但没成功、也不在补拉中/);
  assert.match(bad.log, /超过 6 小时仍未结束/);
});

test('首次运行没有任何记录：不查昨天，照常通过', macOnly, t => {
  const r = scenario(t, { verifyExit: 0, verifyOut: '✓', sqlite: 'ok', freeKb: 10 * 1024 * 1024 });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /✓ 首次运行，不查昨天的记录/);
});

test('巡检有项不过：昨天缺记录、备份失败都算，退出码 1，日志逐条记下，弹一次通知写第一条', macOnly, t => {
  const r = scenario(t, { verifyExit: 1, verifyOut: '✗ 错误日志不为空（1 行）', sqlite: '*** in database main ***', freeKb: 1024 * 1024, backupFail: true, logLines: [[3, '通过']] });
  t.diagnostic(r.stdout + r.stderr);
  assert.equal(r.status, 1);
  assert.match(r.log, /未通过 5 项/);
  for (const line of ['错误日志不为空', '数据库完整性检查不过', '磁盘只剩 1 GB', '每日备份失败', '没有巡检记录，launchd 可能没跑']) assert.ok(r.log.includes(line), line);
  assert.deepEqual(r.notify.trim().split('\n').slice(1, 2), ['未通过 5 项：错误日志不为空（1 行）']);
});

test('内部原声上一周有 done 时每天都记成功一行；周、月未到检查日期时各记一行且不算失败', macOnly, t => {
  // 真实 sqlite3 那条用例周一、周二不断言成功一行（宽限期），这里用桩把检查日期固定下来，每天都跑（#122）。
  const base = { verifyExit: 0, verifyOut: '✓', sqlite: 'ok', freeKb: 10 * 1024 * 1024, voiceAuto: '1', voiceMonthly: '2026-11-01 至 2026-11-30', monthlyEligible: '1' };
  const pulled = scenario(t, { ...base, voiceWeekly: '2026-11-30 至 2026-12-06（done）' });
  assert.equal(pulled.status, 0, pulled.stdout);
  assert.match(pulled.stdout, /✓ 内部原声每周拉取：2026-11-30 至 2026-12-06（done）/);
  const weekGrace = scenario(t, { ...base, weekEligible: '0' });
  assert.equal(weekGrace.status, 0, weekGrace.stdout);
  assert.match(weekGrace.stdout, /✓ 内部原声每周拉取尚未到检查日期/);
  assert.doesNotMatch(weekGrace.log, /上一周没有完整成功/);
  assert.match(weekGrace.stdout, /✓ 内部原声上个月月度拉取：2026-11-01 至 2026-11-30/);
  const monthGrace = scenario(t, { ...base, voiceWeekly: '2026-11-30 至 2026-12-06（done）', voiceMonthly: '', monthlyEligible: '0', weekEligible: '1' });
  assert.equal(monthGrace.status, 0, monthGrace.stdout);
  assert.match(monthGrace.stdout, /✓ 内部原声月度拉取尚未到检查日期/);
  assert.match(monthGrace.stdout, /✓ 内部原声每周拉取：2026-11-30 至 2026-12-06（done）/, '月度宽限时周检查照常进行，两个检查日期互不影响');
  assert.doesNotMatch(monthGrace.log, /上个月月度拉取还没完整成功/);
});

test('内部原声自动拉取开着时缺少上一周 done 会报错；关着不查', macOnly, t => {
  const base = { verifyExit: 0, verifyOut: '✓', sqlite: 'ok', freeKb: 10 * 1024 * 1024, monthlyEligible: '1' };
  const off = scenario(t, base);
  assert.doesNotMatch(off.stdout, /内部原声/);
  const missing = scenario(t, { ...base, voiceAuto: '1', voiceMonthly: '2026-11-01 至 2026-11-30' });
  assert.equal(missing.status, 1);
  assert.match(missing.log, /内部原声上一周没有完整成功的每周拉取/);
});

test('巡检 SQL 失败必须记为失败，不能落到正常结果', macOnly, t => {
  const r = scenario(t, { verifyExit: 0, verifyOut: '✓', sqlite: 'ok', freeKb: 10 * 1024 * 1024, voiceAuto: '1', failVoiceQuery: true });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.log, /内部原声巡检查询失败：上一周成功记录/);
});

function realSqliteScenario(t, inserts) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-health-sqlite-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (file, text, mode = 0o644) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text, { mode }); };
  put('repo/scripts/health-check.sh', fs.readFileSync(new URL('../scripts/health-check.sh', import.meta.url)));
  put('repo/scripts/verify-release.sh', 'echo "✓ 发布回读"\n');
  put('bin/df', '#!/bin/sh\necho "Filesystem 1024-blocks Used Available Capacity Mounted"\necho "/dev/x 1 1 99999999 1% /"\n', 0o755);
  put('bin/osascript', '#!/bin/sh\ncat >/dev/null\n', 0o755);
  const main = path.join(root, 'data/work-desk.db'), voice = path.join(root, 'data/internal-voice.db');
  fs.mkdirSync(path.dirname(main), { recursive: true });
  const sqlite = (file, sql) => {
    const result = spawnSync('/usr/bin/sqlite3', [file, sql], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  sqlite(main, "CREATE TABLE settings(key TEXT,value TEXT); INSERT INTO settings VALUES('internal_voice_auto','1');");
  sqlite(voice, `${VOICE_SCHEMA} INSERT INTO chat_pull_runs(trigger,range_from,range_to,state,started_at) VALUES('monthly',date('now','+8 hours','start of month','-1 month'),date('now','+8 hours','start of month','-1 day'),'done','now'); ${inserts}`);
  put('home/Library/LaunchAgents/cn.niuma-home.server.plist', `<plist><dict><key>EnvironmentVariables</key><dict><key>WORKDESK_DATA_DIR</key><string>${path.join(root, 'data')}</string></dict></dict></plist>`);
  const result = spawnSync('/bin/bash', [path.join(root, 'repo/scripts/health-check.sh')], { encoding: 'utf8', env: { ...process.env, HOME: path.join(root, 'home'), NIUMA_BASE: path.join(root, 'base'), NIUMA_LABEL: 'cn.niuma-home.server', PATH: `${path.join(root, 'bin')}:/usr/bin:/bin` } });
  const log = fs.readdirSync(path.join(root, 'base/evidence/health')).filter(name => name.endsWith('.log')).map(name => fs.readFileSync(path.join(root, 'base/evidence/health', name), 'utf8')).join('');
  return { ...result, log };
}

test('真实 sqlite3 按上一周范围检查 done，忽略更早和失败记录', macOnly, t => {
  // 预期区间在 JS 里独立算（不借用脚本的 SQL 写法），周一为一周开始；周一、周二宽限，周三到周日检查。
  const day = n => { const d = new Date(Date.now() + 8 * 60 * 60 * 1000); d.setUTCHours(12, 0, 0, 0); d.setUTCDate(d.getUTCDate() + n); return [d.getUTCFullYear(), String(d.getUTCMonth() + 1).padStart(2, '0'), String(d.getUTCDate()).padStart(2, '0')].join('-'); };
  const sinceMonday = (new Date(Date.now() + 8 * 60 * 60 * 1000).getUTCDay() + 6) % 7, eligible = sinceMonday >= 2;
  const week = back => [day(-sinceMonday - 7 * back), day(-sinceMonday - 7 * back + 6)];
  const [lastMonday, lastSunday] = week(1);
  const row = (state, back = 1) => `INSERT INTO chat_pull_runs(trigger,range_from,range_to,state,started_at) VALUES('weekly','${week(back)[0]}','${week(back)[1]}','${state}','now');`;
  const exact = realSqliteScenario(t, row('done'));
  assert.equal(exact.status, 0, exact.stdout + exact.stderr);
  if (eligible) assert.ok(exact.stdout.includes(`内部原声每周拉取：${lastMonday} 至 ${lastSunday}（done）`), exact.stdout);
  const thisWeekOnly = realSqliteScenario(t, row('done', 0));
  assert.equal(thisWeekOnly.status === 0, !eligible, '本周的记录不能当成上一周：' + thisWeekOnly.stdout);
  const onlyOld = realSqliteScenario(t, row('done', 2));
  assert.equal(onlyOld.status === 0, !eligible, onlyOld.stdout + onlyOld.stderr);
  const failed = realSqliteScenario(t, row('partial') + row('failed'));
  assert.equal(failed.status === 0, !eligible, failed.stdout + failed.stderr);
  const doneAndOldFailure = realSqliteScenario(t, row('done') + row('failed'));
  assert.equal(doneAndOldFailure.status, 0, doneAndOldFailure.stdout + doneAndOldFailure.stderr);
});

test('真实 sqlite3 历史窗口把 running 算作处理中，不报缺口', macOnly, t => {
  // 上一周要有成功记录：周三到周日会查，缺了退出码就是 1，和这里要验的历史窗口无关（周一、周二宽限，所以只在周三以后红）
  const lastWeekDone = "INSERT INTO chat_pull_runs(trigger,range_from,range_to,state,started_at) VALUES('weekly',date('now','+8 hours','-6 days','weekday 1','-7 days'),date('now','+8 hours','-6 days','weekday 1','-1 day'),'done','now');";
  const running = realSqliteScenario(t, `${lastWeekDone} INSERT INTO chat_pull_runs(trigger,range_from,range_to,state,started_at) VALUES('weekly','2026-10-01','2026-10-07','failed','now'),('weekly','2026-10-01','2026-10-07','running','now');`);
  assert.equal(running.status, 0, running.stdout + running.stderr);
  assert.match(running.stdout, /没有已记录的失败窗口/);
  const failed = realSqliteScenario(t, `${lastWeekDone} INSERT INTO chat_pull_runs(trigger,range_from,range_to,state,started_at) VALUES('weekly','2026-10-01','2026-10-07','failed','now');`);
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stdout, /有 1 个已记录的周 \/ 月窗口/);
});

test('巡检「上一周」的日期表达式：一周七天每天算出的都是上周一至上周日', macOnly, () => {
  // 从脚本里取出真正用的 UTC+8 表达式，把当前时刻换成固定日期逐天核对。
  const script = fs.readFileSync(new URL('../scripts/health-check.sh', import.meta.url), 'utf8');
  const from = script.match(/range_from=(date\('now','\+8 hours'[^)]*\))/)[1], to = script.match(/AND range_to=(date\('now','\+8 hours','-6 days'[^)]*\))/)[1];
  for (const [today, monday, sunday] of [['2026-11-30', '2026-11-23', '2026-11-29'], ['2026-12-01', '2026-11-23', '2026-11-29'], ['2026-12-02', '2026-11-23', '2026-11-29'],
    ['2026-12-03', '2026-11-23', '2026-11-29'], ['2026-12-04', '2026-11-23', '2026-11-29'], ['2026-12-05', '2026-11-23', '2026-11-29'], ['2026-12-06', '2026-11-23', '2026-11-29'], ['2026-12-07', '2026-11-30', '2026-12-06']]) {
    const sql = `SELECT ${from.replace("'now','+8 hours'", `'${today}'`)} || '|' || ${to.replace("'now','+8 hours'", `'${today}'`)};`;
    assert.equal(spawnSync('/usr/bin/sqlite3', [':memory:', sql], { encoding: 'utf8' }).stdout.trim(), `${monday}|${sunday}`, today);
  }
});

// 装任务看两件事：卸完了才装回去；照写出来的配置跑，跑得到巡检脚本。launchctl 是桩，不碰真实任务。
test('--install：由系统自带的 env 起服务外壳里的 node，照配置跑得到巡检脚本；卸完才装回去', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workdesk-health-install-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (file, text, mode = 0o644) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text, { mode }); };
  const script = path.join(root, 'repo/scripts/health-check.sh'), shell = path.join(root, 'base/NiumaHomeServer.app/Contents/MacOS/node');
  put('repo/scripts/health-check.sh', fs.readFileSync(new URL('../scripts/health-check.sh', import.meta.url)));
  fs.mkdirSync(path.dirname(shell), { recursive: true });
  fs.symlinkSync(process.execPath, shell);
  // 卸载要一会儿：bootout 之后头两次 print 还查得到任务
  put('bin/launchctl', `#!/bin/sh\necho "$1" >> "${root}/calls.txt"\n[ "$1" != print ] || [ "$(grep -c print "${root}/calls.txt")" -le 2 ]\n`, 0o755);
  const installed = spawnSync('/bin/bash', [script, '--install'], {
    encoding: 'utf8', env: { ...process.env, HOME: path.join(root, 'home'), NIUMA_BASE: path.join(root, 'base'), PATH: `${path.join(root, 'bin')}:${process.env.PATH}` },
  });
  assert.equal(installed.status, 0, installed.stdout + installed.stderr);
  assert.deepEqual(fs.readFileSync(path.join(root, 'calls.txt'), 'utf8').trim().split('\n'), ['bootout', 'print', 'print', 'print', 'bootstrap']);

  const plist = fs.readFileSync(path.join(root, 'home/Library/LaunchAgents/cn.niuma-home.health.plist'), 'utf8');
  const args = [...plist.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)[1].matchAll(/<string>([\s\S]*?)<\/string>/g)].map(m => m[1]);
  assert.deepEqual(args.slice(0, 2), ['/usr/bin/env', shell], 'launchd 不直接起自签的外壳，否则升级 Node 后第一次启动会被系统结束（L-08、全局 G-56）');
  put('repo/scripts/health-check.sh', 'echo 跑到了; exit 3\n');
  const ran = spawnSync(args[0], args.slice(1), { encoding: 'utf8' });
  assert.deepEqual([ran.stdout, ran.status], ['跑到了\n', 3], ran.stderr);
});
