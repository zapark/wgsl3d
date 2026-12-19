import { Geometry, type GeometryData } from '../buffer/Geometry';

const FLOATS_PER_VERTEX = 11;

/**
 * Optional vertex color callback for terrain geometry. Receives the scaled
 * height (world height units), the slope (`hypot(dh/dx, dh/dz)`), and the
 * local X/Z position of each grid vertex; returns RGB multiplied with the
 * material color (defaults to white when omitted).
 */
export type TerrainColorFn = (
  height: number,
  slope: number,
  x: number,
  z: number,
) => readonly [number, number, number];

export interface HeightfieldSource {
  /** Row-major height samples, `heights[z * columns + x]` (length `columns * rows`). */
  heights: ArrayLike<number>;
  /** Number of height samples along X (>= 2). */
  columns: number;
  /** Number of height samples along Z (>= 2). */
  rows: number;
  /** Total terrain extent along X in world units. */
  width: number;
  /** Total terrain extent along Z in world units. */
  depth: number;
  /** World height multiplier applied to the stored samples. Defaults to 1. */
  heightScale?: number;
}

export interface TerrainGeometryOptions extends HeightfieldSource {
  /** Inclusive sample range and cell step (defaults to the full heightfield at step 1). */
  startX?: number;
  startZ?: number;
  endX?: number;
  endZ?: number;
  step?: number;
  /** World-space depth of the border skirt used to hide cracks between LOD chunks. 0 disables it. */
  skirt?: number;
  /** Optional per-vertex color callback; vertices default to white. */
  colorAt?: TerrainColorFn;
  label?: string;
}

export interface ValidatedHeightfield {
  heights: ArrayLike<number>;
  columns: number;
  rows: number;
  width: number;
  depth: number;
  heightScale: number;
}

/** Validates heightfield dimensions, extents and sample values (shared by terrain builders). */
export function validateHeightfield(source: HeightfieldSource, context: string): ValidatedHeightfield {
  const { heights, columns, rows, width, depth } = source;
  const heightScale = source.heightScale ?? 1;
  if (!Number.isInteger(columns) || columns < 2) {
    throw new Error(`[wgsl-engine] ${context} columns must be an integer >= 2, got ${columns}.`);
  }
  if (!Number.isInteger(rows) || rows < 2) {
    throw new Error(`[wgsl-engine] ${context} rows must be an integer >= 2, got ${rows}.`);
  }
  if (heights.length !== columns * rows) {
    throw new Error(
      `[wgsl-engine] ${context} heights length must be columns * rows (${columns * rows}), got ${heights.length}.`,
    );
  }
  if (!Number.isFinite(width) || width <= 0) {
    throw new Error(`[wgsl-engine] ${context} width must be a positive finite number, got ${width}.`);
  }
  if (!Number.isFinite(depth) || depth <= 0) {
    throw new Error(`[wgsl-engine] ${context} depth must be a positive finite number, got ${depth}.`);
  }
  if (!Number.isFinite(heightScale)) {
    throw new Error(`[wgsl-engine] ${context} heightScale must be a finite number, got ${heightScale}.`);
  }
  for (let i = 0; i < heights.length; i++) {
    if (!Number.isFinite(heights[i])) {
      throw new Error(`[wgsl-engine] ${context} heights[${i}] must be a finite number, got ${heights[i]}.`);
    }
  }
  return { heights, columns, rows, width, depth, heightScale };
}

function requireIntegerInRange(name: string, value: number, min: number, max: number): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`[wgsl-engine] TerrainGeometry ${name} must be an integer in ${min}..${max}, got ${value}.`);
  }
}

/**
 * Builds interleaved vertex/index data from a regular heightmap grid: normals
 * come from central differences on the full heightfield, UVs span the full
 * terrain (0..1), and an optional border skirt extrudes the chunk perimeter
 * downward to hide cracks between neighboring chunks rendered at different
 * LOD levels. The topology only depends on the grid layout, not on height
 * values, so `Geometry.updateVertices()` can refresh edited terrain in place.
 */
