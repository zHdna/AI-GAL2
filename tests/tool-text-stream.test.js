'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createToolTextExtractor } = require('../server/utils/toolTextStream');

function runChunks(chunks) {
  const deltas = [];
  const extractor = createToolTextExtractor((text, index) => deltas.push({ text, index }));
  let returned = '';
  for (const chunk of chunks) returned += extractor.push(chunk.index, chunk.chunk);
  returned += extractor.finish();
  return { deltas, returned, combined: deltas.map(item => item.text).join('') };
}

test('工具正文：逐 chunk 输出 content，不泄漏 JSON 字段与其他工具', () => {
  const extractor = createToolTextExtractor(() => {});
  assert.equal(extractor.push(0, '{"con'), '');
  assert.equal(extractor.push(0, 'tent":"第一段\n'), '第一段\n');
  assert.equal(extractor.push(0, '第二段"}'), '第二段');
  assert.equal(extractor.finish(), '');
});

test('工具正文：任意切片位置都得到同一份正文', () => {
  const args = JSON.stringify({ content: '甲\n乙"丙\\丁\t end', ignored: { content: '不输出' } });
  for (let split = 0; split <= args.length; split++) {
    const result = runChunks([{ index: 0, chunk: args.slice(0, split) }, { index: 0, chunk: args.slice(split) }]);
    assert.equal(result.returned, '甲\n乙"丙\\丁\t end', 'split=' + split);
    assert.equal(result.combined, result.returned);
  }
});

test('工具正文：逐字符切片也能正确解码转义和文本花括号', () => {
  const expected = '他说："别动"\n路径 C:\\tmp\n{不是 JSON}。';
  const args = JSON.stringify({ content: expected, story: '多余的 story 不应出现' });
  const result = runChunks([...args].map(ch => ({ index: 0, chunk: ch })));
  assert.equal(result.returned, expected);
  assert.equal(result.combined, expected);
});

test('工具正文：跨 chunk 的 \\uXXXX 与代理对只输出完整字符', () => {
  const extractor = createToolTextExtractor(() => {});
  // 四个十六进制位凑齐即可安全解码；只有跨 chunk 的高代理需要等低代理。
  assert.equal(extractor.push(0, '{"content":"\\u4f'), '');
  assert.equal(extractor.push(0, '60\\u597d\\uD83D'), '你好');
  assert.equal(extractor.push(0, '\\uDE00"}'), '😀');
  assert.equal(extractor.finish(), '');
});

test('工具正文：普通 UTF-16 代理对跨 chunk 时不会泄漏半个字符', () => {
  const deltas = [];
  const extractor = createToolTextExtractor((text, index) => deltas.push({ text, index }));
  assert.equal(extractor.push(0, JSON.stringify({ content: '😀' }).slice(0, -3)), '');
  const rest = JSON.stringify({ content: '😀' }).slice(-3);
  assert.equal(extractor.push(0, rest), '😀');
  assert.equal(extractor.finish(), '');
  assert.ok(deltas.every(item => !/[\uD800-\uDBFF]$/.test(item.text)));
});

test('工具正文：孤立代理对与截断转义安全丢弃，不输出协议残片', () => {
  const extractor = createToolTextExtractor(() => {});
  assert.equal(extractor.push(0, '{"content":"A\\uD800B'), 'A\uFFFDB');
  assert.equal(extractor.push(0, '"}'), '');
  assert.equal(extractor.finish(), '');

  const low = createToolTextExtractor(() => {});
  assert.equal(low.push(0, '{"content":"A\\uDC00B"}'), 'A\uFFFDB');
  assert.equal(low.finish(), '');

  const cutEscape = createToolTextExtractor(() => {});
  assert.equal(cutEscape.push(0, '{"content":"正文\\'), '正文');
  assert.equal(cutEscape.finish(), '');

  const cutUnicode = createToolTextExtractor(() => {});
  assert.equal(cutUnicode.push(0, '{"content":"\\u4f'), '');
  assert.equal(cutUnicode.finish(), '');

  const cutSurrogate = createToolTextExtractor(() => {});
  assert.equal(cutSurrogate.push(0, '{"content":"A\\uD83D'), 'A');
  assert.equal(cutSurrogate.finish(), '\uFFFD');

  const closedSurrogate = createToolTextExtractor(() => {});
  assert.equal(closedSurrogate.push(0, '{"content":"A\\uD83D"}'), 'A\uFFFD');
  assert.equal(closedSurrogate.finish(), '');
});

