// Grass component template: low solid clump base (bark) with tapered alpha blade cards (leaves) leaning out and
// bending with the wind direction parameter. Doubled-sided leaf pipeline + coverage mask handle the blades.
import { maskOf } from '../core/nanite/alpha';
import { buildNaniteDag } from '../core/nanite/build';
import type { NaniteBounds, NaniteDag } from '../core/nanite/types';
import { resolveParamValues, validateComponentTextureSize } from './params';
import {
  clamp,
  clamp01,
  componentRng,
  cross3,
  grainTextureBase,
  norm3,
  tintBasePixels,
} from './procedural';
import {
  DEFAULT_COMPONENT_TEXTURE_SIZE,
  type ComponentBuildOptions,
  type ComponentBuildResult,
  type ComponentBuildStats,
  type ComponentTemplate,
  type ParamSpec,
} from './types';

export interface GrassParams {
  seed: number;
  color: string;
  leafColor: string;
  blades: number;
  height: number;
  spread: number;
  width: number;
  bend: number;
}

export const GRASS_DEFAULT_PARAMS: GrassParams = {
  seed: 19,
  color: '#5b4a35',
  leafColor: '#6fae3c',
  blades: 28,
  height: 0.7,
  spread: 0.28,
  width: 0.07,
  bend: 0.45,
};

export const GRASS_PARAM_SPECS: readonly ParamSpec[] = [
  { kind: 'seed', key: 'seed', label: '随机种子', description: '叶片朝向与弯曲的随机种子。', default: GRASS_DEFAULT_PARAMS.seed },
  { kind: 'color', key: 'color', label: '根丛颜色', description: '根部土丛的基础颜色。', default: GRASS_DEFAULT_PARAMS.color },
  { kind: 'color', key: 'leafColor', label: '叶片颜色', description: '草叶卡片的着色颜色。', default: GRASS_DEFAULT_PARAMS.leafColor },
  {
    kind: 'integer',
    key: 'blades',
    label: '叶片数量',
    description: '草叶卡片数量。',
    min: 8,
    max: 64,
    default: GRASS_DEFAULT_PARAMS.blades,
  },
  {
    kind: 'number',
    key: 'height',
    label: '高度',
    description: '草叶高度（米）。',
    min: 0.25,
    max: 1.6,
    step: 0.05,
    default: GRASS_DEFAULT_PARAMS.height,
    unit: 'm',
  },
  {
    kind: 'number',
    key: 'spread',
    label: '丛幅',
    description: '草叶从根部向外散开的半径（米）。',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    default: GRASS_DEFAULT_PARAMS.spread,
    unit: 'm',
  },
  {
    kind: 'number',
    key: 'width',
    label: '叶片宽度',
    description: '草叶底部宽度（米）。',
    min: 0.03,
    max: 0.16,
    step: 0.005,
    default: GRASS_DEFAULT_PARAMS.width,
    unit: 'm',
  },
  {
    kind: 'number',
    key: 'bend',
    label: '弯曲程度',
    description: '草叶向外倾斜弯曲的程度。',
    min: 0,
    max: 1,
    step: 0.02,
    default: GRASS_DEFAULT_PARAMS.bend,
  },
];

const MAX_CACHE_ENTRIES = 48;

interface GrassGeometryEntry {
  dag: NaniteDag;
  bounds: NaniteBounds;
  height: number;
  stats: ComponentBuildStats;
  baseBark: Uint8Array;
  baseLeaf: Uint8Array;
  textureSize: number;
}

const geometryCache = new Map<string, GrassGeometryEntry>();

function cacheKey(params: GrassParams, textureSize: number): string {
  return `${textureSize}:${params.seed}:${params.blades}:${params.height}:${params.spread}:${params.width}:${params.bend}`;
}

/** Clears the internal grass geometry cache (mainly for tests / memory pressure). */
export function clearGrassGeometryCache(): void {
  geometryCache.clear();
}

