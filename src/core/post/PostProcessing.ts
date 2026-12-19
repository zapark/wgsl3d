import { RenderTarget } from '../gpu/RenderTarget';
import type { PipelineCache } from '../pipeline/PipelineCache';
import {
  assembleCustomPostShader,
  assembleFullscreenFragmentShader,
  BLOOM_EXTRACT_FRAGMENT_WGSL,
  BLUR_FRAGMENT_WGSL,
  COMPOSITE_FRAGMENT_WGSL,
  FXAA_FRAGMENT_WGSL,
} from './shaders';

export type TonemapMode = 'none' | 'reinhard' | 'aces';

/**
 * User-provided fullscreen WGSL post pass. The shader must define
 * `@fragment fn fs_post(input: FullscreenOutput) -> @location(0) vec4<f32>`
 * and may read `sourceTexture`, `postSampler` and `params.values` (4 x vec4<f32>).
 */
export interface CustomPostPass {
  /** Optional name used in pipeline labels and error messages. */
  name?: string;
  /** Fragment WGSL; compiled once when the pass is added. */
  wgsl: string;
  /** Up to 16 scalar parameters packed row-major into `params.values`; read every frame. */
  params?: readonly number[];
}

export interface PostProcessingOptions {
  /** Defaults to true when the options object is provided. */
  enabled?: boolean;
  /** Enables the bright-pass + gaussian blur bloom chain. Defaults to true. */
  bloom?: boolean;
  /** Brightness above which pixels contribute to bloom. Defaults to 0.8. */
  bloomThreshold?: number;
  /** Bloom contribution added to the scene color. Defaults to 0.6. */
  bloomIntensity?: number;
  /** Horizontal + vertical blur pairs applied to the bloom buffer (clamped to 1..4). Defaults to 2. */
  bloomIterations?: number;
  /** Multiplies the combined HDR color before tonemapping. Defaults to 1. */
  exposure?: number;
  /** Tonemap curve applied to the HDR color. Defaults to `'aces'`. */
  tonemap?: TonemapMode;
  /** Applies an exact sRGB encode after tonemapping. Defaults to true. */
  gamma?: boolean;
  /** Enables the FXAA antialiasing pass after composite. Defaults to true. */
  fxaa?: boolean;
  /** Vignette darkening strength in 0..1 (0 = off). Defaults to 0. */
  vignette?: number;
  /** Film grain amount in 0..1 (0 = off). Defaults to 0. */
  grain?: number;
  /** Contrast multiplier around 0.5 (1 = neutral). Defaults to 1. */
  contrast?: number;
  /** Saturation multiplier (1 = neutral, 0 = grayscale). Defaults to 1. */
  saturation?: number;
  /** RGB tint multiplied into the graded color before contrast. Defaults to `[1, 1, 1]`. */
  tint?: readonly [number, number, number];
}

interface CustomPassEntry {
  pass: CustomPostPass;
  name: string;
  uniformBuffer: GPUBuffer;
  shaderModule: GPUShaderModule | null;
  pipelines: Map<GPUTextureFormat, GPURenderPipeline>;
  bindGroupA: GPUBindGroup | null;
  bindGroupB: GPUBindGroup | null;
}

const HDR_FORMAT: GPUTextureFormat = 'rgba16float';
const BLACK: GPUColor = { r: 0, g: 0, b: 0, a: 1 };
const MAX_BLOOM_ITERATIONS = 4;
const CUSTOM_PASS_PARAM_FLOATS = 16;
const COMPOSITE_PARAM_FLOATS = 16;

const TONEMAP_VALUES: Record<TonemapMode, number> = {
  none: 0,
  reinhard: 1,
  aces: 2,
};

/**
 * HDR bloom + tonemap + color grading chain with an optional FXAA pass and
 * user-provided fullscreen WGSL passes. The scene is rendered into an internal
 * `rgba16float` target (`sceneTarget`); bloom bright-pass, separable gaussian
 * blur, composite, custom passes and FXAA run as fullscreen triangle passes.
 * When FXAA or custom passes are active the composite result ping-pongs through
 * two full-size `rgba16float` chain targets before the final pass writes the
 * destination.
 */
