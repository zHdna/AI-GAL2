'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

const store = require('../server/utils/brainStore.js');
const turnState = require('../server/utils/turnState.js');

function withEnv(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-state-test-'));
  const savePath = path.join(root, 'saves', 'game0001', 'save0001');
  const db = new Database(path.join(root, 'data.db'));
  db.exec(`
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      character_id TEXT,
      world_state TEXT,
      nsfw_hold INTEGER DEFAULT 0,
      nsfw_active INTEGER DEFAULT 0,
      nsfw_hold_quiet INTEGER DEFAULT 0,
      updated_at TEXT
    );
    CREATE TABLE characters (id TEXT PRIMARY KEY, name TEXT);
  `);
  try {
    return run({ savePath, db });
  } finally {
    try { db.close(); } catch (e) {}
    fs.rmSync(root, { recursive: true, force: true });
    assert.equal(fs.existsSync(root), false, '临时目录必须自行清理');
  }
}

function seedConv(db, id, state) {
  db.prepare('INSERT INTO conversations (id, character_id, world_state, nsfw_hold, nsfw_active, nsfw_hold_quiet) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, null, JSON.stringify(state.worldState || {}), state.nsfwHold || 0, state.nsfwActive || 0, state.nsfwHoldQuiet || 0);
}

function readConv(db, id) {
  const row = db.prepare('SELECT world_state, nsfw_hold, nsfw_active, nsfw_hold_quiet FROM conversations WHERE id = ?').get(id);
  return {
    worldState: JSON.parse(row.world_state || '{}'),
    nsfwHold: Number(row.nsfw_hold) || 0,
    nsfwActive: Number(row.nsfw_active) || 0,
    nsfwHoldQuiet: Number(row.nsfw_hold_quiet) || 0,
  };
}

test('captureTurnState 写入 state-NNNN.json 并保存会话状态', () => withEnv(({ savePath, db }) => {
  seedConv(db, 'conv-a', { worldState: { 信任: 3 }, nsfwHold: 1, nsfwActive: 0 });
  const snap = turnState.captureTurnState(db, 'conv-a', savePath, 2, null, null);
  assert.equal(snap.worldState['信任'], 3);
  assert.equal(snap.nsfwHold, 1);
  const file = path.join(savePath, 'brain', 'state-0002.json');
  assert.ok(fs.existsSync(file), '快照文件应落盘');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).worldState, { 信任: 3 });
}));

test('captureTurnState 重试同一轮时保留最早快照，不被新状态覆盖', () => withEnv(({ savePath, db }) => {
  seedConv(db, 'conv-b', { worldState: { 信任: 1 } });
  const first = turnState.captureTurnState(db, 'conv-b', savePath, 1, null, null);
  assert.equal(first.worldState['信任'], 1);
  db.prepare('UPDATE conversations SET world_state = ? WHERE id = ?').run(JSON.stringify({ 信任: 99 }), 'conv-b');
  const second = turnState.captureTurnState(db, 'conv-b', savePath, 1, null, null);
  assert.equal(second.worldState['信任'], 1, '重试必须沿用最早快照');
  const onDisk = JSON.parse(fs.readFileSync(path.join(savePath, 'brain', 'state-0001.json'), 'utf8'));
  assert.equal(onDisk.worldState['信任'], 1);
}));

test('restoreTurnState 回滚 world_state 与 NSFW 标记', () => withEnv(({ savePath, db }) => {
  seedConv(db, 'conv-c', { worldState: { 信任: 1 }, nsfwHold: 0, nsfwActive: 0 });
  turnState.captureTurnState(db, 'conv-c', savePath, 3, null, null);
  db.prepare('UPDATE conversations SET world_state = ?, nsfw_hold = ?, nsfw_active = ?, nsfw_hold_quiet = ? WHERE id = ?')
    .run(JSON.stringify({ 信任: 8 }), 1, 1, 2, 'conv-c');
  assert.equal(turnState.restoreTurnState(db, 'conv-c', savePath, 3), true);
  const after = readConv(db, 'conv-c');
  assert.deepEqual(after.worldState, { 信任: 1 });
  assert.equal(after.nsfwHold, 0);
  assert.equal(after.nsfwActive, 0);
  assert.equal(after.nsfwHoldQuiet, 0, 'hold 保险丝计数也必须随快照回滚');
}));

test('restoreTurnState 无快照且未传 snapshot 时安全返回 false', () => withEnv(({ savePath, db }) => {
  seedConv(db, 'conv-d', { worldState: { 信任: 2 } });
  assert.equal(turnState.restoreTurnState(db, 'conv-d', savePath, 5), false);
  assert.deepEqual(readConv(db, 'conv-d').worldState, { 信任: 2 });
}));

test('restoreTurnState 接受调用方显式传入的快照', () => withEnv(({ savePath, db }) => {
  seedConv(db, 'conv-e', { worldState: { 信任: 7 } });
  const ok = turnState.restoreTurnState(db, 'conv-e', savePath, 4, { worldState: { 信任: 0 }, nsfwHold: 2, nsfwActive: 1, nsfwHoldQuiet: 3 });
  assert.equal(ok, true);
  const after = readConv(db, 'conv-e');
  assert.deepEqual(after.worldState, { 信任: 0 });
  assert.equal(after.nsfwHold, 2);
  assert.equal(after.nsfwActive, 1);
  assert.equal(after.nsfwHoldQuiet, 3);
}));

