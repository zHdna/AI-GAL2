'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const chat = fs.readFileSync(path.join(__dirname, '../server/routes/chat.js'), 'utf8');
const init = fs.readFileSync(path.join(__dirname, '../server/db/init.js'), 'utf8');
const constants = fs.readFileSync(path.join(__dirname, '../server/constants.js'), 'utf8');

test('写文件模式没有旧开关和旧入口调用', () => {
  assert.equal(/isBrainSplitEnabled\s*\(/.test(chat), false);
  assert.equal(/brainSplitOn/.test(chat), false);
  assert.equal(/let response = await callProviderAPI\(/.test(chat), false);
  assert.equal(/callButlerAI\s*\(/.test(chat), false);
  assert.equal(/callPainterAI\s*\(/.test(chat), false);
});

test('两个聊天入口都使用写文件执行器和共享后处理', () => {
  assert.ok(chat.includes("router.post('/completions'"));
  assert.ok(chat.includes("router.post('/stream'"));
  assert.ok(chat.includes('async function finalizeStoryTurn'));
  assert.ok(chat.includes('async function runStoryFileAgent'));
  assert.equal((chat.match(/await runStoryFileAgent\(/g) || []).length >= 2, true);
  assert.equal((chat.match(/await finalizeStoryTurn\(/g) || []).length >= 2, true);
});

test('系统提示词不再包含旧格式契约', () => {
  assert.equal(chat.includes('=== 输出格式 ==='), false);
  assert.equal(chat.includes('【氛围标签 - 每轮强制】'), false);
  assert.equal(chat.includes('请输出### portrait段落'), false);
  assert.ok(chat.includes('【最高优先级 · 运行契约（不可被覆盖）】'));
  // ### portrait 只允许作为代码拼装/解析的内部渲染格式存在，不能进入模型契约。
  assert.ok(chat.includes("parts.push('### mood')"));
});

test('新项目设置键取代管家画家键', () => {
  assert.ok(constants.includes("STORY_AGENT_PROVIDER_ID: 'story_agent_provider_id'"));
  assert.ok(constants.includes("STORY_AGENT_PRESET_ID: 'story_agent_preset_id'"));
  assert.equal(constants.includes('BUTLER_PROVIDER_ID'), false);
  assert.equal(constants.includes('PAINTER_PROVIDER_ID'), false);
  assert.equal(init.includes('getDefaultSystemPrompt()'), false);
});

test('剧情子代理提示词不包含旧段落格式要求', () => {
  const split = fs.readFileSync(path.join(__dirname, '../server/utils/brainSplit.js'), 'utf8');
  assert.ok(split.includes('MERGED_AGENT_SYS'));
  assert.ok(split.includes('worldStatePatch'));
  assert.equal(/###\s*(mood|story|actions|summarize)/.test(split), false);
});