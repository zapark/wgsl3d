// Offline asset pipeline for Demo 40: bakes procedural + imported component variants into an asset pack
// (manifest + gzipped .wgnm models, RGBA texture layers and PNG thumbnails), and converts a single
// OBJ / glTF / GLB model into a .wgnm Nanite model.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bakeComponentAssets,
  buildImportedModel,
  bushComponent,
  convertGltfToMesh,
  createImportedComponentTemplate,
  fnv1aHex,
  grassComponent,
  parseObjMesh,
  rockComponent,
  treeComponent,
  type ComponentAssetManifest,
  type ComponentBakeRequest,
  type ImportedMesh,
} from '../src/components/index';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEMO40_DIR = join(REPO_ROOT, 'demo', '40-asset-pipeline');

function absolutePath(path: string): string {
  return isAbsolute(path) ? path : resolve(process.cwd(), path);
}

export interface BakeDemoAssetsOptions {
  textureSize?: number;
  thumbnailSize?: number;
  compress?: boolean;
  generatedAt?: string;
}

export interface BakeDemoAssetsResult {
  outDir: string;
  manifestPath: string;
  manifest: ComponentAssetManifest;
  files: string[];
  totalRawBytes: number;
  totalStoredBytes: number;
  ms: number;
}

function demoBakeRequests(): ComponentBakeRequest[] {
  const crystalPath = join(DEMO40_DIR, 'crystal.obj');
  if (!existsSync(crystalPath)) {
    throw new Error('[wgsl-engine] Missing example model demo/40-asset-pipeline/crystal.obj; run the bakes from the repository.');
  }
  const crystalMesh = parseObjMesh(new Uint8Array(readFileSync(crystalPath)), { name: 'crystal' });
  const crystalTemplate = createImportedComponentTemplate({
    id: 'crystal',
    name: '水晶',
    category: '导入',
    description: '由示例 crystal.obj 导入的水晶簇（锥顶六棱柱，平直法线）。',
    source: crystalMesh,
    color: '#7fc8e8',
  });
  return [
    { template: treeComponent, params: {}, label: '树 · 默认' },
    {
      template: treeComponent,
      params: { seed: 5, height: 5.6, crownRadius: 2.05, branchCount: 8, leafColor: '#8fb53c', barkColor: '#7c5c42' },
      label: '树 · 高冠',
    },
    { template: bushComponent, params: {}, label: '灌木 · 默认' },
    {
      template: bushComponent,
      params: { seed: 23, color: '#6d5640', leafColor: '#4f8a3c', stems: 7, spread: 1.05, leafCount: 110 },
      label: '灌木 · 茂密',
    },
    { template: rockComponent, params: {}, label: '岩石 · 默认' },
    {
      template: rockComponent,
      params: { seed: 31, color: '#9aa0a6', width: 1.35, height: 1.1, roughness: 0.36, flatten: 0.55 },
      label: '岩石 · 青灰',
    },
    { template: grassComponent, params: {}, label: '草 · 默认' },
    {
      template: grassComponent,
      params: { seed: 41, leafColor: '#7fb34a', blades: 44, height: 0.95, spread: 0.34, bend: 0.7 },
      label: '草 · 高丛',
    },
    { template: crystalTemplate, params: {}, label: '水晶 · 青蓝' },
    { template: crystalTemplate, params: { color: '#c58bf0' }, label: '水晶 · 紫晶' },
  ];
}

/**
 * Bakes the Demo 40 asset pack: tree / bush / rock / grass / imported crystal variants with thumbnails,
 * gzip compression and the asset manifest, written under `outDir` (assets/ + asset-manifest.json).
 */
