import type { PostProcessingOptions, TonemapMode } from '../post/PostProcessing';

type PostStageKind = 'extract' | 'blur' | 'composite' | 'fxaa';

interface PostTarget {
  framebuffer: WebGLFramebuffer;
  texture: WebGLTexture;
  depthRenderbuffer: WebGLRenderbuffer | null;
  width: number;
  height: number;
}

interface PostStage {
  program: WebGLProgram;
  uniforms: Map<string, WebGLUniformLocation | null>;
}

const MAX_BLOOM_ITERATIONS = 4;
const COMPOSITE_PARAM_FLOATS = 16;

const TONEMAP_VALUES: Record<TonemapMode, number> = {
  none: 0,
  reinhard: 1,
  aces: 2,
};

const POST_VERTEX_SHADER_GLSL = `#version 300 es
out vec2 vUv;
void main() {
  vec2 clip = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  gl_Position = vec4(clip, 0.0, 1.0);
  vUv = clip * 0.5 + 0.5;
}
`;

const POST_EXTRACT_FRAGMENT_GLSL = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSourceTexture;
uniform vec4 uParams;
out vec4 fragColor;
void main() {
  vec4 color = texture(uSourceTexture, vUv);
  float brightness = max(color.r, max(color.g, color.b));
  float threshold = uParams.x;
  float weight = smoothstep(threshold, threshold + 0.25, brightness);
  fragColor = vec4(color.rgb * weight, 1.0);
}
`;

const POST_BLUR_FRAGMENT_GLSL = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSourceTexture;
uniform vec4 uParams;
out vec4 fragColor;
void main() {
  vec2 delta = uParams.xy;
  vec3 color = texture(uSourceTexture, vUv).rgb * 0.2270270270;
  color += texture(uSourceTexture, vUv + delta * 1.3846153846).rgb * 0.3162162162;
  color += texture(uSourceTexture, vUv - delta * 1.3846153846).rgb * 0.3162162162;
  color += texture(uSourceTexture, vUv + delta * 3.2307692308).rgb * 0.0702702703;
  color += texture(uSourceTexture, vUv - delta * 3.2307692308).rgb * 0.0702702703;
  fragColor = vec4(color, 1.0);
}
`;

const POST_COMPOSITE_FRAGMENT_GLSL = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSceneTexture;
uniform sampler2D uBloomTexture;
uniform vec4 uFrame;
uniform vec4 uGrade;
uniform vec4 uTint;
uniform vec4 uViewport;
out vec4 fragColor;

vec3 reinhardTonemap(vec3 color) {
  return color / (vec3(1.0) + color);
}

vec3 acesTonemap(vec3 color) {
  vec3 x = color;
  vec3 mapped = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  return clamp(mapped, vec3(0.0), vec3(1.0));
}

float srgbEncodeComponent(float c) {
  float clamped = clamp(c, 0.0, 1.0);
  if (clamped <= 0.0031308) {
    return clamped * 12.92;
  }
  return 1.055 * pow(clamped, 1.0 / 2.4) - 0.055;
}

vec3 srgbEncode(vec3 color) {
  return vec3(
    srgbEncodeComponent(color.r),
    srgbEncodeComponent(color.g),
    srgbEncodeComponent(color.b)
  );
}

