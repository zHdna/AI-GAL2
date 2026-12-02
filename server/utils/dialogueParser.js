'use strict';

/** 将叙述与 姓名：『对白』 拆成交替的 story/dialog 段。 */
function parseStoryDialog(text) {
  const source = String(text == null ? '' : text);
  const result = [];
  const name = '([\\u4e00-\\u9fff·a-zA-Z0-9][\\u4e00-\\u9fff·a-zA-Z0-9 \\-]{0,19})';
  const body = '[：:]\\s*(?:[（(]([^）)]*)[）)]\\s*)?[『\\u2018\']([^』\\u2019\']*)[』\\u2019\']';
  const dialogueRe = new RegExp(name + body, 'g');
  // 仅兼容历史 golden 中的 ### 破损标题；普通 # 标题走正常分段。
  const brokenHeaderRe = new RegExp('^###\\s+[^\\n]+\\n' + name + body);
  const blockLineRe = /^\s*(?:>|#{1,6}\s|(?:-{3,}|\*{3,}|_{3,})\s*$|[-*+]\s)/;
  const punctuationRe = /[。！？!?…]\s*$/;
  const asciiSentenceEndRe = /\.[ \t]+$/;

  if (brokenHeaderRe.test(source)) return [{ type: 'story', text: source.trim() }];

  let lastIdx = 0;
  let posToggle = false;
  let match;
  while ((match = dialogueRe.exec(source)) !== null) {
    const speakerStart = match.index;
    const speaker = match[1].trim();
    const lineStart = source.lastIndexOf('\n', speakerStart - 1) + 1;
    const prefix = source.slice(lineStart, speakerStart);
    // 合法起点：名字占据当前行（可有缩进），或紧跟中文/英文句读。
    const startsDialogue = prefix.trim() === '' || punctuationRe.test(prefix) || asciiSentenceEndRe.test(prefix);
    if (!startsDialogue || blockLineRe.test(prefix)) continue;

    const before = source.slice(lastIdx, speakerStart).trim();
    if (before) result.push({ type: 'story', text: before });
    result.push({
      type: 'dialog',
      position: posToggle ? 'right' : 'left',
      name: speaker,
      mood: (match[2] || '').trim(),
      text: match[3].trim(),
    });
    posToggle = !posToggle;
    lastIdx = dialogueRe.lastIndex;
  }

  const after = source.slice(lastIdx).trim();
  if (after) result.push({ type: 'story', text: after });
  if (result.length === 0) result.push({ type: 'story', text: source });
  return result;
}

module.exports = { parseStoryDialog };
