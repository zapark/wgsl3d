// GPU-driven Nanite renderer: owns the packed buffers, CPU chunking, compute
// culling/cut passes and indirect bark/leaf render pipelines, and plugs into
// the library Renderer via `setNanite()` (threejs-nanites gpu/renderer.ts).
import { Frustum } from '../../math/Frustum';
import type { Mat4 } from '../../math/Mat4';
import {
  NANITE_ARGS_BARK,
  NANITE_ARGS_LEAF,
  NANITE_CHUNK,
  NANITE_COUNTER_WORDS,
  NANITE_DEFAULT_TAU,
  NANITE_DRAW_ARGS_BYTES,
  NANITE_GPU_MAX_TRIS,
  NANITE_GPU_WORKGROUP,
  NANITE_ITEM_COUNT,
  NANITE_MAX_CHUNKS,
  NANITE_MAX_TYPES,
  NANITE_SHADOW_TAU_MUL,
  NANITE_STATS_BASE,
} from './constants';
import { NaniteInstanceChunks } from './chunks';
import {
  NANITE_INSTANCE_FLOATS,
  packNaniteData,
  packNaniteInstances,
  packTypeUniforms,
  type NaniteInstanceSource,
  type NanitePackedData,
  type NanitePackedType,
  type NaniteTypeSource,
} from './pack';
import {
  NANITE_CLAMP_DISPATCH_WGSL,
  NANITE_CLAMP_DRAW_WGSL,
  NANITE_CLUSTERS_WGSL,
  NANITE_INSTANCES_WGSL,
  NANITE_RENDER_WGSL,
  NANITE_RESET_WGSL,
  NANITE_SHADOW_WGSL,
} from './shaders';

/** Floats in the per-view uniform buffer. Must match `ViewUniforms` in shaders.ts. */
export const NANITE_VIEW_UNIFORM_FLOATS = 4 + 4 + 24 + NANITE_MAX_TYPES * 4 + NANITE_MAX_CHUNKS * 2;
export const NANITE_VIEW_UNIFORM_BYTES = NANITE_VIEW_UNIFORM_FLOATS * 4;

const VIEW_FLOATS_PER_HALF = NANITE_MAX_TYPES * 4;
const VIEW_TYPES_OFFSET = 32;
const VIEW_CHUNKS_OFFSET = 32 + NANITE_MAX_TYPES * 4;

export interface NaniteTextures {
  /** Filterable `2d-array` texture holding bark layers. */
  bark: GPUTexture;
  /** Filterable `2d-array` texture holding leaf layers (alpha = coverage). */
  leaf: GPUTexture;
  sampler?: GPUSampler;
}

export interface NaniteRendererOptions {
  /** DAG types merged into the packed vertex / index / cluster buffers. */
  types: readonly NaniteTypeSource[];
  /** Instance list (position, uniform scale, yaw, type, user). */
  instances: readonly NaniteInstanceSource[];
  textures: NaniteTextures;
  /** Screen-space error threshold in pixels (frame-buffer height based). Default 2. */
  errorThreshold?: number;
  /** Camera distance beyond which instances are skipped. Default 1e9. */
  maxDistance?: number;
  /** Shadow view options. Directional shadows only in this phase. */
  shadow?: { enabled?: boolean; tauMultiplier?: number };
  label?: string;
}

/** Consumed GPU memory statistics of the last frame (read with `readStats`). */
export interface NaniteStats {
  barkClusters: number;
  leafClusters: number;
  barkTris: number;
  leafTris: number;
  /** Instances that emitted at least one cluster work item. */
  instances: number;
  items: number;
  occluded: number;
  occludedImpostors: number;
}

export interface NaniteHostBinding {
  device: GPUDevice;
  frameBindGroupLayout: GPUBindGroupLayout;
  shadowFrameBindGroupLayout: GPUBindGroupLayout;
  depthFormat: GPUTextureFormat;
  shadowDepthFormat: GPUTextureFormat;
}

export interface NaniteFrameParams {
  cameraPosition: { x: number; y: number; z: number };
  /** Vertical field of view in degrees, used for the projection scale. */
  fov: number;
  viewProjection: Mat4;
  /** Viewport height in pixels of the main target. */
  viewportHeight: number;
  /** Directional shadow view-projection, or null when no shadow-casting directional light is active. */
  shadowViewProjection: Mat4 | null;
}

interface ViewResources {
  uniform: GPUBuffer;
  dispatch: GPUBuffer;
  items: GPUBuffer;
  list: GPUBuffer;
  counters: GPUBuffer;
  resetBindGroup: GPUBindGroup;
  clampDispatchBindGroup: GPUBindGroup;
  clampDrawBindGroup: GPUBindGroup;
  instanceBindGroup: GPUBindGroup;
  clusterBindGroup: GPUBindGroup;
  /** Number of vec4 chunk pairs currently in the uniform. */
  pairs: number;
}

