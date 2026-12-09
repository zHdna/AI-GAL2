'use strict';

/**
 * 剧情文本清洗：只负责把模型写入的原料变成纯正文。
 * 写文件模式是唯一运行方式，任何预设都不能把格式/协议重新塞回剧情文件。
 */

/** 拆掉梦鲸思客等酒馆预设的 XML 协议包装，只保留 dream_body 正文。 */
function stripDreamProtocol(text) {
  let t = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const bodyRe = /<dream_body\b[^>]*>([\s\S]*?)<\/dream_body\s*>/i;
  const m = bodyRe.exec(t);
  if (m) t = m[1];
  // 思考块、格式块与协议标记不是故事内容。
  t = t.replace(/<dream_think\b[^>]*>[\s\S]*?<\/dream_think\s*>/gi, '');
  t = t.replace(/<dream_after_format\b[^>]*>[\s\S]*?<\/dream_after_format\s*>/gi, '');
  t = t.replace(/<\/?dream_[a-z0-9_:-]*\b[^>]*>/gi, '');
  return t;
}

/**
 * 行动选项行判据（服务端与前端 app.js 完全一致）。
 *
 * 只认行首的 `--1、` / `- 1.` / `-- 1.` 这类**带连字符前缀**的序号形态（与前端 app.js 完全一致）。
 * 正文里正常出现的编号句（如「1、姓名：」）不会命中 —— 它要求行尾带成功率或选项标记之一。
 */
const ACTION_LINE_RE = /^\s*(?:\*\*)?-{1,2}\s*\d+\s*[、．.]\s*\S/;

/**
 * 判断一行是否是「行动选项行」。
 *
 * ⚠️ 收紧判据（2026-12-09）：旧实现只看「行首序号」，会把正文里的编号列表误判成选项。
 * 这里要求整行同时具备「序号形态」+「行动选项特征」之一：
 *   · 带成功率标记（成功率/百分比）；
 *   · 或整行短于 60 字（选项都很短，长句是正文）。
 * 模型真正写出的选项行两种都满足；正文里的编号段落两种都不满足。
 */
function isActionLine(line) {
  const t = String(line || '').trim();
  if (!ACTION_LINE_RE.test(t)) return false;
  if (t.length <= 5) return false;
  if (/成功率|\d{1,3}\s*[%％]/.test(t)) return true;
  return t.length < 60;
}

/**
 * 剥掉正文**末尾连续**的行动选项行（模型违反「正文不写选项」契约时的兜底）。
 *
 * 为什么必须剥（2026-12-09 实测）：主 AI 把 `--1、…【成功率 90%】` 写进正文末尾后，
 * 代码又会另起 `### actions` 段再放一遍 → 同一轮文本里选项出现两次，前端两路各渲染一遍，
 * 玩家看到 8 个按钮（4 + 4）。而且这些行会随历史原样回喂给模型，下一轮它照抄，
 * 形成自我强化的循环。这里在**写入正文之前**就砍掉，源头断掉。
 *
 * 只砍**末尾连续**的行：正文中间出现的编号句一律不动，绝不误伤叙事。
 * @returns {{text:string, removed:number}}
 */
function stripTrailingActionLines(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  let cut = lines.length;
  for (let i = lines.length - 1; i >= 0; i--) {
    const t = lines[i].trim();
    if (!t) { cut = i; continue; }      // 允许选项行之间/之前有空行
    if (isActionLine(t)) { cut = i; continue; }
    break;
  }
  // 末尾没有选项行 → 原样返回（cut 只会因为尾部空行前移，不能砍正文）
  if (cut >= lines.length) return { text: lines.join('\n'), removed: 0 };
  // 确认 cut 位置确实是选项行（否则说明末尾是空行，原样返回）
  if (!lines.slice(cut).some(l => isActionLine(l))) return { text: lines.join('\n'), removed: 0 };
  const removed = lines.slice(cut).filter(l => isActionLine(l)).length;
  return { text: lines.slice(0, cut).join('\n').replace(/\n{3,}/g, '\n\n').trim(), removed };
}

/** 清理模板变量、系统注记与协议残留；不泛删正文里的普通 XML。 */
function sanitizeStoryText(text) {
  let t = stripDreamProtocol(text);
  // 整个正文被代码围栏包住时，只去围栏行，保留内容。
  t = t.replace(/^\s*```(?:text|markdown|md|xml)?\s*\n/i, '').replace(/\n\s*```\s*$/i, '');
  t = t.replace(/\{\{\s*char\s*\}\}/gi, '');
  t = t.replace(/\{\{\s*user\s*\}\}/gi, '你');
  t = t.replace(/\{\{\s*(角色|人物)\s*\}\}/g, '');
  t = t.replace(/\{\{\s*(用户|玩家)\s*\}\}/g, '你');
  t = t.replace(/\{\{[^{}]{0,200}\}\}/g, '');
  t = t.replace(/<\/?START>/gi, '').replace(/<\/?END>/gi, '');
  t = t.replace(/\[\s*[Ss]ystem\s*note\s*:[\s\S]{0,400}?\]/g, '');
  t = t.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n');
  return t.trim();
}

/**
 * 只删除行首段落标记，保留标记下的全部文字，避免误删正文。
 *
 * ⚠️ 例外（2026-12-09 修复）：`### actions` 是纯元数据段 —— 它的内容是行动选项，
 * 由 `formatted.actions` 单独通道承载。旧实现只删标题行、把下面的选项行整段留下，
 * 于是历史里每轮结尾都挂着一串 `--1、…`，模型下一轮照抄进正文（自我强化循环）。
 * 现在**只有 `### actions` 段**的标题与内容一并删除，并把正文末尾的选项行也清掉。
 *
 * 刻意只收 actions 一段：mood/status/portrait 等段若被模型写在正文里，其下内容
 * 往往就是叙事正文，整段丢弃会误伤剧情（宁可留脏，也不要丢正文）。
 */
const META_SECTIONS = /^actions$/i;

function stripSectionMarkers(text) {
  const t = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const kept = [];
  let dropped = 0;
  let inMeta = false;
  for (const line of t.split('\n')) {
    const header = /^\s*#{2,4}\s*(\S.*)$/.exec(line);
    if (header) {
      dropped++;
      // 元数据段：标题 + 内容整段丢弃；正文段（story/dialog/未知）保留内容。
      inMeta = META_SECTIONS.test(String(header[1]).trim().split(/\s+/)[0]);
      continue;
    }
    if (inMeta) { dropped++; continue; }
    kept.push(line);
  }
  // 元数据段被整段删掉后，段尾残留的选项行一并清掉（模型有时把选项写在段外）。
  const trailing = stripTrailingActionLines(kept.join('\n'));
  const stripped = trailing.text.replace(/\n{3,}/g, '\n\n').trim();
  const total = dropped + trailing.removed;
  if (total > 0) console.log('[StoryText] 删除', dropped, '行段落/元数据内容，', trailing.removed, '行尾部选项，保留正文', stripped.length, '字');
  return stripped;
}

module.exports = { stripDreamProtocol, sanitizeStoryText, stripSectionMarkers, isActionLine, stripTrailingActionLines };
