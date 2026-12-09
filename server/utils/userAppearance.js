'use strict';

const fs = require('fs');
const path = require('path');
const { ROSTER_FILE } = require('../constants');

const USER_APPEARANCE_OPTIONS = [
  {
    key: 'gender',
    rosterField: '种族性别',
    label: '性别',
    placeholder: '未设置',
    options: [
      { value: 'boy', label: '男性' },
      { value: 'girl', label: '女性' },
      { value: 'futa', label: '扶她' },
    ],
  },
  {
    key: 'race',
    rosterField: '种族性别',
    label: '种族',
    placeholder: '未设置（默认人类）',
    options: [
      { value: 'human', label: '人类' },
      { value: 'elf', label: '精灵' },
      { value: 'demon', label: '恶魔' },
      { value: 'angel', label: '天使' },
      { value: 'vampire', label: '吸血鬼' },
      { value: 'dragon', label: '龙族' },
      { value: 'catgirl', label: '猫耳族' },
      { value: 'foxgirl', label: '狐耳族' },
      { value: 'cat_furry', label: '猫兽人' },
      { value: 'dog_furry', label: '犬兽人' },
      { value: 'orc', label: '兽人' },
      { value: 'dwarf', label: '矮人' },
      { value: 'fairy', label: '妖精' },
      { value: 'succubus', label: '魅魔' },
      { value: 'undead', label: '亡灵' },
      { value: 'robot', label: '机器人' },
      { value: 'ai', label: '人工智能' },
    ],
  },
  {
    key: 'age',
    rosterField: '年龄',
    label: '年龄',
    placeholder: '未设置',
    options: [
      { value: 'teen', label: '少年/少女（十几岁）' },
      { value: 'young_adult', label: '青年（20岁左右）' },
      { value: 'adult', label: '成年（25~35岁）' },
      { value: 'mature', label: '成熟/中年' },
      { value: 'elder', label: '年长/老年' },
    ],
  },
  {
    key: 'hair_color',
    rosterField: '发色',
    label: '发色',
    placeholder: '未设置',
    options: [
      { value: 'black_hair', label: '黑发' },
      { value: 'brown_hair', label: '棕发' },
      { value: 'dark_brown_hair', label: '深棕发' },
      { value: 'light_brown_hair', label: '浅棕发' },
      { value: 'blonde_hair', label: '金发' },
      { value: 'platinum_blonde_hair', label: '铂金发' },
      { value: 'silver_hair', label: '银发' },
      { value: 'white_hair', label: '白发' },
      { value: 'gray_hair', label: '灰发' },
      { value: 'red_hair', label: '红发' },
      { value: 'auburn_hair', label: '赤褐发' },
      { value: 'orange_hair', label: '橙发' },
      { value: 'pink_hair', label: '粉发' },
      { value: 'blue_hair', label: '蓝发' },
      { value: 'purple_hair', label: '紫发' },
      { value: 'green_hair', label: '绿发' },
    ],
  },
  {
    key: 'hair_length',
    rosterField: '发长',
    label: '发长',
    placeholder: '未设置',
    options: [
      { value: 'very_short_hair', label: '寸头/极短发' },
      { value: 'short_hair', label: '短发' },
      { value: 'medium_hair', label: '中长发' },
      { value: 'long_hair', label: '长发' },
      { value: 'very_long_hair', label: '极长发' },
    ],
  },
  {
    key: 'hair_style',
    rosterField: '发型',
    label: '发型',
    placeholder: '未设置',
    options: [
      { value: 'straight_hair', label: '直发' },
      { value: 'messy_hair', label: '凌乱微卷' },
      { value: 'wavy_hair', label: '波浪发' },
      { value: 'curly_hair', label: '卷发' },
      { value: 'bob_cut', label: '波波头' },
      { value: 'ponytail', label: '马尾' },
      { value: 'twintails', label: '双马尾' },
      { value: 'side_ponytail', label: '侧马尾' },
      { value: 'hair_bun', label: '丸子头' },
      { value: 'braided_hair', label: '编发/麻花辫' },
      { value: 'slicked_back_hair', label: '大背头' },
      { value: 'spiky_hair', label: '刺猬头' },
    ],
  },
  {
    key: 'bangs',
    rosterField: '刘海',
    label: '刘海',
    placeholder: '未设置',
    options: [
      { value: 'blunt_bangs', label: '齐刘海' },
      { value: 'parted_bangs', label: '中分/偏分刘海' },
      { value: 'swept_bangs', label: '斜刘海' },
      { value: 'crossed_bangs', label: '交叉刘海' },
      { value: 'hair_over_one_eye', label: '遮单眼刘海' },
      { value: 'forehead', label: '无刘海/露额头' },
    ],
  },
  {
    key: 'eye_color',
    rosterField: '瞳色',
    label: '瞳色',
    placeholder: '未设置',
    options: [
      { value: 'black_eyes', label: '黑瞳' },
      { value: 'brown_eyes', label: '棕瞳' },
      { value: 'blue_eyes', label: '蓝瞳' },
      { value: 'green_eyes', label: '绿瞳' },
      { value: 'red_eyes', label: '红瞳' },
      { value: 'purple_eyes', label: '紫瞳' },
      { value: 'gold_eyes', label: '金瞳' },
      { value: 'amber_eyes', label: '琥珀瞳' },
      { value: 'gray_eyes', label: '灰瞳' },
      { value: 'silver_eyes', label: '银瞳' },
      { value: 'pink_eyes', label: '粉瞳' },
      { value: 'heterochromia', label: '异色瞳' },
    ],
  },
  {
    key: 'height',
    rosterField: '身高',
    label: '身高',
    placeholder: '未设置',
    options: [
      { value: 'short', label: '娇小/偏矮' },
      { value: 'average_height', label: '中等身高' },
      { value: 'tall', label: '高挑/高大' },
    ],
  },
  {
    key: 'body',
    rosterField: '身材',
    label: '身材',
    placeholder: '未设置',
    options: [
      { value: 'slim', label: '纤细/苗条' },
      { value: 'slender', label: '修长匀称' },
      { value: 'average', label: '普通体型' },
      { value: 'athletic', label: '运动型/精干' },
      { value: 'muscular', label: '健壮/肌肉型' },
      { value: 'curvy', label: '丰满/曲线型' },
      { value: 'petite', label: '娇小体型' },
      { value: 'chubby', label: '微胖' },
    ],
  },
  {
    key: 'cup',
    rosterField: '罩杯',
    label: '罩杯',
    placeholder: '未设置',
    options: [
      { value: 'none', label: '无（男性/不适用）' },
      { value: 'flat_chest', label: '平胸' },
      { value: 'small_breasts', label: '娇小（A-B）' },
      { value: 'medium_breasts', label: '适中（C-D）' },
      { value: 'large_breasts', label: '丰满（E-F）' },
      { value: 'huge_breasts', label: '巨乳（G+）' },
    ],
  },
  {
    key: 'top',
    rosterField: '上衣',
    label: '上衣',
    placeholder: '未设置',
    options: [
      { value: 'white_shirt', label: '白衬衫' },
      { value: 't-shirt', label: 'T恤' },
      { value: 'hoodie', label: '连帽卫衣' },
      { value: 'sweater', label: '毛衣/针织衫' },
      { value: 'black_suit', label: '黑色西装' },
      { value: 'jacket', label: '夹克/外套' },
      { value: 'trench_coat', label: '风衣' },
      { value: 'school_uniform', label: '校服' },
      { value: 'blouse', label: '女式衬衫' },
      { value: 'dress', label: '连衣裙' },
      { value: 'chinese_clothes', label: '中式服装/汉服' },
      { value: 'kimono', label: '和服' },
      { value: 'armor', label: '盔甲/护甲' },
      { value: 'robe', label: '法袍/长袍' },
      { value: 'military_uniform', label: '军装' },
      { value: 'casual', label: '休闲装' },
    ],
  },
  {
    key: 'bottom',
    rosterField: '下装',
    label: '下装',
    placeholder: '未设置',
    options: [
      { value: 'jeans', label: '牛仔裤' },
      { value: 'black_pants', label: '黑色长裤' },
      { value: 'slacks', label: '西裤/正装裤' },
      { value: 'shorts', label: '短裤' },
      { value: 'pleated_skirt', label: '百褶裙' },
      { value: 'long_skirt', label: '长裙' },
      { value: 'miniskirt', label: '短裙' },
      { value: 'leggings', label: '紧身裤/打底裤' },
      { value: 'cargo_pants', label: '工装裤' },
      { value: 'armor_greaves', label: '护腿/战裤' },
    ],
  },
];

