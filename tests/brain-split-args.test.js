'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseToolCallArguments } = require('../server/utils/brainSplit');

test('工具参数：正常对象与空对象', () => {
  assert.deepEqual(parseToolCallArguments('{"content":"正文"}'), { content: '正文' });
  assert.deepEqual(parseToolCallArguments('{}'), {});
  assert.deepEqual(parseToolCallArguments(''), {});
});

test('工具参数：完整对象后的 XML 尾巴可安全截取', () => {
  const raw = '{"content":"正文"}</think:opensource><tool_calls:opensource>finish_turn</tool_calls:opensource>';
  assert.deepEqual(parseToolCallArguments(raw), { content: '正文' });
});

test('工具参数：真正截断必须拒绝', () => {
  assert.equal(parseToolCallArguments('{"content":"半截正文'), null);
  assert.equal(parseToolCallArguments('{"content":"正文"'), null);
});

test('工具参数：字符串内花括号、转义引号与嵌套对象', () => {
  assert.deepEqual(parseToolCallArguments('{"content":"他有 { 一把 } 钥匙"}tail'), { content: '他有 { 一把 } 钥匙' });
  assert.deepEqual(parseToolCallArguments(JSON.stringify({ content: '她说："别来"' }) + 'tail'), { content: '她说："别来"' });
  assert.deepEqual(parseToolCallArguments('{"a":{"b":"c"}}tail'), { a: { b: 'c' } });
});

test('工具参数：数组、null、字符串不是合法参数', () => {
  assert.equal(parseToolCallArguments('[1,2]'), null);
  assert.equal(parseToolCallArguments('null'), null);
  assert.equal(parseToolCallArguments('"正文"'), null);
});

test('工具参数：梦鲸思客真实截断样本必须拒绝', () => {
  const raw = '{"content":"男人停在台阶下。\n\n藤原幸子：『先去宿舍。』\n</think:opensource><tool_calls:opensource><tool_call:opensource>finish_turn</tool_call:opensource></tool_calls:opensource>';
  assert.equal(parseToolCallArguments(raw), null);
});