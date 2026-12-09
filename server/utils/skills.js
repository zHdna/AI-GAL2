/**
 * skills.js —— Agent 技能（Skill）的安装 / 发现 / 读取。
 *
 * 定位
 * ----
 * 技能就是一份带 YAML frontmatter 的 `SKILL.md` 规则文本（Agent Skills 格式：
 * 目录名 == frontmatter 的 name）。它不执行代码，只在**需要时**被拼进某个 agent 的
 * 系统提示词，用来规范该 agent 的输出（例如「生图提示词怎么写」）。
 *
 * 目录
 * ----
 *   · 内置技能：<APP_ROOT>/server/skills/<name>/SKILL.md（随包发布，只读）
 *   · 用户安装：<DATA_ROOT>/skills/<name>/SKILL.md（可写；同 id 覆盖内置，升级不丢）
 *
 * 为什么这样分：安装包升级会整目录覆盖 APP_ROOT，用户装的技能放那里会一起丢；
 * 而内置技能必须随包走（不能要求用户第一次启动就联网装）。
 *
 * 许可
 * ----
 * 技能正文**逐字保存、绝不改写**：例如 moss-image-prompt-skill 是 CC BY-NC-ND 4.0，
 * 允许原样复制与自用，但禁止演绎后发布。id / 来源 / 安装时间等元信息写在旁边的
 * `install.json` 里，代码只读取，不写进 SKILL.md。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const paths = require('../paths');
// 技能从 GitHub 下载：与「拉取模型列表」共用同一套代理逻辑（app_settings.proxy_config）
const proxyFetch = require('./proxyFetch');

const SKILL_FILE = 'SKILL.md';
const META_FILE = 'install.json';
/** 单个 SKILL.md 的上限：足够大的规则集，又不至于把内存/上下文拖垮 */
const MAX_SKILL_BYTES = 2 * 1024 * 1024;
/** 技能 id 只允许「小写字母数字开头，后接小写字母数字 . _ -」，与目录名一致 */
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;

// 解析结果缓存：同一个文件反复读（每轮生图都会读），只按 mtime 失效
const cache = new Map();

function userSkillsDir() {
  // 允许测试/便携场景把用户技能目录指到别处（生产环境不要设这个变量）
  const fromEnv = String(process.env.AI_GAL_SKILLS_DIR || '').trim();
  return fromEnv ? path.resolve(fromEnv) : paths.SKILLS_DIR;
}
function bundledSkillsDir() {
  return paths.BUNDLED_SKILLS_DIR;
}

/** 归一化 id；非法返回空串（绝不允许 .. / 绝对路径 / 大小写混用进目录拼接） */
function normalizeSkillId(raw) {
  const id = String(raw == null ? '' : raw).trim().toLowerCase();
  return ID_RE.test(id) ? id : '';
}

/**
 * 解析 SKILL.md 的 YAML frontmatter。
 * 用仓库已有的 `yaml` 依赖（支持 `description: >-` 这类折叠块）；解析失败返回 null。
 */
function parseFrontMatter(raw) {
  const text = String(raw == null ? '' : raw);
  if (!text.startsWith('---')) return null;
  const end = text.indexOf('\n---', 3);
  if (end < 0) return null;
  const head = text.slice(3, end);
  let data;
  try {
    data = require('yaml').parse(head) || {};
  } catch (e) {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const body = text.slice(text.indexOf('\n', end + 4) + 1);
  return {
    data,
    body: body.replace(/^\s*\n/, ''),
  };
}

/** 读取一个技能目录；不是合法技能（缺 SKILL.md / frontmatter / name）返回 null */
function readSkillDir(dir, id, opts) {
  const o = opts || {};
  const file = path.join(dir, SKILL_FILE);
  let stat;
  try { stat = fs.statSync(file); } catch (e) { return null; }
  if (!stat.isFile() || stat.size > MAX_SKILL_BYTES) return null;

  const cached = cache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return Object.assign({}, cached.skill, { bundled: !!o.bundled });
  }

  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { return null; }
  const fm = parseFrontMatter(raw);
  if (!fm) return null;
  const name = normalizeSkillId(fm.data.name);
  if (!name) return null;

  let meta = {};
  try {
    const mf = path.join(dir, META_FILE);
    if (fs.existsSync(mf)) meta = JSON.parse(fs.readFileSync(mf, 'utf8')) || {};
  } catch (e) { meta = {}; }

  const skill = {
    id: name,
    name: String(fm.data.name || name),
    title: String(meta.title || fm.data.title || fm.data.name || name).trim(),
    description: String(fm.data.description || '').trim(),
    version: String(fm.data.version || meta.version || '').trim(),
    license: String(fm.data.license || meta.license || '').trim(),
    /** 适用模型（安装元信息里标注，如 MOSS / Anima）；用于界面徽章与提示 */
    fits: String(meta.fits || fm.data.fits || '').trim(),
    author: String(fm.data.author || meta.author || '').trim(),
    source: String(meta.source || '').trim(),
    installedAt: String(meta.installedAt || '').trim(),
    sha256: String(meta.sha256 || hashOf(raw)),
    size: Buffer.byteLength(raw, 'utf8'),
    bundled: !!o.bundled,
    canRemove: !o.bundled,
    path: file,
  };
  const body = fm.body;
  cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, skill: Object.assign({}, skill, { body }) });
  return Object.assign({}, skill, { body });
}

