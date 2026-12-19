// Deterministic terrain snapping and seeded scattering for component instances.
import type { ComponentLibrary } from './library';
import type { ComponentPlacement } from './types';
import type { ComponentInstance, ComponentParams } from './types';

/** Anything that can report world-space terrain height, e.g. `Terrain`. */
export interface TerrainSurface {
  getWorldHeightAt(x: number, z: number): number;
}

/** Terrain height lookup: a `Terrain`-like surface or a plain `(x, z) => y` callback. */
export type TerrainHeightSource = TerrainSurface | ((x: number, z: number) => number);

function assertFinite(value: number, label: string): number {
  if (!Number.isFinite(value)) {
    throw new Error(`[wgsl-engine] ${label} must be a finite number, got ${String(value)}.`);
  }
  return value;
}

/** Samples terrain height at a world X/Z position. */
export function sampleTerrainHeight(source: TerrainHeightSource, x: number, z: number): number {
  assertFinite(x, 'Terrain sample x');
  assertFinite(z, 'Terrain sample z');
  let height: number;
  if (typeof source === 'function') {
    height = source(x, z);
  } else if (source && typeof source.getWorldHeightAt === 'function') {
    height = source.getWorldHeightAt(x, z);
  } else {
    throw new Error('[wgsl-engine] Terrain height source must be a function or expose getWorldHeightAt(x, z).');
  }
  if (!Number.isFinite(height)) {
    throw new Error(`[wgsl-engine] Terrain height at (${x}, ${z}) must be finite, got ${String(height)}.`);
  }
  return height;
}

/** Returns a copy of `position` snapped to the terrain height plus `yOffset`. */
export function snapPositionToTerrain(
  position: readonly [number, number, number],
  terrain: TerrainHeightSource,
  yOffset = 0,
): [number, number, number] {
  assertFinite(position[0], 'snapPositionToTerrain x');
  assertFinite(position[2], 'snapPositionToTerrain z');
  assertFinite(yOffset, 'snapPositionToTerrain yOffset');
  return [position[0], sampleTerrainHeight(terrain, position[0], position[2]) + yOffset, position[2]];
}

/** Returns a copy of a component instance whose Y coordinate is snapped to the terrain. */
export function snapInstanceToTerrain<P extends object = ComponentParams>(
  instance: ComponentInstance<P>,
  terrain: TerrainHeightSource,
  yOffset = 0,
): ComponentInstance<P> {
  return {
    ...instance,
    position: snapPositionToTerrain(instance.position, terrain, yOffset),
  };
}

export interface ScatterPlacementsOptions {
  /** Number of placements to generate. */
  count: number;
  /** Outer scatter radius in world units around `center`. */
  radius: number;
  /** Inner radius left empty for ring-shaped scatter. Defaults to 0. */
  innerRadius?: number;
  /** Center X/Z in world units. Defaults to `[0, 0]`. */
  center?: readonly [number, number];
  /** Seed for the deterministic random sequence. Defaults to 1. */
  seed?: number;
  /** Minimum X/Z distance between accepted candidates. 0 disables rejection. */
  minSpacing?: number;
  /** Uniform scale or `[min, max]` range. Defaults to 1. */
  scale?: number | readonly [number, number];
  /** Yaw range in radians (`[min, max]`). Defaults to `[0, 2π]`. */
  yaw?: readonly [number, number];
  /** Base RGB tint multiplier. Defaults to white. */
  tint?: readonly [number, number, number];
  /** Per-channel fractional tint variation around `tint` (e.g. 0.15 → ±15%). Defaults to 0. */
  tintJitter?: number;
  /** Optional terrain source used to set placement Y. */
  terrain?: TerrainHeightSource;
  /** Added to the sampled terrain height (ignored without `terrain`). Defaults to 0. */
  yOffset?: number;
  /** Number of parameter variants cycled across placements (`0..variantCount-1`). Defaults to 1. */
  variantCount?: number;
  /** Rejection-sampling attempts per placement before failing. Defaults to 64. */
  maxAttempts?: number;
}

