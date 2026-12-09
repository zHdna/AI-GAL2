'use strict';

/**
 * 增量提取 function calling 参数中的 story / content 字符串字段。
 *
 * 每个 tool_call 的 index 维护独立解析器；JSON 转义、花括号、嵌套对象、
 * 跨 chunk 的 \uXXXX 与 UTF-16 代理对都不会泄漏到 onDelta。
 * 仅输出已经可以安全追加的文本，未完成的转义留在解析器内。
 */
const SIMPLE_ESCAPES = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
};

function createParser() {
  return {
    depth: 0,
    rootSeen: false,
    rootClosed: false,
    expectingKey: true,
    expectingValue: false,
    currentKey: '',
    mode: 'outside',
    stringKind: '',
    keyText: '',
    unicodeDigits: '',
    pendingHigh: '',
    invalid: false,
    toolName: '',
    targetCaptured: false,
  };
}

function resetForObject(parser) {
  const fresh = createParser();
  Object.assign(parser, fresh);
  parser.rootSeen = true;
  parser.depth = 1;
}

function isHighSurrogate(code) {
  return code >= 0xD800 && code <= 0xDBFF;
}

function isLowSurrogate(code) {
  return code >= 0xDC00 && code <= 0xDFFF;
}

/**
 * @param {string} delta 本次 push 实际产生的新增文本（由内部填充）
 * @param {object} parser
 * @param {string} text
 */
function appendText(delta, parser, text) {
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (parser.pendingHigh) {
      if (isLowSurrogate(code)) {
        delta.push(parser.pendingHigh + ch);
        parser.pendingHigh = '';
        continue;
      }
      // 孤立高代理不能输出；用替换字符保证前端收到合法 Unicode。
      delta.push('\uFFFD');
      parser.pendingHigh = '';
    }
    if (isHighSurrogate(code)) {
      parser.pendingHigh = ch;
    } else if (isLowSurrogate(code)) {
      delta.push('\uFFFD');
    } else if (ch === '\u0000') {
      delta.push('\uFFFD');
    } else {
      delta.push(ch);
    }
  }
}

function finishString(parser, delta) {
  if (parser.stringKind === 'key') {
    parser.currentKey = parser.keyText;
    parser.expectingKey = false;
    parser.expectingValue = true;
  } else {
    if (parser.depth === 1) parser.expectingValue = false;
    if (parser.stringKind === 'target' && parser.pendingHigh) {
      parser.pendingHigh = '';
      delta.push('\uFFFD');
    }
  }
  parser.stringKind = '';
  parser.keyText = '';
  parser.mode = 'outside';
}

