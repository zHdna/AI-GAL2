'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const chat = fs.readFileSync(path.join(__dirname, '../server/routes/chat.js'), 'utf8');

test('上游 error 负载会被识别并作为错误抛出', () => {
  assert.match(chat, /json\.error/, 'must inspect json.error');
  assert.match(chat, /upstreamError\s*=\s*String/, 'must record upstream error text');
  assert.match(chat, /上游返回错误：/, 'must surface upstream error message');
});

test('工具缺失的错误信息区分三种成因，不再一律归咎于未调工具', () => {
  assert.match(chat, /直接输出了正文/, 'case: model answered with prose');
  assert.match(chat, /思维链 /, 'case: budget spent on reasoning');
  assert.match(chat, /上游网关报错/, 'case: upstream/gateway failure');
});

test('错误负载在 [DONE] 与 end 两条路径上都会上报', () => {
  const doneBranch = chat.slice(chat.indexOf('if (dataStr === \'[DONE]\')'));
  const head = doneBranch.slice(0, 1200);
  assert.match(head, /!doneTc\.length && upstreamError/, 'DONE branch must reject on upstream error');
  const endBranch = chat.slice(chat.indexOf('resolve({ toolCalls: tcList });') - 400);
  assert.match(endBranch, /!tcList\.length && upstreamError/, 'end branch must reject on upstream error');
});