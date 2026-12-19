// Deterministic helpers shared by the procedural component templates: RNG, 3D value noise, vector math and
// tapered tube meshes.
import { colorHexToRgb } from './params';

export interface TubeBuilder {
  pos: number[];
  nrm: number[];
  uv: number[];
  idx: number[];
}

export interface TubePoint {
  p: [number, number, number];
  r: number;
  v: number;
}

/** Deterministic PRNG (mulberry32). */
export function componentRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function norm3(x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

export function cross3(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function hashLattice(ix: number, iy: number, iz: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(iz | 0, 1440662683);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth 3D value noise in 0..1. */
export function valueNoise3(x: number, y: number, z: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);
  const c000 = hashLattice(ix, iy, iz);
  const c100 = hashLattice(ix + 1, iy, iz);
  const c010 = hashLattice(ix, iy + 1, iz);
  const c110 = hashLattice(ix + 1, iy + 1, iz);
  const c001 = hashLattice(ix, iy, iz + 1);
  const c101 = hashLattice(ix + 1, iy, iz + 1);
  const c011 = hashLattice(ix, iy + 1, iz + 1);
  const c111 = hashLattice(ix + 1, iy + 1, iz + 1);
  const x00 = c000 + (c100 - c000) * ux;
  const x10 = c010 + (c110 - c010) * ux;
  const x01 = c001 + (c101 - c001) * ux;
  const x11 = c011 + (c111 - c011) * ux;
  const y0 = x00 + (x10 - x00) * uy;
  const y1 = x01 + (x11 - x01) * uy;
  return y0 + (y1 - y0) * uz;
}

/** Fractal sum of value noise in 0..1. */
export function fbm3(x: number, y: number, z: number, octaves = 3): number {
  let sum = 0;
  let amplitude = 0.5;
  let total = 0;
  let frequency = 1;
  for (let o = 0; o < octaves; o++) {
    sum += amplitude * valueNoise3(x * frequency, y * frequency, z * frequency);
    total += amplitude;
    frequency *= 2;
    amplitude *= 0.5;
  }
  return total > 0 ? sum / total : 0;
}

/** Appends a tapered tube along `path` to a bark mesh builder (shared vertex rings, UV tiled around). */
export function addTube(mb: TubeBuilder, path: readonly TubePoint[], radial: number, uTiles = 1): void {
  const base = mb.pos.length / 3;
  const n = path.length;
  for (let j = 0; j < n; j++) {
    const prev = path[Math.max(0, j - 1)].p;
    const next = path[Math.min(n - 1, j + 1)].p;
    const t = norm3(next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]);
    const ref: [number, number, number] = Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const side = norm3(...cross3(ref, t));
    const binormal = cross3(t, side);
    const pt = path[j];
    const wobble = 1 + 0.05 * Math.sin(j * 1.7 + pt.v * 3.1);
    for (let a = 0; a < radial; a++) {
      const ang = (a / radial) * Math.PI * 2;
      const cx = Math.cos(ang) * wobble;
      const sy = Math.sin(ang) * wobble;
      const nx = side[0] * cx + binormal[0] * sy;
      const ny = side[1] * cx + binormal[1] * sy;
      const nz = side[2] * cx + binormal[2] * sy;
      const rad = pt.r * wobble;
      mb.pos.push(pt.p[0] + nx * rad, pt.p[1] + ny * rad, pt.p[2] + nz * rad);
      mb.nrm.push(nx, ny, nz);
      mb.uv.push((a / radial) * uTiles, pt.v);
    }
  }
  for (let j = 0; j < n - 1; j++) {
    for (let a = 0; a < radial; a++) {
      const a1 = (a + 1) % radial;
      const A = base + j * radial + a;
      const B = base + (j + 1) * radial + a;
      const C = base + (j + 1) * radial + a1;
      const D = base + j * radial + a1;
      mb.idx.push(A, D, C, A, C, B);
    }
  }
}

/** Multiplies an RGBA base texture's RGB by a hex color; alpha is preserved. */
export function tintBasePixels(base: Uint8Array, colorHex: string): Uint8Array {
  const [r, g, b] = colorHexToRgb(colorHex);
  const out = new Uint8Array(base.length);
  for (let i = 0; i < base.length; i += 4) {
    out[i] = Math.min(255, Math.round(base[i] * r));
    out[i + 1] = Math.min(255, Math.round(base[i + 1] * g));
    out[i + 2] = Math.min(255, Math.round(base[i + 2] * b));
    out[i + 3] = base[i + 3];
  }
  return out;
}

/** Grayscale grain texture base (RGB shading around `base`, alpha 255) meant to be tinted with `tintBasePixels`. */
export function grainTextureBase(size: number, seed: number, base = 0.86, contrast = 0.2): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  const off = ((seed % 1024) + 1024) * 0.37 + 3.1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const grain = fbm3(u * 6 + off, v * 6, 1.7, 3);
      const speck = valueNoise3(u * 23 + off, v * 23, 7.7);
      const shade = base + contrast * (grain - 0.5) * 2 + contrast * 0.4 * (speck - 0.5);
      const g = Math.max(0, Math.min(255, Math.round(shade * 255)));
      const o = (y * size + x) * 4;
      px[o] = g;
      px[o + 1] = g;
      px[o + 2] = g;
      px[o + 3] = 255;
    }
  }
  return px;
}

/** Grayscale oval leaf card (rows from the top): RGB shading, alpha coverage silhouette, central vein. */
export function leafCardTextureBase(size: number, halfWidth = 0.38, pointiness = 0.7): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const halfW = halfWidth * Math.pow(Math.max(0, Math.sin(Math.PI * v)), pointiness);
      const dx = Math.abs(u - 0.5);
      const alpha =
        Math.max(0, Math.min(1, (halfW - dx) / 0.04 + 0.5)) *
        Math.max(0, Math.min(1, (v - 0.02) / 0.03)) *
        Math.max(0, Math.min(1, (0.98 - v) / 0.03));
      const vein = Math.exp(-Math.pow((u - 0.5) / 0.035, 2));
      const shade = 0.84 + 0.18 * (0.5 - Math.min(0.5, dx)) * 2 + 0.1 * (1 - v) - 0.08 * vein;
      const g = Math.max(0, Math.min(255, Math.round(shade * 255)));
      const o = (y * size + x) * 4;
      px[o] = g;
      px[o + 1] = g;
      px[o + 2] = g;
      px[o + 3] = Math.round(Math.max(0, Math.min(1, alpha)) * 255);
    }
  }
  return px;
}
