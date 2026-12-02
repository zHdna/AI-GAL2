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

/** 只删除行首段落标记，保留标记下的全部文字，避免误删正文。 */
function stripSectionMarkers(text) {
  const t = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const kept = [];
  let dropped = 0;
  for (const line of t.split('\n')) {
    if (/^\s*#{2,4}\s*\S/.test(line)) { dropped++; continue; }
    kept.push(line);
  }
  const stripped = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (dropped > 0) console.log('[StoryText] 删除', dropped, '行段落标记，保留正文', stripped.length, '字');
  return stripped;
}

module.exports = { stripDreamProtocol, sanitizeStoryText, stripSectionMarkers };