'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const NODE = path.join(ROOT, 'runtime/node.exe');
const Database = require(path.join(ROOT, 'node_modules/better-sqlite3'));
const brainSplit = require(path.join(ROOT, 'server/utils/brainSplit'));
const toolTextStream = require(path.join(ROOT, 'server/utils/toolTextStream'));
const generation = require(path.join(ROOT, 'server/utils/generation'));
const staticLore = require(path.join(ROOT, 'server/utils/staticLore'));

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function sendSse(res, obj, finish) {
  res.write('data: ' + JSON.stringify(obj) + '\n\n');
  if (finish) res.write('data: [DONE]\n\n');
}

function request(port, method, url, body, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: url,
      method,
      headers: Object.assign(
        { 'Content-Type': 'application/json' },
        data ? { 'Content-Length': Buffer.byteLength(data) } : {}
      ),
      timeout,
    }, res => {
      let text = '';
      res.on('data', c => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout ' + url)));
    if (data) req.write(data);
    req.end();
  });
}

function streamReq(port, body) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const data = JSON.stringify(body);
    const events = [];
    let raw = '';
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/api/chat/stream',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
      },
      timeout: 30000,
    }, res => {
      res.on('data', c => {
        raw += c.toString();
        let i;
        while ((i = raw.indexOf('\n\n')) >= 0) {
          const block = raw.slice(0, i);
          raw = raw.slice(i + 2);
          const em = block.match(/^event:\s*(\S+)/m);
          const dm = block.match(/^data:\s*([\s\S]*)$/m);
          if (em) {
            let d;
            try { d = JSON.parse(dm ? dm[1] : ''); } catch (e) { d = dm ? dm[1] : ''; }
            events.push({ event: em[1], data: d });
          }
        }
      });
      res.on('end', () => resolve({ status: res.statusCode, events, elapsedMs: Date.now() - t0 }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('stream timeout')));
    req.write(data);
    req.end();
  });
}

async function waitReady(port) {
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    try {
      const r = await request(port, 'GET', '/api/health', null, 1500);
      if (r.status === 200) return;
    } catch (e) { /* retry */ }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('server not ready');
}

// ── P1-1: toolTextStream 嵌套字符串含花括号/方括号不破坏 depth ─────────────────
test('P1-1: toolTextStream 在嵌套字段含未配对花括号/方括号时仍完整提取后续 story', () => {
  const payload = JSON.stringify({
    mood: 'suspense',
    actions: ['检查 {铁盒【成功率 85%】', '撬开 ]暗格}【成功率 60%】'],
    status: { '备注': '左括号 { 与方括号 [ 不配对' },
    new_characters: [{ name: '林汐', description: '戴着 }奇怪挂坠{' }],
    story: '走廊灯忽明忽暗。\n\n林汐：『别碰那个盒子。』',
  });
  for (const step of [1, 5, 17, payload.length]) {
    let out = '';
    const extractor = toolTextStream.createToolTextExtractor((delta) => { out += delta; });
    for (let i = 0; i < payload.length; i += step) {
      extractor.push(0, payload.slice(i, i + step));
    }
    extractor.finish();
    assert.equal(out, '走廊灯忽明忽暗。\n\n林汐：『别碰那个盒子。』', 'chunk step=' + step);
  }
});

