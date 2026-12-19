import type { BoundingBox } from './BoundingBox';
import { Mat4 } from './Mat4';
import type { OBB } from './OBB';
import type { Vec3 } from './Vec3';

// 6 planes stored as (nx, ny, nz, d) with inward-pointing normals.
const PLANE_COUNT = 6;
const FLOATS_PER_PLANE = 4;

/**
 * View frustum extracted from a view-projection matrix, for conservative
 * sphere and AABB culling. Expects WebGPU clip space (x/y in [-w, w], z in [0, w]).
 */
export class Frustum {
  private readonly planes = new Float32Array(PLANE_COUNT * FLOATS_PER_PLANE);

  /**
   * Extracts the six clipping planes from a view-projection matrix.
   * Assumes the WebGPU depth range z ∈ [0, w].
   */
  setFromViewProjection(matrix: Mat4): this {
    const e = matrix.elements;
    // Matrix rows (column-major elements: row r, column c → e[c * 4 + r]).
    const r0x = e[0], r0y = e[4], r0z = e[8], r0w = e[12];
    const r1x = e[1], r1y = e[5], r1z = e[9], r1w = e[13];
    const r2x = e[2], r2y = e[6], r2z = e[10], r2w = e[14];
    const r3x = e[3], r3y = e[7], r3z = e[11], r3w = e[15];

    this.setPlane(0, r3x + r0x, r3y + r0y, r3z + r0z, r3w + r0w); // left:   x >= -w
    this.setPlane(1, r3x - r0x, r3y - r0y, r3z - r0z, r3w - r0w); // right:  x <=  w
    this.setPlane(2, r3x + r1x, r3y + r1y, r3z + r1z, r3w + r1w); // bottom: y >= -w
    this.setPlane(3, r3x - r1x, r3y - r1y, r3z - r1z, r3w - r1w); // top:    y <=  w
    this.setPlane(4, r2x, r2y, r2z, r2w); // near: z >= 0
    this.setPlane(5, r3x - r2x, r3y - r2y, r3z - r2z, r3w - r2w); // far: z <= w
    return this;
  }

  /**
   * Copies the six normalized planes as tightly packed `(nx, ny, nz, d)` floats
   * into `target` (24 floats), matching the GPU culling uniform layout.
   */
  copyPlanesTo(target: Float32Array): Float32Array {
    target.set(this.planes, 0);
    return target;
  }

  /** Returns true when the sphere is inside or intersects the frustum. */
  intersectsSphere(center: Vec3, radius: number): boolean {
    const p = this.planes;
    for (let i = 0; i < p.length; i += FLOATS_PER_PLANE) {
      const distance = p[i] * center.x + p[i + 1] * center.y + p[i + 2] * center.z + p[i + 3];
      if (distance < -radius) return false;
    }
    return true;
  }

  /**
   * Returns true when the axis-aligned box is inside or intersects the frustum.
   * Empty boxes are treated as always visible.
   */
  intersectsBox(box: BoundingBox): boolean {
    if (box.isEmpty()) return true;
    const p = this.planes;
    const { min, max } = box;
    for (let i = 0; i < p.length; i += FLOATS_PER_PLANE) {
      const nx = p[i];
      const ny = p[i + 1];
      const nz = p[i + 2];
      // Farthest corner along the inward plane normal; if even it lies
      // outside the plane, the whole box is outside.
      const px = nx >= 0 ? max.x : min.x;
      const py = ny >= 0 ? max.y : min.y;
      const pz = nz >= 0 ? max.z : min.z;
      if (nx * px + ny * py + nz * pz + p[i + 3] < 0) return false;
    }
    return true;
  }

  /**
   * Returns true when the oriented box is inside or intersects the frustum.
   * Empty OBBs are treated as always visible.
   */
  intersectsOBB(obb: OBB): boolean {
    if (obb.isEmpty()) return true;
    const p = this.planes;
    const { center, halfSize, axes } = obb;
    for (let i = 0; i < p.length; i += FLOATS_PER_PLANE) {
      const nx = p[i];
      const ny = p[i + 1];
      const nz = p[i + 2];
      const distance = nx * center.x + ny * center.y + nz * center.z + p[i + 3];
      const radius =
        halfSize.x * Math.abs(nx * axes[0].x + ny * axes[0].y + nz * axes[0].z) +
        halfSize.y * Math.abs(nx * axes[1].x + ny * axes[1].y + nz * axes[1].z) +
        halfSize.z * Math.abs(nx * axes[2].x + ny * axes[2].y + nz * axes[2].z);
      if (distance + radius < 0) return false;
    }
    return true;
  }

  private setPlane(index: number, a: number, b: number, c: number, d: number): void {
    const length = Math.hypot(a, b, c) || 1;
    const offset = index * FLOATS_PER_PLANE;
    this.planes[offset] = a / length;
    this.planes[offset + 1] = b / length;
    this.planes[offset + 2] = c / length;
    this.planes[offset + 3] = d / length;
  }
}
