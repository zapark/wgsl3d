import { CULL_WORKGROUP_SIZE } from '../scene/instanceCulling';

/** Floats in the GPU instance culling uniform block (6 planes + sphere + params). */
export const INSTANCE_CULL_UNIFORM_FLOATS = 32;
/** Bytes in the GPU instance culling uniform block (128, a multiple of 16). */
export const INSTANCE_CULL_UNIFORM_BYTES = INSTANCE_CULL_UNIFORM_FLOATS * 4;
/** Size in bytes of one indexed indirect draw argument block (`indexCount`, `instanceCount`, `firstIndex`, `baseVertex`, `firstInstance`). */
export const INDIRECT_DRAW_ARGS_BYTES = 20;

/**
 * Compute shader that culls instances against the camera frustum. Each
 * invocation reads one 144-byte instance record (same layout as
 * `InstancedMesh.instanceData`), tests its transformed local bounding sphere
 * against six planes, then atomically claims an output slot in
 * `drawArgs.instanceCount` and writes the record to `visibleInstances`.
 * `drawArgs` doubles as the `drawIndexedIndirect` argument buffer.
 */
export const INSTANCE_CULL_WGSL = /* wgsl */ `
const WORKGROUP_SIZE: u32 = ${CULL_WORKGROUP_SIZE}u;

struct CullUniforms {
  frustum: array<vec4<f32>, 6>,
  // xyz = local-space bounding sphere center, w = radius
  localCenter: vec4<f32>,
  // x = active instance count, y = visible capacity, z/w reserved
  params: vec4<u32>,
};

struct Instance {
  model0: vec4<f32>,
  model1: vec4<f32>,
  model2: vec4<f32>,
  model3: vec4<f32>,
  normal0: vec4<f32>,
  normal1: vec4<f32>,
  normal2: vec4<f32>,
  normal3: vec4<f32>,
  color: vec4<f32>,
};

struct DrawArgs {
  indexCount: u32,
  instanceCount: atomic<u32>,
  firstIndex: u32,
  baseVertex: u32,
  firstInstance: u32,
};

@group(0) @binding(0) var<uniform> cull: CullUniforms;
@group(0) @binding(1) var<storage, read> instances: array<Instance>;
@group(0) @binding(2) var<storage, read_write> visibleInstances: array<Instance>;
@group(0) @binding(3) var<storage, read_write> drawArgs: DrawArgs;

@compute @workgroup_size(${CULL_WORKGROUP_SIZE})
fn main(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(num_workgroups) groups: vec3<u32>,
) {
  // Workgroups are dispatched as (min(needed, 65535), ceil(needed / 65535), 1).
  let index = gid.x + gid.y * (groups.x * WORKGROUP_SIZE);
  if (index >= cull.params.x) {
    return;
  }

  let instance = instances[index];
  let model = mat4x4<f32>(instance.model0, instance.model1, instance.model2, instance.model3);
  let worldCenter = (model * vec4<f32>(cull.localCenter.xyz, 1.0)).xyz;
  let scaleX = length(instance.model0.xyz);
  let scaleY = length(instance.model1.xyz);
  let scaleZ = length(instance.model2.xyz);
  let radius = cull.localCenter.w * max(scaleX, max(scaleY, scaleZ));

  for (var planeIndex = 0u; planeIndex < 6u; planeIndex++) {
    let plane = cull.frustum[planeIndex];
    if (dot(plane.xyz, worldCenter) + plane.w < -radius) {
      return;
    }
  }

  let slot = atomicAdd(&drawArgs.instanceCount, 1u);
  if (slot < cull.params.y) {
    visibleInstances[slot] = instance;
  }
}
`;
