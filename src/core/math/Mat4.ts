import type { Vec3 } from './Vec3';

const scratch = new Float32Array(16);

/**
 * 4x4 matrix stored column-major (`elements[column * 4 + row]`), matching
 * WGSL `mat4x4<f32>` memory layout so matrices can be uploaded directly.
 */
export class Mat4 {
  readonly elements = new Float32Array(16);

  constructor() {
    this.identity();
  }

  identity(): this {
    const e = this.elements;
    e[0] = 1; e[1] = 0; e[2] = 0; e[3] = 0;
    e[4] = 0; e[5] = 1; e[6] = 0; e[7] = 0;
    e[8] = 0; e[9] = 0; e[10] = 1; e[11] = 0;
    e[12] = 0; e[13] = 0; e[14] = 0; e[15] = 1;
    return this;
  }

  copy(m: Mat4): this {
    this.elements.set(m.elements);
    return this;
  }

  /** Sets this matrix to a * b. */
  multiplyMatrices(a: Mat4, b: Mat4): this {
    const ae = a.elements;
    const be = b.elements;
    for (let col = 0; col < 4; col++) {
      const b0 = be[col * 4];
      const b1 = be[col * 4 + 1];
      const b2 = be[col * 4 + 2];
      const b3 = be[col * 4 + 3];
      scratch[col * 4] = ae[0] * b0 + ae[4] * b1 + ae[8] * b2 + ae[12] * b3;
      scratch[col * 4 + 1] = ae[1] * b0 + ae[5] * b1 + ae[9] * b2 + ae[13] * b3;
      scratch[col * 4 + 2] = ae[2] * b0 + ae[6] * b1 + ae[10] * b2 + ae[14] * b3;
      scratch[col * 4 + 3] = ae[3] * b0 + ae[7] * b1 + ae[11] * b2 + ae[15] * b3;
    }
    this.elements.set(scratch);
    return this;
  }

  /** Sets this matrix to this * m. */
  multiply(m: Mat4): this {
    return this.multiplyMatrices(this, m);
  }

  /**
   * Sets this matrix to T * R * S.
   * `rotation` holds Euler angles in radians applied in X → Y → Z order
   * (R = Rz · Ry · Rx: rotate around X first, then Y, then Z).
   */
  compose(position: Vec3, rotation: Vec3, scale: Vec3): this {
    const cx = Math.cos(rotation.x), sx = Math.sin(rotation.x);
    const cy = Math.cos(rotation.y), sy = Math.sin(rotation.y);
    const cz = Math.cos(rotation.z), sz = Math.sin(rotation.z);

    const r00 = cz * cy;
    const r01 = cz * sy * sx - sz * cx;
    const r02 = cz * sy * cx + sz * sx;
    const r10 = sz * cy;
    const r11 = sz * sy * sx + cz * cx;
    const r12 = sz * sy * cx - cz * sx;
    const r20 = -sy;
    const r21 = cy * sx;
    const r22 = cy * cx;

    const e = this.elements;
    e[0] = r00 * scale.x;
    e[1] = r10 * scale.x;
    e[2] = r20 * scale.x;
    e[3] = 0;
    e[4] = r01 * scale.y;
    e[5] = r11 * scale.y;
    e[6] = r21 * scale.y;
    e[7] = 0;
    e[8] = r02 * scale.z;
    e[9] = r12 * scale.z;
    e[10] = r22 * scale.z;
    e[11] = 0;
    e[12] = position.x;
    e[13] = position.y;
    e[14] = position.z;
    e[15] = 1;
    return this;
  }

