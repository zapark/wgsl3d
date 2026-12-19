import { BoundingBox } from '../math/BoundingBox';
import { BoundingSphere } from '../math/BoundingSphere';
import { BVH } from '../math/BVH';
import { createBuffer } from './createBuffer';

/** Describes which built-in primitive factory produced a geometry (used by serialization). */
export type PrimitiveGeometrySource =
  | { kind: 'box'; size: number; colored?: boolean }
  | { kind: 'sphere'; radius: number; widthSegments: number; heightSegments: number }
  | { kind: 'plane'; width: number; height: number };

export interface GeometryData {
  /** Interleaved vertex data: [x, y, z, nx, ny, nz, r, g, b, u, v] per vertex. */
  vertices: Float32Array;
  indices: Uint16Array | Uint32Array;
  /**
   * Optional skinning data: [j0, j1, j2, j3, w0, w1, w2, w3] per vertex
   * (16-bit float-friendly floats; joints are integer indices in [0, 127]).
   * Required for `SkinnedMesh` and stored in a separate vertex buffer.
   */
  skinData?: Float32Array | null;
  /** Optional description of the built-in primitive this data was generated from. */
  source?: PrimitiveGeometrySource;
}

export interface GeometryOptions extends GeometryData {
  label?: string;
}

const FLOATS_PER_VERTEX = 11;
const SKIN_FLOATS_PER_VERTEX = 8;