function hashOf(text) {
  try { return crypto.createHash('sha256').update(text, 'utf8').digest('hex'); } catch (e) { return ''; }
}

/** 目录列表（只认直接子目录，不递归、不跟随符号链接） */
function listSkillDirs(root) {
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (e) { return []; }
  return entries
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => ({ id: normalizeSkillId(d.name), dir: path.join(root, d.name) }))
    .filter((x) => x.id);
}

/**
 * 列出全部已安装技能（内置 + 用户；同 id 以用户目录为准），按安装时间倒序。
 * 返回项不含正文（列表页只要元信息，正文按需 getSkillBody 读取）。
 */
function listSkills() {
  const byId = new Map();
  for (const item of listSkillDirs(bundledSkillsDir())) {
    const s = readSkillDir(item.dir, item.id, { bundled: true });
    if (s) byId.set(s.id, stripBody(s));
  }
  for (const item of listSkillDirs(userSkillsDir())) {
    const s = readSkillDir(item.dir, item.id, { bundled: false });
    if (s) byId.set(s.id, stripBody(s));
  }
  return Array.from(byId.values()).sort((a, b) => {
    const ta = a.installedAt || '';
    const tb = b.installedAt || '';
    if (ta && tb && ta !== tb) return tb.localeCompare(ta);
    return a.name.localeCompare(b.name);
  });
}

function stripBody(skill) {
  const out = Object.assign({}, skill);
  delete out.body;
  delete out.path;
  return out;
}

/** 取单个技能（含正文）；不存在返回 null */
function getSkill(id) {
  const sid = normalizeSkillId(id);
  if (!sid) return null;
  const user = path.join(userSkillsDir(), sid);
  const built = path.join(bundledSkillsDir(), sid);
  if (fs.existsSync(path.join(user, SKILL_FILE))) {
    const s = readSkillDir(user, sid, { bundled: false });
    if (s) return s;
  }
  if (fs.existsSync(path.join(built, SKILL_FILE))) {
    return readSkillDir(built, sid, { bundled: true });
  }
  return null;
}

/** 只取正文（拼系统提示词用） */
function getSkillBody(id) {
  const s = getSkill(id);
  return s && s.body ? s.body : '';
}

/** 批量取技能（跳过不存在 / 已卸载的 id，并保留调用方给定的顺序） */
function getSkills(ids) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(ids) ? ids : []) {
    const id = normalizeSkillId(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const s = getSkill(id);
    if (s) out.push(s);
  }
  return out;
}

/**
 * 把 image_settings.prompt_skills 解析成 id 数组。
 * 该列历史上可能是空串、JSON 数组字符串、或数组本身（API 调用方直接传数组）。
 */
function parseSkillIds(raw) {
  if (Array.isArray(raw)) return raw.map(normalizeSkillId).filter(Boolean);
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return [];
  try {
    const arr = JSON.parse(s);
    if (Array.isArray(arr)) return arr.map(normalizeSkillId).filter(Boolean);
  } catch (e) { /* 不是 JSON：下面按单个 id 兜底 */ }
  const single = normalizeSkillId(s);
  return single ? [single] : [];
}

/**
 * 生图技能**只能启用一个**：取第一个有效 id。
 * 历史库里可能存了多个（早期实现允许），这里统一收敛到第一个，避免两个技能互相打架。
 */
function parsePromptSkillId(raw) {
  const ids = parseSkillIds(raw);
  return ids.length ? ids[0] : '';
}

/** 生图技能的入库形态：最多一个 id 的 JSON 数组（数组里第一个合法 id 胜出） */
function serializePromptSkill(raw) {
  let id = '';
  const list = Array.isArray(raw) ? raw : parseSkillIds(raw);
  for (const item of list) {
    const n = normalizeSkillId(item);
    if (n) { id = n; break; }
  }
  return JSON.stringify(id ? [id] : []);
}

/** 把 id 列表归一化成入库形态（JSON 数组字符串）；去重且只保留合法 id */
function serializeSkillIds(ids) {
  const out = [];
  for (const raw of Array.isArray(ids) ? ids : parseSkillIds(ids)) {
    const id = normalizeSkillId(raw);
    if (id && !out.includes(id)) out.push(id);
  }
  return JSON.stringify(out);
}

