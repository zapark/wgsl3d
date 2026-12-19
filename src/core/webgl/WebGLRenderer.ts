import type { Camera } from '../camera/Camera';
import type { Geometry } from '../buffer/Geometry';
import type { Texture } from '../gpu/Texture';
import type { BlendEquation, BlendFactor, DepthCompare, Material, StencilOp } from '../material/Material';
import { basicDefinition, blinnPhongDefinition, lambertDefinition, pbrDefinition } from '../material/materials';
import { BoundingSphere } from '../math/BoundingSphere';
import { OBB } from '../math/OBB';
import { Frustum } from '../math/Frustum';
import { Mat4 } from '../math/Mat4';
import { Vec3 } from '../math/Vec3';
import type { ColorSpace, FrameCallback, FrameInfo } from '../Renderer';
import type { PostProcessingOptions } from '../post/PostProcessing';
import { AmbientLight, DirectionalLight, MAX_DIRECTIONAL_LIGHTS, MAX_POINT_LIGHTS, MAX_SPOT_LIGHTS, PointLight, SpotLight } from '../scene/Light';
import { ClusterMesh } from '../scene/ClusterMesh';
import type { ClusterCullingStats } from '../cluster/clusterCulling';
import { InstancedMesh } from '../scene/InstancedMesh';
import {
  FRUSTUM_PLANE_FLOATS,
  INSTANCE_FLOATS,
  cullInstances,
  type InstanceCullingStats,
} from '../scene/instanceCulling';
import { collectDrawables, type DrawStats } from '../scene/collectDrawables';
import type { Mesh } from '../scene/Mesh';
import type { Scene } from '../scene/Scene';
import type { Skeleton } from '../scene/Skeleton';
import { SkinnedMesh } from '../scene/SkinnedMesh';
import { WebGLPostProcessing } from './WebGLPostProcessing';
import { createWebGLMaterialShader, createWebGLShadowShader, resolveWebGLMaterialKind, type WebGLMaterialKind } from './shaders';
import { FRAME_UNIFORM_LAYOUT, MATERIAL_UNIFORM_LAYOUT } from '../shader/uniformLayout';

const FRAME_GLSL = FRAME_UNIFORM_LAYOUT.glslNames;
const MATERIAL_GLSL = MATERIAL_UNIFORM_LAYOUT.glslNames;
const MATERIAL_OFFSETS = MATERIAL_UNIFORM_LAYOUT.offsets;

export type WebGLColor = GPUColor | string;

export interface WebGLRendererOptions {
  /** Color cleared at the start of every frame. Defaults to opaque black. `{ r, g, b, a }`, number arrays and `#rgb`/`#rrggbb`/`#rrggbbaa` hex strings are accepted. */
  clearColor?: WebGLColor;
  /** MSAA on the default framebuffer. Defaults to true. */
  antialias?: boolean;
  /** Allocate an alpha channel on the drawing buffer. Defaults to false. */
  alpha?: boolean;
  /** Keep the drawing buffer after compositing (needed for canvas capture). Defaults to false. */
  preserveDrawingBuffer?: boolean;
  powerPreference?: WebGLPowerPreference;
  /** Enables per-mesh frustum culling against world bounding boxes (spheres for instanced meshes). Defaults to true. */
  frustumCulling?: boolean;
  /**
   * `'display'` (default) treats material, texture and light colors as
   * display-referred values. `'linear'` decodes sRGB inputs, lights in linear
   * space and encodes the final color back to sRGB.
   */
  colorSpace?: ColorSpace;
  /**
   * Optional built-in post-processing chain (bloom, tonemap, color grading,
   * vignette, grain, FXAA). Custom WGSL post passes are WebGPU-only.
   */
  postProcessing?: PostProcessingOptions;
}

interface ProgramInfo {
  program: WebGLProgram;
  uniforms: Map<string, WebGLUniformLocation | null>;
}

interface GeometryBuffers {
  vao: WebGLVertexArrayObject;
  vertexBuffer: WebGLBuffer;
  indexBuffer: WebGLBuffer;
  indexType: number;
  indexCount: number;
  version: number;
}

interface InstanceBuffers {
  vao: WebGLVertexArrayObject;
  instanceBuffer: WebGLBuffer;
  geometry: Geometry;
}

interface GLTextureInfo {
  texture: WebGLTexture;
  width: number;
  height: number;
}

interface ShadowLightSetup {
  lightIndex: number;
  bias: number;
  normalBias: number;
  strength: number;
  softness: number;
  texelSize: number;
}

interface ShadowSetup {
  directional: ShadowLightSetup | null;
  spot: ShadowLightSetup | null;
  point: ShadowLightSetup | null;
  frusta: Frustum[];
}

// Point-light cube face order: +X, -X, +Y, -Y, +Z, -Z (layers 0..5 of the
// depth array texture). Must match SAMPLE_POINT_SHADOW_GLSL and Renderer.
const POINT_FACE_DIRECTIONS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];
const POINT_FACE_UPS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [0, 0, 1],
  [0, 1, 0],
  [0, 1, 0],
];

function clampShadowSoftness(value: number): number {
  return Number.isFinite(value) ? Math.min(4, Math.max(0, value)) : 0;
}

const VERTEX_STRIDE = 44;
const SKIN_STRIDE = 32;
const INSTANCE_STRIDE = 144;
const INSTANCE_ATTRIBUTES = 9;
const MAX_PIXEL_RATIO_DEFAULT = 2;

const COLOR_WHITE: readonly [number, number, number, number] = [255, 255, 255, 255];
const COLOR_FLAT_NORMAL: readonly [number, number, number, number] = [128, 128, 255, 255];

function resolveGLBlendFactor(gl: WebGL2RenderingContext, factor: BlendFactor): number {
  switch (factor) {
    case 'zero':
      return gl.ZERO;
    case 'one':
      return gl.ONE;
    case 'src-color':
      return gl.SRC_COLOR;
    case 'one-minus-src-color':
      return gl.ONE_MINUS_SRC_COLOR;
    case 'src-alpha':
      return gl.SRC_ALPHA;
    case 'one-minus-src-alpha':
      return gl.ONE_MINUS_SRC_ALPHA;
    case 'dst-color':
      return gl.DST_COLOR;
    case 'one-minus-dst-color':
      return gl.ONE_MINUS_DST_COLOR;
    case 'dst-alpha':
      return gl.DST_ALPHA;
    case 'one-minus-dst-alpha':
      return gl.ONE_MINUS_DST_ALPHA;
    default:
      return gl.SRC_ALPHA_SATURATE;
  }
}

function resolveGLBlendEquation(gl: WebGL2RenderingContext, equation: BlendEquation): number {
  switch (equation) {
    case 'subtract':
      return gl.FUNC_SUBTRACT;
    case 'reverse-subtract':
      return gl.FUNC_REVERSE_SUBTRACT;
    case 'min':
      return gl.MIN;
    case 'max':
      return gl.MAX;
    default:
      return gl.FUNC_ADD;
  }
}

function resolveGLStencilOp(gl: WebGL2RenderingContext, op: StencilOp): number {
  switch (op) {
    case 'zero':
      return gl.ZERO;
    case 'replace':
      return gl.REPLACE;
    case 'invert':
      return gl.INVERT;
    case 'increment-clamp':
      return gl.INCR;
    case 'decrement-clamp':
      return gl.DECR;
    case 'increment-wrap':
      return gl.INCR_WRAP;
    case 'decrement-wrap':
      return gl.DECR_WRAP;
    default:
      return gl.KEEP;
  }
}

function resolveDepthFunc(gl: WebGL2RenderingContext, compare: DepthCompare): number {
  switch (compare) {
    case 'never':
      return gl.NEVER;
    case 'equal':
      return gl.EQUAL;
    case 'less-equal':
      return gl.LEQUAL;
    case 'greater':
      return gl.GREATER;
    case 'not-equal':
      return gl.NOTEQUAL;
    case 'greater-equal':
      return gl.GEQUAL;
    case 'always':
      return gl.ALWAYS;
    default:
      return gl.LESS;
  }
}

/**
 * WebGL 2 fallback renderer. Draws the same `Scene` / `PerspectiveCamera` as
 * the WebGPU `Renderer` using GLSL ES 3.00 shaders that mirror the built-in
 * WGSL lighting models (basic / lambert / blinn-phong / PBR), base color +
 * normal maps, alpha blending order, instancing, directional / spot / point
 * shadow maps and a built-in post-processing chain.
 *
 * All geometry, textures and instanced meshes must be created with
 * `device = null` (or `Texture.fromData`, which always keeps CPU pixels) so
 * they carry CPU-side data: `Geometry.vertices/indices`, `Texture.pixels` and
 * `InstancedMesh.instanceData`.
 */
