import type { Vec3 } from './Vec3';

export interface BVHOptions {
  /** Floats per vertex in `vertices`; positions xyz are read from the start of each vertex. Defaults to 11. */
  stride?: number;
  /** Maximum triangles stored in one leaf node. Defaults to 4. */
  maxLeafTriangles?: number;
}

export interface BVHRayHit {
  /** Zero-based triangle index (face index in the geometry's index buffer). */
  faceIndex: number;
  /** Distance along the ray: `origin + distance * direction` hits the triangle. */
  distance: number;
}

interface BuildContext {
  maxLeafTriangles: number;
  order: number[];
  triBounds: Float64Array;
  triCentroids: Float64Array;
  nodeBounds: number[];
  nodeLeft: number[];
  nodeRight: number[];
  nodeFirst: number[];
  nodeCount: number[];
}

const SLAB_EPSILON = 1e-12;

function buildNode(ctx: BuildContext, start: number, end: number): number {
  const node = ctx.nodeCount.length;
  ctx.nodeBounds.push(Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity);
  ctx.nodeLeft.push(-1);
  ctx.nodeRight.push(-1);
  ctx.nodeFirst.push(-1);
  ctx.nodeCount.push(0);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
  let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;
  for (let i = start; i < end; i++) {
    const face = ctx.order[i];
    const b = face * 6;
    if (ctx.triBounds[b] < minX) minX = ctx.triBounds[b];
    if (ctx.triBounds[b + 1] < minY) minY = ctx.triBounds[b + 1];
    if (ctx.triBounds[b + 2] < minZ) minZ = ctx.triBounds[b + 2];
    if (ctx.triBounds[b + 3] > maxX) maxX = ctx.triBounds[b + 3];
    if (ctx.triBounds[b + 4] > maxY) maxY = ctx.triBounds[b + 4];
    if (ctx.triBounds[b + 5] > maxZ) maxZ = ctx.triBounds[b + 5];
    const c = face * 3;
    if (ctx.triCentroids[c] < cMinX) cMinX = ctx.triCentroids[c];
    if (ctx.triCentroids[c + 1] < cMinY) cMinY = ctx.triCentroids[c + 1];
    if (ctx.triCentroids[c + 2] < cMinZ) cMinZ = ctx.triCentroids[c + 2];
    if (ctx.triCentroids[c] > cMaxX) cMaxX = ctx.triCentroids[c];
    if (ctx.triCentroids[c + 1] > cMaxY) cMaxY = ctx.triCentroids[c + 1];
    if (ctx.triCentroids[c + 2] > cMaxZ) cMaxZ = ctx.triCentroids[c + 2];
  }
  const o = node * 6;
  ctx.nodeBounds[o] = minX;
  ctx.nodeBounds[o + 1] = minY;
  ctx.nodeBounds[o + 2] = minZ;
  ctx.nodeBounds[o + 3] = maxX;
  ctx.nodeBounds[o + 4] = maxY;
  ctx.nodeBounds[o + 5] = maxZ;

  const count = end - start;
  if (count <= ctx.maxLeafTriangles) {
    ctx.nodeFirst[node] = start;
    ctx.nodeCount[node] = count;
    return node;
  }

  const extentX = cMaxX - cMinX;
  const extentY = cMaxY - cMinY;
  const extentZ = cMaxZ - cMinZ;
  const axis = extentX >= extentY && extentX >= extentZ ? 0 : extentY >= extentZ ? 1 : 2;
  if (Math.max(extentX, extentY, extentZ) <= 0) {
    // All centroids coincide; splitting cannot separate them.
    ctx.nodeFirst[node] = start;
    ctx.nodeCount[node] = count;
    return node;
  }

  const sorted = ctx.order.slice(start, end).sort(
    (a, b) => ctx.triCentroids[a * 3 + axis] - ctx.triCentroids[b * 3 + axis] || a - b,
  );
  for (let i = 0; i < count; i++) ctx.order[start + i] = sorted[i];
  const mid = start + (count >> 1);
  ctx.nodeLeft[node] = buildNode(ctx, start, mid);
  ctx.nodeRight[node] = buildNode(ctx, mid, end);
  return node;
}

/**
 * Axis-aligned bounding volume hierarchy over a geometry's triangles (CPU
 * ray-casting acceleration). Built with median splits along the longest
 * centroid extent; leaves hold up to `maxLeafTriangles` triangles.
 */
