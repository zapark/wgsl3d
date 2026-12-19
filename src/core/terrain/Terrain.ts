import { Geometry } from '../buffer/Geometry';
import type { Material } from '../material/Material';
import { BoundingBox } from '../math/BoundingBox';
import { Mat4 } from '../math/Mat4';
import { Vec3 } from '../math/Vec3';
import { Group } from '../scene/Group';
import { Mesh } from '../scene/Mesh';
import type { Object3D } from '../scene/Object3D';
import {
  createTerrainGeometryData,
  validateHeightfield,
  type TerrainColorFn,
} from './TerrainGeometry';

export type TerrainTransformValue = Vec3 | readonly [number, number, number];

export interface TerrainTransform {
  position?: TerrainTransformValue;
  rotation?: TerrainTransformValue;
  scale?: TerrainTransformValue;
}

export interface TerrainCloneOptions {
  /**
   * Share chunk geometry (CPU data and GPU buffers) with the source terrain
   * until either terrain is edited, at which point that terrain detaches and
   * rebuilds its own geometry. Defaults to true.
   */
  shareGeometry?: boolean;
  /** Material for the clone's chunk meshes. Defaults to the source terrain's material. */
  material?: Material;
  /** Label prefix for the clone (`${label}:chunk-...`). Defaults to `${source.name}:clone`. */
  label?: string;
  /** Copy the source transform (position / rotation / scale). Defaults to true. */
  copyTransform?: boolean;
  /** Copy the source `lodEnabled` flag; when false the clone starts with LOD enabled. Defaults to true. */
  copyLodEnabled?: boolean;
  /** Override `castShadow` for the clone's chunk meshes. Defaults to the source value. */
  castShadow?: boolean;
}

export type TerrainBrushMode = 'raise' | 'lower' | 'smooth' | 'flatten';

export interface TerrainBrush {
  /** Brush operation. Defaults to `'raise'`. */
  mode?: TerrainBrushMode;
  /** Brush center X in local terrain space. */
  x: number;
  /** Brush center Z in local terrain space. */
  z: number;
  /** Brush radius in local X/Z units. */
  radius: number;
  /**
   * Operation amount: world height units added (raise) or removed (lower) at
   * the brush center, or the blend factor in 0..1 applied at the center for
   * `smooth` and `flatten`. Defaults to 0.5.
   */
  strength?: number;
  /** Target height in world units for `flatten`; defaults to the current height at (x, z). */
  targetHeight?: number;
}

export interface TerrainRayHit {
  /** Distance from the ray origin along the normalized ray direction. */
  distance: number;
  /** World-space intersection point on the terrain surface. */
  point: Vec3;
  /** Intersection point in the terrain's local space. */
  localPoint: Vec3;
}

export interface TerrainOptions {
  /** Pass a device to upload chunk buffers immediately, or `null` for the WebGL fallback. */
  device: GPUDevice | null;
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
  /** Material shared by every chunk mesh. */
  material: Material;
  /** Chunk subdivisions along X and Z. Default 4 × 4. */
  chunksX?: number;
  chunksZ?: number;
  /** Number of LOD levels per chunk (grid step 1, 2, 4, ...). Default 3. */
  lodLevels?: number;
  /**
   * Maximum camera distance (to the chunk's world AABB) for each non-final LOD
   * level: level `l` is used while distance <= `lodDistances[l]`, and the last
   * available level beyond that. Length must be at least `lodLevels - 1`.
   * Defaults to `max(width, depth) * (0.25 + 0.3 * l)`.
   */
  lodDistances?: readonly number[];
  /** Border skirt depth in world units; when omitted it is derived per chunk. */
  skirt?: number;
  /** Whether chunk meshes cast shadows. Defaults to true. */
  castShadow?: boolean;
  /**
   * Optional per-vertex color callback `(height, slope, localX, localZ) → RGB`
   * multiplied with the material color. Heights are in world height units.
   */
  colorAt?: TerrainColorFn;
  label?: string;
}

interface TerrainChunk {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
  yMin: number;
  yMax: number;
  skirt: number;
  meshes: Mesh[];
  triangles: number[];
}

interface TerrainGeometryGroup {
  refs: number;
  geometries: Set<Geometry>;
}

