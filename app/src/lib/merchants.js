// Merchant clean-up and category guessing — delegated to the Rust WASM core.

import { callJson, callStrToJson, callStrToStr } from './wasm.js';

export const cleanMerchant = (raw) =>
  callStrToStr('bf_clean_merchant', String(raw ?? ''));

export const merchantKey = (raw) =>
  callStrToStr('bf_merchant_key', String(raw ?? ''));

export const conceptForText = (text) =>
  callStrToJson('bf_concept_for_text', String(text ?? ''));

export const conceptForBankCategory = (label) =>
  label ? callStrToJson('bf_concept_for_bank_category', String(label)) : null;

export const categoryForConcept = (concept, categories, { strict = false } = {}) =>
  concept ? callJson('bf_category_for_concept', { concept, categories, strict: !!strict }) : null;

export const ruleMatches = (rule, key, rawDescription) =>
  callJson('bf_rule_matches', { rule, key: String(key ?? ''), rawDescription: String(rawDescription ?? '') });

export const findRule = (rules, key, rawDescription) =>
  callJson('bf_find_rule', { rules, key: String(key ?? ''), rawDescription: String(rawDescription ?? '') });

// Build a lookup of merchant -> most used category from past entries.
export const historyIndex = (transactions) => {
  const obj = callJson('bf_history_index', transactions);
  return new Map(Object.entries(obj));
};

// Suggest a budget for a description. Returns { categoryId, source, skip } or null.
export const suggestCategory = ({ description, bankCategory, categories, rules = [], history }) => {
  const historyObj = history instanceof Map ? Object.fromEntries(history) : (history || null);
  return callJson('bf_suggest_category', {
    description: String(description ?? ''),
    bankCategory: bankCategory ?? null,
    categories,
    rules,
    history: historyObj
  });
};

// Upsert a merchant rule (learned from a choice the user made).
export const learnRule = (rules, { key, categoryId, action = 'categorize' }) => {
  if (!key) return rules;
  return callJson('bf_learn_rule', {
    rules,
    key,
    categoryId: categoryId ?? null,
    action,
    nowMs: Date.now()
  });
};
