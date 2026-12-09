/**
 * rosterState.js — 名册（character_roster.json）的状态机工具。
 *
 * 为什么独立成模块
 * ----------------
 * 2026-12-06 的两起缺陷都出在「名册状态被当成真相」：
 *   ① 落盘时用本轮开头的**旧快照**整表回写，把刚复用进来的真实头像覆盖成 `pending`；
 *   ② `failed` 被当成**终态**（两处直接 skip），一次 ComfyUI 抖动 = 角色永久没有头像。
 * 这些判定散在 chat.js 的 7000 行里没法单测，所以抽出来 —— 纯函数/只读文件，
 * 不读数据库、不发请求，回归测试可以直接打。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { ROSTER_FILE, AVATAR_FAILED_RETRY_MS, DEBUT_CG_RETRY_MS, DEBUT_CG_RECOVER_WINDOW_MS } = require('../constants');
const savePaths = require('../savePaths');

// pending 防抖：刚请求过头像的 30 分钟内不重复请求（别的流程可能正在生图）。
const PENDING_STALE_MS = 30 * 60 * 1000;

/**
 * 读名册文件（任何异常都当空表）。
 * ⚠️ 落盘前**必须重读**：本轮开头的内存快照已经过期 —— 并发流程（复用总存档头像、
 * images.js 写头像、登场 CG 打标记）都会改这个文件，拿快照整表回写会把它们抹掉。
 */
function readRosterFile(savePath) {
  try {
    if (!savePath) return {};
    const p = path.join(savePath, ROSTER_FILE);
    if (!fs.existsSync(p)) return {};
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    return (j && typeof j === 'object' && !Array.isArray(j)) ? j : {};
  } catch (err) { return {}; }
}

/**
 * 该名册条目现在能不能再请求头像：
 *   · 有真实头像 → 不请求；
 *   · `pending` → 30 分钟内不重复请求（防抖），过期才重发；
 *   · `failed` → 只是**冷却态**，15 分钟后可重试（历史数据只有 generated_at 也能算）；
 *   · `NPCF` 占位 / 空串 → 直接可请求。
 */
function avatarRequestAllowed(entry) {
  const av = entry && entry.avatar ? String(entry.avatar) : '';
  if (savePaths.hasRealAvatar(av)) return false;
  const now = Date.now();
  if (av === 'failed') {
    const at = Date.parse(entry.failed_at || entry.generated_at || '') || 0;
    return !at || (now - at) > AVATAR_FAILED_RETRY_MS;
  }
  if (av === 'pending') {
    const at = Date.parse(entry.generated_at || '') || 0;
    return !at || (now - at) > PENDING_STALE_MS;
  }
  return true;
}

/**
 * 这个角色是否已经有 CG 产物 —— 登场 CG 的去重判据。
 * `debut_cg` 标记是**乐观打上的**（fetch 回 200 pending 就算成功），所以只认画廊记录。
 */
function characterHasCgProduct(savePath, name) {
  try {
    if (!savePath || !name) return false;
    const gp = path.join(savePath, 'cg_gallery.json');
    if (!fs.existsSync(gp)) return false;
    const g = JSON.parse(fs.readFileSync(gp, 'utf8'));
    return Array.isArray(g) && g.some(e => e && String(e.character || '') === String(name));
  } catch (err) { return false; }
}

module.exports = {
  PENDING_STALE_MS, AVATAR_FAILED_RETRY_MS, DEBUT_CG_RETRY_MS, DEBUT_CG_RECOVER_WINDOW_MS,
  readRosterFile, avatarRequestAllowed, characterHasCgProduct,
};