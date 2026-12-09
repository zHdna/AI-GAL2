'use strict';
// 行动选项归属端到端回归（2026-12-09 用户裁定）：
//   · 主 AI 给了 actions → 子代理整趟不被唤醒（也不得覆盖主 AI 的选项）；
//   · 主 AI 没给 actions → 唤醒子代理兜底补齐，且必须同步等它补完再发 done。
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const os = require('os');
const test = require('node:test');
const assert = require('node:assert/strict');

const ROOT = path.resolve(__dirname, '..');
const NODE = path.join(ROOT, 'runtime/node.exe');
const Database = require(path.join(ROOT, 'node_modules/better-sqlite3'));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aigal2-actions-fallback-'));
const DATA = path.join(TMP, 'data');
const LOG = path.join(TMP, 'server.log');
fs.mkdirSync(DATA, { recursive: true });

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

function sendSse(res, obj, finish) {
  res.write('data: ' + JSON.stringify(obj) + '\n\n');
  if (finish) res.write('data: [DONE]\n\n');
}

// mode = 'with-actions' → 主 AI 的 finish_turn 带 actions；'no-actions' → 不带。
function startFakeModel(mode) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) {}
      calls.push(body);
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
      const hasToolResult = Array.isArray(body.messages) && body.messages.some(m => m.role === 'tool');
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (hasTools && hasToolResult) {
        const fields = {
          mood: 'relaxed',
          summarize: '清晨 | 学校走廊 | 藤原幸子 | 交付钥匙',
          status: {},
          triggerImage: false,
          worldStatePatch: [],
        };
        if (mode !== 'no-actions') fields.actions = ['主AI选项甲【成功率 90%】', '主AI选项乙【成功率 70%】'];
        const finishArgs = JSON.stringify(fields);
        sendSse(res, { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_finish_1', type: 'function', function: { name: 'finish_turn', arguments: finishArgs } }] }, finish_reason: 'tool_calls' }] }, true);
      } else if (hasTools) {
        // mode='body-actions'：模拟主 AI 违反契约，把选项行写进正文末尾（8 个按钮的成因）。
        const storyBody = '海风穿过走廊。\n\n藤原幸子：『跟我来。』\n\n她把钥匙放在窗台上。'
          + (mode === 'body-actions' ? '\n\n--1、正文里的选项甲【成功率 90%】\n--2、正文里的选项乙【成功率 70%】' : '');
        const args = JSON.stringify({ content: storyBody });
        sendSse(res, { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_write_1', type: 'function', function: { name: 'write_story', arguments: args.slice(0, 40) } }] }, finish_reason: null }] });
        sendSse(res, { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(40) } }] }, finish_reason: 'tool_calls' }] }, true);
      } else {
        // 画面导演（子代理）兜底：只按契约给 actions，画面字段全空。
        const payload = {
          participants: [], portrait: null, triggerImage: false, imagePrompt: '',
          debutImagePrompt: null, nsfwEnd: false, sceneImagePrompt: '',
          triggerVideo: false, videoPrompt: '',
          actions: ['子代理兜底甲【成功率 85%】', '子代理兜底乙【成功率 60%】'],
        };
        sendSse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: JSON.stringify(payload) }, finish_reason: null }] });
        sendSse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }, true);
      }
      res.end();
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, calls, port: server.address().port })));
}

function request(port, method, url, body, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ hostname: '127.0.0.1', port, path: url, method,
      headers: Object.assign({ 'Content-Type': 'application/json' }, data ? { 'Content-Length': Buffer.byteLength(data) } : {}), timeout }, res => {
      let text = ''; res.on('data', c => text += c); res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('timeout ' + url)));
    if (data) req.write(data); req.end();
  });
}

function stream(port, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const events = []; let raw = '';
    const req = http.request({ hostname: '127.0.0.1', port, path: '/api/chat/stream', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }, timeout: 60000 }, res => {
      res.on('data', c => { raw += c.toString(); let i; while ((i = raw.indexOf('\n\n')) >= 0) {
        const block = raw.slice(0, i); raw = raw.slice(i + 2);
        const em = block.match(/^event:\s*(\S+)/m); const dm = block.match(/^data:\s*([\s\S]*)$/m);
        if (em) { let d; try { d = JSON.parse(dm ? dm[1] : ''); } catch (e) { d = dm ? dm[1] : ''; } events.push({ event: em[1], data: d }); }
      } });
      res.on('end', () => resolve({ status: res.statusCode, events }));
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('stream timeout')));
    req.write(data); req.end();
  });
}

async function waitReady(port) {
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    try { const r = await request(port, 'GET', '/api/health', null, 1500); if (r.status === 200) return; } catch (e) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server not ready');
}

