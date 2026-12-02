/**
 * Memory Agent Settings Routes
 * Sub-AI for enhanced memory and state variable management
 */
const { Router } = require('express');
const fs = require('fs');
const path = require('path');
const { SETTINGS_ID, EVENT_LOG_FILE, MEMORY_KEYS, APP_KEYS } = require('../constants');
const { callLLM } = require('../utils/llmClient');
const memoryTable = require('../utils/memoryTable');

const DEFAULT_MEMORY_PROMPT = `你是记忆副 AI。请把本轮用户发言与 AI 回复浓缩为一句剧情摘要。
优先保留时间、地点、人物、实际发生的事件及重要物品变化；不要续写或评价。
只输出摘要本身，不要标题、JSON、解释或代码块。`;

function countUserRounds(db, conversationId) {
  // Round numbering is independent of /hide: hidden only controls context visibility.
  return db.prepare("SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND role = 'user'")
    .get(conversationId).n;
}

function latestSave(db, conversationId) {
  return db.prepare('SELECT * FROM saves WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
    .get(conversationId);
}

function memoryError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function cleanSummary(text) {
  return String(text || '')
    .replace(/^```(?:text|markdown)?\s*/i, '')
    .replace(/```\s*$/, '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
    .replace(/\r?\n+/g, ' ')
    .replace(/\|/g, '｜')
    .replace(/^[-*#\s]+/, '')
    .trim();
}

module.exports = (db) => {
  const router = Router();

  // Get memory agent settings
  router.get('/', (req, res) => {
    const row = db.prepare('SELECT * FROM memory_agent_settings WHERE id = ?').get(SETTINGS_ID);
    if (!row) return res.status(404).json({ error: 'Settings not found' });

    // Resolve provider name
    let provider_name = '';
    if (row.provider_id) {
      const provider = db.prepare('SELECT name FROM api_providers WHERE id = ?').get(row.provider_id);
      provider_name = provider ? provider.name : '';
    }

    res.json({ ...row, provider_name });
  });

  // Update memory agent settings
  router.put('/', (req, res) => {
    const { enabled, provider_id, prompt_template, trigger_interval,
      inject_interval, drop_threshold, drop_prompt_enabled } = req.body;

    // N (inject_interval) and M (drop_threshold): M must be a multiple of N.
    let N = parseInt(inject_interval);
    if (Number.isFinite(N) && N >= 1) N = Math.max(1, Math.min(200, N)); else N = null;
    let M = parseInt(drop_threshold);
    if (Number.isFinite(M) && M >= 1 && N) {
      M = Math.max(N, Math.ceil(M / N) * N);   // snap up to the nearest multiple of N
    } else {
      M = null;
    }

    db.prepare(`
      UPDATE memory_agent_settings SET
        enabled = COALESCE(?, enabled),
        provider_id = COALESCE(?, provider_id),
        prompt_template = COALESCE(?, prompt_template),
        trigger_interval = COALESCE(?, trigger_interval),
        inject_interval = COALESCE(?, inject_interval),
        drop_threshold = COALESCE(?, drop_threshold),
        drop_prompt_enabled = COALESCE(?, drop_prompt_enabled),
        last_updated_at = datetime('now')
      WHERE id = ?
    `).run(enabled, provider_id, prompt_template, trigger_interval,
      N, M, drop_prompt_enabled === undefined ? null : (drop_prompt_enabled ? 1 : 0), SETTINGS_ID);

    res.json({ message: 'Memory agent settings updated', inject_interval: N, drop_threshold: M });
  });

  /**
   * Per-round memory status, for the 记忆表格 data-centre pane.
   *
   *   yellow (registered) : the round has a summary line in event_log.md but has not
   *                         been carried into any injection yet
   *   green  (injected)   : the round was included in an injected table
   *   red    (missing)    : the round has no summary — or its summary line is empty /
   *                         malformed. Detects the historical "round 1 was never
   *                         recorded" defect.
   */
  router.get('/memory-status', (req, res) => {
    const { conversation_id } = req.query;
    if (!conversation_id) return res.status(400).json({ error: 'conversation_id required' });

    const save = db.prepare('SELECT * FROM saves WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1').get(conversation_id);
    if (!save) return res.json({ round: 0, entries: [], injectedAt: 0 });

    // Current round == number of user turns (matches chat.js countRounds).
    // NB: no `hidden` filter — hiding floors must not renumber rounds.
    const userTurns = db.prepare(
      "SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND role = 'user'"
    ).get(conversation_id).n;

    const eventLogPath = path.join(save.save_path, EVENT_LOG_FILE);
    let lines = [];
    try {
      lines = fs.readFileSync(eventLogPath, 'utf-8').split('\n').filter(l => l.trim());
    } catch { }

    // Which rounds actually made it into the injected table?
    let injectedAt = 0;
    const injectedRounds = new Set();
    try {
      const conv = db.prepare('SELECT memory_context FROM conversations WHERE id = ?').get(conversation_id);
      const ctx = conv && conv.memory_context ? JSON.parse(conv.memory_context) : {};
      injectedAt = Number(ctx[MEMORY_KEYS.INJECTED_AT]) || 0;
      if (ctx[MEMORY_KEYS.EVENT_LOG]) {
        for (const m of String(ctx[MEMORY_KEYS.EVENT_LOG]).matchAll(/\|\s*(\d+)\s*\|/g)) {
          injectedRounds.add(Number(m[1]));
        }
      }
    } catch { }

    const byRound = new Map();
    for (const line of lines) {
      const mr = line.match(/^第(\d+)轮\s*\|?\s*(.*)$/);
      if (!mr) continue;
      const r = Number(mr[1]);
      const body = (mr[2] || '').trim();
      byRound.set(r, { round: r, text: body, empty: body.length === 0 });
    }

    const entries = [];
    for (let r = 1; r <= userTurns; r++) {
      const rec = byRound.get(r);
      let status;
      if (!rec || rec.empty) status = 'missing';        // red
      else if (injectedRounds.has(r)) status = 'injected'; // green
      else status = 'registered';                        // yellow
      entries.push({ round: r, status, text: rec ? rec.text : '' });
    }

    res.json({ round: userTurns, injectedAt, entries });
  });

  // Get event log + countdown info
  router.get('/event-log', (req, res) => {
    const { conversation_id } = req.query;
    if (!conversation_id) return res.status(400).json({ error: 'conversation_id required' });

    const save = latestSave(db, conversation_id);
    if (!save) return res.json({ log: '', countdown: 0, total: 0 });

    const eventLogPath = path.join(save.save_path, EVENT_LOG_FILE);
    let log = '';
    try { log = fs.readFileSync(eventLogPath, 'utf-8'); } catch { }

    const currentRound = countUserRounds(db, conversation_id);
    const totalMessages = db.prepare('SELECT COUNT(*) as cnt FROM messages WHERE conversation_id = ?').get(conversation_id).cnt;
    const settings = db.prepare('SELECT inject_interval FROM memory_agent_settings WHERE id = ?').get(SETTINGS_ID);
    const interval = Math.max(1, parseInt(settings?.inject_interval, 10) || 20);
    const countdown = interval - (currentRound % interval);

    res.json({ log, countdown: countdown === interval ? 0 : countdown, round: currentRound, total: totalMessages });
  });

  // Save event log back
  router.put('/event-log', (req, res) => {
    const { conversation_id, log } = req.body;
    if (!conversation_id) return res.status(400).json({ error: 'conversation_id required' });

    if (typeof log !== 'string') {
      return res.status(400).json({ error: 'log must be a string' });
    }
    if (log.length > 1024 * 1024) { // 1MB limit
      return res.status(400).json({ error: 'log too large (max 1MB)' });
    }

    const save = latestSave(db, conversation_id);
    if (!save) return res.status(404).json({ error: 'Save not found' });

    const eventLogPath = path.join(save.save_path, EVENT_LOG_FILE);
    fs.writeFileSync(eventLogPath, log, 'utf-8');

    // Rebuild from the authoritative plain-text log, never wrap it in <p class="nowork">.
    // The automatic summarize path remains separate in chat.js; this is a manual edit.
    const currentRound = countUserRounds(db, conversation_id);
    if (log.trim()) memoryTable.writeMemoryContext(db, conversation_id, eventLogPath, currentRound);
    else db.prepare('UPDATE conversations SET memory_context = ? WHERE id = ?').run('{}', conversation_id);

    res.json({ message: 'Event log saved', round: currentRound });
  });

  // Trigger one real memory-agent completion and persist it. This route deliberately
  // does not call the automatic ### summarize writer in chat.js.
  router.post('/trigger', async (req, res) => {
    const { conversation_id, round: requestedRound } = req.body || {};
    try {
      if (!conversation_id) throw memoryError(400, 'conversation_id is required');
      const conversation = db.prepare('SELECT id FROM conversations WHERE id = ?').get(conversation_id);
      if (!conversation) throw memoryError(404, 'Conversation not found');

      const settings = db.prepare('SELECT * FROM memory_agent_settings WHERE id = ?').get(SETTINGS_ID);
      if (!settings || !settings.enabled) throw memoryError(400, '请先在「记忆副 AI」设置中启用手动摘要');

      const currentRound = countUserRounds(db, conversation_id);
      const round = requestedRound === undefined || requestedRound === null || requestedRound === ''
        ? currentRound : parseInt(requestedRound, 10);
      if (!Number.isInteger(round) || round < 1 || round > currentRound) {
        throw memoryError(400, `round 必须是 1~${currentRound} 的整数`);
      }

      const save = latestSave(db, conversation_id);
      if (!save) throw memoryError(404, '该对话还没有存档，无法生成记忆');

      // Use all messages, including hidden ones: /hide affects context only, never round numbering
      // or what happened in the story. rowid is the canonical message order.
      const all = db.prepare(`
        SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY rowid ASC
      `).all(conversation_id);
      let seenUsers = 0;
      const start = all.findIndex(message => {
        if (message.role !== 'user') return false;
        seenUsers += 1;
        return seenUsers === round;
      });
      if (start < 0) throw memoryError(404, `找不到第 ${round} 轮的用户发言`);
      const endRelative = all.slice(start + 1).findIndex(message => message.role === 'user');
      const end = endRelative < 0 ? all.length : start + 1 + endRelative;
      const turn = all.slice(start, end);
      const assistant = turn.filter(message => message.role === 'assistant').at(-1);
      if (!assistant || !String(assistant.content || '').trim()) {
        throw memoryError(409, `第 ${round} 轮尚无 AI 回复，不能生成摘要`);
      }

      let provider = null;
      if (settings.provider_id) {
        provider = db.prepare('SELECT * FROM api_providers WHERE id = ?').get(settings.provider_id);
        if (!provider) throw memoryError(409, '记忆副 AI 选择的供应商不存在，请重新选择');
      } else {
        const main = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(APP_KEYS.MAIN_AI_PROVIDER_ID);
        if (main && main.value) provider = db.prepare('SELECT * FROM api_providers WHERE id = ?').get(main.value);
        if (!provider) provider = db.prepare('SELECT * FROM api_providers WHERE is_default = 1 LIMIT 1').get();
      }
      if (!provider) throw memoryError(409, '未配置记忆副 AI 供应商，也没有可用的主供应商');

      const promptTemplate = String(settings.prompt_template || '').trim() || DEFAULT_MEMORY_PROMPT;
      const dialogue = turn.map(message =>
        (message.role === 'user' ? '【用户发言】\n' : '【AI 回复】\n') + String(message.content || '')
      ).join('\n\n');
      const llmResult = await callLLM(provider, [
        { role: 'system', content: promptTemplate },
        { role: 'user', content: `请为第 ${round} 轮生成剧情摘要。\n\n${dialogue}` },
      ], { db, maxTokens: Math.min(Number(provider.max_tokens) || 2048, 2048) });
      const summary = cleanSummary(llmResult.text);
      if (!summary) throw memoryError(502, '记忆副 AI 返回了空摘要，未修改记忆文件');
      if (summary.length > 2000) throw memoryError(502, '记忆副 AI 返回内容超过 2000 字，未写入，请精简提示词后重试');

      const eventLogPath = path.join(save.save_path, EVENT_LOG_FILE);
      fs.mkdirSync(path.dirname(eventLogPath), { recursive: true });
      let lines = [];
      try { lines = fs.readFileSync(eventLogPath, 'utf-8').split(/\r?\n/).filter(line => line.trim()); } catch { }
      const rowPattern = new RegExp('^第' + round + '轮\\s*\\|');
      // Replace only this manual target round; unrelated automatic summarize rows remain intact.
      lines = lines.filter(line => !rowPattern.test(line));
      lines.push(`第${round}轮 | ${summary}`);
      lines.sort((a, b) => {
        const ar = Number(a.match(/^第(\d+)轮/)?.[1] || Number.MAX_SAFE_INTEGER);
        const br = Number(b.match(/^第(\d+)轮/)?.[1] || Number.MAX_SAFE_INTEGER);
        return ar - br;
      });
      fs.writeFileSync(eventLogPath, lines.join('\n') + '\n', 'utf-8');

      const memory = memoryTable.writeMemoryContext(db, conversation_id, eventLogPath, currentRound);
      if (!memory) throw memoryError(500, '摘要已写入日志，但记忆表格为空，请检查存档');

      res.json({
        status: 'completed',
        round,
        summary,
        provider: { id: provider.id, name: provider.name, model: provider.model },
        message_count: turn.length,
        memory: { rows: memory.rows, injected_at: currentRound, table: memory.table },
        message: `第 ${round} 轮记忆已由记忆副 AI 生成并写入`,
      });
    } catch (error) {
      const status = Number(error.status) || 502;
      console.error('[MemoryAgent] Manual trigger failed:', error.message);
      res.status(status).json({ status: 'failed', error: error.message || '记忆副 AI 调用失败' });
    }
  });

  return router;
};
