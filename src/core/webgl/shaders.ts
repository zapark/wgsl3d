import type { MaterialDefinition } from '../material/defineMaterial';
import { basicDefinition, blinnPhongDefinition, pbrDefinition } from '../material/materials';
import { FRAME_UNIFORM_LAYOUT, MATERIAL_UNIFORM_LAYOUT } from '../shader/uniformLayout';

/** Lighting model used by the GLSL ES 3.00 material shaders. */
export type WebGLMaterialKind = 'basic' | 'lambert' | 'blinn-phong' | 'pbr';

/**
 * Maps a material definition to the closest built-in GLSL lighting model.
 * Custom WGSL definitions have no GLSL counterpart and resolve to `'lambert'`;
 * callers are expected to warn once when that happens.
 */
export function resolveWebGLMaterialKind(definition: MaterialDefinition): WebGLMaterialKind {
  if (definition === basicDefinition) return 'basic';
  if (definition === blinnPhongDefinition) return 'blinn-phong';
  if (definition === pbrDefinition) return 'pbr';
  return 'lambert';
}

const VERTEX_ATTRIBUTES_HEADER = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aColor;
layout(location = 3) in vec2 aUv;
`;

const VERTEX_OUTPUTS = `
out vec3 vWorldPosition;
out vec3 vNormal;
out vec3 vColor;
out vec2 vUv;
`;

const STATIC_VERTEX_SHADER = `${VERTEX_ATTRIBUTES_HEADER}
uniform mat4 uViewProjection;
uniform mat4 uModel;
uniform mat4 uNormalMatrix;
${VERTEX_OUTPUTS}
void main() {
  vec4 worldPosition = uModel * vec4(aPosition, 1.0);
  gl_Position = uViewProjection * worldPosition;
  vWorldPosition = worldPosition.xyz;
  vNormal = (uNormalMatrix * vec4(aNormal, 0.0)).xyz;
  vColor = aColor;
  vUv = aUv;
}
`;

const INSTANCED_ATTRIBUTES_HEADER = `${VERTEX_ATTRIBUTES_HEADER}layout(location = 4) in vec4 iModel0;
layout(location = 5) in vec4 iModel1;
layout(location = 6) in vec4 iModel2;
layout(location = 7) in vec4 iModel3;
layout(location = 8) in vec4 iNormal0;
layout(location = 9) in vec4 iNormal1;
layout(location = 10) in vec4 iNormal2;
layout(location = 11) in vec4 iNormal3;
layout(location = 12) in vec4 iColor;
`;

const INSTANCED_VERTEX_SHADER = `${INSTANCED_ATTRIBUTES_HEADER}
uniform mat4 uViewProjection;
${VERTEX_OUTPUTS}
void main() {
  mat4 model = mat4(iModel0, iModel1, iModel2, iModel3);
  mat4 normalMatrix = mat4(iNormal0, iNormal1, iNormal2, iNormal3);
  vec4 worldPosition = model * vec4(aPosition, 1.0);
  gl_Position = uViewProjection * worldPosition;
  vWorldPosition = worldPosition.xyz;
  vNormal = (normalMatrix * vec4(aNormal, 0.0)).xyz;
  vColor = aColor * iColor.rgb;
  vUv = aUv;
}
`;

const SKINNED_ATTRIBUTES_HEADER = `${VERTEX_ATTRIBUTES_HEADER}layout(location = 4) in vec4 aJoints;
layout(location = 5) in vec4 aWeights;
`;

const SKINNED_VERTEX_SHADER = `${SKINNED_ATTRIBUTES_HEADER}
uniform mat4 uViewProjection;
uniform mat4 uJointMatrices[128];
${VERTEX_OUTPUTS}
void main() {
  mat4 skinMatrix =
    uJointMatrices[int(aJoints.x)] * aWeights.x +
    uJointMatrices[int(aJoints.y)] * aWeights.y +
    uJointMatrices[int(aJoints.z)] * aWeights.z +
    uJointMatrices[int(aJoints.w)] * aWeights.w;
  vec4 worldPosition = skinMatrix * vec4(aPosition, 1.0);
  gl_Position = uViewProjection * worldPosition;
  vWorldPosition = worldPosition.xyz;
  vNormal = (skinMatrix * vec4(aNormal, 0.0)).xyz;
  vColor = aColor;
  vUv = aUv;
}
`;

const FRAGMENT_HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DShadow;
precision highp sampler2DArrayShadow;

in vec3 vWorldPosition;
in vec3 vNormal;
in vec3 vColor;
in vec2 vUv;

${FRAME_UNIFORM_LAYOUT.glslDeclarations}
${MATERIAL_UNIFORM_LAYOUT.glslDeclarations}
uniform sampler2D uBaseColorTexture;
uniform sampler2D uNormalTexture;
uniform sampler2D uMetallicRoughnessTexture;
uniform sampler2D uEmissiveTexture;
uniform sampler2D uOcclusionTexture;
uniform sampler2DShadow uShadowTexture;
uniform sampler2DShadow uSpotShadowTexture;
uniform sampler2DArrayShadow uPointShadowTexture;

out vec4 fragColor;
vec4 gPbr;
`;

