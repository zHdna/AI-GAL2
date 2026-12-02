/**
 * brainSplit.js —— 「剧情 / 格式分离」主 AI 引擎
 *
 * 定位
 * ----
 * 主 AI **只通过工具写正文**（零格式负担）→ **一个剧情子代理**同时产出结构化字段与生图数据
 *          → 代码把两者拼成渲染文本。
 *
 * 为什么合并成一个子代理（实测依据，见 AI-GAL2-新旧方案Token与缓存对比.md）：
 *   · 双子代理（格式 ∥ 画师）16 轮成本是旧方案的 85%，且随轮数继续变差；
 *   · 合并型是 63%，且越跑越省 —— 因为正文只需要被读一遍，而不是两遍。
 *
 * 设计约束（实测踩过的坑）
 * ------------------------
 *  1. **场景状态必须由代码判定后下发**，绝不让子代理自己从正文猜。
 *     实测：子代理自判 NSFW 3/3 全错，且方向随机。
 *  2. **子代理 system 保持精简**（~900 字）。为凑缓存阈值扩写实测反而贵 13.8%。
 *  3. **子代理只读本轮正文**，不塞历史 —— 历史只有主 AI 需要。
 *  4. 输出必须能组装成与管家**同构**的对象，下游 33 处消费点才能零改动。
 */
'use strict';

const fs = require('fs');
const path = require('path');

// ── 槽位标记：代码持有骨架，模型只填内容 ──
const SECTION = { MOOD: 'mood', STORY: 'story', ACTIONS: 'actions', SUMMARIZE: 'summarize' };

/**
 * 剧情阶段的叙事指令。chat.js 负责构建角色/场景底座，本模块只追加纯正文契约。
 */
const NARRATIVE_DIRECTIVE = [
'',
'=== 本轮写作 ===',
'只写本轮剧情正文，不要输出任何标题、JSON、行动选项或状态栏。',
'对白必须独立成行，写成「角色名：『对白』」——不要用「」或引号把整句对白再包一层。',
'只输出故事本身，不要附带任何结构性标记或元数据。',
].join('\n');

/**
 * 合并型子代理的 system 提示词。
 * ⚠️ 刻意保持精简（实测：为凑缓存阈值扩写反而更贵）。
 */