export class BVH {
  /** Number of BVH nodes (internal + leaf); 0 for geometries without triangles. */
  readonly nodeCount: number;
  /** Number of triangles indexed by this BVH. */
  readonly triangleCount: number;

  private readonly vertices: Float32Array;
  private readonly indices: ArrayLike<number>;
  private readonly stride: number;
  private readonly order: ArrayLike<number>;
  private readonly nodeBounds: Float64Array;
  private readonly nodeLeft: Int32Array;
  private readonly nodeRight: Int32Array;
  private readonly nodeFirst: Int32Array;
  private readonly leafCounts: Int32Array;
  private boxEnter = 0;

  constructor(vertices: Float32Array, indices: ArrayLike<number>, options: BVHOptions = {}) {
    this.vertices = vertices;
    this.indices = indices;
    this.stride = options.stride ?? 11;
    const maxLeafTriangles = Math.max(1, options.maxLeafTriangles ?? 4);
    this.triangleCount = Math.floor(indices.length / 3);
    if (this.triangleCount === 0) {
      this.order = new Uint32Array(0);
      this.nodeBounds = new Float64Array(0);
      this.nodeLeft = new Int32Array(0);
      this.nodeRight = new Int32Array(0);
      this.nodeFirst = new Int32Array(0);
      this.leafCounts = new Int32Array(0);
      this.nodeCount = 0;
      return;
    }

    const { stride } = this;
    const order: number[] = new Array(this.triangleCount);
    const triBounds = new Float64Array(this.triangleCount * 6);
    const triCentroids = new Float64Array(this.triangleCount * 3);
    for (let face = 0; face < this.triangleCount; face++) {
      order[face] = face;
      const a = indices[face * 3] * stride;
      const b = indices[face * 3 + 1] * stride;
      const c = indices[face * 3 + 2] * stride;
      const ax = vertices[a], ay = vertices[a + 1], az = vertices[a + 2];
      const bx = vertices[b], by = vertices[b + 1], bz = vertices[b + 2];
      const cx = vertices[c], cy = vertices[c + 1], cz = vertices[c + 2];
      const minX = Math.min(ax, bx, cx);
      const minY = Math.min(ay, by, cy);
      const minZ = Math.min(az, bz, cz);
      const maxX = Math.max(ax, bx, cx);
      const maxY = Math.max(ay, by, cy);
      const maxZ = Math.max(az, bz, cz);
      const fb = face * 6;
      triBounds[fb] = minX;
      triBounds[fb + 1] = minY;
      triBounds[fb + 2] = minZ;
      triBounds[fb + 3] = maxX;
      triBounds[fb + 4] = maxY;
      triBounds[fb + 5] = maxZ;
      const fc = face * 3;
      triCentroids[fc] = (minX + maxX) * 0.5;
      triCentroids[fc + 1] = (minY + maxY) * 0.5;
      triCentroids[fc + 2] = (minZ + maxZ) * 0.5;
    }

    const ctx: BuildContext = {
      maxLeafTriangles,
      order,
      triBounds,
      triCentroids,
      nodeBounds: [],
      nodeLeft: [],
      nodeRight: [],
      nodeFirst: [],
      nodeCount: [],
    };
    buildNode(ctx, 0, this.triangleCount);
    this.order = Uint32Array.from(order);
    this.nodeBounds = Float64Array.from(ctx.nodeBounds);
    this.nodeLeft = Int32Array.from(ctx.nodeLeft);
    this.nodeRight = Int32Array.from(ctx.nodeRight);
    this.nodeFirst = Int32Array.from(ctx.nodeFirst);
    this.leafCounts = Int32Array.from(ctx.nodeCount);
    this.nodeCount = ctx.nodeCount.length;
  }

