// Wavefront OBJ subset -> ImportedMesh (solid bark only): `v` / `vt` / `vn` / `f` with 1-based,
// `v/vt/vn` forms and negative indices; polygons are fan-triangulated. Missing normals are computed
// smoothly by welding positions across faces; missing UVs default to (0, 0).
import { finalizeImportedMesh, normalizeNormals, type ImportedMesh } from './mesh';

export interface ObjParseOptions {
  /** Overrides the object / group name captured from `o` / `g` lines. */
  name?: string;
}

function parseFiniteNumber(token: string, line: number, what: string): number {
  const value = Number(token);
  if (token.trim() === '' || !Number.isFinite(value)) {
    throw new Error(`[wgsl-engine] OBJ line ${line}: invalid ${what} component "${token}".`);
  }
  return value;
}

function resolveIndex(token: string, count: number, line: number, kind: string): number {
  if (!/^[+-]?\d+$/.test(token)) {
    throw new Error(`[wgsl-engine] OBJ line ${line}: invalid ${kind} index "${token}".`);
  }
  const raw = parseInt(token, 10);
  if (raw === 0) {
    throw new Error(`[wgsl-engine] OBJ line ${line}: ${kind} index 0 is not valid (OBJ indices start at 1).`);
  }
  const index = raw > 0 ? raw - 1 : count + raw;
  if (index < 0 || index >= count) {
    throw new Error(
      `[wgsl-engine] OBJ line ${line}: ${kind} index ${raw} is out of range (${count} defined).`,
    );
  }
  return index;
}

/**
 * Parses the supported OBJ subset into a solid `ImportedMesh`. Materials, smoothing groups and other
 * statements are ignored; only `o` / `g` names are captured for display.
 */