/**
 * GPU-driven Nanite pipeline for one packed scene. The owning `Renderer`
 * calls `bindHost()` (through `renderer.setNanite()`), then every frame
 * `prepareFrame()` (compute culling before shadow/main passes), `encodeMain()`
 * inside the main color pass and `encodeShadow()` inside the directional
 * shadow depth pass.
 */
export class NaniteRenderer {
  readonly device: GPUDevice;
  readonly packed: NanitePackedData;
  readonly info: {
    types: readonly NanitePackedType[];
    totalClusters: number;
    instanceCount: number;
    maxHeight: number;
    chunks: number;
  };

  private host: NaniteHostBinding | null = null;
  private readonly label: string;
  private errorThreshold: number;
  private maxDistance: number;
  private shadowEnabled: boolean;
  private shadowTauMul: number;

  // Shared packed buffers.
  private readonly vtxBuffer: GPUBuffer;
  private readonly idxBuffer: GPUBuffer;
  private readonly clusterBuffer: GPUBuffer;
  private instanceBuffer: GPUBuffer;
  private readonly renderParamsBuffer: GPUBuffer;
  private readonly renderParamsData: Float32Array;
  private readonly leafIndexBuffer: GPUBuffer;
  private readonly barkTextureView: GPUTextureView;
  private readonly leafTextureView: GPUTextureView;
  private readonly sampler: GPUSampler;

  // Compute layouts, pipelines and bind groups.
  private readonly countersLayout: GPUBindGroupLayout;
  private readonly dispatchCountersLayout: GPUBindGroupLayout;
  private readonly instanceLayout: GPUBindGroupLayout;
  private readonly clusterLayout: GPUBindGroupLayout;
  private readonly resetPipeline: GPUComputePipeline;
  private readonly instancePipeline: GPUComputePipeline;
  private readonly clampDispatchPipeline: GPUComputePipeline;
  private readonly clusterPipeline: GPUComputePipeline;
  private readonly clampDrawPipeline: GPUComputePipeline;

  // Render bind group layout (group 1) and per-view bind groups (they differ in the draw list).
  private readonly dataLayout: GPUBindGroupLayout;
  private mainDataBindGroup: GPUBindGroup;
  private shadowDataBindGroup: GPUBindGroup;

  // Host-dependent pipeline layouts and cached render pipelines.
  private mainPipelineLayout: GPUPipelineLayout | null = null;
  private shadowPipelineLayout: GPUPipelineLayout | null = null;
  private renderModule: GPUShaderModule | null = null;
  private shadowModule: GPUShaderModule | null = null;
  private readonly mainPipelines = new Map<string, GPURenderPipeline>();
  private barkShadowPipeline: GPURenderPipeline | null = null;
  private leafShadowPipeline: GPURenderPipeline | null = null;

  // Views (main + shadow), CPU chunking and frame state.
  private chunks: NaniteInstanceChunks;
  private readonly typeTable: Float32Array;
  private readonly mainView: ViewResources;
  private readonly shadowView: ViewResources;
  private readonly viewScratch: Float32Array;
  private readonly planeScratch: Float32Array;
  private readonly frustum: Frustum;
  private prepared = false;
  private shadowPrepared = false;

  // Async stats readback.
  private statsStaging: GPUBuffer | null = null;
  private statsBusy = false;
  private lastStats: NaniteStats = {
    barkClusters: 0,
    leafClusters: 0,
    barkTris: 0,
    leafTris: 0,
    instances: 0,
    items: 0,
    occluded: 0,
    occludedImpostors: 0,
  };

  constructor(device: GPUDevice, options: NaniteRendererOptions) {
    const label = options.label ?? 'wgsl-engine:nanite';
    this.device = device;
    this.label = label;
    this.errorThreshold = options.errorThreshold ?? NANITE_DEFAULT_TAU;
    this.maxDistance = options.maxDistance ?? 1e9;
    this.shadowEnabled = options.shadow?.enabled ?? true;
    this.shadowTauMul = options.shadow?.tauMultiplier ?? NANITE_SHADOW_TAU_MUL;

    const packed = packNaniteData(options.types, options.instances);
    this.packed = packed;
    const typeTable = packTypeUniforms(packed.types);
    this.typeTable = typeTable;
    // CPU chunking reads the same interleaved instance data as separate a/b views.
    const count = packed.instanceCount;
    const instA = new Float32Array(count * 4);
    const instB = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const base = i * NANITE_INSTANCE_FLOATS;
      instA.set(packed.instances.subarray(base, base + 4), i * 4);
      instB.set(packed.instances.subarray(base + 4, base + 8), i * 4);
    }
    this.chunks = new NaniteInstanceChunks(instA, instB, packed.types);