function distanceToWorldAabb(chunk: TerrainChunk, matrix: Mat4, x: number, y: number, z: number): number {
  const e = matrix.elements;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < 8; i++) {
    const lx = i & 1 ? chunk.xMax : chunk.xMin;
    const ly = i & 2 ? chunk.yMax : chunk.yMin;
    const lz = i & 4 ? chunk.zMax : chunk.zMin;
    const wx = e[0] * lx + e[4] * ly + e[8] * lz + e[12];
    const wy = e[1] * lx + e[5] * ly + e[9] * lz + e[13];
    const wz = e[2] * lx + e[6] * ly + e[10] * lz + e[14];
    if (wx < minX) minX = wx;
    if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy;
    if (wy > maxY) maxY = wy;
    if (wz < minZ) minZ = wz;
    if (wz > maxZ) maxZ = wz;
  }
  const dx = x < minX ? minX - x : x > maxX ? x - maxX : 0;
  const dy = y < minY ? minY - y : y > maxY ? y - maxY : 0;
  const dz = z < minZ ? minZ - z : z > maxZ ? z - maxZ : 0;
  return Math.hypot(dx, dy, dz);
}

function applyTransformValue(target: Vec3, value: TerrainTransformValue): void {
  if (Array.isArray(value)) {
    target.set(value[0], value[1], value[2]);
  } else {
    target.copy(value as Vec3);
  }
}

/**
 * Heightmap terrain split into a grid of chunks, each holding one `Mesh` per
 * LOD level (grid steps 1, 2, 4, ...). `update(cameraPosition)` picks a LOD per
 * chunk by distance and toggles mesh visibility; border skirts hide cracks
 * between neighboring chunks at different LODs.
 *
 * Large worlds: `clone()` creates a copy that shares chunk geometry with the
 * source (reference-counted) until either terrain is edited, then detaches and
 * rebuilds its own buffers. `setTransform()` / `getWorldBounds()` /
 * `getWorldHeightAt()` / `raycast()` work with arbitrary position, rotation
 * and scale, including parent transforms.
 *
 * Editing: the terrain owns a mutable copy of the height samples. `setHeights()`
 * and `applyBrush()` modify the samples and refresh only the affected chunk
 * geometry in place (`Geometry.updateVertices()`), so both WebGPU and WebGL
 * keep rendering through the same buffers.
 *
 * The terrain is modeled in local space centered on the origin with sample
 * (0, 0) at (-width/2, -depth/2); `getHeightAt`, `applyBrush` and `raycast`
 * hit `localPoint` use local X/Z.
 */
export class Terrain extends Group {
  readonly columns: number;
  readonly rows: number;
  readonly width: number;
  readonly depth: number;
  readonly heightScale: number;
  readonly chunkCount: number;
  readonly chunksX: number;
  readonly chunksZ: number;
  readonly lodLevels: number;
  /** When false, `update()` forces LOD 0 for every chunk. Defaults to true. */
  lodEnabled = true;
  /** Number of chunks currently using each LOD level (updated by `update()`). */
  readonly lodCounts: number[];
  /** Triangles submitted by the active chunk LODs after the last `update()`. */
  activeTriangles = 0;
  /** Triangles the terrain would submit with every chunk at LOD 0. */
  fullTriangles = 0;
  /** Lowest / highest surface height in world height units (local Y before the transform). */
  minHeight = 0;
  maxHeight = 0;

  /** Material shared by every chunk mesh. */
  readonly material: Material;
  /** Whether chunk meshes cast shadows. */
  readonly castShadow: boolean;
  /** Explicit border skirt depth in world units, or undefined when derived per chunk. */
  readonly skirt: number | undefined;
  /** Per-vertex color callback, if one was supplied. */
  readonly colorAt: TerrainColorFn | undefined;
  /** World-space distance thresholds between LOD levels. */
  readonly lodDistances: readonly number[];
  private readonly device: GPUDevice | null;
  private readonly label: string;
  private readonly heights: Float32Array;
  private readonly chunks: TerrainChunk[] = [];
  private readonly cellWidth: number;
  private readonly cellDepth: number;
  private geometryGroup: TerrainGeometryGroup | null = null;
  private readonly inverseWorldMatrix = new Mat4();