/**
 * 拼「生图提示词技能」系统提示词块。
 *
 * 关键：技能正文自带一份交付契约（输出 Positive/Negative 两段 + 采样参数），
 * 而剧情子代理的契约是**只输出一行 JSON**。直接把正文塞进去，模型很可能照着技能
 * 的格式输出，JSON 就解析不出来。所以在技能块首尾各加一段「以 JSON 契约为准」的
 * 约束，明确技能只用来**改进提示词写法**，不改变输出格式。
 *
 * @param {Array<{id:string,name:string,version?:string,license?:string,source?:string,body:string}>} skills
 * @returns {string} 无技能时返回空串
 */
function buildImagePromptSkillBlock(skills) {
  const list = (Array.isArray(skills) ? skills : []).filter((s) => s && s.body);
  if (!list.length) return '';
  const lines = [];
  lines.push('=== 生图提示词技能（参考规范） ===');
  lines.push('下面是一份「生图提示词写法」技能。**只把它当作提示词写法的参考**，用它改进你为画面写的提示词；');
  lines.push('它自身的交付契约（输出 Positive/Negative 两段提示词、附采样参数）**不适用于你**：你仍然严格按本系统提示词末尾的 JSON 契约，只输出一行 JSON。');
  lines.push('技能正文与本文件的硬约束（JSON 字段、人数标签、场景状态判定、登场 CG 结构）冲突时，一律以本文件为准。');
  lines.push('不要把技能正文、规则条目、采样参数原样抄进 JSON 字段里；字段值只写最终提示词本身。');
  for (const s of list) {
    const head = ['技能：' + (s.name || s.id)];
    if (s.version) head.push('v' + s.version);
    if (s.license) head.push(s.license);
    if (s.source) head.push(s.source);
    lines.push('');
    lines.push('--- ' + head.join(' · ') + ' ---');
    lines.push(String(s.body).trim());
    lines.push('--- 技能正文结束 ---');
  }
  lines.push('');
  lines.push('=== 技能结束：以下仍然只输出一行 JSON ===');
  return lines.join('\n');
}

// ── 安装 / 卸载 ────────────────────────────────────────────────────────────

/**
 * 把用户给的地址展开成「可能返回 SKILL.md 的 URL 列表」。
 * 支持：
 *   · https://github.com/<owner>/<repo>            → 依次试 main / master 根目录
 *   · https://github.com/<owner>/<repo>/tree/<分支>[/子目录]
 *   · https://github.com/<owner>/<repo>/blob/<分支>/<路径>.md
 *   · 任意 http(s) 直链（raw.githubusercontent.com 等）
 */
