// A cluster DAG's cut on the CPU: the triangles a uniform error selects, as the GPU's cluster pass would at
// the distance where that error projects to tau. Used by offline bakes and by renderers without compute
// (the WebGL fallback draws fixed/view cuts as instanced meshes).
import type { NaniteDag, NaniteDagCut, NaniteMeshPart } from './types';
import { NANITE_VERTEX_FLOATS } from './types';

function unpackVertices(t: NaniteDag): { pos: Float32Array; nrm: Float32Array; uv: Float32Array } {
  const nv = t.vtx.length / NANITE_VERTEX_FLOATS;
  const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3), uv = new Float32Array(nv * 2);
  const vtx = t.vtx;
  for (let i = 0; i < nv; i++) {
    const o = i * 8;
    pos[i * 3] = vtx[o];
    pos[i * 3 + 1] = vtx[o + 1];
    pos[i * 3 + 2] = vtx[o + 2];
    nrm[i * 3] = vtx[o + 4];
    nrm[i * 3 + 1] = vtx[o + 5];
    nrm[i * 3 + 2] = vtx[o + 6];
    uv[i * 2] = vtx[o + 3];
    uv[i * 2 + 1] = vtx[o + 7];
  }
  return { pos, nrm, uv };
}

/**
 * The triangles of one mesh at a uniform DAG cut: every cluster whose own error is within `err` (object space,
 * metres) and whose parent's isn't, as the runtime cut selects them at a distance where `err` projects to tau.
 * Returns { bark, leaves }, each { pos, nrm, uv, idx } (vertices shared).
 */
export function dagCut(t: NaniteDag, err: number): NaniteDagCut {
  const { pos, nrm, uv } = unpackVertices(t);
  const lists: number[][] = [[], []]; // bark, leaves
  const n = t.meta.length / 4;
  for (let c = 0; c < n; c++) {
    const own = t.rec[c * 16 + 12], parent = t.rec[c * 16 + 13];
    if (!(own <= err && parent > err)) continue;
    const o = t.meta[c * 4], tris = t.meta[c * 4 + 1], kind = t.meta[c * 4 + 3];
    for (let k = 0; k < tris * 3; k++) lists[kind].push(t.idx[o + k]);
  }
  const part = (l: number[]): NaniteMeshPart => ({ pos, nrm, uv, idx: new Uint32Array(l) });
  return { bark: part(lists[0]), leaves: part(lists[1]) };
}

/**
 * Cluster ids selected at a view position for a projected error threshold: own projected error <= threshold
 * < parent projected error. `projectionScale` maps object-space lengths at unit distance to pixels.
 */
export function selectNaniteCut(
  t: NaniteDag,
  viewPosition: readonly [number, number, number],
  projectionScale: number,
  threshold: number,
  maxDistance = Infinity,
): Uint32Array {
  const n = t.meta.length / 4;
  const out: number[] = [];
  for (let c = 0; c < n; c++) {
    const cx = t.rec[c * 16 + 8], cy = t.rec[c * 16 + 9], cz = t.rec[c * 16 + 10];
    const dist = Math.hypot(cx - viewPosition[0], cy - viewPosition[1], cz - viewPosition[2]);
    if (dist > maxDistance) continue;
    const scale = projectionScale / Math.max(dist, 1e-6);
    const own = t.rec[c * 16 + 12] * scale;
    const parent = t.rec[c * 16 + 13] * scale;
    if (own <= threshold && parent > threshold) out.push(c);
  }
  return Uint32Array.from(out);
}
