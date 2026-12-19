// Attribute-aware quadric edge-collapse simplification with boundary and cross-group locks, used by the
// Nanite DAG builder. Stands in for meshoptimizer's simplifyWithAttributes with zero runtime dependencies.

const STRIDE = 8; // x y z nx ny nz u v
const ATTR_FLOATS = 5; // nx ny nz u v

interface CollapseBest {
  survivor: number;
  removed: number;
  attrs: Float64Array;
  cost: number;
}

function quadricError(q: Float64Array, offset: number, x: number, y: number, z: number): number {
  return (
    q[offset] * x * x +
    2 * q[offset + 1] * x * y +
    2 * q[offset + 2] * x * z +
    2 * q[offset + 3] * x +
    q[offset + 4] * y * y +
    2 * q[offset + 5] * y * z +
    2 * q[offset + 6] * y +
    q[offset + 7] * z * z +
    2 * q[offset + 8] * z +
    q[offset + 9]
  );
}

function solveQuadricSystem(q: Float64Array, o: number): [number, number, number] | null {
  const a00 = q[o], a01 = q[o + 1], a02 = q[o + 2];
  const a11 = q[o + 4], a12 = q[o + 5], a22 = q[o + 7];
  const b0 = -q[o + 3], b1 = -q[o + 6], b2 = -q[o + 8];
  const det =
    a00 * (a11 * a22 - a12 * a12) -
    a01 * (a01 * a22 - a12 * a02) +
    a02 * (a01 * a12 - a11 * a02);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const x =
    (b0 * (a11 * a22 - a12 * a12) -
      a01 * (b1 * a22 - a12 * b2) +
      a02 * (b1 * a12 - a11 * b2)) /
    det;
  const y =
    (a00 * (b1 * a22 - a12 * b2) -
      b0 * (a01 * a22 - a12 * a02) +
      a02 * (a01 * b2 - b1 * a02)) /
    det;
  const z =
    (a00 * (a11 * b2 - b1 * a12) -
      a01 * (a01 * b2 - b1 * a02) +
      b0 * (a01 * a12 - a11 * a02)) /
    det;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [x, y, z];
}

function buildTopology(indices: readonly number[], vertexCount: number): {
  neighbors: Array<Set<number>>;
  edgeCounts: Map<number, number>;
  boundary: Uint8Array;
} {
  const neighbors: Array<Set<number>> = new Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) neighbors[i] = new Set<number>();
  const edgeCounts = new Map<number, number>();
  const addEdge = (a: number, b: number): void => {
    if (a === b) return;
    neighbors[a].add(b);
    neighbors[b].add(a);
    const key = a < b ? a * vertexCount + b : b * vertexCount + a;
    edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1);
  };
  for (let t = 0; t < indices.length; t += 3) {
    addEdge(indices[t], indices[t + 1]);
    addEdge(indices[t + 1], indices[t + 2]);
    addEdge(indices[t + 2], indices[t]);
  }
  const boundary = new Uint8Array(vertexCount);
  for (const [key, count] of edgeCounts) {
    if (count !== 1) continue;
    const min = Math.floor(key / vertexCount);
    const max = key - min * vertexCount;
    boundary[min] = 1;
    boundary[max] = 1;
  }
  return { neighbors, edgeCounts, boundary };
}

function buildQuadrics(vertices: Float64Array, indices: readonly number[], vertexCount: number): Float64Array {
  const quadrics = new Float64Array(vertexCount * 10);
  for (let t = 0; t < indices.length; t += 3) {
    const ia = indices[t] * STRIDE, ib = indices[t + 1] * STRIDE, ic = indices[t + 2] * STRIDE;
    const ax = vertices[ia], ay = vertices[ia + 1], az = vertices[ia + 2];
    const e1x = vertices[ib] - ax, e1y = vertices[ib + 1] - ay, e1z = vertices[ib + 2] - az;
    const e2x = vertices[ic] - ax, e2y = vertices[ic + 1] - ay, e2z = vertices[ic + 2] - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const d = -(nx * ax + ny * ay + nz * az);
    for (let corner = 0; corner < 3; corner++) {
      const base = indices[t + corner] * 10;
      quadrics[base] += nx * nx;
      quadrics[base + 1] += nx * ny;
      quadrics[base + 2] += nx * nz;
      quadrics[base + 3] += nx * d;
      quadrics[base + 4] += ny * ny;
      quadrics[base + 5] += ny * nz;
      quadrics[base + 6] += ny * d;
      quadrics[base + 7] += nz * nz;
      quadrics[base + 8] += nz * d;
      quadrics[base + 9] += d * d;
    }
  }
  return quadrics;
}