function consume(parser, chunk, delta) {
  for (let i = 0; i < chunk.length; i++) {
    const ch = chunk[i];

    if (parser.mode === 'escape') {
      if (ch === 'u') {
        parser.mode = 'unicode';
        parser.unicodeDigits = '';
      } else if (Object.prototype.hasOwnProperty.call(SIMPLE_ESCAPES, ch)) {
        const decoded = SIMPLE_ESCAPES[ch];
        if (parser.stringKind === 'key') parser.keyText += decoded;
        else if (parser.stringKind === 'target') appendText(delta, parser, decoded);
        parser.mode = 'string';
      } else {
        parser.invalid = true;
        parser.mode = 'string';
      }
      continue;
    }

    if (parser.mode === 'unicode') {
      if (!/^[0-9a-fA-F]$/.test(ch)) {
        parser.invalid = true;
        parser.mode = 'string';
        continue;
      }
      parser.unicodeDigits += ch;
      if (parser.unicodeDigits.length === 4) {
        const decoded = String.fromCharCode(parseInt(parser.unicodeDigits, 16));
        if (parser.stringKind === 'key') parser.keyText += decoded;
        else if (parser.stringKind === 'target') appendText(delta, parser, decoded);
        parser.unicodeDigits = '';
        parser.mode = 'string';
      }
      continue;
    }

    if (parser.mode === 'string') {
      if (ch === '\\') {
        parser.mode = 'escape';
      } else if (ch === '"') {
        finishString(parser, delta);
      } else if (parser.stringKind === 'key') {
        parser.keyText += ch;
      } else if (parser.stringKind === 'target') {
        appendText(delta, parser, ch);
      }
      continue;
    }

    // 字符串外：只识别参数根对象，忽略 XML 尾巴等非 JSON 前缀。
    if (ch === '{') {
      if (!parser.rootSeen || parser.rootClosed) resetForObject(parser);
      else parser.depth++;
      continue;
    }
    if (ch === '[') {
      if (parser.rootSeen && !parser.rootClosed) parser.depth++;
      continue;
    }
    if (ch === '}' || ch === ']') {
      if (!parser.rootSeen || parser.rootClosed) continue;
      if (parser.depth <= 1) {
        parser.depth = 0;
        parser.rootClosed = true;
        parser.expectingKey = false;
        parser.expectingValue = false;
        parser.currentKey = '';
      } else {
        parser.depth--;
      }
      continue;
    }
    if (!parser.rootSeen || parser.rootClosed) continue;
    // 嵌套层级（depth > 1）的字符串同样需要进入引号状态机，
    // 防止其中的 `{` / `}` / `[` / `]` 破坏 depth 计数导致后续顶层 story/content 丢失。
    if (parser.depth !== 1) {
      if (ch === '"') {
        parser.mode = 'string';
        parser.stringKind = 'other';
      }
      continue;
    }
    if (ch === '"') {
      if (parser.expectingKey) {
        parser.mode = 'string';
        parser.stringKind = 'key';
        parser.keyText = '';
      } else if (parser.expectingValue) {
        // 一个 tool_call 只有第一个正文目标字段（content 或 story）算正文；
        // JSON.stringify 会按插入顺序输出，同名后置字段一律忽略。
        const target = !parser.targetCaptured && (parser.currentKey === 'story' || parser.currentKey === 'content');
        if (target) parser.targetCaptured = true;
        parser.mode = 'string';
        parser.stringKind = target ? 'target' : 'other';
        if (target) parser.toolName = parser.currentKey === 'story' ? 'commit_turn' : 'write_story/append_story';
      }
      continue;
    }
    if (ch === ',') {
      parser.expectingKey = true;
      parser.expectingValue = false;
      parser.currentKey = '';
      continue;
    }
    if (ch === ':') {
      parser.expectingValue = true;
      continue;
    }
    // 数字、null、true 等非字符串值无需消费内容；下一个逗号/括号会重置状态。
  }
}

/**
 * @param {(text:string, toolIndex:number) => void} onDelta
 * @returns {{push(toolIndex:number, argsChunk:string): string, finish(): string}}
 */
function createToolTextExtractor(onDelta) {
  if (typeof onDelta !== 'function') throw new TypeError('onDelta 必须是函数');
  const parsers = new Map();
  let finished = false;

  function push(toolIndex, argsChunk) {
    if (finished) throw new TypeError('extractor 已 finish，不能继续 push');
    if (!Number.isInteger(toolIndex) || toolIndex < 0) throw new TypeError('toolIndex 必须是非负整数');
    if (typeof argsChunk !== 'string') throw new TypeError('argsChunk 必须是字符串');
    if (!argsChunk) return '';
    let parser = parsers.get(toolIndex);
    if (!parser) {
      parser = createParser();
      parsers.set(toolIndex, parser);
    }
    const delta = [];
    consume(parser, argsChunk, delta);
    const text = delta.join('');
    if (text) onDelta(text, toolIndex);
    return text;
  }

  function finish() {
    if (finished) return '';
    finished = true;
    const all = [];
    const indexes = [...parsers.keys()].sort((a, b) => a - b);
    for (const index of indexes) {
      const parser = parsers.get(index);
      if (parser.pendingHigh) {
        // 字符串在 finish 时仍敞开：孤立代理对只能替换，不能泄漏半个字符。
        parser.pendingHigh = '';
        const text = '\uFFFD';
        all.push(text);
        onDelta(text, index);
      }
      // 未完成的 \uXXXX / 转义直接丢弃，绝不把协议残片当正文输出。
    }
    parsers.clear();
    return all.join('');
  }

  return { push, finish };
}

module.exports = { createToolTextExtractor };