    const STORAGE = GPUBufferUsage.STORAGE;
    const COPY_DST = GPUBufferUsage.COPY_DST;
    const upload = (data: ArrayBufferView, usage: GPUBufferUsageFlags): GPUBuffer => {
      const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
      const buffer = device.createBuffer({ label: `${label}:buffer`, size, usage: usage | COPY_DST });
      device.queue.writeBuffer(buffer, 0, data);
      return buffer;
    };
    this.vtxBuffer = upload(packed.vtx, STORAGE);
    this.idxBuffer = upload(packed.idx, STORAGE);
    this.clusterBuffer = upload(packed.clusterData, STORAGE);
    this.instanceBuffer = upload(packed.instances, STORAGE);

    this.renderParamsData = new Float32Array(NANITE_MAX_TYPES * 12);
    this.renderParamsData.set(typeTable);
    this.renderParamsBuffer = device.createBuffer({
      label: `${label}:render-params`,
      size: this.renderParamsData.byteLength,
      usage: GPUBufferUsage.UNIFORM | COPY_DST,
    });
    device.queue.writeBuffer(this.renderParamsBuffer, 0, this.renderParamsData);

    this.leafIndexBuffer = upload(buildLeafIndex(), GPUBufferUsage.INDEX);

    this.barkTextureView = options.textures.bark.createView({
      label: `${label}:bark-view`,
      dimension: '2d-array',
    });
    this.leafTextureView = options.textures.leaf.createView({
      label: `${label}:leaf-view`,
      dimension: '2d-array',
    });
    this.sampler =
      options.textures.sampler ??
      device.createSampler({
        label: `${label}:sampler`,
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });

