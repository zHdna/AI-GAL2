/**
 * Small, dependency-free LLM helpers shared by lightweight agent routes.
 */
'use strict';

const http = require('http');
const https = require('https');
const { StringDecoder } = require('string_decoder');
const { decrypt } = require('../crypto');
const { normalizeGeminiBase } = require('../gemini-url');

function buildProviderUrl(baseUrl, providerType) {
  let url = String(baseUrl || '').replace(new RegExp('/+$'), '');
  if (!url) throw new Error('供应商未配置 API 地址');
  if (providerType === 'ollama') {
    if (url.includes('/api/chat') || url.includes('/v1/chat')) return url;
    if (url.includes('/v1')) return url + '/chat/completions';
    return url + '/api/chat';
  }
  if (providerType === 'xai') {
    return url.includes('/responses') ? url : url + '/responses';
  }
  if (providerType === 'gemini' || url.includes('generativelanguage.googleapis.com')) {
    return normalizeGeminiBase(url) + '/chat/completions';
  }
  if (url.includes('/chat/completions')) return url;
  if (url.includes('/v1')) return url + '/chat/completions';
  return url + '/v1/chat/completions';
}

function isLocalProvider(baseUrl, providerType) {
  if (providerType === 'ollama') return true;
  const value = String(baseUrl || '');
  return value.includes('127.0.0.1') || value.includes('localhost') ||
    value.includes('0.0.0.0') || value.includes('192.168.') || value.includes('10.');
}

function buildAuthHeaders(provider) {
  const headers = { 'Content-Type': 'application/json' };
  const encrypted = provider && provider.api_key;
  if (encrypted) {
    const key = decrypt(encrypted).replace(/[^\x00-\xFF]/g, '');
    if (key) headers.Authorization = 'Bearer ' + key;
  }
  const forbidden = new Set(['host', 'authorization', 'content-length', 'connection', 'content-type']);
  try {
    const custom = JSON.parse((provider && provider.custom_headers) || 'null');
    if (custom && typeof custom === 'object' && !Array.isArray(custom)) {
      for (const [name, value] of Object.entries(custom)) {
        if (!forbidden.has(name.toLowerCase())) {
          headers[name] = String(value).replace(/[^\x00-\xFF]/g, '');
        }
      }
    }
  } catch { /* Invalid legacy custom-header JSON: keep standard headers. */ }
  return headers;
}

function proxySettings(db) {
  try {
    const row = db.prepare("SELECT value FROM app_settings WHERE key = 'proxy_config'").get();
    const config = row && row.value ? JSON.parse(row.value) : null;
    if (config && config.enabled && config.host) {
      return { host: config.host, port: config.port || 9567, auth: config.auth || '' };
    }
  } catch { /* Invalid/old proxy settings behave as no proxy. */ }
  return null;
}

function extractContent(json, providerType) {
  const choice = json && json.choices && json.choices[0];
  let content = choice && choice.message && choice.message.content;
  if (content == null && providerType === 'ollama') content = json && json.message && json.message.content;
  if (content == null && providerType === 'xai') {
    const output = json && json.output;
    if (Array.isArray(output)) {
      content = output.flatMap(item => Array.isArray(item && item.content) ? item.content : [])
        .map(part => part && (part.text || part.output_text) || '')
        .join('');
    }
    if (!content && json && typeof json.output_text === 'string') content = json.output_text;
  }
  if (Array.isArray(content)) {
    content = content.map(part => typeof part === 'string' ? part : (part && part.text) || '').join('');
  }
  return {
    text: typeof content === 'string' ? content : '',
    finishReason: (choice && choice.finish_reason) || '',
  };
}

function responseError(status, data) {
  let message = '';
  try {
    const json = JSON.parse(data);
    message = (json.error && (json.error.message || json.error)) || json.message || '';
  } catch { /* Do not echo an untrusted upstream response body. */ }
  return new Error('供应商请求失败（HTTP ' + status + '）' + (message ? '：' + String(message).slice(0, 500) : ''));
}

