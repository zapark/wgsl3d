// Bush component template: several curved woody stems (bark tubes) under an ellipsoid crown of alpha leaf cards.
import { maskOf } from '../core/nanite/alpha';
import { buildNaniteDag } from '../core/nanite/build';
import type { NaniteBounds, NaniteDag } from '../core/nanite/types';
import { resolveParamValues, validateComponentTextureSize } from './params';
import {
  addTube,
  clamp,
  componentRng,
  cross3,
  grainTextureBase,
  leafCardTextureBase,
  norm3,
  tintBasePixels,
  type TubeBuilder,
  type TubePoint,
} from './procedural';
import {
  DEFAULT_COMPONENT_TEXTURE_SIZE,
  type ComponentBuildOptions,
  type ComponentBuildResult,
  type ComponentBuildStats,
  type ComponentTemplate,
  type ParamSpec,
} from './types';

export interface BushParams {
  seed: number;
  color: string;
  leafColor: string;
  stems: number;
  height: number;
  spread: number;
  leafCount: number;
  leafSize: number;
}

export const BUSH_DEFAULT_PARAMS: BushParams = {
  seed: 11,
  color: '#7a6248',
  leafColor: '#5d9c3a',
  stems: 5,
  height: 1.6,
  spread: 0.8,
  leafCount: 72,
  leafSize: 0.26,
};

export const BUSH_PARAM_SPECS: readonly ParamSpec[] = [
  { kind: 'seed', key: 'seed', label: '随机种子', description: '枝干走向与叶片分布的随机种子。', default: BUSH_DEFAULT_PARAMS.seed },
  { kind: 'color', key: 'color', label: '枝干颜色', description: '枝干树皮的基础颜色。', default: BUSH_DEFAULT_PARAMS.color },
  { kind: 'color', key: 'leafColor', label: '叶片颜色', description: '叶片卡片的着色颜色。', default: BUSH_DEFAULT_PARAMS.leafColor },
  {
    kind: 'integer',
    key: 'stems',
    label: '枝干数量',
    description: '从根部伸出的弯曲枝干数。',
    min: 3,
    max: 9,
    default: BUSH_DEFAULT_PARAMS.stems,
  },
  {
    kind: 'number',
    key: 'height',
    label: '高度',
    description: '树冠顶部高度（米）。',
    min: 0.8,
    max: 3,
    step: 0.05,
    default: BUSH_DEFAULT_PARAMS.height,
    unit: 'm',
  },
  {
    kind: 'number',
    key: 'spread',
    label: '冠幅',
    description: '树冠水平半径（米）。',
    min: 0.3,
    max: 1.6,
    step: 0.05,
    default: BUSH_DEFAULT_PARAMS.spread,
    unit: 'm',
  },
  {
    kind: 'integer',
    key: 'leafCount',
    label: '叶片数量',
    description: '树冠叶片卡片总数。',
    min: 16,
    max: 160,
    default: BUSH_DEFAULT_PARAMS.leafCount,
  },
  {
    kind: 'number',
    key: 'leafSize',
    label: '叶片尺寸',
    description: '单片叶片卡片边长（米）。',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    default: BUSH_DEFAULT_PARAMS.leafSize,
    unit: 'm',
  },
];

const MAX_CACHE_ENTRIES = 48;

interface BushGeometryEntry {
  dag: NaniteDag;
  bounds: NaniteBounds;
  height: number;
  stats: ComponentBuildStats;
  baseBark: Uint8Array;
  baseLeaf: Uint8Array;
  textureSize: number;
}

const geometryCache = new Map<string, BushGeometryEntry>();

function cacheKey(params: BushParams, textureSize: number): string {
  return `${textureSize}:${params.seed}:${params.stems}:${params.height}:${params.spread}:${params.leafCount}:${params.leafSize}`;
}

/** Clears the internal bush geometry cache (mainly for tests / memory pressure). */
export function clearBushGeometryCache(): void {
  geometryCache.clear();
}

interface BushSource {
  bark: { pos: Float32Array; nrm: Float32Array; uv: Float32Array; idx: Uint32Array };
  leafPos: Float32Array;
  leafNrm: Float32Array;
  leafUv: Float32Array;
}