const OPTION_FIELD_MAP = new Map();
for (const field of USER_APPEARANCE_OPTIONS) {
  const byValue = new Map();
  const byLabel = new Map();
  for (const opt of field.options) {
    byValue.set(opt.value.toLowerCase(), opt.value);
    byLabel.set(opt.label.trim(), opt.value);
  }
  OPTION_FIELD_MAP.set(field.key, { byValue, byLabel });
}

const DEFAULT_PLAYER_ALIASES = new Set(['我', '你', '主角', '玩家']);

/** Safely parse user appearance JSON or plain object into an object. */
function parseUserAppearance(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      const parsed = JSON.parse(trimmed);
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch {
      return {};
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) return { ...raw };
  return {};
}

/** Normalize appearance attributes into canonical English Danbooru tags, accepting English values or Chinese labels. */
function normalizeUserAppearance(raw) {
  const src = parseUserAppearance(raw);
  const out = {};
  for (const field of USER_APPEARANCE_OPTIONS) {
    const v = src[field.key];
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (!s) continue;
    const maps = OPTION_FIELD_MAP.get(field.key);
    const canonical = maps.byValue.get(s.toLowerCase()) || maps.byLabel.get(s);
    if (canonical) out[field.key] = canonical;
  }
  return out;
}

/** Return true if at least one canonical appearance field is set. */
function hasUserAppearance(appearance) {
  const norm = normalizeUserAppearance(appearance);
  return Object.keys(norm).length > 0;
}

