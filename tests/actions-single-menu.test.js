'use strict';
// 行动选项「只有一个菜单」的回归（2026-12-09）：
//   · 服务端清洗：模型把 `--N、` 写进正文 / 历史时必须被剥掉，只留 `### actions` 段一份；
//   · 前端渲染：segments 分支不得把「正文尾部选项」与 formatted.actions 各渲染一遍。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const storyText = require('../server/utils/storyText.js');

const APP = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');

test('stripSectionMarkers：### actions 段标题与内容一并删除（不再把选项行留进历史）', () => {
  const turn = [
    '### mood',
    'blue',
    '',
    '### story',
    '她停在门口。',
    '',
    '### actions',
    '--1、敲门【成功率 90%】',
    '--2、等待【成功率 70%】',
    '',
    '### summarize',
    '清晨 | 走廊 | 她 | 敲门',
  ].join('\n');
  const out = storyText.stripSectionMarkers(turn);
  assert.equal(out.includes('--1、'), false, '选项行不得残留：' + out);
  assert.equal(out.includes('--2、'), false, '选项行不得残留：' + out);
  assert.equal(out.includes('成功率'), false, '成功率不得残留：' + out);
  assert.ok(out.includes('她停在门口。'), '正文必须保留：' + out);
});

test('stripSectionMarkers：正文末尾（无 ### 段）的选项行同样被剥掉', () => {
  const out = storyText.stripSectionMarkers('她停在门口。\n\n--1、敲门【成功率 90%】\n--2、等待【成功率 70%】');
  assert.equal(out, '她停在门口。');
});

test('stripSectionMarkers：正文中间的编号句不误伤（只砍末尾连续选项行）', () => {
  const body = '请设定你的角色档案：\n1. 姓名：\n2. 性别：\n3. 种族：';
  assert.equal(storyText.stripSectionMarkers(body), body);
  // 正文段内容必须完整保留（mood/status 等段不整段丢弃，避免丢正文）
  const withMood = storyText.stripSectionMarkers('### mood\nrelaxed\n她走进房间。');
  assert.ok(withMood.includes('她走进房间。'));
});

test('stripTrailingActionLines：只砍末尾，返回被删行数', () => {
  const r = storyText.stripTrailingActionLines('她停下。\n--1、甲【成功率 90%】\n--2、乙【成功率 80%】');
  assert.equal(r.text, '她停下。');
  assert.equal(r.removed, 2);
  const none = storyText.stripTrailingActionLines('她停下。');
  assert.equal(none.text, '她停下。');
  assert.equal(none.removed, 0);
});

test('isActionLine：只认带连字符前缀的序号行，正文编号句不误伤', () => {
  assert.equal(storyText.isActionLine('--1、敲门【成功率 90%】'), true);
  assert.equal(storyText.isActionLine('- 1. 等待'), true);
  // 正文里的编号句（无连字符前缀）一律不算选项 —— 开场白的「1. 姓名：」不能被当成选项
  assert.equal(storyText.isActionLine('1. 姓名：'), false);
  assert.equal(storyText.isActionLine('2. 性别：'), false);
  assert.equal(storyText.isActionLine('1、敲门'), false);
  assert.equal(storyText.isActionLine('她停在门口。'), false);
});

test('app.js：segments 分支只渲染一个选项菜单（正式通道优先，兜底互斥）', () => {
  // 兜底通道必须先收集、不就地渲染
  assert.ok(APP.includes('let tailActionLines = [];'), '应声明 tailActionLines 兜底通道');
  assert.ok(APP.includes('if (actionLines.length > 0) tailActionLines = actionLines;'),
    '正文尾部选项行不得就地渲染');
  assert.equal(
    APP.includes('if (actionLines.length > 0) parts.push(renderActionButtons(actionLines));'),
    false,
    '旧的「就地渲染」写法必须已删除（否则就是 4+4=8 个按钮）'
  );
  // 正式通道与兜底必须互斥
  assert.ok(
    /parts\.push\(renderActionButtons\(formatted\.actions\)\);\s*\}\s*else if \(tailActionLines\.length > 0\) \{\s*parts\.push\(renderActionButtons\(tailActionLines\)\);/.test(APP),
    'formatted.actions 与 tailActionLines 必须是 if / else if 互斥'
  );
});

test('app.js：回退分支（无 segments）的防重判据仍在', () => {
  assert.ok(APP.includes('const existingBtns = parts.some(p => p.includes(\'choice-option\'));'),
    '回退分支的 existingBtns 防重必须保留');
});