float grainNoise(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
  vec3 scene = texture(uSceneTexture, vUv).rgb;
  vec3 bloom = texture(uBloomTexture, vUv).rgb;
  vec3 color = (scene + bloom * uFrame.y) * uFrame.x;
  int mode = int(uFrame.z);
  if (mode == 1) {
    color = reinhardTonemap(color);
  } else if (mode == 2) {
    color = acesTonemap(color);
  }
  if (uFrame.w > 0.5) {
    color = srgbEncode(color);
  }
  vec3 graded = color * uTint.rgb;
  graded = (graded - vec3(0.5)) * uGrade.x + vec3(0.5);
  float luma = dot(graded, vec3(0.2126, 0.7152, 0.0722));
  graded = mix(vec3(luma), graded, uGrade.y);
  float radial = length((vUv - vec2(0.5)) * 2.0);
  float vignette = 1.0 - uGrade.z * smoothstep(0.35, 1.15, radial);
  graded = graded * vignette;
  vec2 pixel = floor(vec2(vUv.x, 1.0 - vUv.y) * uViewport.xy);
  float noise = grainNoise(pixel + vec2(uTint.w * 61.0, uTint.w * 37.0)) - 0.5;
  graded = graded + vec3(noise) * uGrade.w;
  fragColor = vec4(clamp(graded, vec3(0.0), vec3(1.0)), 1.0);
}
`;

const POST_FXAA_FRAGMENT_GLSL = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSourceTexture;
uniform vec4 uParams;
out vec4 fragColor;
void main() {
  vec2 texel = uParams.xy;
  vec3 lumaWeights = vec3(0.299, 0.587, 0.114);
  float lumaNW = dot(texture(uSourceTexture, vUv + vec2(-texel.x, -texel.y)).rgb, lumaWeights);
  float lumaNE = dot(texture(uSourceTexture, vUv + vec2(texel.x, -texel.y)).rgb, lumaWeights);
  float lumaSW = dot(texture(uSourceTexture, vUv + vec2(-texel.x, texel.y)).rgb, lumaWeights);
  float lumaSE = dot(texture(uSourceTexture, vUv + vec2(texel.x, texel.y)).rgb, lumaWeights);
  float lumaM = dot(texture(uSourceTexture, vUv).rgb, lumaWeights);
  float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
  float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
  vec2 dir = vec2(
    -((lumaNW + lumaNE) - (lumaSW + lumaSE)),
    (lumaNW + lumaSW) - (lumaNE + lumaSE)
  );
  float dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * (0.25 * 0.125), 1.0 / 128.0);
  float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
  dir = clamp(dir * rcpDirMin, vec2(-8.0), vec2(8.0)) * texel;
  vec3 rgbA = 0.5 * (
    texture(uSourceTexture, vUv + dir * (1.0 / 3.0 - 0.5)).rgb +
    texture(uSourceTexture, vUv + dir * (2.0 / 3.0 - 0.5)).rgb
  );
  vec3 rgbB = rgbA * 0.5 + 0.25 * (
    texture(uSourceTexture, vUv + dir * -0.5).rgb +
    texture(uSourceTexture, vUv + dir * 0.5).rgb
  );
  float lumaB = dot(rgbB, lumaWeights);
  if (lumaB < lumaMin || lumaB > lumaMax) {
    fragColor = vec4(rgbA, 1.0);
    return;
  }
  fragColor = vec4(rgbB, 1.0);
}
`;

const STAGE_FRAGMENT_SHADERS: Record<PostStageKind, string> = {
  extract: POST_EXTRACT_FRAGMENT_GLSL,
  blur: POST_BLUR_FRAGMENT_GLSL,
  composite: POST_COMPOSITE_FRAGMENT_GLSL,
  fxaa: POST_FXAA_FRAGMENT_GLSL,
};

const STAGE_UNIFORMS: Record<PostStageKind, readonly string[]> = {
  extract: ['uSourceTexture', 'uParams'],
  blur: ['uSourceTexture', 'uParams'],
  composite: ['uSceneTexture', 'uBloomTexture', 'uFrame', 'uGrade', 'uTint', 'uViewport'],
  fxaa: ['uSourceTexture', 'uParams'],
};

function clampSize(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.floor(value));
}

function compilePostShader(gl: WebGL2RenderingContext, type: number, source: string, label: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error(`[wgsl-engine] WebGL post-processing could not create shader "${label}".`);
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? '';
    gl.deleteShader(shader);
    throw new Error(`[wgsl-engine] WebGL post-processing shader "${label}" compile failed: ${log}`);
  }
  return shader;
}

/**
 * WebGL 2 counterpart of the WebGPU `PostProcessing` chain: HDR scene target,
 * bright-pass bloom + half-resolution separable blur, composite (tonemap,
 * optional sRGB encode, tint/contrast/saturation/vignette/grain) and an FXAA
 * pass. The shaders mirror the WGSL post shaders; only the built-in stages
 * are available on this backend (custom WGSL post passes stay WebGPU-only).
 *
 * When the context can render to `RGBA16F` (`EXT_color_buffer_float` or
 * `EXT_color_buffer_half_float`) the internal targets are half-float;
 * otherwise they fall back to `RGBA8` so bloom still works in LDR.
 */
