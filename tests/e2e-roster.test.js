'use strict';
// 名册登记端到端回归（2026-12-07 用户反馈「名册没有正确生成、对话不生成头像」）。
//
// 缺陷：主 AI 经常把 write_story 与 update_roster 放进**同一条** assistant 消息；
//       工具按模型给的顺序逐个执行，update_roster 排在前面时磁盘上还没有正文，
//       「角色必须有台词」的校验于是把每个名字都判成「(无台词)」丢掉：
//       名册永远是空的 → 没有条目就没有头像请求（头像只会由名册补图触发）。
// 修复后：正文未写时先收下，本轮收尾时按**最终正文**核对台词，没有台词的仍然丢弃。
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aigal2-roster-'));
const DATA = path.join(TMP, 'data');
fs.mkdirSync(DATA, { recursive: true });

const STORY1 = '九条静香：『欢迎来到圣缘女学院。』\n\n樱之馆前的风带着海腥味。';
// 注意：名字必须是**专有名词** —— 「女仆」在泛称黑名单里，代码会正当拒绝建档。
const STORY2 = '白石光：『您终于来了。』\n\n门廊下站着一个黑白配色的人影。';

const KUJO = { name: '九条静香', race_gender: 'human_girl', age: 'mature', hair_color: 'silver_hair',
  hair_length: 'long_hair', hair_style: 'straight', bangs: 'hime_cut', eye_color: 'red_eyes',
  height: 'tall', body: 'slender', cup: 'large_breasts', top: 'purple_kimono', bottom: 'kimono',
  description: '圣缘女学院校长，九条财阀当家' };
const MAID = { name: '白石光', race_gender: 'human_girl', age: 'teen', hair_color: 'black_hair',
  hair_length: 'short_hair', eye_color: 'brown_eyes', body: 'slim', cup: 'medium_breasts',
  top: 'maid_dress', bottom: 'apron', description: '千寿居的专属女仆' };
const STORY3 = '藤原幸子：『记住，不要随意信任任何试图亲近你的人。』\n\n她推开车门走进庭院。';
const FUJIWARA = { name: '藤原幸子', race_gender: 'human_girl', age: 'adult', hair_color: 'black_hair',
  hair_length: 'long_hair', hair_style: 'hime_cut', eye_color: 'grey_eyes', height: 'tall',
  body: 'slender', cup: 'medium_breasts', top: 'black_suit', bottom: 'black_skirt',
  description: '圣缘女学院教导主任' };
// 只在叙述里被提到的专有名词 —— 不是角色，必须拦掉。
const SHIP = { name: '游骑兵', race_gender: 'robot', age: 'adult', hair_color: 'white_hair', top: 'spacesuit' };

// 主 AI 的两轮脚本：
//   turn1 = 先写正文再登记（立即校验；『游骑兵』无台词必须被拦）；
//   turn2 = 先登记再写正文（本次缺陷的形态，靠收尾延后核对兜住）。
// ⚠️ 剧情子代理的调用（登场 CG 用）不能消耗这里的步骤 —— 由 hasTools 区分。
const MAIN_SCRIPT = [
  [
    { name: 'write_story', args: { content: STORY1 } },
    { name: 'update_roster', args: { characters: [KUJO, SHIP] } },
  ],
  [
    { name: 'update_roster', args: { characters: [MAID] } },
    { name: 'write_story', args: { content: STORY2 } },
  ],
  // turn3：给「预填条目」补全体貌（建对话时按开场白预填，只有 name/avatar）
  [
    { name: 'write_story', args: { content: STORY3 } },
    { name: 'update_roster', args: { characters: [FUJIWARA] } },
  ],
];

function sendSse(res, obj, finish) {
  res.write('data: ' + JSON.stringify(obj) + '\n\n');
  if (finish) res.write('data: [DONE]\n\n');
}

function startFakeModel() {
  let mainStep = 0;
  let seq = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) {}
      seq++;
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
      const hasToolResult = (body.messages || []).some(m => m.role === 'tool');
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });

      if (!hasTools) {
        // 剧情子代理（画面导演）：返回一行 JSON，避免它把脚本里的工具调用吃掉。
        const payload = { participants: [], portrait: null, triggerImage: false, imagePrompt: '',
          debutImagePrompt: null, nsfwEnd: false, sceneImagePrompt: '', triggerVideo: false, videoPrompt: '' };
        sendSse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: JSON.stringify(payload) }, finish_reason: null }] });
        sendSse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }, true);
        res.end();
        return;
      }

      const calls = hasToolResult
        ? [{ name: 'finish_turn', args: { mood: 'relaxed', actions: ['甲【成功率 90%】', '乙【成功率 70%】'], summarize: '上午 | 千寿居 | 女仆 | 迎接' } }]
        : MAIN_SCRIPT[Math.min(mainStep++, MAIN_SCRIPT.length - 1)];
      calls.forEach((c, i) => {
        sendSse(res, {
          choices: [{
            index: 0,
            delta: {
              role: 'assistant',
              tool_calls: [{ index: i, id: 'call_' + seq + '_' + i, type: 'function',
                function: { name: c.name, arguments: JSON.stringify(c.args) } }],
            },
            finish_reason: null,
          }],
        });
      });
      sendSse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }, true);
      res.end();
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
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

function chat(port, body, timeout = 60000) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ hostname: '127.0.0.1', port, path: '/api/chat/completions', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }, timeout }, res => {
      let text = ''; res.on('data', c => text += c); res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('chat timeout')));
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

