/**
 * API Providers CRUD Routes
 * Supports OpenAI, llama.cpp, Ollama etc.
 * API keys are encrypted at rest using AES-256-GCM.
 */
const { Router } = require('express');
const { v4: uuidv4 } = require('uuid');
const { encrypt, decrypt } = require('../crypto');
const { isUrlSafe } = require('../utils/urlGuard');
const { normalizeGeminiBase } = require('../gemini-url');
const { readProxyConfig, fetchText } = require('../utils/proxyFetch');

module.exports = (db) => {
  const router = Router();

  /** 上下文窗口（tokens）：非正数/空 → 0 = 未知（由 server/utils/contextWindow.js 决定是否自动探测） */
  const posIntOrZero = (v) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };

  // The exact placeholder the GET endpoints return in place of a stored key.
  const API_KEY_MASK = '••••••••';

  /**
   * Is this value a key MASK / placeholder rather than a real credential?
   *
   * The list/get endpoints deliberately return `••••••••` instead of the real key, and the settings
   * UI binds that straight into its input. If the user then saves the form without retyping the
   * key, the mask itself arrives here — and encrypting it would silently destroy the real
   * credential, leaving every request with NO Authorization header (→ HTTP 401 "Unauthorized").
   *
   * Detected shapes:
   *   - the canonical mask, or any value built only from mask glyphs (•, ●, ○, *, ·, ‣, ▪, ＊)
   *   - a truncated key ending in an ellipsis (`sk-abcd...`, `sk-…`)
   *
   * Deliberately narrow: a real key is high-entropy and mixes case/digits, so this cannot
   * misfire on a genuine credential. `''` is NOT a mask — it is an explicit "clear the key".
   */
  function isMaskedApiKey(value) {
    if (value === undefined || value === null) return false;
    const s = String(value).trim();
    if (!s) return false;                                   // empty = intentional clear
    if (s === API_KEY_MASK) return true;
    const MASK_GLYPHS = /^[\u2022\u25CF\u25CB\u25AA\u25AB\u2023\u2043\u2219\u00B7\u002A\uFF0A\u25E6\u26AB\u25CE]+$/;
    if (MASK_GLYPHS.test(s)) return true;
    // A truncated key with a dot leader (`sk-abcd...`, `sk-…`). Kept short on purpose: a real key is
    // long, so `…` appearing in a short string can only be a display truncation.
    if (/(\.\.\.|\u2026)$/.test(s) && s.length <= 12) return true;
    return false;
  }

  /**
   * Resolve the api_key column value for an update.
   * Returns { value, skipped } — `skipped: true` means "keep whatever is stored".
   */
  function resolveApiKeyUpdate(incoming) {
    if (incoming === undefined || incoming === null) return { value: null, skipped: false };
    if (isMaskedApiKey(incoming)) return { value: null, skipped: true };
    return { value: encrypt(String(incoming)), skipped: false };
  }

  // Helper: mask api_key in provider rows (never return decrypted key)
  function maskProviderRows(rows) {
    const arr = Array.isArray(rows) ? rows : [rows];
    arr.forEach(r => {
      if (r && r.api_key) {
        const decrypted = decrypt(r.api_key);
        // 返回掩码版本，不泄露完整密钥
        r.api_key = decrypted ? API_KEY_MASK : '';
        r.has_api_key = !!decrypted;
      }
    });
    return Array.isArray(rows) ? rows : rows;
  }

  // List all providers
  router.get('/', (req, res) => {
    const rows = db.prepare('SELECT * FROM api_providers ORDER BY is_default DESC, created_at DESC').all();
    res.json(maskProviderRows(rows));
  });

  // Get single provider
  router.get('/:id', (req, res) => {
    const row = db.prepare('SELECT * FROM api_providers WHERE id = ?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Provider not found' });
    res.json(maskProviderRows(row));
  });

  // Fetch available models from provider URL
  router.post('/fetch-models', async (req, res) => {
    const { base_url, api_key, provider_type, id } = req.body;
    if (!base_url) return res.status(400).json({ error: 'base_url required' });

    // ⚠️ 密钥回落（缺陷修复，2026-12-02）：前端「编辑已有供应商」时密钥框显示的是掩码
    //    `••••••••`，用户不重输就提交 → 这里拿不到真实密钥 → 接口 401/404，
    //    表现为「拉不到模型」。所以请求没带可用密钥时，回落到数据库里已保存的那把。
    let keyToUse = String(api_key || '').trim();
    if (!keyToUse || isMaskedApiKey(keyToUse)) {
      try {
        const row = id
          ? db.prepare('SELECT api_key FROM api_providers WHERE id = ?').get(id)
          : db.prepare('SELECT api_key FROM api_providers WHERE base_url = ? ORDER BY is_default DESC, rowid DESC LIMIT 1').get(base_url);
        if (row && row.api_key) {
          keyToUse = decrypt(row.api_key);
          console.log('[Providers] fetch-models: 请求未带密钥，已回落到数据库保存的密钥');
        }
      } catch (e) { /* 解密失败则沿用空密钥 */ }
    }

    try {
      const models = await fetchModelsFromProvider(base_url, keyToUse, provider_type || 'openai', db);
      res.json(models);
    } catch (err) {
      console.error('[Providers] Fetch models error:', err.message);
      res.status(502).json({ error: err.message || 'Failed to fetch models' });
    }
  });

  // Create provider
  router.post('/', (req, res) => {
    const { name, provider_type, base_url, api_key, model, custom_headers, temperature, max_tokens, is_default, thinking, context_window } = req.body;

    if (!name || !base_url || !model) {
      return res.status(400).json({ error: 'Missing required fields: name, base_url, model' });
    }

    // If this is set as default, unset others
    if (is_default) {
      db.prepare("UPDATE api_providers SET is_default = 0").run();
    }

    const id = uuidv4();
    const thinkVal = (thinking === false || thinking === 0) ? 0 : 1;
    // Reject a display mask on create too: it would produce a provider that is guaranteed to 401.
    if (isMaskedApiKey(api_key)) {
      return res.status(400).json({
        error: 'API密钥无效：收到的是界面上的掩码占位符（••••••••），不是真实密钥。请粘贴完整密钥。',
      });
    }
    db.prepare(`
      INSERT INTO api_providers (id, name, provider_type, base_url, api_key, model, custom_headers, temperature, max_tokens, is_default, thinking, context_window)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, name, provider_type || 'openai', base_url, encrypt(api_key || ''), model, JSON.stringify(custom_headers || {}), temperature ?? 0.7, max_tokens ?? 4096, is_default ? 1 : 0, thinkVal, posIntOrZero(context_window));

    res.status(201).json({ id, message: 'Provider created' });
  });

  // Update provider
  router.put('/:id', (req, res) => {
    const existing = db.prepare('SELECT * FROM api_providers WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Provider not found' });

    const { name, provider_type, base_url, api_key, model, custom_headers, temperature, max_tokens, is_default, thinking, context_window } = req.body;

    // Validate: non-null fields must be non-empty
    if (name !== undefined && name !== null && !String(name).trim()) {
      return res.status(400).json({ error: '供应商名称不能为空字符串' });
    }
    if (base_url !== undefined && base_url !== null && !String(base_url).trim()) {
      return res.status(400).json({ error: 'API地址不能为空字符串' });
    }
    if (model !== undefined && model !== null && !String(model).trim()) {
      return res.status(400).json({ error: '模型名不能为空字符串' });
    }
    if (api_key !== undefined && api_key !== null && String(api_key).length > 10000) {
      return res.status(400).json({ error: 'API密钥过长' });
    }
    if (name !== undefined && name !== null && String(name).length > 200) {
      return res.status(400).json({ error: '供应商名称过长' });
    }

    // ⚠️ Never overwrite a stored key with the UI's display mask.
    // The settings form is bound to the masked value returned by GET /api/providers, so saving the
    // form untouched used to persist `••••••••` as the credential → every request went out without
    // an Authorization header and the provider replied 401 "Unauthorized".
    const keyUpdate = resolveApiKeyUpdate(api_key);
    if (keyUpdate.skipped) {
      console.warn('[Providers] Ignored masked api_key on update for', req.params.id,
        '("' + String(api_key).trim().slice(0, 12) + '") — kept the stored key');
    }

    // If setting as default, unset others
    if (is_default && !existing.is_default) {
      db.prepare("UPDATE api_providers SET is_default = 0").run();
    }

    db.prepare(`
      UPDATE api_providers SET
        name = COALESCE(?, name),
        provider_type = COALESCE(?, provider_type),
        base_url = COALESCE(?, base_url),
        api_key = COALESCE(?, api_key),
        model = COALESCE(?, model),
        custom_headers = COALESCE(?, custom_headers),
        temperature = COALESCE(?, temperature),
        max_tokens = COALESCE(?, max_tokens),
        is_default = COALESCE(?, is_default),
        thinking = COALESCE(?, thinking),
        context_window = COALESCE(?, context_window),
        updated_at = datetime('now')
      WHERE id = ?
    `).run(
      name, provider_type, base_url, keyUpdate.value, model,
      custom_headers !== undefined ? JSON.stringify(custom_headers) : null,
      temperature, max_tokens, is_default !== undefined ? (is_default ? 1 : 0) : null,
      thinking !== undefined ? ((thinking === false || thinking === 0) ? 0 : 1) : null,
      context_window !== undefined ? posIntOrZero(context_window) : null,
      req.params.id
    );

    res.json({ message: 'Provider updated' });
  });

  // Delete provider
  router.delete('/:id', (req, res) => {
    const count = db.prepare('DELETE FROM api_providers WHERE id = ?').run(req.params.id);
    if (!count.changes) return res.status(404).json({ error: 'Provider not found' });
    res.json({ message: 'Provider deleted' });
  });

  // Set provider as default
  router.post('/:id/set-default', (req, res) => {
    const existing = db.prepare('SELECT * FROM api_providers WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Provider not found' });
    db.prepare('UPDATE api_providers SET is_default = 0').run();
    db.prepare('UPDATE api_providers SET is_default = 1, updated_at = datetime(\'now\') WHERE id = ?').run(req.params.id);
    res.json({ message: 'Default provider set' });
  });

  return router;
};

/**
 * Fetch available models from an OpenAI-compatible endpoint.
 * Supports /v1/models (OpenAI) and /api/tags (Ollama).
 */
async function fetchModelsFromProvider(baseUrl, apiKey, providerType, db) {
  const headers = { 'Content-Type': 'application/json' };
  // Sanitize apiKey: strip non-ASCII characters (e.g. • from password manager autofill)
  // Node.js fetch (undici) requires header values to be ByteStrings (Latin-1, 0-255)
  if (apiKey) {
    const cleanKey = apiKey.replace(/[^\x00-\xFF]/g, '');
    if (cleanKey) headers['Authorization'] = `Bearer ${cleanKey}`;
  }

  // Build URL: strip trailing slash, avoid duplicating path segments
  let url = baseUrl.replace(/\/+$/, '');

  // Try OpenAI-compatible /v1/models first
  // Special case: Gemini base_url already contains /v1beta/openai, so models endpoint is /v1beta/openai/models
  // Also detect Gemini by URL hostname even if providerType is set to 'openai'
  const isGeminiUrl = url.includes('generativelanguage.googleapis.com');
  let modelsUrl;
  if (providerType === 'gemini' || isGeminiUrl) {
    // Gemini OpenAI-compatible models endpoint: <root>/models
    // 归一化见 server/gemini-url.js —— 避免 /v1beta 被二次拼成 /v1beta/v1beta/openai
    modelsUrl = normalizeGeminiBase(url) + '/models';
  } else {
    modelsUrl = url.endsWith('/v1') ? url + '/models' : url + '/v1/models';
  }
  try {
    console.log('[Providers] Fetching models from:', modelsUrl, 'provider_type:', providerType);
    const urlCheck = isUrlSafe(modelsUrl);
    if (!urlCheck.ok) {
      throw new Error(`URL not allowed: ${urlCheck.reason}`);
    }
    // ⚠️ 必须走代理：Gemini/Google 等地址在国内直连不通，
    //    而全局 fetch(undici) 不会读 proxy_config，是「Gemini 拉不到最新模型」的根因。
    const proxy = db ? readProxyConfig(db) : null;
    const resRaw = await fetchText(modelsUrl, headers, proxy, 20000);
    const res = { ok: resRaw.status >= 200 && resRaw.status < 300, status: resRaw.status };
    console.log('[Providers] Models response status:', res.status, proxy ? '(via proxy)' : '(direct)');
    if (res.ok) {
      let data;
      try { data = JSON.parse(resRaw.text); } catch { data = null; }
      console.log('[Providers] Models response keys:', Object.keys(data).join(', '));
      // ⚠️ Gemini 的 /v1beta/openai/models 返回的 id 带 `models/` 前缀
      //    （如 models/gemini-3-flash-preview），直接存进 provider.model 会导致
      //    调用时 404「model not found」。这里统一剥掉前缀，与原生端点的 name 对齐。
      const stripModelsPrefix = (id) => String(id || '').replace(/^models\//i, '');
      // Gemini 列表里混着 TTS / embedding / 图像生成 / 实时语音等非对话模型，
      // 选中它们聊天必然失败。这里只保留适合对话的模型（名称含下列词的一律滤掉）。
      const NON_CHAT_RE = /(tts|embedding|transcribe|native-audio|\blive\b|lyria|genie|robotics|aqa|decision|image)/i;
      const keepChatModel = (id) => {
        if (!id) return false;
        if (!isGeminiUrl && providerType !== 'gemini') return true;   // 其他供应商不做过滤
        return !NON_CHAT_RE.test(id);
      };
      if (data && Array.isArray(data.data)) {
        return data.data.map(m => stripModelsPrefix(m && m.id)).filter(id => id && keepChatModel(id)).sort();
      }
      // X.AI may return { models: [...] } or { data: [...] }
      if (data && Array.isArray(data.models)) {
        return data.models.map(m => stripModelsPrefix(m.id || m.name || m)).filter(id => id && keepChatModel(id)).sort();
      }
      console.log('[Providers] Unexpected models format, data keys:', Object.keys(data));
    } else {
      console.error('[Providers] Models fetch failed:', res.status, String(resRaw.text || '').slice(0, 500));
    }
  } catch (e) {
    console.error('[Providers] Models fetch error:', e.message, 'cause:', e.cause?.message || 'none', 'code:', e.cause?.code || 'none');
  }

  // If X.AI models endpoint doesn't exist or fails, return known models as fallback
  if (providerType === 'xai') {
    console.log('[Providers] X.AI models endpoint failed, returning known models');
    return ['grok-4.3', 'grok-4.3-mini', 'grok-3', 'grok-3-mini'];
  }

  // Gemini: try /v1beta/openai/models, fallback to known models
  if (providerType === 'gemini' || isGeminiUrl) {
    console.log('[Providers] Gemini models endpoint failed, returning known models');
    // 兜底列表按 2026-12-02 实测的 /v1beta/openai/models 返回顺序精选，
    // 只列适合对话的型号；真正的最新列表仍以接口返回为准。
    return [
      // 别名（始终指向当前最新）
      'gemini-pro-latest',
      'gemini-flash-latest',
      'gemini-flash-lite-latest',
      // Gemini 4.x
      'gemini-4-argon',
      'gemini-4-carbon',
      'gemini-4-hydrogen',
      'gemini-4-neon',
      // Gemini 3.x
      'gemini-3.8-flash',
      'gemini-3.7-flash',
      'gemini-3.6-flash',
      'gemini-3.5-flash',
      'gemini-3.5-flash-lite',
      'gemini-3.1-pro-preview',
      'gemini-3.1-flash-lite',
      'gemini-3-flash-preview',
      // Gemini 2.5（稳定、常用）
      'gemini-2.5-pro',
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      // Gemma 开放模型
      'gemma-4-31b-it',
      'gemma-4-26b-a4b-it',
    ];
  }

  // Try Ollama /api/tags
  let ollamaUrl = url + '/api/tags';
  try {
    const ollamaUrlCheck = isUrlSafe(ollamaUrl);
    if (!ollamaUrlCheck.ok) {
      throw new Error(`URL not allowed: ${ollamaUrlCheck.reason}`);
    }
    const res = await fetch(ollamaUrl, { headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (res.ok) {
      const data = await res.json();
      if (data && Array.isArray(data.models)) {
        return data.models.map(m => m.name || m.model).filter(Boolean).sort();
      }
    }
  } catch {}

  throw new Error('Cannot fetch models from ' + baseUrl);
}
