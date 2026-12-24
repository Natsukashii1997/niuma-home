import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AGENT_TOOLS } from '../server/agent-tools.mjs';
import { AI_FEATURES, DATA_OBJECTS, DEFAULT_EXECUTOR, EXECUTORS, FIXED_FEATURES } from '../server/ai-executor.mjs';

// AGENTS.md 只留机器查不了的（#134），目录树搬进 GLOSSARY.md，AI 明细搬进 docs/AI接入.md。这里守两类事：
// 一是搬家之后不能坏的：指到的文件要存在；别处写「AGENTS.md「某节」」的，那一节要在；授权和数据的边界句不能在下次精简时丢掉。
// 二是删掉的文字换成的检查：代码地图、AI 清单和代码对得上；建表改表、飞书身份只写在规定的那一个文件里。
// 篇幅上限在 scripts/hooks.json 的 checkRules.budgets，由推送前的规则检查管。
const read = file => readFileSync(file, 'utf8');
const DOCS = ['AGENTS.md', 'GLOSSARY.md', 'docs/AI接入.md'];

// 文档里指到的本仓库路径：链接，和反引号里以仓库顶层目录开头的路径。外部地址、绝对路径、通配和占位（<…>）不查；
// docs/adr/ 写明了「用到时再建」，也不查；写着「agent-kit `docs/…`」的是别的仓库的路径，也不查；路径后面带的行号去掉再查。
export function missingPaths(file, md, exists) {
  const found = [];
  for (const [, to] of md.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) if (!/^([a-z]+:|[/~])/.test(to)) found.push(join(dirname(file), to));
  for (const [, to] of md.matchAll(/(?<!agent-kit )`((?:browser-extension|desktop|docs|fixtures|scripts|server|src|tests)\/[^`\s*<>{}]*)`/g)) found.push(to);
  return [...new Set(found.map(to => to.replace(/:\d+(?:-\d+)?$/, '')))].filter(to => to !== 'docs/adr/' && !exists(to)).sort();
}

// 写着「AGENTS.md「某节」」「AGENTS 的「某节」」这类、但 AGENTS.md 里没有这个标题的。前面带着路径或别的仓库名的（agent-kit AGENTS.md、~/x/AGENTS.md）说的不是这一份，不查
const headings = agents => new Set(agents.split('\n').filter(l => /^#{2,3} /.test(l)).map(l => l.replace(/^#+ /, '')));
export const danglingSections = (text, agents) => [...text.matchAll(/(?<![\w/-]\s?)AGENTS(?:\.md)?(?:\]\([^)]*\))?`?\s?(?:的\s?)?「([^」]+)」/g)].map(m => m[1]).filter(name => !headings(agents).has(name));

const twoWay = (what, inDoc, inCode) => [
  ...[...inCode].filter(x => !inDoc.has(x)).map(x => `${what}「${x}」代码里有，文档没写`),
  ...[...inDoc].filter(x => !inCode.has(x)).map(x => `${what}「${x}」文档写了，代码里没有`),
];

// GLOSSARY 第二节的代码地图 ↔ server/routes/ 和 src/modules/
export function mapGaps(glossary, routes, pages) {
  const map = glossary.slice(glossary.indexOf('\n## 二、'), glossary.indexOf('\n## 三、'));
  const listed = pattern => new Set([...map.matchAll(pattern)].map(m => m[1]));
  return [...twoWay('路由文件', listed(/`routes\/([\w-]+\.mjs)`/g), new Set(routes)), ...twoWay('页面目录', listed(/^\|[^|]*\|[^|]*\| `([\w-]+)\/`/gm), new Set(pages))];
}

