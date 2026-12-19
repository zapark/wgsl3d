// Tree component template: cached geometry -> Nanite DAG + tinted textures + stats.
import { buildCoarseNaniteDag, buildNaniteDag } from '../../core/nanite/build';
import { encodeNaniteModel } from '../../core/nanite/model';
import type { NaniteBounds, NaniteDag } from '../../core/nanite/types';
import {
  resolveParamValues,
  validateComponentTextureSize,
} from '../params';
import {
  DEFAULT_COMPONENT_TEXTURE_SIZE,
  type ComponentBuildOptions,
  type ComponentBuildResult,
  type ComponentBuildStats,
  type ComponentTemplate,
} from '../types';
import { buildTreeSource } from './geometry';
import {
  TREE_DEFAULT_PARAMS,
  TREE_GEOMETRY_PARAM_SPECS,
  TREE_PARAM_SPECS,
  type TreeParams,
} from './params';
import {
  barkTexturePixels,
  leafTexturePixels,
  tintTexturePixels,
  treeLeafMask,
} from './textures';

const MAX_GEOMETRY_CACHE_ENTRIES = 48;

interface TreeGeometryEntry {
  dag: NaniteDag;
  bounds: NaniteBounds;
  height: number;
  stats: ComponentBuildStats;
  baseBark: Uint8Array;
  baseLeaf: Uint8Array;
  textureSize: number;
}

// Geometry-only LRU cache: color changes reuse the same DAG and only re-tint textures.
const geometryCache = new Map<string, TreeGeometryEntry>();

function geometryKey(params: TreeParams, textureSize: number): string {
  const values = params as unknown as Record<string, unknown>;
  const sorted = [...TREE_GEOMETRY_PARAM_SPECS].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const pairs = sorted.map((spec) => [spec.key, values[spec.key]]);
  return `${textureSize}:${JSON.stringify(pairs)}`;
}