const MERGED_AGENT_SYS = [
'你是视觉小说引擎的数据提取器。你不写剧情、不续写、不替角色说话，只从给定正文提取结构化数据。',
'',
'只输出一行 JSON，不要代码块标记，不要任何解释：',
'{"mood":"...","actions":[...],"summarize":"...","status":{},"portrait":null,"triggerImage":false,"imagePrompt":"","worldStatePatch":[]}',
'',
'=== mood ===',
'只能取：battle / blue / ceremony / relaxed / nomal / suspense（注意拼写是 nomal，不是 normal）。',
'',
'=== actions ===',
'从正文里已经写明的行动方向整理 2-4 个，不得编造原文未出现的人物/地点/道具。',
'每项格式：选项内容【成功率 N%】，N 为 5-95 整数；至少一项 ≥80%；正文已有成功率则保留原值。',
'',
'=== summarize ===',
'一行：时间 | 地点 | 人物 | 当前事件摘要。提炼关键事件，不是照搬首句。',
'',
'=== worldStatePatch（世界状态增量） ===',
'仅当输入包含【当前状态变量】或明确标注 MVU 时输出本字段；否则必须为 []。',
'它是 RFC 6902 JSON Patch 数组，只能更新输入中已存在的状态变量，绝对不得编造变量或路径。',
'path 使用 /key 或 /父级/子级 的 JSON Pointer；中文键可直接写，键内 / 转义为 ~1，~ 转义为 ~0。',
'支持 add、replace、remove、delta、inc、move、copy、test、mul、min、max、push、pop、pull、addToSet、insert。',
'replace/add 写完整 value；delta/inc 的 value 是增减量（可为负）；remove 不需要 value；move/copy 还需要 from。',
'只输出本轮正文明确导致的变化，无变化则 []；不得借状态补丁改写剧情或设定。',
'',
'=== status ===',
'正文出现状态信息时才填，否则 {}。规范化为 key:value 纯文本对象，去掉 emoji 与修饰词。',
'',
'=== portrait ===',
'只有「正文里开口说话、但名册中不存在或标注(无头像)/(生成失败)」的角色才输出；',
'(已有头像)/(头像生成中) → null，绝不重复生成。主角/玩家不输出。',
'⚠️ 只给【有具体姓名的角色】输出 portrait。泛称、身份词、群体词一律跳过，例如：',
'   女生 / 少女 / 学生 / 女学生 / 男人 / 众人 / 路人 / 店员 / 同学们 / 几个人 / 其中一人。',
'   这类词不是角色名，给它们建档会污染名册并生成无意义的头像。',
'逐字段对象（不是逗号串），字段名固定，缺失的不要编造：',
'{"角色名":{"种族性别":"human_girl","发色":"black_hair","发长":"long_hair","瞳色":"blue_eyes",',
' "上衣":"white_sailor_collar","下装":"pleated_skirt","罩杯":"medium_breasts",',
' "身高":"average_height","身材":"slim","年龄":"teenager","简要介绍":"中文一句话"}}',
'种族性别保持「种族_性别」复合格式（名册存储格式，不要拆）；外观字段用 danbooru 英文下划线 tag。',
'',
'=== 登场 CG（仅当输入里有【本轮需登场CG的角色】时才产出） ===',
'输入若给出【本轮需登场CG的角色】列表，说明这些角色在本存档首次登场（代码已按名册判定）。',
'你必须为其中**每个角色**额外输出 debutImagePrompt（角色名 → 提示词）：',
'· 必须是 Anima 两层结构：Hard Tags 一行 + 空行 + 2~3 句英文自然语言；',
'· Hard Tags 里**必定包含 half_body**（半身取景），不得出现 close-up / portrait / headshot / full_body；',
'· 自然语言层必须描述【当前场景】（环境、时间、光线、周围物件），不得只写人物外观；',
'· 外观/服装标签取自名册；种族标签要拆开（elf_girl → 1girl, elf, pointy_ears）；',
'· 列表为空或未给出时，debutImagePrompt 必须为 null，绝不凭空造。',
'',
'=== NSFW 结束空镜（nsfwEnd / sceneImagePrompt） ===',
'⚠️ 先看输入里的【NSFW 流程状态】，它由系统给出：',
'· 状态=流程中 且 本轮剧情已离开亲密场景（事后温存、收拾、回日常、场景转换、一觉醒来）→',
'    triggerImage:false、imagePrompt:""、nsfwEnd:true，并输出 sceneImagePrompt；',
'· 状态=流程中 且 仍在场景内 → 按上面生图规则出 CG，nsfwEnd:false、sceneImagePrompt:""；',
'· 状态=不在流程中 → nsfwEnd 一律 false、sceneImagePrompt 一律 ""。',
'sceneImagePrompt 硬性要求（画面里绝对不能有任何人）：',
'· 禁止任何角色名、禁止 1girl/1boy/1futa、禁止人物外观/服装/表情/动作；',
'· 只写【场景本身】：地点、空间陈设、时间、光线方向、天气、遗留物',
'  （揉皱的床单、半开的窗、桌上的杯子）、气氛；',
'· 必须包含 safe 与 no_humans；',
'· ⚠️ nsfwEnd 与 triggerImage 不得同时为 true。',
'',
'=== 视频（videoPrompt） ===',
'仅当输入里出现【视频生成条件】时才可能产出，否则 triggerVideo 一律 false、videoPrompt 一律 ""。',
'出现条件时：若本轮剧情满足该条件 → triggerVideo:true，并写 videoPrompt；',
'videoPrompt 描述**运动与运镜**（不是静图）：镜头怎么动、人物怎么动、节奏如何，英文，禁止中文。',
'',
'=== 生图（硬约束） ===',
'【场景状态】由系统判定并下发，你必须直接采用，不得自行推翻：',
'· NSFW → triggerImage 必须 true，imagePrompt 必填；',
'· 日常 → triggerImage 必须 false，imagePrompt 必须为空字符串。',
'imagePrompt 用 Anima 两层：Hard Tags 一行 + 空行 + 2~3 句英文自然语言，禁止中文。',
'⚠️ 人数标签必须与画面动作一致（实测踩过：接吻场景写 1girl，模型画出两个互不相干的人）：',
'  · 画面只有一个人（自慰、独处、单人特写）→ 1girl 或 1boy；',
'  · 两人有肢体互动（接吻、拥抱、性交、压制）→ 2girls / 1boy, 1girl / 2boys；',
'  · 三人及以上 → 3girls / multiple_girls 等。',
'  · 出现 kiss / hug / close_contact / from_behind / sex 等双人动作时，绝不能只写 1girl。',
].join('\n');

