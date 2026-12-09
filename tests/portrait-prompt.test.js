'use strict';
// 头像提示词回归（2026-12-07 用户反馈「头像十分生硬」）：
// 旧实现把名册字段平铺成一句 tag 串，再固定收尾
// `Facing the viewer, centred in the frame, plain neutral background, soft even lighting`，
// 视觉模型对该提示词出的图判定为「证件照 / 立绘板正照」。
// 另有三处拼接硬伤：`age young adult`、`styled as short hair`（发长=发型时念两遍）、
// 以及 `a boy` / `an ai boy`（年龄、身高、种族全丢）。
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../server/utils/portraitPrompt');

const CARL = {
  name: '卡尔·文森',
  '种族性别': 'human_boy',
  '年龄': 'young_adult',
  '发色': 'brown_hair',
  '发长': 'short_hair',
  '发型': 'straight',
  '刘海': 'parted_bangs',
  '瞳色': 'blue_eyes',
  '身高': 'tall',
  '身材': 'muscular',
  '罩杯': 'none',
  '上衣': 'white_shirt',
};

const NUNU = {
  name: '诺诺',
  '种族性别': 'ai_boy',
  '年龄': 'young_adult',
  '发色': 'black_hair',
  '发长': 'short_hair',
  '发型': 'short_hair',
  '瞳色': 'brown_eyes',
  '身材': 'slender',
  '罩杯': 'none',
  '上衣': 'silver_bodysuit',
};

test('外貌子句：年龄/身高/种族/性别都进句子，且语法正确', () => {
  const a = P.buildPortraitAppearance(CARL);
  assert.match(a, /tall young adult human man/);
  assert.match(a, /short straight brown hair/);
  assert.match(a, /parted bangs/);
  assert.match(a, /blue eyes/);
  assert.match(a, /muscular build/);
  assert.match(a, /white shirt/);
  // 旧版三处硬伤一律不许再出现
  assert.doesNotMatch(a, /age young adult/i);
  assert.doesNotMatch(a, /styled as/i);
});

test('发长与发型同值时只念一遍（short_hair / short_hair）', () => {
  const a = P.buildPortraitAppearance(NUNU);
  assert.match(a, /short black hair/);
  assert.equal((a.match(/short/g) || []).length, 1, 'short 只应出现一次：' + a);
  assert.doesNotMatch(a, /hair hair/i);
});

test('非人类种族与成年称谓：ai_boy + young_adult → AI man', () => {
  const a = P.buildPortraitAppearance(NUNU);
  assert.match(a, /young adult AI man/);
});

test('头像提示词：不再使用证件照句式，并包含姿态/表情/背景/光', () => {
  const p = P.buildPortraitPromptNatural(CARL);
  assert.doesNotMatch(p, /plain neutral background/i);
  assert.doesNotMatch(p, /centred in the frame/i);
  assert.doesNotMatch(p, /Facing the viewer/i);
  assert.match(p, /three-quarters|slight angle|half-turned/i);
  assert.match(p, /expression|gaze|half-smile/i);
  assert.match(p, /blurred interior|bokeh-lit room|out-of-focus interior/i);
  assert.match(p, /shallow depth of field/i);
  assert.match(p, /\bhe\b/i, '男性角色必须用 he');
});

test('性别与称谓：成年女性写 woman、未成年写 girl，罩杯进描述', () => {
  const woman = P.buildPortraitAppearance({ '种族性别': 'human_girl', '年龄': 'adult', '罩杯': 'big_breasts' });
  assert.match(woman, /adult human woman/);
  assert.match(woman, /full bust/);
  const girl = P.buildPortraitAppearance({ '种族性别': 'human_girl', '年龄': 'teen' });
  assert.match(girl, /teenage human girl/);
  assert.match(P.buildPortraitPromptNatural({ name: 'x', '种族性别': 'elf_girl', '年龄': 'adult' }), /\bshe\b/i);
});

test('确定性：同一角色重复构建得到同一句（不会每轮换气质）', () => {
  assert.equal(P.buildPortraitPromptNatural(CARL), P.buildPortraitPromptNatural(CARL));
  assert.notEqual(P.buildPortraitPromptNatural(CARL), P.buildPortraitPromptNatural({ ...CARL, name: '另一个人' }));
});

test('空条目兜底仍带性别词（下游靠它判断性别有没有写进画面）', () => {
  const a = P.buildPortraitAppearance({});
  assert.match(a, /\b(girl|boy|woman|man)\b/i);
  const p = P.buildPortraitPromptNatural({});
  assert.match(p, /\b(girl|boy|woman|man)\b/i);
});