  /**
   * Pass `geometrySource` internally to share chunk geometry with another
   * terrain (see `clone()`); regular callers omit it.
   */
  constructor(options: TerrainOptions, geometrySource?: Terrain) {
    super();
    const source = validateHeightfield(options, 'Terrain');
    const { heights: inputHeights, columns, rows, width, depth, heightScale } = source;
    const chunksX = options.chunksX ?? 4;
    const chunksZ = options.chunksZ ?? 4;
    const lodLevels = options.lodLevels ?? 3;
    if (!Number.isInteger(chunksX) || chunksX < 1 || chunksX > columns - 1) {
      throw new Error(
        `[wgsl-engine] Terrain chunksX must be an integer in 1..${columns - 1}, got ${chunksX}.`,
      );
    }
    if (!Number.isInteger(chunksZ) || chunksZ < 1 || chunksZ > rows - 1) {
      throw new Error(
        `[wgsl-engine] Terrain chunksZ must be an integer in 1..${rows - 1}, got ${chunksZ}.`,
      );
    }
    if (!Number.isInteger(lodLevels) || lodLevels < 1) {
      throw new Error(`[wgsl-engine] Terrain lodLevels must be a positive integer, got ${lodLevels}.`);
    }
    const lodDistances: number[] = [];
    if (options.lodDistances !== undefined) {
      if (options.lodDistances.length < lodLevels - 1) {
        throw new Error(
          `[wgsl-engine] Terrain lodDistances must have at least lodLevels - 1 (${lodLevels - 1}) entries, got ${options.lodDistances.length}.`,
        );
      }
      for (let i = 0; i < lodLevels - 1; i++) {
        const value = options.lodDistances[i];
        if (!Number.isFinite(value) || value < 0) {
          throw new Error(`[wgsl-engine] Terrain lodDistances[${i}] must be a non-negative finite number, got ${value}.`);
        }
        lodDistances.push(value);
      }
    } else {
      const size = Math.max(width, depth);
      for (let i = 0; i < lodLevels - 1; i++) lodDistances.push(size * (0.25 + 0.3 * i));
    }
    const fixedSkirt = options.skirt;
    if (fixedSkirt !== undefined && (!Number.isFinite(fixedSkirt) || fixedSkirt < 0)) {
      throw new Error(`[wgsl-engine] Terrain skirt must be a non-negative finite number, got ${fixedSkirt}.`);
    }
    if (geometrySource) {
      if (!geometrySource.geometryGroup) {
        throw new Error('[wgsl-engine] Terrain geometrySource has been destroyed.');
      }
      if (
        geometrySource.columns !== columns ||
        geometrySource.rows !== rows ||
        geometrySource.width !== width ||
        geometrySource.depth !== depth ||
        geometrySource.heightScale !== heightScale ||
        geometrySource.chunksX !== chunksX ||
        geometrySource.chunksZ !== chunksZ ||
        geometrySource.lodLevels !== lodLevels
      ) {
        throw new Error(
          '[wgsl-engine] Terrain geometrySource must share the same dimensions, chunk grid and LOD configuration.',
        );
      }
    }

    this.columns = columns;
    this.rows = rows;
    this.width = width;
    this.depth = depth;
    this.heightScale = heightScale;
    this.chunksX = chunksX;
    this.chunksZ = chunksZ;
    this.lodLevels = lodLevels;
    this.chunkCount = chunksX * chunksZ;
    this.lodCounts = new Array<number>(lodLevels).fill(0);
    const ownedHeights = new Float32Array(inputHeights.length);
    for (let i = 0; i < inputHeights.length; i++) ownedHeights[i] = inputHeights[i];
    this.heights = ownedHeights;
    this.lodDistances = lodDistances;
    this.device = options.device;
    this.material = options.material;
    this.castShadow = options.castShadow ?? true;
    this.skirt = fixedSkirt;
    this.colorAt = options.colorAt;
    const label = options.label ?? 'terrain';
    this.label = label;
    this.name = label;
    this.cellWidth = width / (columns - 1);
    this.cellDepth = depth / (rows - 1);

    let group: TerrainGeometryGroup;
    if (geometrySource) {
      group = geometrySource.geometryGroup!;
      group.refs++;
    } else {
      group = { refs: 1, geometries: new Set() };
    }
    this.geometryGroup = group;

    const heights = this.heights;
    const cellWidth = this.cellWidth;
    const cellDepth = this.cellDepth;
    const heightAt = (ix: number, iz: number): number => heights[iz * columns + ix] * heightScale;
    let chunkIndex = 0;

    for (let cz = 0; cz < chunksZ; cz++) {
      const z0 = Math.floor((cz * (rows - 1)) / chunksZ);
      const z1 = Math.floor(((cz + 1) * (rows - 1)) / chunksZ);
      for (let cx = 0; cx < chunksX; cx++) {
        const x0 = Math.floor((cx * (columns - 1)) / chunksX);
        const x1 = Math.floor(((cx + 1) * (columns - 1)) / chunksX);
        let minH = Infinity;
        let maxH = -Infinity;
        for (let iz = z0; iz <= z1; iz++) {
          for (let ix = x0; ix <= x1; ix++) {
            const h = heightAt(ix, iz);
            if (h < minH) minH = h;
            if (h > maxH) maxH = h;
          }
        }
        const skirt =
          fixedSkirt ?? Math.max(2 * Math.max(cellWidth, cellDepth), (maxH - minH) * 0.2);
        const meshes: Mesh[] = [];
        const triangles: number[] = [];
        if (geometrySource) {
          const reference = geometrySource.chunks[chunkIndex];
          if (
            !reference ||
            reference.x0 !== x0 ||
            reference.x1 !== x1 ||
            reference.z0 !== z0 ||
            reference.z1 !== z1 ||
            reference.meshes.length === 0
          ) {
            throw new Error('[wgsl-engine] Terrain geometrySource must have the same heightfield layout.');
          }
          for (let level = 0; level < reference.meshes.length; level++) {
            const geometry = reference.meshes[level].geometry;
            const meshLabel = `${label}:chunk-${cx}-${cz}:lod${level}`;
            const mesh = new Mesh(geometry, this.material);
            mesh.name = meshLabel;
            mesh.castShadow = this.castShadow;
            mesh.visible = level === 0;
            this.add(mesh);
            meshes.push(mesh);
            triangles.push(geometry.indexCount / 3);
          }
        } else {
          for (let level = 0; level < lodLevels; level++) {
            const step = 2 ** level;
            if (
              level > 0 &&
              ((x1 - x0) % step !== 0 || (z1 - z0) % step !== 0 || x1 - x0 < step || z1 - z0 < step)
            ) {
              break;
            }
            const meshLabel = `${label}:chunk-${cx}-${cz}:lod${level}`;
            const geometry = new Geometry(options.device, {
              ...createTerrainGeometryData({
                heights,
                columns,
                rows,
                width,
                depth,
                heightScale,
                startX: x0,
                startZ: z0,
                endX: x1,
                endZ: z1,
                step,
                skirt,
                colorAt: this.colorAt,
              }),
              label: meshLabel,
            });
            group.geometries.add(geometry);
            const mesh = new Mesh(geometry, this.material);
            mesh.name = meshLabel;
            mesh.castShadow = this.castShadow;
            mesh.visible = level === 0;
            this.add(mesh);
            meshes.push(mesh);
            triangles.push(geometry.indexCount / 3);
          }
        }
        this.chunks.push({
          x0,
          x1,
          z0,
          z1,
          xMin: -width / 2 + x0 * cellWidth,
          xMax: -width / 2 + x1 * cellWidth,
          zMin: -depth / 2 + z0 * cellDepth,
          zMax: -depth / 2 + z1 * cellDepth,
          yMin: minH - skirt,
          yMax: maxH,
          skirt,
          meshes,
          triangles,
        });
        this.fullTriangles += triangles[0];
        chunkIndex++;
      }
    }
    this.refreshGlobalHeights();
  }