// 起一个隔离实例并建好 供应商 / 卡 / 会话；返回 { port, convId, providerId, fake, stop }。
async function boot(mode) {
  const fake = await startFakeModel(mode);
  const port = await freePort();
  const fd = fs.openSync(LOG, 'w');
  const child = spawn(NODE, ['server/index.js'], { cwd: ROOT,
    env: Object.assign({}, process.env, { AI_GAL_DATA_DIR: DATA, PORT: String(port), AI_GAL_OPEN_BROWSER: '0' }),
    stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  await waitReady(port);

  let r = await request(port, 'POST', '/api/providers', { name: 'fake', provider_type: 'openai',
    base_url: 'http://127.0.0.1:' + fake.port + '/v1', api_key: 'dummy', model: 'fake-tools',
    temperature: 0.8, max_tokens: 4096, is_default: 1, thinking: 0 });
  assert.ok(r.status === 200 || r.status === 201, 'provider create status=' + r.status + ' body=' + r.text);
  r = await request(port, 'POST', '/api/characters', { name: '测试卡',
    description: '{{user}}来到学校。藤原幸子是教导主任。', personality: '克制', scenario: '海岛学校',
    markup_mode: 'game-xml', system_prompt: '', first_message: '海风。\n\n藤原幸子：『来了？』', book_activation: 'off' });
  assert.ok(r.status === 200 || r.status === 201, 'character create status=' + r.status + ' body=' + r.text);
  const cardId = JSON.parse(r.text).id;
  r = await request(port, 'POST', '/api/conversations', { character_id: cardId, title: 'actions-fallback-' + mode });
  assert.ok(r.status === 200 || r.status === 201, 'conversation create status=' + r.status + ' body=' + r.text);
  const convId = JSON.parse(r.text).id;

  const db = new Database(path.join(DATA, 'server/db/data.db'));
  const set = (k, v) => db.prepare('INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v);
  set('image_enabled', 'false');
  set('roll_enabled', 'false');
  set('roster_keeper_enabled', 'false');
  db.close();

  const providers = JSON.parse((await request(port, 'GET', '/api/providers')).text);
  const stop = async () => {
    try { child.kill('SIGTERM'); } catch (e) {}
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 3000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      if (child.exitCode !== null || child.signalCode) { clearTimeout(timer); resolve(); }
    });
    await new Promise(r => fake.server.close(r));
  };
  return { port, convId, providerId: providers[0].id, fake, stop };
}

test('主AI给出行动选项 → 子代理不被唤醒，选项原样来自主AI', async () => {
  const env = await boot('with-actions');
  try {
    const sse = await stream(env.port, { conversation_id: env.convId, content: '1、跟上去。', provider_id: env.providerId });
    const done = sse.events.filter(e => e.event === 'done').pop();
    assert.ok(done && done.data && !done.data.error, JSON.stringify(sse.events.filter(e => e.event === 'error')));
    assert.deepEqual(done.data.formatted.actions, ['主AI选项甲【成功率 90%】', '主AI选项乙【成功率 70%】']);
    const agentCalls = env.fake.calls.filter(c => !(c.tools || []).length);
    assert.equal(agentCalls.length, 0, '主AI已给选项且无需出图时不应唤醒子代理，实际 ' + agentCalls.length + ' 次');
  } finally {
    await env.stop();
  }
});

test('主AI没给行动选项 → 唤醒子代理兜底补齐，且 done 里就有选项', async () => {
  const env = await boot('no-actions');
  try {
    const sse = await stream(env.port, { conversation_id: env.convId, content: '1、跟上去。', provider_id: env.providerId });
    const done = sse.events.filter(e => e.event === 'done').pop();
    assert.ok(done && done.data && !done.data.error, JSON.stringify(sse.events.filter(e => e.event === 'error')));
    // 兜底必须同步送达：done 里就要有选项，不能等后台 media_ready。
    assert.deepEqual(done.data.formatted.actions, ['子代理兜底甲【成功率 85%】', '子代理兜底乙【成功率 60%】']);
    const agentCalls = env.fake.calls.filter(c => !(c.tools || []).length);
    assert.equal(agentCalls.length, 1, '缺选项时应唤醒子代理一次，实际 ' + agentCalls.length + ' 次');
    // 输入必须明确告诉子代理「主AI没给」，否则它不会补。
    const agentInput = agentCalls[0].messages.map(m => String(m.content || '')).join('\n');
    assert.ok(agentInput.includes('【主AI未给出行动选项】是'), '子代理输入应标记主AI缺选项');
    // 落库正文同样带兜底选项段。
    assert.ok(done.data.content.includes('### actions'));
    assert.ok(done.data.content.includes('子代理兜底甲'));
  } finally {
    await env.stop();
  }
});

test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {} });

test('主AI把选项违规写进正文 → 落库只剩一份选项，历史不再回喂选项行', async () => {
  const env = await boot('body-actions');
  try {
    const sse = await stream(env.port, { conversation_id: env.convId, content: '1、跟上去。', provider_id: env.providerId });
    const done = sse.events.filter(e => e.event === 'done').pop();
    assert.ok(done && done.data && !done.data.error, JSON.stringify(sse.events.filter(e => e.event === 'error')));
    // formatted.actions 只来自主 AI 的 finish_turn（一份）。
    assert.deepEqual(done.data.formatted.actions, ['主AI选项甲【成功率 90%】', '主AI选项乙【成功率 70%】']);
    // 落库正文：正文里的违规选项行必须被剥掉，只剩代码生成的 ### actions 段一份。
    const content = done.data.content;
    assert.equal(content.includes('正文里的选项甲'), false, '正文尾部违规选项行应被剥掉：' + content);
    const actionSectionCount = (content.match(/### actions/g) || []).length;
    assert.equal(actionSectionCount, 1, '### actions 段只能有一份，实际 ' + actionSectionCount);
    assert.ok(content.includes('--1、主AI选项甲【成功率 90%】'));
    // segments 里的 story 段也不能带选项行（否则前端又会多渲染一份）。
    const storySegs = (done.data.formatted.segments || []).filter(s => s.type === 'story');
    for (const seg of storySegs) assert.equal(/--\d+、/.test(seg.text || ''), false, 'story 段不得含选项行：' + seg.text);
    // 第二轮：发给主 AI 的历史里不得再出现上一轮的选项行（掐断自我强化循环）。
    await stream(env.port, { conversation_id: env.convId, content: '2、继续。', provider_id: env.providerId });
    const secondMain = env.fake.calls.filter(c => Array.isArray(c.tools) && c.tools.length).pop();
    const history = secondMain.messages.filter(m => m.role === 'assistant').map(m => String(m.content || '')).join('\n');
    assert.equal(/--\d+、/.test(history), false, '历史里不得回喂选项行：' + history);
  } finally {
    await env.stop();
  }
});
