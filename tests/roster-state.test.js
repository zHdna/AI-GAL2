'use strict';
// 名册状态机回归（2026-12-06）：
//   ① 名册落盘必须按磁盘现状合并 —— 复用总存档头像后，用旧快照整表回写会把真实头像覆盖成 pending，
//      而这一刻 reusedFromMaster 又是 true，于是这一轮不生图，头像永远停在 pending；
//   ② 'failed' 只是**冷却态**，不是终态；pending 防抖 30 分钟保留。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const H = require('../server/utils/rosterState');

function tmpSave(roster) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aigal-roster-'));
  if (roster !== undefined) fs.writeFileSync(path.join(dir, 'character_roster.json'), JSON.stringify(roster), 'utf8');
  return dir;
}

test('readRosterFile：缺失/坏 JSON/空路径 一律当空表', () => {
  const empty = tmpSave();
  assert.deepEqual(H.readRosterFile(empty), {});
  const bad = tmpSave();
  fs.writeFileSync(path.join(bad, 'character_roster.json'), '{oops', 'utf8');
  assert.deepEqual(H.readRosterFile(bad), {});
  assert.deepEqual(H.readRosterFile(''), {});
  const ok = tmpSave({ 诺诺: { avatar: 'nowi_1.jpg' } });
  assert.equal(H.readRosterFile(ok).诺诺.avatar, 'nowi_1.jpg');
  fs.rmSync(empty, { recursive: true, force: true });
  fs.rmSync(bad, { recursive: true, force: true });
  fs.rmSync(ok, { recursive: true, force: true });
});

test('真实头像与占位标记：有真图就不再请求，NPCF 仍算无头像', () => {
  assert.equal(H.avatarRequestAllowed({ avatar: 'nowi_1.jpg' }), false);
  assert.equal(H.avatarRequestAllowed({ avatar: 'pending' }), true);
  assert.equal(H.avatarRequestAllowed({ avatar: 'NPCF' }), true);
  assert.equal(H.avatarRequestAllowed({ avatar: '' }), true);
  assert.equal(H.avatarRequestAllowed(null), true);
});

test('pending 防抖 30 分钟：新鲜的不重发，过期的重发', () => {
  const now = Date.now();
  const fresh = new Date(now - 60 * 1000).toISOString();
  const stale = new Date(now - (H.PENDING_STALE_MS + 60 * 1000)).toISOString();
  assert.equal(H.avatarRequestAllowed({ avatar: 'pending', generated_at: fresh }), false);
  assert.equal(H.avatarRequestAllowed({ avatar: 'pending', generated_at: stale }), true);
});

test('failed 是冷却态而非终态：15 分钟后可重试（旧数据只有 generated_at 也算）', () => {
  const now = Date.now();
  const fresh = new Date(now - 60 * 1000).toISOString();
  const old = new Date(now - (H.AVATAR_FAILED_RETRY_MS + 60 * 1000)).toISOString();
  assert.equal(H.avatarRequestAllowed({ avatar: 'failed', failed_at: fresh }), false);
  assert.equal(H.avatarRequestAllowed({ avatar: 'failed', failed_at: old }), true);
  assert.equal(H.avatarRequestAllowed({ avatar: 'failed', generated_at: old }), true);
});

test('登场 CG 产物探测：画廊里按角色名匹配，查不到才允许重发', () => {
  const dir = tmpSave();
  fs.writeFileSync(path.join(dir, 'cg_gallery.json'), JSON.stringify([
    { filename: 'a.jpg', character: '诺诺' },
    { filename: 'b.jpg', character: '(The Age of the Grand Universe)大宇宙时代2.11' },
  ]), 'utf8');
  assert.equal(H.characterHasCgProduct(dir, '诺诺'), true);
  assert.equal(H.characterHasCgProduct(dir, '莫拉'), false);
  assert.equal(H.characterHasCgProduct(dir, ''), false);
  fs.rmSync(dir, { recursive: true, force: true });
});