  /** Number of terrains currently referencing this terrain's geometry group (1 = not shared). */
  get geometryRefs(): number {
    return this.geometryGroup ? this.geometryGroup.refs : 0;
  }

  /**
   * Creates an independent copy of this terrain. With `shareGeometry: true`
   * (the default) both terrains reference the same chunk `Geometry` objects
   * (zero extra GPU buffers) until either one is edited, which detaches it.
   * The clone owns a copy of the height samples and its own transform/LOD state.
   */
  clone(options: TerrainCloneOptions = {}): Terrain {
    if (!this.geometryGroup) {
      throw new Error('[wgsl-engine] Cannot clone a destroyed Terrain.');
    }
    const shareGeometry = options.shareGeometry ?? true;
    const clone = new Terrain(
      {
        device: this.device,
        heights: this.heights,
        columns: this.columns,
        rows: this.rows,
        width: this.width,
        depth: this.depth,
        heightScale: this.heightScale,
        material: options.material ?? this.material,
        chunksX: this.chunksX,
        chunksZ: this.chunksZ,
        lodLevels: this.lodLevels,
        lodDistances: this.lodDistances,
        skirt: this.skirt,
        castShadow: options.castShadow ?? this.castShadow,
        colorAt: this.colorAt,
        label: options.label ?? `${this.label}:clone`,
      },
      shareGeometry ? this : undefined,
    );
    if (options.copyTransform ?? true) {
      clone.setTransform({ position: this.position, rotation: this.rotation, scale: this.scale });
    }
    clone.lodEnabled = (options.copyLodEnabled ?? true) ? this.lodEnabled : true;
    return clone;
  }

  /** Sets any subset of position / rotation (Euler radians) / scale from vectors or `[x, y, z]` tuples. */
  setTransform(transform: TerrainTransform): this {
    if (transform.position !== undefined) applyTransformValue(this.position, transform.position);
    if (transform.rotation !== undefined) applyTransformValue(this.rotation, transform.rotation);
    if (transform.scale !== undefined) applyTransformValue(this.scale, transform.scale);
    return this;
  }

