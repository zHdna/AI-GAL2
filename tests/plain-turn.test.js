'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { extractPlainTurn, normalizePlainTurn } = require('../server/utils/plainTurn');

test('纯正文：普通叙事原样保留，不剥离正文中的 markdown 代码', () => {
  const text = '她推开门。\n\n```text\n桌上的便条写着：等雨停。\n```';
  assert.equal(extractPlainTurn(text), text);
  assert.equal(extractPlainTurn('她说：『别回头。』\n风铃响了。'), '她说：『别回头。』\n风铃响了。');
});

test('纯正文：剥离 ### story 与旧协议外壳', () => {
  assert.equal(
    extractPlainTurn('### mood\nrelaxed\n\n### story\n她停在门口。\n\n### actions\n1、敲门'),
    '她停在门口。'
  );
  assert.equal(extractPlainTurn('###story\n第一行\n第二行\n### summarize\n摘要'), '第一行\n第二行');
  assert.equal(extractPlainTurn('### story 她停在门口。\n### actions\n1、敲门'), '她停在门口。');
  assert.equal(extractPlainTurn('### mood relaxed ### story\n雨停了。\n### status'), '雨停了。');
  assert.equal(extractPlainTurn('### mood\nrelaxed\n她走进房间。\n### actions\n1、等待'), '她走进房间。');
  assert.equal(extractPlainTurn('### mood relaxed\n她走进房间。\n### actions\n1、等待'), '她走进房间。');
  assert.equal(extractPlainTurn('<story>\n她抬起头。\n</story>'), '她抬起头。');
});

test('纯正文：去掉思考链与整段 JSON markdown 围栏', () => {
  assert.equal(extractPlainTurn('<think>隐藏的推理</think>\n可见正文。'), '可见正文。');
  assert.equal(extractPlainTurn('```json\n{"story":"正文"}\n```'), '正文');
  assert.equal(extractPlainTurn('```\n{"content":"另一段"}\n```'), '另一段');
});

test('纯正文：识别 JSON 字符串、story/content/text 与 data 包装', () => {
  assert.equal(extractPlainTurn(JSON.stringify('只是正文。')), '只是正文。');
  assert.equal(extractPlainTurn(JSON.stringify({ story: '她微笑道：「来了。」' })), '她微笑道：「来了。」');
  assert.equal(extractPlainTurn(JSON.stringify({ content: '桌上的信。' })), '桌上的信。');
  assert.equal(extractPlainTurn(JSON.stringify({ text: '窗外的雪。' })), '窗外的雪。');
  assert.equal(extractPlainTurn(JSON.stringify({ data: { story: '内层正文。' } })), '内层正文。');
  assert.equal(extractPlainTurn(JSON.stringify({ data: JSON.stringify({ content: '两层包装。' }) })), '两层包装。');
});

test('纯正文：无 story 字段的 JSON 不冒充正文', () => {
  const raw = JSON.stringify({ mood: 'blue', actions: ['等待'] });
  assert.equal(extractPlainTurn(raw), '');
  assert.equal(extractPlainTurn(''), '');
  assert.equal(extractPlainTurn(null), '');
  assert.equal(extractPlainTurn(123), '');
});

test('规范化：中性默认值不编造事实，degraded 始终为 true', () => {
  assert.deepEqual(normalizePlainTurn('她走进房间。'), {
    story: '她走进房间。',
    mood: 'nomal',
    actions: [],
    summarize: '',
    status: {},
    triggerImage: false,
    worldStatePatch: [],
    degraded: true,
  });
  assert.deepEqual(normalizePlainTurn(null), {
    story: '',
    mood: 'nomal',
    actions: [],
    summarize: '',
    status: {},
    triggerImage: false,
    worldStatePatch: [],
    degraded: true,
  });
});

test('规范化：保留显式 JSON 元数据，不根据正文猜 mood/摘要/状态', () => {
  const raw = JSON.stringify({
    story: '她在雨里停下。',
    mood: 'blue',
    actions: [' 借她一把伞 ', '', 42, null],
    summarize: '傍晚 | 街口 | 她 | 忘带伞',
    status: { 地点: '街口' },
    triggerImage: true,
    worldStatePatch: [{ op: 'replace', path: '/地点', value: '街口' }],
  });
  assert.deepEqual(normalizePlainTurn(raw), {
    story: '她在雨里停下。',
    mood: 'blue',
    actions: ['借她一把伞'],
    summarize: '傍晚 | 街口 | 她 | 忘带伞',
    status: { 地点: '街口' },
    triggerImage: true,
    worldStatePatch: [{ op: 'replace', path: '/地点', value: '街口' }],
    degraded: true,
  });
});

test('规范化：对象输入走同一 story 提取逻辑', () => {
  const result = normalizePlainTurn({
    story: '### mood\nnomal\n\n### story\n灯亮了。\n### actions\n忽略我',
    mood: 'suspense',
    actions: ['检查开关'],
  });
  assert.equal(result.story, '灯亮了。');
  assert.equal(result.mood, 'suspense');
  assert.deepEqual(result.actions, ['检查开关']);
  assert.equal(result.degraded, true);
});

test('规范化：非法类型被清洗，不把字符串 true 当真', () => {
  const result = normalizePlainTurn({
    story: '正文',
    mood: 'normal',
    actions: '不是数组',
    summarize: 123,
    status: [],
    triggerImage: 'true',
    worldStatePatch: [{ op: 'replace' }, { op: 'unknown', path: '/x' }, null],
  });
  assert.equal(result.story, '正文');
  assert.equal(result.mood, 'nomal');
  assert.deepEqual(result.actions, []);
  assert.equal(result.summarize, '');
  assert.deepEqual(result.status, {});
  assert.equal(result.triggerImage, false);
  assert.deepEqual(result.worldStatePatch, []);
  assert.equal(result.degraded, true);
});

test('规范化：data 包装与 JSON 字符串包装保留元数据', () => {
  const result = normalizePlainTurn(JSON.stringify({ data: {
    content: '内层故事。',
    mood: 'relaxed',
    summarize: '明确给出的摘要',
  } }));
  assert.equal(result.story, '内层故事。');
  assert.equal(result.mood, 'relaxed');
  assert.equal(result.summarize, '明确给出的摘要');
  assert.equal(result.degraded, true);

  const stringWrapped = normalizePlainTurn(JSON.stringify(JSON.stringify({
    story: '字符串两层。',
    mood: 'ceremony',
  })));
  assert.equal(stringWrapped.story, '字符串两层。');
  assert.equal(stringWrapped.mood, 'ceremony');
});

test('纯正文：明确的外壳标记可去除，但普通叙事不当作外壳', () => {
  assert.equal(extractPlainTurn('正文：她转过身。\n下一行。'), '她转过身。\n下一行。');
  assert.equal(extractPlainTurn('故事：门没有锁。'), '门没有锁。');
  assert.equal(extractPlainTurn('Story: The rain stopped.'), 'The rain stopped.');
  assert.equal(extractPlainTurn('她的故事：还没有结束。'), '她的故事：还没有结束。');
  assert.equal(extractPlainTurn('1、敲门\n2、等待'), '1、敲门\n2、等待');
});