'use strict';
/**
 * 带代理支持的 fetch —— 供 providers.js 的模型列表拉取使用。
 *
 * 背景（缺陷，2026-12-02）：`fetchModelsFromProvider` 直接用了全局 fetch(undici)，
 * 它**不会**读 app_settings 里的 proxy_config，也就绕过了用户的代理设置。
 * 于是 Google（generativelanguage.googleapis.com）这类国内直连不通的地址，
 * 聊天主链路能正常走代理，但「拉取模型列表」永远 fetch failed —— 用户看到的就是
 * 「Gemini 拉不到最新模型」。
 *
 * 这里用 undici 的 ProxyAgent 统一走代理；本地地址与未配置代理时保持直连。
 */
const http = require('http');
const https = require('https');

// 本地/内网地址不走代理（与 chat.js 的 isLocalLLM 判据保持一致）
const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|::1|\[::1\])$/i;
const PRIVATE_IP_RE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

function isLocalTarget(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h) return false;
  if (LOCAL_HOST_RE.test(h)) return true;
  if (PRIVATE_IP_RE.test(h)) return true;
  return false;
}

/**
 * 读取代理配置（与 chat.js 的 getProxySettings 同一份数据源）
 * @param {object} db better-sqlite3 实例
 * @returns {{host:string,port:number,auth:string}|null}
 */
function readProxyConfig(db) {
  try {
    const row = db.prepare("SELECT value FROM app_settings WHERE key = 'proxy_config'").get();
    if (row && row.value) {
      const cfg = JSON.parse(row.value);
      if (cfg && cfg.enabled && cfg.host) {
        return { host: cfg.host, port: cfg.port || 9567, auth: cfg.auth || '' };
      }
    }
  } catch { /* 表未建或无该键 */ }
  return null;
}

/**
 * 通过代理发起 HTTPS 请求（CONNECT 隧道 + raw socket），返回 { status, text }。
 * @returns {Promise<{status:number,text:string}>}
 */
function httpsViaProxy(url, headers, proxy, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const target = { hostname: u.hostname, port: u.port || 443 };
    const creq = http.request({
      hostname: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: target.hostname + ':' + target.port,
      headers: proxy.auth ? { 'Proxy-Authorization': 'Basic ' + Buffer.from(proxy.auth).toString('base64') } : {},
      timeout: timeoutMs,
    });
    creq.on('connect', (cres, socket) => {
      if (cres.statusCode !== 200) {
        socket.destroy();
        reject(new Error('Proxy CONNECT failed: ' + cres.statusCode));
        return;
      }
      const hreq = https.request({
        hostname: target.hostname,
        port: target.port,
        path: u.pathname + u.search,
        method: 'GET',
        headers,
        socket,
        servername: target.hostname,
        agent: false,
        timeout: timeoutMs,
      }, (hres) => {
        const chunks = [];
        hres.on('data', (c) => chunks.push(c));
        hres.on('end', () => resolve({ status: hres.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      });
      hreq.on('error', reject);
      hreq.on('timeout', () => hreq.destroy(new Error('proxy tunnel timeout')));
      hreq.end();
    });
    creq.on('error', reject);
    creq.on('timeout', () => creq.destroy(new Error('proxy connect timeout')));
    creq.end();
  });
}

/**
 * 拉取 URL：优先走配置的代理（非本地目标），失败或无代理时直连。
 * @param {string} url
 * @param {object} headers
 * @param {object|null} proxy readProxyConfig 的返回值
 * @param {number} timeoutMs
 * @returns {Promise<{status:number,text:string}>}
 */
async function fetchText(url, headers, proxy, timeoutMs = 20000) {
  let hostname = '';
  try { hostname = new URL(url).hostname; } catch { throw new Error('非法 URL: ' + url); }
  const useProxy = proxy && !isLocalTarget(hostname);
  if (useProxy) {
    try {
      const r = await httpsViaProxy(url, headers, proxy, timeoutMs);
      return r;
    } catch (e) {
      console.warn('[fetchText] 代理请求失败，回退直连:', e.message);
    }
  }
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  return { status: res.status, text };
}

module.exports = { readProxyConfig, fetchText, isLocalTarget, httpsViaProxy };