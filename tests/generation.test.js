'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function freshGeneration() {
  const file = require.resolve('../server/utils/generation.js');
  delete require.cache[file];
  return require('../server/utils/generation.js');
}

function withSave(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-test-'));
  const savePath = path.join(root, 'saves', 'game0001', 'save0001');
  try {
    return run({ root, savePath, file: path.join(savePath, 'generation.json') });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    assert.equal(fs.existsSync(root), false, '临时目录必须自行清理');
  }
}

test('beginGeneration：同会话 epoch 单调递增，round 仅作上下文', () => withSave(({ savePath, file }) => {
  const generation = freshGeneration();
  const first = generation.beginGeneration('conv-a', savePath, 1);
  const second = generation.beginGeneration('conv-a', savePath, 1);
  const third = generation.beginGeneration('conv-a', savePath, 2);
  assert.deepEqual(first, { conversationId: 'conv-a', epoch: 1, round: 1 });
  assert.equal(second.epoch, 2);
  assert.equal(third.epoch, 3);
  assert.equal(third.round, 2);
  assert.equal(generation.isCurrent(first), false);
  assert.equal(generation.isCurrent(second), false);
  assert.equal(generation.isCurrent(third), true);
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.conversationId, 'conv-a');
  assert.equal(onDisk.epoch, 3);
}));

test('不同 conversation_id 的 epoch 互不干扰', () => withSave(({ savePath }) => {
  const generation = freshGeneration();
  const a = generation.beginGeneration('conv-a', savePath);
  const b1 = generation.beginGeneration('conv-b', savePath);
  const b2 = generation.beginGeneration('conv-b', savePath);
  assert.equal(a.epoch, 1);
  assert.equal(b1.epoch, 1);
  assert.equal(b2.epoch, 2);
  assert.equal(generation.isCurrent(a), true);
  assert.equal(generation.isCurrent(b1), false);
  assert.equal(generation.isCurrent(b2), true);
}));

test('invalidate：使该会话所有旧 token 失效，不影响其他会话', () => withSave(({ savePath }) => {
  const generation = freshGeneration();
  const old = generation.beginGeneration('conv-a', savePath);
  const other = generation.beginGeneration('conv-b', savePath);
  const next = generation.invalidate(old, savePath);
  assert.equal(JSON.parse(fs.readFileSync(path.join(savePath, 'generation.json'), 'utf8')).epoch, next.epoch);
  assert.equal(generation.isCurrent(old), false);
  assert.equal(generation.isCurrent(other), true);
  assert.equal(generation.isCurrent(next), true);
  assert.equal(next.epoch, old.epoch + 1);
  assert.equal(generation.isCurrent({ conversationId: 'conv-a', epoch: 0 }), false);
  assert.equal(generation.isCurrent(null), false);
}));

test('重启模拟：清空模块缓存后从 generation.json 恢复 epoch', () => withSave(({ savePath, file }) => {
  let generation = freshGeneration();
  const old = generation.beginGeneration('conv-a', savePath);
  generation.invalidate(old, savePath);
  generation = freshGeneration();
  assert.equal(generation.isCurrent(old), false, '重启后旧 token 不能重新生效');
  const next = generation.beginGeneration('conv-a', savePath);
  assert.equal(next.epoch, 3);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).epoch, 3);
}));

test('尚无 generation.json 时从内存/磁盘缺失状态开始，不伪造旧 token', () => withSave(({ savePath, file }) => {
  const generation = freshGeneration();
  assert.equal(fs.existsSync(file), false);
  assert.equal(generation.isCurrent({ conversationId: 'conv-a', epoch: 1 }), false);
  const token = generation.beginGeneration('conv-a', savePath);
  assert.equal(token.epoch, 1);
  assert.equal(generation.isCurrent(token), true);
}));

test('无 savePath 时纯内存运行，不创建任何文件', () => {
  const generation = freshGeneration();
  const first = generation.beginGeneration('conv-memory');
  const second = generation.beginGeneration('conv-memory');
  assert.equal(second.epoch, first.epoch + 1);
  assert.equal(generation.isCurrent(first), false);
  assert.equal(generation.isCurrent(second), true);
  assert.equal(generation.invalidate(second).epoch, 3);
  assert.equal(generation.isCurrent(second), false);
});

test('损坏的 generation.json 不阻断生成，按新文件重新开始', () => withSave(({ savePath, file }) => {
  fs.mkdirSync(savePath, { recursive: true });
  fs.writeFileSync(file, '{oops', 'utf8');
  const generation = freshGeneration();
  const token = generation.beginGeneration('conv-a', savePath);
  assert.equal(token.epoch, 1);
  assert.equal(generation.isCurrent(token), true);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).epoch, 1);
}));

test('同会话切换存档目录时 epoch 不回退', () => withSave(({ root, savePath }) => {
  const generation = freshGeneration();
  const old = generation.beginGeneration('conv-a', savePath);
  const otherSavePath = path.join(root, 'saves', 'game0002', 'save0001');
  const next = generation.beginGeneration('conv-a', otherSavePath);
  assert.equal(next.epoch, old.epoch + 1, '切存档不能把同会话代数归零');
  assert.equal(generation.isCurrent(old), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(otherSavePath, 'generation.json'), 'utf8')).epoch, next.epoch);
}));