export class WebGLRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGL2RenderingContext;
  readonly backend = 'webgl' as const;
  /** Post-processing chain when `WebGLRendererOptions.postProcessing` was provided; otherwise null. */
  readonly postProcessing: WebGLPostProcessing | null;
  /** Enables frustum culling; can be toggled at runtime. Defaults to true. */
  frustumCulling: boolean;
  /** Color workflow; can be switched at runtime. Defaults to `'display'`. */
  colorSpace: ColorSpace;
  /** Per-frame culling counters from the last `render()` call. */
  readonly stats: DrawStats = {
    drawn: 0,
    culled: 0,
    shadowDrawn: 0,
    shadowCulled: 0,
    transformsUpdated: 0,
    transformsSkipped: 0,
  };

  private clearColor: [number, number, number, number];
  private readonly frustum = new Frustum();
  private readonly cullingSphere = new BoundingSphere();
  private readonly cullingOBB = new OBB();
  private readonly materialPrograms = new Map<string, ProgramInfo>();
  private readonly shadowPrograms = new Map<string, ProgramInfo>();
  private geometryBuffers = new WeakMap<Geometry, GeometryBuffers>();
  private instanceBuffers = new WeakMap<InstancedMesh, InstanceBuffers>();
  private readonly instanceCullingStats = new WeakMap<InstancedMesh, InstanceCullingStats>();
  private readonly cullPlanes = new Float32Array(FRUSTUM_PLANE_FLOATS);
  private instanceScratch = new Float32Array(0);
  private textureCache = new WeakMap<Texture, GLTextureInfo>();
  private readonly warnedCustomMaterials = new WeakSet<object>();

  private readonly programs = new Set<WebGLProgram>();
  private readonly buffers = new Set<WebGLBuffer>();
  private readonly vertexArrays = new Set<WebGLVertexArrayObject>();
  private readonly framebuffers = new Set<WebGLFramebuffer>();
  private readonly textures = new Set<WebGLTexture>();

  private readonly defaultBaseColorTexture: WebGLTexture;
  private readonly defaultNormalTexture: WebGLTexture;
  private readonly defaultWhiteTexture: WebGLTexture;
  private readonly defaultShadowTexture: WebGLTexture;
  private readonly defaultPointShadowTexture: WebGLTexture;
  private shadowTexture: WebGLTexture | null = null;
  private shadowFramebuffer: WebGLFramebuffer | null = null;
  private shadowMapSize = 0;
  private spotShadowTexture: WebGLTexture | null = null;
  private spotShadowFramebuffer: WebGLFramebuffer | null = null;
  private spotShadowMapSize = 0;
  private pointShadowTexture: WebGLTexture | null = null;
  private pointShadowFramebuffer: WebGLFramebuffer | null = null;
  private pointShadowMapSize = 0;
  private anisotropyExt: EXT_texture_filter_anisotropic | null | undefined = undefined;

  private readonly shadowViewMatrix = new Mat4();
  private readonly shadowProjectionMatrix = new Mat4();
  private readonly shadowViewProjection = new Mat4();
  private readonly shadowFrustum = new Frustum();
  private readonly shadowEye = new Vec3();
  private readonly shadowTarget = new Vec3(0, 0, 0);
  private readonly shadowUp = new Vec3(0, 1, 0);
  private readonly spotViewMatrix = new Mat4();
  private readonly spotProjectionMatrix = new Mat4();
  private readonly spotViewProjection = new Mat4();
  private readonly spotFrustum = new Frustum();
  private readonly spotEye = new Vec3();
  private readonly spotTarget = new Vec3(0, 0, 0);
  private readonly spotUp = new Vec3(0, 0, 1);
  private readonly pointProjectionMatrix = new Mat4();
  private readonly pointViewMatrix = new Mat4();
  private readonly pointEye = new Vec3();
  private readonly pointTarget = new Vec3(0, 0, 0);
  private readonly pointUp = new Vec3(0, 1, 0);
  private readonly pointFaceViewProjections: Mat4[] = Array.from({ length: 6 }, () => new Mat4());
  private readonly pointFaceFrusta: Frustum[] = Array.from({ length: 6 }, () => new Frustum());
  private pointNear = 0.05;
  private pointFar = 14;
  private readonly viewProjection = new Mat4();
  private readonly normalMatrix = new Mat4();
  private readonly lightDirections = new Float32Array(MAX_DIRECTIONAL_LIGHTS * 3);
  private readonly lightColors = new Float32Array(MAX_DIRECTIONAL_LIGHTS * 3);
  private readonly pointLightPositions = new Float32Array(MAX_POINT_LIGHTS * 4);
  private readonly pointLightColors = new Float32Array(MAX_POINT_LIGHTS * 4);
  private readonly spotLightPositions = new Float32Array(MAX_SPOT_LIGHTS * 4);
  private readonly spotLightDirections = new Float32Array(MAX_SPOT_LIGHTS * 4);
  private readonly spotLightColors = new Float32Array(MAX_SPOT_LIGHTS * 4);
  private readonly spotLightParams = new Float32Array(MAX_SPOT_LIGHTS * 4);
  private readonly ambientColor = new Float32Array(3);
  private readonly fogColor = new Float32Array(4);
  private readonly fogParams = new Float32Array(4);

  private warnedLightOverflow = false;
  private warnedPointLightOverflow = false;
  private warnedSpotLightOverflow = false;
  private warnedShadowOverflow = false;
  private warnedSpotShadowOverflow = false;
  private warnedPointShadowOverflow = false;

  constructor(canvas: HTMLCanvasElement, options: WebGLRendererOptions = {}) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      antialias: options.antialias ?? true,
      alpha: options.alpha ?? false,
      preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
      powerPreference: options.powerPreference,
      stencil: true,
    });
    if (!gl) {
      throw new Error('[wgsl-engine] WebGL 2 is not available on this canvas.');
    }
    this.gl = gl;
    this.frustumCulling = options.frustumCulling ?? true;
    this.colorSpace = options.colorSpace ?? 'display';
    if (this.colorSpace !== 'display' && this.colorSpace !== 'linear') {
      throw new Error(`[wgsl-engine] WebGLRenderer colorSpace must be "display" or "linear", got "${String(this.colorSpace)}".`);
    }
    this.clearColor = parseClearColor(options.clearColor ?? { r: 0, g: 0, b: 0, a: 1 });

    this.defaultBaseColorTexture = this.createSolidTexture(COLOR_WHITE);
    this.defaultNormalTexture = this.createSolidTexture(COLOR_FLAT_NORMAL);
    this.defaultWhiteTexture = this.createSolidTexture(COLOR_WHITE);
    this.defaultShadowTexture = this.createDepthTexture(1);
    this.defaultPointShadowTexture = this.createDepthArrayTexture(1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    this.postProcessing = options.postProcessing ? new WebGLPostProcessing(gl, options.postProcessing) : null;
  }

  /**
   * Returns true when `webgl2` can be acquired. Pass a canvas to probe that
   * canvas (which creates its context); omit it to probe a scratch canvas.
   */
  static isSupported(canvas?: HTMLCanvasElement): boolean {
    try {
      if (typeof WebGL2RenderingContext === 'undefined') return false;
      const target = canvas ?? (typeof document !== 'undefined' ? document.createElement('canvas') : null);
      if (!target) return false;
      return target.getContext('webgl2') !== null;
    } catch {
      return false;
    }
  }

  setClearColor(color: WebGLColor): void {
    this.clearColor = parseClearColor(color);
  }

  /** Resizes the canvas backing store to its CSS size times the device pixel ratio (capped at `maxPixelRatio`). */
  resizeToDisplaySize(maxPixelRatio = MAX_PIXEL_RATIO_DEFAULT): boolean {
    const cssWidth = this.canvas.clientWidth;
    const cssHeight = this.canvas.clientHeight;
    if (cssWidth === 0 || cssHeight === 0) return false;
    const devicePixelRatio = typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number' ? window.devicePixelRatio : 1;
    const dpr = Math.min(devicePixelRatio, maxPixelRatio);
    const width = Math.max(1, Math.round(cssWidth * dpr));
    const height = Math.max(1, Math.round(cssHeight * dpr));
    if (this.canvas.width === width && this.canvas.height === height) return false;
    this.canvas.width = width;
    this.canvas.height = height;
    return true;
  }

  /** Runs `callback` every animation frame. Returns a function that stops the loop. */
  start(callback: FrameCallback): () => void {
    let stopped = false;
    let last = performance.now();
    const start = last;
    const tick = (now: number): void => {
      if (stopped) return;
      const info: FrameInfo = { time: (now - start) / 1000, delta: (now - last) / 1000 };
      last = now;
      callback(info);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return () => {
      stopped = true;
    };
  }

  /** Renders the scene from the camera into the canvas. */
  render(scene: Scene, camera: Camera): void {
    const gl = this.gl;
    const viewProjection = camera.updateViewProjection();
    const frustum = this.frustumCulling ? this.frustum.setFromViewProjection(viewProjection) : null;
    if (frustum) frustum.copyPlanesTo(this.cullPlanes);
    // Prepare the shadow setup first: its light frusta are needed to cull shadow casters.
    const shadow = this.prepareShadow(scene);
    const shadowFrusta = shadow && this.frustumCulling ? shadow.frusta : null;
    const { drawOrder, shadowCasters } = collectDrawables(
      scene,
      camera,
      frustum,
      shadowFrusta,
      this.stats,
      this.cullingSphere,
      this.cullingOBB,
    );
    this.updateSkeletons(drawOrder, shadowCasters);

    this.viewProjection.copy(viewProjection);
    convertClipZToGL(this.viewProjection);
    this.packLights(scene);

    if (shadow) {
      this.encodeShadowPass(shadowCasters, shadow);
    }

    const width = gl.drawingBufferWidth || this.canvas.width;
    const height = gl.drawingBufferHeight || this.canvas.height;
    const post = this.postProcessing;
    const postActive = post !== null && post.enabled;
    if (postActive) {
      post.prepare(width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, post.sceneFramebuffer);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    gl.viewport(0, 0, width, height);
    gl.clearColor(this.clearColor[0], this.clearColor[1], this.clearColor[2], this.clearColor[3]);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
    gl.disable(gl.BLEND);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.stencilMask(0xff);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTexture ?? this.defaultShadowTexture);
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, this.spotShadowTexture ?? this.defaultShadowTexture);
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.pointShadowTexture ?? this.defaultPointShadowTexture);

    const directionalShadow = shadow ? shadow.directional : null;
    const spotShadow = shadow ? shadow.spot : null;
    const pointShadow = shadow ? shadow.point : null;
    const shadowLightIndex = directionalShadow ? directionalShadow.lightIndex : -1;
    const shadowBias = directionalShadow ? directionalShadow.bias : 0;
    const shadowNormalBias = directionalShadow ? directionalShadow.normalBias : 0;
    const shadowStrength = directionalShadow ? directionalShadow.strength : 1;
    const shadowSoftness = directionalShadow ? directionalShadow.softness : 0;
    const shadowTexelSize = directionalShadow ? directionalShadow.texelSize : 0;
    const spotShadowLightIndex = spotShadow ? spotShadow.lightIndex : -1;
    const spotShadowBias = spotShadow ? spotShadow.bias : 0;
    const spotShadowNormalBias = spotShadow ? spotShadow.normalBias : 0;
    const spotShadowStrength = spotShadow ? spotShadow.strength : 0;
    const pointShadowLightIndex = pointShadow ? pointShadow.lightIndex : -1;
    const pointShadowBias = pointShadow ? pointShadow.bias : 0;
    const pointShadowNormalBias = pointShadow ? pointShadow.normalBias : 0;
    const pointShadowStrength = pointShadow ? pointShadow.strength : 0;
    const spotShadowSoftness = spotShadow ? spotShadow.softness : 0;
    const spotShadowTexelSize = spotShadow ? spotShadow.texelSize : 0;
    const pointShadowSoftness = pointShadow ? pointShadow.softness : 0;
    const pointShadowTexelSize = pointShadow ? pointShadow.texelSize : 0;
    const linearWorkflow = this.colorSpace === 'linear' ? 1 : 0;
    const encodeOutput = linearWorkflow === 1 && !postActive ? 1 : 0;

    let currentProgram: ProgramInfo | null = null;
    let currentState = '';

    for (const mesh of drawOrder) {
      const skinned = mesh instanceof SkinnedMesh;
      const instanced = mesh instanceof InstancedMesh;
      if (instanced && mesh.count === 0) {
        this.instanceCullingStats.delete(mesh);
        continue;
      }

      const material = mesh.material;
      const kind = this.resolveKind(material);
      const program = this.getMaterialProgram(kind, instanced, skinned);
      if (program !== currentProgram) {
        gl.useProgram(program.program);
        currentProgram = program;
      }

      const blend = material.transparent;
      const depthWrite = material.depthWrite;
      const blendState = material.blend;
      const blendKey = blend
        ? [
            blendState.srcColor,
            blendState.dstColor,
            blendState.srcAlpha,
            blendState.dstAlpha,
            blendState.equationColor,
            blendState.equationAlpha,
          ].join(',')
        : 'opaque';
      const cullMode = material.cullMode;
      const frontFace = material.frontFace;
      const depthCompare = material.depthCompare;
      // WebGL has no depthBiasClamp equivalent; the clamp is WebGPU-only.
      const depthBias = material.depthBias;
      const depthBiasSlopeScale = material.depthBiasSlopeScale;
      const hasBias = depthBias !== 0 || depthBiasSlopeScale !== 0;
      const stencil = material.stencil;
      const hasCustomStencil = material.hasCustomStencil;
      const stencilKey = hasCustomStencil
        ? [
            stencil.compare,
            stencil.reference,
            stencil.readMask,
            stencil.writeMask,
            stencil.failOp,
            stencil.depthFailOp,
            stencil.passOp,
          ].join(',')
        : 'no-stencil';
      const stateKey = [
        blendKey,
        depthWrite ? 1 : 0,
        depthCompare,
        cullMode,
        frontFace,
        hasBias ? `bias:${depthBias},${depthBiasSlopeScale}` : 'no-bias',
        stencilKey,
      ].join('|');
      if (stateKey !== currentState) {
        currentState = stateKey;
        if (blend) {
          gl.enable(gl.BLEND);
          gl.blendFuncSeparate(
            resolveGLBlendFactor(gl, blendState.srcColor),
            resolveGLBlendFactor(gl, blendState.dstColor),
            resolveGLBlendFactor(gl, blendState.srcAlpha),
            resolveGLBlendFactor(gl, blendState.dstAlpha),
          );
          gl.blendEquationSeparate(
            resolveGLBlendEquation(gl, blendState.equationColor),
            resolveGLBlendEquation(gl, blendState.equationAlpha),
          );
        } else {
          gl.disable(gl.BLEND);
        }
        gl.depthMask(depthWrite);
        gl.depthFunc(resolveDepthFunc(gl, depthCompare));
        if (hasBias) {
          gl.enable(gl.POLYGON_OFFSET_FILL);
          gl.polygonOffset(depthBiasSlopeScale, depthBias);
        } else {
          gl.disable(gl.POLYGON_OFFSET_FILL);
        }
        if (hasCustomStencil) {
          gl.enable(gl.STENCIL_TEST);
          gl.stencilFunc(resolveDepthFunc(gl, stencil.compare), stencil.reference, stencil.readMask);
          gl.stencilOp(
            resolveGLStencilOp(gl, stencil.failOp),
            resolveGLStencilOp(gl, stencil.depthFailOp),
            resolveGLStencilOp(gl, stencil.passOp),
          );
          gl.stencilMask(stencil.writeMask);
        } else {
          gl.disable(gl.STENCIL_TEST);
        }
        if (cullMode === 'none') {
          gl.disable(gl.CULL_FACE);
        } else {
          gl.enable(gl.CULL_FACE);
          gl.cullFace(cullMode === 'front' ? gl.FRONT : gl.BACK);
        }
        gl.frontFace(frontFace === 'cw' ? gl.CW : gl.CCW);
      }

      const uniform = (name: string): WebGLUniformLocation | null => this.getUniform(program, name);
      gl.uniformMatrix4fv(uniform('uViewProjection'), false, this.viewProjection.elements);
      gl.uniform3f(uniform(FRAME_GLSL.cameraPosition), camera.position.x, camera.position.y, camera.position.z);
      gl.uniform3f(uniform(FRAME_GLSL.ambientColor), this.ambientColor[0], this.ambientColor[1], this.ambientColor[2]);
      gl.uniform3fv(uniform(`${FRAME_GLSL.lightDirections}[0]`), this.lightDirections);
      gl.uniform3fv(uniform(`${FRAME_GLSL.lightColors}[0]`), this.lightColors);
      gl.uniform4fv(uniform(`${FRAME_GLSL.pointLightPositions}[0]`), this.pointLightPositions);
      gl.uniform4fv(uniform(`${FRAME_GLSL.pointLightColors}[0]`), this.pointLightColors);
      gl.uniform4fv(uniform(`${FRAME_GLSL.spotLightPositions}[0]`), this.spotLightPositions);
      gl.uniform4fv(uniform(`${FRAME_GLSL.spotLightDirections}[0]`), this.spotLightDirections);
      gl.uniform4fv(uniform(`${FRAME_GLSL.spotLightColors}[0]`), this.spotLightColors);
      gl.uniform4fv(uniform(`${FRAME_GLSL.spotLightParams}[0]`), this.spotLightParams);
      gl.uniformMatrix4fv(uniform(FRAME_GLSL.shadowViewProjection), false, this.shadowViewProjection.elements);
      gl.uniform4f(uniform(FRAME_GLSL.shadowParams), shadowBias, shadowNormalBias, shadowStrength, shadowLightIndex);
      gl.uniformMatrix4fv(uniform(FRAME_GLSL.spotShadowViewProjection), false, this.spotViewProjection.elements);
      gl.uniform4f(uniform(FRAME_GLSL.spotShadowParams), spotShadowBias, spotShadowNormalBias, spotShadowStrength, spotShadowLightIndex);
      gl.uniform4f(uniform(FRAME_GLSL.pointShadowParams), pointShadowBias, pointShadowNormalBias, pointShadowStrength, pointShadowLightIndex);
      gl.uniform4f(uniform(FRAME_GLSL.shadowRenderParams), spotShadowSoftness, spotShadowTexelSize, pointShadowSoftness, pointShadowTexelSize);
      gl.uniform4f(uniform(FRAME_GLSL.pointShadowRange), this.pointNear, this.pointFar, 0, 0);
      gl.uniform4f(uniform(FRAME_GLSL.renderParams), shadowSoftness, shadowTexelSize, linearWorkflow, encodeOutput);
      gl.uniform4f(
        uniform(FRAME_GLSL.fogColor),
        this.fogColor[0],
        this.fogColor[1],
        this.fogColor[2],
        this.fogColor[3],
      );
      gl.uniform4f(
        uniform(FRAME_GLSL.fogParams),
        this.fogParams[0],
        this.fogParams[1],
        this.fogParams[2],
        this.fogParams[3],
      );

      const colorOffset = MATERIAL_OFFSETS.color;
      const paramsOffset = MATERIAL_OFFSETS.params;
      const pbrOffset = MATERIAL_OFFSETS.pbrParams;
      const emissiveOffset = MATERIAL_OFFSETS.emissive;
      gl.uniform4f(
        uniform(MATERIAL_GLSL.color),
        material.uniformData[colorOffset], material.uniformData[colorOffset + 1],
        material.uniformData[colorOffset + 2], material.uniformData[colorOffset + 3],
      );
      gl.uniform4f(
        uniform(MATERIAL_GLSL.params),
        material.uniformData[paramsOffset], material.uniformData[paramsOffset + 1],
        material.uniformData[paramsOffset + 2], material.uniformData[paramsOffset + 3],
      );
      gl.uniform4f(
        uniform(MATERIAL_GLSL.pbrParams),
        material.uniformData[pbrOffset], material.uniformData[pbrOffset + 1],
        material.uniformData[pbrOffset + 2], material.uniformData[pbrOffset + 3],
      );
      gl.uniform4f(
        uniform(MATERIAL_GLSL.emissive),
        material.uniformData[emissiveOffset], material.uniformData[emissiveOffset + 1],
        material.uniformData[emissiveOffset + 2], material.uniformData[emissiveOffset + 3],
      );
      gl.uniform1i(uniform('uBaseColorTexture'), 0);
      gl.uniform1i(uniform('uNormalTexture'), 1);
      gl.uniform1i(uniform('uShadowTexture'), 2);
      gl.uniform1i(uniform('uMetallicRoughnessTexture'), 3);
      gl.uniform1i(uniform('uEmissiveTexture'), 4);
      gl.uniform1i(uniform('uOcclusionTexture'), 5);
      gl.uniform1i(uniform('uSpotShadowTexture'), 6);
      gl.uniform1i(uniform('uPointShadowTexture'), 7);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, material.map ? this.getTextureInfo(material.map).texture : this.defaultBaseColorTexture);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, material.normalMap ? this.getTextureInfo(material.normalMap).texture : this.defaultNormalTexture);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(
        gl.TEXTURE_2D,
        material.metallicRoughnessMap ? this.getTextureInfo(material.metallicRoughnessMap).texture : this.defaultWhiteTexture,
      );
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(
        gl.TEXTURE_2D,
        material.emissiveMap ? this.getTextureInfo(material.emissiveMap).texture : this.defaultWhiteTexture,
      );
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(
        gl.TEXTURE_2D,
        material.occlusionMap ? this.getTextureInfo(material.occlusionMap).texture : this.defaultWhiteTexture,
      );

      if (skinned) {
        gl.uniformMatrix4fv(uniform('uJointMatrices[0]'), false, mesh.skeleton.jointMatrices);
      } else if (!instanced) {
        const model = mesh.worldMatrix;
        this.normalMatrix.normalMatrixFrom(model);
        gl.uniformMatrix4fv(uniform('uModel'), false, model.elements);
        gl.uniformMatrix4fv(uniform('uNormalMatrix'), false, this.normalMatrix.elements);
      }

      const geometryBuffers = this.getGeometryBuffers(mesh.geometry);
      if (instanced) {
        let uploadData: Float32Array = mesh.instanceData;
        let drawCount = mesh.count;
        if (mesh.gpuCulling && frustum) {
          const localSphere = mesh.geometry.computeBoundingSphere();
          const needed = mesh.capacity * INSTANCE_FLOATS;
          if (this.instanceScratch.length < needed) this.instanceScratch = new Float32Array(needed);
          const visible = cullInstances(
            mesh.instanceData,
            mesh.count,
            localSphere.center,
            localSphere.radius,
            this.cullPlanes,
            this.instanceScratch,
          );
          uploadData = this.instanceScratch.subarray(0, visible * INSTANCE_FLOATS);
          drawCount = visible;
          this.instanceCullingStats.set(mesh, {
            total: mesh.count,
            visible,
            culled: mesh.count - visible,
          });
        } else {
          this.instanceCullingStats.delete(mesh);
        }
        const instanceBuffers = this.getInstanceBuffers(mesh, geometryBuffers);
        gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffers.instanceBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, uploadData, gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        gl.bindVertexArray(instanceBuffers.vao);
        if (drawCount > 0) {
          gl.drawElementsInstanced(gl.TRIANGLES, geometryBuffers.indexCount, geometryBuffers.indexType, 0, drawCount);
        }
      } else {
        gl.bindVertexArray(geometryBuffers.vao);
        if (mesh instanceof ClusterMesh) {
          const bytesPerIndex = geometryBuffers.indexType === gl.UNSIGNED_INT ? 4 : 2;
          for (const cluster of mesh.selectedClusters) {
            if (cluster.indexCount > 0) {
              gl.drawElements(
                gl.TRIANGLES,
                cluster.indexCount,
                geometryBuffers.indexType,
                cluster.indexOffset * bytesPerIndex,
              );
            }
          }
        } else {
          gl.drawElements(gl.TRIANGLES, geometryBuffers.indexCount, geometryBuffers.indexType, 0);
        }
      }
    }

    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.stencilMask(0xff);
    gl.stencilFunc(gl.ALWAYS, 0, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
    gl.depthFunc(gl.LESS);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
    if (postActive && post !== null) {
      post.render();
    }
  }

  /**
   * Reads the current drawing buffer (call right after `render()` in the same
   * task) into tightly packed RGBA8 pixels with a top-left origin, matching
   * `Renderer.readRenderTarget()`. WebGL's bottom-left framebuffer rows are
   * flipped here.
   */
  readPixels(): { width: number; height: number; data: Uint8Array } {
    const gl = this.gl;
    const width = gl.drawingBufferWidth || this.canvas.width;
    const height = gl.drawingBufferHeight || this.canvas.height;
    const raw = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    const rowBytes = width * 4;
    const data = new Uint8Array(raw.length);
    for (let y = 0; y < height; y++) {
      data.set(raw.subarray((height - 1 - y) * rowBytes, (height - y) * rowBytes), y * rowBytes);
    }
    return { width, height, data };
  }

  /**
   * Returns the per-instance culling counters recorded for `mesh` by the most
   * recent `render()` (CPU frustum compaction), or null when the mesh was not
   * culled this frame (culling disabled, `frustumCulling` off, or not drawn).
   */
  async readInstanceCullingStats(mesh: InstancedMesh): Promise<InstanceCullingStats | null> {
    return this.instanceCullingStats.get(mesh) ?? null;
  }

  /**
   * WebGL 2 always renders cluster cuts on the CPU from `mesh.selectedClusters`;
   * there is no GPU cluster-cut buffer to read back, so this returns null.
   * Inspect `mesh.currentCut` after `mesh.updateForCamera()` instead.
   */
  async readClusterCullingStats(_mesh: ClusterMesh): Promise<ClusterCullingStats | null> {
    return null;
  }

  destroy(): void {
    const gl = this.gl;
    this.shadowTexture = null;
    this.shadowFramebuffer = null;
    this.shadowMapSize = 0;
    this.spotShadowTexture = null;
    this.spotShadowFramebuffer = null;
    this.spotShadowMapSize = 0;
    this.pointShadowTexture = null;
    this.pointShadowFramebuffer = null;
    this.pointShadowMapSize = 0;
    this.postProcessing?.destroy();
    for (const program of this.programs) gl.deleteProgram(program);
    for (const framebuffer of this.framebuffers) gl.deleteFramebuffer(framebuffer);
    for (const buffer of this.buffers) gl.deleteBuffer(buffer);
    for (const vao of this.vertexArrays) gl.deleteVertexArray(vao);
    for (const texture of this.textures) gl.deleteTexture(texture);
    this.programs.clear();
    this.framebuffers.clear();
    this.buffers.clear();
    this.vertexArrays.clear();
    this.textures.clear();
    this.materialPrograms.clear();
    this.shadowPrograms.clear();
    this.geometryBuffers = new WeakMap();
    this.instanceBuffers = new WeakMap();
    this.textureCache = new WeakMap();
    this.instanceScratch = new Float32Array(0);
  }

  private resolveKind(material: Material): WebGLMaterialKind {
    const definition = material.definition;
    if (
      definition !== basicDefinition &&
      definition !== lambertDefinition &&
      definition !== blinnPhongDefinition &&
      definition !== pbrDefinition &&
      !this.warnedCustomMaterials.has(definition)
    ) {
      this.warnedCustomMaterials.add(definition);
      console.warn(
        `[wgsl-engine] WebGL fallback cannot run custom WGSL material "${definition.name}"; approximating with Lambert lighting.`,
      );
    }
    return resolveWebGLMaterialKind(definition);
  }

  private packLights(scene: Scene): void {
    this.ambientColor.fill(0);
    this.fogColor.fill(0);
    this.fogParams.fill(0);
    const fog = scene.fog;
    if (fog) {
      this.fogColor[0] = fog.color.x;
      this.fogColor[1] = fog.color.y;
      this.fogColor[2] = fog.color.z;
      this.fogColor[3] = 1;
      this.fogParams[0] = fog.mode === 'linear' ? 1 : 2;
      this.fogParams[1] = fog.mode === 'linear' ? fog.near : fog.density;
      this.fogParams[2] = fog.far;
    }
    this.lightDirections.fill(0);
    this.lightColors.fill(0);
    this.pointLightPositions.fill(0);
    this.pointLightColors.fill(0);
    this.spotLightPositions.fill(0);
    this.spotLightDirections.fill(0);
    this.spotLightColors.fill(0);
    this.spotLightParams.fill(0);
    let directionalCount = 0;
    let pointCount = 0;
    let spotCount = 0;
    for (const light of scene.lights) {
      if (light instanceof AmbientLight) {
        this.ambientColor[0] += light.color.x * light.intensity;
        this.ambientColor[1] += light.color.y * light.intensity;
        this.ambientColor[2] += light.color.z * light.intensity;
      } else if (light instanceof DirectionalLight) {
        if (directionalCount >= MAX_DIRECTIONAL_LIGHTS) {
          if (!this.warnedLightOverflow) {
            this.warnedLightOverflow = true;
            console.warn(`[wgsl-engine] Only the first ${MAX_DIRECTIONAL_LIGHTS} directional lights are used.`);
          }
          continue;
        }
        const dir = light.direction;
        const length = dir.length() || 1;
        const base = directionalCount * 3;
        // Shader expects the unit vector pointing from the surface toward the light.
        this.lightDirections[base] = -dir.x / length;
        this.lightDirections[base + 1] = -dir.y / length;
        this.lightDirections[base + 2] = -dir.z / length;
        this.lightColors[base] = light.color.x * light.intensity;
        this.lightColors[base + 1] = light.color.y * light.intensity;
        this.lightColors[base + 2] = light.color.z * light.intensity;
        directionalCount++;
      } else if (light instanceof PointLight) {
        if (pointCount >= MAX_POINT_LIGHTS) {
          if (!this.warnedPointLightOverflow) {
            this.warnedPointLightOverflow = true;
            console.warn(`[wgsl-engine] Only the first ${MAX_POINT_LIGHTS} point lights are used.`);
          }
          continue;
        }
        const posBase = pointCount * 4;
        this.pointLightPositions[posBase] = light.position.x;
        this.pointLightPositions[posBase + 1] = light.position.y;
        this.pointLightPositions[posBase + 2] = light.position.z;
        this.pointLightPositions[posBase + 3] = Math.max(1e-4, light.range);
        this.pointLightColors[posBase] = light.color.x * light.intensity;
        this.pointLightColors[posBase + 1] = light.color.y * light.intensity;
        this.pointLightColors[posBase + 2] = light.color.z * light.intensity;
        this.pointLightColors[posBase + 3] = Math.max(0, light.decay);
        pointCount++;
      } else if (light instanceof SpotLight) {
        if (spotCount >= MAX_SPOT_LIGHTS) {
          if (!this.warnedSpotLightOverflow) {
            this.warnedSpotLightOverflow = true;
            console.warn(`[wgsl-engine] Only the first ${MAX_SPOT_LIGHTS} spot lights are used.`);
          }
          continue;
        }
        const base = spotCount * 4;
        this.spotLightPositions[base] = light.position.x;
        this.spotLightPositions[base + 1] = light.position.y;
        this.spotLightPositions[base + 2] = light.position.z;
        this.spotLightPositions[base + 3] = Math.max(1e-4, light.range);

        const dir = light.direction;
        const length = dir.length();
        if (length > 0) {
          this.spotLightDirections[base] = dir.x / length;
          this.spotLightDirections[base + 1] = dir.y / length;
          this.spotLightDirections[base + 2] = dir.z / length;
        } else {
          this.spotLightDirections[base] = 0;
          this.spotLightDirections[base + 1] = -1;
          this.spotLightDirections[base + 2] = 0;
        }
        const angle = Math.min(90, Math.max(0.01, light.angle));
        const penumbra = Math.min(1, Math.max(0, light.penumbra));
        const cosOuter = Math.cos((angle * Math.PI) / 180);
        const innerAngle = angle * (1 - penumbra);
        const cosInner = Math.max(Math.cos((innerAngle * Math.PI) / 180), cosOuter + 1e-4);
        this.spotLightDirections[base + 3] = cosOuter;

        this.spotLightColors[base] = light.color.x * light.intensity;
        this.spotLightColors[base + 1] = light.color.y * light.intensity;
        this.spotLightColors[base + 2] = light.color.z * light.intensity;
        this.spotLightColors[base + 3] = Math.max(0, light.decay);

        this.spotLightParams[base] = cosInner;
        spotCount++;
      }
    }
  }

  /**
   * Finds the first shadow-casting light of each kind (within the packed light
   * limits), sizes each shadow map to match, and computes the light
   * view-projection matrices and frusta. The view-projection matrices are
   * converted to OpenGL clip depth in place after the frusta are derived.
   */
  private prepareShadow(scene: Scene): ShadowSetup | null {
    let directionalCount = 0;
    let pointCount = 0;
    let spotCount = 0;
    let directionalLight: DirectionalLight | null = null;
    let spotLight: SpotLight | null = null;
    let pointLight: PointLight | null = null;
    let directionalIndex = -1;
    let spotIndex = -1;
    let pointIndex = -1;
    let extraDirectional = false;
    let extraSpot = false;
    let extraPoint = false;
    for (const light of scene.lights) {
      if (light instanceof DirectionalLight) {
        if (directionalCount >= MAX_DIRECTIONAL_LIGHTS) continue;
        if (light.castShadow) {
          if (directionalLight === null) {
            directionalLight = light;
            directionalIndex = directionalCount;
          } else {
            extraDirectional = true;
          }
        }
        directionalCount++;
      } else if (light instanceof PointLight) {
        if (pointCount >= MAX_POINT_LIGHTS) continue;
        if (light.castShadow) {
          if (pointLight === null) {
            pointLight = light;
            pointIndex = pointCount;
          } else {
            extraPoint = true;
          }
        }
        pointCount++;
      } else if (light instanceof SpotLight) {
        if (spotCount >= MAX_SPOT_LIGHTS) continue;
        if (light.castShadow) {
          if (spotLight === null) {
            spotLight = light;
            spotIndex = spotCount;
          } else {
            extraSpot = true;
          }
        }
        spotCount++;
      }
    }
    if (extraDirectional && !this.warnedShadowOverflow) {
      this.warnedShadowOverflow = true;
      console.warn('[wgsl-engine] Only the first shadow-casting directional light is used.');
    }
    if (extraSpot && !this.warnedSpotShadowOverflow) {
      this.warnedSpotShadowOverflow = true;
      console.warn('[wgsl-engine] Only the first shadow-casting spot light is used.');
    }
    if (extraPoint && !this.warnedPointShadowOverflow) {
      this.warnedPointShadowOverflow = true;
      console.warn('[wgsl-engine] Only the first shadow-casting point light is used.');
    }
    if (directionalLight === null && spotLight === null && pointLight === null) return null;

    const setup: ShadowSetup = { directional: null, spot: null, point: null, frusta: [] };

    if (directionalLight) {
      const size = Math.max(1, Math.floor(directionalLight.shadowMapSize));
      this.ensureShadowTarget(size);

      const extent = Math.max(0.01, directionalLight.shadowExtent);
      const distance = extent * 2;
      const dir = directionalLight.direction;
      const length = dir.length() || 1;
      const dx = dir.x / length;
      const dy = dir.y / length;
      const dz = dir.z / length;
      // `direction` points from the light into the scene, so the light eye sits opposite it.
      this.shadowEye.set(-dx * distance, -dy * distance, -dz * distance);
      this.shadowTarget.set(0, 0, 0);
      if (Math.abs(dy) > 0.99) {
        this.shadowUp.set(0, 0, 1);
      } else {
        this.shadowUp.set(0, 1, 0);
      }
      this.shadowViewMatrix.lookAt(this.shadowEye, this.shadowTarget, this.shadowUp);
      this.shadowProjectionMatrix.orthographic(-extent, extent, -extent, extent, 0.05, distance + extent * 2);
      this.shadowViewProjection.multiplyMatrices(this.shadowProjectionMatrix, this.shadowViewMatrix);
      this.shadowFrustum.setFromViewProjection(this.shadowViewProjection);
      setup.frusta.push(this.shadowFrustum);
      convertClipZToGL(this.shadowViewProjection);
      setup.directional = {
        lightIndex: directionalIndex,
        bias: directionalLight.shadowBias,
        normalBias: directionalLight.shadowNormalBias,
        strength: directionalLight.shadowStrength,
        softness: clampShadowSoftness(directionalLight.shadowSoftness),
        texelSize: 1 / size,
      };
    }

    if (spotLight) {
      const size = Math.max(1, Math.floor(spotLight.shadowMapSize));
      this.ensureSpotShadowTarget(size);

      const range = Math.max(1e-4, spotLight.range);
      const angle = Number.isFinite(spotLight.angle) ? Math.min(90, Math.max(0.01, spotLight.angle)) : 25;
      const fov = (angle * 2 * Math.PI) / 180;
      const near = Math.max(1e-5, Math.min(range * 0.1, 0.1));
      const far = Math.max(range, near + 1e-4);
      const dir = spotLight.direction;
      const length = dir.length();
      const dx = length > 0 ? dir.x / length : 0;
      const dy = length > 0 ? dir.y / length : -1;
      const dz = length > 0 ? dir.z / length : 0;
      this.spotEye.set(spotLight.position.x, spotLight.position.y, spotLight.position.z);
      this.spotTarget.set(spotLight.position.x + dx, spotLight.position.y + dy, spotLight.position.z + dz);
      if (Math.abs(dy) > 0.99) {
        this.spotUp.set(0, 0, 1);
      } else {
        this.spotUp.set(0, 1, 0);
      }
      this.spotViewMatrix.lookAt(this.spotEye, this.spotTarget, this.spotUp);
      this.spotProjectionMatrix.perspective(fov, 1, near, far);
      this.spotViewProjection.multiplyMatrices(this.spotProjectionMatrix, this.spotViewMatrix);
      this.spotFrustum.setFromViewProjection(this.spotViewProjection);
      setup.frusta.push(this.spotFrustum);
      convertClipZToGL(this.spotViewProjection);
      setup.spot = {
        lightIndex: spotIndex,
        bias: spotLight.shadowBias,
        normalBias: spotLight.shadowNormalBias,
        strength: spotLight.shadowStrength,
        softness: clampShadowSoftness(spotLight.shadowSoftness),
        texelSize: 1 / size,
      };
    }

    if (pointLight) {
      const size = Math.max(1, Math.floor(pointLight.shadowMapSize));
      this.ensurePointShadowTarget(size);

      const range = Math.max(1e-4, pointLight.range);
      const near = Math.max(1e-5, Math.min(range * 0.05, 0.05));
      const far = Math.max(range, near + 1e-4);
      this.pointNear = near;
      this.pointFar = far;
      this.pointProjectionMatrix.perspective(Math.PI / 2, 1, near, far);
      this.pointEye.set(pointLight.position.x, pointLight.position.y, pointLight.position.z);
      for (let face = 0; face < 6; face++) {
        const d = POINT_FACE_DIRECTIONS[face];
        const u = POINT_FACE_UPS[face];
        this.pointTarget.set(this.pointEye.x + d[0], this.pointEye.y + d[1], this.pointEye.z + d[2]);
        this.pointUp.set(u[0], u[1], u[2]);
        this.pointViewMatrix.lookAt(this.pointEye, this.pointTarget, this.pointUp);
        this.pointFaceViewProjections[face].multiplyMatrices(this.pointProjectionMatrix, this.pointViewMatrix);
        this.pointFaceFrusta[face].setFromViewProjection(this.pointFaceViewProjections[face]);
        setup.frusta.push(this.pointFaceFrusta[face]);
        convertClipZToGL(this.pointFaceViewProjections[face]);
      }
      setup.point = {
        lightIndex: pointIndex,
        bias: pointLight.shadowBias,
        normalBias: pointLight.shadowNormalBias,
        strength: pointLight.shadowStrength,
        softness: clampShadowSoftness(pointLight.shadowSoftness),
        texelSize: 1 / size,
      };
    }

    return setup;
  }

  private encodeShadowPass(drawOrder: readonly Mesh[], shadow: ShadowSetup): void {
    if (shadow.directional) {
      this.encodeShadowDepthPass(drawOrder, this.shadowFramebuffer, this.shadowMapSize, this.shadowViewProjection);
    }
    if (shadow.spot) {
      this.encodeShadowDepthPass(drawOrder, this.spotShadowFramebuffer, this.spotShadowMapSize, this.spotViewProjection);
    }
    if (shadow.point) {
      const gl = this.gl;
      for (let face = 0; face < 6; face++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.pointShadowFramebuffer);
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, this.pointShadowTexture, 0, face);
        this.encodeShadowDepthPass(
          drawOrder,
          this.pointShadowFramebuffer,
          this.pointShadowMapSize,
          this.pointFaceViewProjections[face],
        );
      }
    }
  }

  private encodeShadowDepthPass(
    drawOrder: readonly Mesh[],
    framebuffer: WebGLFramebuffer | null,
    mapSize: number,
    viewProjection: Mat4,
  ): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.viewport(0, 0, mapSize, mapSize);
    gl.colorMask(false, false, false, false);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.disable(gl.BLEND);
    gl.disable(gl.STENCIL_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(2, 2);
    gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT);

    let currentProgram: ProgramInfo | null = null;
    let currentCullState = '';
    for (const mesh of drawOrder) {
      if (!mesh.castShadow || mesh.material.transparent) continue;
      const skinned = mesh instanceof SkinnedMesh;
      const instanced = !skinned && mesh instanceof InstancedMesh;
      if (instanced && mesh.count === 0) continue;

      const cullMode = mesh.material.cullMode;
      const frontFace = mesh.material.frontFace;
      const cullState = `${cullMode}|${frontFace}`;
      if (cullState !== currentCullState) {
        currentCullState = cullState;
        if (cullMode === 'none') {
          gl.disable(gl.CULL_FACE);
        } else {
          gl.enable(gl.CULL_FACE);
          gl.cullFace(cullMode === 'front' ? gl.FRONT : gl.BACK);
        }
        gl.frontFace(frontFace === 'cw' ? gl.CW : gl.CCW);
      }

      const program = this.getShadowProgram(instanced, skinned);
      if (program !== currentProgram) {
        currentProgram = program;
        gl.useProgram(program.program);
        gl.uniformMatrix4fv(this.getUniform(program, 'uShadowViewProjection'), false, viewProjection.elements);
      }

      const geometryBuffers = this.getGeometryBuffers(mesh.geometry);
      if (instanced) {
        const instanceBuffers = this.getInstanceBuffers(mesh, geometryBuffers);
        gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffers.instanceBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, mesh.instanceData, gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        gl.bindVertexArray(instanceBuffers.vao);
        gl.drawElementsInstanced(gl.TRIANGLES, geometryBuffers.indexCount, geometryBuffers.indexType, 0, mesh.count);
      } else if (skinned) {
        gl.uniformMatrix4fv(this.getUniform(program, 'uJointMatrices[0]'), false, mesh.skeleton.jointMatrices);
        gl.bindVertexArray(geometryBuffers.vao);
        gl.drawElements(gl.TRIANGLES, geometryBuffers.indexCount, geometryBuffers.indexType, 0);
      } else {
        gl.uniformMatrix4fv(this.getUniform(program, 'uModel'), false, mesh.worldMatrix.elements);
        gl.bindVertexArray(geometryBuffers.vao);
        if (mesh instanceof ClusterMesh) {
          const bytesPerIndex = geometryBuffers.indexType === gl.UNSIGNED_INT ? 4 : 2;
          for (const cluster of mesh.selectedClusters) {
            if (cluster.indexCount > 0) {
              gl.drawElements(
                gl.TRIANGLES,
                cluster.indexCount,
                geometryBuffers.indexType,
                cluster.indexOffset * bytesPerIndex,
              );
            }
          }
        } else {
          gl.drawElements(gl.TRIANGLES, geometryBuffers.indexCount, geometryBuffers.indexType, 0);
        }
      }
    }

    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  private getMaterialProgram(kind: WebGLMaterialKind, instanced: boolean, skinned = false): ProgramInfo {
    const variant = skinned ? 'skinned' : instanced ? 'instanced' : 'static';
    const key = `${kind}|${variant}`;
    let program = this.materialPrograms.get(key);
    if (!program) {
      const sources = createWebGLMaterialShader(kind, instanced, skinned);
      program = this.createProgram(`wgsl-engine:webgl:${key}`, sources.vertex, sources.fragment);
      this.materialPrograms.set(key, program);
    }
    return program;
  }

  private getShadowProgram(instanced: boolean, skinned = false): ProgramInfo {
    const variant = skinned ? 'skinned' : instanced ? 'instanced' : 'static';
    let program = this.shadowPrograms.get(variant);
    if (!program) {
      const sources = createWebGLShadowShader(instanced, skinned);
      program = this.createProgram(`wgsl-engine:webgl:shadow-${variant}`, sources.vertex, sources.fragment);
      this.shadowPrograms.set(variant, program);
    }
    return program;
  }

  /** Refreshes each unique skeleton's joint matrices once per frame. */
  private updateSkeletons(drawOrder: readonly Mesh[], shadowCasters: readonly Mesh[]): void {
    const updated = new Set<Skeleton>();
    for (const list of [drawOrder, shadowCasters]) {
      for (const mesh of list) {
        if (!(mesh instanceof SkinnedMesh) || updated.has(mesh.skeleton)) continue;
        updated.add(mesh.skeleton);
        mesh.skeleton.update();
      }
    }
  }

  private createProgram(label: string, vertexSource: string, fragmentSource: string): ProgramInfo {
    const gl = this.gl;
    const vertexShader = this.compileShader(gl.VERTEX_SHADER, vertexSource, `${label}:vertex`);
    const fragmentShader = this.compileShader(gl.FRAGMENT_SHADER, fragmentSource, `${label}:fragment`);
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vertexShader);
      gl.deleteShader(fragmentShader);
      throw new Error(`[wgsl-engine] Failed to create a WebGL program (${label}).`);
    }
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? '';
      gl.deleteProgram(program);
      throw new Error(`[wgsl-engine] WebGL program link failed (${label}): ${log}`);
    }
    this.programs.add(program);
    return { program, uniforms: new Map() };
  }

  private compileShader(type: number, source: string, label: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type);
    if (!shader) {
      throw new Error(`[wgsl-engine] Failed to create a WebGL shader (${label}).`);
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) ?? '';
      gl.deleteShader(shader);
      throw new Error(`[wgsl-engine] WebGL shader compile failed (${label}): ${log}`);
    }
    return shader;
  }

  private getUniform(program: ProgramInfo, name: string): WebGLUniformLocation | null {
    let location = program.uniforms.get(name);
    if (location === undefined) {
      location = this.gl.getUniformLocation(program.program, name);
      program.uniforms.set(name, location);
    }
    return location;
  }

  private getGeometryBuffers(geometry: Geometry): GeometryBuffers {
    let info = this.geometryBuffers.get(geometry);
    if (info) {
      if (info.version !== geometry.version) {
        const gl = this.gl;
        gl.bindBuffer(gl.ARRAY_BUFFER, info.vertexBuffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, geometry.vertices);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        info.version = geometry.version;
      }
      return info;
    }
    const gl = this.gl;
    const vao = gl.createVertexArray();
    const vertexBuffer = gl.createBuffer();
    const indexBuffer = gl.createBuffer();
    if (!vao || !vertexBuffer || !indexBuffer) {
      throw new Error('[wgsl-engine] Failed to allocate WebGL geometry buffers.');
    }
    this.vertexArrays.add(vao);
    this.buffers.add(vertexBuffer);
    this.buffers.add(indexBuffer);
    let skinBuffer: WebGLBuffer | null = null;
    if (geometry.skinData) {
      skinBuffer = gl.createBuffer();
      if (!skinBuffer) {
        throw new Error('[wgsl-engine] Failed to allocate WebGL skin buffer.');
      }
      this.buffers.add(skinBuffer);
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, geometry.vertices, gl.STATIC_DRAW);
    setupVertexAttributes(gl);
    if (skinBuffer && geometry.skinData) {
      gl.bindBuffer(gl.ARRAY_BUFFER, skinBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, geometry.skinData, gl.STATIC_DRAW);
      setupSkinAttributes(gl);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geometry.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);

    info = {
      vao,
      vertexBuffer,
      indexBuffer,
      indexType: geometry.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
      indexCount: geometry.indexCount,
      version: geometry.version,
    };
    this.geometryBuffers.set(geometry, info);
    return info;
  }

  private getInstanceBuffers(mesh: InstancedMesh, geometryBuffers: GeometryBuffers): InstanceBuffers {
    const gl = this.gl;
    const info = this.instanceBuffers.get(mesh);
    if (info) {
      // A swapped geometry gets new GL buffers; repoint the cached VAO at them.
      if (info.geometry !== mesh.geometry) {
        gl.bindVertexArray(info.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, geometryBuffers.vertexBuffer);
        setupVertexAttributes(gl);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, geometryBuffers.indexBuffer);
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
        info.geometry = mesh.geometry;
      }
      return info;
    }
    const vao = gl.createVertexArray();
    const instanceBuffer = gl.createBuffer();
    if (!vao || !instanceBuffer) {
      throw new Error('[wgsl-engine] Failed to allocate WebGL instance buffers.');
    }
    this.vertexArrays.add(vao);
    this.buffers.add(instanceBuffer);

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, geometryBuffers.vertexBuffer);
    setupVertexAttributes(gl);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, geometryBuffers.indexBuffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
    for (let i = 0; i < INSTANCE_ATTRIBUTES; i++) {
      const location = 4 + i;
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 4, gl.FLOAT, false, INSTANCE_STRIDE, i * 16);
      gl.vertexAttribDivisor(location, 1);
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);

    const created: InstanceBuffers = { vao, instanceBuffer, geometry: mesh.geometry };
    this.instanceBuffers.set(mesh, created);
    return created;
  }

  private getTextureInfo(texture: Texture): GLTextureInfo {
    let info = this.textureCache.get(texture);
    if (info) return info;
    if (!texture.pixels) {
      throw new Error(
        '[wgsl-engine] Texture has no CPU pixel data for the WebGL backend; create it with device = null (or via Texture.fromData) when using WebGLRenderer.',
      );
    }
    const gl = this.gl;
    const glTexture = gl.createTexture();
    if (!glTexture) {
      throw new Error('[wgsl-engine] Failed to allocate a WebGL texture.');
    }
    this.textures.add(glTexture);
    gl.bindTexture(gl.TEXTURE_2D, glTexture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, texture.flipY ? 1 : 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, texture.width, texture.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, texture.pixels);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    if (texture.generateMipmaps) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(
        gl.TEXTURE_2D,
        gl.TEXTURE_MIN_FILTER,
        toGLMipmapMinFilter(gl, texture.minFilter, texture.mipmapFilter),
      );
    } else {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, texture.minFilter === 'nearest' ? gl.NEAREST : gl.LINEAR);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, texture.magFilter === 'nearest' ? gl.NEAREST : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, toGLAddressMode(gl, texture.addressModeU));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, toGLAddressMode(gl, texture.addressModeV));
    if (texture.maxAnisotropy > 1) {
      const ext = this.getAnisotropyExt();
      if (ext) {
        const max = Number(gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) || texture.maxAnisotropy;
        gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(texture.maxAnisotropy, max));
      }
    }
    info = { texture: glTexture, width: texture.width, height: texture.height };
    this.textureCache.set(texture, info);
    return info;
  }

  private getAnisotropyExt(): EXT_texture_filter_anisotropic | null {
    if (this.anisotropyExt === undefined) {
      this.anisotropyExt = this.gl.getExtension('EXT_texture_filter_anisotropic');
    }
    return this.anisotropyExt;
  }

  private createSolidTexture(rgba: readonly [number, number, number, number]): WebGLTexture {
    const gl = this.gl;
    const texture = gl.createTexture();
    if (!texture) {
      throw new Error('[wgsl-engine] Failed to allocate a WebGL default texture.');
    }
    this.textures.add(texture);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(rgba));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    return texture;
  }

  private createDepthTexture(size: number): WebGLTexture {
    const gl = this.gl;
    const texture = gl.createTexture();
    if (!texture) {
      throw new Error('[wgsl-engine] Failed to allocate a WebGL depth texture.');
    }
    this.textures.add(texture);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, size, size, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    return texture;
  }

  private createDepthArrayTexture(size: number): WebGLTexture {
    const gl = this.gl;
    const texture = gl.createTexture();
    if (!texture) {
      throw new Error('[wgsl-engine] Failed to allocate a WebGL depth array texture.');
    }
    this.textures.add(texture);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.DEPTH_COMPONENT24, size, size, 6, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    return texture;
  }

  private ensureShadowTarget(size: number): void {
    if (this.shadowTexture && this.shadowFramebuffer && this.shadowMapSize === size) return;
    const gl = this.gl;
    if (this.shadowTexture) {
      this.textures.delete(this.shadowTexture);
      gl.deleteTexture(this.shadowTexture);
      this.shadowTexture = null;
    }
    if (this.shadowFramebuffer) {
      this.framebuffers.delete(this.shadowFramebuffer);
      gl.deleteFramebuffer(this.shadowFramebuffer);
      this.shadowFramebuffer = null;
    }

    const texture = this.createDepthTexture(size);
    const framebuffer = gl.createFramebuffer();
    if (!framebuffer) {
      throw new Error('[wgsl-engine] Failed to allocate the WebGL shadow framebuffer.');
    }
    this.framebuffers.add(framebuffer);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      this.textures.delete(texture);
      this.framebuffers.delete(framebuffer);
      gl.deleteTexture(texture);
      gl.deleteFramebuffer(framebuffer);
      throw new Error(`[wgsl-engine] WebGL shadow framebuffer is incomplete (status 0x${status.toString(16)}).`);
    }
    this.shadowTexture = texture;
    this.shadowFramebuffer = framebuffer;
    this.shadowMapSize = size;
  }

  private ensureSpotShadowTarget(size: number): void {
    if (this.spotShadowTexture && this.spotShadowFramebuffer && this.spotShadowMapSize === size) return;
    const gl = this.gl;
    if (this.spotShadowTexture) {
      this.textures.delete(this.spotShadowTexture);
      gl.deleteTexture(this.spotShadowTexture);
      this.spotShadowTexture = null;
    }
    if (this.spotShadowFramebuffer) {
      this.framebuffers.delete(this.spotShadowFramebuffer);
      gl.deleteFramebuffer(this.spotShadowFramebuffer);
      this.spotShadowFramebuffer = null;
    }

    const texture = this.createDepthTexture(size);
    const framebuffer = gl.createFramebuffer();
    if (!framebuffer) {
      throw new Error('[wgsl-engine] Failed to allocate the WebGL spot shadow framebuffer.');
    }
    this.framebuffers.add(framebuffer);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      this.textures.delete(texture);
      this.framebuffers.delete(framebuffer);
      gl.deleteTexture(texture);
      gl.deleteFramebuffer(framebuffer);
      throw new Error(`[wgsl-engine] WebGL spot shadow framebuffer is incomplete (status 0x${status.toString(16)}).`);
    }
    this.spotShadowTexture = texture;
    this.spotShadowFramebuffer = framebuffer;
    this.spotShadowMapSize = size;
  }

  private ensurePointShadowTarget(size: number): void {
    if (this.pointShadowTexture && this.pointShadowFramebuffer && this.pointShadowMapSize === size) return;
    const gl = this.gl;
    if (this.pointShadowTexture) {
      this.textures.delete(this.pointShadowTexture);
      gl.deleteTexture(this.pointShadowTexture);
      this.pointShadowTexture = null;
    }
    if (this.pointShadowFramebuffer) {
      this.framebuffers.delete(this.pointShadowFramebuffer);
      gl.deleteFramebuffer(this.pointShadowFramebuffer);
      this.pointShadowFramebuffer = null;
    }

    const texture = this.createDepthArrayTexture(size);
    const framebuffer = gl.createFramebuffer();
    if (!framebuffer) {
      throw new Error('[wgsl-engine] Failed to allocate the WebGL point shadow framebuffer.');
    }
    this.framebuffers.add(framebuffer);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, texture, 0, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      this.textures.delete(texture);
      this.framebuffers.delete(framebuffer);
      gl.deleteTexture(texture);
      gl.deleteFramebuffer(framebuffer);
      throw new Error(`[wgsl-engine] WebGL point shadow framebuffer is incomplete (status 0x${status.toString(16)}).`);
    }
    this.pointShadowTexture = texture;
    this.pointShadowFramebuffer = framebuffer;
    this.pointShadowMapSize = size;
  }
}

