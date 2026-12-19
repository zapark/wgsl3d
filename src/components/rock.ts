// Rock component template: subdivided icosahedron displaced by noise, flattened at the base, with a procedural
// stone texture. Pure bark DAG (no leaf cards).
import { buildNaniteDag } from '../core/nanite/build';
import { computeVertexNormals } from '../core/loader/gltfGeometry';
import type { NaniteBounds, NaniteDag } from '../core/nanite/types';
import { resolveParamValues, validateComponentTextureSize } from './params';
import {
  clamp,
  clamp01,
  fbm3,
  norm3,
  tintBasePixels,
  valueNoise3,
} from './procedural';
import {
  DEFAULT_COMPONENT_TEXTURE_SIZE,
  type ComponentBuildOptions,
  type ComponentBuildResult,
  type ComponentBuildStats,
  type ComponentTemplate,
  type ParamSpec,
} from './types';

export interface RockParams {
  seed: number;
  color: string;
  detail: number;
  width: number;
  height: number;
  roughness: number;
  flatten: number;
}

export const ROCK_DEFAULT_PARAMS: RockParams = {
  seed: 7,
  color: '#a8a49c',
  detail: 3,
  width: 1.1,
  height: 0.9,
  roughness: 0.28,
  flatten: 0.45,
};

export const ROCK_PARAM_SPECS: readonly ParamSpec[] = [
  { kind: 'seed', key: 'seed', label: '随机种子', description: '噪声位移的随机种子。', default: ROCK_DEFAULT_PARAMS.seed },
  { kind: 'color', key: 'color', label: '岩石颜色', description: '基础颜色（叠乘到程序化纹理）。', default: ROCK_DEFAULT_PARAMS.color },
  {
    kind: 'integer',
    key: 'detail',
    label: '细分级别',
    description: '二十面体球细分次数（1–4），越高越圆润。',
    min: 1,
    max: 4,
    default: ROCK_DEFAULT_PARAMS.detail,
  },
  {
    kind: 'number',
    key: 'width',
    label: '宽度',
    description: '水平半径（米）。',
    min: 0.4,
    max: 3,
    step: 0.05,
    default: ROCK_DEFAULT_PARAMS.width,
    unit: 'm',
  },
  {
    kind: 'number',
    key: 'height',
    label: '高度',
    description: '岩石高度（米）。',
    min: 0.3,
    max: 3,
    step: 0.05,
    default: ROCK_DEFAULT_PARAMS.height,
    unit: 'm',
  },
  {
    kind: 'number',
    key: 'roughness',
    label: '粗糙度',
    description: '表面噪声位移幅度。',
    min: 0,
    max: 0.6,
    step: 0.01,
    default: ROCK_DEFAULT_PARAMS.roughness,
  },
  {
    kind: 'number',
    key: 'flatten',
    label: '底面压平',
    description: '下半球压平程度，使岩石贴合地面。',
    min: 0,
    max: 1,
    step: 0.02,
    default: ROCK_DEFAULT_PARAMS.flatten,
  },
];

const MAX_CACHE_ENTRIES = 48;

interface RockGeometryEntry {
  dag: NaniteDag;
  bounds: NaniteBounds;
  height: number;
  stats: ComponentBuildStats;
  baseBark: Uint8Array;
  textureSize: number;
}

const geometryCache = new Map<string, RockGeometryEntry>();

function cacheKey(params: RockParams, textureSize: number): string {
  return `${textureSize}:${params.seed}:${params.detail}:${params.width}:${params.height}:${params.roughness}:${params.flatten}`;
}

function clearGeometryCache(): void {
  geometryCache.clear();
}

/** Clears the internal rock geometry cache (mainly for tests / memory pressure). */
export function clearRockGeometryCache(): void {
  clearGeometryCache();
}

function icosahedron(): { pos: number[]; idx: number[] } {
  const t = (1 + Math.sqrt(5)) / 2;
  const raw = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ];
  const pos: number[] = [];
  for (const [x, y, z] of raw) {
    const n = norm3(x, y, z);
    pos.push(n[0], n[1], n[2]);
  }
  const idx = [
    0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11,
    1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
    3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9,
    4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
  ];
  return { pos, idx };
}

function subdivideSphere(pos: number[], idx: number[], levels: number): { pos: number[]; idx: number[] } {
  let outPos = pos;
  let outIdx = idx;
  for (let l = 0; l < levels; l++) {
    const cache = new Map<number, number>();
    const midpoint = (a: number, b: number): number => {
      const key = a < b ? a * 65536 + b : b * 65536 + a;
      let m = cache.get(key);
      if (m === undefined) {
        const n = norm3(
          outPos[a * 3] + outPos[b * 3],
          outPos[a * 3 + 1] + outPos[b * 3 + 1],
          outPos[a * 3 + 2] + outPos[b * 3 + 2],
        );
        m = outPos.length / 3;
        outPos.push(n[0], n[1], n[2]);
        cache.set(key, m);
      }
      return m;
    };
    const next: number[] = [];
    for (let i = 0; i < outIdx.length; i += 3) {
      const a = outIdx[i];
      const b = outIdx[i + 1];
      const c = outIdx[i + 2];
      const ab = midpoint(a, b);
      const bc = midpoint(b, c);
      const ca = midpoint(c, a);
      next.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
    }
    outIdx = next;
  }
  return { pos: outPos, idx: outIdx };
}