// Port of src/materials/wgsl/normalMap.wgsl (same math, GLSL derivative intrinsics).
const PERTURB_NORMAL_GLSL = `
vec3 perturbNormalFromMap(vec3 normal, vec3 worldPosition, vec2 uv, vec3 tangentNormal) {
  vec3 n = normalize(normal);
  vec3 q0 = dFdx(worldPosition);
  vec3 q1 = dFdy(worldPosition);
  vec2 st0 = dFdx(uv);
  vec2 st1 = dFdy(uv);
  vec3 q1perp = cross(q1, n);
  vec3 q0perp = cross(n, q0);
  vec3 t = q1perp * st0.x + q0perp * st1.x;
  vec3 b = q1perp * st0.y + q0perp * st1.y;
  float det = max(dot(t, t), dot(b, b));
  if (det < 1e-12) {
    return n;
  }
  float scale = inversesqrt(det);
  return normalize(t * (tangentNormal.x * scale) + b * (tangentNormal.y * scale) + n * tangentNormal.z);
}
`;

// WebGL depth textures are sampled with GL NDC (y up, z in [-1, 1]); the
// shadow render target stores window depth in [0, 1], so the comparison
// reference is ndc.z * 0.5 + 0.5. uRenderParams.x is the PCF radius in texels
// and uRenderParams.y the shadow map texel size (0 = hard single tap).
const SAMPLE_SHADOW_GLSL = `
float sampleShadow(vec3 worldPosition, vec3 worldNormal) {
  vec3 normal = dot(worldNormal, worldNormal) > 0.0 ? normalize(worldNormal) : vec3(0.0, 1.0, 0.0);
  vec3 offsetPosition = worldPosition + normal * uShadowParams.y;
  vec4 clip = uShadowViewProjection * vec4(offsetPosition, 1.0);
  vec3 ndc = clip.xyz / clip.w;
  if (ndc.z < -1.0 || ndc.z > 1.0) {
    return 1.0;
  }
  vec2 uv = ndc.xy * 0.5 + 0.5;
  float reference = clamp(ndc.z * 0.5 + 0.5 - uShadowParams.x, 0.0, 1.0);
  float radius = uRenderParams.x;
  float texel = uRenderParams.y * radius;
  float lit;
  if (radius > 0.0 && uRenderParams.y > 0.0) {
    lit = 0.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 sampleUv = uv + vec2(float(x), float(y)) * texel;
        if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) {
          lit += 1.0;
        } else {
          lit += texture(uShadowTexture, vec3(sampleUv, reference));
        }
      }
    }
    lit /= 9.0;
  } else {
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      return 1.0;
    }
    lit = texture(uShadowTexture, vec3(uv, reference));
  }
  return mix(1.0, lit, uShadowParams.z);
}
`;