function attributePenalty(
  target: Float64Array,
  va: Float64Array,
  baseA: number,
  vb: Float64Array,
  baseB: number,
  weights: readonly number[],
): number {
  let sum = 0;
  for (let k = 0; k < ATTR_FLOATS; k++) {
    const t = target[3 + k];
    const da = t - va[baseA + 3 + k];
    const db = t - vb[baseB + 3 + k];
    const w = weights[k];
    sum += w * w * (da * da + db * db);
  }
  return sum;
}

function findBestCollapse(
  vertices: Float64Array,
  vertexCount: number,
  neighbors: ReadonlyArray<Set<number>>,
  edgeCounts: Map<number, number>,
  boundary: Uint8Array,
  lock: Uint8Array | null,
  quadrics: Float64Array,
  weights: readonly number[],
): CollapseBest | null {
  let best: CollapseBest | null = null;
  const combined = new Float64Array(10);
  for (const [key, count] of edgeCounts) {
    if (count !== 2) continue;
    const a = Math.floor(key / vertexCount);
    const b = key - a * vertexCount;
    const boundaryA = boundary[a] === 1;
    const boundaryB = boundary[b] === 1;
    if (boundaryA && boundaryB) continue;
    const lockedA = lock !== null && lock[a] !== 0;
    const lockedB = lock !== null && lock[b] !== 0;
    if (lockedA && lockedB) continue;

    // Link condition: an interior manifold edge has exactly two shared neighbors.
    let shared = 0;
    for (const n of neighbors[a]) {
      if (neighbors[b].has(n)) shared++;
    }
    if (shared !== 2) continue;

    let survivor: number;
    let removed: number;
    const out = new Float64Array(STRIDE);
    const baseA = a * STRIDE;
    const baseB = b * STRIDE;
    if (boundaryA || boundaryB) {
      // Collapse the interior endpoint onto the fixed boundary vertex.
      if (boundaryA && lockedB) continue;
      if (boundaryB && lockedA) continue;
      survivor = boundaryA ? a : b;
      removed = boundaryA ? b : a;
      const base = survivor * STRIDE;
      for (let k = 0; k < STRIDE; k++) out[k] = vertices[base + k];
    } else if (lockedA || lockedB) {
      // A locked vertex cannot move: collapse the other endpoint onto it.
      survivor = lockedA ? a : b;
      removed = lockedA ? b : a;
      const base = survivor * STRIDE;
      for (let k = 0; k < STRIDE; k++) out[k] = vertices[base + k];
    } else {
      // Interior edge: place the survivor at the combined quadric minimizer.
      survivor = a;
      removed = b;
      const qa = a * 10, qb = b * 10;
      for (let k = 0; k < 10; k++) combined[k] = quadrics[qa + k] + quadrics[qb + k];
      let tx = (vertices[baseA] + vertices[baseB]) * 0.5;
      let ty = (vertices[baseA + 1] + vertices[baseB + 1]) * 0.5;
      let tz = (vertices[baseA + 2] + vertices[baseB + 2]) * 0.5;
      const solved = solveQuadricSystem(combined, 0);
      if (solved) {
        const edgeLength = Math.hypot(
          vertices[baseA] - vertices[baseB],
          vertices[baseA + 1] - vertices[baseB + 1],
          vertices[baseA + 2] - vertices[baseB + 2],
        );
        const farFromA = Math.hypot(solved[0] - vertices[baseA], solved[1] - vertices[baseA + 1], solved[2] - vertices[baseA + 2]);
        const farFromB = Math.hypot(solved[0] - vertices[baseB], solved[1] - vertices[baseB + 1], solved[2] - vertices[baseB + 2]);
        if (farFromA <= edgeLength * 2 && farFromB <= edgeLength * 2) {
          [tx, ty, tz] = solved;
        }
      }
      out[0] = tx; out[1] = ty; out[2] = tz;
      for (let k = 3; k < STRIDE; k++) out[k] = (vertices[baseA + k] + vertices[baseB + k]) * 0.5;
      const nx = out[3], ny = out[4], nz = out[5];
      const length = Math.hypot(nx, ny, nz);
      if (length > 1e-8) {
        out[3] = nx / length;
        out[4] = ny / length;
        out[5] = nz / length;
      } else {
        out[3] = 0; out[4] = 1; out[5] = 0;
      }
    }

    const qa = a * 10, qb = b * 10;
    for (let k = 0; k < 10; k++) combined[k] = quadrics[qa + k] + quadrics[qb + k];
    const qerr = Math.max(0, quadricError(combined, 0, out[0], out[1], out[2]));
    const attrErr = attributePenalty(out, vertices, baseA, vertices, baseB, weights);
    const cost = qerr + attrErr + 1e-14;
    if (!best || cost < best.cost) {
      best = { survivor, removed, attrs: out, cost };
    }
  }
  return best;
}