export interface ScatterPlacement {
  position: [number, number, number];
  /** Rotation around +Y in radians. */
  rotationY: number;
  scale: number;
  /** Jittered RGB multiplier; omitted when `tintJitter` is 0 and no `tint` was supplied. */
  tint?: [number, number, number];
  /** Variant slot (`index % variantCount`) for `scatterComponentInstances`. */
  variant: number;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function readRange(value: unknown, label: string, minimum: number, fallback: readonly [number, number]): [number, number] {
  if (value === undefined) return [fallback[0], fallback[1]];
  if (!Array.isArray(value) || value.length !== 2) {
    throw new Error(`[wgsl-engine] ${label} must be a [min, max] pair.`);
  }
  const min = assertFinite(Number(value[0]), `${label}[0]`);
  const max = assertFinite(Number(value[1]), `${label}[1]`);
  if (min < minimum || min > max) {
    throw new Error(`[wgsl-engine] ${label} must satisfy ${minimum} <= min <= max, got [${min}, ${max}].`);
  }
  return [min, max];
}

/**
 * Generates deterministic placements inside a circle (or ring) around `center`.
 * A seeded PRNG drives every draw; optional rejection sampling enforces a
 * minimum X/Z spacing, and placements can snap to a terrain height source.
 */
export function scatterPlacements(options: ScatterPlacementsOptions): ScatterPlacement[] {
  const count = options.count;
  if (!Number.isInteger(count) || count < 0) {
    throw new Error(`[wgsl-engine] scatter count must be a non-negative integer, got ${String(count)}.`);
  }
  const radius = assertFinite(options.radius, 'scatter radius');
  if (radius <= 0) {
    throw new Error(`[wgsl-engine] scatter radius must be positive, got ${radius}.`);
  }
  const innerRadius = options.innerRadius ?? 0;
  assertFinite(innerRadius, 'scatter innerRadius');
  if (innerRadius < 0 || innerRadius > radius) {
    throw new Error(
      `[wgsl-engine] scatter innerRadius must be in 0..radius (${radius}), got ${innerRadius}.`,
    );
  }
  const centerX = options.center ? assertFinite(options.center[0], 'scatter center[0]') : 0;
  const centerZ = options.center ? assertFinite(options.center[1], 'scatter center[1]') : 0;
  const seed = options.seed ?? 1;
  assertFinite(seed, 'scatter seed');
  const minSpacing = options.minSpacing ?? 0;
  assertFinite(minSpacing, 'scatter minSpacing');
  if (minSpacing < 0) {
    throw new Error(`[wgsl-engine] scatter minSpacing must be non-negative, got ${minSpacing}.`);
  }
  let scaleMin: number;
  let scaleMax: number;
  if (typeof options.scale === 'number') {
    scaleMin = assertFinite(options.scale, 'scatter scale');
    scaleMax = scaleMin;
  } else {
    const range = readRange(options.scale, 'scatter scale', 0, [1, 1]);
    scaleMin = range[0];
    scaleMax = range[1];
  }
  if (scaleMin <= 0) {
    throw new Error(`[wgsl-engine] scatter scale must be positive, got [${scaleMin}, ${scaleMax}].`);
  }
  const yawRange = readRange(options.yaw, 'scatter yaw', -Infinity, [0, Math.PI * 2]);
  const tintJitter = options.tintJitter ?? 0;
  assertFinite(tintJitter, 'scatter tintJitter');
  if (tintJitter < 0) {
    throw new Error(`[wgsl-engine] scatter tintJitter must be non-negative, got ${tintJitter}.`);
  }
  const baseTint: [number, number, number] = options.tint
    ? [
        assertFinite(options.tint[0], 'scatter tint[0]'),
        assertFinite(options.tint[1], 'scatter tint[1]'),
        assertFinite(options.tint[2], 'scatter tint[2]'),
      ]
    : [1, 1, 1];
  const hasTint = options.tint !== undefined || tintJitter > 0;
  const yOffset = options.yOffset ?? 0;
  assertFinite(yOffset, 'scatter yOffset');
  const variantCount = options.variantCount ?? 1;
  if (!Number.isInteger(variantCount) || variantCount < 1) {
    throw new Error(`[wgsl-engine] scatter variantCount must be a positive integer, got ${String(variantCount)}.`);
  }
  const maxAttempts = options.maxAttempts ?? 64;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error(`[wgsl-engine] scatter maxAttempts must be a positive integer, got ${String(maxAttempts)}.`);
  }
  const terrain = options.terrain;

