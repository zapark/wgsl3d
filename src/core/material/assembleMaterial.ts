import normalMapWgsl from '../../materials/wgsl/normalMap.wgsl?raw';
import {
  FRAME_UNIFORM_LAYOUT,
  MATERIAL_UNIFORM_LAYOUT,
  OBJECT_UNIFORM_LAYOUT,
} from '../shader/uniformLayout';
import type { MaterialDefinition } from './defineMaterial';

const INTERFACE_WGSL = /* wgsl */ `
${FRAME_UNIFORM_LAYOUT.wgslStruct}

${OBJECT_UNIFORM_LAYOUT.wgslStruct}

${MATERIAL_UNIFORM_LAYOUT.wgslStruct}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var shadowTexture: texture_depth_2d;
@group(0) @binding(2) var shadowSampler: sampler_comparison;
@group(0) @binding(3) var spotShadowTexture: texture_depth_2d;
@group(0) @binding(4) var pointShadowTexture: texture_depth_2d_array;
@group(1) @binding(0) var<uniform> material: MaterialUniforms;
@group(1) @binding(1) var baseColorTexture: texture_2d<f32>;
@group(1) @binding(2) var materialSampler: sampler;
@group(1) @binding(3) var normalTexture: texture_2d<f32>;
@group(1) @binding(4) var metallicRoughnessTexture: texture_2d<f32>;
@group(1) @binding(5) var emissiveTexture: texture_2d<f32>;
@group(1) @binding(6) var occlusionTexture: texture_2d<f32>;
@group(2) @binding(0) var<uniform> object: ObjectUniforms;

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) worldPosition: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) uv: vec2<f32>,
};
`;

const STATIC_VERTEX_WGSL = /* wgsl */ `
struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) uv: vec2<f32>,
};

@vertex
fn vs_main(input: VertexInput) -> VertexOutput {
  var out: VertexOutput;
  let worldPosition = object.model * vec4<f32>(input.position, 1.0);
  out.position = frame.viewProjection * worldPosition;
  out.worldPosition = worldPosition.xyz;
  out.normal = (object.normalMatrix * vec4<f32>(input.normal, 0.0)).xyz;
  out.color = input.color;
  out.uv = input.uv;
  return out;
}
`;

const INSTANCED_VERTEX_WGSL = /* wgsl */ `
struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) uv: vec2<f32>,
  @location(4) instanceModel0: vec4<f32>,
  @location(5) instanceModel1: vec4<f32>,
  @location(6) instanceModel2: vec4<f32>,
  @location(7) instanceModel3: vec4<f32>,
  @location(8) instanceNormal0: vec4<f32>,
  @location(9) instanceNormal1: vec4<f32>,
  @location(10) instanceNormal2: vec4<f32>,
  @location(11) instanceNormal3: vec4<f32>,
  @location(12) instanceColor: vec4<f32>,
};

@vertex
fn vs_main(input: VertexInput) -> VertexOutput {
  var out: VertexOutput;
  let model = mat4x4<f32>(input.instanceModel0, input.instanceModel1, input.instanceModel2, input.instanceModel3);
  let normalMatrix = mat4x4<f32>(input.instanceNormal0, input.instanceNormal1, input.instanceNormal2, input.instanceNormal3);
  let worldPosition = model * vec4<f32>(input.position, 1.0);
  out.position = frame.viewProjection * worldPosition;
  out.worldPosition = worldPosition.xyz;
  out.normal = (normalMatrix * vec4<f32>(input.normal, 0.0)).xyz;
  out.color = input.color * input.instanceColor.rgb;
  out.uv = input.uv;
  return out;
}
`;

const SKIN_UNIFORM_WGSL = /* wgsl */ `
struct SkinUniforms {
  jointMatrices: array<mat4x4<f32>, 128>,
};

@group(3) @binding(0) var<uniform> skin: SkinUniforms;
`;

