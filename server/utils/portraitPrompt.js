/**
 * portraitPrompt.js — 名册字段 → 英文头像提示词（纯函数，零 I/O）。
 *
 * 背景（2026-12-07 实测）
 * ----------------------
 * 用户反馈「头像十分生硬」。把最近生成的头像交给视觉模型判定，结论是
 * 「证件照 / 立绘板正照」：纯灰背景、正面居中、平光、无表情。
 * 追到构建代码，三处错误叠在一起：
 *   ① `age young adult` —— 年龄字段直接贴着 "age" 拼，不是英文句子；
 *   ② `styled as short hair` —— 发长与发型同为 short_hair 时，同一个词被念两遍；
 *   ③ 固定收尾 `Facing the viewer, centred in the frame, plain neutral background,
 *      soft even lighting` —— 这就是证件照句式。
 *      同一段句式在登场 CG 里早就被 `replace(/\.?\s*Facing the viewer[\s\S]*$/i, '')`
 *      专门剥掉，注释写得很直白「那正是登场 CG 变成证件照的直接原因」——
 *      唯独头像自己还在原样使用。
 *
 * 因此拆成两个纯函数：
 *   buildPortraitAppearance()     只描述「这个人长什么样」（登场 CG / 多人 CG 也复用它）；
 *   buildPortraitPromptNatural()  头像专用：外貌 + 姿态/表情 + 背景/光/镜头。
 *
 * ⚠️ 这两个函数是整个项目里唯一负责「名册字段 → 英文」翻译的地方。
 *    改字段映射时请同步 tests/portrait-prompt.test.js。
 */
'use strict';

const GENDER_WORDS = ['futa', 'girl', 'boy', 'woman', 'man'];

// 年龄字段（tag 口径）→ 形容词
const AGE_NL = {
  teen: 'teenage',
  young_adult: 'young adult',
  adult: 'adult',
  mature: 'mature',
  elder: 'elderly',
  old: 'elderly',
};

// 种族（种族性别的前半段）→ 自然语言名词；human 不写进句子（写了反而生硬）
const RACE_NL = {
  human: 'human',
  ai: 'AI',
  elf: 'elf',
  dwarf: 'dwarf',
  orc: 'orc',
  demon: 'demon',
  vampire: 'vampire',
  angel: 'angel',
  catgirl: 'cat-eared',
  foxgirl: 'fox-eared',
  dragon: 'dragon-kin',
  fairy: 'fairy',
  succubus: 'succubus',
  undead: 'undead',
  robot: 'robot',
  cat_furry: 'cat-eared',
  dog_furry: 'dog-eared',
  '妖': 'fox-eared',
  '灵兽': 'beast',
  '精怪': 'supernatural',
};

// 罩杯字段 → 自然语言；none 表示男性/无此特征，整句跳过
const CUP_NL = {
  flat_chest: 'a flat chest',
  small_breasts: 'a small bust',
  medium_breasts: 'a medium bust',
  big_breasts: 'a full bust',
  large_breasts: 'a full bust',
  huge_breasts: 'a very full bust',
};

// 头像的姿态 / 表情 / 背景 / 光。按角色名的确定性哈希挑选 ——
// 同一个角色反复重画保持同一副气质，不同角色之间不会千篇一律（旧版最大的观感问题）。
const POSES = [
  'is turned three-quarters toward the camera, chin slightly lifted',
  'faces the camera at a slight angle, shoulders relaxed',
  'stands half-turned, glancing back toward the viewer',
];
const EXPRESSIONS = [
  'with a calm, self-possessed expression',
  'with a quiet, watchful gaze',
  'with a faint, composed half-smile',
];
const BACKDROPS = [
  'a warm, softly blurred interior',
  'a cool-toned, out-of-focus interior',
  'a dim, softly bokeh-lit room',
];
const LIGHTS = [
  'directional key light from one side shapes the face while a gentle rim light catches the hair',
  'warm side light models the face and a soft fill keeps the shadows readable',
];

/** 字段值 → 小写空格分词（名册里存的是 Danbooru 风格 tag：black_hair / short_hair）。 */
function norm(v) {
  return String(v == null ? '' : v).replace(/_/g, ' ').trim().toLowerCase();
}

