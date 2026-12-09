'use strict';

// 技能安装 / 读取的单测。
//
// 注意：AI_GAL_SKILLS_DIR 在**调用时**读取，所以可以在 require 之后再设置 ——
// 测试不会碰到真实的用户数据目录（%APPDATA%\AI-GAL\skills）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const skills = require('../server/utils/skills.js');

const MOSS_ID = 'moss-image-prompt-skill';

async function withTempSkillsDir(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aigal-skills-test-'));
  const prev = process.env.AI_GAL_SKILLS_DIR;
  process.env.AI_GAL_SKILLS_DIR = root;
  try {
    // 必须 await：安装是异步的，否则 env/临时目录会在落盘前被还原/删除
    return await run(root);
  } finally {
    if (prev === undefined) delete process.env.AI_GAL_SKILLS_DIR;
    else process.env.AI_GAL_SKILLS_DIR = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function startSkillServer(skillText) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.url === '/SKILL.md') {
        res.writeHead(200, { 'Content-Type': 'text/markdown' });
        res.end(skillText);
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

const SAMPLE_SKILL = [
  '---',
  'name: demo-skill',
  'description: >-',
  '  一段用于测试的折叠描述，',
  '  第二行也要被解析进去。',
  'license: MIT',
  'version: 1.2.3',
  '---',
  '',
  '# Demo Skill',
  '',
  '这是技能正文。',
  '只输出一行 JSON，不要解释。',
].join('\n');

test('内置 anima 技能可被发现（MIT / Anima 专用）', () => {
  const list = skills.listSkills();
  const anima = list.find((s) => s.id === 'anima-prompting');
  assert.ok(anima, '内置 anima 技能应被列出');
  assert.equal(anima.license, 'MIT');
  assert.equal(anima.fits, 'Anima');
  assert.equal(anima.bundled, true);
  assert.ok(skills.getSkillBody('anima-prompting').includes('# Anima Prompting'));
});

test('内置 moss 技能可被发现并解析 frontmatter', () => {
  const list = skills.listSkills();
  const moss = list.find((s) => s.id === MOSS_ID);
  assert.ok(moss, '内置技能应被列出');
  assert.equal(moss.version, '2.0.0');
  assert.equal(moss.license, 'CC-BY-NC-ND-4.0');
  assert.equal(moss.bundled, true);
  assert.equal(moss.canRemove, false);
  assert.ok(moss.size > 10000, '技能应包含正文体积');
  assert.ok(!('body' in moss), '列表不应返回正文');
});

test('getSkillBody 读取正文且不包含 frontmatter', () => {
  const body = skills.getSkillBody(MOSS_ID);
  assert.ok(body.startsWith('# MOSS-Image 提示词编译 SKILL'));
  assert.ok(!body.startsWith('---'));
});

test('parseSkillIds 兼容空串 / JSON 数组 / 单个 id', () => {
  assert.deepEqual(skills.parseSkillIds(''), []);
  assert.deepEqual(skills.parseSkillIds("['a','b']"), []);
  assert.deepEqual(skills.parseSkillIds('["a","b"]'), ['a', 'b']);
  assert.deepEqual(skills.parseSkillIds(['c', 'c', 'Bad Id']), ['c', 'c']);
  assert.deepEqual(skills.parseSkillIds('moss-image-prompt-skill'), ['moss-image-prompt-skill']);
});

test('生图技能只能选一个：parsePromptSkillId / serializePromptSkill 收敛到第一个', () => {
  assert.equal(skills.parsePromptSkillId('["a","b"]'), 'a');
  assert.equal(skills.parsePromptSkillId(''), '');
  assert.equal(skills.serializePromptSkill(['', '../x', 'b', 'c']), '["b"]');
  assert.equal(skills.serializePromptSkill('["moss-image-prompt-skill","anima-prompting"]'), '["moss-image-prompt-skill"]');
  assert.equal(skills.serializePromptSkill([]), '[]');
});

test('serializeSkillIds 去重并丢弃非法 id', () => {
  // 大小写会被归一化（B → b）；路径穿越与含空格的 id 被丢弃
  assert.equal(skills.serializeSkillIds(['a', 'a', 'B', '../x', 'ok-2']), '["a","b","ok-2"]');
  assert.equal(skills.serializeSkillIds(null), '[]');
});

test('buildImagePromptSkillBlock 带 JSON 契约护栏且保留技能顺序', () => {
  const block = skills.buildImagePromptSkillBlock([
    { id: 'a', name: '技能A', body: '正文A' },
    { id: 'b', name: '技能B', body: '正文B' },
  ]);
  assert.ok(block.includes('正文A'));
  assert.ok(block.includes('正文B'));
  assert.ok(block.indexOf('正文A') < block.indexOf('正文B'));
  assert.ok(block.includes('只输出一行 JSON'), '必须强调 JSON 契约');
  assert.ok(block.includes('不适用于你'));
  assert.equal(skills.buildImagePromptSkillBlock([]), '');
});

test('resolveSkillUrls 展开 GitHub 仓库/目录/文件地址', () => {
  assert.deepEqual(skills.resolveSkillUrls('https://github.com/owner/repo'), [
    'https://raw.githubusercontent.com/owner/repo/main/SKILL.md',
    'https://raw.githubusercontent.com/owner/repo/master/SKILL.md',
  ]);
  assert.deepEqual(skills.resolveSkillUrls('https://github.com/owner/repo/tree/dev/skills/x'), [
    'https://raw.githubusercontent.com/owner/repo/dev/skills/x/SKILL.md',
  ]);
  assert.deepEqual(skills.resolveSkillUrls('https://github.com/owner/repo/blob/main/docs/SKILL.md'), [
    'https://raw.githubusercontent.com/owner/repo/main/docs/SKILL.md',
  ]);
  assert.deepEqual(skills.resolveSkillUrls('https://example.com/a/SKILL.md?x=1#y'), ['https://example.com/a/SKILL.md']);
  assert.throws(() => skills.resolveSkillUrls('ftp://example.com/a.md'), /http/);
});

test('installSkillFromUrl 下载、落盘、可被列出并可卸载', () => withTempSkillsDir(async (root) => {
  const server = await startSkillServer(SAMPLE_SKILL);
  const url = 'http://127.0.0.1:' + server.address().port + '/SKILL.md';
  try {
    const installed = await skills.installSkillFromUrl(url);
    assert.equal(installed.id, 'demo-skill');
    assert.equal(installed.version, '1.2.3');
    assert.equal(installed.source, url);
    assert.ok(fs.existsSync(path.join(root, 'demo-skill', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(root, 'demo-skill', 'install.json')));

    const list = skills.listSkills();
    const demo = list.find((s) => s.id === 'demo-skill');
    assert.ok(demo);
    assert.equal(demo.bundled, false);
    assert.equal(demo.canRemove, true);
    assert.ok(demo.description.includes('折叠描述'));
    assert.ok(demo.description.includes('第二行'));

    const removed = skills.removeSkill('demo-skill');
    assert.equal(removed.removed, 'demo-skill');
    assert.equal(removed.fallbackToBundled, false);
    assert.equal(fs.existsSync(path.join(root, 'demo-skill')), false);
  } finally {
    server.close();
  }
}));

test('installSkillFromUrl 拒绝没有 frontmatter 的文本', () => withTempSkillsDir(async () => {
  const server = await startSkillServer('# 标题\n\n没有 frontmatter');
  const url = 'http://127.0.0.1:' + server.address().port + '/SKILL.md';
  try {
    await assert.rejects(() => skills.installSkillFromUrl(url), /frontmatter/);
  } finally {
    server.close();
  }
}));

test('用户目录可以覆盖内置技能，卸载后回落到内置版本', () => withTempSkillsDir(async (root) => {
  const server = await startSkillServer(
    ['---', 'name: moss-image-prompt-skill', 'description: 覆盖版', 'version: 9.9.9', '---', '', '覆盖正文'].join('\n')
  );
  const url = 'http://127.0.0.1:' + server.address().port + '/SKILL.md';
  try {
    await skills.installSkillFromUrl(url);
    const over = skills.getSkill(MOSS_ID);
    assert.equal(over.bundled, false);
    assert.equal(over.version, '9.9.9');
    // 覆盖安装时保留策展信息（适用模型 / 许可 / 标题）
    assert.equal(over.fits, 'MOSS');
    assert.equal(over.license, 'CC-BY-NC-ND-4.0');
    assert.equal(over.title, 'MOSS-Image 提示词编译规则');
    assert.equal(skills.getSkillBody(MOSS_ID), '覆盖正文');

    const removed = skills.removeSkill(MOSS_ID);
    assert.equal(removed.fallbackToBundled, true);
    const back = skills.getSkill(MOSS_ID);
    assert.equal(back.bundled, true);
    assert.equal(back.version, '2.0.0');
  } finally {
    server.close();
  }
}));

test('内置技能不能卸载', () => withTempSkillsDir(() => {
  assert.throws(() => skills.removeSkill(MOSS_ID), /内置技能/);
}));

test('normalizeSkillId 拒绝路径穿越', () => {
  assert.equal(skills.normalizeSkillId('../etc'), '');
  assert.equal(skills.normalizeSkillId('A B'), '');
  assert.equal(skills.normalizeSkillId('Good-Id'), 'good-id');
});