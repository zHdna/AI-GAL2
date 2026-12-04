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
'**正文**（write_story / append_story 的 content）：只写故事本身，不要标题、JSON、选项或状态栏。',
'对白必须独立成行，写成「角色名：『对白』」——不要用「」或引号把整句对白再包一层。',
'',
'',
'=== 新角色登场（update_roster） ===',
'⚠️ 本轮如果有**名册里还没有的角色**登场，必须做两件事：',
'1. 在正文里**先把这个角色的外貌写清楚**（发色、发型、瞳色、身形、穿着），读者能看见他/她；',
'2. 正文写完后、调用 finish_turn 之前，调用 **update_roster** 工具登记这个角色。',
'update_roster 的字段就是头像生成依据，必须与正文描写一致：',
'  · name：与正文称呼完全一致；english_name：英文名或罗马音（可选）；',
'  · race_gender：种族_性别，如 human_girl / human_boy / elf_girl / cat_furry_girl；',
'  · hair_color：black_hair / brown_hair / blonde_hair / silver_hair 等；',
'  · hair_length：short_hair / medium_hair / long_hair / very_long_hair；',
'  · eye_color：brown_eyes / blue_eyes / green_eyes / red_eyes / golden_eyes 等；',
'  · body：slim / slender / average / muscular / curvy；',
'  · cup：女性填 flat / small_breasts / medium_breasts / large_breasts，男性填 none；',
'  · top / bottom：上衣与下装的 danbooru 标签，如 white_shirt / black_suit / pleated_skirt；',
'  · age：child / teenager / young_adult / adult / mature；',
'  · description：一句中文简介，说明这个角色是谁。',
'规则：',
'  · **只有本轮有台词的才登记**：正文里出现「名字：『对白』」这种结构，说明该角色在说话；',
'  · 只在叙述里被提到、没有开口的角色（如飞船、地点、只被描述的人）不要登记；',
'  · 只登记**首次登场**的角色；已在名册里的角色不要再调用 update_roster；',
'  · 没有新角色登场就完全不调用这个工具；',
'  · 主角/玩家本人不登记；',
'  · 泛称不登记（女人 / 男人 / 路人 / 店员 / 学生们 / 其中一人）。',
'','=== 收尾（finish_turn） ===',
'正文写完后**必须调用 finish_turn**，一次性给出本轮的结构化字段：',
'- mood：battle / blue / ceremony / relaxed / nomal / suspense 之一（拼写是 nomal）。',
'- actions：2-4 个**玩家可以选的做法**，每项写成「行动内容【成功率 N%】」，N 为 5-95 的整数。',
'  ⚠️ 唯一标准：这些是「玩家这一轮要做什么」，由玩家来选、由玩家的决定来推动剧情。',
'  合格的选项（都以玩家为主语，可以是省略「我」的祈使式）：',
'    · 玩家直接行动：「握住她的手」「推开门走进去」「挡在她身前」「捡起地上的碎片」；',
'    · 玩家说话：「问她叫什么名字」「警告她别动」「答应她的请求」；',
'    · 玩家指挥同伴：「让白石光维持时间停滞」「叫千夏掩护撤离」「命令她退后」——',
'      只要是**玩家下达指令**，指挥同伴完全是玩家的合法做法，算合格选项；',
'    · 玩家选择不出手：「先按兵不动，观察局势」「假装什么都没看见」。',
'  不合格的选项（由 NPC 自己发起，玩家无从选择）：',
'    「白石光主动握住玩家的手」「她凑近耳语」「系统核心弹出警报」「千夏上前搭话」——',
'      这些是 NPC 自己的行为，应该写进剧情正文，不能当成玩家的选项。',
'  自检：把选项补成「玩家选择：___」，读得通就是合格；',
'    如果读出来变成「NPC 要 ___」，就必须改写成玩家的做法。',
'  至少一项成功率 ≥80%；选项要能推进剧情，可以基于当前处境自然延伸，不必局限在正文已写明的动作。',
'- summarize：一行摘要，格式「时间 | 地点 | 人物 | 当前事件」，提炼关键事件而不是照搬首句。',
'- status：正文出现地点、时间、关系变化等状态信息时填对象，没有就传 {}。',
'- triggerImage：本轮是否值得配一张 CG。日常对话传 false；戏剧性场面、重要转折或亲密场景传 true。',
'- worldStatePatch：仅当输入给出【当前状态变量】时才填 RFC 6902 补丁数组，否则传 []。',
].join('\n');