function computeBounds(dag: NaniteDag): { bounds: NaniteBounds; height: number } {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const vertexCount = dag.vtx.length / 8;
  for (let i = 0; i < vertexCount; i++) {
    const x = dag.vtx[i * 8];
    const y = dag.vtx[i * 8 + 1];
    const z = dag.vtx[i * 8 + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) {
    minX = minY = minZ = 0;
    maxX = maxY = maxZ = 0;
  }
  return {
    bounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
    height: maxY,
  };
}

function getTreeGeometry(params: TreeParams, textureSize: number): TreeGeometryEntry {
  const key = geometryKey(params, textureSize);
  const cached = geometryCache.get(key);
  if (cached) {
    geometryCache.delete(key);
    geometryCache.set(key, cached);
    return cached;
  }
  const source = buildTreeSource(params);
  const dag = buildNaniteDag({
    id: 'tree',
    bark: source.bark,
    leaves: {
      pos: source.leafPos,
      nrm: source.leafNrm,
      uv: source.leafUv,
      vpl: 4,
    },
    leafMask: treeLeafMask(textureSize),
  });
  const { bounds, height } = computeBounds(dag);
  const entry: TreeGeometryEntry = {
    dag,
    bounds,
    height,
    stats: {
      barkTris: dag.stats.barkTris,
      leafTris: dag.stats.leafTris,
      barkClusters: dag.stats.barkClusters,
      leafClusters: dag.stats.leafClusters,
      levels: Math.max(dag.stats.barkLevels, dag.stats.leafLevels),
    },
    baseBark: barkTexturePixels(textureSize),
    baseLeaf: leafTexturePixels(textureSize),
    textureSize,
  };
  geometryCache.set(key, entry);
  while (geometryCache.size > MAX_GEOMETRY_CACHE_ENTRIES) {
    const oldest = geometryCache.keys().next().value;
    if (oldest === undefined) break;
    geometryCache.delete(oldest);
  }
  return entry;
}

/** Clears the internal tree geometry cache (mainly for tests / memory pressure). */
export function clearTreeGeometryCache(): void {
  geometryCache.clear();
}

/** Resolves full tree parameters from partial overrides, clamping to the spec ranges. */
export function resolveTreeParams(overrides?: Partial<TreeParams>): TreeParams {
  return resolveParamValues<TreeParams>(TREE_PARAM_SPECS, overrides);
}

/**
 * Builds the tree component for one parameter variant. Scratch DAG builds are
 * cached by geometry parameters + texture size; tint-only changes reuse them.
 */
export function buildTreeComponent(
  params?: Partial<TreeParams>,
  options?: ComponentBuildOptions,
): ComponentBuildResult {
  const resolved = resolveTreeParams(params);
  const textureSize = validateComponentTextureSize(options?.textureSize ?? DEFAULT_COMPONENT_TEXTURE_SIZE);
  const geometry = getTreeGeometry(resolved, textureSize);
  return {
    dag: geometry.dag,
    barkTexture: tintTexturePixels(geometry.baseBark, resolved.barkColor, TREE_DEFAULT_PARAMS.barkColor),
    leafTexture: tintTexturePixels(geometry.baseLeaf, resolved.leafColor, TREE_DEFAULT_PARAMS.leafColor),
    textureSize: geometry.textureSize,
    height: geometry.height,
    bounds: {
      min: [geometry.bounds.min[0], geometry.bounds.min[1], geometry.bounds.min[2]],
      max: [geometry.bounds.max[0], geometry.bounds.max[1], geometry.bounds.max[2]],
    },
    stats: { ...geometry.stats },
  };
}

/** The built-in tree component template. */
export const treeComponent: ComponentTemplate<TreeParams> = {
  id: 'tree',
  version: 1,
  name: '树',
  category: '植被',
  description: '程序化树木：主干、主枝、细枝与叶片卡片，生成树皮 / 叶片 Nanite DAG 与程序化贴图。',
  params: TREE_PARAM_SPECS,
  defaults: TREE_DEFAULT_PARAMS,
  build: (params, options) => buildTreeComponent(params, options),
};

export interface TreeModelStats {
  barkTris: number;
  leafTris: number;
  barkClusters: number;
  leafClusters: number;
  barkLevels: number;
  leafLevels: number;
  coarseTris: number;
  height: number;
  ms: number;
}

export interface TreeModelResult {
  bytes: Uint8Array;
  stats: TreeModelStats;
}

export interface TreeModelOptions extends ComponentBuildOptions {
  name?: string;
}

/** Builds a `.wgnm` model (coarse + full DAG) for the tree, used by the offline asset script. */
export function buildTreeModel(params: Partial<TreeParams> = {}, options: TreeModelOptions = {}): TreeModelResult {
  const t0 = performance.now();
  const resolved = resolveTreeParams(params);
  const textureSize = validateComponentTextureSize(options.textureSize ?? DEFAULT_COMPONENT_TEXTURE_SIZE);
  const source = buildTreeSource(resolved);
  const full = buildNaniteDag({
    id: 'tree',
    bark: source.bark,
    leaves: {
      pos: source.leafPos,
      nrm: source.leafNrm,
      uv: source.leafUv,
      vpl: 4,
    },
    leafMask: treeLeafMask(textureSize),
  });
  const coarse = buildCoarseNaniteDag(source.bark, undefined, 'tree:coarse');
  const { bounds, height } = computeBounds(full);
  const bytes = encodeNaniteModel(full, coarse, {
    name: options.name ?? 'procedural tree',
    bounds,
  });
  return {
    bytes,
    stats: {
      barkTris: full.stats.barkTris,
      leafTris: full.stats.leafTris,
      barkClusters: full.stats.barkClusters,
      leafClusters: full.stats.leafClusters,
      barkLevels: full.stats.barkLevels,
      leafLevels: full.stats.leafLevels,
      coarseTris: coarse.stats.barkTris,
      height,
      ms: Math.round(performance.now() - t0),
    },
  };
}
