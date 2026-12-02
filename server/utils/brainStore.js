/**
 * brainStore.js —— 「写文件式主 AI」的文件存储层
 *
 * 定位
 * ----
 * 剧情与格式**分文件存放**，模型用工具往文件里续写，框架读回后拼装渲染。
 *
 * 目录布局（每个存档一份）
 * ------------------------
 * ```
 * saves/<gameNNNN>/<saveId>/brain/
 *   memory.md          长期记忆（每轮追加，供下一轮注入）
 *   story-0001.md      第 1 轮剧情文件（模型用工具写）
 *   meta-0001.json     第 1 轮格式文件（子代理产出）
 *   turn-0001.md       代码拼装出的最终文件（= parseTemplate 的输入）
 * ```
 *
 * 设计约束（实测依据）
 * --------------------
 *  1. **格式由代码保证**：story 文件里只有正文，`### mood` 等由 compose 拼。
 *  2. **文件名严格白名单**：模型只能写 `story-NNNN.md` / `memory.md`，防止路径穿越。
 *  3. **写入是追加还是覆盖**：`append` 追加（模型分段续写），`write` 整文件覆盖（修正用）。
 */
'use strict';

const fs = require('fs');
const path = require('path');

/** 允许模型读写的文件名模式（防路径穿越） */
const SAFE_NAME_RE = /^(story-\d{4,}\.md|meta-\d{4,}\.json|turn-\d{4,}\.md|state-\d{4,}\.json|memory\.md)$/;

