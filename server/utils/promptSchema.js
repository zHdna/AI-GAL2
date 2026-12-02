/**
 * Shared, dependency-free prompt field contracts.
 *
 * Keep these helpers pure: routes normalize model output at their own boundary,
 * while existing emitters and downstream legacy consumers keep their contracts.
 */
'use strict';

const MOODS = Object.freeze([
  'battle',
  'blue',
  'ceremony',
  'relaxed',
  'nomal',
  'suspense'
]);

const DEFAULT_MOOD = 'relaxed';
const MOOD_SET = new Set(MOODS);

/** Normalize a model-supplied mood to the six-value runtime vocabulary. */
function normalizeMood(value, fallback = DEFAULT_MOOD) {
  const fallbackValue = String(fallback == null ? '' : fallback).trim().toLowerCase();
  const safeFallback = MOOD_SET.has(fallbackValue) ? fallbackValue : DEFAULT_MOOD;
  if (value == null) return safeFallback;
  const mood = String(value).trim().toLowerCase();
  return MOOD_SET.has(mood) ? mood : safeFallback;
}

/**
 * Normalize age representations to the tags consumed by legacy injection code.
 * Existing numeric thresholds intentionally remain unchanged:
 * <16=loli, 16..30=teen, 31..55=mature, >55=old.
 * `mature` is the legacy AGE_TAGS key; downstream maps it to `milf` as before.
 * Unknown/invalid input returns '' so callers can skip age injection.
 */
function normalizeAgeTag(value) {
  if (value == null || typeof value === 'boolean' || typeof value === 'object') return '';
  const age = String(value).trim().toLowerCase();
  if (!age) return '';
  if (/^\d+(?:_years_old)?$/.test(age)) {
    const n = Number(age.replace(/_years_old$/, ''));
    if (!Number.isSafeInteger(n)) return '';
    if (n < 16) return 'loli';
    if (n <= 30) return 'teen';
    if (n <= 55) return 'mature';
    return 'old';
  }
  if (age === 'loli' || age === 'child') return 'loli';
  if (age === 'teen' || age === 'young' || age === 'youth') return 'teen';
  if (age === 'adult') return 'adult';
  if (age === 'mature' || age === 'milf') return 'mature';
  if (age === 'old' || age === 'elder' || age === 'elderly') return 'old';
  return '';
}

module.exports = { MOODS, normalizeMood, normalizeAgeTag };