/**
 * 场景状态判定（**代码负责，不可交给子代理**）
 *
 * 实测教训：让子代理自己看正文判 NSFW，3 次全部判错且方向随机。
 * 真实系统里这应该以 conversations.nsfw_hold 为准；本函数是给「没有该列/旧库」的兜底。
 */
// ── 场景判定关键词 ──────────────────────────────────────────────────────────
// 设计原则：**宁可误判成 NSFW 让玩家自己关掉，也不要漏判导致亲密场景没有 CG**。
// 实测教训（2026-12-01）：旧规则要求「强信号词命中」或「弱信号词 ≥4 个」，
// 结果 4 段明确的亲密描写（亲吻/抵墙/上床/压床）**全部被判成日常**，一张 CG 都没出。
// 根因：亲密场景的写法极其多样，靠少数「硬词」根本覆盖不住。

// 一级：明确的性行为/裸露
const NSFW_HARD_RE = /(赤裸|裸体|全裸|性交|做爱|插入|抽插|高潮|射精|爱液|阴|阴茎|乳头|性器|口交|自慰)/;
// 二级：强烈的身体亲密（亲吻、抚摸、脱衣、床第）
const NSFW_BODY_RE = /(吻|唇|舌|颈侧|锁骨|胸口|胸脯|乳房|大腿|腰|臀|肌肤|体温|后颈|耳边|气音|喘息|呻吟|颤|发烫|泛红|潮红|床单|床铺|床沿|压下去|倒进床|按在墙|抵着墙|勾住|搂住|抱住|搂进|贴上来|衣料|扣子|解开|滑落|褪|脱|抚摸|摩挲|蹭|探入|收紧)/g;
function detectSceneState(narrativeText, nsfwHold) {
  // ① 权威来源：数据库 nsfw_hold（管家判定过就是定论，直接采用）
  if (nsfwHold === 1 || nsfwHold === true) return 'NSFW';
  // ⚠️ nsfw_hold === 0 不能直接返回「日常」：该列默认 0，
  //    实测时它一直是 0，导致关键词兜底根本没机会跑。只有明确置位才认。
  const t = String(narrativeText || '');
  // ② 一级硬词：命中即 NSFW
  if (NSFW_HARD_RE.test(t)) return 'NSFW';
  // ③ 二级身体亲密：命中 ≥3 个不同词即 NSFW
  //    实测：亲吻场景通常含「吻/唇/后颈/呼吸」4+ 个；日常描写很难凑到 3 个。
  const hits = new Set((t.match(NSFW_BODY_RE) || []));
  if (hits.size >= 3) return 'NSFW';
  return '日常';
}

// ── 人数标签一致性校验 ──────────────────────────────────────────────────────
// 实测踩过：接吻场景的 imagePrompt 写 1girl，模型画出两个互不相干的人。
// 双人动作 + 1girl 是语义矛盾，必须在代码层面兜底修正（提示词只能劝，不能保证）。
const DUO_ACTION_RE = /(kiss|kissing|hug|hugging|embrace|close_contact|from_behind|sex|intercourse|missionary|cowgirl|penetrat|两个|两人|二人|对吻|拥抱|相拥|交缠)/i;

function fixParticipantCount(prompt) {
  const s = String(prompt || '');
  if (!s.trim()) return s;
  if (!DUO_ACTION_RE.test(s)) return s;
  // 已经是多人标签就不动；同时清理「1boy + 1girl」被重复升级成「2girls, 1boy」的情况
  const hasMulti = /\b(2girls|2boys|3girls|3boys|multiple_girls|multiple_boys)\b/i.test(s);
  if (hasMulti) {
    // 修掉「2girls, 1boy」这种三人写法：1girl+1boy 的双人场景应保持两人
    if (/\b2girls\b/i.test(s) && /\b1boy\b/i.test(s)) {
      return s.replace(/\b2girls\b/i, '1girl');
    }
    return s;
  }
  // 单人标签 + 双人动作 → 升级为双人
  if (/\b1girl\b/i.test(s)) {
    return s.replace(/\b1girl\b/i, '2girls');
  }
  if (/\b1boy\b/i.test(s)) {
    // 1boy + 双人动作 → 需要第二个人；保守起见补 1girl
    return s.replace(/\b1boy\b/i, '1boy, 1girl');
  }
  return s;
}