export function parseObjMesh(source: string | Uint8Array, options: ObjParseOptions = {}): ImportedMesh {
  const text = typeof source === 'string' ? source : new TextDecoder().decode(source);
  const positions: number[] = [];
  const uvs: number[] = [];
  const normals: number[] = [];

  const vertexMap = new Map<string, number>();
  const outPos: number[] = [];
  const outUv: number[] = [];
  const outNrm: number[] = [];
  const needsNormal: boolean[] = [];
  const positionIndex: number[] = [];
  const outIdx: number[] = [];

  let objectName: string | undefined;
  let groupName: string | undefined;
  let faceCount = 0;

  const lines = text.split(/\r?\n/);
  for (let li = 0; li < lines.length; li++) {
    const lineNumber = li + 1;
    const rawLine = lines[li];
    const hash = rawLine.indexOf('#');
    const content = (hash >= 0 ? rawLine.slice(0, hash) : rawLine).trim();
    if (content === '') continue;
    const parts = content.split(/\s+/);
    const keyword = parts[0];
    if (keyword === 'v') {
      if (parts.length < 4) {
        throw new Error(`[wgsl-engine] OBJ line ${lineNumber}: vertex needs 3 coordinates.`);
      }
      positions.push(
        parseFiniteNumber(parts[1], lineNumber, 'vertex x'),
        parseFiniteNumber(parts[2], lineNumber, 'vertex y'),
        parseFiniteNumber(parts[3], lineNumber, 'vertex z'),
      );
    } else if (keyword === 'vt') {
      if (parts.length < 2) {
        throw new Error(`[wgsl-engine] OBJ line ${lineNumber}: texture coordinate needs at least 1 component.`);
      }
      const u = parseFiniteNumber(parts[1], lineNumber, 'texture u');
      const v = parts.length >= 3 ? parseFiniteNumber(parts[2], lineNumber, 'texture v') : 0;
      uvs.push(u, v);
    } else if (keyword === 'vn') {
      if (parts.length < 4) {
        throw new Error(`[wgsl-engine] OBJ line ${lineNumber}: normal needs 3 components.`);
      }
      normals.push(
        parseFiniteNumber(parts[1], lineNumber, 'normal x'),
        parseFiniteNumber(parts[2], lineNumber, 'normal y'),
        parseFiniteNumber(parts[3], lineNumber, 'normal z'),
      );
    } else if (keyword === 'o') {
      if (objectName === undefined && parts.length > 1) objectName = parts.slice(1).join(' ');
    } else if (keyword === 'g') {
      if (groupName === undefined && parts.length > 1) groupName = parts.slice(1).join(' ');
    } else if (keyword === 'f') {
      if (parts.length < 4) {
        throw new Error(`[wgsl-engine] OBJ line ${lineNumber}: face needs at least 3 vertices.`);
      }
      const positionCount = positions.length / 3;
      const uvCount = uvs.length / 2;
      const normalCount = normals.length / 3;
      const faceVertices: number[] = [];
      for (let k = 1; k < parts.length; k++) {
        const token = parts[k];
        const fields = token.split('/');
        if (fields.length > 3) {
          throw new Error(`[wgsl-engine] OBJ line ${lineNumber}: malformed face vertex "${token}".`);
        }
        const positionRaw = fields[0];
        const uvRaw = fields[1] ?? '';
        const normalRaw = fields[2] ?? '';
        const vi = resolveIndex(positionRaw, positionCount, lineNumber, 'vertex');
        const ti = uvRaw === '' ? -1 : resolveIndex(uvRaw, uvCount, lineNumber, 'texture');
        const ni = normalRaw === '' ? -1 : resolveIndex(normalRaw, normalCount, lineNumber, 'normal');
        const key = `${vi}/${ti}/${ni}`;
        let outIndex = vertexMap.get(key);
        if (outIndex === undefined) {
          outIndex = outPos.length / 3;
          vertexMap.set(key, outIndex);
          outPos.push(positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2]);
          outUv.push(ti >= 0 ? uvs[ti * 2] : 0, ti >= 0 ? uvs[ti * 2 + 1] : 0);
          if (ni >= 0) {
            outNrm.push(normals[ni * 3], normals[ni * 3 + 1], normals[ni * 3 + 2]);
            needsNormal.push(false);
          } else {
            outNrm.push(0, 1, 0);
            needsNormal.push(true);
          }
          positionIndex.push(vi);
        }
        faceVertices.push(outIndex);
      }
      for (let i = 1; i + 1 < faceVertices.length; i++) {
        outIdx.push(faceVertices[0], faceVertices[i], faceVertices[i + 1]);
        faceCount++;
      }
    }
  }

  if (faceCount === 0) {
    throw new Error('[wgsl-engine] OBJ source contains no faces to import.');
  }

  const nrm = new Float32Array(outNrm);
  normalizeNormals(nrm);
  const anyMissing = needsNormal.some((missing) => missing);
  if (anyMissing) {
    // Accumulate area-weighted face normals per *position* so UV seams still shade smoothly.
    const positionCount = positions.length / 3;
    const accumulated = new Float64Array(positionCount * 3);
    for (let t = 0; t < outIdx.length; t += 3) {
      const ia = outIdx[t];
      const ib = outIdx[t + 1];
      const ic = outIdx[t + 2];
      const ax = positions[positionIndex[ia] * 3];
      const ay = positions[positionIndex[ia] * 3 + 1];
      const az = positions[positionIndex[ia] * 3 + 2];
      const bx = positions[positionIndex[ib] * 3];
      const by = positions[positionIndex[ib] * 3 + 1];
      const bz = positions[positionIndex[ib] * 3 + 2];
      const cx = positions[positionIndex[ic] * 3];
      const cy = positions[positionIndex[ic] * 3 + 1];
      const cz = positions[positionIndex[ic] * 3 + 2];
      const e1x = bx - ax;
      const e1y = by - ay;
      const e1z = bz - az;
      const e2x = cx - ax;
      const e2y = cy - ay;
      const e2z = cz - az;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      for (const outIndex of [ia, ib, ic]) {
        const p = positionIndex[outIndex] * 3;
        accumulated[p] += nx;
        accumulated[p + 1] += ny;
        accumulated[p + 2] += nz;
      }
    }
    const vertexCount = outPos.length / 3;
    for (let i = 0; i < vertexCount; i++) {
      if (!needsNormal[i]) continue;
      const p = positionIndex[i] * 3;
      const nx = accumulated[p];
      const ny = accumulated[p + 1];
      const nz = accumulated[p + 2];
      const length = Math.hypot(nx, ny, nz);
      if (length > 1e-8) {
        nrm[i * 3] = nx / length;
        nrm[i * 3 + 1] = ny / length;
        nrm[i * 3 + 2] = nz / length;
      } else {
        nrm[i * 3] = 0;
        nrm[i * 3 + 1] = 1;
        nrm[i * 3 + 2] = 0;
      }
    }
  }

  const name = options.name ?? objectName ?? groupName;
  return finalizeImportedMesh(
    {
      pos: new Float32Array(outPos),
      nrm,
      uv: new Float32Array(outUv),
      idx: new Uint32Array(outIdx),
    },
    null,
    name !== undefined ? { name } : {},
  );
}
