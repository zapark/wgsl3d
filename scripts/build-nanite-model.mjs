// Offline .wgnm generator for the GPU-driven Nanite demo (Demo 37): builds a
// procedural tree (bark tube mesh + leaf cards), its cluster DAG and coarse
// copy, and writes demo/37-gpu-nanite/tree.wgnm.
// Run with: npm run build:nanite  (or: node scripts/build-nanite-model.mjs)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const server = await createServer({
  root: ROOT,
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});
try {
  const modulePath = '/scripts/naniteModelBuilder.ts';
  const mod = await server.ssrLoadModule(modulePath);
  const result = mod.buildTreeModel();
  const outDir = join(ROOT, 'demo', '37-gpu-nanite');
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, 'tree.wgnm');
  writeFileSync(outPath, result.bytes);
  console.log(`[build-nanite-model] wrote ${outPath}`);
  console.log(
    `[build-nanite-model] ${result.stats.barkTris} bark tris (${result.stats.barkClusters} clusters, ${result.stats.barkLevels} levels), ` +
      `${result.stats.leafTris} leaf tris (${result.stats.leafClusters} clusters, ${result.stats.leafLevels} levels), ` +
      `coarse ${result.stats.coarseTris} tris, height ${result.stats.height.toFixed(2)}, ${result.bytes.byteLength} bytes, ${result.stats.ms} ms`,
  );
} finally {
  await server.close();
}
