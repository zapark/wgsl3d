import { Mat4 } from './Mat4';
import { Vec3 } from './Vec3';

/** Sphere bounding volume, shared by geometry bounds and frustum culling. */
export class BoundingSphere {
  readonly center = new Vec3();
  radius = 0;

  copy(sphere: BoundingSphere): this {
    this.center.copy(sphere.center);
    this.radius = sphere.radius;
    return this;
  }

  /** Transforms the sphere by an affine matrix; radius scales by the largest axis scale. */
  applyMatrix4(matrix: Mat4): this {
    const e = matrix.elements;
    const x = this.center.x;
    const y = this.center.y;
    const z = this.center.z;
    this.center.set(
      e[0] * x + e[4] * y + e[8] * z + e[12],
      e[1] * x + e[5] * y + e[9] * z + e[13],
      e[2] * x + e[6] * y + e[10] * z + e[14],
    );
    const sx = Math.hypot(e[0], e[1], e[2]);
    const sy = Math.hypot(e[4], e[5], e[6]);
    const sz = Math.hypot(e[8], e[9], e[10]);
    this.radius *= Math.max(sx, sy, sz);
    return this;
  }
}
