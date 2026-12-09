'use strict';

const fs = require('fs');
const path = require('path');

/**
 * 按 conversation_id 维护单调递增的 generation epoch。
 *
 * token 是跨请求/跨进程的代数凭据：只要 invalidate 或更新一代，旧 token 立即失效。
 * epoch 以存档目录 generation.json 为持久化真相；没有存档路径时退化为内存态。
 * 同一存档目录属于同一会话，切换存档也使用该会话最新一代。
 */
const GENERATION_FILE = 'generation.json';
const store = new Map();
const rollbackStore = new Map();

function normalizeConversationId(conversationId) {
  return conversationId === undefined || conversationId === null ? '' : String(conversationId);
}

function generationFile(savePath) {
  return savePath ? path.join(savePath, GENERATION_FILE) : null;
}

/**
 * 读取存档里的代数表。同一存档目录可能被多个会话引用，
 * 因此按 conversation_id 分别记录；顶层 epoch/conversationId 兼容旧格式。
 * @returns {{ epochs: Object<string, number>, rollbacks: Object<string, number> }|null}
 */
function loadPersisted(savePath) {
  const key = generationFile(savePath);
  if (!key) return null;
  try {
    const raw = fs.readFileSync(key, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const epochs = {};
    const rollbacks = {};
    const conversations = parsed.conversations;
    if (conversations && typeof conversations === 'object' && !Array.isArray(conversations)) {
      for (const [id, epoch] of Object.entries(conversations)) {
        if (Number.isSafeInteger(epoch) && epoch >= 0) epochs[String(id)] = epoch;
      }
    }
    const persistedRollbacks = parsed.rollbacks;
    if (persistedRollbacks && typeof persistedRollbacks === 'object' && !Array.isArray(persistedRollbacks)) {
      for (const [id, rb] of Object.entries(persistedRollbacks)) {
        if (Number.isSafeInteger(rb) && rb >= 0) rollbacks[String(id)] = rb;
      }
    }
    const legacyId = parsed.conversationId;
    if (Number.isSafeInteger(parsed.epoch) && parsed.epoch >= 0 && legacyId) {
      const id = String(legacyId);
      epochs[id] = Math.max(epochs[id] || 0, parsed.epoch);
    }
    if (Number.isSafeInteger(parsed.rollbackEpoch) && parsed.rollbackEpoch >= 0 && legacyId) {
      const id = String(legacyId);
      rollbacks[id] = Math.max(rollbacks[id] || 0, parsed.rollbackEpoch);
    }
    return { epochs, rollbacks };
  } catch (err) {
    if (!err || err.code !== 'ENOENT') console.warn('[Generation] generation.json 读取失败，回退内存态:', err && err.message);
    return null;
  }
}

function persist(conversationId, savePath, epoch, rollbackEpoch) {
  const file = generationFile(savePath);
  if (!file) return false;
  try {
    fs.mkdirSync(savePath, { recursive: true });
    const loaded = loadPersisted(savePath) || { epochs: {}, rollbacks: {} };
    loaded.epochs[String(conversationId)] = epoch;
    loaded.rollbacks[String(conversationId)] = rollbackEpoch;
    fs.writeFileSync(file, JSON.stringify({
      conversationId: String(conversationId),
      epoch,
      rollbackEpoch,
      conversations: loaded.epochs,
      rollbacks: loaded.rollbacks,
    }, null, 2) + '\n', 'utf8');
    return true;
  } catch (err) {
    // 只读目录不能阻止本次进程内的失效判断；下次 begin 仍会从旧文件恢复较低 epoch。
    console.warn('[Generation] generation.json 写入失败，保留内存态:', err && err.message);
    return false;
  }
}

/**
 * 开始新一代生成。round 仅作为调用方上下文，不参与新旧判断。
 * - `epoch` 每轮递增，用于前台流式生成的单飞判定（isCurrent）；
 * - `rollbackEpoch` 仅在 invalidate（中止/删楼/重生成/清空会话）时递增，
 *   用于后台媒体/记录员任务：正常快速进入下一轮不会误杀上一轮在途后台任务。
 * 返回 { conversationId, epoch, rollbackEpoch, round? }；无 savePath 时只更新内存。
 */
function beginGeneration(conversationId, savePath, round) {
  const id = normalizeConversationId(conversationId);
  if (!id) throw new TypeError('conversationId is required');
  const persisted = loadPersisted(savePath);
  const persistedEpoch = persisted && Number.isSafeInteger(persisted.epochs[id]) ? persisted.epochs[id] : 0;
  const persistedRollback = persisted && Number.isSafeInteger(persisted.rollbacks[id]) ? persisted.rollbacks[id] : 0;
  const nextEpoch = Math.max(store.get(id) || 0, persistedEpoch) + 1;
  const curRollback = Math.max(rollbackStore.get(id) || 0, persistedRollback);
  store.set(id, nextEpoch);
  rollbackStore.set(id, curRollback);
  persist(id, savePath, nextEpoch, curRollback);
  const token = { conversationId: id, epoch: nextEpoch };
  if (round !== undefined && round !== null) token.round = round;
  Object.defineProperty(token, 'rollbackEpoch', { value: curRollback, enumerable: false });
  return Object.freeze(token);
}

/** token 是否仍是对应会话的最新前台生成代际。 */
function isCurrent(token) {
  if (!token || typeof token !== 'object') return false;
  const id = normalizeConversationId(token.conversationId);
  if (!id) return false;
  return token.epoch === store.get(id);
}

/**
 * token 所属时间线是否尚未被中止/回滚/重生成/清空作废。
 * 正常进入下一轮不会使旧轮次的后台任务失效；只有 invalidate 才会作废。
 */
function isRollbackValid(token) {
  if (!token || typeof token !== 'object') return false;
  const id = normalizeConversationId(token.conversationId);
  if (!id) return false;
  if (!rollbackStore.has(id)) return false;
  if (!Number.isSafeInteger(token.rollbackEpoch)) return isCurrent(token);
  return token.rollbackEpoch === rollbackStore.get(id);
}

/**
 * 使该会话全部旧前台与后台任务失效，返回新的当前 token。
 * 同时递增 epoch 与 rollbackEpoch；传入 savePath 时把新代数持久化。
 */
function invalidate(token, savePath) {
  const id = normalizeConversationId(token && token.conversationId);
  if (!id) throw new TypeError('token.conversationId is required');
  const persisted = loadPersisted(savePath);
  const persistedEpoch = persisted && Number.isSafeInteger(persisted.epochs[id]) ? persisted.epochs[id] : 0;
  const persistedRollback = persisted && Number.isSafeInteger(persisted.rollbacks[id]) ? persisted.rollbacks[id] : 0;
  const nextEpoch = Math.max(store.get(id) || 0, persistedEpoch) + 1;
  const nextRollback = Math.max(rollbackStore.get(id) || 0, persistedRollback) + 1;
  store.set(id, nextEpoch);
  rollbackStore.set(id, nextRollback);
  persist(id, savePath, nextEpoch, nextRollback);
  const nextToken = { conversationId: id, epoch: nextEpoch };
  Object.defineProperty(nextToken, 'rollbackEpoch', { value: nextRollback, enumerable: false });
  return Object.freeze(nextToken);
}

module.exports = {
  GENERATION_FILE,
  beginGeneration,
  isCurrent,
  isRollbackValid,
  invalidate,
};