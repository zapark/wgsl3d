import type { ComputeKernel } from './ComputeKernel';

export interface ComputeDispatchOptions {
  /** Bind groups in group-index order (index 0, 1, …). */
  bindGroups?: readonly GPUBindGroup[];
  /** Workgroup counts: a single X count or `[x, y, z]` (omitted axes default to 1). */
  workgroups: number | readonly number[];
  label?: string;
}

function assertWorkgroupCount(value: number, axis: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`[wgsl-engine] dispatchWorkgroups ${axis} count must be a non-negative integer, got ${value}.`);
  }
  return value;
}

/**
 * Encodes one or more compute dispatches into a dedicated command encoder and
 * submits them in a single queue submission.
 */
export class ComputePass {
  private readonly device: GPUDevice;
  private readonly label: string;
  private encoder: GPUCommandEncoder | null = null;
  private pass: GPUComputePassEncoder | null = null;
  private submitted = false;

  constructor(device: GPUDevice, label = 'wgsl-engine:compute') {
    this.device = device;
    this.label = label;
  }

  get isSubmitted(): boolean {
    return this.submitted;
  }

  setPipeline(pipeline: GPUComputePipeline): this {
    this.begin().setPipeline(pipeline);
    return this;
  }

  setBindGroup(index: number, bindGroup: GPUBindGroup): this {
    if (!Number.isInteger(index) || index < 0) {
      throw new RangeError(`[wgsl-engine] Bind group index must be a non-negative integer, got ${index}.`);
    }
    this.begin().setBindGroup(index, bindGroup);
    return this;
  }

  dispatchWorkgroups(x: number, y = 1, z = 1): this {
    const cx = assertWorkgroupCount(x, 'x');
    const cy = assertWorkgroupCount(y, 'y');
    const cz = assertWorkgroupCount(z, 'z');
    this.begin().dispatchWorkgroups(cx, cy, cz);
    return this;
  }

  /** Ends the compute pass, finishes the command encoder and submits it to the device queue. */
  submit(): void {
    if (this.submitted) {
      throw new Error('[wgsl-engine] ComputePass has already been submitted.');
    }
    this.submitted = true;
    const pass = this.pass;
    const encoder = this.encoder;
    this.pass = null;
    this.encoder = null;
    if (!pass || !encoder) return;
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  private begin(): GPUComputePassEncoder {
    if (this.submitted) {
      throw new Error('[wgsl-engine] ComputePass has already been submitted.');
    }
    if (!this.pass) {
      this.encoder = this.device.createCommandEncoder({ label: `${this.label}:encoder` });
      this.pass = this.encoder.beginComputePass({ label: `${this.label}:pass` });
    }
    return this.pass;
  }
}

/** Encodes and submits a single dispatch of `kernel` in one call. */
export function runCompute(device: GPUDevice, kernel: ComputeKernel, options: ComputeDispatchOptions): void {
  const counts = typeof options.workgroups === 'number' ? [options.workgroups] : options.workgroups;
  if (counts.length < 1 || counts.length > 3) {
    throw new RangeError(`[wgsl-engine] workgroups must have 1 to 3 entries, got ${counts.length}.`);
  }
  const pass = new ComputePass(device, options.label);
  pass.setPipeline(kernel.pipeline);
  options.bindGroups?.forEach((bindGroup, index) => {
    pass.setBindGroup(index, bindGroup);
  });
  pass.dispatchWorkgroups(counts[0] ?? 1, counts[1] ?? 1, counts[2] ?? 1);
  pass.submit();
}
