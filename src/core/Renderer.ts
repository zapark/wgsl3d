import type { Camera } from './camera/Camera';
import { Geometry } from './buffer/Geometry';
import { MipmapGenerator } from './gpu/MipmapGenerator';
import { GpuFrameTimer, TIMESTAMP_FRAME_START, TIMESTAMP_PASSES_END, TIMESTAMP_SCENE_END, TIMESTAMP_SHADOW_END, type GpuFrameTimings } from './gpu/GpuFrameTimer';
import { RenderTarget } from './gpu/RenderTarget';
import type { Texture } from './gpu/Texture';
import type { Engine } from './gpu/Engine';
import { assembleMaterialShader } from './material/assembleMaterial';
import type { MaterialDefinition } from './material/defineMaterial';
import type { BlendEquation, BlendFactor, BlendState, CullMode, FrontFace, Material } from './material/Material';
import { BoundingSphere } from './math/BoundingSphere';
import { OBB } from './math/OBB';
import { Frustum } from './math/Frustum';
import { Mat4 } from './math/Mat4';
import { Vec3 } from './math/Vec3';
import { PipelineCache } from './pipeline/PipelineCache';
import { RenderPass, type RenderPassContext } from './pass/RenderPass';
import { encodeScenePass, type ScenePassResources, type WebGPUMeshBuffers } from './pass/ScenePass';
import { encodeShadowPass, type ShadowPassResources } from './pass/ShadowPass';
import { PostProcessing } from './post/PostProcessing';
import type { PostProcessingOptions } from './post/PostProcessing';
import { AmbientLight, DirectionalLight, MAX_DIRECTIONAL_LIGHTS, MAX_POINT_LIGHTS, MAX_SPOT_LIGHTS, PointLight, SpotLight } from './scene/Light';
import { ClusterMesh } from './scene/ClusterMesh';
import {
  CLUSTER_CULL_WORKGROUP_SIZE,
  CLUSTER_CUT_STATS_WORDS,
  CLUSTER_DRAW_ARGS_BYTES,
  CLUSTER_RECORD_BYTES,
  decodeClusterCullingStats,
  packClusterRecords,
  type ClusterCullingStats,
} from './cluster/clusterCulling';
import { InstancedMesh } from './scene/InstancedMesh';
import { CULL_WORKGROUP_SIZE, FRUSTUM_PLANE_FLOATS, INSTANCE_FLOATS, type InstanceCullingStats } from './scene/instanceCulling';
import { collectDrawables, type DrawStats } from './scene/collectDrawables';
import type { Mesh } from './scene/Mesh';
import { Scene } from './scene/Scene';
import type { Skeleton } from './scene/Skeleton';
import { SkinnedMesh } from './scene/SkinnedMesh';
import { SHADOW_INSTANCED_SHADER_WGSL, SHADOW_SHADER_WGSL, SHADOW_SKINNED_SHADER_WGSL } from './shader/shadowShader';
import { INDIRECT_DRAW_ARGS_BYTES, INSTANCE_CULL_UNIFORM_BYTES, INSTANCE_CULL_UNIFORM_FLOATS, INSTANCE_CULL_WGSL } from './shader/instanceCullShader';
import { CLUSTER_CUT_UNIFORM_BYTES, CLUSTER_CUT_UNIFORM_FLOATS, CLUSTER_CUT_WGSL } from './shader/clusterCutShader';
import { FRAME_UNIFORM_LAYOUT, MATERIAL_UNIFORM_LAYOUT, OBJECT_UNIFORM_LAYOUT } from './shader/uniformLayout';
import type { NaniteRenderer } from './nanite/gpu/NaniteRenderer';

export type DrawCallback = (pass: GPURenderPassEncoder) => void;

export interface FrameInfo {
  /** Seconds since the render loop started. */
  time: number;
  /** Seconds since the previous frame. */
  delta: number;
}

export type FrameCallback = (frame: FrameInfo) => void;

/** Per-frame render counters (exposed as `renderer.stats`). */
export type RenderStats = DrawStats;

export type ColorSpace = 'display' | 'linear';

export interface RendererOptions {
  /**
   * Enables the HDR bloom + tonemap post-processing chain for `render()`.
   * Omit to draw scenes directly into the output surface.
   */
  postProcessing?: PostProcessingOptions;
  /** Enables per-mesh frustum culling against world bounding boxes (spheres for instanced meshes). Defaults to true. */
  frustumCulling?: boolean;
  /**
   * `'display'` (default) treats material, texture and light colors as
   * display-referred values and skips sRGB decode/encode. `'linear'` decodes
   * sRGB inputs, lights in linear space and encodes the output back to sRGB
   * (or defers encoding to the post-processing composite when active).
   */
  colorSpace?: ColorSpace;
  /**
   * Multisample anti-aliasing sample count for `render()`: `1` (default, off)
   * or `4`. Renders into an internal 4x color/depth target and resolves into
   * the canvas, render target, or post-processing scene target.
   */
  msaa?: 1 | 4;
  /**
   * Custom passes executed by `render()` after the scene (and after
   * post-processing) in order. Passes can also be added later with
   * `renderer.addPass()`.
   */
  passes?: RenderPass[];
  /**
   * Enables WebGPU timestamp-query frame timing (`gpuTimings`). Requires the
   * device to have the `timestamp-query` feature (pass `timestampQuery: true`
   * to `Engine` or `createFallbackRenderer({ timing: true })`). Defaults to false.
   */
  timing?: boolean;
}

// Frame uniform offsets/sizes are derived from the single-source layout in
// shader/uniformLayout.ts, which also generates the WGSL struct and GLSL uniforms.
const FRAME_OFFSETS = FRAME_UNIFORM_LAYOUT.offsets;
const FRAME_UNIFORM_FLOATS = FRAME_UNIFORM_LAYOUT.floats;
const FRAME_UNIFORM_SIZE = FRAME_UNIFORM_LAYOUT.bytes;
const AMBIENT_OFFSET = FRAME_OFFSETS.ambientColor;
const LIGHT_DIRECTIONS_OFFSET = FRAME_OFFSETS.lightDirections;
const LIGHT_COLORS_OFFSET = FRAME_OFFSETS.lightColors;
const SHADOW_VIEW_PROJECTION_OFFSET = FRAME_OFFSETS.shadowViewProjection;
const SHADOW_PARAMS_OFFSET = FRAME_OFFSETS.shadowParams;
const POINT_LIGHT_POSITIONS_OFFSET = FRAME_OFFSETS.pointLightPositions;
const POINT_LIGHT_COLORS_OFFSET = FRAME_OFFSETS.pointLightColors;
const SPOT_LIGHT_POSITIONS_OFFSET = FRAME_OFFSETS.spotLightPositions;
const SPOT_LIGHT_DIRECTIONS_OFFSET = FRAME_OFFSETS.spotLightDirections;
const SPOT_LIGHT_COLORS_OFFSET = FRAME_OFFSETS.spotLightColors;
const SPOT_LIGHT_PARAMS_OFFSET = FRAME_OFFSETS.spotLightParams;
const RENDER_PARAMS_OFFSET = FRAME_OFFSETS.renderParams;
const SPOT_SHADOW_VIEW_PROJECTION_OFFSET = FRAME_OFFSETS.spotShadowViewProjection;
const SPOT_SHADOW_PARAMS_OFFSET = FRAME_OFFSETS.spotShadowParams;
const POINT_SHADOW_PARAMS_OFFSET = FRAME_OFFSETS.pointShadowParams;
const SHADOW_RENDER_PARAMS_OFFSET = FRAME_OFFSETS.shadowRenderParams;
const POINT_SHADOW_RANGE_OFFSET = FRAME_OFFSETS.pointShadowRange;
const FOG_COLOR_OFFSET = FRAME_OFFSETS.fogColor;
const FOG_PARAMS_OFFSET = FRAME_OFFSETS.fogParams;
const CAMERA_POSITION_OFFSET = FRAME_OFFSETS.cameraPosition;
const TIME_OFFSET = FRAME_OFFSETS.time;
const VIEW_PROJECTION_OFFSET = FRAME_OFFSETS.viewProjection;

// Shadow pass uniform slots: 0 = directional, 1 = spot, 2..7 = six point-light cube faces.
const SHADOW_MATRIX_SLOTS = 8;
const DIRECTIONAL_SHADOW_SLOT = 0;
const SPOT_SHADOW_SLOT = 1;
const POINT_SHADOW_SLOT_BASE = 2;

// Point-light cube face order: +X, -X, +Y, -Y, +Z, -Z (layers 0..5 of the
// depth array texture). The sampling code in assembleMaterial.ts derives uv
// from the same face bases.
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

// group 1: material uniform size comes from MATERIAL_UNIFORM_LAYOUT
const MATERIAL_UNIFORM_SIZE = MATERIAL_UNIFORM_LAYOUT.bytes;
// group 2: model mat4 + normalMatrix mat4 (offsets from OBJECT_UNIFORM_LAYOUT)
const OBJECT_UNIFORM_FLOATS = OBJECT_UNIFORM_LAYOUT.floats;
const OBJECT_UNIFORM_SIZE = OBJECT_UNIFORM_LAYOUT.bytes;
// group 3: jointMatrices array<mat4x4<f32>, 128>
const SKIN_UNIFORM_SIZE = 128 * 16 * 4;

// Stencil support requires a depth attachment with a stencil aspect; materials
// without custom stencil state leave the stencil test inert.
const DEPTH_FORMAT: GPUTextureFormat = 'depth24plus-stencil8';
const SHADOW_DEPTH_FORMAT: GPUTextureFormat = 'depth32float';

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

interface UniformResources {
  uniformBuffer: GPUBuffer;
  bindGroup: GPUBindGroup;
}

interface GpuCullResources {
  uniformBuffer: GPUBuffer;
  visibleBuffer: GPUBuffer;
  indirectBuffer: GPUBuffer;
  bindGroup: GPUBindGroup;
  lastFrame: number;
  lastTotal: number | null;
}

interface GpuClusterCullResources {
  uniformBuffer: GPUBuffer;
  clusterBuffer: GPUBuffer;
  indirectBuffer: GPUBuffer;
  statsBuffer: GPUBuffer;
  bindGroup: GPUBindGroup;
  lastFrame: number;
  lastClusterCount: number | null;
  lastLevels: number;
}

interface MaterialResources {
  uniformBuffer: GPUBuffer;
  bindGroup: GPUBindGroup;
  boundMap: Texture | null;
  boundNormalMap: Texture | null;
  boundMetallicRoughnessMap: Texture | null;
  boundEmissiveMap: Texture | null;
  boundOcclusionMap: Texture | null;
}

interface MsaaTargets {
  colorTexture: GPUTexture;
  colorView: GPUTextureView;
  depthTexture: GPUTexture;
  depthView: GPUTextureView;
  width: number;
  height: number;
  format: GPUTextureFormat;
  sampleCount: number;
}

