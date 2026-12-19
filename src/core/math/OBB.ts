import type { BoundingBox } from './BoundingBox';
import type { Mat4 } from './Mat4';
import { Vec3 } from './Vec3';

const AXIS_EPSILON = 1e-12;

function satSeparated(
  centerA: Vec3,
  halfA: Vec3,
  axesA: readonly [Vec3, Vec3, Vec3],
  centerB: Vec3,
  halfB: Vec3,
  axesB: readonly [Vec3, Vec3, Vec3],
): boolean {
  const dx = centerB.x - centerA.x;
  const dy = centerB.y - centerA.y;
  const dz = centerB.z - centerA.z;
  const testAxis = (x: number, y: number, z: number): boolean => {
    const lenSq = x * x + y * y + z * z;
    if (lenSq < AXIS_EPSILON) return false;
    const dist = Math.abs(dx * x + dy * y + dz * z);
    const rA =
      halfA.x * Math.abs(axesA[0].x * x + axesA[0].y * y + axesA[0].z * z) +
      halfA.y * Math.abs(axesA[1].x * x + axesA[1].y * y + axesA[1].z * z) +
      halfA.z * Math.abs(axesA[2].x * x + axesA[2].y * y + axesA[2].z * z);
    const rB =
      halfB.x * Math.abs(axesB[0].x * x + axesB[0].y * y + axesB[0].z * z) +
      halfB.y * Math.abs(axesB[1].x * x + axesB[1].y * y + axesB[1].z * z) +
      halfB.z * Math.abs(axesB[2].x * x + axesB[2].y * y + axesB[2].z * z);
    return dist > rA + rB;
  };
  for (let i = 0; i < 3; i++) {
    const a = axesA[i];
    if (testAxis(a.x, a.y, a.z)) return true;
  }
  for (let i = 0; i < 3; i++) {
    const b = axesB[i];
    if (testAxis(b.x, b.y, b.z)) return true;
  }
  for (let i = 0; i < 3; i++) {
    const a = axesA[i];
    for (let j = 0; j < 3; j++) {
      const b = axesB[j];
      const cx = a.y * b.z - a.z * b.y;
      const cy = a.z * b.x - a.x * b.z;
      const cz = a.x * b.y - a.y * b.x;
      if (testAxis(cx, cy, cz)) return true;
    }
  }
  return false;
}

/**
 * Oriented bounding box: `center ± halfSize.x * axes[0] ± halfSize.y * axes[1]
 * ± halfSize.z * axes[2]` with orthonormal axes. An OBB is empty when any
 * half-size component is negative.
 */
export class OBB {
  readonly center = new Vec3();
  readonly halfSize = new Vec3(-1, -1, -1);
  readonly axes: [Vec3, Vec3, Vec3] = [new Vec3(1, 0, 0), new Vec3(0, 1, 0), new Vec3(0, 0, 1)];

  makeEmpty(): this {
    this.center.set(0, 0, 0);
    this.halfSize.set(-1, -1, -1);
    this.axes[0].set(1, 0, 0);
    this.axes[1].set(0, 1, 0);
    this.axes[2].set(0, 0, 1);
    return this;
  }

  isEmpty(): boolean {
    return this.halfSize.x < 0 || this.halfSize.y < 0 || this.halfSize.z < 0;
  }

  copy(obb: OBB): this {
    this.center.copy(obb.center);
    this.halfSize.copy(obb.halfSize);
    this.axes[0].copy(obb.axes[0]);
    this.axes[1].copy(obb.axes[1]);
    this.axes[2].copy(obb.axes[2]);
    return this;
  }

  clone(): OBB {
    return new OBB().copy(this);
  }

  /** Fits the OBB around an axis-aligned box; an empty box yields an empty OBB. */
  setFromBoundingBox(box: BoundingBox): this {
    this.axes[0].set(1, 0, 0);
    this.axes[1].set(0, 1, 0);
    this.axes[2].set(0, 0, 1);
    if (box.isEmpty()) {
      this.makeEmpty();
      return this;
    }
    box.getCenter(this.center);
    this.halfSize.set(
      (box.max.x - box.min.x) * 0.5,
      (box.max.y - box.min.y) * 0.5,
      (box.max.z - box.min.z) * 0.5,
    );
    return this;
  }

  /**
   * Transforms the OBB by an affine matrix. The axes rotate and the half-sizes
   * scale by the length of each transformed axis, so matrices with shear
   * distort the box instead of producing a tight fit. Empty OBBs stay empty.
   */
  applyMatrix4(matrix: Mat4): this {
    if (this.isEmpty()) return this;
    const e = matrix.elements;
    const { center, halfSize, axes } = this;
    const cx = center.x;
    const cy = center.y;
    const cz = center.z;
    center.set(
      e[0] * cx + e[4] * cy + e[8] * cz + e[12],
      e[1] * cx + e[5] * cy + e[9] * cz + e[13],
      e[2] * cx + e[6] * cy + e[10] * cz + e[14],
    );
    const half = [halfSize.x, halfSize.y, halfSize.z];
    for (let i = 0; i < 3; i++) {
      const axis = axes[i];
      const ax = axis.x;
      const ay = axis.y;
      const az = axis.z;
      const tx = e[0] * ax + e[4] * ay + e[8] * az;
      const ty = e[1] * ax + e[5] * ay + e[9] * az;
      const tz = e[2] * ax + e[6] * ay + e[10] * az;
      const len = Math.hypot(tx, ty, tz);
      if (len > AXIS_EPSILON) {
        axis.set(tx / len, ty / len, tz / len);
        half[i] *= len;
      } else {
        half[i] = 0;
      }
    }
    halfSize.set(half[0], half[1], half[2]);
    return this;
  }