  /** World-space AABB of the terrain surface (includes parent transforms and current heights). */
  getWorldBounds(target: BoundingBox = new BoundingBox()): BoundingBox {
    this.updateWorldTransform();
    target.min.set(-this.width / 2, this.minHeight, -this.depth / 2);
    target.max.set(this.width / 2, this.maxHeight, this.depth / 2);
    return target.applyMatrix4(this.worldMatrix);
  }

  /**
   * World-space Y of the terrain surface under a world X/Z position. The point
   * is mapped into local X/Z via the inverse world matrix (exact for
   * translation, yaw rotation and scale).
   */
  getWorldHeightAt(x: number, z: number): number {
    this.updateWorldTransform();
    this.inverseWorldMatrix.copy(this.worldMatrix).invert();
    const inv = this.inverseWorldMatrix.elements;
    const lx = inv[0] * x + inv[8] * z + inv[12];
    const lz = inv[2] * x + inv[10] * z + inv[14];
    const ly = this.getHeightAt(lx, lz);
    const e = this.worldMatrix.elements;
    return e[1] * lx + e[5] * ly + e[9] * lz + e[13];
  }

  /**
   * Intersects a world-space ray with the heightfield surface (analytic
   * bilinear height sampling, independent of LOD meshes and visibility).
   * Handles position, rotation, scale and parent transforms; returns the
   * nearest hit or null when the ray misses.
   */
  raycast(origin: Vec3, direction: Vec3): TerrainRayHit | null {
    const dirLength = Math.hypot(direction.x, direction.y, direction.z);
    if (!Number.isFinite(dirLength) || dirLength === 0) return null;
    const dx = direction.x / dirLength;
    const dy = direction.y / dirLength;
    const dz = direction.z / dirLength;
    this.updateWorldTransform();
    const inv = this.inverseWorldMatrix.copy(this.worldMatrix).invert().elements;
    const ox = inv[0] * origin.x + inv[4] * origin.y + inv[8] * origin.z + inv[12];
    const oy = inv[1] * origin.x + inv[5] * origin.y + inv[9] * origin.z + inv[13];
    const oz = inv[2] * origin.x + inv[6] * origin.y + inv[10] * origin.z + inv[14];
    const ldx = inv[0] * dx + inv[4] * dy + inv[8] * dz;
    const ldy = inv[1] * dx + inv[5] * dy + inv[9] * dz;
    const ldz = inv[2] * dx + inv[6] * dy + inv[10] * dz;
    const localSpeed = Math.hypot(ldx, ldy, ldz);
    if (!(localSpeed > 0)) return null;

    const halfW = this.width / 2;
    const halfD = this.depth / 2;
    const pad = 1e-4;
    let tMin = 0;
    let tMax = Infinity;
    const slab = (o: number, d: number, lo: number, hi: number): boolean => {
      if (Math.abs(d) < 1e-12) return o >= lo && o <= hi;
      let t1 = (lo - o) / d;
      let t2 = (hi - o) / d;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      return tMin <= tMax;
    };
    if (!slab(ox, ldx, -halfW, halfW)) return null;
    if (!slab(oy, ldy, this.minHeight - pad, this.maxHeight + pad)) return null;
    if (!slab(oz, ldz, -halfD, halfD)) return null;
    if (tMax < 0 || tMin > tMax) return null;

    const sampleHeight = (t: number): number =>
      oy + ldy * t - this.getHeightAt(ox + ldx * t, oz + ldz * t);

    let tPrev = tMin;
    let fPrev = sampleHeight(tMin);
    if (fPrev === 0) {
      return this.makeRayHit(tMin, ox + ldx * tMin, oz + ldz * tMin);
    }
    const stepT = (Math.min(this.cellWidth, this.cellDepth) * 0.5) / localSpeed;
    const steps = Math.max(1, Math.ceil((tMax - tMin) / stepT));
    const maxSteps = Math.min(steps, 200000);
    for (let i = 1; i <= maxSteps; i++) {
      const t = Math.min(tMin + i * stepT, tMax);
      const f = sampleHeight(t);
      if ((f <= 0 && fPrev > 0) || (f >= 0 && fPrev < 0)) {
        let lo = tPrev;
        let hi = t;
        let fLo = fPrev;
        for (let k = 0; k < 30; k++) {
          const mid = (lo + hi) * 0.5;
          const fMid = sampleHeight(mid);
          if ((fMid <= 0) === (fLo <= 0)) {
            lo = mid;
            fLo = fMid;
          } else {
            hi = mid;
          }
        }
        const tHit = (lo + hi) * 0.5;
        return this.makeRayHit(tHit, ox + ldx * tHit, oz + ldz * tHit);
      }
      tPrev = t;
      fPrev = f;
      if (t >= tMax) break;
    }
    return null;
  }