export function createTerrainGeometryData(options: TerrainGeometryOptions): GeometryData {
  const source = validateHeightfield(options, 'TerrainGeometry');
  const { heights, columns, rows, width, depth, heightScale } = source;
  const startX = options.startX ?? 0;
  const startZ = options.startZ ?? 0;
  const endX = options.endX ?? columns - 1;
  const endZ = options.endZ ?? rows - 1;
  const step = options.step ?? 1;
  if (!Number.isInteger(step) || step < 1) {
    throw new Error(`[wgsl-engine] TerrainGeometry step must be a positive integer, got ${step}.`);
  }
  requireIntegerInRange('startX', startX, 0, columns - 2);
  requireIntegerInRange('startZ', startZ, 0, rows - 2);
  requireIntegerInRange('endX', endX, startX + 1, columns - 1);
  requireIntegerInRange('endZ', endZ, startZ + 1, rows - 1);
  if ((endX - startX) % step !== 0) {
    throw new Error(
      `[wgsl-engine] TerrainGeometry endX - startX (${endX - startX}) must be divisible by step (${step}).`,
    );
  }
  if ((endZ - startZ) % step !== 0) {
    throw new Error(
      `[wgsl-engine] TerrainGeometry endZ - startZ (${endZ - startZ}) must be divisible by step (${step}).`,
    );
  }
  const skirt = options.skirt ?? 0;
  if (!Number.isFinite(skirt) || skirt < 0) {
    throw new Error(`[wgsl-engine] TerrainGeometry skirt must be a non-negative finite number, got ${skirt}.`);
  }
  const colorAt = options.colorAt;

  const cellWidth = width / (columns - 1);
  const cellDepth = depth / (rows - 1);
  const heightAt = (ix: number, iz: number): number => heights[iz * columns + ix] * heightScale;
  const gridX = (endX - startX) / step + 1;
  const gridZ = (endZ - startZ) / step + 1;
  const gridCount = gridX * gridZ;

  // Perimeter grid indices in N -> E -> S -> W order (clockwise seen from above
  // with +X right and +Z toward the viewer), used to extrude the LOD skirt.
  const ring: number[] = [];
  if (skirt > 0) {
    for (let i = 0; i < gridX; i++) ring.push(i);
    for (let j = 1; j < gridZ; j++) ring.push(j * gridX + (gridX - 1));
    for (let i = gridX - 2; i >= 0; i--) ring.push((gridZ - 1) * gridX + i);
    for (let j = gridZ - 2; j >= 1; j--) ring.push(j * gridX);
  }
  const vertexCount = gridCount + ring.length;
  const vertices = new Float32Array(vertexCount * FLOATS_PER_VERTEX);

  for (let jz = 0; jz < gridZ; jz++) {
    const iz = startZ + jz * step;
    const z = -depth / 2 + iz * cellDepth;
    const v = iz / (rows - 1);
    for (let jx = 0; jx < gridX; jx++) {
      const ix = startX + jx * step;
      const x = -width / 2 + ix * cellWidth;
      const u = ix / (columns - 1);
      const ixL = Math.max(ix - 1, 0);
      const ixR = Math.min(ix + 1, columns - 1);
      const izL = Math.max(iz - 1, 0);
      const izR = Math.min(iz + 1, rows - 1);
      const slopeX = (heightAt(ixR, iz) - heightAt(ixL, iz)) / Math.max((ixR - ixL) * cellWidth, 1e-6);
      const slopeZ = (heightAt(ix, izR) - heightAt(ix, izL)) / Math.max((izR - izL) * cellDepth, 1e-6);
      const nx = slopeX === 0 ? 0 : -slopeX;
      const ny = 1;
      const nz = slopeZ === 0 ? 0 : -slopeZ;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      const height = heightAt(ix, iz);
      let r = 1;
      let g = 1;
      let b = 1;
      if (colorAt) {
        const color = colorAt(height, Math.hypot(slopeX, slopeZ), x, z);
        r = color[0];
        g = color[1];
        b = color[2];
      }
      const offset = (jz * gridX + jx) * FLOATS_PER_VERTEX;
      vertices[offset] = x;
      vertices[offset + 1] = height;
      vertices[offset + 2] = z;
      vertices[offset + 3] = nx * invLen;
      vertices[offset + 4] = ny * invLen;
      vertices[offset + 5] = nz * invLen;
      vertices[offset + 6] = r;
      vertices[offset + 7] = g;
      vertices[offset + 8] = b;
      vertices[offset + 9] = u;
      vertices[offset + 10] = v;
    }
  }

  for (let r = 0; r < ring.length; r++) {
    const top = ring[r] * FLOATS_PER_VERTEX;
    const bottom = (gridCount + r) * FLOATS_PER_VERTEX;
    vertices[bottom] = vertices[top];
    vertices[bottom + 1] = vertices[top + 1] - skirt;
    vertices[bottom + 2] = vertices[top + 2];
    vertices[bottom + 3] = vertices[top + 3];
    vertices[bottom + 4] = vertices[top + 4];
    vertices[bottom + 5] = vertices[top + 5];
    vertices[bottom + 6] = vertices[top + 6];
    vertices[bottom + 7] = vertices[top + 7];
    vertices[bottom + 8] = vertices[top + 8];
    vertices[bottom + 9] = vertices[top + 9];
    vertices[bottom + 10] = vertices[top + 10];
  }

  const cellCount = (gridX - 1) * (gridZ - 1);
  const indexList = new Uint32Array(cellCount * 6 + ring.length * 6);
  let cursor = 0;
  for (let jz = 0; jz < gridZ - 1; jz++) {
    for (let jx = 0; jx < gridX - 1; jx++) {
      const a = jz * gridX + jx; // (x0, z0)
      const b = a + 1; // (x1, z0)
      const c = a + gridX; // (x0, z1)
      const d = c + 1; // (x1, z1)
      // Counter-clockwise when seen from +Y so normals face upward.
      indexList[cursor++] = a;
      indexList[cursor++] = c;
      indexList[cursor++] = b;
      indexList[cursor++] = b;
      indexList[cursor++] = c;
      indexList[cursor++] = d;
    }
  }
  for (let r = 0; r < ring.length; r++) {
    const next = (r + 1) % ring.length;
    const top0 = ring[r];
    const top1 = ring[next];
    const bot0 = gridCount + r;
    const bot1 = gridCount + next;
    indexList[cursor++] = top0;
    indexList[cursor++] = top1;
    indexList[cursor++] = bot0;
    indexList[cursor++] = top1;
    indexList[cursor++] = bot1;
    indexList[cursor++] = bot0;
  }
  const indices = vertexCount <= 65536 ? new Uint16Array(indexList) : indexList;
  return { vertices, indices };
}

/**
 * Builds a `Geometry` from a regular heightmap grid: normals come from central
 * differences on the full heightfield, UVs span the full terrain (0..1), and an
 * optional border skirt extrudes the chunk perimeter downward to hide cracks
 * between neighboring chunks rendered at different LOD levels. An optional
 * `colorAt` callback fills per-vertex colors from height and slope.
 */
export function createTerrainGeometry(device: GPUDevice | null, options: TerrainGeometryOptions): Geometry {
  const data = createTerrainGeometryData(options);
  return new Geometry(device, { ...data, label: options.label ?? 'terrain' });
}