export class PostProcessing {
  enabled: boolean;
  bloom: boolean;
  bloomThreshold: number;
  bloomIntensity: number;
  bloomIterations: number;
  exposure: number;
  tonemap: TonemapMode;
  gamma: boolean;
  /** FXAA antialiasing pass after composite and custom passes. Defaults to true. */
  fxaa: boolean;
  /** Vignette darkening strength in 0..1. Defaults to 0. */
  vignette: number;
  /** Film grain amount in 0..1. Defaults to 0. */
  grain: number;
  /** Contrast multiplier around 0.5. Defaults to 1. */
  contrast: number;
  /** Saturation multiplier. Defaults to 1. */
  saturation: number;
  /** RGB tint multiplied into the graded color. Defaults to `[1, 1, 1]`. */
  tint: [number, number, number];
  /** Seed for the grain noise pattern; set to the frame time for deterministic animation. Defaults to 0. */
  time: number;

  /** Internal HDR scene target; sized to the output by `prepare()`. */
  readonly sceneTarget: RenderTarget;

  private readonly device: GPUDevice;
  private readonly pipelines: PipelineCache;
  private readonly singleBindGroupLayout: GPUBindGroupLayout;
  private readonly compositeBindGroupLayout: GPUBindGroupLayout;
  private readonly singlePipelineLayout: GPUPipelineLayout;
  private readonly compositePipelineLayout: GPUPipelineLayout;
  private readonly sampler: GPUSampler;
  private readonly extractUniformBuffer: GPUBuffer;
  private readonly blurHUniformBuffer: GPUBuffer;
  private readonly blurVUniformBuffer: GPUBuffer;
  private readonly compositeUniformBuffer: GPUBuffer;
  private readonly fxaaUniformBuffer: GPUBuffer;
  private readonly extractParams = new Float32Array(4);
  private readonly blurHParams = new Float32Array(4);
  private readonly blurVParams = new Float32Array(4);
  private readonly compositeParams = new Float32Array(COMPOSITE_PARAM_FLOATS);
  private readonly fxaaParams = new Float32Array(4);

  private bloomTextureA: GPUTexture | null = null;
  private bloomTextureB: GPUTexture | null = null;
  private bloomAView: GPUTextureView | null = null;
  private bloomBView: GPUTextureView | null = null;
  private extractBindGroup: GPUBindGroup | null = null;
  private blurHBindGroup: GPUBindGroup | null = null;
  private blurVBindGroup: GPUBindGroup | null = null;
  private compositeBindGroup: GPUBindGroup | null = null;

  private chainTextureA: GPUTexture | null = null;
  private chainTextureB: GPUTexture | null = null;
  private chainAView: GPUTextureView | null = null;
  private chainBView: GPUTextureView | null = null;
  private chainWidth = 0;
  private chainHeight = 0;
  private fxaaBindGroupA: GPUBindGroup | null = null;
  private fxaaBindGroupB: GPUBindGroup | null = null;

  private readonly customPassesList: CustomPassEntry[] = [];
  private nextCustomPassId = 0;

  private extractShaderModule: GPUShaderModule | null = null;
  private blurShaderModule: GPUShaderModule | null = null;
  private compositeShaderModule: GPUShaderModule | null = null;
  private fxaaShaderModule: GPUShaderModule | null = null;
  private extractPipeline: GPURenderPipeline | null = null;
  private blurPipeline: GPURenderPipeline | null = null;
  private readonly compositePipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
  private readonly fxaaPipelines = new Map<GPUTextureFormat, GPURenderPipeline>();

