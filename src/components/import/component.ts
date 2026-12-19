// Imported mesh -> component template / build result / .wgnm model. Solid surfaces are tinted by `color`,
// leaf cards by `leafColor`; geometry and DAGs are cached per texture size inside each template closure.
import { maskOf } from '../../core/nanite/alpha';
import { buildCoarseDagFromNanite, buildNaniteDag } from '../../core/nanite/build';
import { encodeNaniteModel } from '../../core/nanite/model';
import type { NaniteBounds, NaniteDag, NaniteLeafMask } from '../../core/nanite/types';
import { colorHexToRgb, normalizeColorHex, resolveParamValues, validateComponentTextureSize } from '../params';
import { fbm3, valueNoise3 } from '../procedural';
import {
  DEFAULT_COMPONENT_TEXTURE_SIZE,
  type ComponentBuildOptions,
  type ComponentBuildResult,
  type ComponentBuildStats,
  type ComponentTemplate,
  type ParamSpec,
} from '../types';
import type { ImportedMesh } from './mesh';

export interface ImportedComponentParams {
  color: string;
  leafColor: string;
}

export const IMPORTED_DEFAULT_COLOR = '#b3a891';
export const IMPORTED_DEFAULT_LEAF_COLOR = '#6fa33a';

/** Parameter schema for an imported component, with color defaults derived from the source mesh. */
export function importedParamSpecs(defaults: ImportedComponentParams): ParamSpec[] {
  return [
    {
      kind: 'color',
      key: 'color',
      label: '主色',
      description: '固体表面的着色颜色（烘焙为程序化基础贴图纹理）。',
      default: defaults.color,
    },
    {
      kind: 'color',
      key: 'leafColor',
      label: '叶片染色',
      description: 'alpha 叶片卡片的着色颜色（源模型无叶片时忽略）。',
      default: defaults.leafColor,
    },
  ];
}

/** Default param specs matching `IMPORTED_DEFAULT_COLOR` / `IMPORTED_DEFAULT_LEAF_COLOR`. */
export const IMPORTED_COMPONENT_PARAM_SPECS: readonly ParamSpec[] = importedParamSpecs({
  color: IMPORTED_DEFAULT_COLOR,
  leafColor: IMPORTED_DEFAULT_LEAF_COLOR,
});

function shadeTexture(base: Uint8Array, colorHex: string): Uint8Array {
  const [r, g, b] = colorHexToRgb(colorHex);
  const out = new Uint8Array(base.length);
  for (let i = 0; i < base.length; i += 4) {
    out[i] = Math.min(255, Math.round(base[i] * r));
    out[i + 1] = Math.min(255, Math.round(base[i + 1] * g));
    out[i + 2] = Math.min(255, Math.round(base[i + 2] * b));
    out[i + 3] = base[i + 3];
  }
  return out;
}

/** Grayscale grain base for the solid texture; multiplied by the resolved color per build. */
function solidPatternBase(size: number): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const grain = fbm3(u * 6, v * 6, 3.1, 3);
      const speck = valueNoise3(u * 23, v * 23, 7.7);
      const shade = 0.74 + 0.24 * grain + 0.1 * (speck - 0.5);
      const g = Math.max(0, Math.min(255, Math.round(shade * 255)));
      const o = (y * size + x) * 4;
      px[o] = g;
      px[o + 1] = g;
      px[o + 2] = g;
      px[o + 3] = 255;
    }
  }
  return px;
}