export async function bakeDemoAssets(outDir: string, options: BakeDemoAssetsOptions = {}): Promise<BakeDemoAssetsResult> {
  const t0 = performance.now();
  const absOut = absolutePath(outDir);
  const baked = await bakeComponentAssets(demoBakeRequests(), {
    textureSize: options.textureSize ?? 64,
    thumbnailSize: options.thumbnailSize ?? 96,
    compress: options.compress ?? true,
    prefix: 'assets',
    generator: 'wgsl-engine asset pipeline',
    ...(options.generatedAt !== undefined ? { generatedAt: options.generatedAt } : {}),
  });
  mkdirSync(absOut, { recursive: true });
  const assetsDir = join(absOut, 'assets');
  if (existsSync(assetsDir)) rmSync(assetsDir, { recursive: true, force: true });
  for (const [relative, bytes] of Object.entries(baked.files)) {
    const target = join(absOut, ...relative.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
  const manifestPath = join(absOut, 'asset-manifest.json');
  writeFileSync(manifestPath, baked.manifestFile);

  let totalRawBytes = 0;
  let totalStoredBytes = 0;
  for (const variant of baked.manifest.variants) {
    totalRawBytes += variant.modelBytes + variant.barkBytes + variant.leafBytes + variant.thumbnailBytes;
    totalStoredBytes +=
      variant.modelStoredBytes + variant.barkStoredBytes + variant.leafStoredBytes + variant.thumbnailStoredBytes;
  }
  return {
    outDir: absOut,
    manifestPath,
    manifest: baked.manifest,
    files: Object.keys(baked.files),
    totalRawBytes,
    totalStoredBytes,
    ms: Math.round(performance.now() - t0),
  };
}

export interface ConvertModelOptions {
  name?: string;
  textureSize?: number;
  color?: string;
  leafColor?: string;
  leafAlphaMode?: boolean;
}

export interface ConvertModelResult {
  inputPath: string;
  outputPath: string;
  format: 'obj' | 'gltf' | 'glb';
  modelBytes: number;
  modelHash: string;
  barkTris: number;
  leafTris: number;
  barkClusters: number;
  leafClusters: number;
  coarseTris: number;
  coarseClusters: number;
  height: number;
  ms: number;
}

/** Converts one `.obj` / `.gltf` / `.glb` file into a `.wgnm` Nanite model (coarse + full DAG). */
export function convertModelFile(inputPath: string, outputPath: string, options: ConvertModelOptions = {}): ConvertModelResult {
  const absIn = absolutePath(inputPath);
  const absOut = absolutePath(outputPath);
  if (!existsSync(absIn)) {
    throw new Error(`[wgsl-engine] Input model not found: ${absIn}.`);
  }
  const ext = extname(absIn).toLowerCase();
  const inputBytes = new Uint8Array(readFileSync(absIn));
  let mesh: ImportedMesh;
  if (ext === '.obj') {
    mesh = parseObjMesh(inputBytes, { ...(options.name !== undefined ? { name: options.name } : {}) });
  } else if (ext === '.gltf' || ext === '.glb') {
    mesh = convertGltfToMesh(inputBytes, {
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(options.leafAlphaMode !== undefined ? { leafAlphaMode: options.leafAlphaMode } : {}),
      resolveBuffer: (uri: string): Uint8Array | undefined => {
        if (!uri || uri.startsWith('data:')) return undefined;
        const file = resolve(dirname(absIn), decodeURIComponent(uri));
        return existsSync(file) ? new Uint8Array(readFileSync(file)) : undefined;
      },
    });
  } else {
    throw new Error(`[wgsl-engine] Unsupported model extension "${ext}"; expected .obj, .gltf or .glb.`);
  }
  const model = buildImportedModel(mesh, {}, {
    ...(options.name !== undefined ? { name: options.name } : {}),
    ...(options.textureSize !== undefined ? { textureSize: options.textureSize } : {}),
    ...(options.color !== undefined ? { color: options.color } : {}),
    ...(options.leafColor !== undefined ? { leafColor: options.leafColor } : {}),
  });
  mkdirSync(dirname(absOut), { recursive: true });
  writeFileSync(absOut, model.bytes);
  return {
    inputPath: absIn,
    outputPath: absOut,
    format: ext.slice(1) as 'obj' | 'gltf' | 'glb',
    modelBytes: model.bytes.byteLength,
    modelHash: fnv1aHex(model.bytes),
    barkTris: model.result.stats.barkTris,
    leafTris: model.result.stats.leafTris,
    barkClusters: model.result.stats.barkClusters,
    leafClusters: model.result.stats.leafClusters,
    coarseTris: model.coarseTris,
    coarseClusters: model.coarseClusters,
    height: model.result.height,
    ms: model.ms,
  };
}
