import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(root, 'node_modules', 'onnxruntime-web', 'dist');
const target = join(root, 'public', 'ort');
const gzTarget = join(root, 'public', 'wasm');

if (!existsSync(distDir)) {
  console.error('onnxruntime-web is not installed. Run `npm install` first.');
  process.exit(1);
}

mkdirSync(target, { recursive: true });
mkdirSync(gzTarget, { recursive: true });

// The default onnxruntime-web build used by the SAM worker loads the .jsep
// variants; the inpaint worker imports onnxruntime-web/webgpu, which loads the
// .asyncify variants. Keep the plain WASM variants as well.
const wanted = readdirSync(distDir).filter((file) =>
  /^ort-wasm-simd-threaded(\.jsep|\.asyncify)?\.(mjs|wasm)$/.test(file),
);
if (wanted.length === 0) {
  console.error('Could not find ort-wasm-simd-threaded.{mjs,wasm} in node_modules.');
  process.exit(1);
}

let total = 0;
for (const file of wanted) {
  copyFileSync(join(distDir, file), join(target, file));
  total += 1;
}

// The JSEP and asyncify builds exceed Cloudflare Pages' 25 MiB per-file asset
// limit, so ship gzip copies in public/wasm for public/sw.js to decompress
// (astro.config.mjs drops the raw copies from Cloudflare builds only).
const compressedWanted = ['ort-wasm-simd-threaded.jsep.wasm', 'ort-wasm-simd-threaded.asyncify.wasm'];
const missing = compressedWanted.filter((file) => !wanted.includes(file));
if (missing.length > 0) {
  console.error(`Expected onnxruntime WASM files are missing from node_modules: ${missing.join(', ')}`);
  process.exit(1);
}

let compressed = 0;
for (const file of compressedWanted) {
  writeFileSync(join(gzTarget, `${file}.gz`), gzipSync(readFileSync(join(distDir, file)), { level: 9 }));
  compressed += 1;
}

// Drop stale artifacts from previous runs (e.g. variant renames after an ORT upgrade).
let removed = 0;
for (const [dir, keep] of [
  [target, wanted],
  [gzTarget, compressedWanted.map((file) => `${file}.gz`)],
]) {
  for (const file of readdirSync(dir)) {
    if (/^ort-wasm-simd-threaded/.test(file) && !keep.includes(file)) {
      unlinkSync(join(dir, file));
      removed += 1;
    }
  }
}

console.log(`Copied ${total} onnxruntime-web WASM asset(s) to public/ort`);
console.log(`Wrote ${compressed} gzip asset(s) to public/wasm`);
if (removed > 0) console.log(`Removed ${removed} stale asset(s)`);