  /** Writes the full extents (2 × half-size) into `target`; empty OBBs yield zero. */
  getSize(target: Vec3): Vec3 {
    if (this.isEmpty()) return target.set(0, 0, 0);
    return target.set(this.halfSize.x * 2, this.halfSize.y * 2, this.halfSize.z * 2);
  }

  containsPoint(point: Vec3): boolean {
    if (this.isEmpty()) return false;
    const dx = point.x - this.center.x;
    const dy = point.y - this.center.y;
    const dz = point.z - this.center.z;
    for (let i = 0; i < 3; i++) {
      const axis = this.axes[i];
      const h = i === 0 ? this.halfSize.x : i === 1 ? this.halfSize.y : this.halfSize.z;
      if (Math.abs(dx * axis.x + dy * axis.y + dz * axis.z) > h) return false;
    }
    return true;
  }

  intersectsSphere(center: Vec3, radius: number): boolean {
    if (this.isEmpty()) return false;
    const dx = center.x - this.center.x;
    const dy = center.y - this.center.y;
    const dz = center.z - this.center.z;
    let closestX = this.center.x;
    let closestY = this.center.y;
    let closestZ = this.center.z;
    for (let i = 0; i < 3; i++) {
      const axis = this.axes[i];
      const h = i === 0 ? this.halfSize.x : i === 1 ? this.halfSize.y : this.halfSize.z;
      let projection = dx * axis.x + dy * axis.y + dz * axis.z;
      if (projection > h) projection = h;
      else if (projection < -h) projection = -h;
      closestX += axis.x * projection;
      closestY += axis.y * projection;
      closestZ += axis.z * projection;
    }
    const ex = center.x - closestX;
    const ey = center.y - closestY;
    const ez = center.z - closestZ;
    return ex * ex + ey * ey + ez * ez <= radius * radius;
  }

  /** Returns true when this OBB overlaps the axis-aligned box (touching counts). */
  intersectsBox(box: BoundingBox): boolean {
    if (this.isEmpty() || box.isEmpty()) return false;
    boxScratch.center.set(
      (box.min.x + box.max.x) * 0.5,
      (box.min.y + box.max.y) * 0.5,
      (box.min.z + box.max.z) * 0.5,
    );
    boxScratch.halfSize.set(
      (box.max.x - box.min.x) * 0.5,
      (box.max.y - box.min.y) * 0.5,
      (box.max.z - box.min.z) * 0.5,
    );
    return this.intersectsOBB(boxScratch);
  }

  /** Returns true when the two OBBs overlap (touching counts as overlap). */
  intersectsOBB(other: OBB): boolean {
    if (this.isEmpty() || other.isEmpty()) return false;
    return !satSeparated(
      this.center, this.halfSize, this.axes,
      other.center, other.halfSize, other.axes,
    );
  }

  /**
   * Slab test against the ray `origin + t * direction`. Returns the smallest
   * `t >= 0` at which the ray enters the OBB (`0` when the origin is inside),
   * or `null` when the ray misses or the OBB lies behind the origin.
   */
  intersectRay(origin: Vec3, direction: Vec3): number | null {
    if (this.isEmpty()) return null;
    const dx = origin.x - this.center.x;
    const dy = origin.y - this.center.y;
    const dz = origin.z - this.center.z;
    let tMin = -Infinity;
    let tMax = Infinity;
    for (let i = 0; i < 3; i++) {
      const axis = this.axes[i];
      const h = i === 0 ? this.halfSize.x : i === 1 ? this.halfSize.y : this.halfSize.z;
      const o = dx * axis.x + dy * axis.y + dz * axis.z;
      const d = direction.x * axis.x + direction.y * axis.y + direction.z * axis.z;
      if (Math.abs(d) < AXIS_EPSILON) {
        if (o < -h || o > h) return null;
        continue;
      }
      const inv = 1 / d;
      let t1 = (-h - o) * inv;
      let t2 = (h - o) * inv;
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

  /** Writes the smallest axis-aligned box enclosing this OBB into `target`. */
  toBoundingBox(target: BoundingBox): BoundingBox {
    if (this.isEmpty()) return target.makeEmpty();
    const [ax, ay, az] = this.axes;
    const h = this.halfSize;
    const ex = h.x * Math.abs(ax.x) + h.y * Math.abs(ay.x) + h.z * Math.abs(az.x);
    const ey = h.x * Math.abs(ax.y) + h.y * Math.abs(ay.y) + h.z * Math.abs(az.y);
    const ez = h.x * Math.abs(ax.z) + h.y * Math.abs(ay.z) + h.z * Math.abs(az.z);
    target.min.set(this.center.x - ex, this.center.y - ey, this.center.z - ez);
    target.max.set(this.center.x + ex, this.center.y + ey, this.center.z + ez);
    return target;
  }
}

// Shared axis-aligned OBB used by `intersectsBox`; never escapes the call.
const boxScratch = new OBB();
boxScratch.halfSize.set(0, 0, 0);