const SKINNED_VERTEX_WGSL = /* wgsl */ `
struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) uv: vec2<f32>,
  @location(4) joints: vec4<f32>,
  @location(5) weights: vec4<f32>,
};

@vertex
fn vs_main(input: VertexInput) -> VertexOutput {
  var out: VertexOutput;
  let skinMatrix =
    skin.jointMatrices[i32(input.joints.x)] * input.weights.x +
    skin.jointMatrices[i32(input.joints.y)] * input.weights.y +
    skin.jointMatrices[i32(input.joints.z)] * input.weights.z +
    skin.jointMatrices[i32(input.joints.w)] * input.weights.w;
  let worldPosition = skinMatrix * vec4<f32>(input.position, 1.0);
  out.position = frame.viewProjection * worldPosition;
  out.worldPosition = worldPosition.xyz;
  out.normal = (skinMatrix * vec4<f32>(input.normal, 0.0)).xyz;
  out.color = input.color;
  out.uv = input.uv;
  return out;
}
`;

export interface AssembleMaterialOptions {
  /** Selects the vertex stage that reads per-instance matrices/color from locations 4..12. */
  instanced?: boolean;
  /** Selects the vertex stage that reads skin joints/weights from locations 4..5 and the skin uniform (group 3). */
  skinned?: boolean;
}

const SHADOW_SAMPLE_WGSL = /* wgsl */ `
fn sampleShadow(worldPosition: vec3<f32>, worldNormal: vec3<f32>) -> f32 {
  let normal = select(vec3<f32>(0.0, 1.0, 0.0), normalize(worldNormal), dot(worldNormal, worldNormal) > 0.0);
  let offsetPosition = worldPosition + normal * frame.shadowParams.y;
  let clip = frame.shadowViewProjection * vec4<f32>(offsetPosition, 1.0);
  let ndc = clip.xyz / clip.w;
  if (ndc.z < 0.0 || ndc.z > 1.0) {
    return 1.0;
  }
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let reference = ndc.z - frame.shadowParams.x;
  let radius = frame.renderParams.x;
  let texel = frame.renderParams.y * radius;
  var lit = 0.0;
  if (radius > 0.0 && frame.renderParams.y > 0.0) {
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let sampleUv = uv + vec2<f32>(f32(x), f32(y)) * texel;
        if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) {
          lit += 1.0;
        } else {
          lit += textureSampleCompareLevel(shadowTexture, shadowSampler, sampleUv, reference);
        }
      }
    }
    lit = lit / 9.0;
  } else {
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      return 1.0;
    }
    lit = textureSampleCompareLevel(shadowTexture, shadowSampler, uv, reference);
  }
  return mix(1.0, lit, frame.shadowParams.z);
}

fn sampleSpotShadow(worldPosition: vec3<f32>, worldNormal: vec3<f32>) -> f32 {
  let normal = select(vec3<f32>(0.0, 1.0, 0.0), normalize(worldNormal), dot(worldNormal, worldNormal) > 0.0);
  let offsetPosition = worldPosition + normal * frame.spotShadowParams.y;
  let clip = frame.spotShadowViewProjection * vec4<f32>(offsetPosition, 1.0);
  if (clip.w <= 0.0) {
    return 1.0;
  }
  let ndc = clip.xyz / clip.w;
  if (ndc.z < 0.0 || ndc.z > 1.0) {
    return 1.0;
  }
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let reference = ndc.z - frame.spotShadowParams.x;
  let radius = frame.shadowRenderParams.x;
  let texel = frame.shadowRenderParams.y * radius;
  var lit = 0.0;
  if (radius > 0.0 && frame.shadowRenderParams.y > 0.0) {
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let sampleUv = uv + vec2<f32>(f32(x), f32(y)) * texel;
        if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) {
          lit += 1.0;
        } else {
          lit += textureSampleCompareLevel(spotShadowTexture, shadowSampler, sampleUv, reference);
        }
      }
    }
    lit = lit / 9.0;
  } else {
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      return 1.0;
    }
    lit = textureSampleCompareLevel(spotShadowTexture, shadowSampler, uv, reference);
  }
  return mix(1.0, lit, frame.spotShadowParams.z);
}

fn samplePointShadow(worldPosition: vec3<f32>, worldNormal: vec3<f32>, lightPosition: vec3<f32>) -> f32 {
  let normal = select(vec3<f32>(0.0, 1.0, 0.0), normalize(worldNormal), dot(worldNormal, worldNormal) > 0.0);
  let offsetPosition = worldPosition + normal * frame.pointShadowParams.y;
  let delta = offsetPosition - lightPosition;
  if (dot(delta, delta) < 1e-10) {
    return 1.0;
  }
  let ad = abs(delta);
  var ndc: vec2<f32>;
  var layer: i32;
  if (ad.x >= ad.y && ad.x >= ad.z) {
    let sign = select(-1.0, 1.0, delta.x >= 0.0);
    ndc = vec2<f32>(delta.z * sign, delta.y) / ad.x;
    layer = select(1, 0, delta.x >= 0.0);
  } else if (ad.y >= ad.z) {
    let sign = select(-1.0, 1.0, delta.y >= 0.0);
    ndc = vec2<f32>(delta.x * sign, delta.z) / ad.y;
    layer = select(3, 2, delta.y >= 0.0);
  } else {
    let sign = select(1.0, -1.0, delta.z >= 0.0);
    ndc = vec2<f32>(delta.x * sign, delta.y) / ad.z;
    layer = select(5, 4, delta.z >= 0.0);
  }
  // Perspective depth uses the distance along the cube face axis (dominant component),
  // not the Euclidean length, so it matches what the face's projection matrix wrote.
  let axial = max(max(ad.x, ad.y), max(ad.z, 1e-5));
  let near = frame.pointShadowRange.x;
  let far = frame.pointShadowRange.y;
  let reference = clamp((far / (far - near)) * (1.0 - near / axial) - frame.pointShadowParams.x, 0.0, 1.0);
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let radius = frame.shadowRenderParams.z;
  let texel = frame.shadowRenderParams.w * radius;
  var lit = 0.0;
  if (radius > 0.0 && frame.shadowRenderParams.w > 0.0) {
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let sampleUv = uv + vec2<f32>(f32(x), f32(y)) * texel;
        if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) {
          lit += 1.0;
        } else {
          lit += textureSampleCompareLevel(pointShadowTexture, shadowSampler, sampleUv, layer, reference);
        }
      }
    }
    lit = lit / 9.0;
  } else {
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      return 1.0;
    }
    lit = textureSampleCompareLevel(pointShadowTexture, shadowSampler, uv, layer, reference);
  }
  return mix(1.0, lit, frame.pointShadowParams.z);
}
`;