// ── 泛称/身份词黑名单 ──────────────────────────────────────────────────────
// 这些不是角色名，建进名册会污染数据并生成无意义头像。
// 实测踩过：正文里有一句「女生：『……真的有人。』」，子代理就给「女生」建了档并出图。
// 提示词约束 + 这里代码兜底，两道防线。
const GENERIC_NAMES = new Set([
  '女生', '少女', '女学生', '男生', '少年', '男学生', '学生', '学生们', '同学们', '同学',
  '女人', '男人', '女子', '男子', '女孩', '男孩', '小孩', '孩子', '孩子们',
  '众人', '人群', '大家', '有人', '某人', '路人', '旁人', '陌生人', '一个人', '几个人',
  '店员', '店主', '老板', '工作人员', '保安', '警察', '医生', '护士', '教师', '老师',
  '其中一人', '另一人', '那个人', '这个人', '她', '他', '它', '我', '你', '自己',
  '村民', '岛民', '居民', '乘客', '司机', '服务生', '侍女', '女仆', '士兵', '卫兵',
]);

// 身份/处所类后缀：以这些词结尾的多是泛称（事务室的人 / 门口的学生 / 船上的船员）。
// 用后缀模式而不是穷举，因为这类词是开放集合（实测：拦掉「女生」后冒出「事务室的人」）。
const GENERIC_SUFFIX = /(的人|人们|者|员|生|女|男|少女|少年|学生|老师|教师|先生|小姐|太太|夫人|女士|男士|店员|店主|老板|乘客|司机|卫兵|士兵|侍女|女仆|服务生|工作人员|警官|警察|医生|护士|路人|岛民|村民|居民|客人|顾客|家长|家属|同学)$/;

function isGenericName(name) {
  const n = String(name || '').trim();
  if (!n) return true;
  if (GENERIC_NAMES.has(n)) return true;
  // 量词 + 身份（一个女生 / 两个学生 / 数名船员）
  if (/^[一两三四五六七八九十几数多]+[个名位群]?.{0,4}(女生|男生|学生|少女|少年|人|女子|男子)$/.test(n)) return true;
  // 指示词开头（那位女学生 / 这个人 / 某位老师）
  if (/^(那|这|某|一位|两位|几个|数名)/.test(n)) return true;
  // 明确的结构化后缀（XX的人 / XX的学生 / XX的店员）：一律视为泛称，不看长度。
  if (/(的|之)(人|人们|学生|学生们|少女|少年|女学生|男学生|孩子|孩子们|店员|店主|老板|工作人员|士兵|卫兵|侍女|女仆|服务生|乘客|司机|警官|警察|医生|护士|客人|顾客|居民|村民|岛民|家长|船员|船员们)$/.test(n)) return true;
  // 复数/群体标记（穿校服的学生们 / 一群人）
  if (/(们|群)$/.test(n) && n.length >= 3) return true;
  // 带修饰语的长身份描述（穿校服的学生们 这类 ≥5 字且含身份词）
  if (n.length >= 5 && /(学生|少女|少年|女生|男生|孩子|人|员|者)/.test(n)) return true;
  // 长身份短语（≥6 字）以身份后缀结尾，通常是泛称；短名（≤5 字）更可能是真名，不按后缀判。
  if (n.length >= 6 && GENERIC_SUFFIX.test(n)) return true;
  // 「XX的人」这种带处所/机构限定的说法一律视为泛称（事务室的人 / 楼下的人）
  if (/(室|楼|校|院|岛|港|街|店|部|科|处|组|队|会)的?人$/.test(n)) return true;
  return false;
}

// ── portrait 归一化 ────────────────────────────────────────────────────────
// 子代理输出的是 {角色名: {字段...}}（或 {名: {...}, 名2: {...}}）。
// ⚠️ 但下游（chat.js:2725）要求每个 portrait 对象**自带 name 字段**，
//    否则 `p.name` 为 undefined 会被 filter 掉，表现为「Processing 0 portrait(s)」。
//    实测踩过：子代理明明给了 portrait，却一张头像都没生成。
const PORTRAIT_FIELDS = ['种族性别', '发色', '发长', '发型', '刘海', '瞳色', '上衣', '下装', '罩杯', '身高', '身材', '年龄', '简要介绍', '性别', '种族'];