/** 保留下划线的原值（解析 `种族性别` / 查 AGE_NL 这类复合键时必须用它）。 */
function rawLc(v) {
  return String(v == null ? '' : v).trim().toLowerCase();
}

/** 年龄键：`young_adult` 与 `young adult` 两种写法都认。 */
function ageLookup(ageRaw) {
  const raw = rawLc(ageRaw);
  return AGE_NL[raw] || AGE_NL[raw.replace(/\s+/g, '_')] || '';
}

/** 拆 `种族性别`（human_girl / ai_boy / elf_woman…）→ { race, gender }。 */
function splitRaceGenderValue(v) {
  // ⚠️ 必须用 rawLc：norm() 会把 `human_boy` 变成 `human boy`，
  //    下划线一没，性别后缀就匹配不上 → 角色被当成无性别（旧版实测输出过 a boy person / She）。
  const raw = rawLc(v);
  if (!raw) return { race: '', gender: '' };
  const g = GENDER_WORDS.find(x => raw === x || raw.endsWith('_' + x));
  if (!g) return { race: raw, gender: '' };
  const race = raw === g ? '' : raw.slice(0, raw.length - g.length - 1);
  return { race, gender: g };
}

// 年龄决定称谓：成年角色写 woman/man（写 girl/boy 会让写实底模画出小孩/学生感）。
function genderNoun(gender, ageRaw) {
  const ageAdj = ageLookup(ageRaw);
  const adultish = /adult|mature|elder/.test(ageAdj);
  if (gender === 'girl') return adultish ? 'woman' : 'girl';
  if (gender === 'boy') return adultish ? 'man' : 'boy';
  if (gender === 'woman' || gender === 'man' || gender === 'futa') return gender;
  return gender || 'person';
}

// 种族性别缺失时按其余字段推断（沿用 tag 版的判据：罩杯 none / 肌肉型 / 西装衬衫类上衣 → 男性）。
// 绝不能默认成 person：下游 requestPortrait 靠「句子里有没有性别词」决定要不要再补一句生硬的
// "…, the subject of the portrait, is clearly a …"。
function inferGender(re) {
  const cup = norm(re && re['罩杯']);
  const body = norm(re && re['身材']);
  const top = norm(re && re['上衣']);
  if (cup && cup !== 'none') return 'girl';
  if (cup === 'none' || /muscular|broad|beefy/.test(body) || /suit|shirt|coat|jacket|armor|tie/.test(top)) return 'boy';
  return 'girl';
}

function effectiveGender(re) {
  const { gender } = splitRaceGenderValue(re && re['种族性别']);
  return gender || inferGender(re || {});
}

function withArticle(phrase) {
  const t = String(phrase || '').trim();
  if (!t) return '';
  if (/^(a|an|the|some)\s/i.test(t)) return t;
  return (/^[aeiou]/i.test(t) ? 'an ' : 'a ') + t;
}

/** ['a', 'b', 'c'] → 'a, b and c' */
function joinAnd(list) {
  const a = list.filter(Boolean);
  if (a.length <= 1) return a[0] || '';
  return a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
}

/**
 * 头发：把 发色 / 发长 / 发型 / 刘海 合成**一个**自然短语。
 * 关键去重：名册里 发长 与 发型 常是同一个值（short_hair），旧实现会输出
 * `... with short hair, styled as short hair` —— 读起来像机器人。
 */
function hairPhrase(re) {
  const stripHair = s => s.replace(/\s*hair$/i, '').trim();
  const lenRaw = norm(re['发长']);
  const colRaw = norm(re['发色']);
  const styleRaw = norm(re['发型']);
  const bangsRaw = norm(re['刘海']);
  const len = stripHair(lenRaw);
  const col = stripHair(colRaw);
  // 发型与发长重复（short_hair vs short hair）时丢弃发型，避免念两遍
  const style = (styleRaw && styleRaw !== lenRaw && styleRaw !== len && styleRaw !== `${len} hair`) ? styleRaw : '';
  const head = [len, style, col].filter(Boolean).join(' ');
  let phrase = head ? (lenRaw && lenRaw.endsWith('hair') ? `${head} hair` : head) : '';
  if (!phrase && lenRaw) phrase = lenRaw;
  if (!phrase && colRaw) phrase = colRaw;
  // 刘海按「并列描述」交给上层（`with short brown hair, parted bangs and blue eyes`），
  // 不再写成 `... hair with parted bangs` —— 那句会把两个 with 串在一起，读着别扭。
  return phrase;
}

