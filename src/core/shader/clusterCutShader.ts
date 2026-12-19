import { CLUSTER_CULL_WORKGROUP_SIZE, CLUSTER_CUT_MAX_LEVELS } from '../cluster/clusterCulling';

/** Float lanes in the GPU cluster-cut uniform buffer. */
export const CLUSTER_CUT_UNIFORM_FLOATS = 52;
/** Bytes in the GPU cluster-cut uniform buffer. */
export const CLUSTER_CUT_UNIFORM_BYTES = CLUSTER_CUT_UNIFORM_FLOATS * 4;

/**
 * Compute shader selecting one cluster cut per cluster record. Mirrors
 * `selectClusterCut`: a cluster is selected when it lies inside the camera
 * frustum (if enabled), its projected error does not exceed the threshold, and
 * every ancestor is visible and descends. Selected clusters write their
 * indexed indirect draw args and increment the statistics atomics; rejected
 * clusters write a zero index count.
 */
export const CLUSTER_CUT_WGSL = /* wgsl */ `
const WORKGROUP_SIZE: u32 = ${CLUSTER_CULL_WORKGROUP_SIZE}u;
const MAX_LEVELS: u32 = ${CLUSTER_CUT_MAX_LEVELS}u;
const NO_PARENT: u32 = 0xffffffffu;

struct CutUniforms {
  frustum: array<vec4<f32>, 6>,
  worldMatrix: mat4x4<f32>,
  // xyz = camera position in DAG-local space, w = projection scale
  viewPosition: vec4<f32>,
  // x = error threshold in pixels, y = max world axis scale
  params: vec4<f32>,
  // x = cluster count, y = 1 when the frustum test is enabled
  counts: vec4<u32>,
};

struct ClusterRecord {
  // xyz = local-space bounding sphere center, w = radius
  bounds: vec4<f32>,
  // x = object-space geometric error
  metrics: vec4<f32>,
  // x = index offset, y = index count, z = parent id, w = has children
  data: vec4<u32>,
  // x = DAG level
  header: vec4<u32>,
};

struct DrawArgs {
  indexCount: u32,
  instanceCount: u32,
  firstIndex: u32,
  baseVertex: u32,
  firstInstance: u32,
};

struct CutStats {
  visibleClusters: atomic<u32>,
  visibleTriangles: atomic<u32>,
  levelCounts: array<atomic<u32>, ${CLUSTER_CUT_MAX_LEVELS}>,
};

@group(0) @binding(0) var<uniform> cut: CutUniforms;
@group(0) @binding(1) var<storage, read> clusters: array<ClusterRecord>;
@group(0) @binding(2) var<storage, read_write> drawArgs: array<DrawArgs>;
@group(0) @binding(3) var<storage, read_write> stats: CutStats;

fn inFrustum(record: ClusterRecord) -> bool {
  let worldCenter = (cut.worldMatrix * vec4<f32>(record.bounds.xyz, 1.0)).xyz;
  let worldRadius = record.bounds.w * cut.params.y;
  for (var planeIndex = 0u; planeIndex < 6u; planeIndex++) {
    let plane = cut.frustum[planeIndex];
    if (dot(plane.xyz, worldCenter) + plane.w < -worldRadius) {
      return false;
    }
  }
  return true;
}

fn descends(record: ClusterRecord) -> bool {
  if (record.data.w == 0u) {
    return false;
  }
  let distance = length(record.bounds.xyz - cut.viewPosition.xyz);
  let projectedError = (record.metrics.x * cut.viewPosition.w) / max(distance, 1e-6);
  return projectedError > cut.params.x;
}

@compute @workgroup_size(${CLUSTER_CULL_WORKGROUP_SIZE})
fn main(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(num_workgroups) groups: vec3<u32>,
) {
  let index = gid.x + gid.y * (groups.x * WORKGROUP_SIZE);
  if (index >= cut.counts.x) {
    return;
  }
  let record = clusters[index];
  let useFrustum = cut.counts.y != 0u;
  var selected = false;
  if (!useFrustum || inFrustum(record)) {
    if (!descends(record)) {
      var reachable = true;
      var parent = record.data.z;
      for (var depth = 0u; depth < 64u; depth++) {
        if (parent == NO_PARENT) {
          break;
        }
        let ancestor = clusters[parent];
        if (useFrustum && !inFrustum(ancestor)) {
          reachable = false;
          break;
        }
        if (!descends(ancestor)) {
          reachable = false;
          break;
        }
        parent = ancestor.data.z;
      }
      selected = reachable;
    }
  }
  if (selected) {
    drawArgs[index].indexCount = record.data.y;
    drawArgs[index].instanceCount = 1u;
    drawArgs[index].firstIndex = record.data.x;
    drawArgs[index].baseVertex = 0u;
    drawArgs[index].firstInstance = 0u;
    atomicAdd(&stats.visibleClusters, 1u);
    atomicAdd(&stats.visibleTriangles, record.data.y / 3u);
    let level = record.header.x;
    if (level < MAX_LEVELS) {
      atomicAdd(&stats.levelCounts[level], 1u);
    }
  } else {
    drawArgs[index].indexCount = 0u;
    drawArgs[index].instanceCount = 0u;
    drawArgs[index].firstIndex = 0u;
    drawArgs[index].baseVertex = 0u;
    drawArgs[index].firstInstance = 0u;
  }
}
`;
