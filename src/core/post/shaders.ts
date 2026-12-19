/** Fullscreen triangle shared by all post-processing fragment stages. */
export const FULLSCREEN_VERTEX_WGSL = /* wgsl */ `
struct FullscreenOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_fullscreen(@builtin(vertex_index) vertexIndex: u32) -> FullscreenOutput {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let clip = positions[vertexIndex];
  var out: FullscreenOutput;
  out.position = vec4<f32>(clip, 0.0, 1.0);
  out.uv = vec2<f32>(clip.x * 0.5 + 0.5, 0.5 - clip.y * 0.5);
  return out;
}
`;

/** params.values.x = bright-pass threshold. */
export const BLOOM_EXTRACT_FRAGMENT_WGSL = /* wgsl */ `
struct PostParams {
  values: vec4<f32>,
};

@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@group(0) @binding(1) var postSampler: sampler;
@group(0) @binding(2) var<uniform> params: PostParams;

@fragment
fn fs_extract(input: FullscreenOutput) -> @location(0) vec4<f32> {
  let color = textureSample(sourceTexture, postSampler, input.uv);
  let brightness = max(color.r, max(color.g, color.b));
  let threshold = params.values.x;
  let weight = smoothstep(threshold, threshold + 0.25, brightness);
  return vec4<f32>(color.rgb * weight, 1.0);
}
`;

/** params.values.xy = one blur step in UV space (half-resolution texel). */
export const BLUR_FRAGMENT_WGSL = /* wgsl */ `
struct PostParams {
  values: vec4<f32>,
};

@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@group(0) @binding(1) var postSampler: sampler;
@group(0) @binding(2) var<uniform> params: PostParams;

@fragment
fn fs_blur(input: FullscreenOutput) -> @location(0) vec4<f32> {
  let step = params.values.xy;
  var color = textureSample(sourceTexture, postSampler, input.uv).rgb * 0.2270270270;
  color += textureSample(sourceTexture, postSampler, input.uv + step * 1.3846153846).rgb * 0.3162162162;
  color += textureSample(sourceTexture, postSampler, input.uv - step * 1.3846153846).rgb * 0.3162162162;
  color += textureSample(sourceTexture, postSampler, input.uv + step * 3.2307692308).rgb * 0.0702702703;
  color += textureSample(sourceTexture, postSampler, input.uv - step * 3.2307692308).rgb * 0.0702702703;
  return vec4<f32>(color, 1.0);
}
`;

/**
 * Composite stage parameters (64 bytes, 16 floats):
 * frame = (exposure, bloomIntensity, tonemapMode, gammaFlag),
 * grade = (contrast, saturation, vignette, grain),
 * tint = (r, g, b, time),
 * viewport = (width, height, aspect, unused).
 */
export const COMPOSITE_FRAGMENT_WGSL = /* wgsl */ `
struct CompositeParams {
  frame: vec4<f32>,
  grade: vec4<f32>,
  tint: vec4<f32>,
  viewport: vec4<f32>,
};

@group(0) @binding(0) var sceneTexture: texture_2d<f32>;
@group(0) @binding(1) var bloomTexture: texture_2d<f32>;
@group(0) @binding(2) var postSampler: sampler;
@group(0) @binding(3) var<uniform> params: CompositeParams;

fn reinhardTonemap(color: vec3<f32>) -> vec3<f32> {
  return color / (vec3<f32>(1.0) + color);
}

fn acesTonemap(color: vec3<f32>) -> vec3<f32> {
  let x = color;
  let mapped = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  return clamp(mapped, vec3<f32>(0.0), vec3<f32>(1.0));
}

fn srgbEncodeComponent(c: f32) -> f32 {
  let clamped = clamp(c, 0.0, 1.0);
  let low = clamped * 12.92;
  let high = 1.055 * pow(clamped, 1.0 / 2.4) - 0.055;
  return select(high, low, clamped <= 0.0031308);
}

fn srgbEncode(color: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    srgbEncodeComponent(color.r),
    srgbEncodeComponent(color.g),
    srgbEncodeComponent(color.b),
  );
}

fn grainNoise(p: vec2<f32>) -> f32 {
  return fract(sin(dot(p, vec2<f32>(12.9898, 78.233))) * 43758.5453);
}

@fragment
fn fs_composite(input: FullscreenOutput) -> @location(0) vec4<f32> {
  let scene = textureSample(sceneTexture, postSampler, input.uv).rgb;
  let bloom = textureSample(bloomTexture, postSampler, input.uv).rgb;
  var color = (scene + bloom * params.frame.y) * params.frame.x;
  let mode = i32(params.frame.z);
  if (mode == 1) {
    color = reinhardTonemap(color);
  } else if (mode == 2) {
    color = acesTonemap(color);
  }
  if (params.frame.w > 0.5) {
    color = srgbEncode(color);
  }
  var graded = color * params.tint.rgb;
  graded = (graded - vec3<f32>(0.5)) * params.grade.x + vec3<f32>(0.5);
  let luma = dot(graded, vec3<f32>(0.2126, 0.7152, 0.0722));
  graded = mix(vec3<f32>(luma), graded, params.grade.y);
  let radial = length((input.uv - vec2<f32>(0.5)) * 2.0);
  let vignette = 1.0 - params.grade.z * smoothstep(0.35, 1.15, radial);
  graded = graded * vignette;
  let pixel = floor(input.uv * params.viewport.xy);
  let noise = grainNoise(pixel + vec2<f32>(params.tint.w * 61.0, params.tint.w * 37.0)) - 0.5;
  graded = graded + vec3<f32>(noise) * params.grade.w;
  return vec4<f32>(clamp(graded, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
`;

