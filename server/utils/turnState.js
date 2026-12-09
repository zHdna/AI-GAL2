'use strict';
const fs = require('fs');
const path = require('path');
const brainStore = require('./brainStore');
const { ROSTER_FILE } = require('../constants');

function parseJson(raw, fallback) {
  try { return raw ? JSON.parse(raw) : fallback; } catch (e) { return fallback; }
}

function readConversationState(db, conversationId) {
  // nsfw_hold_quiet 也快照/回滚：「连续无信号轮数」是 hold 保险丝的依据，回滚时必须一起还原，
  // 否则回滚到 NSFW 楼层后计数器仍是旧值，可能立刻触发强制解除（或反过来永远解不掉）。
  const row = db.prepare('SELECT world_state, nsfw_hold, nsfw_active, nsfw_hold_quiet FROM conversations WHERE id = ?').get(conversationId) || {};
  return {
    worldState: parseJson(row.world_state, {}),
    nsfwHold: Number(row.nsfw_hold) || 0,
    nsfwActive: Number(row.nsfw_active) || 0,
    nsfwHoldQuiet: Number(row.nsfw_hold_quiet) || 0,
  };
}

function readMvuVariables(character, conv, savePath) {
  if (!savePath) return null;
  try {
    const engine = require('../mvu/engine').getEngine(character, conv);
    if (!engine) return null;
    const latest = engine.store.readState(savePath);
    if (latest) return latest;
    const rounds = engine.store.listRounds(savePath);
    return rounds.length ? rounds[rounds.length - 1].variables : null;
  } catch (e) { return null; }
}

/** 名册按字节原文快照；文件确实不存在时为 null（与空文件区分）。 */
function readRosterText(savePath) {
  if (!savePath) return null;
  try {
    return fs.readFileSync(path.join(savePath, ROSTER_FILE), 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function captureTurnState(db, conversationId, savePath, round, character, conv) {
  if (!conversationId || !savePath || !(Number(round) > 0)) return null;
  // 重试同一轮时保留最早快照，不能把已修改的状态覆盖成新的基线。
  const existing = brainStore.readStateSnapshot(savePath, round);
  if (existing) return existing;
  const state = readConversationState(db, conversationId);
  const snapshot = {
    worldState: state.worldState || {},
    nsfwHold: state.nsfwHold,
    nsfwActive: state.nsfwActive,
    nsfwHoldQuiet: state.nsfwHoldQuiet,
    mvuVariables: readMvuVariables(character, conv, savePath),
    rosterText: readRosterText(savePath),
  };
  brainStore.writeStateSnapshot(savePath, round, snapshot);
  return snapshot;
}

function restoreTurnState(db, conversationId, savePath, round, snapshot) {
  if (!conversationId || !savePath || !(Number(round) > 0)) return false;
  const snap = snapshot || brainStore.readStateSnapshot(savePath, round);
  if (!snap) return false;
  db.prepare('UPDATE conversations SET world_state = ?, nsfw_hold = ?, nsfw_active = ?, nsfw_hold_quiet = ?, updated_at = datetime(\'now\') WHERE id = ?')
    .run(JSON.stringify(snap.worldState || {}), Number(snap.nsfwHold) || 0, Number(snap.nsfwActive) || 0,
      Number(snap.nsfwHoldQuiet) || 0, conversationId);
  // 旧快照没有 rosterText 字段时保持兼容：不猜测、不改动当前名册。
  if (Object.prototype.hasOwnProperty.call(snap, 'rosterText')) {
    const rosterPath = path.join(savePath, ROSTER_FILE);
    if (snap.rosterText === null) {
      try { fs.unlinkSync(rosterPath); } catch (err) { if (!err || err.code !== 'ENOENT') throw err; }
    } else if (typeof snap.rosterText === 'string') {
      fs.mkdirSync(savePath, { recursive: true });
      fs.writeFileSync(rosterPath, snap.rosterText, 'utf8');
    }
  }
  try {
    const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(conversationId);
    const char = conv && conv.character_id ? db.prepare('SELECT * FROM characters WHERE id = ?').get(conv.character_id) : null;
    const engine = require('../mvu/engine').getEngine(char, conv);
    if (engine && savePath) {
      if (snap.mvuVariables) engine.store.writeState(savePath, snap.mvuVariables);
      else {
        try { fs.unlinkSync(path.join(engine.store.mvuDir(savePath), 'state.json')); } catch (err) {}
      }
      const roundsDir = engine.store.roundsDir(savePath);
      if (fs.existsSync(roundsDir)) {
        for (const name of fs.readdirSync(roundsDir)) {
          const m = name.match(/^(\d+)\.json$/);
          if (m && Number(m[1]) >= Number(round)) {
            try { fs.unlinkSync(path.join(roundsDir, name)); } catch (e) {}
          }
        }
      }
    }
  } catch (e) { /* 非 MVU 或旧存档没有快照目录 */ }
  return true;
}

/** 删除/截断后，把状态恢复到“剩余轮次之后”的快照。 */
function restoreAfterRemainingRounds(db, conversationId, savePath, remainingRounds) {
  const nextRound = Number(remainingRounds) + 1;
  return restoreTurnState(db, conversationId, savePath, nextRound);
}

module.exports = {
  readConversationState,
  captureTurnState,
  restoreTurnState,
  restoreAfterRemainingRounds,
};