const COLOR_SPACE_WGSL = /* wgsl */ `
fn srgbToLinearComponent(c: f32) -> f32 {
  if (c <= 0.04045) {
    return c / 12.92;
  }
  return pow((c + 0.055) / 1.055, 2.4);
}

fn srgbToLinear(color: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    srgbToLinearComponent(color.r),
    srgbToLinearComponent(color.g),
    srgbToLinearComponent(color.b),
  );
}

fn linearToSrgbComponent(c: f32) -> f32 {
  let clamped = clamp(c, 0.0, 1.0);
  if (clamped <= 0.0031308) {
    return clamped * 12.92;
  }
  return 1.055 * pow(clamped, 1.0 / 2.4) - 0.055;
}

fn linearToSrgb(color: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    linearToSrgbComponent(color.r),
    linearToSrgbComponent(color.g),
    linearToSrgbComponent(color.b),
  );
}

fn decodeColor(color: vec3<f32>, linearWorkflow: bool) -> vec3<f32> {
  return select(color, srgbToLinear(color), linearWorkflow);
}

fn applyFog(color: vec3<f32>, worldPosition: vec3<f32>, linearWorkflow: bool) -> vec3<f32> {
  let mode = frame.fogParams.x;
  if (mode < 0.5) {
    return color;
  }
  let distance = length(frame.cameraPosition.xyz - worldPosition);
  var amount = 0.0;
  if (mode < 1.5) {
    amount = clamp((distance - frame.fogParams.y) / max(frame.fogParams.z - frame.fogParams.y, 1e-4), 0.0, 1.0);
  } else {
    let scaled = frame.fogParams.y * distance;
    amount = 1.0 - exp(-(scaled * scaled));
  }
  let fogColor = decodeColor(frame.fogColor.rgb, linearWorkflow);
  return mix(color, fogColor, clamp(amount * frame.fogColor.a, 0.0, 1.0));
}
`;

