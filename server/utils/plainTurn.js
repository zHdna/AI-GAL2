'use strict';

const MOODS = new Set(['battle', 'blue', 'ceremony', 'relaxed', 'nomal', 'suspense']);

function stripThinking(text) {
  return String(text || '').replace(/<(?:think|thinking|thought|reasoning|customize_cot)>[\s\S]*?<\/(?:think|thinking|thought|reasoning|customize_cot)>/gi, '');
}

function stripOuterCodeFence(text) {
  const source = String(text || '').trim();
  if (!source.startsWith('```') || !source.endsWith('```') || source.length < 6) return source;
  let inner = source.slice(3, -3).replace(/^[ \t]*\r?\n/, '').trim();
  // 语言标记只在开围栏后的首行；单行 ```json{...}``` 也兼容。
  inner = inner.replace(/^(?:jsonc?|text|md|markdown)[ \t]*(?:\r?\n|(?=[{\x22]))/i, '').trim();
  return inner;
}

function parsePossibleJson(text) {
  const source = String(text || '').trim();
  if (!source) return null;
  try {
    return { ok: true, value: JSON.parse(source) };
  } catch (err) {
    return { ok: false, value: null };
  }
}

function parseMetaObject(input) {
  let candidate = stripOuterCodeFence(stripThinking(input)).trim();
  for (let depth = 0; depth < 2; depth++) {
    const parsed = parsePossibleJson(candidate);
    if (!parsed.ok) break;
    if (typeof parsed.value === 'string') {
      candidate = stripThinking(parsed.value).trim();
      continue;
    }
    if (parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
      const nested = parsed.value.data && typeof parsed.value.data === 'object' && !Array.isArray(parsed.value.data)
        ? parsed.value.data : parsed.value;
      return nested;
    }
    break;
  }
  return null;
}

function storyValue(value) {
  if (typeof value === 'string') return value.trim();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  if (typeof value.story === 'string') return value.story.trim();
  if (typeof value.content === 'string') return value.content.trim();
  if (typeof value.text === 'string') return value.text.trim();
  if (typeof value.data === 'string') return value.data.trim();
  return '';
}

/**
 * 从非工具模型的直出正文中取出 story。
 * 识别旧 ### story 外壳、整段 markdown 代码围栏、JSON 字符串包装，
 * 以及 {story|content|text} 或 {data:{...}} 形式的单层 JSON 包装。
 * 没有可识别包装时保留纯叙事；不会从叙事中的数字/列表反推选项或摘要。
 */
function extractPlainTurn(text) {
  if (typeof text !== 'string') return '';
  let source = stripOuterCodeFence(stripThinking(text)).trim();
  if (!source) return '';

  // JSON 包装允许再套一层 markdown 围栏；最多解开两层，避免把正文内容误当协议。
  for (let depth = 0; depth < 2; depth++) {
    const parsed = parsePossibleJson(source);
    if (!parsed.ok) break;
    const value = parsed.value;
    if (typeof value === 'string') {
      source = stripThinking(value).trim();
      continue;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const nested = value.data && typeof value.data === 'object' && !Array.isArray(value.data) ? value.data : value;
      const story = storyValue(nested);
      // 合法 JSON 但没有 story/content/text/data 时，不把协议 JSON 当叙事展示。
      if (!story) return '';
      source = stripThinking(story).trim();
      continue;
    }
    break;
  }

  // 模型偶尔把多个旧协议标题挤在一行，先把已知标题拆回行首。
  source = source.replace(/(#{3,}[ \t]*(?:mood|story|actions|summarize|status|portrait|dialog|cg|image)\b)/gi, '\n$1').trim();
  // 兼容 ###story / ### story 同行正文，以及 <story>...</story> 包装。
  const markdownStory = source.match(/(?:^|\n)[ \t]*#{3,}[ \t]*story\b[ \t]*(?:\r?\n)?([\s\S]*?)(?=\r?\n[ \t]*#{3,}[ \t]*[A-Za-z_\u4e00-\u9fff]+|$)/i);
  if (markdownStory) return markdownStory[1].trim();
  const xmlStory = source.match(/^\s*<story(?:\s[^>]*)?>([\s\S]*?)<\/story>\s*$/i);
  if (xmlStory) return xmlStory[1].trim();

  // 只有明确包裹在 ### 外壳里时，才把 mood 行误写的正文救回来；普通叙事不动。
  if (/^#{3,}[ \t]*mood\b/i.test(source) && !/^#{3,}[ \t]*story\b/i.test(source)) {
    const lines = source.split(/\r?\n/);
    const inline = lines[0].replace(/^#{3,}[ \t]*mood\b/i, '').trim();
    const isMoodToken = value => MOODS.has(String(value || '').trim().toLowerCase()) || String(value || '').trim().toLowerCase() === 'normal';
    let body = lines.slice(1);
    if (inline) body = isMoodToken(inline) ? body : [inline, ...body];
    if (body.length && isMoodToken(body[0])) body = body.slice(1);
    // 残留的其它协议段标题（### actions / ### summarize 等）一律截断，只留正文。
    const cut = body.findIndex(line => /^#{3,}[ \t]*[A-Za-z_\u4e00-\u9fff]+/.test(line));
    if (cut >= 0) body = body.slice(0, cut);
    return body.join('\n').trim();
  }

  // 非工具模型可能用 markdown 列表/粗体重复旧协议，只剥明确的外壳。
  if (/^(?:[-*+]\s*)?(?:\*\*)?(?:正文|故事|story)(?:\*\*)?\s*[:：]\s*/i.test(source)) {
    return source.replace(/^(?:[-*+]\s*)?(?:\*\*)?(?:正文|故事|story)(?:\*\*)?\s*[:：]\s*/i, '').trim();
  }
  return source.trim();
}

function cleanStringList(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(item => typeof item === 'string').map(item => item.trim()).filter(Boolean);
}

function normalizeWorldStatePatch(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(operation =>
    operation && typeof operation === 'object' && !Array.isArray(operation)
    && typeof operation.op === 'string'
    && typeof operation.path === 'string'
    && ['add', 'remove', 'replace', 'move', 'copy', 'test'].includes(operation.op)
  );
}

/**
 * 为非工具模型输出补齐下游消费字段。
 * 只保留模型显式提供的元数据；缺失字段给中性默认值，并标记 degraded:true。
 * mood 不做语义猜测；非法 mood 归为 nomal。数组与对象均做类型清洗，不补写事实。
 */
function normalizePlainTurn(input) {
  let meta = null;
  if (typeof input === 'string') {
    meta = parseMetaObject(input);
  } else if (input && typeof input === 'object' && !Array.isArray(input)) {
    meta = input;
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) meta = {};

  let story = '';
  if (typeof input === 'string') story = extractPlainTurn(input);
  else if (meta && typeof meta === 'object') story = extractPlainTurn(storyValue(meta));
  const mood = typeof meta.mood === 'string' && MOODS.has(meta.mood.trim().toLowerCase()) ? meta.mood.trim().toLowerCase() : 'nomal';
  const summarize = typeof meta.summarize === 'string' ? meta.summarize.trim() : '';
  const status = meta.status && typeof meta.status === 'object' && !Array.isArray(meta.status) ? meta.status : {};

  return {
    story,
    mood,
    actions: cleanStringList(meta.actions),
    summarize,
    status,
    triggerImage: meta.triggerImage === true,
    worldStatePatch: normalizeWorldStatePatch(meta.worldStatePatch),
    degraded: true,
  };
}

module.exports = { extractPlainTurn, normalizePlainTurn };