test('restoreAfterRemainingRounds 按剩余轮次定位到下一轮快照', () => withEnv(({ savePath, db }) => {
  seedConv(db, 'conv-f', { worldState: { 信任: 1 } });
  turnState.captureTurnState(db, 'conv-f', savePath, 1, null, null);
  db.prepare('UPDATE conversations SET world_state = ? WHERE id = ?').run(JSON.stringify({ 信任: 2 }), 'conv-f');
  turnState.captureTurnState(db, 'conv-f', savePath, 2, null, null);
  db.prepare('UPDATE conversations SET world_state = ? WHERE id = ?').run(JSON.stringify({ 信任: 3 }), 'conv-f');
  turnState.captureTurnState(db, 'conv-f', savePath, 3, null, null);
  db.prepare('UPDATE conversations SET world_state = ? WHERE id = ?').run(JSON.stringify({ 信任: 4 }), 'conv-f');
  // 保留 1 轮后截断 → 应恢复到第 2 轮开始前的快照（信任=2）
  assert.equal(turnState.restoreAfterRemainingRounds(db, 'conv-f', savePath, 1), true);
  assert.equal(readConv(db, 'conv-f').worldState['信任'], 2);
}));

test('round 非法或缺失时 capture/restore 都不写入任何文件', () => withEnv(({ savePath, db }) => {
  seedConv(db, 'conv-g', { worldState: { 信任: 5 } });
  assert.equal(turnState.captureTurnState(db, 'conv-g', savePath, 0, null, null), null);
  assert.equal(turnState.captureTurnState(db, 'conv-g', savePath, -1, null, null), null);
  assert.equal(turnState.captureTurnState(db, '', savePath, 1, null, null), null);
  assert.equal(turnState.restoreTurnState(db, 'conv-g', savePath, 0), false);
  const dir = path.join(savePath, 'brain');
  assert.equal(fs.existsSync(dir), false, 'brain 目录不应被创建');
  assert.deepEqual(readConv(db, 'conv-g').worldState, { 信任: 5 });
}));

test('clearRound 同时清理该轮状态快照', () => withEnv(({ savePath }) => {
  store.writeStory(savePath, 1, { content: '正文一' });
  store.writeStateSnapshot(savePath, 1, { worldState: { 信任: 1 } });
  assert.ok(fs.existsSync(path.join(savePath, 'brain', 'state-0001.json')));
  store.clearRound(savePath, 1);
  assert.equal(fs.existsSync(path.join(savePath, 'brain', 'state-0001.json')), false, '清轮必须删快照');
}));

test('四位以上轮次编号的快照文件名保持可读', () => withEnv(({ savePath }) => {
  assert.equal(store.stateName(7), 'state-0007.json');
  assert.equal(store.stateName(12345), 'state-12345.json');
  store.writeStateSnapshot(savePath, 12345, { worldState: {} });
  assert.ok(fs.existsSync(path.join(savePath, 'brain', 'state-12345.json')));
  assert.deepEqual(store.readStateSnapshot(savePath, 12345), { worldState: {} });
}));

test('captureTurnState 原样快照名册文本，restore 逐字节回滚', () => withEnv(({ savePath, db }) => {
  seedConv(db, 'conv-roster-a', { worldState: { 信任: 1 } });
  fs.mkdirSync(savePath, { recursive: true });
  const rosterPath = path.join(savePath, 'character_roster.json');
  const rosterText = '{\r\n  "诺诺": { "avatar": "old.png", "备注": "保留空白与顺序" }\r\n}\r\n';
  fs.writeFileSync(rosterPath, rosterText, 'utf8');
  const snap = turnState.captureTurnState(db, 'conv-roster-a', savePath, 1, null, null);
  assert.equal(snap.rosterText, rosterText, '必须是磁盘原文，不是 JSON 重新序列化结果');
  const onDisk = JSON.parse(fs.readFileSync(path.join(savePath, 'brain', 'state-0001.json'), 'utf8'));
  assert.equal(onDisk.rosterText, rosterText, '名册原文必须随快照落盘');
  fs.writeFileSync(rosterPath, '{"诺诺":{"avatar":"new.png"}}', 'utf8');
  assert.equal(turnState.restoreTurnState(db, 'conv-roster-a', savePath, 1), true);
  assert.equal(fs.readFileSync(rosterPath, 'utf8'), rosterText);
}));

test('名册缺失时快照 rosterText 为 null，回滚删除期间新建的名册', () => withEnv(({ savePath, db }) => {
  seedConv(db, 'conv-roster-b', { worldState: {} });
  const snap = turnState.captureTurnState(db, 'conv-roster-b', savePath, 1, null, null);
  assert.equal(snap.rosterText, null);
  fs.mkdirSync(savePath, { recursive: true });
  const rosterPath = path.join(savePath, 'character_roster.json');
  fs.writeFileSync(rosterPath, '{"新角色":{"avatar":"new.png"}}', 'utf8');
  assert.equal(turnState.restoreTurnState(db, 'conv-roster-b', savePath, 1), true);
  assert.equal(fs.existsSync(rosterPath), false, '回滚到没有名册的时点应移除新建文件');
  assert.equal(turnState.restoreTurnState(db, 'conv-roster-b', savePath, 1), true, '重复回滚应幂等');
}));

test('旧快照没有 rosterText 时保持当前名册不变（向后兼容）', () => withEnv(({ savePath, db }) => {
  seedConv(db, 'conv-roster-c', { worldState: { 信任: 2 } });
  store.writeStateSnapshot(savePath, 2, { worldState: { 信任: 2 } });
  fs.mkdirSync(savePath, { recursive: true });
  const rosterPath = path.join(savePath, 'character_roster.json');
  const current = '{"诺诺":{"avatar":"current.png"}}';
  fs.writeFileSync(rosterPath, current, 'utf8');
  assert.equal(turnState.restoreTurnState(db, 'conv-roster-c', savePath, 2), true);
  assert.equal(fs.readFileSync(rosterPath, 'utf8'), current);
}));