// Spot shadow: single perspective map, same GL window-depth comparison as the
// directional shadow. uShadowRenderParams.xy = spot PCF softness / texel size.
const SAMPLE_SPOT_SHADOW_GLSL = `
float sampleSpotShadow(vec3 worldPosition, vec3 worldNormal) {
  vec3 normal = dot(worldNormal, worldNormal) > 0.0 ? normalize(worldNormal) : vec3(0.0, 1.0, 0.0);
  vec3 offsetPosition = worldPosition + normal * uSpotShadowParams.y;
  vec4 clip = uSpotShadowViewProjection * vec4(offsetPosition, 1.0);
  if (clip.w <= 0.0) {
    return 1.0;
  }
  vec3 ndc = clip.xyz / clip.w;
  if (ndc.z < -1.0 || ndc.z > 1.0) {
    return 1.0;
  }
  vec2 uv = ndc.xy * 0.5 + 0.5;
  float reference = clamp(ndc.z * 0.5 + 0.5 - uSpotShadowParams.x, 0.0, 1.0);
  float radius = uShadowRenderParams.x;
  float texel = uShadowRenderParams.y * radius;
  float lit;
  if (radius > 0.0 && uShadowRenderParams.y > 0.0) {
    lit = 0.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 sampleUv = uv + vec2(float(x), float(y)) * texel;
        if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) {
          lit += 1.0;
        } else {
          lit += texture(uSpotShadowTexture, vec3(sampleUv, reference));
        }
      }
    }
    lit /= 9.0;
  } else {
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      return 1.0;
    }
    lit = texture(uSpotShadowTexture, vec3(uv, reference));
  }
  return mix(1.0, lit, uSpotShadowParams.z);
}
`;

// Point shadow: six 90-degree perspective faces packed in a depth array texture
// (layers +X, -X, +Y, -Y, +Z, -Z). The face and its uv are derived from the
// same basis the shadow pass uses (see Renderer.prepareShadow), then compared
// against the perspective depth in the same way as the other shadow maps.
const SAMPLE_POINT_SHADOW_GLSL = `
float samplePointShadow(vec3 worldPosition, vec3 worldNormal, vec3 lightPosition) {
  vec3 normal = dot(worldNormal, worldNormal) > 0.0 ? normalize(worldNormal) : vec3(0.0, 1.0, 0.0);
  vec3 offsetPosition = worldPosition + normal * uPointShadowParams.y;
  vec3 delta = offsetPosition - lightPosition;
  if (dot(delta, delta) < 1e-10) {
    return 1.0;
  }
  vec3 ad = abs(delta);
  vec2 ndc;
  int layer;
  if (ad.x >= ad.y && ad.x >= ad.z) {
    float sign = delta.x >= 0.0 ? 1.0 : -1.0;
    ndc = vec2(delta.z * sign, delta.y) / ad.x;
    layer = delta.x >= 0.0 ? 0 : 1;
  } else if (ad.y >= ad.z) {
    float sign = delta.y >= 0.0 ? 1.0 : -1.0;
    ndc = vec2(delta.x * sign, delta.z) / ad.y;
    layer = delta.y >= 0.0 ? 2 : 3;
  } else {
    float sign = delta.z >= 0.0 ? -1.0 : 1.0;
    ndc = vec2(delta.x * sign, delta.y) / ad.z;
    layer = delta.z >= 0.0 ? 4 : 5;
  }
  // Perspective depth uses the distance along the cube face axis (dominant component),
  // not the Euclidean length, so it matches what the face's projection matrix wrote.
  float axial = max(max(ad.x, ad.y), max(ad.z, 1e-5));
  float near = uPointShadowRange.x;
  float far = uPointShadowRange.y;
  float reference = clamp((far / (far - near)) * (1.0 - near / axial) - uPointShadowParams.x, 0.0, 1.0);
  vec2 uv = ndc * 0.5 + 0.5;
  float radius = uShadowRenderParams.z;
  float texel = uShadowRenderParams.w * radius;
  float lit;
  if (radius > 0.0 && uShadowRenderParams.w > 0.0) {
    lit = 0.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 sampleUv = uv + vec2(float(x), float(y)) * texel;
        if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) {
          lit += 1.0;
        } else {
          lit += texture(uPointShadowTexture, vec4(sampleUv, float(layer), reference));
        }
      }
    }
    lit /= 9.0;
  } else {
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      return 1.0;
    }
    lit = texture(uPointShadowTexture, vec4(uv, float(layer), reference));
  }
  return mix(1.0, lit, uPointShadowParams.z);
}
`;