/** Resolve effective display/roster name for the active player profile. */
function getEffectiveUserName(userProfile) {
  const persona = userProfile && userProfile.persona_name ? String(userProfile.persona_name).trim() : '';
  const name = userProfile && userProfile.name ? String(userProfile.name).trim() : '';
  return persona || name || '我';
}

/** Check whether a participant name refers to the player/protagonist. */
function isPlayerAlias(name, userProfile) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return false;
  if (DEFAULT_PLAYER_ALIASES.has(key)) return true;
  if (userProfile) {
    const uname = String(userProfile.name || '').trim().toLowerCase();
    const pname = String(userProfile.persona_name || '').trim().toLowerCase();
    if (uname && key === uname) return true;
    if (pname && key === pname) return true;
  }
  return false;
}

/** Convert normalized user appearance into roster Chinese-keyed English tag map. */
function buildUserRosterTags(appearance) {
  const app = normalizeUserAppearance(appearance);
  const raceGender = app.gender ? `${app.race || 'human'}_${app.gender}` : '';
  return {
    种族性别: raceGender,
    年龄: app.age || '',
    发色: app.hair_color || '',
    发长: app.hair_length || '',
    发型: app.hair_style || '',
    刘海: app.bangs || '',
    瞳色: app.eye_color || '',
    身高: app.height || '',
    身材: app.body || '',
    罩杯: app.cup || (app.gender === 'boy' ? 'none' : ''),
    上衣: app.top || '',
    下装: app.bottom || '',
  };
}

