// Compile rust-core -> app/src/lib/budgetflow_core.wasm for both browser (?url)
// and Node.js (Vitest) execution.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = resolve(repoRoot, 'rust-core/Cargo.toml');
const targetWasm = resolve(
  repoRoot,
  'rust-core/target/wasm32-unknown-unknown/release/budgetflow_core.wasm'
);
const outWasm = resolve(repoRoot, 'app/src/lib/budgetflow_core.wasm');

if (process.env.SKIP_WASM_BUILD === '1' && existsSync(outWasm)) {
  console.log('SKIP_WASM_BUILD=1: reusing existing app/src/lib/budgetflow_core.wasm');
  process.exit(0);
}

try {
  execFileSync(
    'cargo',
    [
      'build',
      '--manifest-path',
      manifestPath,
      '--target',
      'wasm32-unknown-unknown',
      '--release'
    ],
    { cwd: repoRoot, stdio: 'inherit' }
  );
} catch (err) {
  console.error(
    '\nFailed to build Rust WASM core. Ensure Rust is installed with:\n' +
      '  rustup target add wasm32-unknown-unknown\n'
  );
  throw err;
}

if (!existsSync(targetWasm)) {
  throw new Error(`Expected compiled WASM binary at ${targetWasm}`);
}

mkdirSync(dirname(outWasm), { recursive: true });
copyFileSync(targetWasm, outWasm);

// Run wasm-opt -Oz if available on PATH for even smaller binaries.
try {
  execFileSync('wasm-opt', ['-Oz', '--enable-bulk-memory', outWasm, '-o', outWasm], {
    stdio: 'ignore'
  });
} catch {
  // wasm-opt is optional; cargo release profile already uses opt-level="z" + lto + strip.
}

const rawBytes = statSync(outWasm).size;
const gzBytes = gzipSync(readFileSync(outWasm), { level: 9 }).length;
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
console.log(`Built app/src/lib/budgetflow_core.wasm (${kb(rawBytes)} raw, ${kb(gzBytes)} gzip)`);
