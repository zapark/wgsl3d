/** Normalizes the quaternion stored at `offset` in place; degenerate input becomes identity. */
export function normalizeQuaternion(q: Float32Array, offset = 0): void {
  const x = q[offset]!;
  const y = q[offset + 1]!;
  const z = q[offset + 2]!;
  const w = q[offset + 3]!;
  const length = Math.hypot(x, y, z, w);
  if (length > 1e-8) {
    q[offset] = x / length;
    q[offset + 1] = y / length;
    q[offset + 2] = z / length;
    q[offset + 3] = w / length;
  } else {
    q[offset] = 0;
    q[offset + 1] = 0;
    q[offset + 2] = 0;
    q[offset + 3] = 1;
  }
}

/**
 * Spherical linear interpolation between quaternions `a` (at `aOffset`) and
 * `b` (at `bOffset`) written to `out` at `outOffset`. Inputs are normalized,
 * the shorter arc is chosen and the result is normalized.
 */
export function slerpQuaternion(
  a: ArrayLike<number>,
  aOffset: number,
  b: ArrayLike<number>,
  bOffset: number,
  t: number,
  out: Float32Array,
  outOffset: number,
): void {
  let ax = a[aOffset]!;
  let ay = a[aOffset + 1]!;
  let az = a[aOffset + 2]!;
  let aw = a[aOffset + 3]!;
  let bx = b[bOffset]!;
  let by = b[bOffset + 1]!;
  let bz = b[bOffset + 2]!;
  let bw = b[bOffset + 3]!;
  const al = Math.hypot(ax, ay, az, aw);
  if (al > 1e-8) {
    ax /= al; ay /= al; az /= al; aw /= al;
  } else {
    ax = 0; ay = 0; az = 0; aw = 1;
  }
  const bl = Math.hypot(bx, by, bz, bw);
  if (bl > 1e-8) {
    bx /= bl; by /= bl; bz /= bl; bw /= bl;
  } else {
    bx = 0; by = 0; bz = 0; bw = 1;
  }
  let dot = ax * bx + ay * by + az * bz + aw * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx; by = -by; bz = -bz; bw = -bw;
  }
  let s0: number;
  let s1: number;
  if (dot > 0.9995) {
    s0 = 1 - t;
    s1 = t;
  } else {
    const theta = Math.acos(Math.min(1, dot));
    const sinTheta = Math.sin(theta);
    s0 = Math.sin((1 - t) * theta) / sinTheta;
    s1 = Math.sin(t * theta) / sinTheta;
  }
  let ox = s0 * ax + s1 * bx;
  let oy = s0 * ay + s1 * by;
  let oz = s0 * az + s1 * bz;
  let ow = s0 * aw + s1 * bw;
  const ol = Math.hypot(ox, oy, oz, ow);
  if (ol > 1e-8) {
    ox /= ol; oy /= ol; oz /= ol; ow /= ol;
  } else {
    ox = 0; oy = 0; oz = 0; ow = 1;
  }
  out[outOffset] = ox;
  out[outOffset + 1] = oy;
  out[outOffset + 2] = oz;
  out[outOffset + 3] = ow;
}

/** Converts X → Y → Z Euler angles (R = Rz · Ry · Rx) to a quaternion `[x, y, z, w]`. */
export function quaternionFromEulerXYZ(x: number, y: number, z: number): [number, number, number, number] {
  const hx = x * 0.5;
  const hy = y * 0.5;
  const hz = z * 0.5;
  const sx = Math.sin(hx), cx = Math.cos(hx);
  const sy = Math.sin(hy), cy = Math.cos(hy);
  const sz = Math.sin(hz), cz = Math.cos(hz);
  // q = qz * qy * qx
  const qx = cz * cy * sx - sz * sy * cx;
  const qy = cz * sy * cx + sz * cy * sx;
  const qz = sz * cy * cx - cz * sy * sx;
  const qw = cz * cy * cx + sz * sy * sx;
  return [qx, qy, qz, qw];
}

/** Returns the Hamilton product `a * b` of two quaternions `[x, y, z, w]`. */
export function multiplyQuaternions(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
): [number, number, number, number] {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3];
  const bx = b[0], by = b[1], bz = b[2], bw = b[3];
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/** Builds a unit quaternion `[x, y, z, w]` for a rotation of `angle` radians around the axis `(ax, ay, az)`. */
export function quaternionFromAxisAngle(
  ax: number,
  ay: number,
  az: number,
  angle: number,
): [number, number, number, number] {
  const length = Math.hypot(ax, ay, az);
  if (!(length > 1e-8)) return [0, 0, 0, 1];
  const half = angle * 0.5;
  const s = Math.sin(half) / length;
  return [ax * s, ay * s, az * s, Math.cos(half)];
}

/**
 * Converts the quaternion `(x, y, z, w)` to Euler angles in X → Y → Z order
 * (R = Rz · Ry · Rx) matching `Mat4.compose`.
 */
export function quaternionToEulerXYZ(
  x: number,
  y: number,
  z: number,
  w: number,
  out: { x: number; y: number; z: number },
): void {
  const r00 = 1 - 2 * (y * y + z * z);
  const r10 = 2 * (x * y + z * w);
  const r20 = 2 * (x * z - y * w);
  const r11 = 1 - 2 * (x * x + z * z);
  const r21 = 2 * (y * z + x * w);
  const r22 = 1 - 2 * (x * x + y * y);
  const r12 = 2 * (y * z - x * w);
  const ey = Math.asin(Math.min(1, Math.max(-1, -r20)));
  let ex: number;
  let ez: number;
  if (Math.abs(r20) < 0.9999999) {
    ex = Math.atan2(r21, r22);
    ez = Math.atan2(r10, r00);
  } else {
    ex = Math.atan2(-r12, r11);
    ez = 0;
  }
  out.x = ex;
  out.y = ey;
  out.z = ez;
}
