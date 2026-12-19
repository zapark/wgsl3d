import { beforeAll, describe, expect, it } from 'vitest';
import { createBuffer } from '../src/core/buffer/createBuffer';
import { Geometry } from '../src/core/buffer/Geometry';

function ensureGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.GPUBufferUsage ??= {
    MAP_READ: 1,
    MAP_WRITE: 2,
    COPY_SRC: 4,
    COPY_DST: 8,
    INDEX: 16,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
    INDIRECT: 256,
    QUERY_RESOLVE: 512,
  };
}

interface FakeBuffer {
  descriptor: GPUBufferDescriptor;
  bytes: Uint8Array;
  unmapped: boolean;
  destroyed: boolean;
}

function createFakeDevice(): { device: GPUDevice; buffers: FakeBuffer[] } {
  const buffers: FakeBuffer[] = [];
  const device = {
    createBuffer(descriptor: GPUBufferDescriptor) {
      const record: FakeBuffer = {
        descriptor,
        bytes: new Uint8Array(descriptor.size ?? 0),
        unmapped: false,
        destroyed: false,
      };
      buffers.push(record);
      const buffer = {
        getMappedRange: () => record.bytes.buffer,
        unmap: () => {
          record.unmapped = true;
        },
        destroy: () => {
          record.destroyed = true;
        },
      };
      return buffer as unknown as GPUBuffer;
    },
  };
  return { device: device as unknown as GPUDevice, buffers };
}

beforeAll(() => ensureGlobals());

describe('createBuffer', () => {
  it('uploads the view bytes with COPY_DST and VERTEX usage through mappedAtCreation', () => {
    const { device, buffers } = createFakeDevice();
    const data = new Float32Array([1, -2, 3.5]);
    createBuffer(device, data, GPUBufferUsage.VERTEX);

    expect(buffers).toHaveLength(1);
    const [buffer] = buffers;
    expect(buffer.descriptor.size).toBe(12);
    expect(buffer.descriptor.mappedAtCreation).toBe(true);
    expect(buffer.descriptor.usage).toBe(GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST);
    expect(buffer.unmapped).toBe(true);
    expect(Array.from(new Float32Array(buffer.bytes.buffer, 0, 3))).toEqual([1, -2, 3.5]);
  });

  it('rounds sizes up to 4 bytes and copies only the byte offset/length of the view', () => {
    const { device, buffers } = createFakeDevice();
    const backing = new Uint8Array([9, 9, 7, 8, 9, 9]);
    const view = new Uint8Array(backing.buffer, 2, 2);
    createBuffer(device, view, GPUBufferUsage.INDEX, 'odd');

    const [buffer] = buffers;
    expect(buffer.descriptor.label).toBe('odd');
    expect(buffer.descriptor.size).toBe(4);
    expect(Array.from(buffer.bytes)).toEqual([7, 8, 0, 0]);
  });

  it('uses a minimum size of 4 bytes for empty data', () => {
    const { device, buffers } = createFakeDevice();
    createBuffer(device, new Uint8Array(0), GPUBufferUsage.INDEX);
    expect(buffers[0].descriptor.size).toBe(4);
  });
});

describe('Geometry', () => {
  const vertices = new Float32Array(2 * 11).fill(1);
  const indices = new Uint16Array([0, 1, 0]);

  it('exposes a 44-byte interleaved layout with position/normal/color/uv attributes', () => {
    expect(Geometry.vertexLayout.arrayStride).toBe(44);
    expect(Geometry.vertexLayout.attributes).toEqual([
      { shaderLocation: 0, offset: 0, format: 'float32x3' },
      { shaderLocation: 1, offset: 12, format: 'float32x3' },
      { shaderLocation: 2, offset: 24, format: 'float32x3' },
      { shaderLocation: 3, offset: 36, format: 'float32x2' },
    ]);
  });

  it('creates vertex/index buffers with counts, format and labels', () => {
    const { device, buffers } = createFakeDevice();
    const geometry = new Geometry(device, { vertices, indices, label: 'quad' });

    expect(geometry.vertexCount).toBe(2);
    expect(geometry.indexCount).toBe(3);
    expect(geometry.indexFormat).toBe('uint16');
    expect(geometry.vertexBuffer).toBeDefined();
    expect(geometry.indexBuffer).toBeDefined();

    const [vertexBuffer, indexBuffer] = buffers;
    expect(vertexBuffer.descriptor.label).toBe('quad:vertices');
    expect(vertexBuffer.descriptor.size).toBe(vertices.byteLength);
    expect(vertexBuffer.descriptor.usage).toBe(GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST);
    expect(indexBuffer.descriptor.label).toBe('quad:indices');
    // 3 uint16 indices = 6 bytes, rounded up to a 4-byte boundary.
    expect(indexBuffer.descriptor.size).toBe(8);
    expect(indexBuffer.descriptor.usage).toBe(GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST);
  });

  it('selects the uint32 index format for Uint32Array indices and omits labels when none is given', () => {
    const { device, buffers } = createFakeDevice();
    const geometry = new Geometry(device, { vertices, indices: new Uint32Array([0, 1, 0]) });
    expect(geometry.indexFormat).toBe('uint32');
    expect(buffers[0].descriptor.label).toBeUndefined();
    expect(buffers[1].descriptor.label).toBeUndefined();
  });

  it('destroys both buffers', () => {
    const { device, buffers } = createFakeDevice();
    new Geometry(device, { vertices, indices }).destroy();
    expect(buffers.every((buffer) => buffer.destroyed)).toBe(true);
  });
});