interface MaterialPipelineEntry {
  shaderModules: Map<string, GPUShaderModule>;
  pipelines: Map<string, GPURenderPipeline>;
}

const GPU_BLEND_FACTORS: Record<BlendFactor, GPUBlendFactor> = {
  zero: 'zero',
  one: 'one',
  'src-color': 'src',
  'one-minus-src-color': 'one-minus-src',
  'src-alpha': 'src-alpha',
  'one-minus-src-alpha': 'one-minus-src-alpha',
  'dst-color': 'dst',
  'one-minus-dst-color': 'one-minus-dst',
  'dst-alpha': 'dst-alpha',
  'one-minus-dst-alpha': 'one-minus-dst-alpha',
  'src-alpha-saturated': 'src-alpha-saturated',
};

const GPU_BLEND_OPERATIONS: Record<BlendEquation, GPUBlendOperation> = {
  add: 'add',
  subtract: 'subtract',
  'reverse-subtract': 'reverse-subtract',
  min: 'min',
  max: 'max',
};

function toGPUBlendState(state: BlendState): GPUBlendState {
  return {
    color: {
      srcFactor: GPU_BLEND_FACTORS[state.srcColor],
      dstFactor: GPU_BLEND_FACTORS[state.dstColor],
      operation: GPU_BLEND_OPERATIONS[state.equationColor],
    },
    alpha: {
      srcFactor: GPU_BLEND_FACTORS[state.srcAlpha],
      dstFactor: GPU_BLEND_FACTORS[state.dstAlpha],
      operation: GPU_BLEND_OPERATIONS[state.equationAlpha],
    },
  };
}

/**
 * Owns frame encoding: clears color + depth, runs draw calls, submits the
 * command buffer. Pipelines are material-driven and cached in `pipelines`.
 */
export class Renderer {
  readonly pipelines: PipelineCache;
  /** Post-processing chain when `RendererOptions.postProcessing` was provided; otherwise null. */
  readonly postProcessing: PostProcessing | null;
  /** Enables frustum culling; can be toggled at runtime. Defaults to true. */
  frustumCulling: boolean;
  /** Color workflow; can be switched at runtime. Defaults to `'display'`. */
  colorSpace: ColorSpace;
  /** Multisample sample count used by `render()` (1 or 4). */
  readonly msaa: 1 | 4;
  /** Per-frame culling counters from the last `render()` call. */
  readonly stats: DrawStats = {
    drawn: 0,
    culled: 0,
    shadowDrawn: 0,
    shadowCulled: 0,
    transformsUpdated: 0,
    transformsSkipped: 0,
  };

  /** The WebGPU device owned by the engine. */
  get device(): GPUDevice {
    return this.engine.device;
  }

  /** True when GPU timestamp frame timing is active on this renderer. */
  get supportsGpuTiming(): boolean {
    return this.frameTimer !== null;
  }

  /** Latest completed GPU frame timings, or null when timing is disabled or not yet resolved. */
  get gpuTimings(): GpuFrameTimings | null {
    return this.frameTimer?.timings ?? null;
  }

  private readonly engine: Engine;
  private readonly frustum = new Frustum();
  private readonly cullingSphere = new BoundingSphere();
  private readonly cullingOBB = new OBB();
  private readonly frameBindGroupLayout: GPUBindGroupLayout;
  private readonly shadowFrameBindGroupLayout: GPUBindGroupLayout;
  private readonly materialBindGroupLayout: GPUBindGroupLayout;
  private readonly objectBindGroupLayout: GPUBindGroupLayout;
  private readonly skinBindGroupLayout: GPUBindGroupLayout;
  private readonly pipelineLayout: GPUPipelineLayout;
  private readonly skinnedPipelineLayout: GPUPipelineLayout;
  private readonly shadowPipelineLayout: GPUPipelineLayout;
  private readonly shadowInstancedPipelineLayout: GPUPipelineLayout;
  private readonly shadowSkinnedPipelineLayout: GPUPipelineLayout;
  private readonly frameUniformBuffer: GPUBuffer;
  private readonly frameUniformData = new Float32Array(FRAME_UNIFORM_FLOATS);
  private frameBindGroup!: GPUBindGroup;
  private readonly shadowMatrixBuffers: GPUBuffer[] = [];
  private readonly shadowMatrixBindGroups: GPUBindGroup[] = [];
  private readonly shadowSampler: GPUSampler;
  private shadowTexture: GPUTexture | null = null;
  private shadowTextureView: GPUTextureView | null = null;
  private shadowMapSize = 0;
  private spotShadowTexture: GPUTexture | null = null;
  private spotShadowTextureView: GPUTextureView | null = null;
  private spotShadowMapSize = 0;
  private pointShadowTexture: GPUTexture | null = null;
  private pointShadowTextureView: GPUTextureView | null = null;
  private pointShadowFaceViews: GPUTextureView[] = [];
  private pointShadowMapSize = 0;
  private readonly shadowShaderModules = new Map<string, GPUShaderModule>();
  private readonly shadowPipelines = new Map<string, GPURenderPipeline>();
  private readonly shadowViewMatrix = new Mat4();
  private readonly shadowProjectionMatrix = new Mat4();
  private readonly shadowViewProjectionMatrix = new Mat4();
  private readonly shadowFrustum = new Frustum();
  private readonly shadowEye = new Vec3();
  private readonly shadowTarget = new Vec3(0, 0, 0);
  private readonly shadowUp = new Vec3(0, 1, 0);
  private readonly spotViewMatrix = new Mat4();
  private readonly spotProjectionMatrix = new Mat4();
  private readonly spotViewProjectionMatrix = new Mat4();
  private readonly spotFrustum = new Frustum();
  private readonly spotEye = new Vec3();
  private readonly spotTarget = new Vec3(0, 0, 0);
  private readonly spotUp = new Vec3(0, 1, 0);
  private readonly pointUp = new Vec3(0, 1, 0);
  private readonly pointProjectionMatrix = new Mat4();
  private readonly pointViewMatrix = new Mat4();
  private readonly pointEye = new Vec3();
  private readonly pointTarget = new Vec3(0, 0, 0);
  private readonly pointFaceViewProjections: Mat4[] = Array.from({ length: 6 }, () => new Mat4());
  private readonly pointFaceFrusta: Frustum[] = Array.from({ length: 6 }, () => new Frustum());
  private pointNear = 0.05;
  private pointFar = 14;
  private readonly materialPipelines = new Map<MaterialDefinition, MaterialPipelineEntry>();
  private readonly materialResources = new WeakMap<Material, MaterialResources>();
  private readonly objectResources = new WeakMap<Mesh, UniformResources>();
  private skinResources = new WeakMap<Skeleton, UniformResources>();
  private readonly ownedUniformBuffers = new Set<GPUBuffer>();
  private readonly mipmapsGenerated = new WeakSet<GPUTexture>();
  private mipmapGenerator: MipmapGenerator | null = null;
  private readonly defaultBaseColorView: GPUTextureView;
  private readonly defaultNormalView: GPUTextureView;
  private readonly defaultSampler: GPUSampler;
  private readonly ownedTextures: GPUTexture[] = [];
  private readonly normalMatrix = new Mat4();
  private readonly objectUniformData = new Float32Array(OBJECT_UNIFORM_FLOATS);
  private readonly passList: RenderPass[] = [];
  private frameTimer: GpuFrameTimer | null = null;
  private cullPipeline: GPUComputePipeline | null = null;
  private readonly gpuCullResources = new WeakMap<InstancedMesh, GpuCullResources>();
  private readonly culledThisFrame = new Set<InstancedMesh>();
  private readonly ownedCullBuffers = new Set<GPUBuffer>();
  private readonly cullPlanes = new Float32Array(FRUSTUM_PLANE_FLOATS);
  private readonly cullUniformData = new Float32Array(INSTANCE_CULL_UNIFORM_FLOATS);
  private readonly cullUniformUints = new Uint32Array(this.cullUniformData.buffer);
  private readonly cullIndirectArgs = new Uint32Array(5);
  private clusterCutPipeline: GPUComputePipeline | null = null;
  private readonly clusterCullResources = new WeakMap<ClusterMesh, GpuClusterCullResources>();
  private readonly clusterCulledThisFrame = new Set<ClusterMesh>();
  private readonly ownedClusterCullBuffers = new Set<GPUBuffer>();
  private readonly clusterCullPlanes = new Float32Array(FRUSTUM_PLANE_FLOATS);
  private readonly clusterCullUniformData = new Float32Array(CLUSTER_CUT_UNIFORM_FLOATS);
  private readonly clusterCullUniformUints = new Uint32Array(this.clusterCullUniformData.buffer);
  private readonly clusterInverseWorld = new Mat4();
  private readonly clusterStatsZero = new Uint32Array(CLUSTER_CUT_STATS_WORDS);
  private nanite: NaniteRenderer | null = null;
  private frameId = 0;
  private readonly scenePassResources: ScenePassResources = {
    getMaterialPipeline: (material, colorFormat, instanced, sampleCount, skinned) =>
      this.getMaterialPipeline(material, colorFormat, instanced, sampleCount, skinned),
    getMaterialResources: (material) => this.getMaterialResources(material),
    getObjectResources: (mesh) => this.getObjectResources(mesh),
    getSkinResources: (skeleton) => this.getSkinResources(skeleton),
    getWebGPUBuffers: (mesh) => this.getWebGPUBuffers(mesh),
    getSkinBuffer: (mesh) => this.getSkinBuffer(mesh),
    normalMatrix: this.normalMatrix,
    objectUniformData: this.objectUniformData,
  };
  private readonly shadowPassResources: ShadowPassResources = {
    getShadowPipeline: (instanced, skinned, cullMode, frontFace) =>
      this.getShadowPipeline(instanced, skinned, cullMode, frontFace),
    getObjectResources: (mesh) => this.getObjectResources(mesh),
    getSkinResources: (skeleton) => this.getSkinResources(skeleton),
    getWebGPUBuffers: (mesh) => this.getWebGPUBuffers(mesh),
    getSkinBuffer: (mesh) => this.getSkinBuffer(mesh),
    normalMatrix: this.normalMatrix,
    objectUniformData: this.objectUniformData,
  };
  private readonly startTime = performance.now();

  private warnedLightOverflow = false;
  private warnedPointLightOverflow = false;
  private warnedSpotLightOverflow = false;
  private warnedShadowOverflow = false;
  private warnedSpotShadowOverflow = false;
  private warnedPointShadowOverflow = false;
  private depthTexture: GPUTexture | null = null;
  private depthTextureView: GPUTextureView | null = null;
  private depthWidth = 0;
  private depthHeight = 0;
  private msaaTargets: MsaaTargets | null = null;