export class WebGLPostProcessing {
  enabled: boolean;
  bloom: boolean;
  bloomThreshold: number;
  bloomIntensity: number;
  bloomIterations: number;
  exposure: number;
  tonemap: TonemapMode;
  gamma: boolean;
  /** FXAA antialiasing pass after composite. Defaults to true. */
  fxaa: boolean;
  /** Vignette darkening strength in 0..1 (0 = off). Defaults to 0. */
  vignette: number;
  /** Film grain amount in 0..1 (0 = off). Defaults to 0. */
  grain: number;
  /** Contrast multiplier around 0.5 (1 = neutral). Defaults to 1. */
  contrast: number;
  /** Saturation multiplier (1 = neutral, 0 = grayscale). Defaults to 1. */
  saturation: number;
  /** RGB tint multiplied into the graded color before contrast. Defaults to `[1, 1, 1]`. */
  tint: [number, number, number];
  /** Seed for the grain noise pattern; set to the frame time for deterministic animation. Defaults to 0. */
  time: number;
  /** True when the internal render targets use RGBA16F (HDR) instead of RGBA8. */
  readonly hdr: boolean;

  private readonly gl: WebGL2RenderingContext;
  private readonly colorInternalFormat: number;
  private readonly colorType: number;
  private sceneTarget: PostTarget | null = null;
  private bloomTargetA: PostTarget | null = null;
  private bloomTargetB: PostTarget | null = null;
  private chainTarget: PostTarget | null = null;
  private readonly stages = new Map<PostStageKind, PostStage>();
  private fullscreenVao: WebGLVertexArrayObject | null = null;
  private outputWidth = 0;
  private outputHeight = 0;
  private readonly extractParams = new Float32Array(4);
  private readonly blurHParams = new Float32Array(4);
  private readonly blurVParams = new Float32Array(4);
  private readonly compositeParams = new Float32Array(COMPOSITE_PARAM_FLOATS);
  private readonly fxaaParams = new Float32Array(4);

  constructor(gl: WebGL2RenderingContext, options: PostProcessingOptions = {}) {
    this.gl = gl;
    this.enabled = options.enabled ?? true;
    this.bloom = options.bloom ?? true;
    this.bloomThreshold = options.bloomThreshold ?? 0.8;
    this.bloomIntensity = options.bloomIntensity ?? 0.6;
    this.bloomIterations = options.bloomIterations ?? 2;
    this.exposure = options.exposure ?? 1;
    this.tonemap = options.tonemap ?? 'aces';
    this.gamma = options.gamma ?? true;
    this.fxaa = options.fxaa ?? true;
    this.vignette = options.vignette ?? 0;
    this.grain = options.grain ?? 0;
    this.contrast = options.contrast ?? 1;
    this.saturation = options.saturation ?? 1;
    const tint = options.tint ?? [1, 1, 1];
    this.tint = [tint[0], tint[1], tint[2]];
    this.time = 0;

    const floatExt = gl.getExtension('EXT_color_buffer_float') ?? gl.getExtension('EXT_color_buffer_half_float');
    this.hdr = floatExt !== null && floatExt !== undefined;
    this.colorInternalFormat = this.hdr ? gl.RGBA16F : gl.RGBA8;
    this.colorType = this.hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
  }

  /** Offscreen framebuffer the scene is rendered into; valid after `prepare()`. */
  get sceneFramebuffer(): WebGLFramebuffer {
    if (!this.sceneTarget) {
      throw new Error('[wgsl-engine] WebGLPostProcessing.prepare() must be called before accessing the scene framebuffer.');
    }
    return this.sceneTarget.framebuffer;
  }