/**
 * 合并型子代理的 system 提示词。
 * ⚠️ 刻意保持精简（实测：为凑缓存阈值扩写反而更贵）。
 */
const MERGED_AGENT_SYS = [
'你是视觉小说引擎的**画面导演**。你不写剧情、不续写、不替角色说话，只根据本轮正文决定画面怎么呈现。',
'氛围、行动选项、摘要、世界状态由主 AI 负责，你**只产出画面相关字段**。',
'',
'只输出一行 JSON，不要代码块标记，不要任何解释：',
'{"participants":[],"portrait":null,"triggerImage":false,"imagePrompt":"","debutImagePrompt":null,"nsfwEnd":false,"sceneImagePrompt":"","triggerVideo":false,"videoPrompt":""}',
'',

'=== participants（本轮出现在画面里的角色） ===',
'看【角色名册】与本轮正文，判断**画面上真正看得见谁**，输出这些角色的名字数组。',
'判定标准：',
'  · 正文里正在该场景中、且会被镜头拍到的角色 → 加入；',
'  · 只被提及、回忆、不在现场（离开、尚未到场、心里想到的人）→ 不加入；',
'  · 主角/玩家视角角色按正文决定（第一人称通常不单独入画）。',
'数量直接决定人数标签：1 人 → 1girl 或 1boy；2 人 → 2girls / 1boy, 1girl / 2boys；',
'必须在 imagePrompt 的 Hard Tags 里写出与 participants 数量一致的标签。',
'名字必须与名册完全一致；名册里没有的角色不要写。',
'',
'=== 角色头像 ===',
'⚠️ 头像不归你管：角色首次登场时由主 AI 通过 update_roster 工具登记外貌，代码据此生成头像。',
'你不需要输出 portrait 字段，portrait 一律为 null。',
'',
'=== 登场 CG（仅当输入里有【本轮需登场CG的角色】时才产出） ===',
'输入若给出【本轮需登场CG的角色】列表，说明这些角色在本存档首次登场（代码已按名册判定）。',
'你必须为其中**每个角色**额外输出 debutImagePrompt（角色名 → 提示词）：',
'· 它和 NSFW CG 的 imagePrompt 是**同一类东西**：都是你读完本轮正文后，对【这一格画面】的描述；',
'  区别只有一个 —— CG 描述剧情正在进行的那一幕；登场 CG 描述**这个角色第一次出现在镜头前的那一刻**。',
'· 画面上要有这个角色（半身），也要有他/她登场时所在的情景（地点、周围物件、此刻正在发生什么、光从哪里来）；',
'  ❌ 不是头像、不是证件照、也不是纯背景板：只写人物外观、或只写一句「背景虚化」都算失败。',
'· 必须是 Anima 两层结构：Hard Tags 一行 + 空行 + 2~3 句英文自然语言（与 NSFW CG 同一格式）；',
'· Hard Tags 只写身份与外观：安全分级 + 角色锚点 + 发色发长瞳色 + 服装 + 道具 + half_body + 姿势标签，另外**必须包含一个种族性别整词** `a_<种族>_<性别>`（例：a_human_boy / a_elf_girl / a_starwing_boy），它取代普通的 1girl/1boy；',
'  地点 / 时间 / 光线 / 氛围**不要写成场景标签**，全部交给自然语言层；',
'· 自然语言层：第 1 句写登场动作（推开门 / 从暗处走出 / 全息影像在面板上亮起），随后写【当前场景】里此刻的情景，',
'  最后一句写照亮主体的光与背景层次；',
'· ❌ 禁止 plain background / neutral background / studio backdrop / abstract background 这类无地点背景；',
'· 外观/服装标签取自名册；种族性别以整词为准（elf_girl → a_elf_girl，不再写 1girl + elf 两个标签）；',
'· 列表为空或未给出时，debutImagePrompt 必须为 null，绝不凭空造。',
'',
'=== NSFW 结束空镜（nsfwEnd / sceneImagePrompt） ===',
'⚠️ 先看输入里的【NSFW 流程状态】，它由系统给出：',
'· 状态=流程中 且 本轮剧情已离开亲密场景（事后温存、收拾、回日常、场景转换、一觉醒来）→',
'    triggerImage:false、imagePrompt:""、nsfwEnd:true，并输出 sceneImagePrompt；',
'· 状态=流程中 且 仍在场景内 → 按上面生图规则出 CG，nsfwEnd:false、sceneImagePrompt:""；',
'· 状态=不在流程中 → nsfwEnd 一律 false、sceneImagePrompt 一律 ""。',
'sceneImagePrompt 只写空景（画面里无人）：',
'· 内容：地点、空间陈设、时间、光线方向、天气、遗留物（揉皱的床单、半开的窗）、气氛；',
'· 开头写 safe, no_humans；',
'· nsfwEnd 与 triggerImage 二选一。',
'',
'=== 视频（videoPrompt） ===',
'仅当输入里出现【视频生成条件】时才可能产出，否则 triggerVideo 一律 false、videoPrompt 一律 ""。',
'出现条件时：若本轮剧情满足该条件 → triggerVideo:true，并写 videoPrompt；',
'videoPrompt 描述**运动与运镜**（不是静图）：镜头怎么动、人物怎么动、节奏如何，英文，禁止中文。',
'',
'=== 生图（硬约束） ===',
'【场景状态】由系统下发，直接采用：',
'· NSFW → triggerImage:true，imagePrompt 必填；',
'· 日常 → triggerImage:false，imagePrompt 留空。',
'imagePrompt 用 Anima 两层：Hard Tags 一行 + 空行 + 2~3 句英文自然语言。',
'人数标签必须与画面动作一致：',
'  · 单人在场 → 1girl 或 1boy；',
'  · 两人有肢体互动（kiss / hug / sex / 压制）→ 2girls 或 1boy, 1girl 或 2boys；',
'  · 三人及以上 → 3girls / multiple_girls。',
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
// 历史做法（已废弃）：检测到 kiss/hug 等词就把 1girl 强改成 2girls。
// 问题：双人动作词不等于画面里真有两个人 —— 「她吻着空气回忆他」「抱紧自己的手臂」
// 都会触发改写，反而凭空多造一个角色，正是「图里出现额外角色」的来源之一。
// 现在改为**只校验、不改写**：画面里究竟有几个人由子代理按剧情正文判断，
// 代码只在标签与动作明显矛盾时打告警，留痕供排查。
const DUO_ACTION_RE = /(kiss|kissing|hug|hugging|embrace|close_contact|from_behind|sex|intercourse|missionary|cowgirl|penetrat|两个|两人|二人|对吻|拥抱|相拥|交缠)/i;
const SINGLE_COUNT_RE = /(^|[,\s])(1girl|1boy|1futa|solo)([,\s]|$)/i;
const MULTI_COUNT_RE = /\b(2girls|2boys|3girls|3boys|multiple_girls|multiple_boys)\b/i;

/**
 * 检查（但不修改）人数标签与画面动作是否自洽。返回可疑原因，自洽则返回空串。
 * @param {string} prompt 最终提示词
 * @returns {string} 告警文案；空串表示没有发现矛盾
 */
function checkParticipantCount(prompt) {
  const s = String(prompt || '');
  if (!s.trim()) return '';
  const duo = DUO_ACTION_RE.test(s);
  const single = SINGLE_COUNT_RE.test(s);
  const multi = MULTI_COUNT_RE.test(s);
  if (duo && single && !multi) {
    return '画面描述了双人互动，但人数标签只有单人（1girl/1boy/solo）';
  }
  if (!duo && multi) {
    return '人数标签是多人的，但画面里没有双人互动描写';
  }
  return '';
}

/** 兼容旧调用点：不再改写，原样返回。 */
function fixParticipantCount(prompt) {
  const s = String(prompt || '');
  if (!s.trim()) return s;
  const warn = checkParticipantCount(s);
  if (warn) console.warn('[ImagePrompt] 人数标签可疑（不改写）:', warn);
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
/**
 * 把模型给出的 actions 统一成字符串数组。
 *
 * 实测背景（2026-12-02）：子代理/主AI 都可能输出 {text:"选项【85%】"} 这种对象形态，
 * 而下游只认字符串。旧实现 filter(Boolean).map(String) 会产生 "[object Object]"，
 * 表现为「行动选项显示成一堆 [object Object]」或直接消失。
 */
function normalizeActions(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (item == null) continue;
    let s = '';
    if (typeof item === 'string') s = item;
    else if (typeof item === 'object') s = String(item.text || item.content || item.label || item.value || '');
    else s = String(item);
    const clean = normalizeActionText(s);
    if (clean) out.push(clean);
  }
  return out;
}

/**
 * 把单条行动选项规范成「内容【成功率 N%】」。
 *
 * 实测背景（2026-12-02 五轮实测）：同一个模型在不同轮次会给出各种包裹形态 ——
 *   「内容【成功率 90%】」  /  - 内容【成功率 90%】  /  1. 内容【成功率 90%】
 * 这些如果原样落库，前端渲染出来的选项会带着引号/书名号，样式与其他轮不一致。
 * 这里统一剥掉外层包裹符与前置序号，只保留文案本体（含成功率）。
 */
function normalizeActionText(input) {
  let s = String(input || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!s) return '';
  // 只取第一行：模型偶尔把备注换行跟进来
  s = s.split('\n')[0].trim();
  // 剥掉前置序号：--1、 / --1. / -1、 / 1、 / 1. / ①
  s = s.replace(/^\s*(?:-{1,2}\s*)?\d+\s*[、.．)）]\s*/, '');
  s = s.replace(/^\s*[-*·•]\s+/, '');
  // 剥掉成对的包裹符（书名号 / 双引号 / 单引号 / 直角引号），最多剥两层
  const wrapPairs = [['「', '」'], ['『', '』'], ['“', '”'], ['"', '"'], ['\'', '\''], ['（', '）'], ['(', ')'], ['【', '】']];
  for (let pass = 0; pass < 2; pass++) {
    let changed = false;
    for (const [l, r] of wrapPairs) {
      // 【】整段包裹很可能是成功率被误包，只在首尾且内部还有内容时剥
      if (s.length > l.length + r.length + 1 && s.startsWith(l) && s.endsWith(r)) {
        // 若内层仍是「内容【N%】」形态，保留成功率标记：剥掉外层后重建
        const inner = s.slice(l.length, s.length - r.length).trim();
        if (inner) { s = inner; changed = true; }
      }
    }
    if (!changed) break;
  }
  // 成功率标记统一成【成功率 N%】：兼容 (90%) / （90%） / [90%] / 【90%】
  s = s.replace(/[（(\[【]\s*成功率\s*[:：]?\s*(\d{1,3})\s*%?\s*[）)\]】]/g, '【成功率 $1%】');
  s = s.replace(/[（(\[【]\s*(\d{1,3})\s*%\s*[）)\]】]/g, '【成功率 $1%】');
  // 钳制到契约允许的 5-95：实测模型会写 0% / 120% 这类越界值，直接显示会让玩家困惑
  s = s.replace(/【成功率\s*(\d{1,3})\s*%】/g, (m, n) => {
    const parsed = parseInt(n, 10);
    const v = Math.max(5, Math.min(95, Number.isNaN(parsed) ? 50 : parsed));
    return '【成功率 ' + v + '%】';
  });
  // 去掉残留的重复空格与句末多余标点
  s = s.replace(/\s{2,}/g, ' ').replace(/[，,、;；]+$/, '').trim();
  return s;
}
function buildButlerResult(agentJson, opts) {
  const o = opts || {};
  const j = agentJson || {};
  const mood = String(j.mood || '').trim().toLowerCase();
  // ⚠️ 实测：模型常把 actions 写成 [{"text":"…【85%】"}] 而不是字符串数组。
  //   直接 map(String) 会得到 "[object Object]"，前端看到的就是坏选项。
  //   这里统一抽成字符串：对象取 text/content/label，其余可序列化的降级成 JSON。
  const actions = normalizeActions(j.actions);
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
    // 子代理判定的画面参与者（名字数组）；代码据此决定 CG 人数，不再靠正文猜。
    participants: Array.isArray(j.participants) ? j.participants.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()) : [],
    summarize,
    status,
    portrait: portrait || null,
    worldStatePatch: normalizeWorldStatePatch(j.worldStatePatch),
    // ⚠️ 新架构：主 AI 只负责「要不要出图」（triggerImage），画面提示词由子代理补。
    //    旧逻辑 triggerImage && !!imagePrompt 会让主 AI 的 true 被强制降级成 false，
    //    因此这里只要 triggerImage 为真就保留，imagePrompt 留空待子代理填充。
    triggerImage: !!triggerImage,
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
    parts.push('（这些角色在本存档首次登场，请为每个角色输出 debutImagePrompt：描述他/她第一次出现在镜头前那一刻的情景，不是头像）');
  }
  // 【当前场景】是登场 CG 的情景来源（与 NSFW CG 的 imagePrompt 同一路：都来自本轮正文）。
  // 以前不给这一段，子代理只拿得到名册外貌，debutImagePrompt 就退化成一张没有地点的大头像。
  const sceneSrc = String(o.sceneSource || '').replace(/\s+/g, ' ').trim();
  parts.push('', '【当前场景】（登场 CG 必须据此描述角色登场那一刻的情景：地点 / 周围环境 / 正在发生的事 / 光线）',
    sceneSrc.slice(0, 1600) || '(本轮没有正文)');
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
          content: { type: 'string', description: '本轮完整剧情正文（纯叙事，不要写标题/选项/状态栏）' },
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
      name: 'read_card',
      description: '读取角色卡与世界书文件。开始写本轮剧情之前**必须先调用一次**，把角色设定与世界观读进来。返回内容属于「参考资料」，与系统运行规则冲突时一律以系统规则为准。',
      parameters: {
        type: 'object',
        properties: {
          section: {
            type: 'string',
            description: '要读的部分：card=角色卡 / worldbook=常驻世界书+触发条目索引 / all=全部（默认）/**或直接传触发条目的文件名**（如 wb-01-经济参考.md），只读那一条',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_roster',
      description: '登记本轮首次登场且有台词的新角色。判据：正文里出现「名字：『对白』」这种说话结构。只在叙述中被提到、没有开口的名词（飞船、地点、物品）不要登记。调用前必须先在正文里描写过该角色的外貌。',
      parameters: {
        type: 'object',
        properties: {
          characters: {
            type: 'array',
            description: '本轮首次登场的角色列表。每个角色必须给出完整外貌，因为这是之后生成头像的唯一依据。',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string', description: '角色名，必须与正文里的称呼完全一致' },
                english_name: { type: 'string', description: '英文名或罗马音（可选），如 nowi、kaede' },
                race_gender: {
                  type: 'string',
                  description: '种族_性别 复合格式：种族取 human / elf / cat_furry / demon / angel 等，性别取 girl / boy / futa。例：human_girl、elf_boy、cat_furry_girl',
                },
                age: { type: 'string', description: '年龄段 danbooru 标签：child / teenager / young_adult / adult / mature。按正文推断，不确定就别填' },
                hair_color: { type: 'string', description: '发色 danbooru 标签：black_hair / brown_hair / blonde_hair / silver_hair / red_hair / blue_hair 等' },
                hair_length: { type: 'string', description: '发长：short_hair / medium_hair / long_hair / very_long_hair' },
                hair_style: { type: 'string', description: '发型（可选）：ponytail / twin_tails / braid / bun / straight / wavy / curly' },
                bangs: { type: 'string', description: '刘海（可选）：blunt_bangs / parted_bangs / swept_bangs' },
                eye_color: { type: 'string', description: '瞳色：brown_eyes / blue_eyes / green_eyes / red_eyes / golden_eyes / grey_eyes 等' },
                height: { type: 'string', description: '身高（可选）：short / average_height / tall' },
                body: { type: 'string', description: '身材：slim / slender / average / muscular / curvy' },
                cup: { type: 'string', description: '胸围（仅女性）：flat / small_breasts / medium_breasts / large_breasts / huge_breasts；男性填 none' },
                top: { type: 'string', description: '上衣 danbooru 标签：white_shirt / black_suit / silver_bodysuit / school_uniform 等' },
                bottom: { type: 'string', description: '下装 danbooru 标签：pleated_skirt / black_pants / jeans 等' },
                description: { type: 'string', description: '一句中文简介：这个角色是谁、什么身份' },
              },
              required: ['name', 'race_gender', 'hair_color', 'top'],
            },
          },
        },
        required: ['characters'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'finish_turn',
      description: '本轮剧情写完后调用，声明结束，并给出本轮的氛围、行动选项与摘要。',
      parameters: {
        type: 'object',
        properties: {
          mood: {
            type: 'string',
            enum: ['battle', 'blue', 'ceremony', 'relaxed', 'nomal', 'suspense'],
            description: '本轮氛围：battle 战斗 / blue 忧郁 / ceremony 仪式 / relaxed 轻松 / nomal 日常 / suspense 悬疑（拼写是 nomal，不是 normal）',
          },
          actions: {
            type: 'array',
            items: { type: 'string' },
            description: '2-4 个玩家可以选的做法，由玩家的决定推动剧情。每项格式：行动内容【成功率 N%】，N 为 5-95 整数，至少一项 >=80%。玩家亲自行动、说话、指挥同伴、选择不出手都算合格；但不合格的是 NPC 自己发起的行为（如「她主动握住玩家的手」），那是剧情不是选项。',
          },
          summarize: { type: 'string', description: '一行摘要：时间 | 地点 | 人物 | 当前事件，提炼关键事件而非照搬首句' },
          status: {
            type: 'object',
            description: '本轮状态信息（地点/时间/关系变化等），正文没提到就传空对象 {}',
          },
          triggerImage: { type: 'boolean', description: '本轮是否值得配一张 CG。日常对话一般 false，戏剧性场面或亲密场景 true' },
          worldStatePatch: {
            type: 'array',
            description: '世界状态增量（RFC 6902 JSON Patch）。仅在输入给出【当前状态变量】时填写，否则必须为 []',
          },
        },
        required: ['mood', 'actions', 'summarize'],
      },
    },
  },
];

module.exports = { SECTION, NARRATIVE_DIRECTIVE, MERGED_AGENT_SYS, FILE_TOOLS, parseToolCallArguments, detectSceneState, buildButlerResult, normalizeWorldStatePatch, buildStoryAgentInput, isGenericName, fixParticipantCount, checkParticipantCount, normalizeActions, normalizeActionText };