function buildBushSource(params: BushParams): BushSource {
  const rng = componentRng((params.seed * 7919 + 17) >>> 0);
  const stems = Math.round(clamp(params.stems, 3, 9));
  const height = params.height;
  const spread = params.spread;
  const leafCount = Math.round(clamp(params.leafCount, 16, 160));
  const leafSize = params.leafSize;

  const mb: TubeBuilder = { pos: [], nrm: [], uv: [], idx: [] };
  for (let s = 0; s < stems; s++) {
    const angle = (s / stems) * Math.PI * 2 + rng() * 0.7;
    const reach = spread * (0.28 + 0.55 * rng());
    const topHeight = height * (0.55 + 0.45 * rng());
    const baseRadius = 0.035 + 0.02 * rng();
    const tipRadius = 0.008;
    const sway = (rng() - 0.5) * 0.18;
    const path: TubePoint[] = [];
    const segs = 4;
    for (let j = 0; j <= segs; j++) {
      const t = j / segs;
      const out = reach * Math.pow(t, 1.35);
      const lateral = sway * Math.sin(t * Math.PI);
      path.push({
        p: [
          Math.cos(angle) * out - Math.sin(angle) * lateral,
          topHeight * t,
          Math.sin(angle) * out + Math.cos(angle) * lateral,
        ],
        r: baseRadius + (tipRadius - baseRadius) * t,
        v: t,
      });
    }
    addTube(mb, path, 5, 1);
  }

  // Crown of alpha leaf cards.
  const crownCenter: [number, number, number] = [0, height * 0.68, 0];
  const crownRx = spread * 1.12 + leafSize * 0.4;
  const crownRy = height * 0.34 + leafSize * 0.3;
  const leafPos: number[] = [];
  const leafNrm: number[] = [];
  const leafUv: number[] = [];
  const pushCard = (center: [number, number, number], size: number, outward: [number, number, number]): void => {
    let n = norm3(outward[0] * 0.75 + 0.12, Math.abs(outward[1]) * 0.35 + 0.4, outward[2] * 0.75 + 0.1);
    if (Math.abs(n[1]) > 0.82) n = norm3(n[0] + 0.25, Math.sign(n[1] || 1) * 0.55, n[2] + 0.25);
    const refUp: [number, number, number] = Math.abs(n[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0];
    const right = norm3(...cross3(refUp, n));
    const up = norm3(...cross3(n, right));
    const roll = rng() * Math.PI * 2;
    const cr = Math.cos(roll);
    const sr = Math.sin(roll);
    const right2: [number, number, number] = [
      right[0] * cr + up[0] * sr,
      right[1] * cr + up[1] * sr,
      right[2] * cr + up[2] * sr,
    ];
    const up2: [number, number, number] = [
      -right[0] * sr + up[0] * cr,
      -right[1] * sr + up[1] * cr,
      -right[2] * sr + up[2] * cr,
    ];
    const h = size * 0.5;
    const corner = (sx: number, sy: number, u: number, v: number): void => {
      leafPos.push(
        center[0] + right2[0] * h * sx + up2[0] * h * sy,
        center[1] + right2[1] * h * sx + up2[1] * h * sy,
        center[2] + right2[2] * h * sx + up2[2] * h * sy,
      );
      leafNrm.push(n[0], n[1], n[2]);
      leafUv.push(u, v);
    };
    // top-left, bottom-left, bottom-right, top-right
    corner(-1, 1, 0, 0);
    corner(-1, -1, 0, 1);
    corner(1, -1, 1, 1);
    corner(1, 1, 1, 0);
  };
  for (let i = 0; i < leafCount; i++) {
    const dir = norm3(rng() * 2 - 1, rng() * 1.5 - 0.35, rng() * 2 - 1);
    const shell = 0.55 + 0.45 * Math.cbrt(rng());
    const center: [number, number, number] = [
      crownCenter[0] + dir[0] * crownRx * shell,
      crownCenter[1] + dir[1] * crownRy * shell,
      crownCenter[2] + dir[2] * crownRx * shell,
    ];
    const size = leafSize * (0.8 + 0.4 * rng());
    pushCard(center, size, dir);
  }

  return {
    bark: {
      pos: new Float32Array(mb.pos),
      nrm: new Float32Array(mb.nrm),
      uv: new Float32Array(mb.uv),
      idx: new Uint32Array(mb.idx),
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

function getBushGeometry(params: BushParams, textureSize: number): BushGeometryEntry {
  const key = cacheKey(params, textureSize);
  const cached = geometryCache.get(key);
  if (cached) {
    geometryCache.delete(key);
    geometryCache.set(key, cached);
    return cached;
  }
  const source = buildBushSource(params);
  const baseBark = grainTextureBase(textureSize, params.seed, 0.86, 0.22);
  const baseLeaf = leafCardTextureBase(textureSize, 0.36, 0.65);
  const dag = buildNaniteDag({
    id: 'bush',
    bark: source.bark,
    leaves: { pos: source.leafPos, nrm: source.leafNrm, uv: source.leafUv, vpl: 4 },
    leafMask: maskOf(baseLeaf, textureSize, Math.min(64, textureSize)),
  });
  const { bounds, height } = computeBounds(dag);
  const entry: BushGeometryEntry = {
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

/** Resolves full bush parameters from partial overrides, clamping to the spec ranges. */
export function resolveBushParams(overrides?: Partial<BushParams>): BushParams {
  return resolveParamValues<BushParams>(BUSH_PARAM_SPECS, overrides);
}

/** Builds the bush component for one parameter variant (geometry cached, colors only re-tint textures). */
export function buildBushComponent(params?: Partial<BushParams>, options?: ComponentBuildOptions): ComponentBuildResult {
  const resolved = resolveBushParams(params);
  const textureSize = validateComponentTextureSize(options?.textureSize ?? DEFAULT_COMPONENT_TEXTURE_SIZE);
  const geometry = getBushGeometry(resolved, textureSize);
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

/** The built-in procedural bush component template. */
export const bushComponent: ComponentTemplate<BushParams> = {
  id: 'bush',
  version: 1,
  name: '灌木',
  category: '植被',
  description: '程序化灌木：弯曲管状枝干 + 椭球树冠 alpha 叶片卡片，生成树皮 / 叶片 Nanite DAG 与程序化贴图。',
  params: BUSH_PARAM_SPECS,
  defaults: BUSH_DEFAULT_PARAMS,
  build: (params, options) => buildBushComponent(params, options),
};