/**
 * Wraps a material's pure WGSL with the engine interface (uniform bindings,
 * texture bindings, vertex stage, fragment entry) into a complete shader
 * module source.
 */
export function assembleMaterialShader(definition: MaterialDefinition, options: AssembleMaterialOptions = {}): string {
  const skinned = options.skinned === true;
  const vertexWgsl = skinned
    ? SKINNED_VERTEX_WGSL
    : options.instanced
      ? INSTANCED_VERTEX_WGSL
      : STATIC_VERTEX_WGSL;
  const skinWgsl = skinned ? SKIN_UNIFORM_WGSL : '';
  const ambientName = definition.pbrAmbientFunction ?? definition.ambientFunction;
  const lightName = definition.pbrLightFunction ?? definition.lightFunction;
  const ambientPbrArg = definition.pbrAmbientFunction !== undefined ? ', pbr' : '';
  const lightPbrArg = definition.pbrLightFunction !== undefined ? ', pbr' : '';
  return `${INTERFACE_WGSL}
${skinWgsl}
${vertexWgsl}
${normalMapWgsl}
${SHADOW_SAMPLE_WGSL}
${COLOR_SPACE_WGSL}
// ---- material: ${definition.name} ----
${definition.wgsl}

fn engineAmbient(baseColor: vec3<f32>, ambientColor: vec3<f32>, params: vec4<f32>, pbr: vec4<f32>) -> vec3<f32> {
  return ${ambientName}(baseColor, ambientColor, params${ambientPbrArg});
}

fn engineLight(
  normal: vec3<f32>,
  viewDir: vec3<f32>,
  baseColor: vec3<f32>,
  lightDir: vec3<f32>,
  lightColor: vec3<f32>,
  params: vec4<f32>,
  pbr: vec4<f32>,
) -> vec3<f32> {
  return ${lightName}(normal, viewDir, baseColor, lightDir, lightColor, params${lightPbrArg});
}

@fragment
fn fs_main(input: VertexOutput, @builtin(front_facing) frontFacing: bool) -> @location(0) vec4<f32> {
  let linearWorkflow = frame.renderParams.z > 0.5;
  let uv = input.uv * material.params.w;
  let sampled = textureSample(baseColorTexture, materialSampler, uv);
  let textureColor = decodeColor(sampled.rgb, linearWorkflow);
  let alpha = material.color.a * sampled.a;
  let tangentNormal = textureSample(normalTexture, materialSampler, uv).xyz * 2.0 - 1.0;
  let metallicRoughness = textureSample(metallicRoughnessTexture, materialSampler, uv);
  let occlusionStrength = clamp(material.pbrParams.z, 0.0, 1.0);
  let occlusion = mix(1.0, textureSample(occlusionTexture, materialSampler, uv).r, occlusionStrength);
  let pbr = vec4<f32>(
    clamp(material.pbrParams.x * metallicRoughness.b, 0.0, 1.0),
    clamp(material.pbrParams.y * metallicRoughness.g, 0.0, 1.0),
    occlusionStrength,
    0.0,
  );
  let faceNormal = select(-input.normal, input.normal, frontFacing);
  let baseColor = decodeColor(material.color.rgb, linearWorkflow) * decodeColor(input.color, linearWorkflow) * textureColor;
  let normal = perturbNormalFromMap(
    faceNormal,
    input.worldPosition,
    uv,
    vec3<f32>(
      tangentNormal.x * material.params.y,
      tangentNormal.y * material.params.z,
      tangentNormal.z,
    ),
  );
  let viewDir = normalize(frame.cameraPosition.xyz - input.worldPosition);
  let ambientColor = decodeColor(frame.ambientColor.rgb, linearWorkflow);
  var shaded = engineAmbient(baseColor, ambientColor, material.params, pbr) * occlusion;
  let shadowIndex = i32(frame.shadowParams.w);
  for (var i = 0; i < 4; i++) {
    let lightColor = decodeColor(frame.lightColors[i].rgb, linearWorkflow);
    var shadowFactor = 1.0;
    if (i == shadowIndex) {
      shadowFactor = sampleShadow(input.worldPosition, faceNormal);
    }
    shaded += engineLight(
      normal,
      viewDir,
      baseColor,
      frame.lightDirections[i].xyz,
      lightColor,
      material.params,
      pbr,
    ) * shadowFactor;
  }
  let pointShadowIndex = i32(frame.pointShadowParams.w);
  for (var i = 0; i < 4; i++) {
    let lightColor = decodeColor(frame.pointLightColors[i].rgb, linearWorkflow);
    if (max(lightColor.r, max(lightColor.g, lightColor.b)) <= 0.0) {
      continue;
    }
    let toLight = frame.pointLightPositions[i].xyz - input.worldPosition;
    let distanceSq = dot(toLight, toLight);
    if (distanceSq <= 1e-8) {
      continue;
    }
    let distance = sqrt(distanceSq);
    let ratio = clamp(1.0 - distance / frame.pointLightPositions[i].w, 0.0, 1.0);
    if (ratio <= 0.0) {
      continue;
    }
    let attenuation = pow(ratio, frame.pointLightColors[i].w);
    var shadowFactor = 1.0;
    if (i == pointShadowIndex) {
      shadowFactor = samplePointShadow(input.worldPosition, faceNormal, frame.pointLightPositions[i].xyz);
    }
    shaded += engineLight(
      normal,
      viewDir,
      baseColor,
      toLight / distance,
      lightColor * attenuation,
      material.params,
      pbr,
    ) * shadowFactor;
  }
  let spotShadowIndex = i32(frame.spotShadowParams.w);
  for (var i = 0; i < 4; i++) {
    let lightColor = decodeColor(frame.spotLightColors[i].rgb, linearWorkflow);
    if (max(lightColor.r, max(lightColor.g, lightColor.b)) <= 0.0) {
      continue;
    }
    let toLight = frame.spotLightPositions[i].xyz - input.worldPosition;
    let distanceSq = dot(toLight, toLight);
    if (distanceSq <= 1e-8) {
      continue;
    }
    let distance = sqrt(distanceSq);
    let ratio = clamp(1.0 - distance / frame.spotLightPositions[i].w, 0.0, 1.0);
    if (ratio <= 0.0) {
      continue;
    }
    let lightDir = toLight / distance;
    let cosAngle = dot(-lightDir, frame.spotLightDirections[i].xyz);
    let cone = smoothstep(frame.spotLightDirections[i].w, frame.spotLightParams[i].x, cosAngle);
    if (cone <= 0.0) {
      continue;
    }
    let attenuation = pow(ratio, frame.spotLightColors[i].w) * cone;
    var shadowFactor = 1.0;
    if (i == spotShadowIndex) {
      shadowFactor = sampleSpotShadow(input.worldPosition, faceNormal);
    }
    shaded += engineLight(
      normal,
      viewDir,
      baseColor,
      lightDir,
      lightColor * attenuation,
      material.params,
      pbr,
    ) * shadowFactor;
  }
  let emissive = decodeColor(material.emissive.rgb, linearWorkflow) * decodeColor(
    textureSample(emissiveTexture, materialSampler, uv).rgb,
    linearWorkflow,
  );
  shaded += emissive;
  if (material.pbrParams.w > 0.5) {
    shaded = applyFog(shaded, input.worldPosition, linearWorkflow);
  }
  if (frame.renderParams.w > 0.5) {
    shaded = linearToSrgb(shaded);
  }
  return vec4<f32>(shaded, alpha);
}
`;
}
