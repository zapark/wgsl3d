import { createBuffer } from '../buffer/createBuffer';

export interface StorageBufferOptions {
  /** Extra usage flags on top of STORAGE | COPY_DST | COPY_SRC (for example `GPUBufferUsage.VERTEX`). */
  usage?: GPUBufferUsageFlags;
  label?: string;
}

export interface StorageBufferReadOptions {
  byteOffset?: number;
  byteLength?: number;
}

const BYTES_ALIGN = 4;

function align4(value: number): number {
  return Math.ceil(value / BYTES_ALIGN) * BYTES_ALIGN;
}

/**
 * GPU storage buffer for compute shaders. Created with STORAGE | COPY_DST |
 * COPY_SRC usage, seeded with initial data or zero-filled to `size` bytes,
 * writable from the CPU (`write`) and readable back through a staging copy (`read`).
 */
export class StorageBuffer {
  readonly buffer: GPUBuffer;
  /** Allocated buffer size in bytes (rounded up to a multiple of 4). */
  readonly size: number;

  private readonly device: GPUDevice;
  private readonly label: string;

  constructor(device: GPUDevice, dataOrSize: ArrayBufferView | number, options: StorageBufferOptions = {}) {
    this.device = device;
    this.label = options.label ?? 'wgsl-engine:storage';
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | (options.usage ?? 0);
    if (typeof dataOrSize === 'number') {
      if (!Number.isInteger(dataOrSize) || dataOrSize <= 0) {
        throw new RangeError(`[wgsl-engine] StorageBuffer size must be a positive integer, got ${dataOrSize}.`);
      }
      this.size = align4(dataOrSize);
      this.buffer = createBuffer(device, new Uint8Array(this.size), usage, this.label);
    } else {
      if (dataOrSize.byteLength === 0) {
        throw new RangeError('[wgsl-engine] StorageBuffer data must not be empty.');
      }
      this.size = align4(dataOrSize.byteLength);
      this.buffer = createBuffer(device, dataOrSize, usage, this.label);
    }
  }

  /** Uploads `data` at `byteOffset` (both must be 4-byte aligned and fit the buffer). */
  write(data: ArrayBufferView, byteOffset = 0): void {
    if (!Number.isInteger(byteOffset) || byteOffset < 0 || byteOffset % BYTES_ALIGN !== 0) {
      throw new RangeError(
        `[wgsl-engine] StorageBuffer.write byteOffset must be a non-negative multiple of 4, got ${byteOffset}.`,
      );
    }
    if (data.byteLength === 0 || data.byteLength % BYTES_ALIGN !== 0) {
      throw new RangeError(
        `[wgsl-engine] StorageBuffer.write data length must be a positive multiple of 4 bytes, got ${data.byteLength}.`,
      );
    }
    if (byteOffset + data.byteLength > this.size) {
      throw new RangeError(
        `[wgsl-engine] StorageBuffer.write overruns buffer (${byteOffset} + ${data.byteLength} > ${this.size}).`,
      );
    }
    this.device.queue.writeBuffer(this.buffer, byteOffset, data);
  }

  /** Copies the buffer (or a byte range of it) to a staging buffer and resolves with the bytes. */
  async read(options: StorageBufferReadOptions = {}): Promise<ArrayBuffer> {
    const byteOffset = options.byteOffset ?? 0;
    const byteLength = options.byteLength ?? this.size - byteOffset;
    if (!Number.isInteger(byteOffset) || byteOffset < 0 || byteOffset % BYTES_ALIGN !== 0) {
      throw new RangeError(
        `[wgsl-engine] StorageBuffer.read byteOffset must be a non-negative multiple of 4, got ${byteOffset}.`,
      );
    }
    if (!Number.isInteger(byteLength) || byteLength <= 0 || byteLength % BYTES_ALIGN !== 0) {
      throw new RangeError(
        `[wgsl-engine] StorageBuffer.read byteLength must be a positive multiple of 4, got ${byteLength}.`,
      );
    }
    if (byteOffset + byteLength > this.size) {
      throw new RangeError(
        `[wgsl-engine] StorageBuffer.read overruns buffer (${byteOffset} + ${byteLength} > ${this.size}).`,
      );
    }

    const { device } = this;
    const staging = device.createBuffer({
      label: `${this.label}:readback`,
      size: byteLength,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    let mapped = false;
    try {
      const encoder = device.createCommandEncoder({ label: `${this.label}:readback` });
      encoder.copyBufferToBuffer(this.buffer, byteOffset, staging, 0, byteLength);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      mapped = true;
      return staging.getMappedRange().slice(0, byteLength);
    } finally {
      if (mapped) staging.unmap();
      staging.destroy();
    }
  }

  destroy(): void {
    this.buffer.destroy();
  }
}
