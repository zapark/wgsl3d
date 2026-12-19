import { compileShaderModule } from '../shader/compileShaderModule';

export interface ComputeKernelOptions {
  /** Full WGSL module containing the compute entry point. */
  wgsl: string;
  /** Compute entry point name. Defaults to `'main'`. */
  entryPoint?: string;
  /** Explicit pipeline layout; omit to infer bind group layouts from the shader (`'auto'`). */
  layout?: GPUPipelineLayout | 'auto';
  /** Pipeline-overridable constants for `override` declarations. */
  constants?: Record<string, number>;
  label?: string;
}

/**
 * A compiled compute pipeline. Created asynchronously so WGSL compilation
 * errors are reported with line numbers through `compileShaderModule` and
 * pipeline validation errors reject the creation promise.
 */
export class ComputeKernel {
  readonly pipeline: GPUComputePipeline;
  readonly label: string;

  private readonly device: GPUDevice;

  private constructor(device: GPUDevice, pipeline: GPUComputePipeline, label: string) {
    this.device = device;
    this.pipeline = pipeline;
    this.label = label;
  }

  static async create(device: GPUDevice, options: ComputeKernelOptions): Promise<ComputeKernel> {
    if (typeof options.wgsl !== 'string' || options.wgsl.trim().length === 0) {
      throw new Error('[wgsl-engine] Compute kernel requires non-empty WGSL source.');
    }
    const label = options.label ?? 'wgsl-engine:compute-kernel';
    const module = await compileShaderModule(device, options.wgsl, { label: `${label}:module` });
    const descriptor: GPUComputePipelineDescriptor = {
      label: `${label}:pipeline`,
      layout: options.layout ?? 'auto',
      compute: {
        module,
        entryPoint: options.entryPoint ?? 'main',
        constants: options.constants,
      },
    };
    const pipeline = await device.createComputePipelineAsync(descriptor);
    return new ComputeKernel(device, pipeline, label);
  }

  /** Creates a bind group for `group` using the pipeline's layout (`getBindGroupLayout`). */
  createBindGroup(group: number, entries: readonly GPUBindGroupEntry[], label?: string): GPUBindGroup {
    if (!Number.isInteger(group) || group < 0) {
      throw new RangeError(`[wgsl-engine] Bind group index must be a non-negative integer, got ${group}.`);
    }
    const layout = this.pipeline.getBindGroupLayout(group);
    if (!layout) {
      throw new Error(`[wgsl-engine] Compute kernel "${this.label}" has no bind group layout for group ${group}.`);
    }
    return this.device.createBindGroup({
      label: label ?? `${this.label}:group-${group}`,
      layout,
      entries: [...entries],
    });
  }
}

/** Compiles a compute kernel and waits for WGSL diagnostics / pipeline creation. */
export async function createComputeKernel(device: GPUDevice, options: ComputeKernelOptions): Promise<ComputeKernel> {
  return ComputeKernel.create(device, options);
}
