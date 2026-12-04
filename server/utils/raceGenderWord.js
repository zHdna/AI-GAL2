'use strict';

/**
 * 种族性别整词化（2026-12-04 用户要求）—— 纯函数，零 I/O。
 *
 * 纯自然语言模式下，标签包会被画家第二趟整段翻译成散文。tag 模式下 `1boy` 是硬约束，
 * 但在散文里它只剩一句泛泛的 "a boy"，写实底模常被 silver_bodysuit / hologram / blush
 * 拽向女性（实测：human_boy 的舰载 AI 少年被画成女孩）。
 *
 * 对策：**代码在交给第二趟之前**把人数标签换成整词 `a_<种族>_<性别>`（a_human_boy / a_elf_girl），
 * 第二趟必须落成 "the human boy" / "an elf girl" 这种带种族与性别的说法，性别不再含糊。
 */

const GENDER_WORDS = ['futa', 'girl', 'boy', 'woman', 'man'];

/** 拆分 `种族性别`（human_girl / elf_boy / cat_furry_futa / human_man）。 */
function splitRaceGender(raw) {
  const combined = String(raw || '').trim().toLowerCase();
  const gender = GENDER_WORDS.find(g => combined === g || combined.endsWith('_' + g)) || '';
  const race = gender ? combined.slice(0, Math.max(0, combined.length - gender.length - 1)) : combined;
  return { race: race || '', gender: gender || '', known: !!gender };
}

function normalizeTagKey(t) {
  return String(t || '').toLowerCase().replace(/[+\s]+/g, '_').replace(/^_+|_+$/g, '');
}

const COUNT_TAG_RE = /^\d+\+?(girl|girls|boy|boys|futa|other)s?$/i;

/** 名册条目 → 整词（缺种族性别时返回空串）。 */
function raceGenderWord(entry) {
  const rg = String((entry && entry['种族性别']) || '').trim();
  const parts = splitRaceGender(rg);
  if (!parts.gender) return '';
  const race = (parts.race || 'human').replace(/[^a-z0-9_]/g, '') || 'human';
  return 'a_' + race + '_' + parts.gender;
}

/**
 * 把标签包里的人数标签换成种族性别整词。
 * @param {string} hardTags 逗号分隔的标签包
 * @param {Array} entries 参与者名册条目（画面里的人）
 * @returns {string}
 */
function composeRaceGenderWords(hardTags, entries) {
  const list = String(hardTags || '').split(',').map(t => t.trim()).filter(Boolean);
  if (!list.length) return String(hardTags || '');
  const people = (Array.isArray(entries) ? entries : []).filter(e => e && String(e['种族性别'] || '').trim());
  if (!people.length) return list.join(', ');
  const countIdx = list.findIndex(t => COUNT_TAG_RE.test(normalizeTagKey(t)));
  const isCount = (t) => COUNT_TAG_RE.test(normalizeTagKey(t));

  // 单人：人数标签原位换成整词，并删掉被整词吸收的种族标签（elf / starwing …）。
  if (people.length === 1 && countIdx >= 0) {
    const word = raceGenderWord(people[0]);
    if (!word) return list.join(', ');
    const race = String(splitRaceGender(people[0]['种族性别']).race || 'human').toLowerCase();
    const merged = [word];
    list.forEach((t, i) => {
      if (i === countIdx) return;
      const key = normalizeTagKey(t);
      if (race && race !== 'human' && (key === race || key === race.replace(/_/g, ' '))) return;
      merged.push(t);
    });
    return merged.join(', ');
  }

  // 多人：每个参与者一个整词，其余人数标签（各自那一个 1girl / 1boy）一并去掉。
  const words = [];
  for (const e of people) {
    const w = raceGenderWord(e);
    if (w && !words.includes(w)) words.push(w);
  }
  if (!words.length) return list.join(', ');
  if (countIdx >= 0) {
    list.splice(countIdx, 1, ...words);
    return list.filter(t => !isCount(t) || words.includes(t)).join(', ');
  }
  return [...words, ...list.filter(t => !isCount(t))].join(', ');
}

/** 标签包里是否已有整词（供日志/测试判断是否处理过）。 */
function hasRaceGenderWord(hardTags) {
  return /(^|,\s*)a_[a-z0-9_]+_(girl|boy|futa|woman|man)(\s*,|$)/i.test(String(hardTags || ''));
}

module.exports = { GENDER_WORDS, splitRaceGender, normalizeTagKey, COUNT_TAG_RE, raceGenderWord, composeRaceGenderWords, hasRaceGenderWord };