function buildRockSource(params: RockParams): { pos: Float32Array; nrm: Float32Array; uv: Float32Array; idx: Uint32Array } {
  const levels = Math.round(clamp(params.detail, 1, 4));
  const ico = icosahedron();
  const { pos: unitPos, idx } = subdivideSphere(ico.pos, ico.idx, levels);
  const nv = unitPos.length / 3;
  const pos = new Float32Array(nv * 3);
  const uv = new Float32Array(nv * 2);
  const yRaw = new Float32Array(nv);
  const seedOff = (((params.seed % 1024) + 1024) % 1024) * 0.731;
  const rough = clamp(params.roughness, 0, 0.6);
  const flatten = clamp01(params.flatten);
  let minY = Infinity;
  for (let i = 0; i < nv; i++) {
    const dx = unitPos[i * 3];
    const dy = unitPos[i * 3 + 1];
    const dz = unitPos[i * 3 + 2];
    const big = fbm3(dx * 1.6 + seedOff, dy * 1.6, dz * 1.6, 3);
    const fine = valueNoise3(dx * 4.3 + seedOff * 1.7, dy * 4.3, dz * 4.3);
    const disp = 1 + rough * ((big - 0.5) * 1.8 + (fine - 0.5) * 0.7);
    pos[i * 3] = dx * disp * params.width;
    let y = dy * disp * params.height;
    if (y < 0) y *= 1 - flatten;
    yRaw[i] = y;
    if (y < minY) minY = y;
    pos[i * 3 + 2] = dz * disp * params.width;
    // Seamless top-down spherical projection (no atan2 wrap).
    uv[i * 2] = dx * 0.5 + 0.5;
    uv[i * 2 + 1] = dz * 0.5 + 0.5;
  }
  for (let i = 0; i < nv; i++) pos[i * 3 + 1] = yRaw[i] - minY;
  const idxArr = Uint32Array.from(idx);
  const nrm = computeVertexNormals(pos, idxArr, nv);
  return { pos, nrm, uv, idx: idxArr };
}

function rockTextureBase(size: number, seed: number): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  const off = (((seed % 1024) + 1024) % 1024) * 0.37 + 1.3;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const n = fbm3(u * 5 + off, v * 5, 1.3, 3);
      const fine = valueNoise3(u * 17 + off, v * 17, 4.7);
      const crack = Math.abs(valueNoise3(u * 9 + off, v * 9, 9.1) - 0.5) * 2;
      const shade = 0.8 + 0.2 * (n - 0.5) * 2 + 0.1 * (fine - 0.5) - 0.16 * clamp01(1 - crack * 3);
      const g = Math.max(0, Math.min(255, Math.round(clamp01(shade) * 255)));
      const o = (y * size + x) * 4;
      px[o] = g;
      px[o + 1] = g;
      px[o + 2] = g;
      px[o + 3] = 255;
    }
  }
  return px;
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
  return { bounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }, height: maxY };
}

function getRockGeometry(params: RockParams, textureSize: number): RockGeometryEntry {
  const key = cacheKey(params, textureSize);
  const cached = geometryCache.get(key);
  if (cached) {
    geometryCache.delete(key);
    geometryCache.set(key, cached);
    return cached;
  }
  const source = buildRockSource(params);
  const dag = buildNaniteDag({ id: 'rock', bark: source });
  const { bounds, height } = computeBounds(dag);
  const entry: RockGeometryEntry = {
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
    baseBark: rockTextureBase(textureSize, params.seed),
    textureSize,
  };
  geometryCache.set(key, entry);
  while (geometryCache.size > MAX_CACHE_ENTRIES) {
    const oldest = geometryCache.keys().next().value;
    if (oldest === undefined) break;
    geometryCache.delete(oldest);
  }
  return entry;
}

/** Resolves full rock parameters from partial overrides, clamping to the spec ranges. */
export function resolveRockParams(overrides?: Partial<RockParams>): RockParams {
  return resolveParamValues<RockParams>(ROCK_PARAM_SPECS, overrides);
}

/** Builds the rock component for one parameter variant (geometry cached, color changes only re-tint). */
export function buildRockComponent(params?: Partial<RockParams>, options?: ComponentBuildOptions): ComponentBuildResult {
  const resolved = resolveRockParams(params);
  const textureSize = validateComponentTextureSize(options?.textureSize ?? DEFAULT_COMPONENT_TEXTURE_SIZE);
  const geometry = getRockGeometry(resolved, textureSize);
  return {
    dag: geometry.dag,
    barkTexture: tintBasePixels(geometry.baseBark, resolved.color),
    leafTexture: new Uint8Array(textureSize * textureSize * 4),
    textureSize: geometry.textureSize,
    height: geometry.height,
    bounds: {
      min: [geometry.bounds.min[0], geometry.bounds.min[1], geometry.bounds.min[2]],
      max: [geometry.bounds.max[0], geometry.bounds.max[1], geometry.bounds.max[2]],
    },
    stats: { ...geometry.stats },
  };
}

/** The built-in procedural rock component template. */
export const rockComponent: ComponentTemplate<RockParams> = {
  id: 'rock',
  version: 1,
  name: '岩石',
  category: '自然',
  description: '程序化岩石：噪声位移椭球 + 底面压平 + 程序化岩石纹理，仅树皮 Nanite DAG。',
  params: ROCK_PARAM_SPECS,
  defaults: ROCK_DEFAULT_PARAMS,
  build: (params, options) => buildRockComponent(params, options),
};
