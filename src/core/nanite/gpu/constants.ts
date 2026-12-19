// Constants of the GPU-driven Nanite pipeline (threejs-nanites gpu/constants.ts).

/** Maximum triangles (and vertices) in one cluster. */
export const NANITE_GPU_MAX_TRIS = 128;
/** Compute workgroup size for the instance and cluster passes. */
export const NANITE_GPU_WORKGROUP = 64;
/** Instances per CPU-culled chunk (power of two). */
export const NANITE_CHUNK = 2048;
export const NANITE_CHUNK_SHIFT = 11;
/** Maximum chunks per view (two per vec4 in the view uniform). */
export const NANITE_MAX_CHUNKS = 1024;
/** Capacity of one bark or leaf draw list. */
export const NANITE_LIST_CAP = 1 << 20;
/** Capacity of the per-instance work-item list. */
export const NANITE_MAX_ITEMS = 1 << 20;
/** Maximum dimension of a single indirect compute dispatch. */
export const NANITE_MAX_DISPATCH_DIM = 65535;
/** Number of types supported by the packed scene / view uniform tables. */
export const NANITE_MAX_TYPES = 64;

/** Counter / draw-argument buffer layout (u32 words). */
export const NANITE_COUNTER_WORDS = 16;
export const NANITE_ARGS_BARK = 0;
export const NANITE_ARGS_LEAF = 4;
export const NANITE_STATS_BASE = 9;
export const NANITE_ITEM_COUNT = 14;
/** Indexed draw argument block size in bytes (indexCount, instanceCount, firstIndex, baseVertex, firstInstance). */
export const NANITE_DRAW_ARGS_BYTES = 20;

/** Shadow view error threshold multiplier. */
export const NANITE_SHADOW_TAU_MUL = 5;
/** Default error threshold in pixels. */
export const NANITE_DEFAULT_TAU = 2;