  const rng = mulberry32(seed);
  const radiusMinSq = innerRadius * innerRadius;
  const radiusMaxSq = radius * radius;
  const spacingSq = minSpacing * minSpacing;
  const placements: ScatterPlacement[] = [];
  for (let i = 0; i < count; i++) {
    let x = centerX;
    let z = centerZ;
    let accepted = false;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const angle = rng() * Math.PI * 2;
      const r = Math.sqrt(radiusMinSq + (radiusMaxSq - radiusMinSq) * rng());
      x = centerX + Math.cos(angle) * r;
      z = centerZ + Math.sin(angle) * r;
      accepted = true;
      if (spacingSq > 0) {
        for (let j = 0; j < placements.length; j++) {
          const dx = placements[j].position[0] - x;
          const dz = placements[j].position[2] - z;
          if (dx * dx + dz * dz < spacingSq) {
            accepted = false;
            break;
          }
        }
      }
      if (accepted) break;
    }
    if (!accepted) {
      throw new Error(
        `[wgsl-engine] scatter could not place ${count} items with minSpacing ${minSpacing} in radius ${radius} ` +
          `after ${maxAttempts} attempts per item (placed ${placements.length}).`,
      );
    }
    const y = terrain ? sampleTerrainHeight(terrain, x, z) + yOffset : 0;
    const scale = scaleMin + (scaleMax - scaleMin) * rng();
    const rotationY = yawRange[0] + (yawRange[1] - yawRange[0]) * rng();
    const placement: ScatterPlacement = {
      position: [x, y, z],
      rotationY,
      scale,
      variant: i % variantCount,
    };
    if (hasTint) {
      placement.tint = [
        baseTint[0] * (1 + (rng() * 2 - 1) * tintJitter),
        baseTint[1] * (1 + (rng() * 2 - 1) * tintJitter),
        baseTint[2] * (1 + (rng() * 2 - 1) * tintJitter),
      ];
    }
    placements.push(placement);
  }
  return placements;
}

export interface ScatterComponentInstancesOptions<P extends object = ComponentParams>
  extends ScatterPlacementsOptions {
  templateId: string;
  /** Shared parameter overrides applied to every scattered instance. */
  params?: Partial<P>;
  /** Per-variant parameter overrides cycled across placements; overrides `params` keys. */
  paramsVariants?: readonly (Partial<P> | undefined)[];
  /** Prefix for generated ids (`${idPrefix}-${i+1}`). Defaults to `${templateId}-scatter`. */
  idPrefix?: string;
  /** Prefix for generated display names (`${namePrefix} ${i+1}`). Defaults to template display name. */
  namePrefix?: string;
  /** Tags attached to every generated instance. */
  tags?: readonly string[];
}

/**
 * Convenience wrapper around `scatterPlacements` + `library.createInstance`:
 * cycles `paramsVariants` (or `templateId` default parameters) across
 * placements and returns ready-to-render component instances.
 */
export function scatterComponentInstances<P extends object = ComponentParams>(
  library: ComponentLibrary,
  options: ScatterComponentInstancesOptions<P>,
): ComponentInstance<P>[] {
  const template = library.get(options.templateId);
  if (!template) {
    throw new Error(`[wgsl-engine] Unknown component template '${options.templateId}'.`);
  }
  const variants = options.paramsVariants && options.paramsVariants.length > 0 ? options.paramsVariants : undefined;
  const variantCount = variants ? variants.length : (options.variantCount ?? 1);
  const placements = scatterPlacements({ ...options, variantCount });
  const idPrefix = options.idPrefix ?? `${options.templateId}-scatter`;
  const namePrefix = options.namePrefix ?? template.name;
  return placements.map((placement, i) => {
    const variantParams = variants ? variants[placement.variant % variants.length] : undefined;
    const params: Partial<P> = {
      ...(options.params ?? {}),
      ...(variantParams ?? {}),
    };
    const placementInput: ComponentPlacement<P> = {
      id: `${idPrefix}-${i + 1}`,
      name: `${namePrefix} ${i + 1}`,
      position: placement.position,
      rotationY: placement.rotationY,
      scale: placement.scale,
    };
    if (Object.keys(params).length > 0) placementInput.params = params;
    if (options.tags !== undefined) placementInput.tags = options.tags;
    if (placement.tint !== undefined) placementInput.tint = placement.tint;
    return library.createInstance<P>(options.templateId, placementInput);
  });
}
