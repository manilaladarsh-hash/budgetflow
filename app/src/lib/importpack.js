// Import packs (RFC 1951 raw DEFLATE/INFLATE + base64url + pack application)
// — delegated to the Rust WASM core.

import { callJson, callJsonToStr, callStrToJson, toIsoStr } from './wasm.js';

export const PACK_VERSION = 1;

export const encodePack = async (pack) =>
  callJsonToStr('bf_encode_pack', pack);

export const decodePack = async (code) =>
  callStrToJson('bf_decode_pack', String(code ?? ''));

export const applyPack = (state, pack, batchId) => {
  const res = callJson('bf_apply_pack', {
    state: {
      categories: state.categories || [],
      transactions: state.transactions || [],
      cycleStartDate: toIsoStr(state.cycleStartDate),
      importRules: state.importRules || []
    },
    pack,
    ...(batchId ? { batchId } : {}),
    nowMs: Date.now()
  });
  return {
    ...res,
    state: {
      ...state,
      categories: res.state.categories,
      importRules: res.state.importRules
    }
  };
};