  /**
   * Decomposes an affine TRS matrix (as produced by `compose`) into position,
   * X → Y → Z Euler rotation and per-axis scale. A negative determinant is
   * folded into `scale.x`.
   */
  decompose(position: Vec3, rotation: Vec3, scale: Vec3): this {
    const e = this.elements;
    let sx = Math.hypot(e[0], e[1], e[2]);
    const sy = Math.hypot(e[4], e[5], e[6]);
    const sz = Math.hypot(e[8], e[9], e[10]);
    const det = e[0] * (e[5] * e[10] - e[6] * e[9]) - e[4] * (e[1] * e[10] - e[2] * e[9]) + e[8] * (e[1] * e[6] - e[2] * e[5]);
    if (det < 0) sx = -sx;
    const invSx = sx !== 0 ? 1 / sx : 0;
    const invSy = sy !== 0 ? 1 / sy : 0;
    const invSz = sz !== 0 ? 1 / sz : 0;
    // Rotation matrix entries after removing scale.
    const r00 = e[0] * invSx, r10 = e[1] * invSx, r20 = e[2] * invSx;
    const r11 = e[5] * invSy, r21 = e[6] * invSy;
    const r12 = e[9] * invSz, r22 = e[10] * invSz;

    const clampedR20 = Math.min(1, Math.max(-1, -r20));
    const y = Math.asin(clampedR20);
    let x: number;
    let z: number;
    if (Math.abs(r20) < 0.9999999) {
      x = Math.atan2(r21, r22);
      z = Math.atan2(r10, r00);
    } else {
      x = Math.atan2(-r12, r11);
      z = 0;
    }
    position.set(e[12], e[13], e[14]);
    rotation.set(x, y, z);
    scale.set(sx, sy, sz);
    return this;
  }

  /**
   * Right-handed perspective projection for WebGPU clip space (z in [0, 1]).
   * `fovYRadians` is the vertical field of view.
   */
  perspective(fovYRadians: number, aspect: number, near: number, far: number): this {
    const f = 1 / Math.tan(fovYRadians / 2);
    const nf = 1 / (near - far);

    const e = this.elements;
    e[0] = f / aspect;
    e[1] = 0;
    e[2] = 0;
    e[3] = 0;
    e[4] = 0;
    e[5] = f;
    e[6] = 0;
    e[7] = 0;
    e[8] = 0;
    e[9] = 0;
    e[10] = far * nf;
    e[11] = -1;
    e[12] = 0;
    e[13] = 0;
    e[14] = far * near * nf;
    e[15] = 0;
    return this;
  }

  /**
   * Right-handed orthographic projection for WebGPU clip space (z in [0, 1]).
   * `near` / `far` are positive view-space distances along -Z.
   */
  orthographic(left: number, right: number, bottom: number, top: number, near: number, far: number): this {
    const lr = 1 / (left - right);
    const bt = 1 / (top - bottom);
    const nf = 1 / (near - far);

    const e = this.elements;
    e[0] = -2 * lr;
    e[1] = 0;
    e[2] = 0;
    e[3] = 0;
    e[4] = 0;
    e[5] = 2 * bt;
    e[6] = 0;
    e[7] = 0;
    e[8] = 0;
    e[9] = 0;
    e[10] = nf;
    e[11] = 0;
    e[12] = (left + right) * lr;
    e[13] = -(top + bottom) * bt;
    e[14] = near * nf;
    e[15] = 1;
    return this;
  }

  /**
   * Sets this matrix to its general 4x4 inverse. A singular matrix
   * (determinant 0) is left unchanged.
   */
  invert(): this {
    const e = this.elements;
    const a00 = e[0], a01 = e[1], a02 = e[2], a03 = e[3];
    const a10 = e[4], a11 = e[5], a12 = e[6], a13 = e[7];
    const a20 = e[8], a21 = e[9], a22 = e[10], a23 = e[11];
    const a30 = e[12], a31 = e[13], a32 = e[14], a33 = e[15];

    const b00 = a00 * a11 - a01 * a10;
    const b01 = a00 * a12 - a02 * a10;
    const b02 = a00 * a13 - a03 * a10;
    const b03 = a01 * a12 - a02 * a11;
    const b04 = a01 * a13 - a03 * a11;
    const b05 = a02 * a13 - a03 * a12;
    const b06 = a20 * a31 - a21 * a30;
    const b07 = a20 * a32 - a22 * a30;
    const b08 = a20 * a33 - a23 * a30;
    const b09 = a21 * a32 - a22 * a31;
    const b10 = a21 * a33 - a23 * a31;
    const b11 = a22 * a33 - a23 * a32;

    const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (det === 0) return this;
    const inv = 1 / det;

    e[0] = (a11 * b11 - a12 * b10 + a13 * b09) * inv;
    e[1] = (a02 * b10 - a01 * b11 - a03 * b09) * inv;
    e[2] = (a31 * b05 - a32 * b04 + a33 * b03) * inv;
    e[3] = (a22 * b04 - a21 * b05 - a23 * b03) * inv;
    e[4] = (a12 * b08 - a10 * b11 - a13 * b07) * inv;
    e[5] = (a00 * b11 - a02 * b08 + a03 * b07) * inv;
    e[6] = (a32 * b02 - a30 * b05 - a33 * b01) * inv;
    e[7] = (a20 * b05 - a22 * b02 + a23 * b01) * inv;
    e[8] = (a10 * b10 - a11 * b08 + a13 * b06) * inv;
    e[9] = (a01 * b08 - a00 * b10 - a03 * b06) * inv;
    e[10] = (a30 * b04 - a31 * b02 + a33 * b00) * inv;
    e[11] = (a21 * b02 - a20 * b04 - a23 * b00) * inv;
    e[12] = (a11 * b07 - a10 * b09 - a12 * b06) * inv;
    e[13] = (a00 * b09 - a01 * b07 + a02 * b06) * inv;
    e[14] = (a31 * b01 - a30 * b03 - a32 * b00) * inv;
    e[15] = (a20 * b03 - a21 * b01 + a22 * b00) * inv;
    return this;
  }

