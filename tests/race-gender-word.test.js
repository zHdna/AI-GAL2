'use strict';
// 种族性别整词化回归（2026-12-04 用户要求）：
// 纯自然语言模式下标签包会被第二趟翻译成散文，`1boy` 会退化成含糊的 "a boy"，
// 实测把 human_boy 的舰载 AI 少年画成了女孩。代码必须在交给第二趟之前换成 a_<种族>_<性别>。
const test = require('node:test');
const assert = require('node:assert/strict');
const { composeRaceGenderWords, raceGenderWord, hasRaceGenderWord, splitRaceGender } = require('../server/utils/raceGenderWord');

test('种族性别拆分：human_boy / elf_girl / human_man', () => {
  assert.deepEqual(splitRaceGender('human_boy').gender, 'boy');
  assert.equal(splitRaceGender('human_boy').race, 'human');
  assert.equal(splitRaceGender('elf_girl').race, 'elf');
  assert.equal(splitRaceGender('human_man').gender, 'man');
  assert.equal(splitRaceGender('').known, false);
});

test('整词形态：a_<种族>_<性别>', () => {
  assert.equal(raceGenderWord({ '种族性别': 'human_boy' }), 'a_human_boy');
  assert.equal(raceGenderWord({ '种族性别': 'elf_girl' }), 'a_elf_girl');
  assert.equal(raceGenderWord({ '种族性别': 'starwing_boy' }), 'a_starwing_boy');
  assert.equal(raceGenderWord({}), '');
});

test('单人：1boy 被整词替换，种族标签被吸收', () => {
  const out = composeRaceGenderWords('safe, 1boy, solo, half_body, silver_bodysuit, black_hair', [{ '种族性别': 'human_boy' }]);
  assert.match(out, /a_human_boy/);
  assert.doesNotMatch(out, /\b1boy\b/);
  assert.match(out, /silver_bodysuit/);
  const elf = composeRaceGenderWords('safe, 1girl, half_body, elf, pointy_ears', [{ '种族性别': 'elf_girl' }]);
  assert.match(elf, /a_elf_girl/);
  assert.doesNotMatch(elf, /(^|,\s*)elf(\s*,|$)/);
  assert.match(elf, /pointy_ears/);   // 追加的种族特征标签保留
});

test('多人：每个参与者一个整词，其余人数标签清掉', () => {
  const out = composeRaceGenderWords('safe, 1boy, 1girl, half_body, crowd', [{ '种族性别': 'human_boy' }, { '种族性别': 'elf_girl' }]);
  assert.match(out, /a_human_boy/);
  assert.match(out, /a_elf_girl/);
  assert.doesNotMatch(out, /\b1boy\b|\b1girl\b/);
});

test('缺种族性别时原样返回（绝不凭空造性别）', () => {
  assert.equal(composeRaceGenderWords('safe, 1boy, half_body', [{}]), 'safe, 1boy, half_body');
  assert.equal(composeRaceGenderWords('safe, 1boy, half_body', []), 'safe, 1boy, half_body');
});

test('已含整词的判断', () => {
  assert.equal(hasRaceGenderWord('safe, a_human_boy, half_body'), true);
  assert.equal(hasRaceGenderWord('safe, 1boy, half_body'), false);
});