function resolveSkillUrls(rawUrl) {
  const input = String(rawUrl || '').trim();
  let u;
  try { u = new URL(input); } catch (e) { throw new Error('地址格式不对，请填 https:// 开头的链接'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('只支持 http/https 链接');
  u.hash = '';
  u.search = '';

  if (/(^|\.)github\.com$/i.test(u.hostname)) {
    const parts = u.pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    const owner = parts[0];
    const repo = (parts[1] || '').replace(/\.git$/i, '');
    if (!owner || !repo) throw new Error('GitHub 地址缺少仓库名（应为 /<owner>/<repo>）');
    const kind = parts[2];
    if (kind === 'blob' || kind === 'raw') {
      const branch = parts[3] || 'main';
      const rest = parts.slice(4).join('/');
      if (!rest) throw new Error('GitHub blob 地址缺少文件路径');
      return ['https://raw.githubusercontent.com/' + owner + '/' + repo + '/' + branch + '/' + rest];
    }
    if (kind === 'tree') {
      const branch = parts[3] || 'main';
      const rest = parts.slice(4).join('/');
      const sub = rest ? '/' + rest : '';
      return ['https://raw.githubusercontent.com/' + owner + '/' + repo + '/' + branch + sub + '/SKILL.md'];
    }
    return [
      'https://raw.githubusercontent.com/' + owner + '/' + repo + '/main/SKILL.md',
      'https://raw.githubusercontent.com/' + owner + '/' + repo + '/master/SKILL.md',
    ];
  }
  return [u.toString()];
}

async function fetchText(url, proxy) {
  // proxy 来自 routes/skills.js 注入的 app_settings.proxy_config；本地/未配置时直连
  const headers = { 'User-Agent': 'AI-GAL2-skill-installer', 'Accept': 'text/plain,text/markdown,*/*' };
  const r = await proxyFetch.fetchText(url, headers, proxy || null, 20000);
  if (r.status < 200 || r.status >= 300) throw new Error('HTTP ' + r.status);
  if (Buffer.byteLength(r.text, 'utf8') > MAX_SKILL_BYTES) throw new Error('文件超过上限');
  return r.text;
}

/**
 * 安装（或更新）一个技能：下载 → 校验 frontmatter → 写入用户技能目录。
 * 返回安装后的元信息（含正文之外的字段）。
 */
async function installSkillFromUrl(rawUrl, opts) {
  const o = opts || {};
  const urls = resolveSkillUrls(rawUrl);
  let lastErr = null;
  let raw = '';
  let usedUrl = '';
  for (const url of urls) {
    try {
      raw = await fetchText(url, o.proxy);
      usedUrl = url;
      lastErr = null;
      break;
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr || !raw) {
    throw new Error('下载 SKILL.md 失败：' + (lastErr ? lastErr.message : '空内容')
      + '（GitHub 直连不通时，请到「设置 → 代理」启用代理后重试）');
  }
  const fm = parseFrontMatter(raw);
  if (!fm) throw new Error('不是合法技能：SKILL.md 缺少 YAML frontmatter（--- ... ---）');
  const id = normalizeSkillId(fm.data.name);
  if (!id) throw new Error('frontmatter 的 name 非法（只能用小写字母/数字/._-，且与目录名一致）');
  if (Buffer.byteLength(raw, 'utf8') > MAX_SKILL_BYTES) throw new Error('文件超过上限');

  const root = userSkillsDir();
  fs.mkdirSync(root, { recursive: true });
  const dest = path.join(root, id);
  const tmp = path.join(root, '.install-' + id + '-' + Date.now());
  fs.mkdirSync(tmp, { recursive: true });
  fs.writeFileSync(path.join(tmp, SKILL_FILE), raw, 'utf8');
  // 更新已有技能时保留「策展信息」（标题 / 适用模型 / 许可 / 版本）：
  // 例如 anima-prompting 的 MIT 许可只写在仓库 LICENSE 里，frontmatter 没有 license 字段，
  // 若覆盖时不继承内置版本的元信息，界面上的「Anima 专用 / MIT」徽章会凭空消失。
  const bundledDir = path.join(bundledSkillsDir(), id);
  const prior = fs.existsSync(path.join(bundledDir, SKILL_FILE))
    ? readSkillDir(bundledDir, id, { bundled: true })
    : null;
  const meta = {
    source: String(rawUrl || '').trim(),
    resolvedUrl: usedUrl,
    installedAt: new Date().toISOString(),
    sha256: hashOf(raw),
    title: String(fm.data.title || (prior && prior.title) || fm.data.name || id).trim(),
    fits: String(fm.data.fits || (prior && prior.fits) || '').trim(),
    license: String(fm.data.license || (prior && prior.license) || '').trim(),
    version: String(fm.data.version || (prior && prior.version) || '').trim(),
    author: String(fm.data.author || (prior && prior.author) || '').trim(),
  };
  fs.writeFileSync(path.join(tmp, META_FILE), JSON.stringify(meta, null, 2) + '\n', 'utf8');
  try {
    if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(tmp, dest);
  } catch (e) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e2) { /* ignore */ }
    throw new Error('写入技能目录失败：' + e.message);
  }
  cache.delete(path.join(dest, SKILL_FILE));
  const installed = getSkill(id);
  return installed ? stripBody(installed) : { id: id, name: id };
}

/**
 * 卸载用户安装的技能。内置技能不能卸载（删了会污染发布包）——
 * 若用户目录里存在同 id 的覆盖版本，删除后自动回落到内置版本。
 */
function removeSkill(id) {
  const sid = normalizeSkillId(id);
  if (!sid) throw new Error('技能 id 非法');
  const dir = path.join(userSkillsDir(), sid);
  const isUser = fs.existsSync(path.join(dir, SKILL_FILE));
  if (!isUser) {
    const bundled = fs.existsSync(path.join(bundledSkillsDir(), sid, SKILL_FILE));
    if (bundled) throw new Error('这是内置技能，不能卸载');
    throw new Error('技能不存在：' + sid);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  cache.delete(path.join(dir, SKILL_FILE));
  const fallback = fs.existsSync(path.join(bundledSkillsDir(), sid, SKILL_FILE));
  return { removed: sid, fallbackToBundled: fallback };
}

module.exports = {
  MAX_SKILL_BYTES,
  normalizeSkillId,
  parseFrontMatter,
  listSkills,
  getSkill,
  getSkillBody,
  getSkills,
  parseSkillIds,
  parsePromptSkillId,
  serializePromptSkill,
  serializeSkillIds,
  buildImagePromptSkillBlock,
  resolveSkillUrls,
  installSkillFromUrl,
  removeSkill,
  userSkillsDir,
  bundledSkillsDir,
};