test('工具正文：finish 幂等，finish 后拒绝继续 push', () => {
  const extractor = createToolTextExtractor(() => {});
  assert.equal(extractor.push(0, '{"content":"完整"}'), '完整');
  assert.equal(extractor.finish(), '');
  assert.equal(extractor.finish(), '');
  assert.throws(() => extractor.push(0, '{"content":"迟到"}'), /finish/);
});

test('工具正文：支持 write/append 的 content 与 commit_turn 的 story', () => {
  const first = createToolTextExtractor(() => {});
  assert.equal(first.push(0, '{"content":"甲"}'), '甲');
  assert.equal(first.push(1, '{"story":"乙"}'), '乙');
  const second = createToolTextExtractor(() => {});
  assert.equal(second.push(0, '{"story":"丙"}'), '丙');
  assert.equal(second.push(0, '</think>{"content":"丁"}'), '丁');
});

test('工具正文：多个工具 index 交错时解析状态与回调 index 互不污染', () => {
  const deltas = [];
  const extractor = createToolTextExtractor((text, index) => deltas.push({ text, index }));
  assert.equal(extractor.push(0, '{"content":"零'), '零');
  assert.equal(extractor.push(2, '{"story":"二'), '二');
  assert.equal(extractor.push(1, '{"mood":"blue","actions":[],"story":"一'), '一');
  assert.equal(extractor.push(2, '号"}'), '号');
  assert.equal(extractor.push(0, '号"}'), '号');
  assert.equal(extractor.push(1, '号"}'), '号');
  assert.equal(extractor.finish(), '');
  assert.deepEqual(deltas, [
    { text: '零', index: 0 },
    { text: '二', index: 2 },
    { text: '一', index: 1 },
    { text: '号', index: 2 },
    { text: '号', index: 0 },
    { text: '号', index: 1 },
  ]);
});

test('工具正文：嵌套对象/数组中的同名字段被忽略，末尾 XML 不进入正文', () => {
  const extractor = createToolTextExtractor(() => {});
  const args = '{"meta":{"content":"隐藏"},"items":[{"story":"隐藏2"}],"content":"可见"}';
  let text = '';
  for (const ch of args) text += extractor.push(0, ch);
  text += extractor.finish();
  assert.equal(text, '可见');

  const second = createToolTextExtractor(() => {});
  assert.equal(second.push(0, '{"content":"完整"}</think:opensource>tail'), '完整');
  assert.equal(second.finish(), '');
});

test('工具正文：空 content 与错误 toolIndex 不产生回调', () => {
  let calls = 0;
  const extractor = createToolTextExtractor(() => { calls++; });
  assert.equal(extractor.push(0, ''), '');
  assert.equal(extractor.push(0, '{"content":""}'), '');
  assert.equal(extractor.finish(), '');
  assert.equal(calls, 0);
  assert.throws(() => createToolTextExtractor(null), TypeError);
  assert.throws(() => extractor.push(-1, '{}'), TypeError);
  assert.throws(() => extractor.push(0.5, '{}'), TypeError);
  assert.throws(() => extractor.push(0, null), TypeError);
});

test('工具正文：截断 JSON 保留已确认文本，但不补右括号/右引号', () => {
  const extractor = createToolTextExtractor(() => {});
  assert.equal(extractor.push(0, '{"content":"已确认的正文'), '已确认的正文');
  assert.equal(extractor.finish(), '');
});