import { readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { defineConfig } from 'astro/config';
import vue from '@astrojs/vue';
import tailwindcss from '@tailwindcss/vite';
import vueDevTools from 'vite-plugin-vue-devtools';

// Cross-origin isolation enables multi-threaded WebAssembly (SIMD + threads)
// in onnxruntime-web. Hosts that cannot send these headers silently fall back
// to single-threaded WASM, so requesting them is always safe.
const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

// Cloudflare Pages rejects deploy files larger than 25 MiB, which the JSEP and
// asyncify onnxruntime WASM builds (~28 MiB) exceed. Cloudflare builds drop the
// raw copies; the gzip copies in public/wasm plus public/sw.js serve them to
// the ORT runtime instead. Other hosts and the Electron shell keep the raw
// files, so this hook only runs in Cloudflare build environments.
function cloudflareOrtWasmAssets() {
  return {
    name: 'cloudflare-ort-wasm-assets',
    hooks: {
      'astro:build:done': ({ dir, logger }) => {
        if (!process.env.CF_PAGES) return;
        const distDir = fileURLToPath(dir);
        let removed = 0;
        const walk = (current) => {
          for (const entry of readdirSync(current, { withFileTypes: true })) {
            const full = join(current, entry.name);
            if (entry.isDirectory()) {
              walk(full);
            } else if (
              // Raw oversized copies from public/ort...
              /^ort-wasm-simd-threaded\.(?:jsep|asyncify)\.wasm$/.test(entry.name) ||
              // ...and unused bundler emissions of the same builds.
              /^ort-wasm-simd-threaded\.(?:jsep|asyncify)-[\w-]+\.wasm$/.test(entry.name)
            ) {
              unlinkSync(full);
              removed += 1;
            }
          }
        };
        walk(distDir);
        if (removed > 0) {
          logger.info(`Removed ${removed} oversized onnxruntime WASM file(s) from the output`);
        }
      },
    },
  };
}

export default defineConfig({
  integrations: [vue(), cloudflareOrtWasmAssets()],
  // Prefetch linked pages on hover so route switches feel instant.
  prefetch: true,
  vite: {
    plugins: [tailwindcss(), vueDevTools()],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    worker: {
      format: 'es',
    },
  },
  server: {
    headers: isolationHeaders,
  },
});
