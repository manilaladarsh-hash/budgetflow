// JSON backup / restore and CSV export — delegated to the Rust WASM core.

import { callJson, callJsonToStr, toMs } from './wasm.js';

export const BACKUP_VERSION = 3;

export const createBackup = (state, now = new Date()) =>
  callJson('bf_create_backup', { state, nowMs: toMs(now) });

// Parses a backup file into a full state, keeping current values for any
// section the file does not contain. Throws on invalid input.
export const parseBackup = (text, current) =>
  callJson('bf_parse_backup', { text: String(text ?? ''), current, nowMs: Date.now() });

export const transactionsToCsv = (transactions) =>
  callJsonToStr('bf_transactions_to_csv', transactions);

export const downloadFile = (filename, content, type) => {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
