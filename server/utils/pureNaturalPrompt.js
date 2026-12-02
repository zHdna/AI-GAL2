'use strict';

/** 纯自然语言模式的格式判断与失败回退。零 I/O、零数据库、零文件系统副作用。 */
function isAnimaHybridPrompt(prompt) {
  return /\r?\n[ \t]*\r?\n/.test(String(prompt || ''));
}

function normalizeProsePrompt(prompt) {
  return String(prompt || '').replace(/\r\n?/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function resolvePureNaturalFallback(proseCaption, _hardTagBundle) {
  if (isAnimaHybridPrompt(proseCaption)) {
    return {
      prompt: '', allowGenerate: false, source: 'blocked',
      reason: 'pure-natural fallback must not reuse an Anima hybrid prompt',
    };
  }
  const caption = normalizeProsePrompt(proseCaption);
  if (caption) {
    return { prompt: caption, allowGenerate: true, source: 'prose-caption', reason: '' };
  }
  return {
    prompt: '', allowGenerate: false, source: 'blocked',
    reason: 'pure-natural prose pass failed and no usable prose caption exists; Hard Tags are not a prose fallback',
  };
}

module.exports = { isAnimaHybridPrompt, normalizeProsePrompt, resolvePureNaturalFallback };