    // ---- compute layouts
    this.countersLayout = device.createBindGroupLayout({
      label: `${label}:counters-layout`,
      entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } }],
    });
    this.dispatchCountersLayout = device.createBindGroupLayout({
      label: `${label}:dispatch-layout`,
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    this.instanceLayout = device.createBindGroupLayout({
      label: `${label}:instance-layout`,
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    this.clusterLayout = device.createBindGroupLayout({
      label: `${label}:cluster-layout`,
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      ],
    });

    const computePipeline = (
      name: string,
      layout: GPUBindGroupLayout,
      code: string,
      entryPoint: string,
    ): GPUComputePipeline =>
      device.createComputePipeline({
        label: `${label}:${name}`,
        layout: device.createPipelineLayout({
          label: `${label}:${name}-layout`,
          bindGroupLayouts: [layout],
        }),
        compute: {
          module: device.createShaderModule({ label: `${label}:${name}-shader`, code }),
          entryPoint,
        },
      });

    this.resetPipeline = computePipeline('reset', this.dispatchCountersLayout, NANITE_RESET_WGSL, 'cs_reset');
    this.instancePipeline = computePipeline('instances', this.instanceLayout, NANITE_INSTANCES_WGSL, 'cs_instances');
    this.clampDispatchPipeline = computePipeline(
      'clamp-dispatch',
      this.dispatchCountersLayout,
      NANITE_CLAMP_DISPATCH_WGSL,
      'cs_clampDispatch',
    );
    this.clusterPipeline = computePipeline('clusters', this.clusterLayout, NANITE_CLUSTERS_WGSL, 'cs_clusters');
    this.clampDrawPipeline = computePipeline('clamp-draw', this.countersLayout, NANITE_CLAMP_DRAW_WGSL, 'cs_clampDraw');

    // ---- render data layout / bind group (group 1)
    this.dataLayout = device.createBindGroupLayout({
      label: `${label}:data-layout`,
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        {
          binding: 6,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float', viewDimension: '2d-array' },
        },
        {
          binding: 7,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float', viewDimension: '2d-array' },
        },
        { binding: 8, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.viewScratch = new Float32Array(NANITE_VIEW_UNIFORM_FLOATS);
    this.planeScratch = new Float32Array(24);
    this.frustum = new Frustum();
    this.mainView = this.createView(`${label}:main`);
    this.shadowView = this.createView(`${label}:shadow`);
    const dataBindGroup = (name: string, list: GPUBuffer): GPUBindGroup =>
      device.createBindGroup({
        label: `${label}:${name}:data-bind-group`,
        layout: this.dataLayout,
        entries: [
          { binding: 0, resource: { buffer: this.renderParamsBuffer } },
          { binding: 1, resource: { buffer: this.vtxBuffer } },
          { binding: 2, resource: { buffer: this.idxBuffer } },
          { binding: 3, resource: { buffer: this.clusterBuffer } },
          { binding: 4, resource: { buffer: this.instanceBuffer } },
          { binding: 5, resource: { buffer: list } },
          { binding: 6, resource: this.barkTextureView },
          { binding: 7, resource: this.leafTextureView },
          { binding: 8, resource: this.sampler },
        ],
      });
    this.mainDataBindGroup = dataBindGroup('main', this.mainView.list);
    this.shadowDataBindGroup = dataBindGroup('shadow', this.shadowView.list);

    this.info = {
      types: packed.types,
      totalClusters: packed.totalClusters,
      instanceCount: packed.instanceCount,
      maxHeight: packed.maxHeight,
      chunks: this.chunks.count,
    };
  }

  private createView(name: string): ViewResources {
    const device = this.device;
    const STORAGE = GPUBufferUsage.STORAGE;
    const uniform = device.createBuffer({
      label: `${name}:uniform`,
      size: NANITE_VIEW_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const dispatch = device.createBuffer({
      label: `${name}:dispatch`,
      size: 16,
      usage: STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(dispatch, 0, new Uint32Array([0, 1, 1, 0]));
    // Fixed capacities matching the shader constants (work items and bark/leaf lists).
    const itemsBuffer = device.createBuffer({
      label: `${name}:items`,
      size: (1 << 20) * 8,
      usage: STORAGE,
    });
    const list = device.createBuffer({
      label: `${name}:list`,
      size: (1 << 20) * 2 * 8,
      usage: STORAGE,
    });
    const counters = device.createBuffer({
      label: `${name}:counters`,
      size: NANITE_COUNTER_WORDS * 4,
      usage: STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    const initCounters = new Uint32Array(NANITE_COUNTER_WORDS);
    initCounters[NANITE_ARGS_BARK] = NANITE_GPU_MAX_TRIS * 3;
    initCounters[NANITE_ARGS_BARK + 1] = 0;
    initCounters[NANITE_ARGS_LEAF] = NANITE_GPU_MAX_TRIS * 3;
    initCounters[NANITE_ARGS_LEAF + 1] = 0;
    device.queue.writeBuffer(counters, 0, initCounters);

    const resetBindGroup = device.createBindGroup({
      label: `${name}:reset-bind-group`,
      layout: this.dispatchCountersLayout,
      entries: [
        { binding: 0, resource: { buffer: dispatch } },
        { binding: 1, resource: { buffer: counters } },
      ],
    });
    const clampDispatchBindGroup = device.createBindGroup({
      label: `${name}:clamp-dispatch-bind-group`,
      layout: this.dispatchCountersLayout,
      entries: [
        { binding: 0, resource: { buffer: dispatch } },
        { binding: 1, resource: { buffer: counters } },
      ],
    });
    const clampDrawBindGroup = device.createBindGroup({
      label: `${name}:clamp-draw-bind-group`,
      layout: this.countersLayout,
      entries: [{ binding: 0, resource: { buffer: counters } }],
    });
    const instanceBindGroup = device.createBindGroup({
      label: `${name}:instance-bind-group`,
      layout: this.instanceLayout,
      entries: [
        { binding: 0, resource: { buffer: uniform } },
        { binding: 1, resource: { buffer: this.clusterBuffer } },
        { binding: 2, resource: { buffer: this.instanceBuffer } },
        { binding: 3, resource: { buffer: counters } },
        { binding: 4, resource: { buffer: dispatch } },
        { binding: 5, resource: { buffer: itemsBuffer } },
      ],
    });
    const clusterBindGroup = device.createBindGroup({
      label: `${name}:cluster-bind-group`,
      layout: this.clusterLayout,
      entries: [
        { binding: 0, resource: { buffer: uniform } },
        { binding: 1, resource: { buffer: this.clusterBuffer } },
        { binding: 2, resource: { buffer: this.instanceBuffer } },
        { binding: 3, resource: { buffer: counters } },
        { binding: 5, resource: { buffer: list } },
        { binding: 6, resource: { buffer: itemsBuffer } },
      ],
    });
    return {
      uniform,
      dispatch,
      items: itemsBuffer,
      list,
      counters,
      resetBindGroup,
      clampDispatchBindGroup,
      clampDrawBindGroup,
      instanceBindGroup,
      clusterBindGroup,
      pairs: 0,
    };
  }

  /** Attaches the host Renderer's frame layouts; called by `renderer.setNanite()`. */
  bindHost(host: NaniteHostBinding): void {
    this.host = host;
    this.mainPipelineLayout = host.device.createPipelineLayout({
      label: 'wgsl-engine:nanite-main-layout',
      bindGroupLayouts: [host.frameBindGroupLayout, this.dataLayout],
    });
    this.shadowPipelineLayout = host.device.createPipelineLayout({
      label: 'wgsl-engine:nanite-shadow-layout',
      bindGroupLayouts: [host.shadowFrameBindGroupLayout, this.dataLayout],
    });
    this.mainPipelines.clear();
    this.barkShadowPipeline = null;
    this.leafShadowPipeline = null;
    this.prepared = false;
    this.shadowPrepared = false;
  }

  /** Detaches from the host Renderer (resources stay owned by this instance). */
  detachHost(): void {
    this.host = null;
    this.mainPipelineLayout = null;
    this.shadowPipelineLayout = null;
    this.mainPipelines.clear();
    this.barkShadowPipeline = null;
    this.leafShadowPipeline = null;
    this.prepared = false;
    this.shadowPrepared = false;
  }

  /** Sets the screen-space error threshold in pixels. */
  setErrorThreshold(pixels: number): void {
    this.errorThreshold = Math.max(0.05, pixels);
  }

  /** Sets the maximum camera distance for instance culling. */
  setMaxDistance(distance: number): void {
    this.maxDistance = Math.max(1e-3, distance);
  }

  /** Enables or disables the shadow view (still requires a directional shadow light). */
  setShadowEnabled(enabled: boolean): void {
    this.shadowEnabled = enabled;
  }

  /**
   * Replaces the instance list at runtime while reusing the uploaded type DAG
   * buffers, textures, pipelines and per-view compute resources. Only the
   * packed instance buffer, CPU chunks and instance-referencing bind groups
   * are rebuilt, so adding / removing / moving instances avoids re-uploading
   * geometry. Type indices are validated against the packed type table.
   */
  setInstances(instances: readonly NaniteInstanceSource[]): void {
    const packed = packNaniteInstances(this.packed.types, instances);
    const count = packed.instanceCount;
    const instA = new Float32Array(count * 4);
    const instB = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      const base = i * NANITE_INSTANCE_FLOATS;
      instA.set(packed.data.subarray(base, base + 4), i * 4);
      instB.set(packed.data.subarray(base + 4, base + 8), i * 4);
    }
    const nextChunks = new NaniteInstanceChunks(instA, instB, this.packed.types);
    const oldBuffer = this.instanceBuffer;
    const nextBuffer = this.device.createBuffer({
      label: `${this.label}:instances`,
      size: Math.max(4, Math.ceil(packed.data.byteLength / 4) * 4),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    if (packed.data.byteLength > 0) this.device.queue.writeBuffer(nextBuffer, 0, packed.data);

    this.instanceBuffer = nextBuffer;
    this.chunks = nextChunks;
    this.packed.instances = packed.data;
    this.packed.instanceCount = count;
    this.packed.maxHeight = packed.maxHeight;
    this.info.instanceCount = count;
    this.info.maxHeight = packed.maxHeight;
    this.info.chunks = nextChunks.count;
    this.recreateInstanceBindings();
    this.prepared = false;
    this.shadowPrepared = false;
    oldBuffer.destroy();
  }

  private recreateInstanceBindings(): void {
    const device = this.device;
    const instanceBuffer = this.instanceBuffer;
    const rebuildView = (name: string, view: ViewResources): void => {
      view.instanceBindGroup = device.createBindGroup({
        label: `${this.label}:${name}:instance-bind-group`,
        layout: this.instanceLayout,
        entries: [
          { binding: 0, resource: { buffer: view.uniform } },
          { binding: 1, resource: { buffer: this.clusterBuffer } },
          { binding: 2, resource: { buffer: instanceBuffer } },
          { binding: 3, resource: { buffer: view.counters } },
          { binding: 4, resource: { buffer: view.dispatch } },
          { binding: 5, resource: { buffer: view.items } },
        ],
      });
      view.clusterBindGroup = device.createBindGroup({
        label: `${this.label}:${name}:cluster-bind-group`,
        layout: this.clusterLayout,
        entries: [
          { binding: 0, resource: { buffer: view.uniform } },
          { binding: 1, resource: { buffer: this.clusterBuffer } },
          { binding: 2, resource: { buffer: instanceBuffer } },
          { binding: 3, resource: { buffer: view.counters } },
          { binding: 5, resource: { buffer: view.list } },
          { binding: 6, resource: { buffer: view.items } },
        ],
      });
    };
    rebuildView('main', this.mainView);
    rebuildView('shadow', this.shadowView);
    const makeDataBindGroup = (name: string, list: GPUBuffer): GPUBindGroup =>
      device.createBindGroup({
        label: `${this.label}:${name}:data-bind-group`,
        layout: this.dataLayout,
        entries: [
          { binding: 0, resource: { buffer: this.renderParamsBuffer } },
          { binding: 1, resource: { buffer: this.vtxBuffer } },
          { binding: 2, resource: { buffer: this.idxBuffer } },
          { binding: 3, resource: { buffer: this.clusterBuffer } },
          { binding: 4, resource: { buffer: instanceBuffer } },
          { binding: 5, resource: { buffer: list } },
          { binding: 6, resource: this.barkTextureView },
          { binding: 7, resource: this.leafTextureView },
          { binding: 8, resource: this.sampler },
        ],
      });
    this.mainDataBindGroup = makeDataBindGroup('main', this.mainView.list);
    this.shadowDataBindGroup = makeDataBindGroup('shadow', this.shadowView.list);
  }

  /**
   * Runs the per-frame GPU culling and cluster cut for the main view (and the
   * directional shadow view when supplied). Submits its own compute commands so
   * the draw arguments are visible to the shadow and main render passes.
   */
  prepareFrame(frame: NaniteFrameParams): void {
    const host = this.host;
    if (!host) {
      this.prepared = false;
      this.shadowPrepared = false;
      return;
    }
    const device = this.device;
    const projScale = frame.viewportHeight / (2 * Math.tan((frame.fov * Math.PI) / 360));
    const cam = frame.cameraPosition;

    this.frustum.setFromViewProjection(frame.viewProjection);
    this.frustum.copyPlanesTo(this.planeScratch);
    this.mainView.pairs = this.fillView(this.mainView, cam, projScale, this.errorThreshold);

    let shadowPairs = 0;
    if (frame.shadowViewProjection && this.shadowEnabled) {
      this.frustum.setFromViewProjection(frame.shadowViewProjection);
      this.frustum.copyPlanesTo(this.planeScratch);
      this.shadowView.pairs = this.fillView(
        this.shadowView,
        cam,
        projScale,
        this.errorThreshold * this.shadowTauMul,
      );
      shadowPairs = this.shadowView.pairs;
    }
    this.shadowPrepared = shadowPairs > 0;
    this.prepared = true;

    const encoder = device.createCommandEncoder({ label: 'wgsl-engine:nanite-cull' });
    const pass = encoder.beginComputePass({ label: 'wgsl-engine:nanite-cull-pass' });
    this.encodeViewCull(pass, this.mainView);
    if (this.shadowPrepared) this.encodeViewCull(pass, this.shadowView);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  private fillView(
    view: ViewResources,
    cam: { x: number; y: number; z: number },
    projScale: number,
    tau: number,
  ): number {
    const data = this.viewScratch;
    data.fill(0);
    data[0] = cam.x;
    data[1] = cam.y;
    data[2] = cam.z;
    data[3] = projScale;
    data[4] = tau;
    data[5] = this.maxDistance;
    data.set(this.planeScratch, 8);
    data.set(this.typeTable.subarray(0, VIEW_FLOATS_PER_HALF), VIEW_TYPES_OFFSET);
    const pairs = this.chunks.visible(
      this.planeScratch,
      cam.x,
      cam.y,
      cam.z,
      this.maxDistance,
      data.subarray(VIEW_CHUNKS_OFFSET, VIEW_CHUNKS_OFFSET + NANITE_MAX_CHUNKS * 2),
    );
    this.device.queue.writeBuffer(view.uniform, 0, data);
    return pairs;
  }

  private encodeViewCull(pass: GPUComputePassEncoder, view: ViewResources): void {
    const chunkGroupsPerChunk = NANITE_CHUNK / NANITE_GPU_WORKGROUP;
    pass.setPipeline(this.resetPipeline);
    pass.setBindGroup(0, view.resetBindGroup);
    pass.dispatchWorkgroups(1);

    pass.setPipeline(this.instancePipeline);
    pass.setBindGroup(0, view.instanceBindGroup);
    // Two chunks per vec4 pair; an odd trailing chunk is a zero-size placeholder.
    pass.dispatchWorkgroups(Math.max(1, view.pairs * 2 * chunkGroupsPerChunk), 1, 1);

    pass.setPipeline(this.clampDispatchPipeline);
    pass.setBindGroup(0, view.clampDispatchBindGroup);
    pass.dispatchWorkgroups(1);

    pass.setPipeline(this.clusterPipeline);
    pass.setBindGroup(0, view.clusterBindGroup);
    pass.dispatchWorkgroupsIndirect(view.dispatch, 0);

    pass.setPipeline(this.clampDrawPipeline);
    pass.setBindGroup(0, view.clampDrawBindGroup);
    pass.dispatchWorkgroups(1);
  }

  /**
   * Appends the nanite indirect draws to an open main color pass (called from
   * `encodeScenePass` through the `afterDraw` hook). The pass must already have
   * the Renderer's frame bind group layout at group 0.
   */
  encodeMain(pass: GPURenderPassEncoder, frameBindGroup: GPUBindGroup, colorFormat: GPUTextureFormat, sampleCount: 1 | 4): void {
    if (!this.prepared || !this.host) return;
    const bark = this.getMainPipeline('bark', colorFormat, sampleCount);
    const leaf = this.getMainPipeline('leaf', colorFormat, sampleCount);
    pass.setBindGroup(0, frameBindGroup);
    pass.setBindGroup(1, this.mainDataBindGroup);
    pass.setPipeline(bark);
    pass.drawIndirect(this.mainView.counters, NANITE_ARGS_BARK * 4);
    pass.setPipeline(leaf);
    pass.setIndexBuffer(this.leafIndexBuffer, 'uint16');
    pass.drawIndexedIndirect(this.mainView.counters, NANITE_ARGS_LEAF * 4);
  }

  /**
   * Adds a depth-load render pass with the nanite casters after the regular
   * shadow casters in the directional shadow map.
   */
  encodeShadow(encoder: GPUCommandEncoder, depthView: GPUTextureView, shadowFrameBindGroup: GPUBindGroup): void {
    if (!this.shadowPrepared || !this.host) return;
    const bark = this.getShadowPipeline('bark');
    const leaf = this.getShadowPipeline('leaf');
    const pass = encoder.beginRenderPass({
      label: 'wgsl-engine:nanite-shadow-pass',
      colorAttachments: [],
      depthStencilAttachment: {
        view: depthView,
        depthClearValue: 1.0,
        depthLoadOp: 'load',
        depthStoreOp: 'store',
      },
    });
    pass.setBindGroup(0, shadowFrameBindGroup);
    pass.setBindGroup(1, this.shadowDataBindGroup);
    pass.setPipeline(bark);
    pass.drawIndirect(this.shadowView.counters, NANITE_ARGS_BARK * 4);
    pass.setPipeline(leaf);
    pass.setIndexBuffer(this.leafIndexBuffer, 'uint16');
    pass.drawIndexedIndirect(this.shadowView.counters, NANITE_ARGS_LEAF * 4);
    pass.end();
  }

  private getRenderModule(): GPUShaderModule {
    if (!this.renderModule) {
      this.renderModule = this.device.createShaderModule({
        label: 'wgsl-engine:nanite-render',
        code: NANITE_RENDER_WGSL,
      });
    }
    return this.renderModule;
  }

  private getShadowModule(): GPUShaderModule {
    if (!this.shadowModule) {
      this.shadowModule = this.device.createShaderModule({
        label: 'wgsl-engine:nanite-shadow',
        code: NANITE_SHADOW_WGSL,
      });
    }
    return this.shadowModule;
  }

  private getMainPipeline(kind: 'bark' | 'leaf', colorFormat: GPUTextureFormat, sampleCount: 1 | 4): GPURenderPipeline {
    const key = `${kind}|${colorFormat}|${sampleCount}`;
    const cached = this.mainPipelines.get(key);
    if (cached) return cached;
    const host = this.host;
    if (!host || !this.mainPipelineLayout) {
      throw new Error('[wgsl-engine] NaniteRenderer.bindHost() must be called before rendering.');
    }
    const module = this.getRenderModule();
    const pipeline = this.device.createRenderPipeline({
      label: `wgsl-engine:nanite-main-${kind}`,
      layout: this.mainPipelineLayout,
      vertex: {
        module,
        entryPoint: kind === 'bark' ? 'vs_bark' : 'vs_leaf',
        buffers: [],
      },
      fragment: {
        module,
        entryPoint: kind === 'bark' ? 'fs_bark' : 'fs_leaf',
        targets: [{ format: colorFormat }],
      },
      primitive: {
        topology: 'triangle-list',
        cullMode: kind === 'bark' ? 'back' : 'none',
        frontFace: 'ccw',
      },
      depthStencil: {
        format: host.depthFormat,
        depthWriteEnabled: true,
        depthCompare: 'less',
      },
      multisample: { count: sampleCount },
    });
    this.mainPipelines.set(key, pipeline);
    return pipeline;
  }

  private getShadowPipeline(kind: 'bark' | 'leaf'): GPURenderPipeline {
    if (kind === 'bark' && this.barkShadowPipeline) return this.barkShadowPipeline;
    if (kind === 'leaf' && this.leafShadowPipeline) return this.leafShadowPipeline;
    const host = this.host;
    if (!host || !this.shadowPipelineLayout) {
      throw new Error('[wgsl-engine] NaniteRenderer.bindHost() must be called before rendering.');
    }
    const module = this.getShadowModule();
    const pipeline = this.device.createRenderPipeline({
      label: `wgsl-engine:nanite-shadow-${kind}`,
      layout: this.shadowPipelineLayout,
      vertex: {
        module,
        entryPoint: kind === 'bark' ? 'vs_bark_shadow' : 'vs_leaf_shadow',
        buffers: [],
      },
      fragment:
        kind === 'bark'
          ? undefined
          : {
              module,
              entryPoint: 'fs_leaf_shadow',
              targets: [],
            },
      primitive: {
        topology: 'triangle-list',
        cullMode: kind === 'bark' ? 'back' : 'none',
        frontFace: 'ccw',
      },
      depthStencil: {
        format: host.shadowDepthFormat,
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 2,
        depthBiasSlopeScale: 2,
      },
    });
    if (kind === 'bark') this.barkShadowPipeline = pipeline;
    else this.leafShadowPipeline = pipeline;
    return pipeline;
  }

  /**
   * Reads back the main view's counters (bark/leaf cluster and triangle counts,
   * emitting instance count, work items). Returns the previous stats while a
   * readback is already in flight.
   */
  async readStats(): Promise<NaniteStats> {
    if (this.statsBusy) return this.lastStats;
    this.statsBusy = true;
    try {
      if (!this.statsStaging) {
        this.statsStaging = this.device.createBuffer({
          label: 'wgsl-engine:nanite-stats-staging',
          size: NANITE_COUNTER_WORDS * 4,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });
      }
      const encoder = this.device.createCommandEncoder({ label: 'wgsl-engine:nanite-stats' });
      encoder.copyBufferToBuffer(this.mainView.counters, 0, this.statsStaging, 0, NANITE_COUNTER_WORDS * 4);
      this.device.queue.submit([encoder.finish()]);
      await this.statsStaging.mapAsync(GPUMapMode.READ);
      const words = new Uint32Array(this.statsStaging.getMappedRange().slice(0));
      this.statsStaging.unmap();
      this.lastStats = {
        barkClusters: words[NANITE_ARGS_BARK + 1],
        leafClusters: words[NANITE_ARGS_LEAF + 1],
        barkTris: words[NANITE_STATS_BASE],
        leafTris: words[NANITE_STATS_BASE + 1],
        instances: words[NANITE_STATS_BASE + 2],
        items: words[NANITE_ITEM_COUNT],
        occluded: words[NANITE_STATS_BASE + 3],
        occludedImpostors: words[NANITE_STATS_BASE + 4],
      };
      return this.lastStats;
    } finally {
      this.statsBusy = false;
    }
  }

  /** Releases all GPU buffers owned by the nanite renderer (textures stay owned by the caller). */
  destroy(): void {
    this.detachHost();
    this.vtxBuffer.destroy();
    this.idxBuffer.destroy();
    this.clusterBuffer.destroy();
    this.instanceBuffer.destroy();
    this.renderParamsBuffer.destroy();
    this.leafIndexBuffer.destroy();
    for (const view of [this.mainView, this.shadowView]) {
      view.uniform.destroy();
      view.dispatch.destroy();
      view.items.destroy();
      view.list.destroy();
      view.counters.destroy();
    }
    this.statsStaging?.destroy();
    this.statsStaging = null;
    this.renderModule = null;
    this.shadowModule = null;
    this.mainPipelines.clear();
    this.barkShadowPipeline = null;
    this.leafShadowPipeline = null;
  }
}

/** Shared leaf index buffer: triangle t maps to quad q = (t >> 1) * 4 corner slots (0,1,2) or (0,2,3). */
function buildLeafIndex(): Uint16Array {
  const indices = new Uint16Array(NANITE_GPU_MAX_TRIS * 3);
  for (let t = 0; t < NANITE_GPU_MAX_TRIS; t++) {
    const q = (t >> 1) * 4;
    const corners = (t & 1) === 0 ? [0, 1, 2] : [0, 2, 3];
    indices[t * 3] = q + corners[0];
    indices[t * 3 + 1] = q + corners[1];
    indices[t * 3 + 2] = q + corners[2];
  }
  return indices;
}

export { NANITE_DRAW_ARGS_BYTES };