  /**
   * Resizes internal targets to the output size, creates the fullscreen VAO
   * and packs the per-frame post uniforms into JS-side arrays.
   */
  prepare(width: number, height: number): void {
    const gl = this.gl;
    const targetWidth = clampSize(width);
    const targetHeight = clampSize(height);
    this.outputWidth = targetWidth;
    this.outputHeight = targetHeight;

    if (!this.sceneTarget || this.sceneTarget.width !== targetWidth || this.sceneTarget.height !== targetHeight) {
      this.destroyTarget(this.sceneTarget);
      this.sceneTarget = this.createColorTarget(targetWidth, targetHeight, true);
    }
    const bloomWidth = Math.max(1, Math.floor(targetWidth / 2));
    const bloomHeight = Math.max(1, Math.floor(targetHeight / 2));
    if (
      !this.bloomTargetA ||
      !this.bloomTargetB ||
      this.bloomTargetA.width !== bloomWidth ||
      this.bloomTargetA.height !== bloomHeight
    ) {
      this.destroyTarget(this.bloomTargetA);
      this.destroyTarget(this.bloomTargetB);
      this.bloomTargetA = this.createColorTarget(bloomWidth, bloomHeight, false);
      this.bloomTargetB = this.createColorTarget(bloomWidth, bloomHeight, false);
    }
    if (this.fxaa) {
      if (!this.chainTarget || this.chainTarget.width !== targetWidth || this.chainTarget.height !== targetHeight) {
        this.destroyTarget(this.chainTarget);
        this.chainTarget = this.createColorTarget(targetWidth, targetHeight, false);
      }
    }
    if (!this.fullscreenVao) {
      this.fullscreenVao = gl.createVertexArray();
    }

    const threshold = Number.isFinite(this.bloomThreshold) ? this.bloomThreshold : 0;
    this.extractParams.set([threshold, 0, 0, 0]);
    this.blurHParams.set([1 / bloomWidth, 0, 0, 0]);
    this.blurVParams.set([0, 1 / bloomHeight, 0, 0]);
    const exposure = Number.isFinite(this.exposure) ? this.exposure : 1;
    const intensity = this.bloom && Number.isFinite(this.bloomIntensity) ? this.bloomIntensity : 0;
    const tonemap = TONEMAP_VALUES[this.tonemap] ?? 0;
    const contrast = Number.isFinite(this.contrast) ? Math.max(0, this.contrast) : 1;
    const saturation = Number.isFinite(this.saturation) ? Math.max(0, this.saturation) : 1;
    const vignette = Number.isFinite(this.vignette) ? Math.min(1, Math.max(0, this.vignette)) : 0;
    const grain = Number.isFinite(this.grain) ? Math.min(1, Math.max(0, this.grain)) : 0;
    const tintR = Number.isFinite(this.tint[0]) ? this.tint[0] : 1;
    const tintG = Number.isFinite(this.tint[1]) ? this.tint[1] : 1;
    const tintB = Number.isFinite(this.tint[2]) ? this.tint[2] : 1;
    const grainTime = Number.isFinite(this.time) ? this.time : 0;
    this.compositeParams.set([
      exposure, intensity, tonemap, this.gamma ? 1 : 0,
      contrast, saturation, vignette, grain,
      tintR, tintG, tintB, grainTime,
      targetWidth, targetHeight, targetWidth / targetHeight, 0,
    ]);
    this.fxaaParams.set([1 / targetWidth, 1 / targetHeight, 0, 0]);
  }

  /**
   * Runs bloom, composite and FXAA and writes the final image into the
   * default framebuffer. `prepare()` must be called first for the current size.
   */
  render(): void {
    const gl = this.gl;
    const scene = this.sceneTarget;
    const bloomA = this.bloomTargetA;
    const bloomB = this.bloomTargetB;
    if (!scene || !bloomA || !bloomB) {
      throw new Error('[wgsl-engine] WebGLPostProcessing.prepare() must be called before render().');
    }
    gl.bindVertexArray(this.fullscreenVao);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);

    if (this.bloom) {
      this.drawSourceStage('extract', bloomA.framebuffer, bloomA.width, bloomA.height, scene.texture, this.extractParams);
      const iterations = Number.isFinite(this.bloomIterations)
        ? Math.min(MAX_BLOOM_ITERATIONS, Math.max(1, Math.floor(this.bloomIterations)))
        : 1;
      for (let i = 0; i < iterations; i += 1) {
        this.drawSourceStage('blur', bloomB.framebuffer, bloomB.width, bloomB.height, bloomA.texture, this.blurHParams);
        this.drawSourceStage('blur', bloomA.framebuffer, bloomA.width, bloomA.height, bloomB.texture, this.blurVParams);
      }
    }

    const chained = this.fxaa;
    const chain = this.chainTarget;
    if (chained && (!chain || chain.width !== this.outputWidth || chain.height !== this.outputHeight)) {
      throw new Error('[wgsl-engine] WebGLPostProcessing.prepare() must be called before render() when FXAA is active.');
    }

    // Composite: scene + bloom -> tonemap / grade. Goes through the chain
    // target when FXAA follows, otherwise straight to the canvas.
    gl.bindFramebuffer(gl.FRAMEBUFFER, chained ? chain!.framebuffer : null);
    gl.viewport(0, 0, this.outputWidth, this.outputHeight);
    const composite = this.getStage('composite');
    gl.useProgram(composite.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, scene.texture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.bloom ? bloomA.texture : scene.texture);
    gl.uniform1i(composite.uniforms.get('uSceneTexture') ?? null, 0);
    gl.uniform1i(composite.uniforms.get('uBloomTexture') ?? null, 1);
    const p = this.compositeParams;
    gl.uniform4f(composite.uniforms.get('uFrame') ?? null, p[0], p[1], p[2], p[3]);
    gl.uniform4f(composite.uniforms.get('uGrade') ?? null, p[4], p[5], p[6], p[7]);
    gl.uniform4f(composite.uniforms.get('uTint') ?? null, p[8], p[9], p[10], p[11]);
    gl.uniform4f(composite.uniforms.get('uViewport') ?? null, p[12], p[13], p[14], p[15]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (chained) {
      this.drawSourceStage('fxaa', null, this.outputWidth, this.outputHeight, chain!.texture, this.fxaaParams);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.outputWidth, this.outputHeight);
    gl.bindVertexArray(null);
  }

