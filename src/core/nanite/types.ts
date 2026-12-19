// Types for the Nanite-style offline DAG and model format (ported from threejs-nanites' nanite-lib/dag).

/** Packed vertex layout of a Nanite DAG: [x, y, z, u, nx, ny, nz, v]. */
export const NANITE_VERTEX_FLOATS = 8;
/** Cluster record layout: lodSphere4, parentLodSphere4, cullSphere4, err, parentErr, level, kind. */
export const NANITE_RECORD_FLOATS = 16;
/** Cluster metadata: firstIndex, triangles, level, kind. */
export const NANITE_META_WORDS = 4;
/** Maximum triangles and vertices of one cluster. */
export const NANITE_MAX_TRIS = 128;
export const NANITE_MAX_VERTS = 128;
/** Clusters merged into one bark simplification group. */
export const NANITE_GROUP_SIZE = 8;
/** Leaf clusters merged into one leaf group. */
export const NANITE_LEAF_GROUP_SIZE = 4;

export interface NaniteBarkSource {
  pos: Float32Array;
  nrm: Float32Array;
  uv: Float32Array;
  idx: Uint16Array | Uint32Array;
}

export interface NaniteLeafSource {
  /** Vertices of the leaf cards, `vpl` per card (quads of 4 vertices: top-left, bottom-left, bottom-right, top-right). */
  pos: Float32Array;
  nrm: Float32Array;
  uv: Float32Array;
  /** Vertices per leaf (multiple of 4). */
  vpl: number;
}

/** Coarse alpha mask of a leaf texture (rows from the image's top). */
export interface NaniteLeafMask {
  size: number;
  bits: Uint8Array;
}

export interface NaniteDagRequest {
  id?: string;
  bark: NaniteBarkSource;
  leaves?: NaniteLeafSource | null;
  /** A coarser leaf level's error as a share of its leaf size (0.175 in the reference). */
  leafErr?: number;
  /** Leaf texture alpha mask for coverage-preserving growth (null/undefined: grow by sqrt(2)). */
  leafMask?: NaniteLeafMask | null;
  /** Bark attribute scale: [normalScale, uvScale]. */
  barkAttr?: [number, number];
  /** Group error aggregation: max (reference default) or sum (meshoptimizer demo style). */
  barkErr?: 'max' | 'sum';
}

export interface NaniteDagStats {
  barkTris: number;
  leafTris: number;
  barkClusters: number;
  leafClusters: number;
  barkLevels: number;
  leafLevels: number;
  barkRoots: number;
  leafRoots: number;
  leafGrowth: number[];
  ms: number;
}

export interface NaniteDag {
  id?: string;
  /** Packed vertices [x y z u nx ny nz v], all clusters' vertices. */
  vtx: Float32Array;
  /** Triangle indices into vtx, each cluster's range contiguous via meta. */
  idx: Uint32Array;
  /** Per-cluster 16 floats (see NANITE_RECORD_FLOATS). */
  rec: Float32Array;
  /** Per-cluster 4 uints: firstIndex, triangles, level, kind (0 bark, 1 leaves). */
  meta: Uint32Array;
  stats: NaniteDagStats;
}

export interface NaniteMeshPart {
  pos: Float32Array;
  nrm: Float32Array;
  uv: Float32Array;
  idx: Uint32Array;
}

export interface NaniteDagCut {
  bark: NaniteMeshPart;
  leaves: NaniteMeshPart;
}

export interface NaniteBounds {
  min: [number, number, number];
  max: [number, number, number];
}