// Port of the WGSL color-space helpers: exact sRGB transfer functions, gated by
// uRenderParams.z (inputs decode to linear) and uRenderParams.w (output encode).
const COLOR_SPACE_GLSL = `
float srgbToLinearComponent(float c) {
  if (c <= 0.04045) {
    return c / 12.92;
  }
  return pow((c + 0.055) / 1.055, 2.4);
}

vec3 srgbToLinear(vec3 color) {
  return vec3(
    srgbToLinearComponent(color.r),
    srgbToLinearComponent(color.g),
    srgbToLinearComponent(color.b)
  );
}

float linearToSrgbComponent(float c) {
  float clamped = clamp(c, 0.0, 1.0);
  if (clamped <= 0.0031308) {
    return clamped * 12.92;
  }
  return 1.055 * pow(clamped, 1.0 / 2.4) - 0.055;
}

vec3 linearToSrgb(vec3 color) {
  return vec3(
    linearToSrgbComponent(color.r),
    linearToSrgbComponent(color.g),
    linearToSrgbComponent(color.b)
  );
}

vec3 decodeColor(vec3 color, bool linearWorkflow) {
  return linearWorkflow ? srgbToLinear(color) : color;
}
`;

// Ports of src/materials/wgsl/{basic,lambert,blinnPhong}.wgsl.
const BASIC_FUNCTIONS_GLSL = `
vec3 materialAmbient(vec3 baseColor, vec3 ambientColor, vec4 params) {
  return baseColor;
}

vec3 materialLight(vec3 normal, vec3 viewDir, vec3 baseColor, vec3 lightDir, vec3 lightColor, vec4 params) {
  return vec3(0.0);
}
`;

const LAMBERT_FUNCTIONS_GLSL = `
float lambertDiffuse(vec3 normal, vec3 lightDir) {
  return max(dot(normal, lightDir), 0.0);
}

vec3 materialAmbient(vec3 baseColor, vec3 ambientColor, vec4 params) {
  return baseColor * ambientColor;
}

vec3 materialLight(vec3 normal, vec3 viewDir, vec3 baseColor, vec3 lightDir, vec3 lightColor, vec4 params) {
  return baseColor * lightColor * lambertDiffuse(normal, lightDir);
}
`;

const BLINN_PHONG_FUNCTIONS_GLSL = `
float lambertDiffuse(vec3 normal, vec3 lightDir) {
  return max(dot(normal, lightDir), 0.0);
}

float blinnPhongSpecular(vec3 normal, vec3 lightDir, vec3 viewDir, float shininess) {
  vec3 halfVec = normalize(lightDir + viewDir);
  return pow(max(dot(normal, halfVec), 0.0), shininess);
}

vec3 materialAmbient(vec3 baseColor, vec3 ambientColor, vec4 params) {
  return baseColor * ambientColor;
}

vec3 materialLight(vec3 normal, vec3 viewDir, vec3 baseColor, vec3 lightDir, vec3 lightColor, vec4 params) {
  float shininess = max(params.x, 1.0);
  float diffuse = lambertDiffuse(normal, lightDir);
  vec3 lit = baseColor * diffuse;
  if (diffuse > 0.0) {
    lit += vec3(blinnPhongSpecular(normal, lightDir, viewDir, shininess));
  }
  return lightColor * lit;
}
`;

