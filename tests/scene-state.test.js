'use strict';
// 场景判定回归（2026-12-06 用户要求）：**只收词，不收单字**。
//
// 事故：单字 `阴` 命中「阴阳怪气 / 全息阴影」、`腰` 命中「腰包 / 腰间磁轨手枪」、
// `舌` 命中「舌尖泛起发涩的凉」、`蹭` 命中「免得蹭到旁边的客人」、`颤` 命中「栈桥微微震颤」，
// 于是整段 SFW 太空剧被判 NSFW → nsfw_hold=1 把剧情锁死在 NSFW 流程里 →
// 剧情换场时管家按「流程中」给出 nsfwEnd，凭空补出一张「收尾空镜」。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const split = require('../server/utils/brainSplit');

test('单字误判：纯 SFW 描写一律判日常', () => {
  const sfw = [
    '他的语气里带着惯常的阴阳怪气，全息面孔上的表情却没有变化',
    '全息投下的阴影在告示板上晃了一下，嘴唇微微抿着',
    '腰间磁轨手枪偶尔碰到髋骨，免得蹭到旁边的客人',
    '从腰包里摸出两枚芯片，舌尖泛起一股发涩的凉',
    '停机坪的金属栈桥在脚下微微震颤，格栅缝隙漏出蓝光',
    '她的长发垂至腰际，在反应堆蓝光下泛着银白',
    // 2026-12-07 实测误判（曾把整段 SFW 太空剧锁进 NSFW 流程，每轮强制出 CG）：
    '星翎微微贴紧椅背，指尖轻敲面板，胸口起伏',
    '粗糙的指腹在玻璃杯沿摩挲了一圈，锁骨下方有旧疤',
    '她贴紧他，指尖扣住他的手腕，胸口发烫',
    '她咬着嘴唇看他一眼',
  ];
  for (const t of sfw) assert.equal(split.detectSceneState(t, 0), '日常', t);
});

test('词级硬信号：明确的性描写仍然判 NSFW', () => {
  assert.equal(split.detectSceneState('赤裸', 0), 'NSFW');
  assert.equal(split.detectSceneState('他低声说起她的阴部', 0), 'NSFW');
  assert.equal(split.detectSceneState('亲吻 抚摸 床单', 0), 'NSFW');
  assert.equal(split.detectSceneState('她亲吻着他的嘴唇，胸口发烫', 0), 'NSFW');
  assert.equal(split.detectSceneState('他把她抵着墙亲吻，喘息越来越重', 0), 'NSFW');
  // 一个强词 + 两个「亲密部位」也成立（亲吻 + 嘴唇 + 胸口），但手/脚这类部位不算。
  assert.equal(split.detectSceneState('她亲吻着他的嘴唇，胸口发烫', 0), 'NSFW');
  assert.equal(split.detectSceneStateDetail('她亲吻着他的嘴唇，胸口发烫', 0).reason, 'strong+intimate');
});

test('hold 依然是权威来源', () => {
  assert.equal(split.detectSceneState('在图书馆读书', 1), 'NSFW');
  assert.equal(split.detectSceneState('在图书馆读书', true), 'NSFW');
  assert.equal(split.detectSceneState('在图书馆读书', 0), '日常');
  assert.equal(split.detectSceneState('清晨喝茶聊天', undefined), '日常');
  assert.equal(split.detectSceneState(null, 0), '日常');
});

test('判定可解释：日志能看出是哪个词干的', () => {
  const d = split.detectSceneStateDetail('从腰包里摸出芯片，舌尖发涩，锁骨下有旧疤', 0);
  assert.equal(d.state, '日常');
  assert.deepEqual(d.strong, []);
  assert.ok(d.weak.includes('舌尖') && d.weak.includes('锁骨'));
  const h = split.detectSceneStateDetail('她赤裸着坐在床边', 0);
  assert.equal(h.reason, 'hard');
  assert.deepEqual(h.hard, ['赤裸']);
  assert.equal(split.detectSceneStateDetail('在图书馆读书', 1).reason, 'hold');
});

test('接线：管家的「流程状态」必须包含 nsfw_hold（否则 NSFW 锁永久死锁 → 每轮出 CG）', () => {
  // 2026-12-06 事故：场景判定认 nsfw_hold，而注入给管家的【NSFW 流程状态】只认 nsfw_active。
  // 两者不同步 → 管家永远看到「不在流程中」→ 永不输出 nsfwEnd → hold 永不复位 → 每轮强制出 CG。
  const src = fs.readFileSync(path.join(__dirname, '../server/routes/chat.js'), 'utf8');
  assert.match(src, /nsfwHold \|\| nsfwFlowNow/, '流程状态注入必须同时看 hold 与 active');
  assert.match(src, /flowCtx = \{ nsfwFlow: nsfwFlowForButler/, 'flowCtx 必须使用合并后的流程状态');
  assert.match(src, /NSFW_HOLD_QUIET_LIMIT/, 'hold 必须带「连续无文本信号」保险丝');
});

test('空镜准入的独立证据：hasExplicitNsfw 只认硬证据', () => {
  assert.equal(split.hasExplicitNsfw('全息阴影在告示板上晃了一下，腰包里的芯片'), false);
  assert.equal(split.hasExplicitNsfw('她咬着嘴唇看了他一眼'), false);
  assert.equal(split.hasExplicitNsfw('safe, 1girl, 1boy, tavern counter, apron'), false);
  assert.equal(split.hasExplicitNsfw('他抚摸她的后背，喘息声越来越重'), true);
  assert.equal(split.hasExplicitNsfw('nsfw, 1girl, 1boy, bed'), true);
  assert.equal(split.hasExplicitNsfw(''), false);
});