function normalizePortrait(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = [];
  const items = Array.isArray(raw) ? raw : [raw];
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    // 形态 A：{ name: '角色名', 种族性别: ... } —— 已是下游要的形状
    if (it.name && typeof it.name === 'string') {
      if (isGenericName(it.name)) continue;
      out.push(it);
      continue;
    }
    // 形态 B：{ '角色名': { 字段... } } —— 子代理的默认输出
    const keys = Object.keys(it);
    const isFieldBag = keys.some(k => PORTRAIT_FIELDS.includes(k));
    if (isFieldBag) continue; // 没有角色名，无法归属，丢弃（不污染名册）
    for (const [name, fields] of Object.entries(it)) {
      if (!fields || typeof fields !== 'object') continue;
      if (isGenericName(name)) continue; // 泛称不是角色名
      out.push(Object.assign({ name }, fields));
    }
  }
  if (!out.length) return null;
  return out.length === 1 ? out[0] : out;
}

// 只放行现有 JSON Patch 引擎确实支持的操作；time/func 等特殊操作不从这里进入。
const WORLD_STATE_PATCH_OPS = new Set([
  'add', 'replace', 'remove', 'move', 'copy', 'test',
  'delta', 'inc', 'mul', 'min', 'max', 'push', 'pop', 'pull', 'addToSet', 'insert',
]);
const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

function isValidJsonPointer(value) {
  if (typeof value !== 'string' || value[0] !== '/') return false;
  return !value.slice(1).split('/').some(segment =>
    FORBIDDEN_PATH_SEGMENTS.has(segment.replace(/~1/g, '/').replace(/~0/g, '~')));
}

/**
 * 清洗子代理给出的 JSON Patch：保持原顺序，丢弃非法项，不补造 value/from。
 * @param {*} raw
 * @returns {Array<object>}
 */
function normalizeWorldStatePatch(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (typeof item.op !== 'string' || !WORLD_STATE_PATCH_OPS.has(item.op)) continue;
    if (!isValidJsonPointer(item.path)) continue;
    if (item.op === 'move' || item.op === 'copy') {
      if (!isValidJsonPointer(item.from)) continue;
    } else if (!['remove', 'pop'].includes(item.op) && !Object.prototype.hasOwnProperty.call(item, 'value')) {
      continue;
    }
    out.push(item);
  }
  return out;
}

/**
 * 从子代理 JSON 组装成与管家**同构**的对象。
 * 下游 33 处 butlerResult.* 消费点依赖这个形状，字段名必须一一对应。
 */
function buildButlerResult(agentJson, opts) {
  const o = opts || {};
  const j = agentJson || {};
  const mood = String(j.mood || '').trim().toLowerCase();
  const actions = Array.isArray(j.actions) ? j.actions.filter(Boolean).map(String) : [];
  const summarize = String(j.summarize || '').trim();
  const status = (j.status && typeof j.status === 'object' && !Array.isArray(j.status)) ? j.status : {};
  const portrait = normalizePortrait(j.portrait);
  const triggerImage = !!j.triggerImage;
  // 人数标签一致性校验：双人动作不得配 1girl（实测会画出两个互不相干的人）
  const imagePrompt = triggerImage ? fixParticipantCount(String(j.imagePrompt || '').trim()) : '';
  // 登场 CG 提示词：{角色名: 提示词} 或单角色字符串；与画家AI 的输出形态保持一致。
  // 下游 resolveDebutCgPrompt() 按角色名取值，这里只做形状清洗（过滤泛称/空值）。
  let debutImagePrompt = null;
  const rawDebut = j.debutImagePrompt;
  if (rawDebut && typeof rawDebut === 'object' && !Array.isArray(rawDebut)) {
    const clean = {};
    for (const [nm, val] of Object.entries(rawDebut)) {
      if (isGenericName(nm)) continue;
      const s = String(val || '').trim();
      if (s) clean[nm] = s;
    }
    debutImagePrompt = Object.keys(clean).length ? clean : null;
  } else if (typeof rawDebut === 'string' && rawDebut.trim()) {
    debutImagePrompt = rawDebut.trim();
  }
  return {
    mood: mood || 'nomal',
    actions,
    summarize,
    status,
    portrait: portrait || null,
    worldStatePatch: normalizeWorldStatePatch(j.worldStatePatch),
    triggerImage: triggerImage && !!imagePrompt,
    imagePrompt,
    // 以下字段新方案不产出，但下游会读 —— 显式给安全默认值，避免 undefined 语义
    debutImagePrompt,
    // NSFW 结束空镜：模型给了才认（nsfwEnd 与 triggerImage 互斥）
    nsfwEnd: !!j.nsfwEnd && !triggerImage,
    sceneImagePrompt: (!!j.nsfwEnd && !triggerImage) ? String(j.sceneImagePrompt || '').trim() : '',
    // 视频：triggerVideo 只有给了 prompt 才成立
    triggerVideo: !!j.triggerVideo && !!String(j.videoPrompt || '').trim(),
    videoPrompt: String(j.videoPrompt || '').trim(),
    fixedText: '',
    memory: '',
    parseFailed: false,
    // 标记来源，便于日志与调试面板区分「管家」与「合并子代理」
    _source: 'brain-split',
  };
}