const PBR_FUNCTIONS_GLSL = `
const float PBR_PI = 3.141592653589793;
const float PBR_MIN_ROUGHNESS = 0.04;

float pbrDistributionGGX(float nDotH, float roughness) {
  float a = roughness * roughness;
  float a2 = a * a;
  float denominator = nDotH * nDotH * (a2 - 1.0) + 1.0;
  return a2 / max(PBR_PI * denominator * denominator, 1e-6);
}

float pbrGeometrySchlickGGX(float nDotX, float roughness) {
  float r = roughness + 1.0;
  float k = (r * r) / 8.0;
  return nDotX / max(nDotX * (1.0 - k) + k, 1e-5);
}

float pbrGeometrySmith(float nDotV, float nDotL, float roughness) {
  return pbrGeometrySchlickGGX(nDotV, roughness) * pbrGeometrySchlickGGX(nDotL, roughness);
}

vec3 pbrFresnelSchlick(float cosTheta, vec3 f0) {
  return f0 + (vec3(1.0) - f0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

vec3 materialAmbient(vec3 baseColor, vec3 ambientColor, vec4 params) {
  return baseColor * ambientColor;
}

vec3 materialLight(vec3 normal, vec3 viewDir, vec3 baseColor, vec3 lightDir, vec3 lightColor, vec4 params) {
  float metallic = clamp(gPbr.x, 0.0, 1.0);
  float roughness = clamp(gPbr.y, PBR_MIN_ROUGHNESS, 1.0);
  vec3 n = normalize(normal);
  vec3 v = normalize(viewDir);
  vec3 l = normalize(lightDir);
  vec3 h = normalize(v + l);
  float nDotL = max(dot(n, l), 0.0);
  if (nDotL <= 0.0) {
    return vec3(0.0);
  }
  float nDotV = max(dot(n, v), 1e-4);
  float nDotH = max(dot(n, h), 0.0);
  float hDotV = max(dot(h, v), 0.0);
  vec3 f0 = mix(vec3(0.04), baseColor, vec3(metallic));
  float distribution = pbrDistributionGGX(nDotH, roughness);
  float geometry = pbrGeometrySmith(nDotV, nDotL, roughness);
  vec3 fresnel = pbrFresnelSchlick(hDotV, f0);
  vec3 specular = (distribution * geometry * fresnel) / max(4.0 * nDotV * nDotL, 1e-4);
  vec3 kd = (vec3(1.0) - fresnel) * (1.0 - metallic);
  vec3 diffuse = kd * baseColor / PBR_PI;
  return (diffuse + specular) * lightColor * nDotL;
}
`;

const MATERIAL_FUNCTIONS: Record<WebGLMaterialKind, string> = {
  basic: BASIC_FUNCTIONS_GLSL,
  lambert: LAMBERT_FUNCTIONS_GLSL,
  'blinn-phong': BLINN_PHONG_FUNCTIONS_GLSL,
  pbr: PBR_FUNCTIONS_GLSL,
};