export interface SimplifyResult {
  /** Result triangle indices into the same local vertex ids as the input. */
  indices: Uint32Array;
  /** Absolute simplification error (metres, including weighted attribute error). */
  error: number;
}

/**
 * Simplifies a local triangle mesh to at most ~`targetIndexCount` indices.
 * `lpos`: xyz per vertex; `lattr`: nx ny nz u v per vertex; `weights`: per-attribute weight in metres;
 * `lock`: optional per-vertex lock mask (locked vertices never move or disappear).
 */
export function simplifyWithAttributes(
  localIdx: Uint32Array,
  lpos: Float32Array,
  lattr: Float32Array,
  weights: readonly number[],
  lock: Uint8Array | null,
  targetIndexCount: number,
): SimplifyResult {
  const vertexCount = lpos.length / 3;
  if (vertexCount === 0 || localIdx.length === 0) {
    return { indices: new Uint32Array(0), error: 0 };
  }
  const vertices = new Float64Array(vertexCount * STRIDE);
  for (let i = 0; i < vertexCount; i++) {
    vertices[i * STRIDE] = lpos[i * 3];
    vertices[i * STRIDE + 1] = lpos[i * 3 + 1];
    vertices[i * STRIDE + 2] = lpos[i * 3 + 2];
    for (let k = 0; k < ATTR_FLOATS; k++) vertices[i * STRIDE + 3 + k] = lattr[i * 5 + k];
  }
  let indices: number[] = Array.from(localIdx);
  const limits = Math.max(0, Math.floor(targetIndexCount / 3));
  let errorAccum = 0;

  while (indices.length / 3 > limits) {
    const { neighbors, edgeCounts, boundary } = buildTopology(indices, vertexCount);
    const quadrics = buildQuadrics(vertices, indices, vertexCount);
    const best = findBestCollapse(vertices, vertexCount, neighbors, edgeCounts, boundary, lock, quadrics, weights);
    if (!best) break;
    errorAccum = Math.max(errorAccum, Math.sqrt(Math.max(0, best.cost)));
    vertices.set(best.attrs, best.survivor * STRIDE);

    const next: number[] = [];
    const s = best.survivor, r = best.removed;
    for (let t = 0; t < indices.length; t += 3) {
      let a = indices[t], b = indices[t + 1], c = indices[t + 2];
      if ((a === s && (b === r || c === r)) || (b === s && (a === r || c === r)) || (c === s && (a === r || b === r))) {
        continue;
      }
      if (a === r) a = s;
      if (b === r) b = s;
      if (c === r) c = s;
      if (a === b || b === c || a === c) continue;
      next.push(a, b, c);
    }
    indices = next;
  }
  if (limits === 0) indices = [];
  return { indices: Uint32Array.from(indices), error: errorAccum };
}