/**
 * 只描述「这个人长什么样」的名词短语（不含构图/背景/光）。
 * 例：`a tall young adult human man with short straight brown hair with parted bangs,
 *      blue eyes and a muscular build, wearing a white shirt`
 * 产出**必含**性别词（girl/boy/woman/man/futa）：下游 requestPortrait 用它判断
 * 「性别有没有写进画面」，缺了会再补一句生硬的"the subject is clearly a ..."。
 */
function buildPortraitAppearance(re) {
  if (!re || typeof re !== 'object') return '';
  const { race } = splitRaceGenderValue(re['种族性别']);
  const ageAdj = ageLookup(re['年龄']) || norm(re['年龄']);
  const height = norm(re['身高']);
  const raceWord = race && race !== 'human' ? (RACE_NL[race] || race) : 'human';
  const noun = genderNoun(effectiveGender(re), re['年龄']);
  const subjectWords = [height, ageAdj, raceWord, noun].filter(Boolean);
  const subject = withArticle(subjectWords.join(' '));

  const descriptors = [];
  const hair = hairPhrase(re);
  if (hair) descriptors.push(hair);
  const bangs = norm(re['刘海']);
  if (bangs) descriptors.push(bangs);
  const eyes = norm(re['瞳色']);
  if (eyes) descriptors.push(eyes);
  const buildBits = [];
  const body = norm(re['身材']);
  if (body) buildBits.push(body === 'average' ? 'an average build' : `a ${body} build`);
  const cupKey = rawLc(re['罩杯']);
  if (cupKey && cupKey !== 'none') buildBits.push(CUP_NL[cupKey] || `a ${norm(cupKey).replace(/\s*breasts?$/i, '')} bust`);
  if (buildBits.length) descriptors.push(joinAnd(buildBits));

  let out = subject;
  if (descriptors.length) out += ' with ' + joinAnd(descriptors);
  const wearing = norm(re['上衣']);
  if (wearing) out += ', wearing ' + withArticle(wearing);
  return out;
}

function seedOf(text) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h;
}

function pronounsFor(gender) {
  if (/boy|man/.test(gender)) return { he: 'he', him: 'him', his: 'his' };
  if (gender === 'futa') return { he: 'they', him: 'them', his: 'their' };
  return { he: 'she', him: 'her', his: 'her' };
}

/**
 * 头像提示词（纯自然语言 / Anima 两层模式的散文层）。
 *
 * 结构：外貌 + 姿态 + 表情 + 背景 + 光 + 镜头与质感。
 * ❌ 绝不出现 `plain neutral background` / `centred in the frame` 这类证件照措辞。
 */
function buildPortraitPromptNatural(re) {
  const appearance = buildPortraitAppearance(re);
  if (!appearance) return '';
  const p = pronounsFor(effectiveGender(re || {}));
  const seed = seedOf(String((re && re.name) || appearance));
  const pose = POSES[seed % POSES.length];
  const expression = EXPRESSIONS[Math.floor(seed / 7) % EXPRESSIONS.length];
  const backdrop = BACKDROPS[Math.floor(seed / 13) % BACKDROPS.length];
  const light = LIGHTS[Math.floor(seed / 17) % LIGHTS.length];
  return `A half-body portrait of ${appearance}. ${p.he.charAt(0).toUpperCase() + p.he.slice(1)} ${pose}, ${expression}.`
    + ` Behind ${p.him} the background softens into ${backdrop}; ${light.replace(/the face/g, `${p.his} face`).replace(/the hair/g, `${p.his} hair`)},`
    + ' shallow depth of field, 50mm portrait lens, natural skin texture, fine detail.';
}

module.exports = {
  buildPortraitAppearance,
  buildPortraitPromptNatural,
  // 以下仅供回归测试断言使用
  splitRaceGenderValue,
  genderNoun,
  effectiveGender,
  hairPhrase,
};