function setupVertexAttributes(gl: WebGL2RenderingContext): void {
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, VERTEX_STRIDE, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, VERTEX_STRIDE, 12);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 3, gl.FLOAT, false, VERTEX_STRIDE, 24);
  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(3, 2, gl.FLOAT, false, VERTEX_STRIDE, 36);
}

function setupSkinAttributes(gl: WebGL2RenderingContext): void {
  gl.enableVertexAttribArray(4);
  gl.vertexAttribPointer(4, 4, gl.FLOAT, false, SKIN_STRIDE, 0);
  gl.enableVertexAttribArray(5);
  gl.vertexAttribPointer(5, 4, gl.FLOAT, false, SKIN_STRIDE, 16);
}

function toGLAddressMode(gl: WebGL2RenderingContext, mode: GPUAddressMode): number {
  if (mode === 'clamp-to-edge') return gl.CLAMP_TO_EDGE;
  if (mode === 'mirror-repeat') return gl.MIRRORED_REPEAT;
  return gl.REPEAT;
}

function toGLMipmapMinFilter(gl: WebGL2RenderingContext, minFilter: GPUFilterMode, mipmapFilter: GPUFilterMode): number {
  if (minFilter === 'linear') {
    return mipmapFilter === 'linear' ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR_MIPMAP_NEAREST;
  }
  return mipmapFilter === 'linear' ? gl.NEAREST_MIPMAP_LINEAR : gl.NEAREST_MIPMAP_NEAREST;
}