// docs/AI接入.md ↔ server/ai-executor.mjs 的功能清单、server/agent-tools.mjs 的工具
export function aiGaps(md, { features, fixed, dataObjects, tools }) {
  const bullet = head => md.split('\n').find(l => l.startsWith(`- **${head}**`)) ?? '';
  const table = new Set([...md.matchAll(/^ {2}\| ([^|（]+?)(?:（[^|]*）)? \|/gm)].map(m => m[1]).filter(n => n !== '功能' && !/^-+$/.test(n)));
  const listed = new Set([...md.matchAll(/^ {2}- (?:只读|写入)：(.*)$/gm)].flatMap(m => [...m[1].matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map(t => t[1])));
  return [
    ...twoWay('可切换的功能', table, new Set(features)),
    ...twoWay('MCP 工具', listed, new Set(tools)),
    ...fixed.filter(n => !bullet('不可切换的功能').includes(n)).map(n => `不可切换的功能「${n}」代码里有，文档没写`),
    ...dataObjects.filter(n => !bullet('数据对象').includes(n)).map(n => `数据对象「${n}」代码里有，文档没写`),
  ];
}

// 只许写在一个文件里的东西：建表改表在 server/db.mjs，飞书 App ID 和 open_id 在 server/lark-identity.mjs；列名不改、列不删，哪里都不许。整行注释不查。
// 设置页要把现在用的 App ID 显示出来，可以写，但得是 server/lark-identity.mjs 里有的：换身份时漏改这一处会红
const DDL = /\b(?:CREATE|ALTER)\s+(?:UNIQUE\s+|VIRTUAL\s+|TEMP(?:ORARY)?\s+)?(?:TABLE|INDEX|TRIGGER|VIEW)\b/i;
const COLUMN = /\b(?:DROP|RENAME)\s+COLUMN\b|\bALTER\s+TABLE\s+\S+\s+(?:DROP\b|RENAME\s+(?!\s|TO\b))/i;
const LARK_ID = /\b(?:cli_[0-9a-f]{16}|ou_[0-9a-f]{32})\b/g;
export function misplaced(sources) {
  const defined = sources.find(s => s.file === 'server/lark-identity.mjs')?.text ?? '';
  const allowed = (file, id) => file === 'server/lark-identity.mjs' || (file === 'src/modules/settings/SettingsPage.jsx' && defined.includes(id));
  return sources.flatMap(({ file, text }) => text.split('\n').flatMap((line, i) => /^\s*(?:\/\/|\/?\*|#)/.test(line) ? [] : [
    file !== 'server/db.mjs' && DDL.test(line) && `${file}:${i + 1} 建表、改表只写在 server/db.mjs`,
    COLUMN.test(line) && `${file}:${i + 1} 已有列不改名、不删`,
    (line.match(LARK_ID) ?? []).some(id => !allowed(file, id)) && `${file}:${i + 1} 飞书身份只写在 server/lark-identity.mjs，设置页显示的要和它一致`,
  ].filter(Boolean)));
}

test('文档指到的仓库路径都存在', () => {
  for (const file of DOCS) assert.deepEqual(missingPaths(file, read(file), existsSync), [], file);
});

test('别处引用的 AGENTS.md 小节都在', () => {
  const agents = read('AGENTS.md');
  // 仓库外按标题引用的：两个桌面定时任务（分工、交接格式）、matt-flow（Agent skills）、全局 AI 接入规范（AI 接入）
  for (const name of ['分工', '交接格式', 'Agent skills', 'AI 接入']) assert.ok(headings(agents).has(name), `仓库外引用的「${name}」不在了`);
  // 历史记录、带日期的方案和样式规则的坏样本保留当时的写法，不查
  const files = execFileSync('git', ['ls-files', '-z', '*.md', '*.mjs', '*.js', '*.jsx', '*.json', '*.sh'], { encoding: 'utf8' }).split('\0')
    .filter(f => f && existsSync(f) && !/^docs\/(history|tasks|handoff)\/|\d{4}-\d{2}-\d{2}\.md$|^CURRENT\.md$|^tests\/(agents-doc|style-rules)\.test\.mjs$/.test(f));
  for (const file of files) assert.deepEqual(danglingSections(read(file), agents), [], file);
});

test('代码地图和 server/routes/、src/modules/ 一致', () => {
  const pages = readdirSync('src/modules', { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
  assert.deepEqual(mapGaps(read('GLOSSARY.md'), readdirSync('server/routes').filter(f => f.endsWith('.mjs')), pages), []);
});

test('docs/AI接入.md 和代码里的功能、工具清单一致', () => {
  const names = list => list.map(x => x.name);
  assert.deepEqual(aiGaps(read('docs/AI接入.md'), { features: names(AI_FEATURES), fixed: names(FIXED_FEATURES), dataObjects: names(DATA_OBJECTS), tools: Object.keys(AGENT_TOOLS) }), []);
  for (const file of ['AGENTS.md', 'docs/AI接入.md']) assert.ok(read(file).includes(`默认 ${EXECUTORS[DEFAULT_EXECUTOR].name}`), `${file} 写的默认执行方和代码不一致`);
});

test('建表改表、飞书身份只写在规定的文件里', () => {
  const files = ['server', 'scripts', 'src'].flatMap(dir => readdirSync(dir, { recursive: true }).map(f => join(dir, String(f)))).filter(f => /\.(mjs|jsx?|sh)$/.test(f));
  assert.ok(files.includes('server/db.mjs') && files.includes('src/modules/settings/SettingsPage.jsx') && files.some(f => f.startsWith('server/routes/')), '没扫到该扫的文件');
  assert.deepEqual(misplaced(files.map(file => ({ file, text: read(file) }))), []);
});

test('授权和数据的边界还在', () => {
  for (const [file, want] of [
    ['AGENTS.md', /\*\*以用户每轮明确授权的范围为准\*\*.*授权外的预留功能不做/],
    ['AGENTS.md', /改动现有视觉要先问用户，保留原有风格基调、配色与强调色/],
    ['AGENTS.md', /推荐「补上查看位置 \/ 保持现状」，不把「下线」列为推荐/],
    ['AGENTS.md', /碰到已定内容先问/],
    ['AGENTS.md', /不带别人的改动，不动别人的未跟踪文件/],
    ['AGENTS.md', /不用 --no-verify 绕过/],
    ['AGENTS.md', /测试和开发验证不得写入/],
    ['AGENTS.md', /操作正式数据时必须显式带 `WORKDESK_DATA_DIR`/],
    ['AGENTS.md', /已有列不改名、不删/],
    ['AGENTS.md', /必须「先预览、后确认」。唯一例外：.*只写一次、不自动重试、写后回读、结果不明时锁住核对/],
    ['AGENTS.md', /不回退其他机器人，不在代码里写 token/],
    ['AGENTS.md', /只监听 127\.0\.0\.1/],
    ['AGENTS.md', /私人数据库与完整日志不进仓库/],
    ['AGENTS.md', /只在用户同意后发布/],
    ['docs/AI接入.md', /没设备用方就报错并指向设置，不自动换家/],
    ['docs/AI接入.md', /只能创建待确认的提交.*确认与拒绝只在页面/],
  ]) assert.match(read(file), want, `${file} 少了一条边界`);
});

test('各项检查抓得到坏样本，好样本不误报', () => {
  assert.deepEqual(missingPaths('docs/a.md', '[a](没有.md) [b](../AGENTS.md#x) [c](https://x.y/z.md) `scripts/没有.sh` `server/在.mjs:12` agent-kit `docs/别处.md` `tests/*.test.mjs` `docs/adr/` `server/<名字>.mjs` `~/x/docs/y.md`', p => ['AGENTS.md', 'server/在.mjs'].includes(p)), ['docs/没有.md', 'scripts/没有.sh']);
  assert.deepEqual(danglingSections('AGENTS.md「分工」、[AGENTS.md](../AGENTS.md)「结构」、`AGENTS.md`「规则」、AGENTS.md「标题」、agent-kit AGENTS.md「别家」、~/x/AGENTS.md「别处」、AGENTS.md 的「旧节」、AGENTS「旧小节」', '# 标题\n\n## 分工\n\n## 规则\n'), ['结构', '标题', '旧节', '旧小节']);

  const glossary = '\n## 二、地图\n\n下表的服务文件都在 `server/`。\n\n| 侧栏 | 页签 | 页面目录 | 路由文件 |\n|---|---|---|---|\n| 首页 | | `home/` | `routes/a.mjs`、`routes/b.mjs` |\n| 旧页 | | `old/` | 无 |\n\n## 三、机制\n\n`routes/c.mjs`\n';
  assert.deepEqual(mapGaps(glossary, ['a.mjs', 'c.mjs'], ['home', 'new']), ['路由文件「c.mjs」代码里有，文档没写', '路由文件「b.mjs」文档写了，代码里没有', '页面目录「new」代码里有，文档没写', '页面目录「old」文档写了，代码里没有']);

  const ai = '  | 功能 | 读 |\n  |---|---|\n  | 草稿（带教页） | 日志 |\n  | 旧功能 | 无 |\n- **不可切换的功能**：助手甲。\n  - 只读：`list_a`（按 `id`）、`old_tool`。\n  - 写入：只有 `submit_b`。\n- **数据对象**：导入。\n';
  assert.deepEqual(aiGaps(ai, { features: ['草稿', '新功能'], fixed: ['助手甲', '助手乙'], dataObjects: ['导入', '提醒'], tools: ['list_a', 'submit_b', 'new_tool'] }), [
    '可切换的功能「新功能」代码里有，文档没写', '可切换的功能「旧功能」文档写了，代码里没有',
    'MCP 工具「new_tool」代码里有，文档没写', 'MCP 工具「old_tool」文档写了，代码里没有',
    '不可切换的功能「助手乙」代码里有，文档没写', '数据对象「提醒」代码里有，文档没写',
  ]);

  const id = `cli_${'a1'.repeat(8)}`, oldId = `cli_${'c3'.repeat(8)}`, person = `ou_${'b2'.repeat(16)}`;
  assert.deepEqual(misplaced([
    { file: 'server/db.mjs', text: 'CREATE TABLE x (a);\nALTER TABLE x ADD COLUMN b;\nALTER TABLE x RENAME COLUMN a TO c;\nALTER TABLE x DROP b;\nALTER TABLE x RENAME a TO c;\nALTER TABLE x RENAME TO y;' },
    { file: 'server/lark-identity.mjs', text: `const app = '${id}', me = '${person}';` },
    { file: 'server/routes/a.mjs', text: `db.exec('create unique index i on x(a)');\nconst app = '${id}';\nconst me = '${person}';` },
    { file: 'scripts/a.mjs', text: `db.exec('DROP TABLE old');\n// 先 CREATE TABLE 再说，身份是 ${id}` },
    { file: 'src/modules/settings/SettingsPage.jsx', text: `foot: '${id}'\nfoot: '${oldId}'` },
    { file: 'src/a.jsx', text: `const app = '${id}';` },
  ]), [
    ...[3, 4, 5].map(n => `server/db.mjs:${n} 已有列不改名、不删`), 'server/routes/a.mjs:1 建表、改表只写在 server/db.mjs',
    ...['server/routes/a.mjs:2', 'server/routes/a.mjs:3', 'src/modules/settings/SettingsPage.jsx:2', 'src/a.jsx:1'].map(at => `${at} 飞书身份只写在 server/lark-identity.mjs，设置页显示的要和它一致`),
  ]);
});