  destroy(): void {
    this.destroyTarget(this.sceneTarget);
    this.destroyTarget(this.bloomTargetA);
    this.destroyTarget(this.bloomTargetB);
    this.destroyTarget(this.chainTarget);
    this.sceneTarget = null;
    this.bloomTargetA = null;
    this.bloomTargetB = null;
    this.chainTarget = null;
    for (const stage of this.stages.values()) {
      this.gl.deleteProgram(stage.program);
    }
    this.stages.clear();
    if (this.fullscreenVao) {
      this.gl.deleteVertexArray(this.fullscreenVao);
      this.fullscreenVao = null;
    }
    this.outputWidth = 0;
    this.outputHeight = 0;
  }

  private drawSourceStage(
    kind: PostStageKind,
    framebuffer: WebGLFramebuffer | null,
    width: number,
    height: number,
    sourceTexture: WebGLTexture,
    params: Float32Array,
  ): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.viewport(0, 0, width, height);
    const stage = this.getStage(kind);
    gl.useProgram(stage.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
    gl.uniform1i(stage.uniforms.get('uSourceTexture') ?? null, 0);
    gl.uniform4f(stage.uniforms.get('uParams') ?? null, params[0], params[1], params[2], params[3]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private getStage(kind: PostStageKind): PostStage {
    let stage = this.stages.get(kind);
    if (stage) return stage;
    const gl = this.gl;
    const vertexShader = compilePostShader(gl, gl.VERTEX_SHADER, POST_VERTEX_SHADER_GLSL, `post-${kind}-vs`);
    const fragmentShader = compilePostShader(
      gl,
      gl.FRAGMENT_SHADER,
      STAGE_FRAGMENT_SHADERS[kind],
      `post-${kind}-fs`,
    );
    const program = gl.createProgram();
    if (!program) {
      throw new Error(`[wgsl-engine] WebGL post-processing could not create program "post-${kind}".`);
    }
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? '';
      gl.deleteProgram(program);
      throw new Error(`[wgsl-engine] WebGL post-processing program "post-${kind}" link failed: ${log}`);
    }
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    const uniforms = new Map<string, WebGLUniformLocation | null>();
    for (const name of STAGE_UNIFORMS[kind]) {
      uniforms.set(name, gl.getUniformLocation(program, name));
    }
    stage = { program, uniforms };
    this.stages.set(kind, stage);
    return stage;
  }

  private createColorTarget(width: number, height: number, withDepth: boolean): PostTarget {
    const gl = this.gl;
    const texture = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    if (!texture || !framebuffer) {
      throw new Error('[wgsl-engine] WebGL post-processing could not create render target.');
    }
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      this.colorInternalFormat,
      width,
      height,
      0,
      gl.RGBA,
      this.colorType,
      null,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    let depthRenderbuffer: WebGLRenderbuffer | null = null;
    if (withDepth) {
      depthRenderbuffer = gl.createRenderbuffer();
      if (!depthRenderbuffer) {
        throw new Error('[wgsl-engine] WebGL post-processing could not create depth renderbuffer.');
      }
      gl.bindRenderbuffer(gl.RENDERBUFFER, depthRenderbuffer);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRenderbuffer);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    }
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(texture);
      if (depthRenderbuffer) gl.deleteRenderbuffer(depthRenderbuffer);
      throw new Error(`[wgsl-engine] WebGL post-processing framebuffer is incomplete (status 0x${status.toString(16)}).`);
    }
    return { framebuffer, texture, depthRenderbuffer, width, height };
  }

  private destroyTarget(target: PostTarget | null): void {
    if (!target) return;
    const gl = this.gl;
    gl.deleteFramebuffer(target.framebuffer);
    gl.deleteTexture(target.texture);
    if (target.depthRenderbuffer) gl.deleteRenderbuffer(target.depthRenderbuffer);
  }
}