/** params.values.xy = one output texel in UV space (1 / width, 1 / height). */
export const FXAA_FRAGMENT_WGSL = /* wgsl */ `
struct PostParams {
  values: vec4<f32>,
};

@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@group(0) @binding(1) var postSampler: sampler;
@group(0) @binding(2) var<uniform> params: PostParams;

@fragment
fn fs_fxaa(input: FullscreenOutput) -> @location(0) vec4<f32> {
  let texel = params.values.xy;
  let lumaWeights = vec3<f32>(0.299, 0.587, 0.114);
  let lumaNW = dot(textureSample(sourceTexture, postSampler, input.uv + vec2<f32>(-texel.x, -texel.y)).rgb, lumaWeights);
  let lumaNE = dot(textureSample(sourceTexture, postSampler, input.uv + vec2<f32>(texel.x, -texel.y)).rgb, lumaWeights);
  let lumaSW = dot(textureSample(sourceTexture, postSampler, input.uv + vec2<f32>(-texel.x, texel.y)).rgb, lumaWeights);
  let lumaSE = dot(textureSample(sourceTexture, postSampler, input.uv + vec2<f32>(texel.x, texel.y)).rgb, lumaWeights);
  let lumaM = dot(textureSample(sourceTexture, postSampler, input.uv).rgb, lumaWeights);
  let lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
  let lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
  var dir = vec2<f32>(
    -((lumaNW + lumaNE) - (lumaSW + lumaSE)),
    (lumaNW + lumaSW) - (lumaNE + lumaSE),
  );
  let dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * (0.25 * 0.125), 1.0 / 128.0);
  let rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
  dir = clamp(dir * rcpDirMin, vec2<f32>(-8.0), vec2<f32>(8.0)) * texel;
  let rgbA = 0.5 * (
    textureSample(sourceTexture, postSampler, input.uv + dir * (1.0 / 3.0 - 0.5)).rgb +
    textureSample(sourceTexture, postSampler, input.uv + dir * (2.0 / 3.0 - 0.5)).rgb
  );
  let rgbB = rgbA * 0.5 + 0.25 * (
    textureSample(sourceTexture, postSampler, input.uv + dir * -0.5).rgb +
    textureSample(sourceTexture, postSampler, input.uv + dir * 0.5).rgb
  );
  let lumaB = dot(rgbB, lumaWeights);
  if (lumaB < lumaMin || lumaB > lumaMax) {
    return vec4<f32>(rgbA, 1.0);
  }
  return vec4<f32>(rgbB, 1.0);
}
`;

/**
 * Interface injected ahead of a user-provided custom post fragment stage:
 * `params.values` exposes up to 16 floats (four vec4s), and the user writes
 * `@fragment fn fs_post(input: FullscreenOutput) -> @location(0) vec4<f32>`.
 */
export const CUSTOM_POST_INTERFACE_WGSL = /* wgsl */ `
struct CustomPostParams {
  values: array<vec4<f32>, 4>,
};

@group(0) @binding(0) var sourceTexture: texture_2d<f32>;
@group(0) @binding(1) var postSampler: sampler;
@group(0) @binding(2) var<uniform> params: CustomPostParams;
`;

/** Combines the shared fullscreen vertex stage with a fragment stage into one shader module source. */
export function assembleFullscreenFragmentShader(fragmentWgsl: string): string {
  return `${FULLSCREEN_VERTEX_WGSL}\n${fragmentWgsl}`;
}

/** Combines the fullscreen vertex stage, the custom post interface and a user fragment stage. */
export function assembleCustomPostShader(fragmentWgsl: string): string {
  return `${FULLSCREEN_VERTEX_WGSL}\n${CUSTOM_POST_INTERFACE_WGSL}\n${fragmentWgsl}`;
}