  /**
   * Sets this matrix to the inverse-transpose of the upper-left 3x3 of
   * `model`: the matrix that transforms normals from local to world space.
   */
  normalMatrixFrom(model: Mat4): this {
    const m = model.elements;
    const a00 = m[0], a10 = m[1], a20 = m[2];
    const a01 = m[4], a11 = m[5], a21 = m[6];
    const a02 = m[8], a12 = m[9], a22 = m[10];

    // Cofactor matrix of the upper-left 3x3 (inverse-transpose = cofactor / det).
    const c00 = a11 * a22 - a12 * a21;
    const c01 = a12 * a20 - a10 * a22;
    const c02 = a10 * a21 - a11 * a20;
    const c10 = a02 * a21 - a01 * a22;
    const c11 = a00 * a22 - a02 * a20;
    const c12 = a01 * a20 - a00 * a21;
    const c20 = a01 * a12 - a02 * a11;
    const c21 = a02 * a10 - a00 * a12;
    const c22 = a00 * a11 - a01 * a10;

    const det = a00 * c00 + a01 * c01 + a02 * c02;
    if (Math.abs(det) < 1e-12) {
      return this.identity();
    }
    const inv = 1 / det;
    const e = this.elements;
    e[0] = c00 * inv; e[1] = c10 * inv; e[2] = c20 * inv; e[3] = 0;
    e[4] = c01 * inv; e[5] = c11 * inv; e[6] = c21 * inv; e[7] = 0;
    e[8] = c02 * inv; e[9] = c12 * inv; e[10] = c22 * inv; e[11] = 0;
    e[12] = 0; e[13] = 0; e[14] = 0; e[15] = 1;
    return this;
  }

  /** Right-handed view matrix looking from `eye` toward `target`. */
  lookAt(eye: Vec3, target: Vec3, up: Vec3): this {
    // Camera basis: z points from target back to eye, x is right, y is up.
    let zx = eye.x - target.x;
    let zy = eye.y - target.y;
    let zz = eye.z - target.z;
    let len = Math.hypot(zx, zy, zz);
    if (len === 0) {
      zx = 0; zy = 0; zz = 1; len = 1;
    }
    zx /= len; zy /= len; zz /= len;

    let x0 = up.y * zz - up.z * zy;
    let x1 = up.z * zx - up.x * zz;
    let x2 = up.x * zy - up.y * zx;
    len = Math.hypot(x0, x1, x2);
    if (len === 0) {
      // `up` is parallel to the view direction; pick an arbitrary perpendicular axis.
      x0 = 1; x1 = 0; x2 = 0;
    } else {
      x0 /= len; x1 /= len; x2 /= len;
    }

    const y0 = zy * x2 - zz * x1;
    const y1 = zz * x0 - zx * x2;
    const y2 = zx * x1 - zy * x0;

    const e = this.elements;
    e[0] = x0; e[1] = y0; e[2] = zx; e[3] = 0;
    e[4] = x1; e[5] = y1; e[6] = zy; e[7] = 0;
    e[8] = x2; e[9] = y2; e[10] = zz; e[11] = 0;
    e[12] = -(x0 * eye.x + x1 * eye.y + x2 * eye.z);
    e[13] = -(y0 * eye.x + y1 * eye.y + y2 * eye.z);
    e[14] = -(zx * eye.x + zy * eye.y + zz * eye.z);
    e[15] = 1;
    return this;
  }
}