  /**
   * Selects a LOD per chunk for the given world-space camera position and
   * refreshes `lodCounts`, `activeTriangles` and `fullTriangles`.
   */
  update(cameraPosition: Vec3 | readonly [number, number, number]): void {
    const x = Array.isArray(cameraPosition) ? cameraPosition[0] : (cameraPosition as Vec3).x;
    const y = Array.isArray(cameraPosition) ? cameraPosition[1] : (cameraPosition as Vec3).y;
    const z = Array.isArray(cameraPosition) ? cameraPosition[2] : (cameraPosition as Vec3).z;
    this.updateWorldTransform();

    this.lodCounts.fill(0);
    let active = 0;
    let full = 0;
    for (const chunk of this.chunks) {
      let level = 0;
      if (this.lodEnabled) {
        const distance = distanceToWorldAabb(chunk, this.worldMatrix, x, y, z);
        while (level < this.lodDistances.length && distance > this.lodDistances[level]) level++;
      }
      const maxLevel = chunk.meshes.length - 1;
      if (level > maxLevel) level = maxLevel;
      for (let i = 0; i < chunk.meshes.length; i++) {
        chunk.meshes[i].visible = i === level;
      }
      this.lodCounts[level]++;
      active += chunk.triangles[level];
      full += chunk.triangles[0];
    }
    this.activeTriangles = active;
    this.fullTriangles = full;
  }

  /** Bilinearly sampled terrain height (already multiplied by `heightScale`) in local X/Z space. */
  getHeightAt(x: number, z: number): number {
    const halfW = this.width / 2;
    const halfD = this.depth / 2;
    const clampedX = x < -halfW ? -halfW : x > halfW ? halfW : x;
    const clampedZ = z < -halfD ? -halfD : z > halfD ? halfD : z;
    const fx = ((clampedX + halfW) / this.width) * (this.columns - 1);
    const fz = ((clampedZ + halfD) / this.depth) * (this.rows - 1);
    const ix0 = Math.min(this.columns - 2, Math.floor(fx));
    const iz0 = Math.min(this.rows - 2, Math.floor(fz));
    const tx = fx - ix0;
    const tz = fz - iz0;
    const h00 = this.heights[iz0 * this.columns + ix0];
    const h10 = this.heights[iz0 * this.columns + ix0 + 1];
    const h01 = this.heights[(iz0 + 1) * this.columns + ix0];
    const h11 = this.heights[(iz0 + 1) * this.columns + ix0 + 1];
    const top = h00 + (h10 - h00) * tx;
    const bottom = h01 + (h11 - h01) * tx;
    return (top + (bottom - top) * tz) * this.heightScale;
  }

  /** Returns a copy of the current height samples (raw, unscaled, row-major). */
  getHeights(): Float32Array {
    return new Float32Array(this.heights);
  }

  /**
   * Replaces all height samples and rebuilds every chunk's geometry. When the
   * geometry is shared with other terrains, this terrain detaches first.
   */
  setHeights(heights: ArrayLike<number>): void {
    if (heights.length !== this.heights.length) {
      throw new Error(
        `[wgsl-engine] Terrain.setHeights expects ${this.heights.length} samples (columns * rows), got ${heights.length}.`,
      );
    }
    for (let i = 0; i < heights.length; i++) {
      if (!Number.isFinite(heights[i])) {
        throw new Error(`[wgsl-engine] Terrain.setHeights received a non-finite height at index ${i}, got ${heights[i]}.`);
      }
    }
    this.ensureUniqueGeometry();
    for (let i = 0; i < heights.length; i++) this.heights[i] = heights[i];
    for (const chunk of this.chunks) this.rebuildChunk(chunk);
    this.refreshGlobalHeights();
  }

