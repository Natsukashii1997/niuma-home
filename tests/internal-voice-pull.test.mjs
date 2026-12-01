import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pullExitCode } from '../server/internal-voice.mjs';

// #55 审计第 5 条：命令行只有完整成功才返回 0；部分完成和失败要能区分。
test('#55-5 命令行退出码：done 0、partial 2、failed 和其他 1', () => {
  assert.equal(pullExitCode('done'), 0);
  assert.equal(pullExitCode('partial'), 2);
  assert.equal(pullExitCode('failed'), 1);
  assert.equal(pullExitCode('running'), 1);
  assert.equal(pullExitCode(undefined), 1);
});
