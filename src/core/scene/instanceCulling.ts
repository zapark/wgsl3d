import type { Vec3 } from '../math/Vec3';

/** Floats per instance in `InstancedMesh.instanceData` (model mat4 + normal mat4 + color). */
export const INSTANCE_FLOATS = 36;
/** Floats in the six normalized frustum planes `(nx, ny, nz, d)`. */
export const FRUSTUM_PLANE_FLOATS = 24;
/** Compute workgroup size used by the GPU instance culling shader. */
export const CULL_WORKGROUP_SIZE = 64;

/** Visible / culled instance counters for one `InstancedMesh`. */
export interface InstanceCullingStats {
  total: number;
  visible: number;
  culled: number;
}

/**
 * CPU fallback for per-instance frustum culling (used by `WebGLRenderer` and
 * useful for parity tests). Each active instance's transformed local bounding
 * sphere is tested against six normalized frustum planes stored as
 * `(nx, ny, nz, d)` (24 floats, inward normals). When `out` is provided the
 * visible instance records are compacted into it starting at `outOffset`
 * (each record is `INSTANCE_FLOATS` floats). Returns the visible count.
 */
export function cullInstances(
  instanceData: Float32Array,
  count: number,
  localCenter: Vec3,
  localRadius: number,
  planes: Float32Array,
  out: Float32Array | null = null,
  outOffset = 0,
): number {
  if (!Number.isInteger(count) || count < 0 || count * INSTANCE_FLOATS > instanceData.length) {
    throw new RangeError(
      `[wgsl-engine] cullInstances count ${count} exceeds instanceData capacity ${Math.floor(instanceData.length / INSTANCE_FLOATS)}.`,
    );
  }
  if (planes.length < FRUSTUM_PLANE_FLOATS) {
    throw new RangeError(
      `[wgsl-engine] cullInstances requires ${FRUSTUM_PLANE_FLOATS} frustum plane floats, got ${planes.length}.`,
    );
  }
  if (out) {
    if (!Number.isInteger(outOffset) || outOffset < 0 || outOffset + INSTANCE_FLOATS > out.length) {
      throw new RangeError(
        `[wgsl-engine] cullInstances output buffer must hold at least one instance at offset ${outOffset} (length ${out.length}).`,
      );
    }
  }

  const cx = localCenter.x;
  const cy = localCenter.y;
  const cz = localCenter.z;
  let visible = 0;
  for (let i = 0; i < count; i++) {
    const base = i * INSTANCE_FLOATS;
    const e0 = instanceData[base];
    const e1 = instanceData[base + 1];
    const e2 = instanceData[base + 2];
    const e4 = instanceData[base + 4];
    const e5 = instanceData[base + 5];
    const e6 = instanceData[base + 6];
    const e8 = instanceData[base + 8];
    const e9 = instanceData[base + 9];
    const e10 = instanceData[base + 10];
    const wx = e0 * cx + e4 * cy + e8 * cz + instanceData[base + 12];
    const wy = e1 * cx + e5 * cy + e9 * cz + instanceData[base + 13];
    const wz = e2 * cx + e6 * cy + e10 * cz + instanceData[base + 14];
    const sx = Math.hypot(e0, e1, e2);
    const sy = Math.hypot(e4, e5, e6);
    const sz = Math.hypot(e8, e9, e10);
    const radius = localRadius * Math.max(sx, sy, sz);

    let inside = true;
    for (let p = 0; p < FRUSTUM_PLANE_FLOATS; p += 4) {
      if (planes[p] * wx + planes[p + 1] * wy + planes[p + 2] * wz + planes[p + 3] < -radius) {
        inside = false;
        break;
      }
    }
    if (!inside) continue;
    if (out) {
      const dst = outOffset + visible * INSTANCE_FLOATS;
      if (dst + INSTANCE_FLOATS <= out.length) {
        for (let k = 0; k < INSTANCE_FLOATS; k++) out[dst + k] = instanceData[base + k];
      }
    }
    visible++;
  }
  return visible;
}
