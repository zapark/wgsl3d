import { Mat4 } from './Mat4';
import { Vec3 } from './Vec3';

/**
 * Axis-aligned bounding box defined by its `min` and `max` corners. An empty
 * box has `min = +Infinity` and `max = -Infinity` and reports `isEmpty() = true`.
 */
export class BoundingBox {
  readonly min = new Vec3(Infinity, Infinity, Infinity);
  readonly max = new Vec3(-Infinity, -Infinity, -Infinity);

  makeEmpty(): this {
    this.min.set(Infinity, Infinity, Infinity);
    this.max.set(-Infinity, -Infinity, -Infinity);
    return this;
  }

  isEmpty(): boolean {
    return this.max.x < this.min.x || this.max.y < this.min.y || this.max.z < this.min.z;
  }

  copy(box: BoundingBox): this {
    this.min.copy(box.min);
    this.max.copy(box.max);
    return this;
  }

  clone(): BoundingBox {
    return new BoundingBox().copy(this);
  }

  /**
   * Fits the box around vertex positions in an interleaved float array
   * (`stride` floats per vertex, position xyz at the start of each vertex).
   */
  setFromVertices(vertices: Float32Array, stride = 11): this {
    this.makeEmpty();
    for (let i = 0; i + 2 < vertices.length; i += stride) {
      const x = vertices[i];
      const y = vertices[i + 1];
      const z = vertices[i + 2];
      if (x < this.min.x) this.min.x = x;
      if (x > this.max.x) this.max.x = x;
      if (y < this.min.y) this.min.y = y;
      if (y > this.max.y) this.max.y = y;
      if (z < this.min.z) this.min.z = z;
      if (z > this.max.z) this.max.z = z;
    }
    return this;
  }

  /**
   * Transforms the box by an affine matrix, keeping the result axis-aligned
   * (Arvo's center/extents method). Empty boxes stay empty.
   */
  applyMatrix4(matrix: Mat4): this {
    if (this.isEmpty()) return this;
    const e = matrix.elements;
    const cx = (this.min.x + this.max.x) * 0.5;
    const cy = (this.min.y + this.max.y) * 0.5;
    const cz = (this.min.z + this.max.z) * 0.5;
    const hx = (this.max.x - this.min.x) * 0.5;
    const hy = (this.max.y - this.min.y) * 0.5;
    const hz = (this.max.z - this.min.z) * 0.5;

    const wcx = e[0] * cx + e[4] * cy + e[8] * cz + e[12];
    const wcy = e[1] * cx + e[5] * cy + e[9] * cz + e[13];
    const wcz = e[2] * cx + e[6] * cy + e[10] * cz + e[14];

    const wx = Math.abs(e[0]) * hx + Math.abs(e[4]) * hy + Math.abs(e[8]) * hz;
    const wy = Math.abs(e[1]) * hx + Math.abs(e[5]) * hy + Math.abs(e[9]) * hz;
    const wz = Math.abs(e[2]) * hx + Math.abs(e[6]) * hy + Math.abs(e[10]) * hz;

    this.min.set(wcx - wx, wcy - wy, wcz - wz);
    this.max.set(wcx + wx, wcy + wy, wcz + wz);
    return this;
  }

  getCenter(target: Vec3): Vec3 {
    if (this.isEmpty()) return target.set(0, 0, 0);
    return target.set(
      (this.min.x + this.max.x) * 0.5,
      (this.min.y + this.max.y) * 0.5,
      (this.min.z + this.max.z) * 0.5,
    );
  }

  getSize(target: Vec3): Vec3 {
    if (this.isEmpty()) return target.set(0, 0, 0);
    return target.set(this.max.x - this.min.x, this.max.y - this.min.y, this.max.z - this.min.z);
  }

  expandByPoint(point: Vec3): this {
    if (point.x < this.min.x) this.min.x = point.x;
    if (point.x > this.max.x) this.max.x = point.x;
    if (point.y < this.min.y) this.min.y = point.y;
    if (point.y > this.max.y) this.max.y = point.y;
    if (point.z < this.min.z) this.min.z = point.z;
    if (point.z > this.max.z) this.max.z = point.z;
    return this;
  }

  /** Grows this box to enclose `box`. */
  union(box: BoundingBox): this {
    if (box.isEmpty()) return this;
    if (this.isEmpty()) return this.copy(box);
    if (box.min.x < this.min.x) this.min.x = box.min.x;
    if (box.min.y < this.min.y) this.min.y = box.min.y;
    if (box.min.z < this.min.z) this.min.z = box.min.z;
    if (box.max.x > this.max.x) this.max.x = box.max.x;
    if (box.max.y > this.max.y) this.max.y = box.max.y;
    if (box.max.z > this.max.z) this.max.z = box.max.z;
    return this;
  }

  containsPoint(point: Vec3): boolean {
    return (
      !this.isEmpty() &&
      point.x >= this.min.x && point.x <= this.max.x &&
      point.y >= this.min.y && point.y <= this.max.y &&
      point.z >= this.min.z && point.z <= this.max.z
    );
  }

  intersectsSphere(center: Vec3, radius: number): boolean {
    if (this.isEmpty()) return false;
    const dx = Math.max(this.min.x - center.x, 0, center.x - this.max.x);
    const dy = Math.max(this.min.y - center.y, 0, center.y - this.max.y);
    const dz = Math.max(this.min.z - center.z, 0, center.z - this.max.z);
    return dx * dx + dy * dy + dz * dz <= radius * radius;
  }

  /** Returns true when the two boxes overlap (touching counts as overlap). */
  intersectsBox(box: BoundingBox): boolean {
    if (this.isEmpty() || box.isEmpty()) return false;
    return !(
      this.max.x < box.min.x || this.min.x > box.max.x ||
      this.max.y < box.min.y || this.min.y > box.max.y ||
      this.max.z < box.min.z || this.min.z > box.max.z
    );
  }

  /**
   * Slab test against the ray `origin + t * direction`. Returns the smallest
   * `t >= 0` at which the ray enters the box (`0` when the origin is inside),
   * or `null` when the ray misses or the box lies behind the origin.
   */
  intersectRay(origin: Vec3, direction: Vec3): number | null {
    if (this.isEmpty()) return null;
    let tMin = -Infinity;
    let tMax = Infinity;

    // X slab
    if (Math.abs(direction.x) < 1e-12) {
      if (origin.x < this.min.x || origin.x > this.max.x) return null;
    } else {
      const inv = 1 / direction.x;
      let t1 = (this.min.x - origin.x) * inv;
      let t2 = (this.max.x - origin.x) * inv;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return null;
    }

    // Y slab
    if (Math.abs(direction.y) < 1e-12) {
      if (origin.y < this.min.y || origin.y > this.max.y) return null;
    } else {
      const inv = 1 / direction.y;
      let t1 = (this.min.y - origin.y) * inv;
      let t2 = (this.max.y - origin.y) * inv;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return null;
    }

    // Z slab
    if (Math.abs(direction.z) < 1e-12) {
      if (origin.z < this.min.z || origin.z > this.max.z) return null;
    } else {
      const inv = 1 / direction.z;
      let t1 = (this.min.z - origin.z) * inv;
      let t2 = (this.max.z - origin.z) * inv;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return null;
    }

    if (tMax < 0) return null;
    return tMin >= 0 ? tMin : 0;
  }
}