const MAIN_FRAGMENT_GLSL = `
vec3 applyFog(vec3 color, vec3 worldPosition, bool linearWorkflow) {
  float mode = uFogParams.x;
  if (mode < 0.5) {
    return color;
  }
  float distanceToCamera = length(uCameraPosition - worldPosition);
  float amount = 0.0;
  if (mode < 1.5) {
    amount = clamp((distanceToCamera - uFogParams.y) / max(uFogParams.z - uFogParams.y, 1e-4), 0.0, 1.0);
  } else {
    float scaled = uFogParams.y * distanceToCamera;
    amount = 1.0 - exp(-(scaled * scaled));
  }
  vec3 fogColor = decodeColor(uFogColor.rgb, linearWorkflow);
  return mix(color, fogColor, clamp(amount * uFogColor.a, 0.0, 1.0));
}

void main() {
  bool linearWorkflow = uRenderParams.z > 0.5;
  vec2 uv = vUv * uMaterialParams.w;
  vec4 sampled = texture(uBaseColorTexture, uv);
  float alpha = uMaterialColor.a * sampled.a;
  vec3 tangentNormal = texture(uNormalTexture, uv).xyz * 2.0 - 1.0;
  vec4 metallicRoughness = texture(uMetallicRoughnessTexture, uv);
  float occlusionStrength = clamp(uMaterialPbr.z, 0.0, 1.0);
  float occlusion = mix(1.0, texture(uOcclusionTexture, uv).r, occlusionStrength);
  gPbr = vec4(
    clamp(uMaterialPbr.x * metallicRoughness.b, 0.0, 1.0),
    clamp(uMaterialPbr.y * metallicRoughness.g, 0.0, 1.0),
    occlusionStrength,
    0.0
  );
  vec3 faceNormal = gl_FrontFacing ? vNormal : -vNormal;
  vec3 baseColor = decodeColor(uMaterialColor.rgb, linearWorkflow) * decodeColor(vColor, linearWorkflow) * decodeColor(sampled.rgb, linearWorkflow);
  vec3 normal = perturbNormalFromMap(
    faceNormal,
    vWorldPosition,
    uv,
    vec3(tangentNormal.x * uMaterialParams.y, tangentNormal.y * uMaterialParams.z, tangentNormal.z)
  );
  vec3 viewDir = normalize(uCameraPosition - vWorldPosition);
  vec3 ambientColor = decodeColor(uAmbientColor, linearWorkflow);
  vec3 shaded = materialAmbient(baseColor, ambientColor, uMaterialParams) * occlusion;
  int shadowIndex = int(uShadowParams.w);
  for (int i = 0; i < 4; i++) {
    vec3 lightColor = decodeColor(uLightColors[i], linearWorkflow);
    float shadowFactor = 1.0;
    if (i == shadowIndex) {
      shadowFactor = sampleShadow(vWorldPosition, faceNormal);
    }
    shaded += materialLight(normal, viewDir, baseColor, uLightDirections[i], lightColor, uMaterialParams) * shadowFactor;
  }
  int pointShadowIndex = int(uPointShadowParams.w);
  for (int i = 0; i < 4; i++) {
    vec3 lightColor = decodeColor(uPointLightColors[i].rgb, linearWorkflow);
    if (max(lightColor.r, max(lightColor.g, lightColor.b)) <= 0.0) {
      continue;
    }
    vec3 toLight = uPointLightPositions[i].xyz - vWorldPosition;
    float distanceSq = dot(toLight, toLight);
    if (distanceSq <= 1e-8) {
      continue;
    }
    float distance = sqrt(distanceSq);
    float ratio = clamp(1.0 - distance / uPointLightPositions[i].w, 0.0, 1.0);
    if (ratio <= 0.0) {
      continue;
    }
    float attenuation = pow(ratio, uPointLightColors[i].w);
    float shadowFactor = 1.0;
    if (i == pointShadowIndex) {
      shadowFactor = samplePointShadow(vWorldPosition, faceNormal, uPointLightPositions[i].xyz);
    }
    shaded += materialLight(normal, viewDir, baseColor, toLight / distance, lightColor * attenuation, uMaterialParams) * shadowFactor;
  }
  int spotShadowIndex = int(uSpotShadowParams.w);
  for (int i = 0; i < 4; i++) {
    vec3 lightColor = decodeColor(uSpotLightColors[i].rgb, linearWorkflow);
    if (max(lightColor.r, max(lightColor.g, lightColor.b)) <= 0.0) {
      continue;
    }
    vec3 toLight = uSpotLightPositions[i].xyz - vWorldPosition;
    float distanceSq = dot(toLight, toLight);
    if (distanceSq <= 1e-8) {
      continue;
    }
    float distance = sqrt(distanceSq);
    float ratio = clamp(1.0 - distance / uSpotLightPositions[i].w, 0.0, 1.0);
    if (ratio <= 0.0) {
      continue;
    }
    vec3 lightDir = toLight / distance;
    float cosAngle = dot(-lightDir, uSpotLightDirections[i].xyz);
    float cone = smoothstep(uSpotLightDirections[i].w, uSpotLightParams[i].x, cosAngle);
    if (cone <= 0.0) {
      continue;
    }
    float attenuation = pow(ratio, uSpotLightColors[i].w) * cone;
    float shadowFactor = 1.0;
    if (i == spotShadowIndex) {
      shadowFactor = sampleSpotShadow(vWorldPosition, faceNormal);
    }
    shaded += materialLight(normal, viewDir, baseColor, lightDir, lightColor * attenuation, uMaterialParams) * shadowFactor;
  }
  vec3 emissive = decodeColor(uMaterialEmissive.rgb, linearWorkflow) * decodeColor(texture(uEmissiveTexture, uv).rgb, linearWorkflow);
  shaded += emissive;
  if (uMaterialPbr.w > 0.5) {
    shaded = applyFog(shaded, vWorldPosition, linearWorkflow);
  }
  if (uRenderParams.w > 0.5) {
    shaded = linearToSrgb(shaded);
  }
  fragColor = vec4(shaded, alpha);
}
`;