  /**
   * Finds the nearest triangle hit along the ray `origin + t * direction`
   * within `[near, far]`. The direction does not need to be normalized; the
   * returned `distance` is in units of `direction` (a hit exactly at `far` is
   * ignored, matching `Raycaster`). Ties on equal distance prefer the lower
   * face index.
   */
  intersectRay(origin: Vec3, direction: Vec3, near = 0, far = Infinity): BVHRayHit | null {
    if (this.nodeCount === 0) return null;
    const ox = origin.x, oy = origin.y, oz = origin.z;
    const dx = direction.x, dy = direction.y, dz = direction.z;
    const vertices = this.vertices;
    const indices = this.indices;
    const stride = this.stride;
    let bestT = far;
    let bestFace = -1;

    const stack: number[] = [0];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (!this.hitNodeBounds(node, ox, oy, oz, dx, dy, dz, near, bestT)) continue;
      if (this.leafCounts[node] > 0) {
        const first = this.nodeFirst[node];
        const last = first + this.leafCounts[node];
        for (let i = first; i < last; i++) {
          const face = this.order[i];
          const a = indices[face * 3] * stride;
          const b = indices[face * 3 + 1] * stride;
          const c = indices[face * 3 + 2] * stride;
          const ax = vertices[a], ay = vertices[a + 1], az = vertices[a + 2];
          const e1x = vertices[b] - ax, e1y = vertices[b + 1] - ay, e1z = vertices[b + 2] - az;
          const e2x = vertices[c] - ax, e2y = vertices[c + 1] - ay, e2z = vertices[c + 2] - az;

          const px = dy * e2z - dz * e2y;
          const py = dz * e2x - dx * e2z;
          const pz = dx * e2y - dy * e2x;
          const det = e1x * px + e1y * py + e1z * pz;
          if (det > -1e-12 && det < 1e-12) continue;
          const invDet = 1 / det;

          const tx = ox - ax, ty = oy - ay, tz = oz - az;
          const u = (tx * px + ty * py + tz * pz) * invDet;
          if (u < 0 || u > 1) continue;

          const qx = ty * e1z - tz * e1y;
          const qy = tz * e1x - tx * e1z;
          const qz = tx * e1y - ty * e1x;
          const v = (dx * qx + dy * qy + dz * qz) * invDet;
          if (v < 0 || u + v > 1) continue;

          const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
          if (t < near || t > bestT) continue;
          if (t === bestT && face >= bestFace) continue;
          bestT = t;
          bestFace = face;
        }
        continue;
      }
      const left = this.nodeLeft[node];
      const right = this.nodeRight[node];
      const leftHit = this.hitNodeBounds(left, ox, oy, oz, dx, dy, dz, near, bestT);
      const leftEnter = this.boxEnter;
      const rightHit = this.hitNodeBounds(right, ox, oy, oz, dx, dy, dz, near, bestT);
      const rightEnter = this.boxEnter;
      if (leftHit && rightHit) {
        // Visit the nearer child first so the farther one can be pruned by bestT.
        if (leftEnter <= rightEnter) {
          stack.push(right, left);
        } else {
          stack.push(left, right);
        }
      } else if (leftHit) {
        stack.push(left);
      } else if (rightHit) {
        stack.push(right);
      }
    }

    if (bestFace < 0) return null;
    return { faceIndex: bestFace, distance: bestT };
  }

  /**
   * Slab test of node bounds against the ray interval `[near, bestT]`.
   * Writes the unclamped entry distance into `boxEnter`.
   */
  private hitNodeBounds(
    node: number,
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    near: number,
    bestT: number,
  ): boolean {
    const b = node * 6;
    let tMin = -Infinity;
    let tMax = Infinity;
    const bounds = this.nodeBounds;

    if (Math.abs(dx) < SLAB_EPSILON) {
      if (ox < bounds[b] || ox > bounds[b + 3]) return false;
    } else {
      const inv = 1 / dx;
      let t1 = (bounds[b] - ox) * inv;
      let t2 = (bounds[b + 3] - ox) * inv;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return false;
    }

    if (Math.abs(dy) < SLAB_EPSILON) {
      if (oy < bounds[b + 1] || oy > bounds[b + 4]) return false;
    } else {
      const inv = 1 / dy;
      let t1 = (bounds[b + 1] - oy) * inv;
      let t2 = (bounds[b + 4] - oy) * inv;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return false;
    }

    if (Math.abs(dz) < SLAB_EPSILON) {
      if (oz < bounds[b + 2] || oz > bounds[b + 5]) return false;
    } else {
      const inv = 1 / dz;
      let t1 = (bounds[b + 2] - oz) * inv;
      let t2 = (bounds[b + 5] - oz) * inv;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return false;
    }

    this.boxEnter = tMin;
    return tMax >= near && tMin <= bestT;
  }
}