/** Grayscale oval leaf card (rows from the top); RGB is shading, alpha is the coverage silhouette. */
function leafCardBase(size: number): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const halfW = 0.38 * Math.pow(Math.max(0, Math.sin(Math.PI * v)), 0.7);
      const dx = Math.abs(u - 0.5);
      const alpha =
        Math.max(0, Math.min(1, (halfW - dx) / 0.04 + 0.5)) *
        Math.max(0, Math.min(1, (v - 0.02) / 0.03)) *
        Math.max(0, Math.min(1, (0.98 - v) / 0.03));
      const vein = Math.exp(-Math.pow((u - 0.5) / 0.035, 2));
      const shade = 0.82 + 0.22 * (0.5 - Math.min(0.5, dx)) * 2 + 0.1 * (1 - v) - 0.08 * vein;
      const g = Math.max(0, Math.min(255, Math.round(shade * 255)));
      const o = (y * size + x) * 4;
      px[o] = g;
      px[o + 1] = g;
      px[o + 2] = g;
      px[o + 3] = Math.round(Math.max(0, Math.min(1, alpha)) * 255);
    }
  }
  return px;
}

interface ImportedGeometryEntry {
  dag: NaniteDag;
  bounds: NaniteBounds;
  height: number;
  stats: ComponentBuildStats;
  baseBark: Uint8Array;
  baseLeaf: Uint8Array;
  hasLeaves: boolean;
  textureSize: number;
}

function cloneBounds(bounds: NaniteBounds): NaniteBounds {
  return {
    min: [bounds.min[0], bounds.min[1], bounds.min[2]],
    max: [bounds.max[0], bounds.max[1], bounds.max[2]],
  };
}

function buildGeometryEntry(source: ImportedMesh, textureSize: number): ImportedGeometryEntry {
  const baseBark = solidPatternBase(textureSize);
  const baseLeaf = leafCardBase(textureSize);
  const hasLeaves = source.leaves !== null;
  let leafMask: NaniteLeafMask | null = null;
  if (source.leaves) {
    leafMask = maskOf(baseLeaf, textureSize, Math.min(64, textureSize));
  }
  const dag = buildNaniteDag({
    id: 'imported',
    bark: source.bark,
    leaves: source.leaves,
    leafMask,
  });
  return {
    dag,
    bounds: cloneBounds(source.bounds),
    height: source.bounds.max[1],
    stats: {
      barkTris: dag.stats.barkTris,
      leafTris: dag.stats.leafTris,
      barkClusters: dag.stats.barkClusters,
      leafClusters: dag.stats.leafClusters,
      levels: Math.max(dag.stats.barkLevels, dag.stats.leafLevels),
    },
    baseBark,
    baseLeaf,
    hasLeaves,
    textureSize,
  };
}

function resultFromEntry(entry: ImportedGeometryEntry, color: string, leafColor: string): ComponentBuildResult {
  return {
    dag: entry.dag,
    barkTexture: shadeTexture(entry.baseBark, color),
    leafTexture: entry.hasLeaves ? shadeTexture(entry.baseLeaf, leafColor) : entry.baseLeaf.slice(),
    textureSize: entry.textureSize,
    height: entry.height,
    bounds: cloneBounds(entry.bounds),
    stats: { ...entry.stats },
  };
}

function defaultColors(source: ImportedMesh, color?: string, leafColor?: string): ImportedComponentParams {
  const resolvedColor = normalizeColorHex(color ?? source.color ?? IMPORTED_DEFAULT_COLOR);
  if (!resolvedColor) {
    throw new Error(
      `[wgsl-engine] Imported component color "${String(color ?? source.color)}" is not a valid hex color.`,
    );
  }
  const resolvedLeaf = normalizeColorHex(leafColor ?? IMPORTED_DEFAULT_LEAF_COLOR);
  if (!resolvedLeaf) {
    throw new Error(`[wgsl-engine] Imported component leafColor "${String(leafColor)}" is not a valid hex color.`);
  }
  return { color: resolvedColor, leafColor: resolvedLeaf };
}

/** Builds one imported component result (fresh DAG, no template cache). */
export function buildImportedComponent(
  source: ImportedMesh,
  params?: Partial<ImportedComponentParams>,
  options?: ComponentBuildOptions & { color?: string; leafColor?: string },
): ComponentBuildResult {
  const defaults = defaultColors(source, options?.color, options?.leafColor);
  const specs = importedParamSpecs(defaults);
  const resolved = resolveParamValues<ImportedComponentParams>(specs, params);
  const textureSize = validateComponentTextureSize(options?.textureSize ?? DEFAULT_COMPONENT_TEXTURE_SIZE);
  return resultFromEntry(buildGeometryEntry(source, textureSize), resolved.color, resolved.leafColor);
}

