'use strict';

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

const {
  USER_APPEARANCE_OPTIONS,
  normalizeUserAppearance,
  buildUserRosterTags,
  buildUserRosterEntry,
  syncUserToRosterFile,
  isPlayerAlias,
} = require(path.join(ROOT, 'server/utils/userAppearance'));
const { buildPortraitAppearance } = require(path.join(ROOT, 'server/utils/portraitPrompt'));
const { composeRaceGenderWords } = require(path.join(ROOT, 'server/utils/raceGenderWord'));

// ── Unit Tests ──

test('userAppearance：中文标签与英文 tag 均规范化为标准英文 Danbooru tag，未知值丢弃', () => {
  const normCn = normalizeUserAppearance({
    gender: '男性',
    race: '精灵',
    age: '青年（20岁左右）',
    hair_color: '银发',
    hair_length: '短发',
    hair_style: '凌乱微卷',
    bangs: '中分/偏分刘海',
    eye_color: '金瞳',
    height: '高挑/高大',
    body: '修长匀称',
    cup: '无（男性/不适用）',
    top: '风衣',
    bottom: '黑色长裤',
    unknown_field: 'ignored',
    hair_color_invalid: 'bad',
  });
  assert.deepEqual(normCn, {
    gender: 'boy',
    race: 'elf',
    age: 'young_adult',
    hair_color: 'silver_hair',
    hair_length: 'short_hair',
    hair_style: 'messy_hair',
    bangs: 'parted_bangs',
    eye_color: 'gold_eyes',
    height: 'tall',
    body: 'slender',
    cup: 'none',
    top: 'trench_coat',
    bottom: 'black_pants',
  });

  const normEn = normalizeUserAppearance({
    gender: 'GIRL',
    race: 'Human',
    hair_color: 'BLACK_HAIR',
    eye_color: 'invalid_color',
  });
  assert.deepEqual(normEn, {
    gender: 'girl',
    race: 'human',
    hair_color: 'black_hair',
  });
});

test('userAppearance：buildUserRosterEntry 合并种族性别、男性默认罩杯 none、未配置返回 null', () => {
  assert.equal(buildUserRosterEntry({ id: 1, name: '亚瑟', appearance: {} }), null);

  const boyOnly = buildUserRosterEntry({
    id: 1,
    name: '亚瑟',
    persona_name: '勇者亚瑟',
    intro: '旅途中的剑士',
    appearance: { gender: 'boy', hair_color: 'black_hair' },
  });
  assert.ok(boyOnly);
  assert.equal(boyOnly.name, '勇者亚瑟');
  assert.equal(boyOnly.is_player, true);
  assert.equal(boyOnly.avatar, '已有头像');
  assert.equal(boyOnly['种族性别'], 'human_boy');
  assert.equal(boyOnly['罩杯'], 'none');
  assert.equal(boyOnly['发色'], 'black_hair');
  assert.equal(boyOnly['简要介绍'], '旅途中的剑士');
});