  constructor(device: GPUDevice, pipelines: PipelineCache, options: PostProcessingOptions = {}) {
    this.device = device;
    this.pipelines = pipelines;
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

    this.sceneTarget = new RenderTarget(device, {
      width: 1,
      height: 1,
      format: HDR_FORMAT,
      label: 'wgsl-engine:hdr-target',
    });

    this.singleBindGroupLayout = device.createBindGroupLayout({
      label: 'wgsl-engine:post-texture-layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.compositeBindGroupLayout = device.createBindGroupLayout({
      label: 'wgsl-engine:post-composite-layout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.singlePipelineLayout = device.createPipelineLayout({
      label: 'wgsl-engine:post-pipeline-layout',
      bindGroupLayouts: [this.singleBindGroupLayout],
    });
    this.compositePipelineLayout = device.createPipelineLayout({
      label: 'wgsl-engine:post-composite-pipeline-layout',
      bindGroupLayouts: [this.compositeBindGroupLayout],
    });

    this.sampler = device.createSampler({
      label: 'wgsl-engine:post-sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    this.extractUniformBuffer = this.createUniformBuffer('wgsl-engine:post-extract-uniforms');
    this.blurHUniformBuffer = this.createUniformBuffer('wgsl-engine:post-blur-h-uniforms');
    this.blurVUniformBuffer = this.createUniformBuffer('wgsl-engine:post-blur-v-uniforms');
    this.compositeUniformBuffer = this.createUniformBuffer('wgsl-engine:post-composite-uniforms', COMPOSITE_PARAM_FLOATS * 4);
    this.fxaaUniformBuffer = this.createUniformBuffer('wgsl-engine:post-fxaa-uniforms');
  }

  /** Registered custom post passes in execution order. */
  get customPasses(): readonly CustomPostPass[] {
    return this.customPassesList.map((entry) => entry.pass);
  }

  /**
   * Registers a fullscreen WGSL pass that runs after composite and before FXAA.
   * Its WGSL is compiled lazily on the next render; remove and re-add the pass
   * to change the shader source.
   */
  addCustomPass(pass: CustomPostPass): void {
    if (!pass || typeof pass.wgsl !== 'string' || pass.wgsl.trim().length === 0) {
      throw new Error('[wgsl-engine] Custom post pass WGSL must be a non-empty string.');
    }
    const params = pass.params ?? [];
    if (params.length > CUSTOM_PASS_PARAM_FLOATS) {
      throw new Error(
        `[wgsl-engine] Custom post pass accepts at most ${CUSTOM_PASS_PARAM_FLOATS} params, got ${params.length}.`,
      );
    }
    for (const value of params) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error('[wgsl-engine] Custom post pass params must be finite numbers.');
      }
    }
    const id = this.nextCustomPassId + 1;
    this.nextCustomPassId = id;
    const name = pass.name && pass.name.trim().length > 0 ? pass.name.trim() : `custom-${id}`;
    const entry: CustomPassEntry = {
      pass,
      name,
      uniformBuffer: this.createUniformBuffer(
        `wgsl-engine:post-custom-uniforms:${name}`,
        CUSTOM_PASS_PARAM_FLOATS * 4,
      ),
      shaderModule: null,
      pipelines: new Map(),
      bindGroupA: null,
      bindGroupB: null,
    };
    this.customPassesList.push(entry);
  }

  /** Removes a previously added custom pass. Returns true when it was registered. */
  removeCustomPass(pass: CustomPostPass): boolean {
    const index = this.customPassesList.findIndex((entry) => entry.pass === pass);
    if (index < 0) return false;
    const [entry] = this.customPassesList.splice(index, 1);
    entry.uniformBuffer.destroy();
    return true;
  }

  /** Removes every custom post pass. */
  clearCustomPasses(): void {
    for (const entry of this.customPassesList) entry.uniformBuffer.destroy();
    this.customPassesList.length = 0;
  }