export interface ImportedComponentOptions {
  /** Stable template id, e.g. `crystal`. */
  id: string;
  name?: string;
  category?: string;
  description?: string;
  version?: number;
  source: ImportedMesh;
  /** Default solid color; falls back to `source.color` and then `IMPORTED_DEFAULT_COLOR`. */
  color?: string;
  /** Default leaf card tint; falls back to `IMPORTED_DEFAULT_LEAF_COLOR`. */
  leafColor?: string;
}

/**
 * Creates a synchronous component template backed by an imported mesh. The DAG and base textures are built
 * once per texture size and reused across color variants, so parameter edits only re-tint the textures.
 */
export function createImportedComponentTemplate(
  options: ImportedComponentOptions,
): ComponentTemplate<ImportedComponentParams> {
  if (typeof options.id !== 'string' || options.id.trim() === '') {
    throw new Error('[wgsl-engine] Imported component template requires a non-empty string id.');
  }
  const defaults = defaultColors(options.source, options.color, options.leafColor);
  const specs = importedParamSpecs(defaults);
  const cache = new Map<number, ImportedGeometryEntry>();
  const build = (params?: Partial<ImportedComponentParams>, buildOptions?: ComponentBuildOptions): ComponentBuildResult => {
    const resolved = resolveParamValues<ImportedComponentParams>(specs, params);
    const textureSize = validateComponentTextureSize(buildOptions?.textureSize ?? DEFAULT_COMPONENT_TEXTURE_SIZE);
    let entry = cache.get(textureSize);
    if (!entry) {
      entry = buildGeometryEntry(options.source, textureSize);
      cache.set(textureSize, entry);
      while (cache.size > 8) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
    }
    return resultFromEntry(entry, resolved.color, resolved.leafColor);
  };
  return {
    id: options.id,
    version: options.version ?? 1,
    name: options.name ?? options.source.name ?? options.id,
    category: options.category ?? '导入',
    description:
      options.description ?? '由外部 OBJ / glTF 模型转换的导入组件（固体树皮 + alpha 叶片卡片）。',
    params: specs,
    defaults,
    build: (params, buildOptions) => build(params, buildOptions),
  };
}

export interface ImportedModelOptions extends ComponentBuildOptions {
  name?: string;
  color?: string;
  leafColor?: string;
}

export interface ImportedModelResult {
  bytes: Uint8Array;
  result: ComponentBuildResult;
  coarseTris: number;
  coarseClusters: number;
  modelBytes: number;
  ms: number;
}

/** Builds a `.wgnm` model (coarse copy of the root bark + full DAG) for an imported mesh. */
export function buildImportedModel(
  source: ImportedMesh,
  params?: Partial<ImportedComponentParams>,
  options: ImportedModelOptions = {},
): ImportedModelResult {
  const t0 = performance.now();
  const defaults = defaultColors(source, options.color, options.leafColor);
  const specs = importedParamSpecs(defaults);
  const resolved = resolveParamValues<ImportedComponentParams>(specs, params);
  const textureSize = validateComponentTextureSize(options.textureSize ?? DEFAULT_COMPONENT_TEXTURE_SIZE);
  const entry = buildGeometryEntry(source, textureSize);
  const result = resultFromEntry(entry, resolved.color, resolved.leafColor);
  const name = options.name ?? source.name ?? 'imported model';
  const coarse = buildCoarseDagFromNanite(entry.dag, undefined, `${name}:coarse`);
  const bytes = encodeNaniteModel(entry.dag, coarse, { name, bounds: entry.bounds });
  return {
    bytes,
    result,
    coarseTris: coarse.stats.barkTris,
    coarseClusters: coarse.stats.barkClusters,
    modelBytes: bytes.byteLength,
    ms: Math.round(performance.now() - t0),
  };
}
