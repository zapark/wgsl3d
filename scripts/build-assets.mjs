// Offline component asset pack baker for Demo 40 (M39): bakes tree / bush / rock / grass / imported crystal
// variants with PNG thumbnails, gzip compression and an asset manifest into demo/40-asset-pipeline.
// Run with: npm run build:assets  (or: node scripts/build-assets.mjs [outDir])
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = process.argv[2] ? resolve(process.cwd(), process.argv[2]) : join(ROOT, 'demo', '40-asset-pipeline');

const server = await createServer({
  root: ROOT,
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});
try {
  const mod = await server.ssrLoadModule('/scripts/assetPipeline.ts');
  const result = await mod.bakeDemoAssets(outDir);
  console.log(`[build-assets] wrote ${result.manifestPath}`);
  console.log(
    `[build-assets] ${result.manifest.templates.length} templates, ${result.manifest.variants.length} variants, ` +
      `${result.files.length} files, raw ${result.totalRawBytes} bytes -> stored ${result.totalStoredBytes} bytes ` +
      `(${((result.totalStoredBytes / Math.max(1, result.totalRawBytes)) * 100).toFixed(1)}%), ${result.ms} ms`,
  );
  for (const variant of result.manifest.variants) {
    console.log(
      `  - ${variant.key} [${variant.label ?? ''}] model ${variant.modelBytes} -> ${variant.modelStoredBytes} bytes, ` +
        `bark ${variant.stats.barkTris} tris / ${variant.stats.barkClusters} clusters, ` +
        `leaf ${variant.stats.leafTris} tris / ${variant.stats.leafClusters} clusters`,
    );
  }
} finally {
  await server.close();
}
