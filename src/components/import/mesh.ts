// Imported mesh representation shared by the OBJ and glTF converters.
import type { NaniteBarkSource, NaniteBounds, NaniteLeafSource } from '../../core/nanite/types';

export interface ImportedMeshStats {
  barkTris: number;
  barkVertices: number;
  leafTris: number;
  leafVertices: number;
}

/** Converted source mesh ready for component template creation or `.wgnm` baking. */
export interface ImportedMesh {
  bark: NaniteBarkSource;
  leaves: NaniteLeafSource | null;
  stats: ImportedMeshStats;
  bounds: NaniteBounds;
  /** Optional display name captured from the source file. */
  name?: string;
  /** Suggested solid base color (`#rrggbb`) derived from the source material. */
  color?: string;
}

export interface ImportedMeshMeta {
  name?: string;
  color?: string;
}

/** Normalizes a flat XYZ normal array in place; zero-length normals fall back to +Y. */
export function normalizeNormals(normals: Float32Array): void {
  for (let i = 0; i < normals.length; i += 3) {
    const x = normals[i];
    const y = normals[i + 1];
    const z = normals[i + 2];
    const length = Math.hypot(x, y, z);
    if (length > 1e-8) {
      normals[i] = x / length;
      normals[i + 1] = y / length;
      normals[i + 2] = z / length;
    } else {
      normals[i] = 0;
      normals[i + 1] = 1;
      normals[i + 2] = 0;
    }
  }
}

/** Validates arrays, computes stats and bounds, and wraps a mesh as `ImportedMesh`. */
export function finalizeImportedMesh(
  bark: NaniteBarkSource,
  leaves: NaniteLeafSource | null,
  meta: ImportedMeshMeta = {},
): ImportedMesh {
  const barkVertexCount = bark.pos.length / 3;
  if (!Number.isInteger(barkVertexCount) || bark.pos.length % 3 !== 0) {
    throw new Error('[wgsl-engine] Imported bark positions must be tightly packed XYZ triples.');
  }
  if (bark.nrm.length !== bark.pos.length || bark.uv.length !== barkVertexCount * 2) {
    throw new Error(
      `[wgsl-engine] Imported bark attribute sizes do not match ${barkVertexCount} vertices ` +
        `(normals ${bark.nrm.length}, uvs ${bark.uv.length}).`,
    );
  }
  if (bark.idx.length === 0) {
    throw new Error('[wgsl-engine] Imported mesh has no solid triangles.');
  }
  if (bark.idx.length % 3 !== 0) {
    throw new Error(`[wgsl-engine] Imported bark index count ${bark.idx.length} is not a multiple of 3.`);
  }
  for (let i = 0; i < bark.idx.length; i++) {
    if (bark.idx[i] >= barkVertexCount) {
      throw new Error(
        `[wgsl-engine] Imported bark index ${bark.idx[i]} is out of range for ${barkVertexCount} vertices.`,
      );
    }
  }
  let leafData: NaniteLeafSource | null = null;
  let leafVertexCount = 0;
  if (leaves && leaves.pos.length > 0) {
    if (!Number.isInteger(leaves.vpl) || leaves.vpl <= 0 || leaves.vpl % 4 !== 0) {
      throw new Error(`[wgsl-engine] Imported leaves.vpl must be a positive multiple of 4, got ${String(leaves.vpl)}.`);
    }
    leafVertexCount = leaves.pos.length / 3;
    if (!Number.isInteger(leafVertexCount) || leafVertexCount % leaves.vpl !== 0) {
      throw new Error(
        `[wgsl-engine] Imported leaf vertex count ${leafVertexCount} is not a multiple of vpl ${leaves.vpl}.`,
      );
    }
    if (leaves.nrm.length !== leaves.pos.length || leaves.uv.length !== leafVertexCount * 2) {
      throw new Error('[wgsl-engine] Imported leaf attribute sizes do not match its vertex count.');
    }
    leafData = leaves;
  }
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const include = (pos: Float32Array): void => {
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i];
      const y = pos[i + 1];
      const z = pos[i + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw new Error('[wgsl-engine] Imported mesh contains a non-finite vertex position.');
      }
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
  };
  include(bark.pos);
  if (leafData) include(leafData.pos);
  if (!Number.isFinite(minX)) {
    throw new Error('[wgsl-engine] Imported mesh has no vertices.');
  }
  const leafTris = leafData ? (leafVertexCount / leafData.vpl) * (leafData.vpl / 4) * 2 : 0;
  const mesh: ImportedMesh = {
    bark,
    leaves: leafData,
    stats: {
      barkTris: bark.idx.length / 3,
      barkVertices: barkVertexCount,
      leafTris,
      leafVertices: leafData ? leafVertexCount : 0,
    },
    bounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
  };
  if (meta.name !== undefined) mesh.name = meta.name;
  if (meta.color !== undefined) mesh.color = meta.color;
  return mesh;
}