test('名册登记：update_roster 先于 write_story 时也必须建档（延后核对台词）', async () => {
  let fake, child;
  try {
    fake = await startFakeModel();
    const port = await freePort();
    const logFd = fs.openSync(path.join(TMP, 'server.log'), 'w');
    child = spawn(NODE, ['server/index.js'], { cwd: ROOT,
      env: Object.assign({}, process.env, { AI_GAL_DATA_DIR: DATA, PORT: String(port), AI_GAL_OPEN_BROWSER: '0' }),
      stdio: ['ignore', logFd, logFd] });
    fs.closeSync(logFd);
    await waitReady(port);

    let r = await request(port, 'POST', '/api/providers', { name: 'fake', provider_type: 'openai',
      base_url: 'http://127.0.0.1:' + fake.port + '/v1', api_key: 'dummy', model: 'fake-tools',
      temperature: 0.8, max_tokens: 4096, is_default: 1, thinking: 0 });
    assert.ok(r.status === 200 || r.status === 201, r.text);
    r = await request(port, 'POST', '/api/characters', { name: '测试卡',
      description: '{{user}}来到海岛学校。藤原幸子是教导主任。', personality: '克制', scenario: '海岛学校',
      markup_mode: 'game-xml', system_prompt: '', first_message: '海风。\n\n藤原幸子：『来了？』', book_activation: 'off' });
    assert.ok(r.status === 200 || r.status === 201, r.text);
    const cardId = JSON.parse(r.text).id;
    r = await request(port, 'POST', '/api/conversations', { character_id: cardId, title: 'roster-e2e' });
    assert.ok(r.status === 200 || r.status === 201, r.text);
    const convId = JSON.parse(r.text).id;

    const db = new Database(path.join(DATA, 'server/db/data.db'));
    const set = (k, v) => db.prepare("INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, v);
    set('image_enabled', 'false');
    set('roll_enabled', 'false');
    set('roster_keeper_enabled', 'false');
    const save = db.prepare('SELECT save_path FROM saves WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1').get(convId);
    db.close();
    assert.ok(save && save.save_path);
    const rosterPath = path.join(save.save_path, 'character_roster.json');
    const readRoster = () => JSON.parse(fs.readFileSync(rosterPath, 'utf8'));
    const providers = JSON.parse((await request(port, 'GET', '/api/providers')).text);
    const providerId = providers[0].id;

    // ── 第 1 轮：正文先写，再登记（立即校验；『游骑兵』无台词必须被拦）──
    let res = await chat(port, { conversation_id: convId, content: '1、走进樱之馆。', provider_id: providerId });
    assert.equal(res.status, 200, res.text);
    let roster = readRoster();
    assert.ok(roster['九条静香'], '九条静香 必须建档，实际名册：' + Object.keys(roster).join(','));
    assert.equal(roster['九条静香']['种族性别'], 'human_girl');
    assert.equal(roster['九条静香']['发色'], 'silver_hair');
    assert.equal(roster['九条静香']['瞳色'], 'red_eyes');
    assert.equal(roster['九条静香']['上衣'], 'purple_kimono');
    assert.equal(roster['游骑兵'], undefined, '只在叙述里出现的专有名词不得建档');

    // ── 第 2 轮：先登记再写正文（本次缺陷的形态），收尾核对后必须仍能建档 ──
    res = await chat(port, { conversation_id: convId, content: '2、跟着她去千寿居。', provider_id: providerId });
    assert.equal(res.status, 200, res.text);
    roster = readRoster();
    assert.ok(roster['白石光'], 'update_roster 早于 write_story 时也必须建档，实际名册：' + Object.keys(roster).join(','));
    assert.equal(roster['白石光']['种族性别'], 'human_girl');
    assert.equal(roster['白石光']['上衣'], 'maid_dress');
    // 头像请求由名册条目驱动：条目在 = 有请求（本例生图关闭，故只校验 pending 占位）
    assert.equal(roster['白石光'].avatar, 'pending');
    assert.equal(roster['九条静香'].avatar, 'pending');

    // ── 第 3 轮：预填条目补全体貌（旧逻辑「已有头像就跳过」会让它永远没有外貌）──
    // 先给它一个「旧头像」，模拟预填条目已经按空外貌画过一张的处境。
    roster['藤原幸子'] = { name: '藤原幸子', avatar: 'old_stale.jpg' };
    fs.writeFileSync(rosterPath, JSON.stringify(roster, null, 2), 'utf8');
    res = await chat(port, { conversation_id: convId, content: '3、跟着她进庭院。', provider_id: providerId });
    assert.equal(res.status, 200, res.text);
    roster = readRoster();
    assert.equal(roster['藤原幸子']['种族性别'], 'human_girl', '预填条目必须能补全体貌');
    assert.equal(roster['藤原幸子']['发色'], 'black_hair');
    assert.equal(roster['藤原幸子']['上衣'], 'black_suit');
    assert.equal(roster['藤原幸子'].avatar, 'pending', '外貌补全后旧头像必须标回 pending 重画');

    const db2 = new Database(path.join(DATA, 'server/db/data.db'), { readonly: true });
    const names = JSON.parse(db2.prepare('SELECT character_roster FROM conversations WHERE id = ?').get(convId).character_roster || '[]');
    db2.close();
    assert.ok(names.includes('九条静香') && names.includes('白石光'), '会话名册列也要同步：' + names.join(','));
  } finally {
    if (child && !child.killed) { try { child.kill('SIGTERM'); } catch (e) {} }
    if (fake && fake.server) { try { fake.server.close(); } catch (e) {} }
    // 排障用：KEEP_TMP=1 时保留临时目录（含 server.log 与存档），便于看服务端日志。
    if (!process.env.KEEP_TMP) { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {} }
    else console.log('[e2e-roster] TMP kept at', TMP);
  }
});

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}