/** Build a roster entry for the player, or null if no appearance attributes are configured. */
function buildUserRosterEntry(userProfile) {
  if (!userProfile || typeof userProfile !== 'object') return null;
  const app = normalizeUserAppearance(userProfile.appearance);
  if (Object.keys(app).length === 0) return null;
  return {
    id: 'player',
    name: getEffectiveUserName(userProfile),
    is_player: true,
    ...buildUserRosterTags(app),
    简要介绍: String(userProfile.intro || '').trim(),
    avatar: '已有头像',
    generated_at: userProfile.updated_at || new Date().toISOString(),
  };
}

/** Synchronize active user appearance entry into a save folder's character_roster.json. */
function syncUserToRosterFile(savePath, userProfile) {
  if (!savePath || !fs.existsSync(savePath)) return false;
  const rosterPath = path.join(savePath, ROSTER_FILE);
  const fileExists = fs.existsSync(rosterPath);
  let roster = {};
  if (fileExists) {
    try {
      const parsed = JSON.parse(fs.readFileSync(rosterPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) roster = parsed;
    } catch {
      roster = {};
    }
  }
  const before = JSON.stringify(roster);
  const entry = buildUserRosterEntry(userProfile);

  for (const key of Object.keys(roster)) {
    if (roster[key] && roster[key].is_player === true && (!entry || key !== entry.name)) {
      delete roster[key];
    }
  }
  if (entry) {
    roster[entry.name] = entry;
  }

  const after = JSON.stringify(roster);
  if ((!entry && !fileExists) || after === before) return false;
  fs.writeFileSync(rosterPath, JSON.stringify(roster, null, 2), 'utf8');
  return true;
}

/** Synchronize user appearance entry only to saves belonging to this user character (plus optional target save). */
function syncUserToScopedSaves(db, userProfile, options = {}) {
  if (!db || !userProfile || !userProfile.id) return 0;
  const opts = options || {};
  const pathSet = new Set();

  // 1. All saves already bound to this user character
  try {
    const rows = db.prepare('SELECT id, save_path FROM saves WHERE user_id = ?').all(userProfile.id);
    for (const r of rows) {
      if (r && r.save_path) pathSet.add(r.save_path);
    }
  } catch { /* ignore */ }

  // 2. Explicit target save (saveId / conversationId)
  let hasExplicitTarget = false;
  let target = null;
  if (opts.saveId) {
    hasExplicitTarget = true;
    try { target = db.prepare('SELECT id, save_path, user_id FROM saves WHERE id = ?').get(opts.saveId); } catch {}
  } else if (opts.conversationId) {
    hasExplicitTarget = true;
    try {
      target = db.prepare('SELECT id, save_path, user_id FROM saves WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
        .get(opts.conversationId);
    } catch {}
  }
  if (target && target.save_path) {
    const canBind = !!opts.rebindTarget || (target.user_id == null && userProfile.is_active === 1) || target.user_id === userProfile.id;
    if (canBind) {
      if (target.user_id !== userProfile.id && (opts.rebindTarget || target.user_id == null)) {
        try { db.prepare('UPDATE saves SET user_id = ? WHERE id = ?').run(userProfile.id, target.id); } catch {}
      }
      pathSet.add(target.save_path);
    }
  }

  // 3. Unbound legacy saves (only when active user is updated/activated without explicit save target)
  if (!hasExplicitTarget && userProfile.is_active === 1) {
    try {
      const legacyRows = db.prepare('SELECT id, save_path FROM saves WHERE user_id IS NULL').all();
      for (const r of legacyRows) {
        if (r && r.save_path) pathSet.add(r.save_path);
      }
    } catch { /* ignore */ }
  }

  let updated = 0;
  for (const sp of pathSet) {
    try {
      if (syncUserToRosterFile(sp, userProfile)) updated++;
    } catch { /* ignore per-save errors */ }
  }
  return updated;
}

module.exports = {
  USER_APPEARANCE_OPTIONS,
  parseUserAppearance,
  normalizeUserAppearance,
  hasUserAppearance,
  getEffectiveUserName,
  isPlayerAlias,
  buildUserRosterTags,
  buildUserRosterEntry,
  syncUserToRosterFile,
  syncUserToScopedSaves,
  syncActiveUserToAllSaves: syncUserToScopedSaves,
};
