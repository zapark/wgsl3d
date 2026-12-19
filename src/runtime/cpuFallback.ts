// CPU LOD cut fallback geometry for component variants (used by WebGL 2 and tests).
import { Geometry } from '../core/buffer/Geometry';
import { dagCut } from '../core/nanite/cut';
import type { NaniteDag } from '../core/nanite/types';

/** Object-space DAG error per pixel of on-screen error threshold used by the CPU fallback. */
export const CPU_FALLBACK_ERROR_PER_PIXEL = 0.035;
/** Minimum object-space DAG error used by the CPU fallback. */
export const CPU_FALLBACK_MIN_ERROR = 0.002;

/** Maps a screen-space pixel threshold to the object-space error used by `dagCut`. */
export function cpuErrorForThreshold(tau: number): number {
  if (typeof tau !== 'number' || !Number.isFinite(tau) || tau < 0) {
    throw new Error(`[wgsl-engine] CPU fallback threshold must be a finite number >= 0, got ${String(tau)}.`);
  }
  return Math.max(CPU_FALLBACK_MIN_ERROR, tau * CPU_FALLBACK_ERROR_PER_PIXEL);
}

/** Alpha-weighted (leaves) or plain (bark) average color of an RGBA base texture in linear 0..1 RGB. */
export function averageTextureColor(
  texture: Uint8Array,
  size: number,
  alphaWeighted: boolean,
): [number, number, number] {
  if (!Number.isInteger(size) || size < 1) {
    throw new Error(`[wgsl-engine] averageTextureColor size must be a positive integer, got ${String(size)}.`);
  }
  const texels = size * size;
  if (texture.length < texels * 4) {
    throw new Error(
      `[wgsl-engine] averageTextureColor texture has ${texture.length} bytes; expected at least ${texels * 4}.`,
    );
  }
  let r = 0;
  let g = 0;
  let b = 0;
  let weight = 0;
  for (let i = 0; i < texels; i++) {
    const w = alphaWeighted ? texture[i * 4 + 3] / 255 : 1;
    if (w <= 0) continue;
    r += texture[i * 4] * w;
    g += texture[i * 4 + 1] * w;
    b += texture[i * 4 + 2] * w;
    weight += w;
  }
  if (weight <= 0) return [0.7, 0.7, 0.7];
  return [r / weight / 255, g / weight / 255, b / weight / 255];
}

export interface CpuCutGeometry {
  geometry: Geometry;
  clusters: number;
  triangles: number;
  barkClusters: number;
  leafClusters: number;
  barkTris: number;
  leafTris: number;
}

/**
 * Interleaved bark + leaf geometry for the DAG cut selected by an object-space
 * error. Bark / leaf colors are baked into vertex RGB so the WebGL 2 fallback
 * uses a single Lambert material and lets instance colors carry only tint.
 */
export function buildCpuCutGeometry(
  device: GPUDevice | null,
  dag: NaniteDag,
  error: number,
  barkColor: readonly [number, number, number],
  leafColor: readonly [number, number, number],
): CpuCutGeometry {
  if (typeof error !== 'number' || !Number.isFinite(error) || error < 0) {
    throw new Error(`[wgsl-engine] buildCpuCutGeometry error must be a finite number >= 0, got ${String(error)}.`);
  }
  for (const [label, color] of [
    ['bark', barkColor],
    ['leaf', leafColor],
  ] as const) {
    for (let i = 0; i < 3; i++) {
      if (!Number.isFinite(color[i])) {
        throw new Error(
          `[wgsl-engine] buildCpuCutGeometry ${label} color[${i}] must be finite, got ${String(color[i])}.`,
        );
      }
    }
  }
  const cut = dagCut(dag, error);
  const pairs = [
    { part: cut.bark, color: barkColor },
    { part: cut.leaves, color: leafColor },
  ] as const;
  const floats: number[] = [];
  const indexList: number[] = [];
  let used = 0;
  for (const { part, color } of pairs) {
    const vertexCount = part.pos.length / 3;
    const remap = new Int32Array(vertexCount).fill(-1);
    for (let i = 0; i < part.idx.length; i++) {
      const src = part.idx[i];
      let dst = remap[src];
      if (dst < 0) {
        dst = used++;
        remap[src] = dst;
        floats.push(
          part.pos[src * 3],
          part.pos[src * 3 + 1],
          part.pos[src * 3 + 2],
          part.nrm[src * 3],
          part.nrm[src * 3 + 1],
          part.nrm[src * 3 + 2],
          color[0],
          color[1],
          color[2],
          part.uv[src * 2],
          part.uv[src * 2 + 1],
        );
      }
      indexList.push(dst);
    }
  }
  let barkClusters = 0;
  let leafClusters = 0;
  let barkTris = 0;
  let leafTris = 0;
  const clusterCount = dag.meta.length / 4;
  for (let c = 0; c < clusterCount; c++) {
    const own = dag.rec[c * 16 + 12];
    const parent = dag.rec[c * 16 + 13];
    if (!(own <= error && parent > error)) continue;
    const tris = dag.meta[c * 4 + 1];
    if (dag.meta[c * 4 + 3] === 0) {
      barkClusters++;
      barkTris += tris;
    } else {
      leafClusters++;
      leafTris += tris;
    }
  }
  const geometry = new Geometry(device, {
    vertices: new Float32Array(floats),
    indices: new Uint32Array(indexList),
    label: 'component-cpu-cut',
  });
  return {
    geometry,
    clusters: barkClusters + leafClusters,
    triangles: barkTris + leafTris,
    barkClusters,
    leafClusters,
    barkTris,
    leafTris,
  };
}
