import { createBuffer } from '../buffer/createBuffer';
import type { Geometry } from '../buffer/Geometry';
import type { Material } from '../material/Material';
import { colorToRgb, type ColorValue } from '../math/Color';
import { BoundingSphere } from '../math/BoundingSphere';
import { Mat4 } from '../math/Mat4';
import { Vec3 } from '../math/Vec3';
import { Mesh } from './Mesh';

export type Vec3Like = Vec3 | readonly [number, number, number];

/** Construction options for `InstancedMesh`. */
export interface InstancedMeshOptions {
  /**
   * Enables per-instance view-frustum culling. On WebGPU, a compute shader
   * compacts visible instances and the mesh is drawn with `drawIndexedIndirect`;
   * on WebGL 2 the CPU compacts the visible instances before instancing.
   * Requires `Renderer.frustumCulling` / `WebGLRenderer.frustumCulling` to be
   * enabled. Defaults to false. Can be toggled at runtime.
   */
  gpuCulling?: boolean;
}

// Per-instance vertex attributes: model mat4 (4 vec4) + normal matrix mat4 (4 vec4) + color rgba.
const FLOATS_PER_INSTANCE = 36;
const BYTES_PER_INSTANCE = FLOATS_PER_INSTANCE * 4;
const MODEL_OFFSET = 0;
const NORMAL_OFFSET = 16;
const COLOR_OFFSET = 32;

function assertVec3Like(value: Vec3Like | undefined, fallback: Vec3, target: Vec3): Vec3 {
  if (value === undefined) return target.copy(fallback);
  if (Array.isArray(value)) {
    const [x, y, z] = value as readonly [number, number, number];
    return target.set(x, y, z);
  }
  return target.copy(value as Vec3);
}

/**
 * A mesh drawn once per instance with `drawIndexed(indexCount, count)`.
 * Each instance stores its model matrix, normal matrix and a color tint in a
 * dedicated vertex buffer bound to slots @location(4..12).
 */
export class InstancedMesh extends Mesh {
  /** Vertex layout for the per-instance buffer (slot 1, step mode `instance`). */
  static readonly instanceLayout: GPUVertexBufferLayout = {
    arrayStride: BYTES_PER_INSTANCE,
    stepMode: 'instance',
    attributes: [
      { shaderLocation: 4, offset: 0, format: 'float32x4' },
      { shaderLocation: 5, offset: 16, format: 'float32x4' },
      { shaderLocation: 6, offset: 32, format: 'float32x4' },
      { shaderLocation: 7, offset: 48, format: 'float32x4' },
      { shaderLocation: 8, offset: 64, format: 'float32x4' },
      { shaderLocation: 9, offset: 80, format: 'float32x4' },
      { shaderLocation: 10, offset: 96, format: 'float32x4' },
      { shaderLocation: 11, offset: 112, format: 'float32x4' },
      { shaderLocation: 12, offset: 128, format: 'float32x4' },
    ],
  };

  /** Maximum number of instances; fixed at construction. */
  readonly capacity: number;
  /**
   * Per-instance vertex data. Created with VERTEX | STORAGE usage so compute
   * shaders can write instance matrices/colors directly; after GPU writes keep
   * CPU setters idle unless you intend to overwrite the GPU results.
   */
  readonly instanceBuffer: GPUBuffer | null;
  readonly instanceData: Float32Array;
  /**
   * Enables per-instance frustum culling for this mesh (WebGPU: compute +
   * indirect draw; WebGL 2: CPU compaction + instancing). Can be toggled at
   * runtime; defaults to `options.gpuCulling ?? false`.
   */
  gpuCulling: boolean;

  private activeCount: number;
  private dirty = false;
  private instanceBounds: BoundingSphere | null = null;
  private readonly tmpMatrix = new Mat4();
  private readonly tmpNormal = new Mat4();
  private readonly tmpPosition = new Vec3();
  private readonly tmpRotation = new Vec3();
  private readonly tmpScale = new Vec3(1, 1, 1);
  private static readonly zeroVec = new Vec3(0, 0, 0);
  private static readonly oneVec = new Vec3(1, 1, 1);

  /**
   * Pass a device to allocate the WebGPU instance buffer, or `null` to keep the
   * mesh device-neutral for `WebGLRenderer` (`instanceData` is still filled on
   * the CPU and uploaded by the WebGL renderer).
   */
  constructor(
    device: GPUDevice | null,
    geometry: Geometry,
    material: Material,
    count: number,
    options: InstancedMeshOptions = {},
  ) {
    super(geometry, material);
    if (!Number.isInteger(count) || count < 1) {
      throw new RangeError(`[wgsl-engine] InstancedMesh capacity must be an integer >= 1, got ${count}.`);
    }
    this.capacity = count;
    this.activeCount = count;
    this.gpuCulling = options.gpuCulling ?? false;
    this.instanceData = new Float32Array(count * FLOATS_PER_INSTANCE);
    for (let i = 0; i < count; i++) {
      const base = i * FLOATS_PER_INSTANCE;
      writeIdentity(this.instanceData, base);
      this.instanceData[base + COLOR_OFFSET] = 1;
      this.instanceData[base + COLOR_OFFSET + 1] = 1;
      this.instanceData[base + COLOR_OFFSET + 2] = 1;
      this.instanceData[base + COLOR_OFFSET + 3] = 1;
    }
    // The initial data is uploaded by mappedAtCreation inside createBuffer.
    this.instanceBuffer = device
      ? createBuffer(
          device,
          this.instanceData,
          GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE,
          'wgsl-engine:instances',
        )
      : null;
  }

  /** Number of instances currently drawn (0..capacity). */
  get count(): number {
    return this.activeCount;
  }