  /**
   * Applies a radial brush dab to the height samples around local `(x, z)` and
   * refreshes only the affected chunk geometry. Samples inside `radius` are
   * weighted by a smoothstep falloff (1 at the center, 0 at the edge); samples
   * outside are untouched. Returns true when any sample changed.
   *
   * Modes: `raise` / `lower` add/remove `strength` world height units at the
   * center; `flatten` moves samples toward `targetHeight` (world units, default
   * current center height); `smooth` moves samples toward the 3×3 neighbor
   * average. For `flatten` / `smooth`, `strength` is the blend factor in 0..1.
   */
  applyBrush(brush: TerrainBrush): boolean {
    const mode = brush.mode ?? 'raise';
    if (mode !== 'raise' && mode !== 'lower' && mode !== 'smooth' && mode !== 'flatten') {
      throw new Error(
        `[wgsl-engine] Terrain brush mode must be "raise", "lower", "smooth" or "flatten", got ${String(mode)}.`,
      );
    }
    const { x, z, radius } = brush;
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      throw new Error(`[wgsl-engine] Terrain brush x and z must be finite numbers, got (${x}, ${z}).`);
    }
    if (!Number.isFinite(radius) || radius <= 0) {
      throw new Error(`[wgsl-engine] Terrain brush radius must be a positive finite number, got ${radius}.`);
    }
    const strength = brush.strength ?? 0.5;
    if (!Number.isFinite(strength) || strength < 0) {
      throw new Error(`[wgsl-engine] Terrain brush strength must be a non-negative finite number, got ${strength}.`);
    }
    if (brush.targetHeight !== undefined && !Number.isFinite(brush.targetHeight)) {
      throw new Error(
        `[wgsl-engine] Terrain brush targetHeight must be a finite number, got ${brush.targetHeight}.`,
      );
    }
    this.ensureUniqueGeometry();

    const { columns, rows, cellWidth, cellDepth, heightScale } = this;
    const halfW = this.width / 2;
    const halfD = this.depth / 2;
    const ixMin = Math.max(0, Math.floor((x - radius + halfW) / cellWidth));
    const ixMax = Math.min(columns - 1, Math.ceil((x + radius + halfW) / cellWidth));
    const izMin = Math.max(0, Math.floor((z - radius + halfD) / cellDepth));
    const izMax = Math.min(rows - 1, Math.ceil((z + radius + halfD) / cellDepth));
    if (ixMin > ixMax || izMin > izMax) return false;

    const targetSample =
      mode === 'flatten' ? (brush.targetHeight ?? this.getHeightAt(x, z)) / heightScale : 0;
    const blendFactor = Math.min(Math.max(strength, 0), 1);
    const snapshot = mode === 'smooth' ? this.heights.slice() : null;
    let changed = false;
    let minIx = Infinity;
    let maxIx = -Infinity;
    let minIz = Infinity;
    let maxIz = -Infinity;

