/**
 * MVU (engine-card variable system) shared helpers.
 *
 * Used by:
 *   - chat.js   -> buildMvuPromptModule(): inject the main-AI variable-sync module,
 *                  chosen to MATCH the faction the card itself already speaks.
 *   - detectMvuCard() / detectMvuFaction(): card-format helpers (also used by tests).
 *
 * Why factions matter (see docs/AI-GAL-MVU-COMPAT-PLAN.md, gap G10):
 *   A native MVU card already ships its own prompt telling the model to emit
 *   <UpdateVariable> + _.set(...). If we ALSO demand <json_patch>, the model either
 *   emits both or neither, and updates get lost. So the injected module must never
 *   contradict the card: it either stays silent about the format, or mirrors it.
 *
 * Kept dependency-free so it can be unit-tested in isolation.
 */
'use strict';

/** Format families a card can speak. */
const FACTION = {
  NATIVE: 'mvu-native',   // <UpdateVariable> + _.set / _.add / _.assign / _.remove
  PATCH: 'json-patch',    // <json_patch> / <JSONPatch> (RFC 6902)
  SAM: 'sam-sql',         // <UpdateVariables> + @.SELECT_SET(...)
  NONE: 'none',
};

/**
 * Detect whether a card uses the MVU / engine variable system.
 * @param {object|null} character  Full character row (may have markup_mode / mvu_meta).
 * @param {...string} texts        Free-text fragments (system_prompt, descriptions, ...).
 * @returns {boolean}
 */
function detectMvuCard(character, ...texts) {
  if (character) {
    if (character.markup_mode === 'game-xml') return true;
    if (character.mvu_meta) {
      try {
        const m = typeof character.mvu_meta === 'string' ? JSON.parse(character.mvu_meta) : character.mvu_meta;
        if (m && m.fields && Object.keys(m.fields).length) return true;
        if (m && m.initvar && Object.keys(m.initvar).length) return true;
      } catch (e) { /* ignore */ }
    }
  }
  const hay = texts.filter(Boolean).join(String.fromCharCode(10));
  return /<content>|<now_plot>|<pic>|<\/?json_patch>|<UpdateVariables?>|<variable_update_call_format>|_\.(set|add|assign|remove)\(|\{[^}\n]{1,30}\}「/.test(hay);
}

/**
 * Which update dialect does this card itself use?
 * Scans the card content so we never contradict it.
 * @returns {string} one of FACTION.*
 */
function detectMvuFaction(character, ...texts) {
  const parts = [];
  if (character) {
    for (const k of ['system_prompt', 'personality', 'description', 'scenario', 'mes_example', 'post_history_instructions', 'creator_notes']) {
      if (character[k]) parts.push(String(character[k]));
    }
    if (character.character_book) {
      try {
        const cb = typeof character.character_book === 'string' ? JSON.parse(character.character_book) : character.character_book;
        for (const e of ((cb && cb.entries) || [])) {
          if (e && e.content) parts.push(String(e.content));
          if (e && e.comment) parts.push(String(e.comment));
        }
      } catch (e) { /* ignore */ }
    }
  }
  for (const t of texts) if (t) parts.push(String(t));
  const hay = parts.join(String.fromCharCode(10));
  if (!hay) return FACTION.NONE;

  // Native MVU commands are the strongest signal (but <UpdateVariables> is SAM).
  if (/<UpdateVariable[^s]/.test(hay) || /_\.(set|add|assign|remove|insert|unset|delete)\s*\(/.test(hay)) return FACTION.NATIVE;
  if (/<json_?patch>/i.test(hay) || /"op"\s*:\s*"(replace|delta|remove)"/.test(hay)) return FACTION.PATCH;
  if (/<UpdateVariables>/.test(hay) || /@\.(SELECT_SET|SELECT_ADD|SET|ADD)\s*\(/.test(hay)) return FACTION.SAM;
  return FACTION.NONE;
}

/** Does the card text already carry an explicit variable output-format spec? */
function hasOwnFormatSpec(character, ...texts) {
  const faction = detectMvuFaction(character, ...texts);
  return faction === FACTION.NATIVE || faction === FACTION.PATCH || faction === FACTION.SAM;
}

// 新链不再要求主 AI 输出 MVU 命令；变量更新由剧情子代理的 worldStatePatch 承担。

module.exports = { detectMvuCard, detectMvuFaction, FACTION };