import { createPipelineKey } from './pipelineKey';

export type PipelineDevice = Pick<GPUDevice, 'createRenderPipeline' | 'pushErrorScope' | 'popErrorScope'>;

/**
 * Caches GPURenderPipeline objects by structural descriptor so pipelines are
 * only created when something they depend on actually changes.
 */
export class PipelineCache {
  private readonly cache = new Map<string, GPURenderPipeline>();
  private readonly device: PipelineDevice;

  constructor(device: PipelineDevice) {
    this.device = device;
  }

  get size(): number {
    return this.cache.size;
  }

  has(descriptor: GPURenderPipelineDescriptor): boolean {
    return this.cache.has(createPipelineKey(descriptor));
  }

  get(descriptor: GPURenderPipelineDescriptor): GPURenderPipeline {
    const key = createPipelineKey(descriptor);
    const existing = this.cache.get(key);
    if (existing) return existing;

    this.device.pushErrorScope('validation');
    const pipeline = this.device.createRenderPipeline(descriptor);
    void this.device.popErrorScope().then((error) => {
      if (error) {
        // Validation errors arrive asynchronously; drop the broken pipeline so the next call retries.
        this.cache.delete(key);
        console.error(
          `[wgsl-engine] Failed to create render pipeline "${descriptor.label ?? 'unnamed'}": ${error.message}`,
        );
      }
    });
    this.cache.set(key, pipeline);
    return pipeline;
  }

  clear(): void {
    this.cache.clear();
  }
}