  setCount(count: number): this {
    if (!Number.isInteger(count) || count < 0 || count > this.capacity) {
      throw new RangeError(
        `[wgsl-engine] Instance count must be an integer between 0 and ${this.capacity}, got ${count}.`,
      );
    }
    this.activeCount = count;
    this.instanceBounds = null;
    return this;
  }

  /** Sets the instance's model matrix and derives its normal matrix from it. */
  setMatrixAt(index: number, matrix: Mat4): this {
    this.assertIndex(index);
    const base = index * FLOATS_PER_INSTANCE;
    this.instanceData.set(matrix.elements, base + MODEL_OFFSET);
    this.tmpNormal.normalMatrixFrom(matrix);
    this.instanceData.set(this.tmpNormal.elements, base + NORMAL_OFFSET);
    this.dirty = true;
    this.instanceBounds = null;
    return this;
  }

  /** Composes a TRS transform into the instance's model + normal matrices. */
  setTransformAt(
    index: number,
    position: Vec3Like,
    rotation: Vec3Like = [0, 0, 0],
    scale: Vec3Like = [1, 1, 1],
  ): this {
    this.assertIndex(index);
    const p = assertVec3Like(position, InstancedMesh.zeroVec, this.tmpPosition);
    const r = assertVec3Like(rotation, InstancedMesh.zeroVec, this.tmpRotation);
    const s = assertVec3Like(scale, InstancedMesh.oneVec, this.tmpScale);
    this.tmpMatrix.compose(p, r, s);
    return this.setMatrixAt(index, this.tmpMatrix);
  }

  /** Sets the per-instance color tint (multiplied with vertex and material color). */
  setColorAt(index: number, color: ColorValue): this {
    this.assertIndex(index);
    const [r, g, b] = colorToRgb(color);
    const base = index * FLOATS_PER_INSTANCE + COLOR_OFFSET;
    this.instanceData[base] = r;
    this.instanceData[base + 1] = g;
    this.instanceData[base + 2] = b;
    this.instanceData[base + 3] = 1;
    this.dirty = true;
    return this;
  }

  /**
   * Computes a world-space bounding sphere enclosing the active instances'
   * transformed geometry bounds from the CPU `instanceData`. Instances are
   * never frustum-culled until this is called, because compute shaders can
   * rewrite the GPU buffer without updating `instanceData`.
   */
  computeBoundingSphere(): this {
    const local = this.geometry.computeBoundingSphere();
    const sphere = this.instanceBounds ?? new BoundingSphere();
    const data = this.instanceData;
    const count = this.activeCount;
    if (count === 0) {
      sphere.center.set(0, 0, 0);
      sphere.radius = 0;
      this.instanceBounds = sphere;
      return this;
    }

    const lx = local.center.x;
    const ly = local.center.y;
    const lz = local.center.z;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < count; i++) {
      const base = i * FLOATS_PER_INSTANCE;
      const x = data[base + 12] + data[base] * lx + data[base + 4] * ly + data[base + 8] * lz;
      const y = data[base + 13] + data[base + 1] * lx + data[base + 5] * ly + data[base + 9] * lz;
      const z = data[base + 14] + data[base + 2] * lx + data[base + 6] * ly + data[base + 10] * lz;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const cz = (minZ + maxZ) / 2;

    let maxRadius = 0;
    for (let i = 0; i < count; i++) {
      const base = i * FLOATS_PER_INSTANCE;
      const x = data[base + 12] + data[base] * lx + data[base + 4] * ly + data[base + 8] * lz;
      const y = data[base + 13] + data[base + 1] * lx + data[base + 5] * ly + data[base + 9] * lz;
      const z = data[base + 14] + data[base + 2] * lx + data[base + 6] * ly + data[base + 10] * lz;
      const dx = x - cx;
      const dy = y - cy;
      const dz = z - cz;
      const sx = Math.hypot(data[base], data[base + 1], data[base + 2]);
      const sy = Math.hypot(data[base + 4], data[base + 5], data[base + 6]);
      const sz = Math.hypot(data[base + 8], data[base + 9], data[base + 10]);
      const radius = Math.hypot(dx, dy, dz) + local.radius * Math.max(sx, sy, sz);
      if (radius > maxRadius) maxRadius = radius;
    }
    sphere.center.set(cx, cy, cz);
    sphere.radius = maxRadius;
    this.instanceBounds = sphere;
    return this;
  }

  /**
   * Instance model matrices are already world-space, so the cached instance
   * bounds are returned directly. Returns false until `computeBoundingSphere()`
   * has been called, which keeps the mesh visible.
   */
  override getWorldBoundingSphere(target: BoundingSphere): boolean {
    if (!this.instanceBounds) return false;
    target.copy(this.instanceBounds);
    return true;
  }

  /** Uploads the instance buffer when any instance data changed since the last upload. */
  uploadIfDirty(queue: GPUQueue): void {
    if (!this.dirty || !this.instanceBuffer) return;
    queue.writeBuffer(this.instanceBuffer, 0, this.instanceData);
    this.dirty = false;
  }

  destroy(): void {
    this.instanceBuffer?.destroy();
  }

  private assertIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.capacity) {
      throw new RangeError(
        `[wgsl-engine] Instance index must be an integer between 0 and ${this.capacity - 1}, got ${index}.`,
      );
    }
  }
}

function writeIdentity(data: Float32Array, base: number): void {
  data[base + 0] = 1;
  data[base + 5] = 1;
  data[base + 10] = 1;
  data[base + 15] = 1;
  const normalBase = base + NORMAL_OFFSET;
  data[normalBase + 0] = 1;
  data[normalBase + 5] = 1;
  data[normalBase + 10] = 1;
  data[normalBase + 15] = 1;
}