function bladeTextureBase(size: number): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      // v = 0 is the blade tip (narrow); v = 1 is the base (wide).
      const halfW = 0.05 + 0.44 * Math.pow(v, 0.8);
      const dx = Math.abs(u - 0.5);
      const alpha =
        Math.max(0, Math.min(1, (halfW - dx) / 0.05 + 0.5)) *
        Math.max(0, Math.min(1, (v - 0.01) / 0.03)) *
        Math.max(0, Math.min(1, (0.99 - v) / 0.02));
      const vein = Math.exp(-Math.pow((u - 0.5) / 0.07, 2));
      const shade = clamp01(0.74 + 0.18 * (1 - v) + 0.14 * vein);
      const g = Math.round(shade * 255);
      const o = (y * size + x) * 4;
      px[o] = g;
      px[o + 1] = g;
      px[o + 2] = g;
      px[o + 3] = Math.round(clamp01(alpha) * 255);
    }
  }
  return px;
}

function buildGrassSource(params: GrassParams): {
  bark: { pos: Float32Array; nrm: Float32Array; uv: Float32Array; idx: Uint32Array };
  leafPos: Float32Array;
  leafNrm: Float32Array;
  leafUv: Float32Array;
} {
  const rng = componentRng((params.seed * 2654435 + 101) >>> 0);
  const blades = Math.round(clamp(params.blades, 8, 64));
  const height = params.height;
  const spread = params.spread;
  const width = params.width;
  const bend = clamp01(params.bend);

  // Low dome clump base.
  const domeRadius = spread * 0.55;
  const domeHeight = Math.min(0.14, height * 0.22);
  const seg = 8;
  const rings = 4;
  const bPos: number[] = [];
  const bNrm: number[] = [];
  const bUv: number[] = [];
  const bIdx: number[] = [];
  for (let j = 0; j <= rings; j++) {
    const phi = (j / rings) * (Math.PI / 2);
    const cosP = Math.cos(phi);
    const sinP = Math.sin(phi);
    for (let a = 0; a <= seg; a++) {
      const ang = (a / seg) * Math.PI * 2;
      const x = Math.cos(ang) * cosP * domeRadius;
      const y = sinP * domeHeight;
      const z = Math.sin(ang) * cosP * domeRadius;
      const n = norm3(x / Math.max(1e-5, domeRadius), (y + 1e-5) / Math.max(1e-5, domeHeight), z / Math.max(1e-5, domeRadius));
      bPos.push(x, y, z);
      bNrm.push(n[0], n[1], n[2]);
      bUv.push(a / seg, j / rings);
    }
  }
  const stride = seg + 1;
  for (let j = 0; j < rings; j++) {
    for (let a = 0; a < seg; a++) {
      const A = j * stride + a;
      const B = (j + 1) * stride + a;
      const C = (j + 1) * stride + a + 1;
      const D = j * stride + a + 1;
      bIdx.push(A, B, C, A, C, D);
    }
  }

  // Alpha blade cards.
  const leafPos: number[] = [];
  const leafNrm: number[] = [];
  const leafUv: number[] = [];
  for (let i = 0; i < blades; i++) {
    const yaw = rng() * Math.PI * 2;
    const lean = Math.min(1.25, 0.12 + bend * 0.75 + rng() * 0.25);
    const dir = [Math.sin(yaw), 0, Math.cos(yaw)];
    const side = [Math.cos(yaw), 0, -Math.sin(yaw)];
    const radial = spread * 0.42 * rng();
    const base = [dir[0] * radial, 0, dir[2] * radial];
    const h = height * (0.6 + 0.4 * rng());
    const w = width * (0.75 + 0.5 * rng());
    const tipW = w * (0.55 + 0.25 * rng());
    const tip = [
      base[0] + dir[0] * Math.sin(lean) * h,
      base[1] + Math.cos(lean) * h,
      base[2] + dir[2] * Math.sin(lean) * h,
    ];
    const span = [tip[0] - base[0], tip[1] - base[1], tip[2] - base[2]];
    const n = norm3(...cross3(side, span));
    const corner = (px: number, py: number, pz: number, u: number, v: number): void => {
      leafPos.push(px, py, pz);
      leafNrm.push(n[0], n[1], n[2]);
      leafUv.push(u, v);
    };
    // top-left, bottom-left, bottom-right, top-right
    corner(tip[0] - side[0] * tipW * 0.5, tip[1], tip[2] - side[2] * tipW * 0.5, 0, 0);
    corner(base[0] - side[0] * w * 0.5, base[1], base[2] - side[2] * w * 0.5, 0, 1);
    corner(base[0] + side[0] * w * 0.5, base[1], base[2] + side[2] * w * 0.5, 1, 1);
    corner(tip[0] + side[0] * tipW * 0.5, tip[1], tip[2] + side[2] * tipW * 0.5, 1, 0);
  }

  return {
    bark: {
      pos: new Float32Array(bPos),
      nrm: new Float32Array(bNrm),
      uv: new Float32Array(bUv),
      idx: new Uint32Array(bIdx),
    },
    leafPos: new Float32Array(leafPos),
    leafNrm: new Float32Array(leafNrm),
    leafUv: new Float32Array(leafUv),
  };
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

function getGrassGeometry(params: GrassParams, textureSize: number): GrassGeometryEntry {
  const key = cacheKey(params, textureSize);
  const cached = geometryCache.get(key);
  if (cached) {
    geometryCache.delete(key);
    geometryCache.set(key, cached);
    return cached;
  }
  const source = buildGrassSource(params);
  const baseBark = grainTextureBase(textureSize, params.seed, 0.8, 0.24);
  const baseLeaf = bladeTextureBase(textureSize);
  const dag = buildNaniteDag({
    id: 'grass',
    bark: source.bark,
    leaves: { pos: source.leafPos, nrm: source.leafNrm, uv: source.leafUv, vpl: 4 },
    leafMask: maskOf(baseLeaf, textureSize, Math.min(64, textureSize)),
  });
  const { bounds, height } = computeBounds(dag);
  const entry: GrassGeometryEntry = {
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
    baseBark,
    baseLeaf,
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

/** Resolves full grass parameters from partial overrides, clamping to the spec ranges. */
export function resolveGrassParams(overrides?: Partial<GrassParams>): GrassParams {
  return resolveParamValues<GrassParams>(GRASS_PARAM_SPECS, overrides);
}

/** Builds the grass component for one parameter variant (geometry cached, colors only re-tint textures). */
export function buildGrassComponent(params?: Partial<GrassParams>, options?: ComponentBuildOptions): ComponentBuildResult {
  const resolved = resolveGrassParams(params);
  const textureSize = validateComponentTextureSize(options?.textureSize ?? DEFAULT_COMPONENT_TEXTURE_SIZE);
  const geometry = getGrassGeometry(resolved, textureSize);
  return {
    dag: geometry.dag,
    barkTexture: tintBasePixels(geometry.baseBark, resolved.color),
    leafTexture: tintBasePixels(geometry.baseLeaf, resolved.leafColor),
    textureSize: geometry.textureSize,
    height: geometry.height,
    bounds: {
      min: [geometry.bounds.min[0], geometry.bounds.min[1], geometry.bounds.min[2]],
      max: [geometry.bounds.max[0], geometry.bounds.max[1], geometry.bounds.max[2]],
    },
    stats: { ...geometry.stats },
  };
}

/** The built-in procedural grass component template. */
export const grassComponent: ComponentTemplate<GrassParams> = {
  id: 'grass',
  version: 1,
  name: '草',
  category: '植被',
  description: '程序化草丛：低矮根部土丛 + 倾斜弯曲的 alpha 草叶卡片（双面叶片管线 + 覆盖率掩码）。',
  params: GRASS_PARAM_SPECS,
  defaults: GRASS_DEFAULT_PARAMS,
  build: (params, options) => buildGrassComponent(params, options),
};
