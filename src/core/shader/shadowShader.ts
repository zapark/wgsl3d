import { OBJECT_UNIFORM_LAYOUT } from './uniformLayout';

// Each shadow pass binds a 64-byte slice of a shared uniform buffer holding
// only the view-projection matrix of the light (or cube face) being rendered.
const SHADOW_FRAME_WGSL = /* wgsl */ `
struct ShadowUniforms {
  viewProjection: mat4x4<f32>,
};

@group(0) @binding(0) var<uniform> shadowFrame: ShadowUniforms;
`;

const STATIC_SHADOW_OBJECT_WGSL = /* wgsl */ `
${OBJECT_UNIFORM_LAYOUT.wgslStruct}

@group(1) @binding(0) var<uniform> object: ObjectUniforms;

@vertex
fn vs_shadow(@location(0) position: vec3<f32>) -> @builtin(position) vec4<f32> {
  return shadowFrame.viewProjection * object.model * vec4<f32>(position, 1.0);
}
`;

// Instanced variant reads the per-instance model matrix from locations 4..7,
// so it needs no object bind group (pipeline layout has only the frame group).
const INSTANCED_SHADOW_OBJECT_WGSL = /* wgsl */ `
@vertex
fn vs_shadow(
  @location(0) position: vec3<f32>,
  @location(4) instanceModel0: vec4<f32>,
  @location(5) instanceModel1: vec4<f32>,
  @location(6) instanceModel2: vec4<f32>,
  @location(7) instanceModel3: vec4<f32>,
) -> @builtin(position) vec4<f32> {
  let model = mat4x4<f32>(instanceModel0, instanceModel1, instanceModel2, instanceModel3);
  return shadowFrame.viewProjection * model * vec4<f32>(position, 1.0);
}
`;

// Skinned variant blends the joint matrices from the skin uniform (group 1)
// using the per-vertex joints/weights at locations 4..5.
const SKINNED_SHADOW_OBJECT_WGSL = /* wgsl */ `
struct SkinUniforms {
  jointMatrices: array<mat4x4<f32>, 128>,
};

@group(1) @binding(0) var<uniform> skin: SkinUniforms;

@vertex
fn vs_shadow(
  @location(0) position: vec3<f32>,
  @location(4) joints: vec4<f32>,
  @location(5) weights: vec4<f32>,
) -> @builtin(position) vec4<f32> {
  let skinMatrix =
    skin.jointMatrices[i32(joints.x)] * weights.x +
    skin.jointMatrices[i32(joints.y)] * weights.y +
    skin.jointMatrices[i32(joints.z)] * weights.z +
    skin.jointMatrices[i32(joints.w)] * weights.w;
  return shadowFrame.viewProjection * skinMatrix * vec4<f32>(position, 1.0);
}
`;

/**
 * Depth-only shader for the shadow pass. Renders shadow casters from a
 * shadow-casting light's view (directional orthographic, spot perspective, or
 * one of the six point-light cube faces) into its shadow map. Uses group 1 for
 * the object uniform, matching the shadow pipeline layout (frame + object only,
 * no material group needed in the depth pass).
 */
export const SHADOW_SHADER_WGSL = `${SHADOW_FRAME_WGSL}${STATIC_SHADOW_OBJECT_WGSL}`;

/** Shadow depth shader for `InstancedMesh` (model matrix comes from instance attributes). */
export const SHADOW_INSTANCED_SHADER_WGSL = `${SHADOW_FRAME_WGSL}${INSTANCED_SHADOW_OBJECT_WGSL}`;

/** Shadow depth shader for `SkinnedMesh` (skinning from the skin uniform in group 1). */
export const SHADOW_SKINNED_SHADER_WGSL = `${SHADOW_FRAME_WGSL}${SKINNED_SHADOW_OBJECT_WGSL}`;