/** Make one short non-streaming completion request. Throws visible errors. */
async function callLLM(provider, messages, options = {}) {
  if (!provider || !provider.model) throw new Error('记忆副 AI 供应商未配置模型');
  if (!Array.isArray(messages) || messages.length === 0) throw new Error('LLM messages must not be empty');
  const db = options.db;
  const url = buildProviderUrl(provider.base_url, provider.provider_type);
  const parsed = new URL(url);
  const local = isLocalProvider(provider.base_url, provider.provider_type);
  const proxy = local ? null : proxySettings(db);
  const client = parsed.protocol === 'https:' ? https : http;
  const type = provider.provider_type;
  const body = {
    model: provider.model,
    [type === 'xai' ? 'input' : 'messages']: messages,
    temperature: options.temperature !== undefined ? options.temperature : (provider.temperature || 0.2),
    [type === 'xai' ? 'max_output_tokens' : 'max_tokens']: options.maxTokens || provider.max_tokens || 2048,
    stream: false,
  };
  if (local && !provider.max_tokens && options.maxTokens === undefined) delete body.max_tokens;
  if (local && (provider.thinking === false || provider.thinking === 0) && type !== 'xai') {
    body.chat_template_kwargs = { enable_thinking: false };
  }
  if (local && provider.reasoning_effort && type !== 'xai') body.reasoning_effort = String(provider.reasoning_effort);

  const payload = JSON.stringify(body);
  const requestOptions = {
    hostname: parsed.hostname,
    port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
    path: parsed.pathname + parsed.search,
    method: 'POST',
    headers: { ...buildAuthHeaders(provider), 'Content-Length': Buffer.byteLength(payload) },
    protocol: parsed.protocol,
  };
  const timeoutMs = options.timeoutMs || 120000;

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error) => { if (!settled) { settled = true; reject(error); } };
    const succeed = (value) => { if (!settled) { settled = true; resolve(value); } };
    const handle = (res) => {
      const decoder = new StringDecoder('utf8');
      let data = '';
      res.on('data', chunk => { data += decoder.write(chunk); });
      res.on('end', () => {
        data += decoder.end();
        if ((res.statusCode || 500) < 200 || (res.statusCode || 500) >= 300) return fail(responseError(res.statusCode, data));
        try {
          const result = extractContent(JSON.parse(data), type);
          if (!result.text.trim()) return fail(new Error('供应商返回空内容（finish_reason=' + result.finishReason + '）'));
          succeed(result);
        } catch {
          fail(new Error('供应商响应不是有效的 JSON（HTTP ' + (res.statusCode || '?') + '）'));
        }
      });
      res.on('error', fail);
    };

    let req;
    if (proxy && parsed.protocol === 'https:') {
      const connect = http.request({
        hostname: proxy.host, port: proxy.port, method: 'CONNECT',
        path: requestOptions.hostname + ':' + requestOptions.port,
        headers: { Host: requestOptions.hostname + ':' + requestOptions.port },
      });
      connect.on('connect', (res, socket) => {
        if (res.statusCode !== 200) { socket.destroy(); return fail(new Error('代理 CONNECT 失败（HTTP ' + res.statusCode + '）')); }
        const tunnel = https.request({ ...requestOptions, socket, agent: false }, handle);
        tunnel.on('error', fail);
        tunnel.setTimeout(timeoutMs, () => tunnel.destroy(new Error('记忆副 AI 请求超时')));
        tunnel.end(payload);
      });
      connect.on('error', fail);
      connect.setTimeout(15000, () => connect.destroy(new Error('代理连接超时')));
      connect.end();
      return;
    }
    if (proxy) {
      req = http.request({
        hostname: proxy.host, port: proxy.port, method: 'POST',
        path: requestOptions.protocol + '//' + requestOptions.hostname + requestOptions.path,
        headers: { ...requestOptions.headers, Host: requestOptions.hostname },
      }, handle);
    } else {
      req = client.request({ ...requestOptions, agent: local ? false : requestOptions.agent }, handle);
    }
    req.on('error', fail);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('记忆副 AI 请求超时')));
    req.end(payload);
  });
}

module.exports = {
  buildProviderUrl,
  isLocalProvider,
  buildAuthHeaders,
  extractContent,
  callLLM,
};