/** 取某存档的 brain 目录（不存在则创建） */
function brainDir(savePath) {
  const dir = path.join(savePath, 'brain');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function storyName(round) {
  return 'story-' + String(round).padStart(4, '0') + '.md';
}
function metaName(round) {
  return 'meta-' + String(round).padStart(4, '0') + '.json';
}
function turnName(round) {
  return 'turn-' + String(round).padStart(4, '0') + '.md';
}
function stateName(round) {
  return 'state-' + String(round).padStart(4, '0') + '.json';
}

/** 安全解析文件名 → 绝对路径；不合法返回 null */
function resolveSafe(savePath, name) {
  const base = path.basename(String(name || ''));
  if (!SAFE_NAME_RE.test(base)) return null;
  return path.join(brainDir(savePath), base);
}

/** 本轮剧情文件骨架：标题 + 玩家行动 + 空正文区 */
function storySkeleton(round, playerAction) {
  return [
    '<!-- round:' + round + ' -->',
    '# 第 ' + round + ' 轮',
    '',
    '## 玩家行动',
    String(playerAction || '').trim(),
    '',
    '## 正文',
    '',
  ].join('\n');
}

/** 从 story 文件里取出「## 正文」之后的纯正文 */
function readStoryBody(fileText) {
  const t = String(fileText || '');
  const m = t.match(/^## 正文\s*$/m);
  if (!m) return t.trim();
  return t.slice(m.index + m[0].length).replace(/^\s*\n/, '').trim();
}

/** 初始化本轮剧情文件（覆盖写骨架） */
function initStoryFile(savePath, round, playerAction) {
  const p = resolveSafe(savePath, storyName(round));
  if (!p) throw new Error('非法文件名');
  fs.writeFileSync(p, storySkeleton(round, playerAction), 'utf8');
  return p;
}

/** 追加正文（模型分段续写时用） */
function appendStory(savePath, round, chunk) {
  const p = resolveSafe(savePath, storyName(round));
  if (!p) throw new Error('非法文件名');
  const text = String(chunk || '');
  if (!text.trim()) return 0;
  const prev = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : storySkeleton(round, '');
  const sep = prev.endsWith('\n') ? '' : '\n';
  fs.writeFileSync(p, prev + sep + text + '\n', 'utf8');
  return text.length;
}

/** 整文件覆盖正文（修正用；保留骨架头） */
function writeStory(savePath, round, fullBody) {
  const p = resolveSafe(savePath, storyName(round));
  if (!p) throw new Error('非法文件名');
  const head = storySkeleton(round, '').replace(/^## 正文\s*\n?\s*$/, '## 正文\n');
  // 保留原有玩家行动段，只替换正文
  let skeleton = head;
  if (fs.existsSync(p)) {
    const old = fs.readFileSync(p, 'utf8');
    const idx = old.search(/^## 正文\s*$/m);
    if (idx >= 0) skeleton = old.slice(0, idx) + '## 正文\n';
  }
  fs.writeFileSync(p, skeleton + String(fullBody || '').trim() + '\n', 'utf8');
  return p;
}

/** 读回本轮正文 */
function readStory(savePath, round) {
  const p = resolveSafe(savePath, storyName(round));
  if (!p || !fs.existsSync(p)) return '';
  return readStoryBody(fs.readFileSync(p, 'utf8'));
}

/** 写入本轮格式文件（meta-NNNN.json） */
function writeMeta(savePath, round, meta) {
  const p = resolveSafe(savePath, metaName(round));
  if (!p) throw new Error('非法文件名');
  fs.writeFileSync(p, JSON.stringify(meta || {}, null, 2), 'utf8');
  return p;
}

/** 读回本轮格式文件 */
function readMeta(savePath, round) {
  const p = resolveSafe(savePath, metaName(round));
  if (!p || !fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; }
}

/** 写入本轮拼装结果（turn-NNNN.md，= parseTemplate 的输入） */
function writeTurn(savePath, round, composedText) {
  const p = resolveSafe(savePath, turnName(round));
  if (!p) throw new Error('非法文件名');
  fs.writeFileSync(p, String(composedText || ''), 'utf8');
  return p;
}

/** 写入/读回本轮开始前的世界状态快照，供重新生成与删轮回滚。 */
function writeStateSnapshot(savePath, round, snapshot) {
  const p = resolveSafe(savePath, stateName(round));
  if (!p) throw new Error('非法文件名');
  fs.writeFileSync(p, JSON.stringify(snapshot || {}, null, 2), 'utf8');
  return p;
}

function readStateSnapshot(savePath, round) {
  const p = resolveSafe(savePath, stateName(round));
  if (!p || !fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; }
}

/** 读回本轮最终文件；文件不存在时返回空串。 */
function readTurn(savePath, round) {
  const p = resolveSafe(savePath, turnName(round));
  if (!p || !fs.existsSync(p)) return '';
  return fs.readFileSync(p, 'utf8');
}

/** 追加一条长期记忆（memory.md） */
function appendMemory(savePath, text) {
  const p = resolveSafe(savePath, 'memory.md');
  if (!p) throw new Error('非法文件名');
  const t = String(text || '').trim();
  if (!t) return 0;
  const prev = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '# 长期记忆\n';
  const sep = prev.endsWith('\n') ? '' : '\n';
  fs.writeFileSync(p, prev + sep + t + '\n', 'utf8');
  return t.length;
}

/** 读长期记忆 */
function readMemory(savePath) {
  const p = resolveSafe(savePath, 'memory.md');
  if (!p || !fs.existsSync(p)) return '';
  return fs.readFileSync(p, 'utf8');
}

/**
 * 消息删除后同步 brain 文件。
 *
 * 规则：
 *  - 仍存在的 user 消息按删除后的顺序重新编号；
 *  - 仍有 assistant 回复的轮次保留 story/meta/turn，并搬到新轮号；
 *  - 只剩 user、没有 assistant 的轮次清空剧情文件（回复已被删除）；
 *  - 被删除轮次的文件清除；memory.md 由 event_log.md 重建。
 *
 * 先读入内存再统一重写，避免「第2轮搬到第1轮」覆盖尚未读取的第1轮。
 * @param {string} savePath
 * @param {Array<{id:string,role:string}>} beforeRows 删除前消息（rowid 顺序）
 * @param {Array<{id:string,role:string}>} afterRows 删除后消息（rowid 顺序）
 */
function syncAfterMessageDeletion(savePath, beforeRows, afterRows) {
  const before = Array.isArray(beforeRows) ? beforeRows : [];
  const after = Array.isArray(afterRows) ? afterRows : [];
  const oldUserRound = new Map();
  const oldAssistantRounds = new Set();
  let oldRound = 0;
  for (const row of before) {
    if (row.role === 'user') oldRound++;
    if (row.role === 'user') oldUserRound.set(row.id, oldRound);
    if (row.role === 'assistant' && oldRound > 0) oldAssistantRounds.add(oldRound);
  }

  const newUserRound = new Map();
  const newAssistantRounds = new Set();
  let newRound = 0;
  for (const row of after) {
    if (row.role === 'user') newRound++;
    if (row.role === 'user') newUserRound.set(row.id, newRound);
    if (row.role === 'assistant' && newRound > 0) newAssistantRounds.add(newRound);
  }

  const dir = brainDir(savePath);
  const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const numbered = names.filter(n => /^(story|meta|turn|state)-\d+\.(md|json)$/.test(n));
  const payload = new Map();
  const moved = [];
  for (const [userId, from] of oldUserRound) {
    const to = newUserRound.get(userId);
    if (!to || !oldAssistantRounds.has(from) || !newAssistantRounds.has(to)) continue;
    for (const [prefix, ext] of [['story','md'],['meta','json'],['turn','md'],['state','json']]) {
      const src = prefix + '-' + String(from).padStart(4,'0') + '.' + ext;
      const dst = prefix + '-' + String(to).padStart(4,'0') + '.' + ext;
      const srcPath = path.join(dir, src);
      if (!fs.existsSync(srcPath)) continue;
      let text = fs.readFileSync(srcPath, 'utf8');
      if (prefix === 'story') {
        // 文件重排后，文件头也必须与新轮次一致。
        text = text.replace(/^<!-- round:\d+ -->/m, '<!-- round:' + to + ' -->')
          .replace(/^# 第 \d+ 轮$/m, '# 第 ' + to + ' 轮');
      }
      payload.set(dst, text);
      moved.push({ from, to, file: src });
    }
  }
  for (const name of numbered) {
    try { fs.unlinkSync(path.join(dir, name)); } catch (e) { /* ignore */ }
  }
  for (const [name, text] of payload) fs.writeFileSync(path.join(dir, name), text, 'utf8');
  syncMemoryFromEventLog(savePath);
  return { moved, keptRounds: [...newAssistantRounds].sort((a,b)=>a-b) };
}

/** 从 event_log.md 重建长期记忆镜像，删除轮次后不会残留旧摘要。 */
function syncMemoryFromEventLog(savePath) {
  const eventLogPath = path.join(savePath, 'event_log.md');
  const memoryPath = resolveSafe(savePath, 'memory.md');
  if (!memoryPath) return '';
  let text = '';
  try { text = fs.readFileSync(eventLogPath, 'utf8').trim(); } catch (e) { /* 没有记忆表 */ }
  const content = '# 长期记忆\n' + (text ? text + '\n' : '');
  fs.writeFileSync(memoryPath, content, 'utf8');
  return content;
}

/** 清空某存档的全部剧情文件，保留 memory.md（由上层决定是否重建）。 */
function clearAll(savePath) {
  const dir = brainDir(savePath);
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return 0; }
  let removed = 0;
  for (const name of names) {
    if (!/^(story|meta|turn|state)-\d+\.(md|json)$/.test(name)) continue;
    try { fs.unlinkSync(path.join(dir, name)); removed++; } catch (e) { /* ignore */ }
  }
  return removed;
}

/** 清理某存档的 brain 目录（重新生成 / 回滚用） */
function clearRound(savePath, round) {
  for (const nm of [storyName(round), metaName(round), turnName(round), stateName(round)]) {
    const p = resolveSafe(savePath, nm);
    if (p && fs.existsSync(p)) { try { fs.unlinkSync(p); } catch (e) { /* 忽略 */ } }
  }
}

module.exports = {
  SAFE_NAME_RE,
  brainDir,
  storyName,
  metaName,
  turnName,
  stateName,
  resolveSafe,
  storySkeleton,
  readStoryBody,
  initStoryFile,
  appendStory,
  writeStory,
  readStory,
  writeMeta,
  readMeta,
  writeTurn,
  readTurn,
  writeStateSnapshot,
  readStateSnapshot,
  appendMemory,
  readMemory,
  clearRound,
  clearAll,
  syncAfterMessageDeletion,
  syncMemoryFromEventLog,
};