export interface WebGLMaterialShaderSources {
  vertex: string;
  fragment: string;
}

/** Returns the GLSL ES 3.00 vertex/fragment sources for a built-in lighting kind. */
export function createWebGLMaterialShader(
  kind: WebGLMaterialKind,
  instanced: boolean,
  skinned = false,
): WebGLMaterialShaderSources {
  return {
    vertex: skinned ? SKINNED_VERTEX_SHADER : instanced ? INSTANCED_VERTEX_SHADER : STATIC_VERTEX_SHADER,
    fragment: `${FRAGMENT_HEADER}${MATERIAL_FUNCTIONS[kind]}${PERTURB_NORMAL_GLSL}${SAMPLE_SHADOW_GLSL}${SAMPLE_SPOT_SHADOW_GLSL}${SAMPLE_POINT_SHADOW_GLSL}${COLOR_SPACE_GLSL}${MAIN_FRAGMENT_GLSL}`,
  };
}

const SHADOW_STATIC_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec3 aPosition;
uniform mat4 uShadowViewProjection;
uniform mat4 uModel;
void main() {
  gl_Position = uShadowViewProjection * uModel * vec4(aPosition, 1.0);
}
`;

const SHADOW_INSTANCED_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 4) in vec4 iModel0;
layout(location = 5) in vec4 iModel1;
layout(location = 6) in vec4 iModel2;
layout(location = 7) in vec4 iModel3;
uniform mat4 uShadowViewProjection;
void main() {
  mat4 model = mat4(iModel0, iModel1, iModel2, iModel3);
  gl_Position = uShadowViewProjection * model * vec4(aPosition, 1.0);
}
`;

const SHADOW_SKINNED_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 4) in vec4 aJoints;
layout(location = 5) in vec4 aWeights;
uniform mat4 uShadowViewProjection;
uniform mat4 uJointMatrices[128];
void main() {
  mat4 skinMatrix =
    uJointMatrices[int(aJoints.x)] * aWeights.x +
    uJointMatrices[int(aJoints.y)] * aWeights.y +
    uJointMatrices[int(aJoints.z)] * aWeights.z +
    uJointMatrices[int(aJoints.w)] * aWeights.w;
  gl_Position = uShadowViewProjection * skinMatrix * vec4(aPosition, 1.0);
}
`;

const SHADOW_FRAGMENT_GLSL = `#version 300 es
precision highp float;
out vec4 fragColor;
void main() {
  fragColor = vec4(1.0);
}
`;

/** Returns the GLSL ES 3.00 sources for the depth-only shadow pass. */
export function createWebGLShadowShader(instanced: boolean, skinned = false): WebGLMaterialShaderSources {
  return {
    vertex: skinned
      ? SHADOW_SKINNED_VERTEX_GLSL
      : instanced
        ? SHADOW_INSTANCED_VERTEX_GLSL
        : SHADOW_STATIC_VERTEX_GLSL,
    fragment: SHADOW_FRAGMENT_GLSL,
  };
}