    for (let iz = izMin; iz <= izMax; iz++) {
      const sz = -halfD + iz * cellDepth;
      for (let ix = ixMin; ix <= ixMax; ix++) {
        const sx = -halfW + ix * cellWidth;
        const dist = Math.hypot(sx - x, sz - z);
        if (dist >= radius) continue;
        const s = 1 - dist / radius;
        const weight = s * s * (3 - 2 * s);
        const index = iz * columns + ix;
        const current = this.heights[index];
        let next: number;
        if (mode === 'raise' || mode === 'lower') {
          const delta = ((mode === 'raise' ? 1 : -1) * weight * strength) / heightScale;
          next = current + delta;
        } else if (mode === 'flatten') {
          next = current + (targetSample - current) * Math.min(weight * blendFactor, 1);
        } else {
          const src = snapshot!;
          let sum = 0;
          let count = 0;
          for (let dz = -1; dz <= 1; dz++) {
            const nz = iz + dz;
            if (nz < 0 || nz >= rows) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = ix + dx;
              if (nx < 0 || nx >= columns) continue;
              sum += src[nz * columns + nx];
              count++;
            }
          }
          next = current + (sum / count - current) * Math.min(weight * blendFactor, 1);
        }
        if (next !== current) {
          this.heights[index] = next;
          changed = true;
          if (ix < minIx) minIx = ix;
          if (ix > maxIx) maxIx = ix;
          if (iz < minIz) minIz = iz;
          if (iz > maxIz) maxIz = iz;
        }
      }
    }
    if (!changed) return false;

    // A sample edit also changes the normals of its neighbors, so rebuild any
    // chunk whose sample range overlaps the edited samples expanded by one.
    for (const chunk of this.chunks) {
      if (chunk.x1 + 1 < minIx || chunk.x0 - 1 > maxIx) continue;
      if (chunk.z1 + 1 < minIz || chunk.z0 - 1 > maxIz) continue;
      this.rebuildChunk(chunk);
    }
    this.refreshGlobalHeights();
    return true;
  }

  /**
   * Releases geometry buffers and removes chunk meshes (material is not
   * destroyed). Geometry shared with other terrains stays alive until the
   * last referencing terrain is destroyed.
   */
  destroy(): void {
    const group = this.geometryGroup;
    if (group) {
      for (const chunk of this.chunks) {
        for (const mesh of chunk.meshes) {
          this.remove(mesh);
        }
      }
      group.refs--;
      if (group.refs <= 0) {
        for (const geometry of group.geometries) geometry.destroy();
        group.geometries.clear();
      }
      this.geometryGroup = null;
    }
    for (const child of [...this.children]) this.remove(child);
    this.chunks.length = 0;
    this.lodCounts.fill(0);
    this.activeTriangles = 0;
    this.fullTriangles = 0;
  }

  private updateWorldTransform(): void {
    let root: Object3D = this;
    while (root.parent) root = root.parent;
    root.updateWorldMatrix();
  }

  private makeRayHit(distance: number, localX: number, localZ: number): TerrainRayHit {
    const localY = this.getHeightAt(localX, localZ);
    const e = this.worldMatrix.elements;
    const point = new Vec3(
      e[0] * localX + e[4] * localY + e[8] * localZ + e[12],
      e[1] * localX + e[5] * localY + e[9] * localZ + e[13],
      e[2] * localX + e[6] * localY + e[10] * localZ + e[14],
    );
    return { distance, point, localPoint: new Vec3(localX, localY, localZ) };
  }

  private refreshGlobalHeights(): void {
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < this.heights.length; i++) {
      const h = this.heights[i];
      if (h < min) min = h;
      if (h > max) max = h;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      min = 0;
      max = 0;
    }
    this.minHeight = min * this.heightScale;
    this.maxHeight = max * this.heightScale;
  }

  /**
   * Detaches from a shared geometry group (clone with `shareGeometry`) so
   * edits refresh this terrain's own geometries without touching other
   * terrains. No-op when the geometry is already unique.
   */
  private ensureUniqueGeometry(): void {
    const group = this.geometryGroup;
    if (!group) throw new Error('[wgsl-engine] Terrain has been destroyed.');
    if (group.refs <= 1) return;
    const next: TerrainGeometryGroup = { refs: 1, geometries: new Set() };
    for (const chunk of this.chunks) {
      for (let level = 0; level < chunk.meshes.length; level++) {
        const mesh = chunk.meshes[level];
        const data = this.buildChunkData(chunk, 2 ** level);
        const geometry = new Geometry(this.device, { ...data, label: mesh.name });
        mesh.setGeometry(geometry);
        next.geometries.add(geometry);
      }
    }
    group.refs--;
    this.geometryGroup = next;
  }

  private buildChunkData(chunk: TerrainChunk, step: number): {
    vertices: Float32Array;
    indices: Uint16Array | Uint32Array;
  } {
    return createTerrainGeometryData({
      heights: this.heights,
      columns: this.columns,
      rows: this.rows,
      width: this.width,
      depth: this.depth,
      heightScale: this.heightScale,
      colorAt: this.colorAt,
      startX: chunk.x0,
      startZ: chunk.z0,
      endX: chunk.x1,
      endZ: chunk.z1,
      step,
      skirt: chunk.skirt,
    });
  }

  private updateChunkMetrics(chunk: TerrainChunk): void {
    const { columns, heightScale } = this;
    let minH = Infinity;
    let maxH = -Infinity;
    for (let iz = chunk.z0; iz <= chunk.z1; iz++) {
      for (let ix = chunk.x0; ix <= chunk.x1; ix++) {
        const h = this.heights[iz * columns + ix] * heightScale;
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
      }
    }
    const skirt =
      this.skirt ?? Math.max(2 * Math.max(this.cellWidth, this.cellDepth), (maxH - minH) * 0.2);
    chunk.skirt = skirt;
    chunk.yMin = minH - skirt;
    chunk.yMax = maxH;
  }

  private rebuildChunk(chunk: TerrainChunk): void {
    this.updateChunkMetrics(chunk);
    const group = this.geometryGroup;
    if (!group) return;
    for (let level = 0; level < chunk.meshes.length; level++) {
      const mesh = chunk.meshes[level];
      const data = this.buildChunkData(chunk, 2 ** level);
      if (mesh.geometry.vertices.length === data.vertices.length) {
        mesh.geometry.updateVertices(data.vertices);
      } else {
        const previous = mesh.geometry;
        const geometry = new Geometry(this.device, { ...data, label: mesh.name });
        mesh.setGeometry(geometry);
        group.geometries.delete(previous);
        previous.destroy();
        group.geometries.add(geometry);
        chunk.triangles[level] = geometry.indexCount / 3;
      }
    }
  }
}