  constructor(engine: Engine, options: RendererOptions = {}) {
    this.engine = engine;
    this.pipelines = new PipelineCache(engine.device);
    this.frustumCulling = options.frustumCulling ?? true;
    this.colorSpace = options.colorSpace ?? 'display';
    if (this.colorSpace !== 'display' && this.colorSpace !== 'linear') {
      throw new Error(`[wgsl-engine] Renderer colorSpace must be "display" or "linear", got "${String(this.colorSpace)}".`);
    }
    const msaa = options.msaa ?? 1;
    if (msaa !== 1 && msaa !== 4) {
      throw new Error(`[wgsl-engine] Renderer msaa must be 1 or 4, got ${String(msaa)}.`);
    }
    this.msaa = msaa;

    const { device } = engine;
    this.frameBindGroupLayout = device.createBindGroupLayout({
      label: 'wgsl-engine:frame-layout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'depth', viewDimension: '2d' },
        },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
        {
          binding: 3,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'depth', viewDimension: '2d' },
        },
        {
          binding: 4,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'depth', viewDimension: '2d-array' },
        },
      ],
    });
    // The shadow pass must not bind the shadow maps as sampled textures while
    // also rendering into them, so it gets a small layout with only one
    // 64-byte uniform (the view-projection of the light/face being rendered).
    this.shadowFrameBindGroupLayout = device.createBindGroupLayout({
      label: 'wgsl-engine:shadow-frame-layout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    this.materialBindGroupLayout = device.createBindGroupLayout({
      label: 'wgsl-engine:material-layout',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
      ],
    });
    this.objectBindGroupLayout = device.createBindGroupLayout({
      label: 'wgsl-engine:object-layout',
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }],
    });
    this.skinBindGroupLayout = device.createBindGroupLayout({
      label: 'wgsl-engine:skin-layout',
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }],
    });
    this.pipelineLayout = device.createPipelineLayout({
      label: 'wgsl-engine:pipeline-layout',
      bindGroupLayouts: [this.frameBindGroupLayout, this.materialBindGroupLayout, this.objectBindGroupLayout],
    });
    this.skinnedPipelineLayout = device.createPipelineLayout({
      label: 'wgsl-engine:skinned-pipeline-layout',
      bindGroupLayouts: [
        this.frameBindGroupLayout,
        this.materialBindGroupLayout,
        this.objectBindGroupLayout,
        this.skinBindGroupLayout,
      ],
    });
    this.shadowPipelineLayout = device.createPipelineLayout({
      label: 'wgsl-engine:shadow-pipeline-layout',
      bindGroupLayouts: [this.shadowFrameBindGroupLayout, this.objectBindGroupLayout],
    });
    this.shadowInstancedPipelineLayout = device.createPipelineLayout({
      label: 'wgsl-engine:shadow-instanced-pipeline-layout',
      bindGroupLayouts: [this.shadowFrameBindGroupLayout],
    });
    this.shadowSkinnedPipelineLayout = device.createPipelineLayout({
      label: 'wgsl-engine:shadow-skinned-pipeline-layout',
      bindGroupLayouts: [this.shadowFrameBindGroupLayout, this.skinBindGroupLayout],
    });

    this.frameUniformBuffer = device.createBuffer({
      label: 'wgsl-engine:frame-uniforms',
      size: FRAME_UNIFORM_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    for (let slot = 0; slot < SHADOW_MATRIX_SLOTS; slot++) {
      const buffer = device.createBuffer({
        label: 'wgsl-engine:shadow-uniforms',
        size: 64,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.shadowMatrixBuffers.push(buffer);
      this.shadowMatrixBindGroups.push(
        device.createBindGroup({
          label: 'wgsl-engine:shadow-frame-bind-group',
          layout: this.shadowFrameBindGroupLayout,
          entries: [{ binding: 0, resource: { buffer } }],
        }),
      );
    }

    this.defaultSampler = device.createSampler({
      label: 'wgsl-engine:default-sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
    });
    this.shadowSampler = device.createSampler({
      label: 'wgsl-engine:shadow-sampler',
      compare: 'less-equal',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    this.ensureDirectionalShadowMap(1);
    this.ensureSpotShadowMap(1);
    this.ensurePointShadowMap(1);
    this.defaultBaseColorView = this.createSolidTexture([255, 255, 255, 255], 'wgsl-engine:white');
    this.defaultNormalView = this.createSolidTexture([128, 128, 255, 255], 'wgsl-engine:flat-normal');
    this.postProcessing = options.postProcessing
      ? new PostProcessing(engine.device, this.pipelines, options.postProcessing)
      : null;
    if (options.timing) {
      if (device.features?.has('timestamp-query')) {
        this.frameTimer = new GpuFrameTimer(device);
      } else {
        console.warn(
          '[wgsl-engine] Renderer timing requested, but the device does not have the "timestamp-query" feature enabled; pass timestampQuery: true to Engine or time frames on the CPU.',
        );
      }
    }
    for (const pass of options.passes ?? []) this.addPass(pass);
  }

  /** Custom passes executed after the scene (and post-processing), in registration order. */
  get passes(): readonly RenderPass[] {
    return this.passList;
  }

  /** Appends a custom pass to the end of the pass list; returns this renderer for chaining. */
  addPass(pass: RenderPass): this {
    if (!this.passList.includes(pass)) this.passList.push(pass);
    return this;
  }

  /** Removes a registered custom pass (without destroying it); returns true when it was present. */
  removePass(pass: RenderPass): boolean {
    const index = this.passList.indexOf(pass);
    if (index === -1) return false;
    this.passList.splice(index, 1);
    return true;
  }

  /**
   * Clears the canvas (or `target`) to the engine clear color, runs `draw`,
   * then submits the frame. Custom `RenderPass` instances are not run here;
   * use `render()` for scene frames with passes.
   */
  renderFrame(draw: DrawCallback, target: RenderTarget | null = null): void {
    const { device } = this.engine;
    const colorView = target ? target.view : this.engine.getCurrentTextureView();
    const encoder = device.createCommandEncoder({ label: 'wgsl-engine:frame' });
    const pass = encoder.beginRenderPass({
      label: 'wgsl-engine:frame-pass',
      colorAttachments: [
        {
          view: colorView,
          clearValue: this.engine.getClearColor(),
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    draw(pass);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  /**
   * Reads back an 8-bit `RenderTarget` into tightly packed RGBA8 pixels with a
   * top-left origin (PNG/image order). Handles the 256-byte row alignment of
   * `copyTextureToBuffer` and swaps BGRA channels for `bgra8unorm` targets.
   */
  async readRenderTarget(target: RenderTarget): Promise<Uint8Array> {
    const { device } = this.engine;
    const format = target.texture.format;
    const swapChannels = format === 'bgra8unorm' || format === 'bgra8unorm-srgb';
    if (!swapChannels && format !== 'rgba8unorm' && format !== 'rgba8unorm-srgb') {
      throw new Error(
        `[wgsl-engine] readRenderTarget requires an 8-bit unorm color format (rgba8unorm or bgra8unorm), got "${format}".`,
      );
    }
    const width = target.width;
    const height = target.height;
    const tightRow = width * 4;
    const bytesPerRow = Math.ceil(tightRow / 256) * 256;
    const buffer = device.createBuffer({
      label: 'wgsl-engine:readback',
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    let mapped = false;
    try {
      const encoder = device.createCommandEncoder({ label: 'wgsl-engine:readback' });
      encoder.copyTextureToBuffer(
        { texture: target.texture },
        { buffer, bytesPerRow, rowsPerImage: height },
        { width, height },
      );
      device.queue.submit([encoder.finish()]);
      await buffer.mapAsync(GPUMapMode.READ);
      mapped = true;
      const source = new Uint8Array(buffer.getMappedRange());
      const data = new Uint8Array(tightRow * height);
      for (let y = 0; y < height; y++) {
        const rowStart = y * bytesPerRow;
        if (!swapChannels) {
          data.set(source.subarray(rowStart, rowStart + tightRow), y * tightRow);
          continue;
        }
        for (let x = 0; x < width; x++) {
          const src = rowStart + x * 4;
          const dst = y * tightRow + x * 4;
          data[dst] = source[src + 2];
          data[dst + 1] = source[src + 1];
          data[dst + 2] = source[src];
          data[dst + 3] = source[src + 3];
        }
      }
      return data;
    } finally {
      if (mapped) buffer.unmap();
      buffer.destroy();
    }
  }

  /**
   * Renders a scene with the current camera: writes frame/material/object
   * uniforms, clears color + depth, and draws every mesh with its material
   * pipeline, depth testing and back-face culling enabled. Renders into the
   * canvas swapchain by default, or into `target` when given. When
   * post-processing is configured and enabled, the scene is rendered into an
   * HDR target first and then composited (bloom + tonemap) into the output.
   */
  render(scene: Scene, camera: Camera, target: RenderTarget | null = null): void {
    const timer = this.frameTimer;
    const timingSlot = timer ? timer.begin() : null;
    try {
      const post = this.postProcessing;
      if (post && post.enabled) {
        let outputView: GPUTextureView;
        let outputFormat: GPUTextureFormat;
        let width: number;
        let height: number;
        if (target) {
          outputView = target.view;
          outputFormat = target.format;
          width = target.width;
          height = target.height;
        } else {
          outputView = this.engine.getCurrentTextureView();
          outputFormat = this.engine.format;
          width = this.engine.canvas?.width ?? 0;
          height = this.engine.canvas?.height ?? 0;
        }
        post.prepare(width, height, outputFormat);
        const sceneTarget = post.sceneTarget;
        if (this.msaa > 1) {
          const msaa = this.ensureMsaaTargets(sceneTarget.width, sceneTarget.height, sceneTarget.format);
          this.renderScene(scene, camera, msaa.colorView, msaa.depthView, sceneTarget.format, this.msaa, sceneTarget.view, sceneTarget.height, timingSlot);
        } else {
          this.renderScene(scene, camera, sceneTarget.view, sceneTarget.depthTextureView, sceneTarget.format, 1, null, sceneTarget.height, timingSlot);
        }
        post.render(outputView, outputFormat);
        this.runPasses(scene, camera, outputView, outputFormat, width, height, timingSlot);
      } else if (target) {
        if (this.msaa > 1) {
          const msaa = this.ensureMsaaTargets(target.width, target.height, target.format);
          this.renderScene(scene, camera, msaa.colorView, msaa.depthView, target.format, this.msaa, target.view, target.height, timingSlot);
        } else {
          this.renderScene(scene, camera, target.view, target.depthTextureView, target.format, 1, null, target.height, timingSlot);
        }
        this.runPasses(scene, camera, target.view, target.format, target.width, target.height, timingSlot);
      } else {
        const width = this.engine.canvas?.width ?? 0;
        const height = this.engine.canvas?.height ?? 0;
        const colorView = this.engine.getCurrentTextureView();
        if (this.msaa > 1) {
          const msaa = this.ensureMsaaTargets(width, height, this.engine.format);
          this.renderScene(scene, camera, msaa.colorView, msaa.depthView, this.engine.format, this.msaa, colorView, height, timingSlot);
        } else {
          const depthView = this.ensureDepthView(width, height);
          this.renderScene(scene, camera, colorView, depthView, this.engine.format, 1, null, height, timingSlot);
        }
        this.runPasses(scene, camera, colorView, this.engine.format, width, height, timingSlot);
      }
    } catch (error) {
      if (timer && timingSlot !== null) timer.abort(timingSlot);
      throw error;
    }
    if (timer && timingSlot !== null) timer.finish(timingSlot);
  }

  /**
   * Runs enabled custom `RenderPass` instances in one command encoder against
   * the final output color view; no encoder is created when the list is empty
   * or every pass is disabled.
   */
  private runPasses(
    scene: Scene,
    camera: Camera,
    colorView: GPUTextureView,
    colorFormat: GPUTextureFormat,
    width: number,
    height: number,
    timingSlot: number | null,
  ): void {
    if (this.passList.length === 0) return;
    const active = this.passList.filter((pass) => pass.enabled);
    if (active.length === 0) return;
    const { device } = this.engine;
    const encoder = device.createCommandEncoder({ label: 'wgsl-engine:passes' });
    const context: RenderPassContext = {
      device,
      encoder,
      scene,
      camera,
      viewProjection: camera.updateViewProjection(),
      colorView,
      colorFormat,
      width,
      height,
    };
    for (const pass of active) pass.encode(context);
    if (timingSlot !== null) this.frameTimer?.mark(timingSlot, encoder, TIMESTAMP_PASSES_END);
    device.queue.submit([encoder.finish()]);
  }

  private renderScene(
    scene: Scene,
    camera: Camera,
    colorView: GPUTextureView,
    depthView: GPUTextureView,
    colorFormat: GPUTextureFormat,
    sampleCount: 1 | 4,
    resolveTarget: GPUTextureView | null,
    viewportHeight: number,
    timingSlot: number | null,
  ): void {
    const { device } = this.engine;
    this.frameId++;
    const viewProjection = camera.updateViewProjection();
    const frustum = this.frustumCulling ? this.frustum.setFromViewProjection(viewProjection) : null;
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
    this.writeFrameUniforms(scene, camera, shadow, viewProjection);

    // GPU-driven Nanite culling/cut runs in its own compute submit before the
    // shadow and main passes consume the indirect draw lists.
    if (this.nanite) {
      const fov = (camera as { fov?: number }).fov;
      this.nanite.prepareFrame({
        cameraPosition: camera.position,
        fov: typeof fov === 'number' && Number.isFinite(fov) ? fov : 60,
        viewProjection,
        viewportHeight,
        shadowViewProjection: shadow?.directional ? this.shadowViewProjectionMatrix : null,
      });
    }

    // Per-instance culling runs in its own compute submit so the compacted
    // instance buffer and indirect draw args are visible to the shadow/main passes.
    const instanceCullFrameStart = this.encodeInstanceCulling(drawOrder, frustum, timingSlot);
    // GPU-driven cluster cuts likewise run in their own compute submit before
    // the shadow/main passes consume the per-cluster indirect args.
    const clusterCutFrameStart = this.encodeClusterCuts(
      drawOrder,
      frustum,
      camera,
      viewportHeight,
      instanceCullFrameStart ? null : timingSlot,
    );
    const frameStartWritten = instanceCullFrameStart || clusterCutFrameStart;

    // Shadow maps are written in one submit and read in the next; WebGPU
    // forbids combining those in the same synchronization scope.
    if (shadow) {
      this.uploadShadowMatrices(shadow);
      const shadowEncoder = device.createCommandEncoder({ label: 'wgsl-engine:shadow' });
      if (!frameStartWritten && timingSlot !== null) this.frameTimer?.mark(timingSlot, shadowEncoder, TIMESTAMP_FRAME_START);
      this.encodeShadowPass(shadowEncoder, shadowCasters, shadow);
      if (timingSlot !== null) this.frameTimer?.mark(timingSlot, shadowEncoder, TIMESTAMP_SHADOW_END);
      device.queue.submit([shadowEncoder.finish()]);
    }
    const encoder = device.createCommandEncoder({ label: 'wgsl-engine:frame' });
    if (!frameStartWritten && !shadow && timingSlot !== null) {
      this.frameTimer?.mark(timingSlot, encoder, TIMESTAMP_FRAME_START);
    }
    encodeScenePass({
      device,
      encoder,
      colorView,
      resolveTarget,
      depthView,
      colorFormat,
      clearValue: this.engine.getClearColor(),
      sampleCount,
      frameBindGroup: this.frameBindGroup,
      drawOrder,
      resources: this.scenePassResources,
      afterDraw: this.nanite
        ? (pass) => this.nanite?.encodeMain(pass, this.frameBindGroup, colorFormat, sampleCount)
        : undefined,
    });
    if (timingSlot !== null) this.frameTimer?.mark(timingSlot, encoder, TIMESTAMP_SCENE_END);
    device.queue.submit([encoder.finish()]);
  }

  /**
   * Dispatches the compute culling pass for every active `InstancedMesh` with
   * `gpuCulling` enabled. Writes the compacted visible instance records plus
   * the indirect draw argument block used by the main pass. Returns true when
   * the frame-start timestamp was written into the culling encoder.
   */
  private encodeInstanceCulling(drawOrder: readonly Mesh[], frustum: Frustum | null, timingSlot: number | null): boolean {
    this.culledThisFrame.clear();
    if (!frustum) return false;
    const candidates: InstancedMesh[] = [];
    for (const mesh of drawOrder) {
      if (!(mesh instanceof InstancedMesh)) continue;
      if (mesh.gpuCulling && mesh.count > 0 && mesh.instanceBuffer) candidates.push(mesh);
    }
    if (candidates.length === 0) return false;

    const { device } = this.engine;
    const pipeline = this.ensureCullPipeline();
    frustum.copyPlanesTo(this.cullPlanes);
    this.cullUniformData.set(this.cullPlanes, 0);
    const floats = this.cullUniformData;
    const uints = this.cullUniformUints;
    const indices = this.cullIndirectArgs;

    const encoder = device.createCommandEncoder({ label: 'wgsl-engine:instance-cull' });
    let frameStartWritten = false;
    if (timingSlot !== null) {
      this.frameTimer?.mark(timingSlot, encoder, TIMESTAMP_FRAME_START);
      frameStartWritten = true;
    }
    const pass = encoder.beginComputePass({ label: 'wgsl-engine:instance-cull-pass' });
    pass.setPipeline(pipeline);
    for (const mesh of candidates) {
      const resources = this.ensureCullResources(mesh);
      mesh.uploadIfDirty(device.queue);
      const sphere = mesh.geometry.computeBoundingSphere();
      floats[24] = sphere.center.x;
      floats[25] = sphere.center.y;
      floats[26] = sphere.center.z;
      floats[27] = sphere.radius;
      uints[28] = mesh.count;
      uints[29] = mesh.capacity;
      uints[30] = 0;
      uints[31] = 0;
      device.queue.writeBuffer(resources.uniformBuffer, 0, floats);
      indices[0] = mesh.geometry.indexCount;
      indices[1] = 0;
      indices[2] = 0;
      indices[3] = 0;
      indices[4] = 0;
      device.queue.writeBuffer(resources.indirectBuffer, 0, indices);
      pass.setBindGroup(0, resources.bindGroup);
      const workgroups = Math.ceil(mesh.count / CULL_WORKGROUP_SIZE);
      const groupsX = Math.min(workgroups, 65535);
      const groupsY = Math.ceil(workgroups / 65535);
      pass.dispatchWorkgroups(groupsX, groupsY, 1);
      resources.lastFrame = this.frameId;
      resources.lastTotal = mesh.count;
      this.culledThisFrame.add(mesh);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
    return frameStartWritten;
  }

  /**
   * Dispatches the compute cluster-cut pass for every visible `ClusterMesh`
   * with `gpuDriven` enabled. Writes one indexed indirect draw argument block
   * per cluster record (zeroed for rejected clusters) plus cut statistics.
   * Runs even when frustum culling is off: the LOD cut is still required.
   * Returns true when the frame-start timestamp was written into this encoder.
   */
  private encodeClusterCuts(
    drawOrder: readonly Mesh[],
    frustum: Frustum | null,
    camera: Camera,
    viewportHeight: number,
    timingSlot: number | null,
  ): boolean {
    this.clusterCulledThisFrame.clear();
    const candidates: ClusterMesh[] = [];
    for (const mesh of drawOrder) {
      if (mesh instanceof ClusterMesh && mesh.gpuDriven) candidates.push(mesh);
    }
    if (candidates.length === 0) return false;
    for (const mesh of candidates) {
      const threshold = mesh.errorThreshold;
      if (!Number.isFinite(threshold) || threshold < 0) {
        throw new RangeError(
          `[wgsl-engine] ClusterMesh errorThreshold must be a finite number >= 0, got ${threshold}.`,
        );
      }
    }
    const projection = camera.getProjectionMatrix().elements;
    const projectionScale = 0.5 * viewportHeight * projection[5];
    if (!Number.isFinite(projectionScale) || projectionScale <= 0) return false;

    const { device } = this.engine;
    const pipeline = this.ensureClusterCutPipeline();
    if (frustum) frustum.copyPlanesTo(this.clusterCullPlanes);
    const floats = this.clusterCullUniformData;
    const uints = this.clusterCullUniformUints;
    const encoder = device.createCommandEncoder({ label: 'wgsl-engine:cluster-cut' });
    let frameStartWritten = false;
    if (timingSlot !== null) {
      this.frameTimer?.mark(timingSlot, encoder, TIMESTAMP_FRAME_START);
      frameStartWritten = true;
    }
    const pass = encoder.beginComputePass({ label: 'wgsl-engine:cluster-cut-pass' });
    pass.setPipeline(pipeline);
    const cam = camera.position;
    for (const mesh of candidates) {
      const resources = this.ensureClusterCullResources(mesh);
      floats.fill(0);
      if (frustum) floats.set(this.clusterCullPlanes, 0);
      const world = mesh.worldMatrix.elements;
      floats.set(world, 24);
      this.clusterInverseWorld.copy(mesh.worldMatrix).invert();
      const inverse = this.clusterInverseWorld.elements;
      floats[40] = inverse[0] * cam.x + inverse[4] * cam.y + inverse[8] * cam.z + inverse[12];
      floats[41] = inverse[1] * cam.x + inverse[5] * cam.y + inverse[9] * cam.z + inverse[13];
      floats[42] = inverse[2] * cam.x + inverse[6] * cam.y + inverse[10] * cam.z + inverse[14];
      floats[43] = projectionScale;
      floats[44] = mesh.errorThreshold;
      const scaleX = Math.hypot(world[0], world[1], world[2]);
      const scaleY = Math.hypot(world[4], world[5], world[6]);
      const scaleZ = Math.hypot(world[8], world[9], world[10]);
      floats[45] = Math.max(scaleX, scaleY, scaleZ);
      uints[48] = mesh.dag.clusters.length;
      uints[49] = frustum ? 1 : 0;
      device.queue.writeBuffer(resources.uniformBuffer, 0, floats);
      device.queue.writeBuffer(resources.statsBuffer, 0, this.clusterStatsZero);
      pass.setBindGroup(0, resources.bindGroup);
      const workgroups = Math.ceil(mesh.dag.clusters.length / CLUSTER_CULL_WORKGROUP_SIZE);
      const groupsX = Math.min(workgroups, 65535);
      const groupsY = Math.ceil(workgroups / 65535);
      pass.dispatchWorkgroups(groupsX, groupsY, 1);
      resources.lastFrame = this.frameId;
      resources.lastClusterCount = mesh.dag.clusters.length;
      resources.lastLevels = mesh.dag.levels;
      this.clusterCulledThisFrame.add(mesh);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
    return frameStartWritten;
  }

  private ensureCullPipeline(): GPUComputePipeline {
    if (this.cullPipeline) return this.cullPipeline;
    const device = this.engine.device;
    const module = device.createShaderModule({ label: 'wgsl-engine:instance-cull', code: INSTANCE_CULL_WGSL });
    this.cullPipeline = device.createComputePipeline({
      label: 'wgsl-engine:instance-cull',
      layout: 'auto',
      compute: { module, entryPoint: 'main' },
    });
    return this.cullPipeline;
  }

  private ensureCullResources(mesh: InstancedMesh): GpuCullResources {
    const cached = this.gpuCullResources.get(mesh);
    if (cached) return cached;
    const instanceBuffer = mesh.instanceBuffer;
    if (!instanceBuffer) {
      throw new Error(
        '[wgsl-engine] InstancedMesh has no WebGPU instance buffer (created with device = null); use WebGLRenderer or createFallbackRenderer for device-neutral resources.',
      );
    }
    const device = this.engine.device;
    const bytes = mesh.capacity * INSTANCE_FLOATS * 4;
    const maxStorage = device.limits?.maxStorageBufferBindingSize;
    if (typeof maxStorage === 'number' && bytes > maxStorage) {
      throw new RangeError(
        `[wgsl-engine] GPU instance culling for ${mesh.capacity} instances requires ${bytes}-byte storage buffers, exceeding maxStorageBufferBindingSize (${maxStorage}).`,
      );
    }
    const pipeline = this.ensureCullPipeline();
    const uniformBuffer = device.createBuffer({
      label: 'wgsl-engine:instance-cull-uniform',
      size: INSTANCE_CULL_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const visibleBuffer = device.createBuffer({
      label: 'wgsl-engine:instance-visible',
      size: Math.max(4, bytes),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    const indirectBuffer = device.createBuffer({
      label: 'wgsl-engine:instance-indirect',
      size: Math.max(4, INDIRECT_DRAW_ARGS_BYTES),
      usage:
        GPUBufferUsage.STORAGE |
        GPUBufferUsage.INDIRECT |
        GPUBufferUsage.COPY_SRC |
        GPUBufferUsage.COPY_DST,
    });
    this.ownedCullBuffers.add(uniformBuffer);
    this.ownedCullBuffers.add(visibleBuffer);
    this.ownedCullBuffers.add(indirectBuffer);
    const bindGroup = device.createBindGroup({
      label: 'wgsl-engine:instance-cull-bind-group',
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: { buffer: instanceBuffer } },
        { binding: 2, resource: { buffer: visibleBuffer } },
        { binding: 3, resource: { buffer: indirectBuffer } },
      ],
    });
    const resources: GpuCullResources = {
      uniformBuffer,
      visibleBuffer,
      indirectBuffer,
      bindGroup,
      lastFrame: -1,
      lastTotal: null,
    };
    this.gpuCullResources.set(mesh, resources);
    return resources;
  }

  private ensureClusterCutPipeline(): GPUComputePipeline {
    if (this.clusterCutPipeline) return this.clusterCutPipeline;
    const device = this.engine.device;
    const module = device.createShaderModule({ label: 'wgsl-engine:cluster-cut', code: CLUSTER_CUT_WGSL });
    this.clusterCutPipeline = device.createComputePipeline({
      label: 'wgsl-engine:cluster-cut',
      layout: 'auto',
      compute: { module, entryPoint: 'main' },
    });
    return this.clusterCutPipeline;
  }

  private ensureClusterCullResources(mesh: ClusterMesh): GpuClusterCullResources {
    const cached = this.clusterCullResources.get(mesh);
    if (cached) return cached;
    const device = this.engine.device;
    const clusterCount = mesh.dag.clusters.length;
    const clusterBytes = clusterCount * CLUSTER_RECORD_BYTES;
    const maxStorage = device.limits?.maxStorageBufferBindingSize;
    if (typeof maxStorage === 'number' && clusterBytes > maxStorage) {
      throw new RangeError(
        `[wgsl-engine] GPU cluster cut for ${clusterCount} clusters requires ${clusterBytes}-byte storage buffers, exceeding maxStorageBufferBindingSize (${maxStorage}).`,
      );
    }
    const pipeline = this.ensureClusterCutPipeline();
    const statsBytes = CLUSTER_CUT_STATS_WORDS * 4;
    const uniformBuffer = device.createBuffer({
      label: 'wgsl-engine:cluster-cut-uniform',
      size: CLUSTER_CUT_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const clusterBuffer = device.createBuffer({
      label: 'wgsl-engine:cluster-records',
      size: Math.max(4, clusterBytes),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const indirectBuffer = device.createBuffer({
      label: 'wgsl-engine:cluster-indirect',
      size: Math.max(4, clusterCount * CLUSTER_DRAW_ARGS_BYTES),
      usage:
        GPUBufferUsage.STORAGE |
        GPUBufferUsage.INDIRECT |
        GPUBufferUsage.COPY_SRC |
        GPUBufferUsage.COPY_DST,
    });
    const statsBuffer = device.createBuffer({
      label: 'wgsl-engine:cluster-cut-stats',
      size: statsBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(clusterBuffer, 0, new Uint8Array(packClusterRecords(mesh.dag)));
    this.ownedClusterCullBuffers.add(uniformBuffer);
    this.ownedClusterCullBuffers.add(clusterBuffer);
    this.ownedClusterCullBuffers.add(indirectBuffer);
    this.ownedClusterCullBuffers.add(statsBuffer);
    const bindGroup = device.createBindGroup({
      label: 'wgsl-engine:cluster-cut-bind-group',
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: { buffer: clusterBuffer } },
        { binding: 2, resource: { buffer: indirectBuffer } },
        { binding: 3, resource: { buffer: statsBuffer } },
      ],
    });
    const resources: GpuClusterCullResources = {
      uniformBuffer,
      clusterBuffer,
      indirectBuffer,
      statsBuffer,
      bindGroup,
      lastFrame: -1,
      lastClusterCount: null,
      lastLevels: 1,
    };
    this.clusterCullResources.set(mesh, resources);
    return resources;
  }

  /**
   * Reads back the cut statistics produced by the most recent `render()` for a
   * GPU-driven `ClusterMesh`. Returns null when the mesh was not GPU-cut in the
   * most recent frame (`gpuDriven` off or the mesh was not drawn).
   */
  async readClusterCullingStats(mesh: ClusterMesh): Promise<ClusterCullingStats | null> {
    const resources = this.clusterCullResources.get(mesh);
    if (!resources || resources.lastClusterCount === null || resources.lastFrame !== this.frameId) return null;
    const totalClusters = resources.lastClusterCount;
    const levels = resources.lastLevels;
    const size = CLUSTER_CUT_STATS_WORDS * 4;
    const { device } = this.engine;
    const staging = device.createBuffer({
      label: 'wgsl-engine:cluster-cut-readback',
      size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    let mapped = false;
    try {
      const encoder = device.createCommandEncoder({ label: 'wgsl-engine:cluster-cut-readback' });
      encoder.copyBufferToBuffer(resources.statsBuffer, 0, staging, 0, size);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      mapped = true;
      const words = new Uint32Array(staging.getMappedRange().slice(0, size));
      return decodeClusterCullingStats(words, totalClusters, levels);
    } finally {
      if (mapped) staging.unmap();
      staging.destroy();
    }
  }

  /**
   * Reads back the visible instance count produced by the most recent
   * `render()` for a `gpuCulling` mesh. Returns null when the mesh was not
   * GPU-culled in the most recent frame (culling disabled, frustum culling off,
   * or the mesh was not drawn).
   */
  async readInstanceCullingStats(mesh: InstancedMesh): Promise<InstanceCullingStats | null> {
    const resources = this.gpuCullResources.get(mesh);
    if (!resources || resources.lastTotal === null || resources.lastFrame !== this.frameId) return null;
    const total = resources.lastTotal;
    const { device } = this.engine;
    const staging = device.createBuffer({
      label: 'wgsl-engine:instance-cull-readback',
      size: 8,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    let mapped = false;
    try {
      const encoder = device.createCommandEncoder({ label: 'wgsl-engine:instance-cull-readback' });
      encoder.copyBufferToBuffer(resources.indirectBuffer, 0, staging, 0, 8);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      mapped = true;
      const words = new Uint32Array(staging.getMappedRange().slice(0, 8));
      const visible = Math.min(words[1], total);
      return { total, visible, culled: total - visible };
    } finally {
      if (mapped) staging.unmap();
      staging.destroy();
    }
  }

  private getWebGPUBuffers(mesh: Mesh): WebGPUMeshBuffers {
    const { vertexBuffer, indexBuffer } = mesh.geometry;
    if (!vertexBuffer || !indexBuffer) {
      throw new Error(
        '[wgsl-engine] Mesh geometry has no WebGPU buffers (created with device = null); use WebGLRenderer or createFallbackRenderer for device-neutral resources.',
      );
    }
    if (mesh instanceof InstancedMesh) {
      if (!mesh.instanceBuffer) {
        throw new Error(
          '[wgsl-engine] InstancedMesh has no WebGPU instance buffer (created with device = null); use WebGLRenderer or createFallbackRenderer for device-neutral resources.',
        );
      }
      const resources = this.gpuCullResources.get(mesh);
      if (resources && this.culledThisFrame.has(mesh)) {
        return {
          vertexBuffer,
          indexBuffer,
          instanceBuffer: resources.visibleBuffer,
          indirectBuffer: resources.indirectBuffer,
        };
      }
      return { vertexBuffer, indexBuffer, instanceBuffer: mesh.instanceBuffer };
    }
    if (mesh instanceof ClusterMesh) {
      const resources = this.clusterCullResources.get(mesh);
      if (resources && this.clusterCulledThisFrame.has(mesh)) {
        return {
          vertexBuffer,
          indexBuffer,
          instanceBuffer: null,
          clusterIndirectBuffer: resources.indirectBuffer,
          clusterIndirectCount: mesh.dag.clusters.length,
        };
      }
    }
    return { vertexBuffer, indexBuffer, instanceBuffer: null };
  }

  /**
   * Finds the first shadow-casting light of each kind (within the packed light
   * limits), sizes each shadow map to match, and computes the light
   * view-projection matrices and frusta.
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
      this.ensureDirectionalShadowMap(size);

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
      this.shadowViewProjectionMatrix.multiplyMatrices(this.shadowProjectionMatrix, this.shadowViewMatrix);
      this.shadowFrustum.setFromViewProjection(this.shadowViewProjectionMatrix);
      setup.frusta.push(this.shadowFrustum);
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
      this.ensureSpotShadowMap(size);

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
      this.spotViewProjectionMatrix.multiplyMatrices(this.spotProjectionMatrix, this.spotViewMatrix);
      this.spotFrustum.setFromViewProjection(this.spotViewProjectionMatrix);
      setup.frusta.push(this.spotFrustum);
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
      this.ensurePointShadowMap(size);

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

  /** Writes the active light/face view-projection matrices into the shadow pass uniform slots. */
  private uploadShadowMatrices(shadow: ShadowSetup): void {
    const { queue } = this.engine.device;
    if (shadow.directional) {
      queue.writeBuffer(this.shadowMatrixBuffers[DIRECTIONAL_SHADOW_SLOT], 0, this.shadowViewProjectionMatrix.elements);
    }
    if (shadow.spot) {
      queue.writeBuffer(this.shadowMatrixBuffers[SPOT_SHADOW_SLOT], 0, this.spotViewProjectionMatrix.elements);
    }
    if (shadow.point) {
      for (let face = 0; face < 6; face++) {
        queue.writeBuffer(
          this.shadowMatrixBuffers[POINT_SHADOW_SLOT_BASE + face],
          0,
          this.pointFaceViewProjections[face].elements,
        );
      }
    }
  }

  /** Renders opaque shadow casters into every active shadow depth map before the main pass. */
  private encodeShadowPass(encoder: GPUCommandEncoder, drawOrder: readonly Mesh[], shadow: ShadowSetup): void {
    if (shadow.directional) {
      this.encodeShadowDepthPass(encoder, drawOrder, this.shadowTextureView!, DIRECTIONAL_SHADOW_SLOT);
    }
    if (shadow.spot) {
      this.encodeShadowDepthPass(encoder, drawOrder, this.spotShadowTextureView!, SPOT_SHADOW_SLOT);
    }
    if (shadow.point) {
      for (let face = 0; face < 6; face++) {
        this.encodeShadowDepthPass(encoder, drawOrder, this.pointShadowFaceViews[face], POINT_SHADOW_SLOT_BASE + face);
      }
    }
  }

  private encodeShadowDepthPass(
    encoder: GPUCommandEncoder,
    drawOrder: readonly Mesh[],
    depthView: GPUTextureView,
    matrixSlot: number,
  ): void {
    encodeShadowPass({
      device: this.engine.device,
      encoder,
      depthView,
      frameBindGroup: this.shadowMatrixBindGroups[matrixSlot],
      drawOrder,
      resources: this.shadowPassResources,
    });
    if (matrixSlot === DIRECTIONAL_SHADOW_SLOT) {
      this.nanite?.encodeShadow(encoder, depthView, this.shadowMatrixBindGroups[matrixSlot]);
    }
  }

  /**
   * Attaches (or detaches with `null`) a GPU-driven Nanite renderer. The nanite
   * scene is then culled, cut and drawn inside every `render()` call: its
   * compute pass runs before shadows, its indirect draws are appended to the
   * main color pass and its casters are added to the directional shadow map.
   */
  setNanite(nanite: NaniteRenderer | null): this {
    if (nanite === this.nanite) return this;
    this.nanite?.detachHost();
    this.nanite = nanite;
    nanite?.bindHost({
      device: this.engine.device,
      frameBindGroupLayout: this.frameBindGroupLayout,
      shadowFrameBindGroupLayout: this.shadowFrameBindGroupLayout,
      depthFormat: DEPTH_FORMAT,
      shadowDepthFormat: SHADOW_DEPTH_FORMAT,
    });
    return this;
  }

  private getShadowPipeline(instanced: boolean, skinned: boolean, cullMode: CullMode, frontFace: FrontFace): GPURenderPipeline {
    const variant = skinned ? 'skinned' : instanced ? 'instanced' : 'static';
    const key = `${variant}|${cullMode}|${frontFace}`;
    let pipeline = this.shadowPipelines.get(key);
    if (pipeline) return pipeline;

    let shaderModule = this.shadowShaderModules.get(variant);
    if (!shaderModule) {
      shaderModule = this.engine.device.createShaderModule({
        label: variant === 'static' ? 'wgsl-engine:shadow' : `wgsl-engine:shadow-${variant}`,
        code: skinned
          ? SHADOW_SKINNED_SHADER_WGSL
          : instanced
            ? SHADOW_INSTANCED_SHADER_WGSL
            : SHADOW_SHADER_WGSL,
      });
      this.shadowShaderModules.set(variant, shaderModule);
    }

    const label = variant === 'static' ? 'wgsl-engine:shadow' : `wgsl-engine:shadow-${variant}`;
    pipeline = this.pipelines.get({
      label,
      layout: skinned
        ? this.shadowSkinnedPipelineLayout
        : instanced
          ? this.shadowInstancedPipelineLayout
          : this.shadowPipelineLayout,
      vertex: {
        module: shaderModule,
        entryPoint: 'vs_shadow',
        buffers: skinned
          ? [Geometry.vertexLayout, Geometry.skinLayout]
          : instanced
            ? [Geometry.vertexLayout, InstancedMesh.instanceLayout]
            : [Geometry.vertexLayout],
      },
      primitive: { topology: 'triangle-list', cullMode, frontFace },
      depthStencil: {
        format: SHADOW_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 2,
        depthBiasSlopeScale: 2,
      },
    });
    this.shadowPipelines.set(key, pipeline);
    return pipeline;
  }

  private ensureDirectionalShadowMap(size: number): void {
    if (this.shadowTexture && this.shadowMapSize === size) return;
    this.shadowTexture?.destroy();
    this.shadowTexture = this.engine.device.createTexture({
      label: 'wgsl-engine:shadow-map',
      size: [size, size],
      format: SHADOW_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.shadowTextureView = this.shadowTexture.createView();
    this.shadowMapSize = size;
    this.rebuildFrameBindGroup();
  }

  private ensureSpotShadowMap(size: number): void {
    if (this.spotShadowTexture && this.spotShadowMapSize === size) return;
    this.spotShadowTexture?.destroy();
    this.spotShadowTexture = this.engine.device.createTexture({
      label: 'wgsl-engine:spot-shadow-map',
      size: [size, size],
      format: SHADOW_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.spotShadowTextureView = this.spotShadowTexture.createView();
    this.spotShadowMapSize = size;
    this.rebuildFrameBindGroup();
  }

  private ensurePointShadowMap(size: number): void {
    if (this.pointShadowTexture && this.pointShadowMapSize === size) return;
    this.pointShadowTexture?.destroy();
    this.pointShadowTexture = this.engine.device.createTexture({
      label: 'wgsl-engine:point-shadow-map',
      size: [size, size, 6],
      format: SHADOW_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.pointShadowTextureView = this.pointShadowTexture.createView({ dimension: '2d-array' });
    this.pointShadowFaceViews = [];
    for (let face = 0; face < 6; face++) {
      this.pointShadowFaceViews.push(
        this.pointShadowTexture.createView({
          dimension: '2d',
          baseArrayLayer: face,
          arrayLayerCount: 1,
        }),
      );
    }
    this.pointShadowMapSize = size;
    this.rebuildFrameBindGroup();
  }

  private rebuildFrameBindGroup(): void {
    if (!this.shadowTextureView || !this.spotShadowTextureView || !this.pointShadowTextureView) return;
    this.frameBindGroup = this.engine.device.createBindGroup({
      label: 'wgsl-engine:frame-bind-group',
      layout: this.frameBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuffer } },
        { binding: 1, resource: this.shadowTextureView },
        { binding: 2, resource: this.shadowSampler },
        { binding: 3, resource: this.spotShadowTextureView },
        { binding: 4, resource: this.pointShadowTextureView },
      ],
    });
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

  destroy(): void {
    this.nanite?.detachHost();
    this.nanite = null;
    this.depthTexture?.destroy();
    this.depthTexture = null;
    this.depthTextureView = null;
    this.depthWidth = 0;
    this.depthHeight = 0;
    this.msaaTargets?.colorTexture.destroy();
    this.msaaTargets?.depthTexture.destroy();
    this.msaaTargets = null;
    this.shadowTexture?.destroy();
    this.shadowTexture = null;
    this.shadowTextureView = null;
    this.shadowMapSize = 0;
    this.spotShadowTexture?.destroy();
    this.spotShadowTexture = null;
    this.spotShadowTextureView = null;
    this.spotShadowMapSize = 0;
    this.pointShadowTexture?.destroy();
    this.pointShadowTexture = null;
    this.pointShadowTextureView = null;
    this.pointShadowFaceViews = [];
    this.pointShadowMapSize = 0;
    for (const buffer of this.shadowMatrixBuffers) buffer.destroy();
    this.shadowMatrixBuffers.length = 0;
    this.shadowMatrixBindGroups.length = 0;
    this.shadowShaderModules.clear();
    this.shadowPipelines.clear();
    this.frameUniformBuffer.destroy();
    for (const buffer of this.ownedUniformBuffers) buffer.destroy();
    this.ownedUniformBuffers.clear();
    for (const buffer of this.ownedCullBuffers) buffer.destroy();
    this.ownedCullBuffers.clear();
    this.culledThisFrame.clear();
    this.cullPipeline = null;
    for (const buffer of this.ownedClusterCullBuffers) buffer.destroy();
    this.ownedClusterCullBuffers.clear();
    this.clusterCulledThisFrame.clear();
    this.clusterCutPipeline = null;
    this.frameTimer?.destroy();
    this.frameTimer = null;
    this.skinResources = new WeakMap<Skeleton, UniformResources>();
    this.postProcessing?.destroy();
    for (const texture of this.ownedTextures) texture.destroy();
    this.ownedTextures.length = 0;
    this.materialPipelines.clear();
    this.pipelines.clear();
  }

  private writeFrameUniforms(
    scene: Scene,
    camera: Camera,
    shadow: ShadowSetup | null,
    viewProjection: Mat4,
  ): void {
    const frame = this.frameUniformData;
    frame.set(viewProjection.elements, VIEW_PROJECTION_OFFSET);
    frame[CAMERA_POSITION_OFFSET] = camera.position.x;
    frame[CAMERA_POSITION_OFFSET + 1] = camera.position.y;
    frame[CAMERA_POSITION_OFFSET + 2] = camera.position.z;
    frame[CAMERA_POSITION_OFFSET + 3] = 0;
    frame[TIME_OFFSET] = (performance.now() - this.startTime) / 1000;
    frame[TIME_OFFSET + 1] = 0;
    frame[TIME_OFFSET + 2] = 0;
    frame[TIME_OFFSET + 3] = 0;

    // Clear ambient + light slots, then pack this frame's lights.
    frame.fill(0, AMBIENT_OFFSET, FRAME_UNIFORM_FLOATS);
    let directionalCount = 0;
    let pointCount = 0;
    let spotCount = 0;
    for (const light of scene.lights) {
      if (light instanceof AmbientLight) {
        frame[AMBIENT_OFFSET] += light.color.x * light.intensity;
        frame[AMBIENT_OFFSET + 1] += light.color.y * light.intensity;
        frame[AMBIENT_OFFSET + 2] += light.color.z * light.intensity;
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
        const offset = LIGHT_DIRECTIONS_OFFSET + directionalCount * 4;
        // Shader expects the unit vector pointing from the surface toward the light.
        frame[offset] = -dir.x / length;
        frame[offset + 1] = -dir.y / length;
        frame[offset + 2] = -dir.z / length;
        frame[offset + 3] = 0;

        const colorOffset = LIGHT_COLORS_OFFSET + directionalCount * 4;
        frame[colorOffset] = light.color.x * light.intensity;
        frame[colorOffset + 1] = light.color.y * light.intensity;
        frame[colorOffset + 2] = light.color.z * light.intensity;
        frame[colorOffset + 3] = 0;
        directionalCount++;
      } else if (light instanceof PointLight) {
        if (pointCount >= MAX_POINT_LIGHTS) {
          if (!this.warnedPointLightOverflow) {
            this.warnedPointLightOverflow = true;
            console.warn(`[wgsl-engine] Only the first ${MAX_POINT_LIGHTS} point lights are used.`);
          }
          continue;
        }
        const posOffset = POINT_LIGHT_POSITIONS_OFFSET + pointCount * 4;
        frame[posOffset] = light.position.x;
        frame[posOffset + 1] = light.position.y;
        frame[posOffset + 2] = light.position.z;
        frame[posOffset + 3] = Math.max(1e-4, light.range);

        const colorOffset = POINT_LIGHT_COLORS_OFFSET + pointCount * 4;
        frame[colorOffset] = light.color.x * light.intensity;
        frame[colorOffset + 1] = light.color.y * light.intensity;
        frame[colorOffset + 2] = light.color.z * light.intensity;
        frame[colorOffset + 3] = Math.max(0, light.decay);
        pointCount++;
      } else if (light instanceof SpotLight) {
        if (spotCount >= MAX_SPOT_LIGHTS) {
          if (!this.warnedSpotLightOverflow) {
            this.warnedSpotLightOverflow = true;
            console.warn(`[wgsl-engine] Only the first ${MAX_SPOT_LIGHTS} spot lights are used.`);
          }
          continue;
        }
        const posOffset = SPOT_LIGHT_POSITIONS_OFFSET + spotCount * 4;
        frame[posOffset] = light.position.x;
        frame[posOffset + 1] = light.position.y;
        frame[posOffset + 2] = light.position.z;
        frame[posOffset + 3] = Math.max(1e-4, light.range);

        const dir = light.direction;
        const length = dir.length();
        const dirOffset = SPOT_LIGHT_DIRECTIONS_OFFSET + spotCount * 4;
        if (length > 0) {
          frame[dirOffset] = dir.x / length;
          frame[dirOffset + 1] = dir.y / length;
          frame[dirOffset + 2] = dir.z / length;
        } else {
          frame[dirOffset] = 0;
          frame[dirOffset + 1] = -1;
          frame[dirOffset + 2] = 0;
        }

        const angle = Math.min(90, Math.max(0.01, light.angle));
        const penumbra = Math.min(1, Math.max(0, light.penumbra));
        const cosOuter = Math.cos((angle * Math.PI) / 180);
        const innerAngle = angle * (1 - penumbra);
        const cosInner = Math.max(Math.cos((innerAngle * Math.PI) / 180), cosOuter + 1e-4);
        frame[dirOffset + 3] = cosOuter;

        const colorOffset = SPOT_LIGHT_COLORS_OFFSET + spotCount * 4;
        frame[colorOffset] = light.color.x * light.intensity;
        frame[colorOffset + 1] = light.color.y * light.intensity;
        frame[colorOffset + 2] = light.color.z * light.intensity;
        frame[colorOffset + 3] = Math.max(0, light.decay);

        const paramsOffset = SPOT_LIGHT_PARAMS_OFFSET + spotCount * 4;
        frame[paramsOffset] = cosInner;
        frame[paramsOffset + 1] = 0;
        frame[paramsOffset + 2] = 0;
        frame[paramsOffset + 3] = 0;
        spotCount++;
      }
    }
    frame[SHADOW_PARAMS_OFFSET + 3] = -1;
    frame[SPOT_SHADOW_PARAMS_OFFSET + 3] = -1;
    frame[POINT_SHADOW_PARAMS_OFFSET + 3] = -1;
    if (shadow?.directional) {
      const d = shadow.directional;
      frame.set(this.shadowViewProjectionMatrix.elements, SHADOW_VIEW_PROJECTION_OFFSET);
      frame[SHADOW_PARAMS_OFFSET] = d.bias;
      frame[SHADOW_PARAMS_OFFSET + 1] = d.normalBias;
      frame[SHADOW_PARAMS_OFFSET + 2] = d.strength;
      frame[SHADOW_PARAMS_OFFSET + 3] = d.lightIndex;
    }
    if (shadow?.spot) {
      const s = shadow.spot;
      frame.set(this.spotViewProjectionMatrix.elements, SPOT_SHADOW_VIEW_PROJECTION_OFFSET);
      frame[SPOT_SHADOW_PARAMS_OFFSET] = s.bias;
      frame[SPOT_SHADOW_PARAMS_OFFSET + 1] = s.normalBias;
      frame[SPOT_SHADOW_PARAMS_OFFSET + 2] = s.strength;
      frame[SPOT_SHADOW_PARAMS_OFFSET + 3] = s.lightIndex;
    }
    if (shadow?.point) {
      const p = shadow.point;
      frame[POINT_SHADOW_PARAMS_OFFSET] = p.bias;
      frame[POINT_SHADOW_PARAMS_OFFSET + 1] = p.normalBias;
      frame[POINT_SHADOW_PARAMS_OFFSET + 2] = p.strength;
      frame[POINT_SHADOW_PARAMS_OFFSET + 3] = p.lightIndex;
      frame[POINT_SHADOW_RANGE_OFFSET] = this.pointNear;
      frame[POINT_SHADOW_RANGE_OFFSET + 1] = this.pointFar;
    }
    const linearWorkflow = this.colorSpace === 'linear';
    const postActive = this.postProcessing !== null && this.postProcessing.enabled;
    frame[RENDER_PARAMS_OFFSET] = shadow?.directional ? shadow.directional.softness : 0;
    frame[RENDER_PARAMS_OFFSET + 1] = shadow?.directional ? shadow.directional.texelSize : 0;
    frame[RENDER_PARAMS_OFFSET + 2] = linearWorkflow ? 1 : 0;
    frame[RENDER_PARAMS_OFFSET + 3] = linearWorkflow && !postActive ? 1 : 0;
    frame[SHADOW_RENDER_PARAMS_OFFSET] = shadow?.spot ? shadow.spot.softness : 0;
    frame[SHADOW_RENDER_PARAMS_OFFSET + 1] = shadow?.spot ? shadow.spot.texelSize : 0;
    frame[SHADOW_RENDER_PARAMS_OFFSET + 2] = shadow?.point ? shadow.point.softness : 0;
    frame[SHADOW_RENDER_PARAMS_OFFSET + 3] = shadow?.point ? shadow.point.texelSize : 0;
    const fog = scene.fog;
    if (fog) {
      frame[FOG_COLOR_OFFSET] = fog.color.x;
      frame[FOG_COLOR_OFFSET + 1] = fog.color.y;
      frame[FOG_COLOR_OFFSET + 2] = fog.color.z;
      frame[FOG_COLOR_OFFSET + 3] = 1;
      frame[FOG_PARAMS_OFFSET] = fog.mode === 'linear' ? 1 : 2;
      frame[FOG_PARAMS_OFFSET + 1] = fog.mode === 'linear' ? fog.near : fog.density;
      frame[FOG_PARAMS_OFFSET + 2] = fog.far;
      frame[FOG_PARAMS_OFFSET + 3] = 0;
    }
    this.engine.device.queue.writeBuffer(this.frameUniformBuffer, 0, frame);
  }

  private ensureDepthView(width: number, height: number): GPUTextureView {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    if (!this.depthTexture || this.depthWidth !== w || this.depthHeight !== h) {
      this.depthTexture?.destroy();
      this.depthTexture = this.engine.device.createTexture({
        label: 'wgsl-engine:depth',
        size: [w, h],
        format: DEPTH_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.depthTextureView = this.depthTexture.createView();
      this.depthWidth = w;
      this.depthHeight = h;
    }
    return this.depthTextureView!;
  }

  /**
   * Returns (and lazily creates) the internal multisampled color + depth
   * textures for the current output size/format. Resolved into the caller's view.
   */
  private ensureMsaaTargets(width: number, height: number, format: GPUTextureFormat): MsaaTargets {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    const sampleCount = this.msaa;
    if (
      this.msaaTargets &&
      this.msaaTargets.width === w &&
      this.msaaTargets.height === h &&
      this.msaaTargets.format === format &&
      this.msaaTargets.sampleCount === sampleCount
    ) {
      return this.msaaTargets;
    }
    this.msaaTargets?.colorTexture.destroy();
    this.msaaTargets?.depthTexture.destroy();
    const { device } = this.engine;
    const colorTexture = device.createTexture({
      label: 'wgsl-engine:msaa-color',
      size: [w, h],
      format,
      sampleCount,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const depthTexture = device.createTexture({
      label: 'wgsl-engine:msaa-depth',
      size: [w, h],
      format: DEPTH_FORMAT,
      sampleCount,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.msaaTargets = {
      colorTexture,
      colorView: colorTexture.createView(),
      depthTexture,
      depthView: depthTexture.createView(),
      width: w,
      height: h,
      format,
      sampleCount,
    };
    return this.msaaTargets;
  }

  private getMaterialPipeline(
    material: Material,
    colorFormat: GPUTextureFormat,
    instanced: boolean,
    sampleCount: 1 | 4,
    skinned = false,
  ): GPURenderPipeline {
    const definition = material.definition;
    let entry = this.materialPipelines.get(definition);
    if (!entry) {
      entry = { shaderModules: new Map(), pipelines: new Map() };
      this.materialPipelines.set(definition, entry);
    }
    const variant = skinned ? 'skinned' : instanced ? 'instanced' : 'static';
    const transparent = material.transparent;
    const depthWrite = material.depthWrite;
    const cullMode = material.cullMode;
    const frontFace = material.frontFace;
    const depthCompare = material.depthCompare;
    const blend = material.blend;
    const blendKey = transparent
      ? [blend.srcColor, blend.dstColor, blend.srcAlpha, blend.dstAlpha, blend.equationColor, blend.equationAlpha].join(',')
      : 'opaque';
    const depthBias = material.depthBias;
    const depthBiasSlopeScale = material.depthBiasSlopeScale;
    const depthBiasClamp = material.depthBiasClamp;
    const hasBias = depthBias !== 0 || depthBiasSlopeScale !== 0 || depthBiasClamp !== 0;
    const stencil = material.stencil;
    const hasCustomStencil = material.hasCustomStencil;
    const stencilKey = hasCustomStencil
      ? [
          stencil.compare,
          stencil.failOp,
          stencil.depthFailOp,
          stencil.passOp,
          stencil.readMask,
          stencil.writeMask,
        ].join(',')
      : 'no-stencil';
    const key = [
      variant,
      colorFormat,
      `msaa:${sampleCount}`,
      blendKey,
      depthWrite ? 'depth-write' : 'depth-read',
      cullMode,
      frontFace,
      depthCompare,
      hasBias ? `bias:${depthBias},${depthBiasSlopeScale},${depthBiasClamp}` : 'no-bias',
      stencilKey,
    ].join('|');
    let pipeline = entry.pipelines.get(key);
    if (!pipeline) {
      const suffix = variant === 'static' ? '' : `:${variant}`;
      let shaderModule = entry.shaderModules.get(variant);
      if (!shaderModule) {
        shaderModule = this.engine.device.createShaderModule({
          label: `wgsl-engine:${definition.name}${suffix}`,
          code: assembleMaterialShader(definition, { instanced, skinned }),
        });
        entry.shaderModules.set(variant, shaderModule);
      }
      const depthStencil: GPUDepthStencilState = {
        format: DEPTH_FORMAT,
        depthWriteEnabled: depthWrite,
        depthCompare,
      };
      if (hasBias) {
        depthStencil.depthBias = depthBias;
        depthStencil.depthBiasSlopeScale = depthBiasSlopeScale;
        depthStencil.depthBiasClamp = depthBiasClamp;
      }
      if (hasCustomStencil) {
        const face: GPUStencilFaceState = {
          compare: stencil.compare,
          failOp: stencil.failOp,
          depthFailOp: stencil.depthFailOp,
          passOp: stencil.passOp,
        };
        depthStencil.stencilFront = { ...face };
        depthStencil.stencilBack = { ...face };
        depthStencil.stencilReadMask = stencil.readMask;
        depthStencil.stencilWriteMask = stencil.writeMask;
      }
      pipeline = this.pipelines.get({
        label: `wgsl-engine:${definition.name}${suffix}`,
        layout: skinned ? this.skinnedPipelineLayout : this.pipelineLayout,
        vertex: {
          module: shaderModule,
          entryPoint: 'vs_main',
          buffers: skinned
            ? [Geometry.vertexLayout, Geometry.skinLayout]
            : instanced
              ? [Geometry.vertexLayout, InstancedMesh.instanceLayout]
              : [Geometry.vertexLayout],
        },
        fragment: {
          module: shaderModule,
          entryPoint: 'fs_main',
          targets: [{ format: colorFormat, blend: transparent ? toGPUBlendState(blend) : undefined }],
        },
        primitive: { topology: 'triangle-list', cullMode, frontFace },
        depthStencil,
        multisample: { count: sampleCount },
      });
      entry.pipelines.set(key, pipeline);
    }
    return pipeline;
  }

  private getSkinResources(skeleton: Skeleton): UniformResources {
    let resources = this.skinResources.get(skeleton);
    if (!resources) {
      resources = this.createUniformResources(this.skinBindGroupLayout, SKIN_UNIFORM_SIZE, 'wgsl-engine:skin');
      this.skinResources.set(skeleton, resources);
    }
    return resources;
  }

  private getSkinBuffer(mesh: SkinnedMesh): GPUBuffer {
    const buffer = mesh.geometry.skinBuffer;
    if (!buffer) {
      throw new Error(
        '[wgsl-engine] SkinnedMesh geometry has no WebGPU skin buffer (created with device = null); use WebGLRenderer or createFallbackRenderer for device-neutral resources.',
      );
    }
    return buffer;
  }

  /** Refreshes each unique skeleton once per frame and uploads its joint matrices. */
  private updateSkeletons(drawOrder: readonly Mesh[], shadowCasters: readonly Mesh[]): void {
    const updated = new Set<Skeleton>();
    for (const list of [drawOrder, shadowCasters]) {
      for (const mesh of list) {
        if (!(mesh instanceof SkinnedMesh) || updated.has(mesh.skeleton)) continue;
        updated.add(mesh.skeleton);
        mesh.skeleton.update();
        const resources = this.getSkinResources(mesh.skeleton);
        this.device.queue.writeBuffer(
          resources.uniformBuffer,
          0,
          mesh.skeleton.jointMatrices.subarray(0, mesh.skeleton.boneCount * 16),
        );
      }
    }
  }

  private getMaterialResources(material: Material): MaterialResources {
    let resources = this.materialResources.get(material);
    if (!resources) {
      const uniformBuffer = this.createUniformBuffer(
        MATERIAL_UNIFORM_SIZE,
        `wgsl-engine:material-${material.definition.name}`,
      );
      resources = {
        uniformBuffer,
        bindGroup: this.createMaterialBindGroup(material, uniformBuffer),
        boundMap: material.map,
        boundNormalMap: material.normalMap,
        boundMetallicRoughnessMap: material.metallicRoughnessMap,
        boundEmissiveMap: material.emissiveMap,
        boundOcclusionMap: material.occlusionMap,
      };
      this.materialResources.set(material, resources);
      return resources;
    }
    if (
      resources.boundMap !== material.map ||
      resources.boundNormalMap !== material.normalMap ||
      resources.boundMetallicRoughnessMap !== material.metallicRoughnessMap ||
      resources.boundEmissiveMap !== material.emissiveMap ||
      resources.boundOcclusionMap !== material.occlusionMap
    ) {
      resources.bindGroup = this.createMaterialBindGroup(material, resources.uniformBuffer);
      resources.boundMap = material.map;
      resources.boundNormalMap = material.normalMap;
      resources.boundMetallicRoughnessMap = material.metallicRoughnessMap;
      resources.boundEmissiveMap = material.emissiveMap;
      resources.boundOcclusionMap = material.occlusionMap;
    }
    return resources;
  }

  private createMaterialBindGroup(material: Material, uniformBuffer: GPUBuffer): GPUBindGroup {
    const map = material.map;
    const normalMap = material.normalMap;
    const metallicRoughnessMap = material.metallicRoughnessMap;
    const emissiveMap = material.emissiveMap;
    const occlusionMap = material.occlusionMap;
    this.ensureMipmaps(map);
    this.ensureMipmaps(normalMap);
    this.ensureMipmaps(metallicRoughnessMap);
    this.ensureMipmaps(emissiveMap);
    this.ensureMipmaps(occlusionMap);
    return this.engine.device.createBindGroup({
      label: `wgsl-engine:material-${material.definition.name}:bind-group`,
      layout: this.materialBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: map?.view ?? this.defaultBaseColorView },
        {
          binding: 2,
          resource:
            map?.sampler ??
            normalMap?.sampler ??
            metallicRoughnessMap?.sampler ??
            emissiveMap?.sampler ??
            occlusionMap?.sampler ??
            this.defaultSampler,
        },
        { binding: 3, resource: normalMap?.view ?? this.defaultNormalView },
        { binding: 4, resource: metallicRoughnessMap?.view ?? this.defaultBaseColorView },
        { binding: 5, resource: emissiveMap?.view ?? this.defaultBaseColorView },
        { binding: 6, resource: occlusionMap?.view ?? this.defaultBaseColorView },
      ],
    });
  }

  /**
   * Fills levels `1..n` of a mipmapped texture on first use. Submitting here
   * (before the frame submit) orders the writes ahead of the pass that samples
   * them.
   */
  private ensureMipmaps(texture: Texture | null): void {
    if (!texture || !texture.generateMipmaps || texture.mipLevelCount <= 1) return;
    const gpuTexture = texture.texture;
    if (!gpuTexture || this.mipmapsGenerated.has(gpuTexture)) return;
    this.mipmapsGenerated.add(gpuTexture);
    this.mipmapGenerator ??= new MipmapGenerator(this.engine.device, texture.format);
    const encoder = this.engine.device.createCommandEncoder({ label: 'wgsl-engine:mipmap' });
    this.mipmapGenerator.encode(gpuTexture, texture.mipLevelCount, encoder);
    this.engine.device.queue.submit([encoder.finish()]);
  }

  private getObjectResources(mesh: Mesh): UniformResources {
    let resources = this.objectResources.get(mesh);
    if (!resources) {
      resources = this.createUniformResources(this.objectBindGroupLayout, OBJECT_UNIFORM_SIZE, 'wgsl-engine:object');
      this.objectResources.set(mesh, resources);
    }
    return resources;
  }

  private createUniformResources(layout: GPUBindGroupLayout, size: number, label: string): UniformResources {
    const uniformBuffer = this.createUniformBuffer(size, label);
    const bindGroup = this.engine.device.createBindGroup({
      label: `${label}:bind-group`,
      layout,
      entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
    });
    return { uniformBuffer, bindGroup };
  }

  private createUniformBuffer(size: number, label: string): GPUBuffer {
    const buffer = this.engine.device.createBuffer({
      label: `${label}:uniforms`,
      size,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.ownedUniformBuffers.add(buffer);
    return buffer;
  }

  private createSolidTexture(rgba: readonly [number, number, number, number], label: string): GPUTextureView {
    const { device } = this.engine;
    const texture = device.createTexture({
      label,
      size: [1, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture }, new Uint8Array(rgba), { bytesPerRow: 4, rowsPerImage: 1 }, { width: 1, height: 1 });
    this.ownedTextures.push(texture);
    return texture.createView();
  }
}