  /**
   * Resizes internal targets to the output size (HDR target at full size,
   * bloom buffers at half size, chain ping-pong targets at full size when
   * needed), rebuilds texture bind groups when needed and writes the per-frame
   * post uniforms.
   */
  prepare(width: number, height: number, _outputFormat: GPUTextureFormat): void {
    const targetWidth = clampSize(width);
    const targetHeight = clampSize(height);
    const resized = this.sceneTarget.resize(targetWidth, targetHeight);
    if (resized || !this.bloomTextureA || !this.bloomTextureB) {
      this.rebuildBloomTargets(
        Math.max(1, Math.floor(targetWidth / 2)),
        Math.max(1, Math.floor(targetHeight / 2)),
      );
    }
    if (this.chainActive()) {
      if (
        resized ||
        !this.chainTextureA ||
        !this.chainTextureB ||
        this.chainWidth !== targetWidth ||
        this.chainHeight !== targetHeight
      ) {
        this.rebuildChainTargets(targetWidth, targetHeight);
      }
    }

    const threshold = Number.isFinite(this.bloomThreshold) ? this.bloomThreshold : 0;
    this.extractParams.set([threshold, 0, 0, 0]);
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
    this.device.queue.writeBuffer(this.extractUniformBuffer, 0, this.extractParams);
    this.device.queue.writeBuffer(this.compositeUniformBuffer, 0, this.compositeParams);
    this.device.queue.writeBuffer(this.fxaaUniformBuffer, 0, this.fxaaParams);

    for (const entry of this.customPassesList) {
      const values = new Float32Array(CUSTOM_PASS_PARAM_FLOATS);
      const source = entry.pass.params ?? [];
      for (let i = 0; i < Math.min(source.length, CUSTOM_PASS_PARAM_FLOATS); i += 1) {
        const value = source[i];
        values[i] = typeof value === 'number' && Number.isFinite(value) ? value : 0;
      }
      this.device.queue.writeBuffer(entry.uniformBuffer, 0, values);
    }
  }

