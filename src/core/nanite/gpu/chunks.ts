// CPU coarse culling for the GPU instance pass: instances are grouped into
// runs of up to NANITE_CHUNK consecutive entries with a box around their
// bounding spheres (threejs-nanites gpu/chunks.ts). Each frame every view
// tests the boxes against its frustum / distance and the instance pass only
// visits the visible chunks.
import { NANITE_CHUNK, NANITE_CHUNK_SHIFT, NANITE_MAX_CHUNKS } from './constants';

const EXTENT = 560;

export interface ChunkType {
  /** Local bounding radius around y = height / 2. */
  radius: number;
  /** Local height above the base. */
  height: number;
}

/** Packs the CPU-visible chunk list into vec4 pairs for the view uniform. */
export class NaniteInstanceChunks {
  readonly count: number;
  readonly start: Uint32Array;
  readonly size: Uint32Array;
  /** Per chunk: min x y z, max x y z of the instances' bounding spheres. */
  readonly box: Float32Array;
  readonly maxHeight: number;

  constructor(a: Float32Array, b: Float32Array, types: readonly ChunkType[]) {
    const n = a.length / 4;
    if (b.length / 4 !== n) {
      throw new Error('[wgsl-engine] Instance a/b arrays must have the same length.');
    }
    let extent = EXTENT;
    let runs = NaniteInstanceChunks.runs(a, b, types, extent);
    while (runs.start.length > NANITE_MAX_CHUNKS) {
      extent *= 1.5;
      runs = NaniteInstanceChunks.runs(a, b, types, extent);
    }
    this.count = runs.start.length;
    this.start = runs.start;
    this.size = runs.size;
    this.box = runs.box;
    let h = 0;
    for (let i = 0; i < n; i++) {
      const t = types[b[i * 4 + 2]];
      if (!t) continue;
      h = Math.max(h, t.height * a[i * 4 + 3]);
    }
    this.maxHeight = h;
  }

  private static runs(
    a: Float32Array,
    b: Float32Array,
    types: readonly ChunkType[],
    extent: number,
  ): { start: Uint32Array; size: Uint32Array; box: Float32Array } {
    const n = a.length / 4;
    const rad = Float64Array.from(types, (t) => t.radius);
    const half = Float64Array.from(types, (t) => t.height * 0.5);
    const most = Math.ceil(n / NANITE_CHUNK) * 4 + 64;
    let start = new Uint32Array(most);
    let size = new Uint32Array(most);
    let box = new Float32Array(most * 6);
    let m = 0;
    let x0 = 0,
      y0 = 0,
      z0 = 0,
      x1 = 0,
      y1 = 0,
      z1 = 0,
      k = 0;
    const close = (): void => {
      box[m * 6] = x0;
      box[m * 6 + 1] = y0;
      box[m * 6 + 2] = z0;
      box[m * 6 + 3] = x1;
      box[m * 6 + 4] = y1;
      box[m * 6 + 5] = z1;
      size[m++] = k;
    };
    const grow = <T extends Uint32Array | Float32Array>(arr: T, c: new (len: number) => T): T => {
      const g = new c(arr.length * 2);
      g.set(arr);
      return g;
    };
    for (let i = 0; i < n; i++) {
      const t = b[i * 4 + 2];
      const s = a[i * 4 + 3];
      const r = (rad[t] ?? 1) * s;
      const cx = a[i * 4];
      const cy = a[i * 4 + 1] + (half[t] ?? 0.5) * s;
      const cz = a[i * 4 + 2];
      const nx0 = Math.min(x0, cx - r);
      const nx1 = Math.max(x1, cx + r);
      const nz0 = Math.min(z0, cz - r);
      const nz1 = Math.max(z1, cz + r);
      if (k > 0 && (k === NANITE_CHUNK || nx1 - nx0 > extent || nz1 - nz0 > extent)) {
        close();
        k = 0;
      }
      if (k === 0) {
        if (m === start.length) {
          start = grow(start, Uint32Array);
          size = grow(size, Uint32Array);
          box = grow(box, Float32Array);
        }
        start[m] = i;
        x0 = cx - r;
        y0 = cy - r;
        z0 = cz - r;
        x1 = cx + r;
        y1 = cy + r;
        z1 = cz + r;
      } else {
        if (cx - r < x0) x0 = cx - r;
        if (cy - r < y0) y0 = cy - r;
        if (cz - r < z0) z0 = cz - r;
        if (cx + r > x1) x1 = cx + r;
        if (cy + r > y1) y1 = cy + r;
        if (cz + r > z1) z1 = cz + r;
      }
      k++;
    }
    if (k > 0) close();
    return { start: start.slice(0, m), size: size.slice(0, m), box: box.slice(0, m * 6) };
  }

  /**
   * Tests every chunk box against six inward frustum planes (`planes` = 6 ×
   * [a, b, c, d]) and the maximum distance from `lodPos`. Writes visible chunks
   * as vec4 pairs `(start0, size0, start1, size1)` into `out`; returns the
   * number of vec4 pairs to upload (at least 1, with a zero-size chunk when
   * nothing is visible).
   */
  visible(
    planes: Float32Array,
    lodX: number,
    lodY: number,
    lodZ: number,
    maxDist: number,
    out: Float32Array,
  ): number {
    const max2 = maxDist * maxDist;
    const b = this.box;
    let chunks = 0;
    let pairs = 0;
    for (let c = 0; c < this.count; c++) {
      const o = c * 6;
      const x0 = b[o],
        y0 = b[o + 1],
        z0 = b[o + 2],
        x1 = b[o + 3],
        y1 = b[o + 4],
        z1 = b[o + 5];
      const dx = Math.max(x0 - lodX, 0, lodX - x1);
      const dy = Math.max(y0 - lodY, 0, lodY - y1);
      const dz = Math.max(z0 - lodZ, 0, lodZ - z1);
      if (dx * dx + dy * dy + dz * dz > max2) continue;
      let inside = true;
      for (let p = 0; p < 6 && inside; p++) {
        const po = p * 4;
        const nx = planes[po],
          ny = planes[po + 1],
          nz = planes[po + 2],
          d = planes[po + 3];
        const px = nx > 0 ? x1 : x0;
        const py = ny > 0 ? y1 : y0;
        const pz = nz > 0 ? z1 : z0;
        inside = nx * px + ny * py + nz * pz + d >= 0;
      }
      if (!inside) continue;
      if (pairs >= NANITE_MAX_CHUNKS / 2) break;
      const q = pairs * 4;
      if ((chunks & 1) === 0) {
        out[q] = this.start[c];
        out[q + 1] = this.size[c];
        out[q + 2] = 0;
        out[q + 3] = 0;
      } else {
        out[q + 2] = this.start[c];
        out[q + 3] = this.size[c];
      }
      chunks++;
      if ((chunks & 1) === 0) pairs++;
    }
    if (chunks > 0 && (chunks & 1) === 1) pairs++;
    if (chunks === 0) {
      out[0] = 0;
      out[1] = 0;
      out[2] = 0;
      out[3] = 0;
      return 1;
    }
    return pairs;
  }
}

export { NANITE_CHUNK, NANITE_CHUNK_SHIFT };