/**
 * 组装合并剧情子代理的 user 文本（纯函数，不读库、不发请求）。
 * 参数沿用 callMergedAgent 的位置顺序，额外支持 worldStateText 与 hasMVU。
 * 只有调用方提供状态文本或明确 MVU 时才下发状态输入，避免普通卡被诱导编造变量。
 * @param {object} input
 * @returns {string}
 */
function buildStoryAgentInput(input) {
  const o = input || {};
  const parts = [
    '【场景状态】' + String(o.sceneState || ''),
    '',
    '【本轮正文】',
    String(o.narrative || ''),
    '【结束】',
  ];
  if (o.rosterText) parts.push('', '【角色名册（含头像状态）】', String(o.rosterText));
  const debuts = Array.isArray(o.debutNames) ? o.debutNames.filter(Boolean) : [];
  if (debuts.length) {
    parts.push('', '【本轮需登场CG的角色】' + debuts.join('、'));
    parts.push('（这些角色在本存档首次登场，请为每个角色输出 debutImagePrompt）');
  }
  const fc = o.flowCtx || {};
  parts.push('', '【NSFW 流程状态】' + (fc.nsfwFlow ? '流程中' : '不在流程中'));
  if (fc.videoTrigger) parts.push('', '【视频生成条件】' + String(fc.videoTrigger));
  if (o.cardName) parts.push('', '【场景卡名/剧本标题】：' + String(o.cardName) + '（这是卡名，不是对话角色，绝不为其输出 portrait）');
  const worldStateText = String(o.worldStateText || '').trim();
  if (worldStateText) {
    parts.push('', '【当前状态变量】', worldStateText, '【当前状态变量结束】');
  } else if (o.hasMVU) {
    parts.push('', '【MVU 变量】本卡使用 MVU 世界状态，但本轮没有可用的状态变量清单；worldStatePatch 必须为 []。');
  }
  return parts.join('\n');
}

/**
 * 解析 function calling 的 arguments。
 *
 * 真实预设测试（2026-12-02，梦鲸思客 V5）暴露过一种模型错误：
 * 完整的 {"content":"..."} 后面又粘上
 * </think:opensource><tool_calls:opensource>... 的 XML 尾巴。
 * 这不是正文截断，JSON 对象本身完整，因此可以安全截取第一个完整对象。
 *
 * 边界：若对象本身缺括号/引号，扫描不到深度归零，仍返回 null，由调用方按失败处理。
 * @param {string} raw
 * @returns {object|null}
 */
function parseToolCallArguments(raw) {
  const text = String(raw || '').trim();
  if (!text) return {};
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch (e) { /* 继续尝试截取完整对象 */ }

  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          const v = JSON.parse(text.slice(start, i + 1));
          return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
        } catch (e) { return null; }
      }
    }
  }
  return null;
}

// ── 写文件模式的工具定义 ────────────────────────────────────────────────────
// 模型不再「一次性吐完整正文」，而是调用这些工具往剧情文件里续写。
// 好处：可以分段写、可以修正、写入即落盘。
const FILE_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'write_story',
      description: '把本轮剧情正文写入当前轮文件（覆盖整篇正文）。适合一次性写完整轮。',
      parameters: {
        type: 'object',
        properties: {
          content: { type: 'string', description: '本轮完整剧情正文（纯叙事）' },
        },
        required: ['content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'append_story',
      description: '把一段剧情追加到本轮文件末尾。适合分段续写（先写场景，再写对白，再收尾）。',
      parameters: {
        type: 'object',
        properties: {
          content: { type: 'string', description: '要追加的正文片段' },
        },
        required: ['content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_story',
      description: '读回本轮文件已写入的正文，用于确认自己写了什么、避免重复。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'finish_turn',
      description: '本轮剧情写完后调用，声明结束。调用后框架接手做格式处理。',
      parameters: { type: 'object', properties: {} },
    },
  },
];

module.exports = { SECTION, NARRATIVE_DIRECTIVE, MERGED_AGENT_SYS, FILE_TOOLS, parseToolCallArguments, detectSceneState, buildButlerResult, normalizeWorldStatePatch, buildStoryAgentInput, isGenericName, fixParticipantCount };
