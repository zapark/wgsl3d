// Converts one OBJ / glTF / GLB model into a .wgnm Nanite model (coarse copy + full DAG).
// Run with: npm run convert:model -- <input.obj|.gltf|.glb> <output.wgnm>
//   [--name=...] [--color=#rrggbb] [--leaf-color=#rrggbb] [--texture-size=64] [--solid]
import { resolve } from 'node:path';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const positional = [];
const flags = {};
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith('--')) {
    const body = arg.slice(2);
    const eq = body.indexOf('=');
    if (eq < 0) flags[body] = true;
    else flags[body.slice(0, eq)] = body.slice(eq + 1);
  } else {
    positional.push(arg);
  }
}
if (positional.length < 2) {
  console.error(
    'Usage: npm run convert:model -- <input.obj|.gltf|.glb> <output.wgnm> [--name=...] [--color=#rrggbb] [--leaf-color=#rrggbb] [--texture-size=64] [--solid]',
  );
  process.exit(1);
}
const [input, output] = positional;
const options = {};
if (typeof flags.name === 'string') options.name = flags.name;
if (typeof flags.color === 'string') options.color = flags.color;
if (typeof flags['leaf-color'] === 'string') options.leafColor = flags['leaf-color'];
if (typeof flags['texture-size'] === 'string') options.textureSize = Number(flags['texture-size']);
if (flags.solid) options.leafAlphaMode = false;

const server = await createServer({
  root: ROOT,
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});
try {
  const mod = await server.ssrLoadModule('/scripts/assetPipeline.ts');
  const result = mod.convertModelFile(resolve(process.cwd(), input), resolve(process.cwd(), output), options);
  console.log(`[convert-model] ${result.inputPath} (${result.format}) -> ${result.outputPath}`);
  console.log(
    `[convert-model] bark ${result.barkTris} tris / ${result.barkClusters} clusters, ` +
      `leaf ${result.leafTris} tris / ${result.leafClusters} clusters, coarse ${result.coarseTris} tris / ` +
      `${result.coarseClusters} clusters, height ${result.height.toFixed(2)}, ` +
      `${result.modelBytes} bytes (fnv1a ${result.modelHash}), ${result.ms} ms`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await server.close();
}