test('userAppearance：syncUserToRosterFile 同步/改名清理/清空，保留 NPC 条目', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aigal2-uapp-unit-'));
  try {
    const rp = path.join(dir, 'character_roster.json');
    fs.writeFileSync(rp, JSON.stringify({
      '九条静香': { name: '九条静香', '种族性别': 'human_girl', avatar: 'kujo.png' },
    }, null, 2), 'utf8');

    const u1 = { id: 1, name: '白石', appearance: { gender: 'boy', race: 'elf', hair_color: 'silver_hair' } };
    assert.equal(syncUserToRosterFile(dir, u1), true);
    let roster = JSON.parse(fs.readFileSync(rp, 'utf8'));
    assert.ok(roster['白石']);
    assert.equal(roster['白石']['种族性别'], 'elf_boy');
    assert.ok(roster['九条静香']);

    // 改名后旧 player 条目必须被移除
    const u2 = { id: 1, name: '白石', persona_name: '暗影行者', appearance: { gender: 'boy', race: 'elf', hair_color: 'silver_hair' } };
    assert.equal(syncUserToRosterFile(dir, u2), true);
    roster = JSON.parse(fs.readFileSync(rp, 'utf8'));
    assert.equal(roster['白石'], undefined);
    assert.ok(roster['暗影行者']);
    assert.ok(roster['九条静香']);

    // 清空外貌后 player 条目必须被移除
    const uEmpty = { id: 1, name: '白石', appearance: {} };
    assert.equal(syncUserToRosterFile(dir, uEmpty), true);
    roster = JSON.parse(fs.readFileSync(rp, 'utf8'));
    assert.equal(roster['暗影行者'], undefined);
    assert.ok(roster['九条静香']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('userAppearance：名册条目可无缝进入 portraitPrompt 与 composeRaceGenderWords', () => {
  const playerEntry = buildUserRosterEntry({
    id: 1,
    name: '林夜',
    appearance: {
      gender: 'boy',
      race: 'elf',
      age: 'young_adult',
      hair_color: 'silver_hair',
      hair_length: 'short_hair',
      eye_color: 'gold_eyes',
      height: 'tall',
      body: 'slender',
      top: 'trench_coat',
    },
  });
  const npcEntry = {
    name: '九条静香',
    '种族性别': 'human_girl',
    '年龄': 'adult',
    '发色': 'black_hair',
  };
  const prose = buildPortraitAppearance(playerEntry);
  assert.match(prose, /tall young adult elf man/i);
  assert.match(prose, /short silver hair/i);
  assert.match(prose, /gold eyes/i);
  assert.match(prose, /trench coat/i);

  const composed = composeRaceGenderWords('1boy, 1girl, black_hair', [playerEntry, npcEntry]);
  assert.ok(composed.startsWith('a_elf_boy, a_human_girl,'), 'got: ' + composed);
  assert.equal(isPlayerAlias('主角', { name: '林夜' }), true);
  assert.equal(isPlayerAlias('林夜', { name: '林夜' }), true);
  assert.equal(isPlayerAlias('九条静香', { name: '林夜' }), false);
});

// ── E2E Server Test ──

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

function request(port, method, url, body, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: url,
      method,
      headers: Object.assign({ 'Content-Type': 'application/json' }, data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
      timeout,
    }, res => {
      let text = '';
      res.on('data', c => text += c);
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout ' + url)));
    if (data) req.write(data);
    req.end();
  });
}

function chat(port, body, timeout = 60000) {
  return request(port, 'POST', '/api/chat/completions', body, timeout);
}

async function waitReady(port) {
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    try { const r = await request(port, 'GET', '/api/health', null, 1500); if (r.status === 200) return; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server not ready');
}

function sendSse(res, obj, finish) {
  res.write('data: ' + JSON.stringify(obj) + '\n\n');
  if (finish) res.write('data: [DONE]\n\n');
}

test('userAppearance E2E：设置写入名册、新开存档同步、切换用户同步、生图流程读取主角特征且不触发主角头像', async () => {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aigal2-uapp-e2e-'));
  const DATA = path.join(TMP, 'data');
  fs.mkdirSync(DATA, { recursive: true });

  const capturedAgentUserMsgs = [];
  const capturedPainterProseMsgs = [];
  let fakeModel, fakeImageServer, child;

  try {
    // Mock LLM server (main AI + story agent + pure prose pass)
    let seq = 0;
    fakeModel = await new Promise((resolve) => {
      const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', c => chunks.push(c));
        req.on('end', () => {
          let body = {};
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
          seq++;
          const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
          const sysText = String((body.messages && body.messages[0] && body.messages[0].content) || '');
          const userText = String((body.messages && body.messages[body.messages.length - 1] && body.messages[body.messages.length - 1].content) || '');
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });

          if (!hasTools) {
            if (sysText.includes('纯自然语言改写')) {
              // Painter second pass (pure natural prose)
              capturedPainterProseMsgs.push(userText);
              sendSse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: JSON.stringify({ prose: 'An elf young man with short silver hair and gold eyes holding hands with a young woman with black hair in a warm library.' }) }, finish_reason: null }] });
              sendSse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }, true);
              res.end();
              return;
            }
            if (sysText.includes('画面导演')) {
              capturedAgentUserMsgs.push(userText);
              const payload = {
                participants: ['主角', '九条静香'],
                portrait: null,
                triggerImage: true,
                imagePrompt: 'character: 主角; scene: holding hands in the library under warm afternoon sunlight',
                debutImagePrompt: null,
                nsfwEnd: false,
                sceneImagePrompt: '',
                triggerVideo: false,
                videoPrompt: '',
                actions: [],
              };
              sendSse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: JSON.stringify(payload) }, finish_reason: null }] });
              sendSse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }, true);
              res.end();
              return;
            }
            sendSse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: '{}' }, finish_reason: null }] });
            sendSse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }, true);
            res.end();
            return;
          }

          const hasToolResult = (body.messages || []).some(m => m.role === 'tool');
          const calls = hasToolResult
            ? [{
                name: 'finish_turn',
                args: {
                  mood: 'relaxed',
                  actions: ['牵住她的手【成功率 90%】', '先翻开古籍【成功率 80%】'],
                  summarize: '下午 | 图书馆 | 亚瑟与静香 | 交谈',
                  triggerImage: true,
                },
              }]
            : [{
                name: 'write_story',
                args: {
                  content: '九条静香：『你的银发在阳光下很显眼呢。』\n\n我走进图书馆，与她并肩站在窗边。',
                },
              }, {
                name: 'update_roster',
                args: {
                  characters: [{
                    name: '九条静香',
                    race_gender: 'human_girl',
                    age: 'young_adult',
                    hair_color: 'black_hair',
                    hair_length: 'long_hair',
                    eye_color: 'red_eyes',
                    top: 'school_uniform',
                    description: '学院图书馆管理员',
                  }],
                },
              }];
          calls.forEach((c, i) => {
            sendSse(res, {
              choices: [{
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [{ index: i, id: 'call_' + seq + '_' + i, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }],
                },
                finish_reason: null,
              }],
            });
          });
          sendSse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }, true);
          res.end();
        });
      });
      server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
    });

    // Mock OpenAI-compatible image endpoint to capture final CG prompt
    const imageRequests = [];
    fakeImageServer = await new Promise((resolve) => {
      const server = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', c => chunks.push(c));
        req.on('end', () => {
          try { imageRequests.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); } catch {}
          // 1x1 transparent PNG base64
          const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ b64_json: png }] }));
        });
      });
      server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
    });

    const port = await freePort();
    const logFd = fs.openSync(path.join(TMP, 'server.log'), 'w');
    child = spawn(NODE, ['server/index.js'], {
      cwd: ROOT,
      env: Object.assign({}, process.env, { AI_GAL_DATA_DIR: DATA, PORT: String(port), AI_GAL_OPEN_BROWSER: '0' }),
      stdio: ['ignore', logFd, logFd],
    });
    fs.closeSync(logFd);
    await waitReady(port);

    // 1. Check /api/user/appearance-options
    let r = await request(port, 'GET', '/api/user/appearance-options');
    assert.equal(r.status, 200, r.text);
    const optRes = JSON.parse(r.text);
    assert.equal(optRes.fields.length, USER_APPEARANCE_OPTIONS.length);
    assert.ok(optRes.fields.some(f => f.key === 'gender' && f.label === '性别'));
    assert.ok(optRes.fields.some(f => f.key === 'race' && f.label === '种族'));
    assert.ok(optRes.fields.some(f => f.key === 'age' && f.label === '年龄'));
    assert.ok(optRes.fields.some(f => f.key === 'hair_color' && f.label === '发色'));

    // 2. Setup provider + character card + first conversation BEFORE setting appearance
    r = await request(port, 'POST', '/api/providers', {
      name: 'fake', provider_type: 'openai',
      base_url: 'http://127.0.0.1:' + fakeModel.port + '/v1', api_key: 'dummy', model: 'fake-tools',
      temperature: 0.8, max_tokens: 4096, is_default: 1, thinking: 0,
    });
    assert.ok(r.status === 200 || r.status === 201, r.text);
    const providerId = JSON.parse(r.text).id;

    r = await request(port, 'POST', '/api/characters', {
      name: '测试卡',
      description: '{{user}}来到魔法学院。',
      personality: '温柔',
      scenario: '魔法学院',
      markup_mode: 'game-xml',
      system_prompt: '',
      first_message: '午后的图书馆十分安静。',
      book_activation: 'off',
    });
    assert.ok(r.status === 200 || r.status === 201, r.text);
    const cardId = JSON.parse(r.text).id;

    r = await request(port, 'POST', '/api/conversations', { character_id: cardId, title: 'conv1' });
    assert.ok(r.status === 200 || r.status === 201, r.text);
    const conv1 = JSON.parse(r.text);

    const db = new Database(path.join(DATA, 'server/db/data.db'));
    const save1 = db.prepare('SELECT save_path FROM saves WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1').get(conv1.id);
    // Enable openai image mode pointing to fakeImageServer so CG prompt reaches it
    db.prepare(`UPDATE image_settings SET mode = 'openai', gen_mode = 'natural', api_url = ?, api_key = '', model = 'fake-img' WHERE id = 'default'`)
      .run('http://127.0.0.1:' + fakeImageServer.port + '/v1');
    db.prepare("INSERT INTO app_settings(key,value) VALUES('image_enabled','true') ON CONFLICT(key) DO UPDATE SET value='true'").run();
    db.prepare("INSERT INTO app_settings(key,value) VALUES('roll_enabled','false') ON CONFLICT(key) DO UPDATE SET value='false'").run();
    db.prepare("INSERT INTO app_settings(key,value) VALUES('roster_keeper_enabled','false') ON CONFLICT(key) DO UPDATE SET value='false'").run();
    db.prepare("INSERT INTO app_settings(key,value) VALUES('story_agent_provider_id',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(providerId));
    db.close();

    const rosterPath1 = path.join(save1.save_path, 'character_roster.json');
    assert.equal(fs.existsSync(rosterPath1), false, '未设置外貌时不应写入空白玩家条目');

    // 3. Update active user with appearance settings
    const activeUser = JSON.parse((await request(port, 'GET', '/api/user/active')).text);
    r = await request(port, 'PUT', '/api/user/' + activeUser.id, {
      name: '亚瑟',
      persona_name: '勇者亚瑟',
      intro: '学院新生',
      appearance: {
        gender: 'boy',
        race: 'elf',
        age: 'young_adult',
        hair_color: 'silver_hair',
        hair_length: 'short_hair',
        eye_color: 'gold_eyes',
        top: 'trench_coat',
      },
    });
    assert.equal(r.status, 200, r.text);
    const updatedUser = JSON.parse(r.text);
    assert.equal(updatedUser.roster_tags['种族性别'], 'elf_boy');
    assert.equal(updatedUser.roster_tags['发色'], 'silver_hair');
    assert.equal(updatedUser.roster_tags['罩杯'], 'none');

    assert.equal(fs.existsSync(rosterPath1), true, '保存后应立即写入已有存档名册');
    let roster1 = JSON.parse(fs.readFileSync(rosterPath1, 'utf8'));
    assert.ok(roster1['勇者亚瑟']);
    assert.equal(roster1['勇者亚瑟'].is_player, true);
    assert.equal(roster1['勇者亚瑟'].avatar, '已有头像');
    assert.equal(roster1['勇者亚瑟']['种族性别'], 'elf_boy');
    assert.equal(roster1['勇者亚瑟']['年龄'], 'young_adult');
    assert.equal(roster1['勇者亚瑟']['发色'], 'silver_hair');
    assert.equal(roster1['勇者亚瑟']['瞳色'], 'gold_eyes');

    // 4. Create second user & activate globally (no conversation_id) -> must NOT overwrite conv1 bound to user 1
    r = await request(port, 'POST', '/api/user', {
      name: '莉莉丝',
      appearance: { gender: 'girl', race: 'demon', hair_color: 'red_hair', eye_color: 'purple_eyes' },
    });
    assert.equal(r.status, 201, r.text);
    const user2 = JSON.parse(r.text);
    r = await request(port, 'POST', `/api/user/${user2.id}/activate`);
    assert.equal(r.status, 200, r.text);
    roster1 = JSON.parse(fs.readFileSync(rosterPath1, 'utf8'));
    assert.ok(roster1['勇者亚瑟'], '全局切换角色不得覆盖已绑定角色1的存档名册');
    assert.equal(roster1['莉莉丝'], undefined);

    // 5. Create second conversation while user 2 is active -> binds save2 to user 2, isolated from save1
    r = await request(port, 'POST', '/api/conversations', { character_id: cardId, title: 'conv2' });
    assert.ok(r.status === 200 || r.status === 201, r.text);
    const conv2 = JSON.parse(r.text);
    const db2 = new Database(path.join(DATA, 'server/db/data.db'), { readonly: true });
    const save2 = db2.prepare('SELECT save_path, user_id FROM saves WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1').get(conv2.id);
    const save1Row = db2.prepare('SELECT user_id FROM saves WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1').get(conv1.id);
    db2.close();
    assert.equal(save1Row.user_id, activeUser.id);
    assert.equal(save2.user_id, user2.id);
    const rosterPath2 = path.join(save2.save_path, 'character_roster.json');
    assert.equal(fs.existsSync(rosterPath2), true);
    let roster2 = JSON.parse(fs.readFileSync(rosterPath2, 'utf8'));
    assert.equal(roster2['莉莉丝']['种族性别'], 'demon_girl');
    assert.equal(roster2['莉莉丝']['发色'], 'red_hair');

    // Editing user 1 updates save1 only; save2 stays isolated
    r = await request(port, 'PUT', '/api/user/' + activeUser.id, {
      appearance: {
        gender: 'boy',
        race: 'elf',
        age: 'young_adult',
        hair_color: 'blonde_hair',
        hair_length: 'short_hair',
        eye_color: 'gold_eyes',
        top: 'trench_coat',
      },
    });
    assert.equal(r.status, 200, r.text);
    roster1 = JSON.parse(fs.readFileSync(rosterPath1, 'utf8'));
    roster2 = JSON.parse(fs.readFileSync(rosterPath2, 'utf8'));
    assert.equal(roster1['勇者亚瑟']['发色'], 'blonde_hair');
    assert.equal(roster2['莉莉丝']['发色'], 'red_hair');

    // Restore user 1's silver_hair for the chat turn test
    r = await request(port, 'PUT', '/api/user/' + activeUser.id, {
      appearance: {
        gender: 'boy',
        race: 'elf',
        age: 'young_adult',
        hair_color: 'silver_hair',
        hair_length: 'short_hair',
        eye_color: 'gold_eyes',
        top: 'trench_coat',
      },
    });
    assert.equal(r.status, 200, r.text);

    // Explicit switch inside conv1 rebinds conv1 to user 2, then back to user 1
    r = await request(port, 'POST', `/api/user/${user2.id}/activate`, { conversation_id: conv1.id });
    assert.equal(r.status, 200, r.text);
    roster1 = JSON.parse(fs.readFileSync(rosterPath1, 'utf8'));
    assert.equal(roster1['勇者亚瑟'], undefined);
    assert.equal(roster1['莉莉丝']['种族性别'], 'demon_girl');

    r = await request(port, 'POST', `/api/user/${activeUser.id}/activate`, { conversation_id: conv1.id });
    assert.equal(r.status, 200, r.text);
    roster1 = JSON.parse(fs.readFileSync(rosterPath1, 'utf8'));
    assert.equal(roster1['勇者亚瑟']['种族性别'], 'elf_boy');
    roster2 = JSON.parse(fs.readFileSync(rosterPath2, 'utf8'));
    assert.equal(roster2['莉莉丝']['种族性别'], 'demon_girl', 'conv2 应继续保持绑定角色 2');

    // 6. Portrait generation for protagonist/persona must be skipped
    r = await request(port, 'POST', '/api/images/generate', {
      type: 'portrait', character_name: '亚瑟', prompt: '1boy', conversation_id: conv1.id,
    });
    assert.equal(JSON.parse(r.text).status, 'skipped');
    r = await request(port, 'POST', '/api/images/generate', {
      type: 'portrait', character_name: '勇者亚瑟', prompt: '1boy', conversation_id: conv1.id,
    });
    assert.equal(JSON.parse(r.text).status, 'skipped');

    // 7. Run a chat turn triggering CG with participant '主角'
    r = await chat(port, { conversation_id: conv1.id, content: '我走进图书馆和九条静香打招呼。', provider_id: providerId });
    assert.equal(r.status, 200, r.text);

    // Wait briefly for async background CG request to reach fakeImageServer
    const t0 = Date.now();
    while (imageRequests.length === 0 && Date.now() - t0 < 5000) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    assert.ok(capturedAgentUserMsgs.length >= 1, '画面导演应收到上下文');
    assert.ok(capturedAgentUserMsgs[0].includes('勇者亚瑟(主角·已有头像)'), '名册上下文应包含主角标记: ' + capturedAgentUserMsgs[0]);
    assert.ok(capturedAgentUserMsgs[0].includes('"种族性别":"elf_boy"'), '名册上下文应包含英文tag');
    assert.ok(capturedAgentUserMsgs[0].includes('"发色":"silver_hair"'), '名册上下文应包含发色tag');

    assert.ok(capturedPainterProseMsgs.length >= 1, '纯自然语言第二趟应被调用并收到标签包');
    const cgProseMsg = capturedPainterProseMsgs.find(m => m.includes('【本轮任务】cg'));
    assert.ok(cgProseMsg, '应包含 CG 任务的第二趟调用');
    assert.ok(cgProseMsg.includes('a_elf_boy'), '第二趟标签包应含主角整词 a_elf_boy: ' + cgProseMsg);
    assert.ok(cgProseMsg.includes('silver_hair'), '第二趟标签包应含主角发色 silver_hair: ' + cgProseMsg);
    assert.ok(cgProseMsg.includes('gold_eyes'), '第二趟标签包应含主角瞳色 gold_eyes: ' + cgProseMsg);
    assert.ok(cgProseMsg.includes('trench_coat'), '第二趟标签包应含主角上衣 trench_coat: ' + cgProseMsg);

    assert.ok(imageRequests.length >= 1, 'CG 生图请求应送达图像接口');
    const finalRoster = JSON.parse(fs.readFileSync(rosterPath1, 'utf8'));
    assert.equal(finalRoster['勇者亚瑟'].avatar, '已有头像', '主角名册不应被覆写为 pending');
    assert.equal(finalRoster['勇者亚瑟'].debut_cg, undefined, '主角不应触发登场 CG');

    // 8. Verify stable ordering, repeated user switching, deleting active user, and protecting last user
    let listRes = JSON.parse((await request(port, 'GET', '/api/user')).text);
    assert.deepEqual(listRes.map(u => u.id), [activeUser.id, user2.id], '用户列表应按 id 升序稳定排列');
    assert.equal(listRes.filter(u => u.is_active === 1).length, 1);

    await request(port, 'POST', `/api/user/${user2.id}/activate`);
    listRes = JSON.parse((await request(port, 'GET', '/api/user')).text);
    assert.deepEqual(listRes.map(u => u.id), [activeUser.id, user2.id], '切换后列表顺序仍保持稳定');
    let activeNow = JSON.parse((await request(port, 'GET', '/api/user/active')).text);
    assert.equal(activeNow.id, user2.id);

    // Delete the currently active user (user2) while passing conv2 -> auto-switches to activeUser
    r = await request(port, 'DELETE', `/api/user/${user2.id}?conversation_id=${encodeURIComponent(conv2.id)}`);
    assert.equal(r.status, 200, r.text);
    const delBody = JSON.parse(r.text);
    assert.equal(delBody.deleted_id, user2.id);
    assert.ok(delBody.active_user && delBody.active_user.id === activeUser.id, '删除当前激活用户后应自动切回剩余用户');
    activeNow = JSON.parse((await request(port, 'GET', '/api/user/active')).text);
    assert.equal(activeNow.id, activeUser.id);
    roster2 = JSON.parse(fs.readFileSync(rosterPath2, 'utf8'));
    assert.equal(roster2['莉莉丝'], undefined);
    assert.equal(roster2['勇者亚瑟']['种族性别'], 'elf_boy');

    // Deleting the last remaining user must be rejected with 400
    r = await request(port, 'DELETE', `/api/user/${activeUser.id}`);
    assert.equal(r.status, 400, r.text);
    listRes = JSON.parse((await request(port, 'GET', '/api/user')).text);
    assert.equal(listRes.length, 1);
    assert.equal(listRes[0].id, activeUser.id);
  } finally {
    if (child && !child.killed) { try { child.kill('SIGTERM'); } catch {} }
    if (fakeModel && fakeModel.server) { try { fakeModel.server.close(); } catch {} }
    if (fakeImageServer && fakeImageServer.server) { try { fakeImageServer.server.close(); } catch {} }
    if (!process.env.KEEP_TMP) { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
  }
});