  /**
   * Runs the bloom chain into the internal buffers, composites scene + bloom +
   * tonemap + color grade, then runs custom passes and FXAA into
   * `destinationView` when active. `prepare()` must be called first for the
   * current frame/size.
   */
  render(destinationView: GPUTextureView, outputFormat: GPUTextureFormat): void {
    const chained = this.chainActive();
    if (chained && (!this.chainAView || !this.chainBView)) {
      throw new Error(
        '[wgsl-engine] PostProcessing.prepare() must be called before render() when FXAA or custom passes are active.',
      );
    }
    const encoder = this.device.createCommandEncoder({ label: 'wgsl-engine:post' });

    if (this.bloom) {
      const extractPass = encoder.beginRenderPass({
        label: 'wgsl-engine:post-extract',
        colorAttachments: [
          { view: this.bloomAView!, clearValue: BLACK, loadOp: 'clear', storeOp: 'store' },
        ],
      });
      extractPass.setBindGroup(0, this.extractBindGroup!);
      extractPass.setPipeline(this.getExtractPipeline());
      extractPass.draw(3);
      extractPass.end();

      const blurPipeline = this.getBlurPipeline();
      const iterations = this.effectiveBloomIterations();
      for (let i = 0; i < iterations; i += 1) {
        const horizontal = encoder.beginRenderPass({
          label: 'wgsl-engine:post-blur-h',
          colorAttachments: [
            { view: this.bloomBView!, clearValue: BLACK, loadOp: 'clear', storeOp: 'store' },
          ],
        });
        horizontal.setBindGroup(0, this.blurHBindGroup!);
        horizontal.setPipeline(blurPipeline);
        horizontal.draw(3);
        horizontal.end();

        const vertical = encoder.beginRenderPass({
          label: 'wgsl-engine:post-blur-v',
          colorAttachments: [
            { view: this.bloomAView!, clearValue: BLACK, loadOp: 'clear', storeOp: 'store' },
          ],
        });
        vertical.setBindGroup(0, this.blurVBindGroup!);
        vertical.setPipeline(blurPipeline);
        vertical.draw(3);
        vertical.end();
      }
    }

    const compositePass = encoder.beginRenderPass({
      label: 'wgsl-engine:post-composite',
      colorAttachments: [
        {
          view: chained ? this.chainAView! : destinationView,
          clearValue: BLACK,
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    compositePass.setBindGroup(0, this.compositeBindGroup!);
    compositePass.setPipeline(this.getCompositePipeline(chained ? HDR_FORMAT : outputFormat));
    compositePass.draw(3);
    compositePass.end();

    if (chained) {
      this.encodeChainPasses(encoder, destinationView, outputFormat);
    }

    this.device.queue.submit([encoder.finish()]);
  }

  destroy(): void {
    this.sceneTarget.destroy();
    this.bloomTextureA?.destroy();
    this.bloomTextureA = null;
    this.bloomTextureB?.destroy();
    this.bloomTextureB = null;
    this.bloomAView = null;
    this.bloomBView = null;
    this.chainTextureA?.destroy();
    this.chainTextureA = null;
    this.chainTextureB?.destroy();
    this.chainTextureB = null;
    this.chainAView = null;
    this.chainBView = null;
    this.chainWidth = 0;
    this.chainHeight = 0;
    this.extractBindGroup = null;
    this.blurHBindGroup = null;
    this.blurVBindGroup = null;
    this.compositeBindGroup = null;
    this.fxaaBindGroupA = null;
    this.fxaaBindGroupB = null;
    this.extractUniformBuffer.destroy();
    this.blurHUniformBuffer.destroy();
    this.blurVUniformBuffer.destroy();
    this.compositeUniformBuffer.destroy();
    this.fxaaUniformBuffer.destroy();
    this.clearCustomPasses();
    this.extractPipeline = null;
    this.blurPipeline = null;
    this.compositePipelines.clear();
    this.fxaaPipelines.clear();
  }

  private chainActive(): boolean {
    return this.fxaa || this.customPassesList.length > 0;
  }

  private encodeChainPasses(
    encoder: GPUCommandEncoder,
    destinationView: GPUTextureView,
    outputFormat: GPUTextureFormat,
  ): void {
    const stages: Array<{ kind: 'custom'; entry: CustomPassEntry } | { kind: 'fxaa' }> = [];
    for (const entry of this.customPassesList) stages.push({ kind: 'custom', entry });
    if (this.fxaa) stages.push({ kind: 'fxaa' });

    for (let i = 0; i < stages.length; i += 1) {
      const stage = stages[i];
      const sourceSlot: 'A' | 'B' = i % 2 === 0 ? 'A' : 'B';
      const last = i === stages.length - 1;
      const destView = last ? destinationView : i % 2 === 0 ? this.chainBView! : this.chainAView!;
      const destFormat = last ? outputFormat : HDR_FORMAT;

      if (stage.kind === 'custom') {
        const { entry } = stage;
        const pass = encoder.beginRenderPass({
          label: `wgsl-engine:post-custom:${entry.name}`,
          colorAttachments: [{ view: destView, clearValue: BLACK, loadOp: 'clear', storeOp: 'store' }],
        });
        pass.setBindGroup(0, this.getCustomBindGroup(entry, sourceSlot));
        pass.setPipeline(this.getCustomPipeline(entry, destFormat));
        pass.draw(3);
        pass.end();
        continue;
      }

      const pass = encoder.beginRenderPass({
        label: 'wgsl-engine:post-fxaa',
        colorAttachments: [{ view: destView, clearValue: BLACK, loadOp: 'clear', storeOp: 'store' }],
      });
      pass.setBindGroup(0, sourceSlot === 'A' ? this.fxaaBindGroupA! : this.fxaaBindGroupB!);
      pass.setPipeline(this.getFxaaPipeline(destFormat));
      pass.draw(3);
      pass.end();
    }
  }

  private rebuildBloomTargets(bloomWidth: number, bloomHeight: number): void {
    this.bloomTextureA?.destroy();
    this.bloomTextureB?.destroy();
    this.bloomTextureA = this.createHdrTexture('wgsl-engine:bloom-a', bloomWidth, bloomHeight);
    this.bloomTextureB = this.createHdrTexture('wgsl-engine:bloom-b', bloomWidth, bloomHeight);
    this.bloomAView = this.bloomTextureA.createView();
    this.bloomBView = this.bloomTextureB.createView();

    this.blurHParams.set([1 / bloomWidth, 0, 0, 0]);
    this.blurVParams.set([0, 1 / bloomHeight, 0, 0]);
    this.device.queue.writeBuffer(this.blurHUniformBuffer, 0, this.blurHParams);
    this.device.queue.writeBuffer(this.blurVUniformBuffer, 0, this.blurVParams);

    const sceneView = this.sceneTarget.view;
    this.extractBindGroup = this.device.createBindGroup({
      label: 'wgsl-engine:post-extract-bind-group',
      layout: this.singleBindGroupLayout,
      entries: [
        { binding: 0, resource: sceneView },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: { buffer: this.extractUniformBuffer } },
      ],
    });
    this.blurHBindGroup = this.device.createBindGroup({
      label: 'wgsl-engine:post-blur-h-bind-group',
      layout: this.singleBindGroupLayout,
      entries: [
        { binding: 0, resource: this.bloomAView },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: { buffer: this.blurHUniformBuffer } },
      ],
    });
    this.blurVBindGroup = this.device.createBindGroup({
      label: 'wgsl-engine:post-blur-v-bind-group',
      layout: this.singleBindGroupLayout,
      entries: [
        { binding: 0, resource: this.bloomBView },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: { buffer: this.blurVUniformBuffer } },
      ],
    });
    this.compositeBindGroup = this.device.createBindGroup({
      label: 'wgsl-engine:post-composite-bind-group',
      layout: this.compositeBindGroupLayout,
      entries: [
        { binding: 0, resource: sceneView },
        { binding: 1, resource: this.bloomAView },
        { binding: 2, resource: this.sampler },
        { binding: 3, resource: { buffer: this.compositeUniformBuffer } },
      ],
    });
  }

  private rebuildChainTargets(width: number, height: number): void {
    this.chainTextureA?.destroy();
    this.chainTextureB?.destroy();
    this.chainTextureA = this.createHdrTexture('wgsl-engine:post-chain-a', width, height);
    this.chainTextureB = this.createHdrTexture('wgsl-engine:post-chain-b', width, height);
    this.chainAView = this.chainTextureA.createView();
    this.chainBView = this.chainTextureB.createView();
    this.chainWidth = width;
    this.chainHeight = height;

    this.fxaaBindGroupA = this.createSingleBindGroup('wgsl-engine:post-fxaa-bind-group', this.chainAView, this.fxaaUniformBuffer);
    this.fxaaBindGroupB = this.createSingleBindGroup('wgsl-engine:post-fxaa-bind-group', this.chainBView, this.fxaaUniformBuffer);
    for (const entry of this.customPassesList) {
      entry.bindGroupA = null;
      entry.bindGroupB = null;
    }
  }

  private createSingleBindGroup(label: string, sourceView: GPUTextureView, uniformBuffer: GPUBuffer): GPUBindGroup {
    return this.device.createBindGroup({
      label,
      layout: this.singleBindGroupLayout,
      entries: [
        { binding: 0, resource: sourceView },
        { binding: 1, resource: this.sampler },
        { binding: 2, resource: { buffer: uniformBuffer } },
      ],
    });
  }

  private getCustomBindGroup(entry: CustomPassEntry, slot: 'A' | 'B'): GPUBindGroup {
    if (slot === 'A') {
      entry.bindGroupA ??= this.createSingleBindGroup(
        `wgsl-engine:post-custom-bind-group:${entry.name}`,
        this.chainAView!,
        entry.uniformBuffer,
      );
      return entry.bindGroupA;
    }
    entry.bindGroupB ??= this.createSingleBindGroup(
      `wgsl-engine:post-custom-bind-group:${entry.name}`,
      this.chainBView!,
      entry.uniformBuffer,
    );
    return entry.bindGroupB;
  }

  private getCustomPipeline(entry: CustomPassEntry, destFormat: GPUTextureFormat): GPURenderPipeline {
    let pipeline = entry.pipelines.get(destFormat);
    if (pipeline) return pipeline;
    if (!entry.shaderModule) {
      entry.shaderModule = this.device.createShaderModule({
        label: `wgsl-engine:post-custom:${entry.name}`,
        code: assembleCustomPostShader(entry.pass.wgsl),
      });
    }
    pipeline = this.pipelines.get({
      label: `wgsl-engine:post-custom:${entry.name}:${destFormat}`,
      layout: this.singlePipelineLayout,
      vertex: { module: entry.shaderModule, entryPoint: 'vs_fullscreen' },
      fragment: { module: entry.shaderModule, entryPoint: 'fs_post', targets: [{ format: destFormat }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    entry.pipelines.set(destFormat, pipeline);
    return pipeline;
  }

  private getFxaaPipeline(destFormat: GPUTextureFormat): GPURenderPipeline {
    let pipeline = this.fxaaPipelines.get(destFormat);
    if (pipeline) return pipeline;
    const module = this.getFxaaShaderModule();
    pipeline = this.pipelines.get({
      label: `wgsl-engine:post-fxaa:${destFormat}`,
      layout: this.singlePipelineLayout,
      vertex: { module, entryPoint: 'vs_fullscreen' },
      fragment: { module, entryPoint: 'fs_fxaa', targets: [{ format: destFormat }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    this.fxaaPipelines.set(destFormat, pipeline);
    return pipeline;
  }

  private getExtractPipeline(): GPURenderPipeline {
    if (this.extractPipeline) return this.extractPipeline;
    const module = this.getExtractShaderModule();
    this.extractPipeline = this.pipelines.get({
      label: 'wgsl-engine:post-extract',
      layout: this.singlePipelineLayout,
      vertex: { module, entryPoint: 'vs_fullscreen' },
      fragment: { module, entryPoint: 'fs_extract', targets: [{ format: HDR_FORMAT }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    return this.extractPipeline;
  }

  private getBlurPipeline(): GPURenderPipeline {
    if (this.blurPipeline) return this.blurPipeline;
    const module = this.getBlurShaderModule();
    this.blurPipeline = this.pipelines.get({
      label: 'wgsl-engine:post-blur',
      layout: this.singlePipelineLayout,
      vertex: { module, entryPoint: 'vs_fullscreen' },
      fragment: { module, entryPoint: 'fs_blur', targets: [{ format: HDR_FORMAT }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    return this.blurPipeline;
  }

  private getCompositePipeline(outputFormat: GPUTextureFormat): GPURenderPipeline {
    let pipeline = this.compositePipelines.get(outputFormat);
    if (pipeline) return pipeline;
    const module = this.getCompositeShaderModule();
    pipeline = this.pipelines.get({
      label: `wgsl-engine:post-composite:${outputFormat}`,
      layout: this.compositePipelineLayout,
      vertex: { module, entryPoint: 'vs_fullscreen' },
      fragment: { module, entryPoint: 'fs_composite', targets: [{ format: outputFormat }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    this.compositePipelines.set(outputFormat, pipeline);
    return pipeline;
  }

  private getExtractShaderModule(): GPUShaderModule {
    if (!this.extractShaderModule) {
      this.extractShaderModule = this.device.createShaderModule({
        label: 'wgsl-engine:post-extract',
        code: assembleFullscreenFragmentShader(BLOOM_EXTRACT_FRAGMENT_WGSL),
      });
    }
    return this.extractShaderModule;
  }

  private getBlurShaderModule(): GPUShaderModule {
    if (!this.blurShaderModule) {
      this.blurShaderModule = this.device.createShaderModule({
        label: 'wgsl-engine:post-blur',
        code: assembleFullscreenFragmentShader(BLUR_FRAGMENT_WGSL),
      });
    }
    return this.blurShaderModule;
  }

  private getCompositeShaderModule(): GPUShaderModule {
    if (!this.compositeShaderModule) {
      this.compositeShaderModule = this.device.createShaderModule({
        label: 'wgsl-engine:post-composite',
        code: assembleFullscreenFragmentShader(COMPOSITE_FRAGMENT_WGSL),
      });
    }
    return this.compositeShaderModule;
  }

  private getFxaaShaderModule(): GPUShaderModule {
    if (!this.fxaaShaderModule) {
      this.fxaaShaderModule = this.device.createShaderModule({
        label: 'wgsl-engine:post-fxaa',
        code: assembleFullscreenFragmentShader(FXAA_FRAGMENT_WGSL),
      });
    }
    return this.fxaaShaderModule;
  }

  private effectiveBloomIterations(): number {
    if (!Number.isFinite(this.bloomIterations)) return 1;
    return Math.min(MAX_BLOOM_ITERATIONS, Math.max(1, Math.floor(this.bloomIterations)));
  }

  private createHdrTexture(label: string, width: number, height: number): GPUTexture {
    return this.device.createTexture({
      label,
      size: [width, height],
      format: HDR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
  }

  private createUniformBuffer(label: string, size = 16): GPUBuffer {
    return this.device.createBuffer({
      label,
      size,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }
}

function clampSize(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.floor(value));
}