/**
 * Rewrites a WebGPU-style view-projection matrix (clip z in [0, 1]) in place
 * so it outputs OpenGL clip depth (z in [-1, 1]): z' = 2 * z - w.
 */
function convertClipZToGL(matrix: Mat4): void {
  const e = matrix.elements;
  for (let col = 0; col < 4; col++) {
    e[col * 4 + 2] = 2 * e[col * 4 + 2] - e[col * 4 + 3];
  }
}

function parseClearColor(color: WebGLColor): [number, number, number, number] {
  if (typeof color === 'string') {
    return parseHexColor(color);
  }
  if (Array.isArray(color) || !('r' in color)) {
    const values = Array.from(color as Iterable<number>);
    if (values.length < 3) {
      throw new Error('[wgsl-engine] WebGLRenderer clearColor needs at least 3 components.');
    }
    return [values[0], values[1], values[2], values[3] ?? 1];
  }
  return [color.r, color.g, color.b, color.a ?? 1];
}

function parseHexColor(value: string): [number, number, number, number] {
  const hex = value.trim().replace(/^#/, '');
  const expand = (part: string): number => parseInt(part.length === 1 ? part + part : part, 16) / 255;
  if (/^[0-9a-fA-F]{3}$/.test(hex) || /^[0-9a-fA-F]{4}$/.test(hex)) {
    return [expand(hex[0]), expand(hex[1]), expand(hex[2]), hex.length === 4 ? expand(hex[3]) : 1];
  }
  if (/^[0-9a-fA-F]{6}$/.test(hex) || /^[0-9a-fA-F]{8}$/.test(hex)) {
    return [expand(hex.slice(0, 2)), expand(hex.slice(2, 4)), expand(hex.slice(4, 6)), hex.length === 8 ? expand(hex.slice(6, 8)) : 1];
  }
  throw new Error(`[wgsl-engine] WebGLRenderer clearColor "${value}" is not a supported hex color.`);
}