// ── P1-2: generation 区分正常下一轮 (epoch) 与回滚作废 (rollbackEpoch) ────────
test('P1-2: generation.isRollbackValid 在正常进入下一轮时不误杀旧后台任务，invalidate 后全部失效', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aigal-gen-rb-'));
  try {
    const t1 = generation.beginGeneration('conv-rb-1', dir, 1);
    const t2 = generation.beginGeneration('conv-rb-1', dir, 2);
    assert.equal(generation.isCurrent(t1), false, '前台流应只认最新轮次');
    assert.equal(generation.isCurrent(t2), true);
    assert.equal(generation.isRollbackValid(t1), true, '正常进入下一轮不应作废上一轮后台任务');
    assert.equal(generation.isRollbackValid(t2), true);

    const t3 = generation.invalidate(t2, dir);
    assert.equal(generation.isRollbackValid(t1), false, 'invalidate 后所有历史后台任务必须失效');
    assert.equal(generation.isRollbackValid(t2), false);
    assert.equal(generation.isRollbackValid(t3), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── P1-3: FILE_TOOLS 不含 $ref / definitions，全内联兼容网关 ───────────────────
test('P1-3: FILE_TOOLS 完全内联 rosterCharacter，不含 $ref 或 definitions', () => {
  const serialized = JSON.stringify(brainSplit.FILE_TOOLS);
  assert.equal(serialized.includes('"$ref"'), false, 'FILE_TOOLS 不应包含 JSON Schema $ref');
  const commitTool = brainSplit.FILE_TOOLS.find(t => t.function.name === 'commit_turn');
  const rosterTool = brainSplit.FILE_TOOLS.find(t => t.function.name === 'update_roster');
  assert.ok(commitTool.function.parameters.properties.new_characters.items.properties.name);
  assert.ok(rosterTool.function.parameters.properties.characters.items.properties.name);
  assert.equal(commitTool.function.parameters.definitions, undefined);
  assert.equal(rosterTool.function.parameters.definitions, undefined);
});

// ── P0-4: SFW 剧情 CG 契约传递 mainTriggerImage ────────────────────────────────
test('P0-4: buildStoryAgentInput 透传 mainTriggerImage 且 MERGED_AGENT_SYS 放行日常剧情 CG', () => {
  assert.match(brainSplit.MERGED_AGENT_SYS, /场景状态=日常 且 【主AI剧情出图请求】=是/);
  const inputYes = brainSplit.buildStoryAgentInput({
    sceneState: '日常',
    narrative: '雨夜天台，两人对峙。',
    mainTriggerImage: true,
  });
  const inputNo = brainSplit.buildStoryAgentInput({
    sceneState: '日常',
    narrative: '普通寒暄。',
    mainTriggerImage: false,
  });
  assert.match(inputYes, /【主AI剧情出图请求】是/);
  assert.match(inputNo, /【主AI剧情出图请求】否/);
});

// ── P1-4: staticLore 使用 _triggerIndex 精确定位回退文件 ───────────────────────
test('P1-4: staticLore 在索引未命中时优先使用 _triggerIndex 而非子集下标', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aigal-lore-idx-'));
  try {
    fs.writeFileSync(path.join(dir, 'wb-01-第一.md'), '# 第一', 'utf8');
    fs.writeFileSync(path.join(dir, 'wb-02-第二.md'), '# 第二', 'utf8');
    fs.writeFileSync(path.join(dir, 'wb-03-第三.md'), '# 第三', 'utf8');
    const mapped = staticLore.buildTriggeredLoreMapping(dir, '', [
      { comment: '未写入索引的条目', _triggerIndex: 2 },
    ]);
    assert.deepEqual(mapped, ['wb-03-第三.md']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── E2E: P0-1 降级不崩 + P0-3/P0-5 deferMedia 无15s挂起且补全字段 + P1-1/P1-4 ──
test('E2E 回归：plain_text_fallback、deferMedia 字段与快速释放、多步不误清屏、前缀交替', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aigal-audit-e2e-'));
  const dataDir = path.join(tmp, 'data');
  const logFile = path.join(tmp, 'server.log');
  fs.mkdirSync(dataDir, { recursive: true });

  let mode = 'defer_cg';
  const captured = [];
  const fakeServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) {}
      captured.push(body);
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
      const hasToolResult = Array.isArray(body.messages) && body.messages.some(m => m.role === 'tool');

      if (!hasTools) {
        // 画面导演（非流式）
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: JSON.stringify({
                participants: ['白露'],
                triggerImage: true,
                imagePrompt: '1girl, solo, standing on rooftop in rain, dramatic lighting\n\nA girl stands in the rain on a rooftop at night, looking back with resolve.',
                debutImagePrompt: null,
                nsfwEnd: false,
                sceneImagePrompt: '',
                triggerVideo: false,
                videoPrompt: '',
              }),
            },
          }],
        }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (mode === 'plain_fallback') {
        sendSse(res, {
          choices: [{
            index: 0,
            delta: { role: 'assistant', content: '雨停了。\n\n白露：『走吧，我们回教室。』' },
            finish_reason: 'stop',
          }],
        }, true);
      } else if (mode === 'multi_step') {
        if (!hasToolResult) {
          const args = JSON.stringify({ content: '第一段正文。\n\n白露：『等等我。』' });
          sendSse(res, {
            choices: [{
              index: 0,
              delta: {
                role: 'assistant',
                tool_calls: [{ index: 0, id: 'c_w1', type: 'function', function: { name: 'write_story', arguments: args } }],
              },
              finish_reason: 'tool_calls',
            }],
          }, true);
        } else {
          const args = JSON.stringify({
            mood: 'relaxed',
            actions: ['牵住她的手【成功率 90%】', '转身离开【成功率 75%】'],
            summarize: '傍晚 | 走廊 | 白露 | 并肩离开',
            status: {},
            triggerImage: false,
          });
          sendSse(res, {
            choices: [{
              index: 0,
              delta: {
                role: 'assistant',
                tool_calls: [{ index: 0, id: 'c_f1', type: 'function', function: { name: 'finish_turn', arguments: args } }],
              },
              finish_reason: 'tool_calls',
            }],
          }, true);
        }
      } else {
        // defer_cg: commit_turn + triggerImage:true + reasoning
        const args = JSON.stringify({
          mood: 'suspense',
          actions: ['上前一步【成功率 85%】', '保持沉默【成功率 70%】'],
          summarize: '雨夜 | 天台 | 白露 | 雨中对峙',
          status: { '地点': '天台' },
          triggerImage: true,
          worldStatePatch: [],
          new_characters: [],
          story: '雨点砸在天台铁网上。\n\n白露：『你终于来了。』',
        });
        sendSse(res, {
          choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: '构思天台雨夜戏' }, finish_reason: null }],
        });
        sendSse(res, {
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{ index: 0, id: 'c_commit_1', type: 'function', function: { name: 'commit_turn', arguments: args } }],
            },
            finish_reason: 'tool_calls',
          }],
        }, true);
      }
      res.end();
    });
  });

  let child;
  try {
    await new Promise(resolve => fakeServer.listen(0, '127.0.0.1', resolve));
    const fakePort = fakeServer.address().port;
    const port = await freePort();
    const fd = fs.openSync(logFile, 'w');
    child = spawn(NODE, ['server/index.js'], {
      cwd: ROOT,
      env: Object.assign({}, process.env, { AI_GAL_DATA_DIR: dataDir, PORT: String(port), AI_GAL_OPEN_BROWSER: '0' }),
      stdio: ['ignore', fd, fd],
    });
    fs.closeSync(fd);
    await waitReady(port);

    let r = await request(port, 'POST', '/api/providers', {
      name: 'fake', provider_type: 'openai',
      base_url: 'http://127.0.0.1:' + fakePort + '/v1', api_key: 'k', model: 'fake-m',
      temperature: 0.7, max_tokens: 4096, is_default: 1, thinking: 0,
    });
    assert.ok(r.status === 200 || r.status === 201);
    const providerId = JSON.parse((await request(port, 'GET', '/api/providers')).text)[0].id;

    r = await request(port, 'POST', '/api/characters', {
      name: '雨夜测试卡',
      description: '白露是女主角。',
      personality: '冷静',
      scenario: '教学楼天台',
      first_message: '微风吹过走廊。\n\n白露：『放学后天台见。』',
      book_activation: 'off',
    });
    const cardId = JSON.parse(r.text).id;
    r = await request(port, 'POST', '/api/conversations', { character_id: cardId, title: 'audit-e2e' });
    const convId = JSON.parse(r.text).id;

    const db = new Database(path.join(dataDir, 'server/db/data.db'));
    const set = (k, v) => db.prepare('INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v);
    set('image_enabled', 'true');
    set('image_settings', JSON.stringify({ mode: 'api', gen_mode: 'anima' }));
    set('roll_enabled', 'true');
    set('roster_keeper_enabled', 'false');
    set('plain_text_fallback', 'true');
    db.close();

    // 1) Round 1: 多步 write_story -> finish_turn，验证 finish_turn 不触发 reset 清屏，且静态资料后紧跟 assistant
    mode = 'multi_step';
    const res1 = await streamReq(port, {
      conversation_id: convId, content: '1、跟她一起下楼。', provider_id: providerId,
    });
    const deltas1 = res1.events.filter(e => e.event === 'story_delta');
    const resets1 = deltas1.filter(e => e.data && e.data.reset === true);
    assert.equal(resets1.length, 0, '正常 write_story -> finish_turn 不应发送 reset 清屏');
    const streamedText1 = deltas1.map(e => (e.data && e.data.delta) || '').join('');
    assert.match(streamedText1, /第一段正文/);

    const mainReq1 = captured.find(c => Array.isArray(c.tools) && c.tools.length);
    const loreIdx = mainReq1.messages.findIndex(m => m.role === 'user' && String(m.content).includes('<reference_data priority="low">'));
    assert.ok(loreIdx > 0, '应存在静态资料前缀');
    assert.equal(mainReq1.messages[loreIdx + 1].role, 'assistant', '静态资料前缀后应紧跟 assistant 应答避免连续 user');

    // 2) Round 2: deferMedia + SFW CG + Roll：不应挂起 15 秒，且 done 含 tokenStats / roll / reasoning / imagePending
    mode = 'defer_cg';
    const res2 = await streamReq(port, {
      conversation_id: convId, content: '2、推开天台门。', provider_id: providerId,
      roll_from_option: true, roll_rate: 85,
    });
    assert.ok(res2.elapsedMs < 8000, 'SSE 应在 done 后立即关闭而非挂起 15 秒，实际耗时: ' + res2.elapsedMs + 'ms');
    const done2 = res2.events.find(e => e.event === 'done');
    assert.ok(done2 && done2.data && !done2.data.error, 'done 应成功返回');
    assert.ok(done2.data.tokenStats && typeof done2.data.tokenStats.contextTokens === 'number', 'deferMedia 同步阶段必须返回 tokenStats');
    assert.ok(done2.data.roll && typeof done2.data.roll.die === 'number', 'deferMedia 同步阶段必须返回 roll');
    assert.equal(done2.data.formatted.reasoning, '构思天台雨夜戏', 'deferMedia 同步阶段必须返回 reasoning');
    assert.equal(done2.data.formatted.imagePending, true, '有出图意图时 imagePending 必须为 true');

    // 等待后台画面导演发完请求，验证其收到了【主AI剧情出图请求】是
    await new Promise(resolve => setTimeout(resolve, 400));
    const directorReq = captured.find(c => !Array.isArray(c.tools) || !c.tools.length);
    assert.ok(directorReq, '后台画面导演应已执行');
    const directorUser = directorReq.messages.find(m => m.role === 'user');
    assert.match(String(directorUser && directorUser.content), /【主AI剧情出图请求】是/);

    // 3) Round 3: plain_text_fallback：模型未调工具直接吐正文时应降级成功并带 notice，不抛错
    mode = 'plain_fallback';
    const res3 = await streamReq(port, {
      conversation_id: convId, content: '3、回到教室。', provider_id: providerId,
    });
    const err3 = res3.events.find(e => e.event === 'error');
    assert.equal(err3, undefined, '开启 plain_text_fallback 后不应报 error: ' + JSON.stringify(err3));
    const done3 = res3.events.find(e => e.event === 'done');
    assert.ok(done3 && done3.data && !done3.data.error);
    assert.match(String(done3.data.content), /雨停了/);
    assert.match(String(done3.data.notice || ''), /降级模式/);
  } finally {
    if (child) child.kill('SIGTERM');
    fakeServer.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── P0-2: public/js/api.js 在 done 后仍能真实读到 media_ready 且不死锁 ────────
test('P0-2: public/js/api.js done 后可继续接收 media_ready 并在收到后立刻退出', async () => {
  const vm = require('vm');
  const apiCode = fs.readFileSync(path.join(ROOT, 'public/js/api.js'), 'utf8');
  const enc = new TextEncoder();
  const sandbox = {
    window: {},
    console,
    TextDecoder,
    setTimeout,
    clearTimeout,
    AbortController,
    fetch: async () => ({
      ok: true,
      status: 200,
      body: {
        getReader() {
          let step = 0;
          return {
            async read() {
              if (step === 0) {
                step++;
                return {
                  done: false,
                  value: enc.encode('event: done\ndata: {"id":"m1","role":"assistant","content":"正文","formatted":{"imagePending":true}}\n\n'),
                };
              }
              if (step === 1) {
                step++;
                await new Promise(r => setTimeout(r, 30));
                return {
                  done: false,
                  value: enc.encode('event: media_ready\ndata: {"turn":1,"message_id":"m1","imagePending":false,"formatted":{"imagePending":false}}\n\n'),
                };
              }
              return { done: true, value: undefined };
            },
            async cancel() {},
          };
        },
      },
    }),
  };
  vm.runInNewContext(apiCode + '\nwindow.ChatAPI = ChatAPI;', sandbox);
  let doneSeen = false;
  let mediaPayload = null;
  let imagePending = false;
  const t0 = Date.now();
  await sandbox.window.ChatAPI.stream('conv-1', 'hello', null, {
    mediaWaitMs: 3000,
    waitsForMedia: () => imagePending,
    onDone: (d) => { doneSeen = true; imagePending = !!(d && d.formatted && d.formatted.imagePending); },
    onMediaReady: (d) => { mediaPayload = d; },
  });
  const elapsed = Date.now() - t0;
  assert.equal(doneSeen, true);
  assert.ok(mediaPayload && mediaPayload.message_id === 'm1', '应真实收到 done 之后的 media_ready 帧');
  assert.ok(elapsed < 1000, '收到 media_ready 后应立刻退出，不应空等超时，实际耗时: ' + elapsed + 'ms');
});

