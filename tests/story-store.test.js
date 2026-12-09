'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const store = require('../server/utils/brainStore.js');
const split = require('../server/utils/brainSplit.js');

function withSave(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-store-test-'));
  const savePath = path.join(root, 'saves', 'game0001', 'save0001');
  try {
    return run(savePath, root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    assert.equal(fs.existsSync(root), false, '临时目录必须自行清理');
  }
}

test('story/meta/turn 文件名使用四位轮次编号', () => {
  assert.equal(store.storyName(7), 'story-0007.md');
  assert.equal(store.metaName(7), 'meta-0007.json');
  assert.equal(store.turnName(7), 'turn-0007.md');
  assert.equal(store.storyName(12345), 'story-12345.md');
});

test('resolveSafe 仅接受白名单并防止路径穿越', () => withSave((savePath) => {
  const safe = path.join(savePath, 'brain', 'story-0001.md');
  assert.equal(store.resolveSafe(savePath, 'story-0001.md'), safe);
  assert.equal(store.resolveSafe(savePath, '../story-0001.md'), safe);
  assert.equal(store.resolveSafe(savePath, '..\\story-0001.md'), safe);
  assert.equal(store.resolveSafe(savePath, 'C:\\tmp\\meta-0001.json'), path.join(savePath, 'brain', 'meta-0001.json'));
  for (const name of ['', 'story-1.md', 'story-0001.txt', '../other.md', '/etc/passwd', 'meta-0001.json/../../x', 'memory.md ', null]) {
    assert.equal(store.resolveSafe(savePath, name), null, String(name));
  }
  assert.deepEqual(fs.readdirSync(savePath), ['brain']);
}));

test('brain 目录与 story 骨架按约定落盘', () => withSave((savePath) => {
  const dir = store.brainDir(savePath);
  assert.equal(dir, path.join(savePath, 'brain'));
  assert.equal(store.brainDir(savePath), dir);
  const file = store.initStoryFile(savePath, 3, '  推开教室门  ');
  assert.equal(file, path.join(dir, 'story-0003.md'));
  assert.equal(fs.readFileSync(file, 'utf8'), [
    '<!-- round:3 -->', '# 第 3 轮', '', '## 玩家行动', '推开教室门', '', '## 正文', '',
  ].join('\n'));
  assert.equal(store.readStory(savePath, 3), '');
}));

test('appendStory 首次创建骨架、分段追加并忽略空白输入', () => withSave((savePath) => {
  assert.equal(store.appendStory(savePath, 1, '  '), 0);
  assert.deepEqual(fs.readdirSync(path.join(savePath, 'brain')), []);
  assert.equal(store.appendStory(savePath, 1, '第一段'), 3);
  assert.equal(store.readStory(savePath, 1), '第一段');
  assert.equal(store.appendStory(savePath, 1, '第二段'), 3);
  assert.equal(store.readStory(savePath, 1), '第一段\n第二段');
}));

test('writeStory 覆盖正文并保留原玩家行动', () => withSave((savePath) => {
  store.initStoryFile(savePath, 2, '去图书馆');
  store.appendStory(savePath, 2, '旧正文');
  const file = store.writeStory(savePath, 2, '  新正文\n第二行  ');
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /## 玩家行动\n去图书馆\n/);
  assert.match(text, /## 正文\n新正文\n第二行\n$/);
  assert.equal(store.readStory(savePath, 2), '新正文\n第二行');
  store.writeStory(savePath, 2, '');
  assert.equal(store.readStory(savePath, 2), '');
  assert.match(fs.readFileSync(file, 'utf8'), /去图书馆/);
}));

test('story 读取支持 CRLF，缺正文标记时回退全文', () => {
  assert.equal(store.readStoryBody('## 玩家行动\r\n行动\r\n## 正文\r\n\r\n正文\r\n'), '正文');
  assert.equal(store.readStoryBody('  没有标题的正文  '), '没有标题的正文');
  assert.equal(store.readStoryBody(null), '');
});

test('meta 写入、读取、损坏回退与空输入', () => withSave((savePath) => {
  assert.equal(store.readMeta(savePath, 1), null);
  const file = store.writeMeta(savePath, 1, { mood: 'blue', actions: ['等待'] });
  assert.equal(file, path.join(savePath, 'brain', 'meta-0001.json'));
  assert.deepEqual(store.readMeta(savePath, 1), { mood: 'blue', actions: ['等待'] });
  fs.writeFileSync(file, '{broken', 'utf8');
  assert.equal(store.readMeta(savePath, 1), null);
  store.writeMeta(savePath, 2, null);
  assert.deepEqual(store.readMeta(savePath, 2), {});
}));

test('turn 写入覆盖，clearRound 只清理指定轮次', () => withSave((savePath) => {
  const file = store.writeTurn(savePath, 1, '第一版');
  assert.equal(file, path.join(savePath, 'brain', 'turn-0001.md'));
  assert.equal(fs.readFileSync(file, 'utf8'), '第一版');
  store.writeTurn(savePath, 1, '覆盖版');
  assert.equal(fs.readFileSync(file, 'utf8'), '覆盖版');
  assert.equal(store.readTurn(savePath, 1), '覆盖版');
  assert.equal(store.readTurn(savePath, 999), '');
  store.writeTurn(savePath, 1, '');
  assert.equal(fs.readFileSync(file, 'utf8'), '');
  store.initStoryFile(savePath, 1, '行动');
  store.writeMeta(savePath, 1, { mood: 'nomal' });
  store.initStoryFile(savePath, 2, '下一轮');
  store.writeMeta(savePath, 2, { mood: 'blue' });
  store.writeTurn(savePath, 2, '保留');
  store.clearRound(savePath, 1);
  assert.equal(fs.existsSync(file), false);
  assert.equal(store.readStory(savePath, 1), '');
  assert.equal(store.readMeta(savePath, 1), null);
  assert.equal(store.readStory(savePath, 2), '');
  assert.deepEqual(store.readMeta(savePath, 2), { mood: 'blue' });
  assert.equal(fs.readFileSync(path.join(savePath, 'brain', 'turn-0002.md'), 'utf8'), '保留');
  assert.doesNotThrow(() => store.clearRound(savePath, 999));
}));

test('memory 追加、读取、trim 与空输入', () => withSave((savePath) => {
  assert.equal(store.readMemory(savePath), '');
  assert.equal(store.appendMemory(savePath, ' \r\n '), 0);
  assert.equal(store.appendMemory(savePath, '  喜欢星空  '), 4);
  assert.equal(store.readMemory(savePath), '# 长期记忆\n喜欢星空\n');
  assert.equal(store.appendMemory(savePath, '害怕失败'), 4);
  assert.equal(store.readMemory(savePath), '# 长期记忆\n喜欢星空\n害怕失败\n');
}));

test('parseToolCallArguments 解析正常对象与空输入', () => {
  assert.deepEqual(split.parseToolCallArguments(''), {});
  assert.deepEqual(split.parseToolCallArguments('  {"content":"正文","n":1}  '), { content: '正文', n: 1 });
  assert.deepEqual(split.parseToolCallArguments('null'), null);
  assert.deepEqual(split.parseToolCallArguments('[1,2]'), null);
});

test('parseToolCallArguments 截取完整对象并忽略 XML 拖尾', () => {
  const args = { content: '正文 } 和 { 都要保留', nested: { n: 1 } };
  const raw = JSON.stringify(args) + '</think:opensource><tool_calls:opensource>...';
  assert.deepEqual(split.parseToolCallArguments(raw), args);
  assert.deepEqual(split.parseToolCallArguments('前缀 ' + JSON.stringify({ content: '好' }) + ' 后缀'), { content: '好' });
});

test('parseToolCallArguments 区分真正截断与字符串内转义', () => {
  const tricky = '引号" 反斜杠\\ 花括号{} 换行\n 结束';
  const args = { content: tricky, nested: { quote: '"' } };
  assert.deepEqual(split.parseToolCallArguments('noise ' + JSON.stringify(args) + ' trailing'), args);
  assert.equal(split.parseToolCallArguments('{"content":"没有闭合'), null);
  assert.equal(split.parseToolCallArguments('{"content":"好"'), null);
  assert.equal(split.parseToolCallArguments('{"content":"好\\"}'), null);
  assert.equal(split.parseToolCallArguments('没有对象'), null);
});

test('detectSceneState 尊重 hold=1，hold=0 时关键词回退', () => {
  assert.equal(split.detectSceneState('在图书馆读书', 1), 'NSFW');
  assert.equal(split.detectSceneState('在图书馆读书', true), 'NSFW');
  assert.equal(split.detectSceneState('赤裸', 0), 'NSFW');
  assert.equal(split.detectSceneState('亲吻 抚摸 床单', 0), 'NSFW');
  assert.equal(split.detectSceneState('在图书馆读书', 0), '日常');
  assert.equal(split.detectSceneState('清晨喝茶聊天', undefined), '日常');
  assert.equal(split.detectSceneState(null, 0), '日常');
});

test('isGenericName 拦截泛称但保留具体姓名', () => {
  for (const name of ['', '女生', '学生', '店员', '两个学生', '那位女学生', '事务室的人', '穿校服的学生们', '她']) {
    assert.equal(split.isGenericName(name), true, name);
  }
  for (const name of ['林晴', '星野', 'Alice', '王老师']) {
    assert.equal(split.isGenericName(name), false, name);
  }
});

test('fixParticipantCount 只校验不建议改写，原样保留标签', () => {
  // 历史行为会把 1girl + kiss 强改成 2girls，凭空多造一个角色；
  // 现在画面人数由子代理按剧情判定，代码不再改写。
  assert.equal(split.fixParticipantCount(''), '');
  assert.equal(split.fixParticipantCount('1girl, solo, smile'), '1girl, solo, smile');
  assert.equal(split.fixParticipantCount('1girl, kiss'), '1girl, kiss');
  assert.equal(split.fixParticipantCount('1boy, hugging'), '1boy, hugging');
  assert.equal(split.fixParticipantCount('2girls, 1boy, sex'), '2girls, 1boy, sex');
  // checkParticipantCount 只报告矛盾，不改内容
  assert.ok(split.checkParticipantCount('1girl, kiss').length > 0);
  assert.equal(split.checkParticipantCount('1girl, smile'), '');
  assert.ok(split.checkParticipantCount('2girls, sunset').length > 0);
  assert.equal(split.checkParticipantCount('2girls, kiss'), '');
});

test('normalizeActions 统一行动选项格式（剥包裹符/序号，成功率归一）', () => {
  const cases = [
    ['内容【成功率 90%】', '内容【成功率 90%】'],
    ['「内容【成功率 90%】」', '内容【成功率 90%】'],
    ['『内容【成功率 90%】』', '内容【成功率 90%】'],
    ['--1、「内容【成功率 90%】」', '内容【成功率 90%】'],
    ['- 1. 内容【成功率 90%】', '内容【成功率 90%】'],
    ['1、内容（成功率 90%）', '内容【成功率 90%】'],
    ['内容[90%]', '内容【成功率 90%】'],
    ['内容（90%）', '内容【成功率 90%】'],
    ['内容【成功率90%】', '内容【成功率 90%】'],
    ['内容【成功率 120%】', '内容【成功率 95%】'],
    ['内容【成功率 0%】', '内容【成功率 5%】'],
    ['没有成功率的选项', '没有成功率的选项'],
  ];
  for (const [input, want] of cases) {
    assert.equal(split.normalizeActions([input])[0], want, JSON.stringify(input));
  }
  assert.deepEqual(split.normalizeActions([]), []);
  assert.deepEqual(split.normalizeActions(['  ']), []);
  // 对象形态与混合形态
  assert.deepEqual(
    split.normalizeActions(['「选项A【90%】」', { text: '选项B（85%）' }, '- 3. 选项C']),
    ['选项A【成功率 90%】', '选项B【成功率 85%】', '选项C']
  );
});
test('buildButlerResult 间接归一化 portrait 并过滤泛称', () => {
  const single = split.buildButlerResult({
    mood: ' BLUE ', actions: ['观察', null, 42], summarize: ' 摘要 ', status: { hp: '3' },
    portrait: { '林晴': { '种族性别': 'human_girl', '发色': 'black_hair' } },
  });
  assert.deepEqual(single.portrait, { name: '林晴', '种族性别': 'human_girl', '发色': 'black_hair' });
  assert.equal(single.mood, 'blue');
  assert.deepEqual(single.actions, ['观察', '42']);
  assert.equal(single.summarize, '摘要');
  assert.deepEqual(single.status, { hp: '3' });
  const multi = split.buildButlerResult({
    portrait: [{ name: '林晴', 发色: 'black_hair' }, { '星野': { 发色: 'silver_hair' } }, { name: '女生' }, { 发色: 'blonde_hair' }, null],
  });
  assert.ok(Array.isArray(multi.portrait));
  assert.deepEqual(multi.portrait.map((p) => p.name), ['林晴', '星野']);
  assert.equal(split.buildButlerResult({ portrait: { '女生': { 发色: 'black_hair' } } }).portrait, null);
  assert.equal(split.buildButlerResult({ portrait: { 发色: 'black_hair' } }).portrait, null);
  assert.equal(split.buildButlerResult({ portrait: [{ name: '事务室的人', 发色: 'black_hair' }] }).portrait, null);
  assert.equal(split.buildButlerResult(null).portrait, null);
});

test('buildButlerResult 清洗 debutImagePrompt 并约束视频字段', () => {
  const r = split.buildButlerResult({
    debutImagePrompt: { '林晴': '  half_body, forest  ', '女生': '忽略', '空': '  ' },
    triggerVideo: true, videoPrompt: '  camera pans slowly  ',
  });
  assert.deepEqual(r.debutImagePrompt, { '林晴': 'half_body, forest' });
  assert.equal(r.triggerVideo, true);
  assert.equal(r.videoPrompt, 'camera pans slowly');
  assert.equal(r._source, 'brain-split');
  assert.equal(r.fixedText, '');
  assert.equal(r.memory, '');
  assert.equal(r.parseFailed, false);
  // 新架构：主 AI 只给 triggerImage（画面提示词由子代理补），true 必须保留不被降级。
  const wantImg = split.buildButlerResult({ triggerImage: true, triggerVideo: true, videoPrompt: ' ' });
  assert.equal(wantImg.mood, 'nomal');
  assert.equal(wantImg.triggerImage, true, '主AI 的 triggerImage=true 不得被空 imagePrompt 降级');
  assert.equal(wantImg.triggerVideo, false);
  assert.equal(wantImg.videoPrompt, '');
  // 未要求出图时保持 false。
  const noImg = split.buildButlerResult({});
  assert.equal(noImg.triggerImage, false);
});

test('syncAfterMessageDeletion 删除中间轮后重排文件并重建记忆', () => withSave((savePath) => {
  store.initStoryFile(savePath, 1, '行动1'); store.appendStory(savePath, 1, '正文1');
  store.writeMeta(savePath, 1, { mood: 'nomal' }); store.writeTurn(savePath, 1, '成品1');
  store.initStoryFile(savePath, 2, '行动2'); store.appendStory(savePath, 2, '正文2');
  store.writeMeta(savePath, 2, { mood: 'blue' }); store.writeTurn(savePath, 2, '成品2');
  store.initStoryFile(savePath, 3, '行动3'); store.appendStory(savePath, 3, '正文3');
  store.writeMeta(savePath, 3, { mood: 'relaxed' }); store.writeTurn(savePath, 3, '成品3');
  fs.writeFileSync(path.join(savePath, 'event_log.md'), '第1轮 | 摘要1\n第3轮 | 摘要3\n', 'utf8');
  const before = [
    { id: 'u1', role: 'user' }, { id: 'a1', role: 'assistant' },
    { id: 'u2', role: 'user' }, { id: 'a2', role: 'assistant' },
    { id: 'u3', role: 'user' }, { id: 'a3', role: 'assistant' },
  ];
  const after = before.filter(r => !['u2', 'a2'].includes(r.id));
  const result = store.syncAfterMessageDeletion(savePath, before, after);
  assert.deepEqual(result.keptRounds, [1, 2]);
  assert.equal(store.readStory(savePath, 1), '正文1');
  assert.equal(store.readStory(savePath, 2), '正文3');
  assert.equal(fs.existsSync(path.join(savePath, 'brain', 'story-0003.md')), false);
  assert.deepEqual(store.readMeta(savePath, 2), { mood: 'relaxed' });
  assert.equal(fs.readFileSync(path.join(savePath, 'brain', 'turn-0002.md'), 'utf8'), '成品3');
  assert.equal(store.readMemory(savePath), '# 长期记忆\n第1轮 | 摘要1\n第3轮 | 摘要3\n');
}));

test('syncAfterMessageDeletion 只删 assistant 时清空该轮文件', () => withSave((savePath) => {
  store.initStoryFile(savePath, 1, '行动'); store.appendStory(savePath, 1, '正文');
  store.writeMeta(savePath, 1, { mood: 'nomal' }); store.writeTurn(savePath, 1, '成品');
  const before = [{ id: 'u1', role: 'user' }, { id: 'a1', role: 'assistant' }];
  const after = [{ id: 'u1', role: 'user' }];
  const result = store.syncAfterMessageDeletion(savePath, before, after);
  assert.deepEqual(result.keptRounds, []);
  assert.equal(fs.existsSync(path.join(savePath, 'brain', 'story-0001.md')), false);
  assert.equal(fs.existsSync(path.join(savePath, 'brain', 'meta-0001.json')), false);
  assert.equal(fs.existsSync(path.join(savePath, 'brain', 'turn-0001.md')), false);
}));

test('clearAll 只清除剧情文件并保留长期记忆', () => withSave((savePath) => {
  store.initStoryFile(savePath, 1, '行动'); store.writeMeta(savePath, 1, {}); store.writeTurn(savePath, 1, '成品');
  store.appendMemory(savePath, '记忆');
  assert.equal(store.clearAll(savePath), 3);
  assert.deepEqual(fs.readdirSync(path.join(savePath, 'brain')).sort(), ['memory.md']);
  assert.equal(store.clearAll(savePath), 0);
}));

test('worldStatePatch 清洗非法操作/路径并保留合法补丁', () => {
  const raw = [
    { op: 'replace', path: '/信任', value: 2 },
    { op: 'remove', path: '/旧标记' },
    { op: 'delta', path: '/金币', value: -5 },
    { op: 'add', path: '/__proto__/x', value: 1 },
    { op: 'replace', path: '信任', value: 2 },
    { op: 'replace', path: '/x' },
    { op: 'move', path: '/a', value: 1 },
    { op: 'move', path: '/a', from: '/b', value: 1 },
    { op: 'copy', path: '/c', from: '/b' },
    { op: 'pop', path: '/列表' },
    { op: 'func', path: '/x', value: 'bad' },
    null, 'bad', [],
  ];
  const normalized = split.normalizeWorldStatePatch(raw);
  assert.deepEqual(normalized, [
    { op: 'replace', path: '/信任', value: 2 },
    { op: 'remove', path: '/旧标记' },
    { op: 'delta', path: '/金币', value: -5 },
    { op: 'move', path: '/a', from: '/b', value: 1 },
    { op: 'copy', path: '/c', from: '/b' },
    { op: 'pop', path: '/列表' },
  ]);
  assert.deepEqual(split.buildButlerResult({ worldStatePatch: raw }).worldStatePatch, normalized);
  assert.deepEqual(split.buildButlerResult({}).worldStatePatch, []);
});

test('buildStoryAgentInput 只在有状态或MVU时注入变量契约', () => {
  const base = split.buildStoryAgentInput({ narrative: '正文', rosterText: '名册', sceneState: '日常', cardName: '卡', debutNames: ['甲'], flowCtx: { nsfwFlow: true, videoTrigger: 'X' } });
  assert.ok(base.includes('【本轮正文】\n正文'));
  assert.ok(base.includes('【本轮需登场CG的角色】甲'));
  assert.ok(base.includes('【视频生成条件】X'));
  assert.equal(base.includes('【当前状态变量】'), false);
  assert.equal(base.includes('【MVU 变量】'), false);
  const state = split.buildStoryAgentInput({ narrative: '正文', sceneState: '日常', worldStateText: '信任: 1' });
  assert.ok(state.includes('【当前状态变量】\n信任: 1\n【当前状态变量结束】'));
  const mvu = split.buildStoryAgentInput({ narrative: '正文', sceneState: '日常', hasMVU: true });
  assert.ok(mvu.includes('【MVU 变量】'));
  assert.ok(mvu.includes('worldStatePatch 必须为 []'));
});

test('buildButlerResult 中场景 CG 与 NSFW 结束空镜互斥', () => {
  const scene = split.buildButlerResult({
    mood: 'relaxed', triggerImage: true, imagePrompt: ' 1girl, kiss, sunset ', nsfwEnd: true, sceneImagePrompt: 'empty room',
  });
  assert.equal(scene.triggerImage, true);
  assert.equal(scene.imagePrompt, '1girl, kiss, sunset'); // 不再强行改写人数，交由子代理判定
  assert.equal(scene.nsfwEnd, false);
  assert.equal(scene.sceneImagePrompt, '');
  const end = split.buildButlerResult({
    triggerImage: false, nsfwEnd: true, sceneImagePrompt: ' safe, no_humans, bedroom ',
  });
  assert.equal(end.triggerImage, false);
  assert.equal(end.imagePrompt, '');
  assert.equal(end.nsfwEnd, true);
  assert.equal(end.sceneImagePrompt, 'safe, no_humans, bedroom');
  const off = split.buildButlerResult({ nsfwEnd: false, sceneImagePrompt: 'ignored' });
  assert.equal(off.nsfwEnd, false);
  assert.equal(off.sceneImagePrompt, '');
  const noPrompt = split.buildButlerResult({ nsfwEnd: true, sceneImagePrompt: '  ' });
  assert.equal(noPrompt.triggerImage, false);
  assert.equal(noPrompt.nsfwEnd, true);
  assert.equal(noPrompt.sceneImagePrompt, '');
});
test('行动选项归属：子代理输入默认禁止补选项，主AI缺失时才放行（2026-12-09）', () => {
  // 主 AI 已给出选项 → 输入明确写「否」，子代理契约要求 actions 必须为 []
  const given = split.buildStoryAgentInput({ narrative: '正文', sceneState: '日常' });
  assert.ok(given.includes('【主AI未给出行动选项】否'));
  assert.equal(given.includes('【主AI未给出行动选项】是'), false);
  // 主 AI 没给 → 输入写「是」，由子代理兜底补齐
  const missing = split.buildStoryAgentInput({ narrative: '正文', sceneState: '日常', needActions: true });
  assert.ok(missing.includes('【主AI未给出行动选项】是'));
  // 契约本体：JSON 形状带 actions，且明确「默认不归子代理」
  assert.ok(split.MERGED_AGENT_SYS.includes('"actions":[]'));
  assert.ok(split.MERGED_AGENT_SYS.includes('行动选项**默认也归主 AI**'));
  assert.ok(split.MERGED_AGENT_SYS.includes('绝不**替主 AI 编选项'));
});

test('子代理兜底的 actions 与主 AI 字段走同一套归一化', () => {
  const r = split.buildButlerResult({
    mood: 'relaxed',
    actions: ['--1、「潜入【成功率 90%】」', { text: '交涉（成功率 120%）' }, null],
  });
  assert.deepEqual(r.actions, ['潜入【成功率 90%】', '交涉【成功率 95%】']);
  assert.deepEqual(split.buildButlerResult({ actions: [] }).actions, []);
  assert.deepEqual(split.buildButlerResult({}).actions, []);
});