export class Geometry {
  /** Vertex layout matching the interleaved [position, normal, color, uv] format. */
  static readonly vertexLayout: GPUVertexBufferLayout = {
    arrayStride: FLOATS_PER_VERTEX * 4,
    attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x3' }, // position
      { shaderLocation: 1, offset: 12, format: 'float32x3' }, // normal
      { shaderLocation: 2, offset: 24, format: 'float32x3' }, // color
      { shaderLocation: 3, offset: 36, format: 'float32x2' }, // uv
    ],
  };

  /** Vertex layout for the optional skin buffer (locations 4 = joints, 5 = weights). */
  static readonly skinLayout: GPUVertexBufferLayout = {
    arrayStride: SKIN_FLOATS_PER_VERTEX * 4,
    attributes: [
      { shaderLocation: 4, offset: 0, format: 'float32x4' }, // joints
      { shaderLocation: 5, offset: 16, format: 'float32x4' }, // weights
    ],
  };

  /** CPU copy of the interleaved vertex data, used by the WebGL fallback renderer. */
  readonly vertices: Float32Array;
  /** CPU copy of the index data, used by the WebGL fallback renderer. */
  readonly indices: Uint16Array | Uint32Array;
  /** Optional CPU copy of the per-vertex skin data (8 floats per vertex), or null. */
  readonly skinData: Float32Array | null;
  /** Built-in primitive descriptor when created by a primitive factory, otherwise null. */
  readonly source: PrimitiveGeometrySource | null;
  readonly vertexBuffer: GPUBuffer | null;
  readonly indexBuffer: GPUBuffer | null;
  readonly skinBuffer: GPUBuffer | null;
  readonly vertexCount: number;
  readonly indexCount: number;
  readonly indexFormat: GPUIndexFormat;
  /** Incremented by `updateVertices()`; WebGL buffers re-upload when it changes. */
  version = 0;
  /** Local-space bounding sphere, lazily filled by `computeBoundingSphere()`. */
  boundingSphere: BoundingSphere | null = null;
  /** Local-space axis-aligned bounding box, lazily filled by `computeBoundingBox()`. */
  boundingBox: BoundingBox | null = null;
  /** Triangle BVH used by CPU ray casting, lazily filled by `computeBVH()`. */
  bvh: BVH | null = null;

  private readonly device: GPUDevice | null;

  /**
   * Pass a device to upload WebGPU buffers immediately, or `null` to keep the
   * geometry device-neutral for `WebGLRenderer` (no GPU buffers are created).
   */
  constructor(device: GPUDevice | null, options: GeometryOptions) {
    const { vertices, indices, label } = options;
    this.device = device;
    this.vertices = vertices;
    this.indices = indices;
    this.vertexCount = vertices.length / FLOATS_PER_VERTEX;
    this.indexCount = indices.length;
    this.indexFormat = indices instanceof Uint32Array ? 'uint32' : 'uint16';
    const skinData = options.skinData ?? null;
    if (skinData !== null && skinData.length !== this.vertexCount * SKIN_FLOATS_PER_VERTEX) {
      throw new Error(
        `[wgsl-engine] Geometry skinData must have ${SKIN_FLOATS_PER_VERTEX} floats per vertex (${this.vertexCount * SKIN_FLOATS_PER_VERTEX}), got ${skinData.length}.`,
      );
    }
    this.skinData = skinData;
    this.source = options.source ?? null;
    this.vertexBuffer = device
      ? createBuffer(device, vertices, GPUBufferUsage.VERTEX, label ? `${label}:vertices` : undefined)
      : null;
    this.indexBuffer = device
      ? createBuffer(device, indices, GPUBufferUsage.INDEX, label ? `${label}:indices` : undefined)
      : null;
    this.skinBuffer = device && skinData
      ? createBuffer(device, skinData, GPUBufferUsage.VERTEX, label ? `${label}:skin` : undefined)
      : null;
  }

  /**
   * Computes (once) and returns the local-space bounding sphere enclosing all
   * vertex positions. The result is cached on `boundingSphere`.
   */
  computeBoundingSphere(): BoundingSphere {
    if (this.boundingSphere) return this.boundingSphere;
    const sphere = new BoundingSphere();
    const { vertices } = this;
    if (this.vertexCount > 0) {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < vertices.length; i += FLOATS_PER_VERTEX) {
        const x = vertices[i];
        const y = vertices[i + 1];
        const z = vertices[i + 2];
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
      let maxDistSq = 0;
      for (let i = 0; i < vertices.length; i += FLOATS_PER_VERTEX) {
        const dx = vertices[i] - cx;
        const dy = vertices[i + 1] - cy;
        const dz = vertices[i + 2] - cz;
        const distSq = dx * dx + dy * dy + dz * dz;
        if (distSq > maxDistSq) maxDistSq = distSq;
      }
      sphere.center.set(cx, cy, cz);
      sphere.radius = Math.sqrt(maxDistSq);
    }
    this.boundingSphere = sphere;
    return sphere;
  }

  /**
   * Computes (once) and returns the local-space axis-aligned bounding box of
   * all vertex positions. The result is cached on `boundingBox`; geometries
   * without vertices yield an empty box.
   */
  computeBoundingBox(): BoundingBox {
    if (this.boundingBox) return this.boundingBox;
    const box = new BoundingBox().setFromVertices(this.vertices, FLOATS_PER_VERTEX);
    this.boundingBox = box;
    return box;
  }

  /**
   * Builds (once) and returns the triangle BVH over `vertices`/`indices`,
   * cached on `bvh` and reused by `Raycaster` for accelerated picking.
   */
  computeBVH(): BVH {
    if (!this.bvh) this.bvh = new BVH(this.vertices, this.indices, { stride: FLOATS_PER_VERTEX });
    return this.bvh;
  }

  /**
   * Replaces the interleaved vertex data in place (topology unchanged: the
   * new array must have the same length). The WebGPU vertex buffer is updated
   * on the device queue, cached bounds/BVH are invalidated, and `version` is
   * incremented so the WebGL fallback re-uploads the buffer on the next draw.
   */
  updateVertices(vertices: Float32Array): void {
    if (vertices.length !== this.vertices.length) {
      throw new Error(
        `[wgsl-engine] Geometry.updateVertices expects ${this.vertices.length} floats (same layout as the current vertices), got ${vertices.length}.`,
      );
    }
    if (vertices !== this.vertices) this.vertices.set(vertices);
    if (this.vertexBuffer && this.device) {
      this.device.queue.writeBuffer(this.vertexBuffer, 0, this.vertices);
    }
    this.boundingSphere = null;
    this.boundingBox = null;
    this.bvh = null;
    this.version++;
  }

  destroy(): void {
    this.vertexBuffer?.destroy();
    this.indexBuffer?.destroy();
    this.skinBuffer?.destroy();
  }
}
