import { afterEach, describe, expect, it, vi } from 'vitest';
import { PipelineCache } from '../src/core/pipeline/PipelineCache';
import { createPipelineKey } from '../src/core/pipeline/pipelineKey';

function fakeShaderModule(): GPUShaderModule {
  return {} as GPUShaderModule;
}

const VERTEX_LAYOUT: GPUVertexBufferLayout = {
  arrayStride: 20,
  attributes: [
    { shaderLocation: 0, offset: 0, format: 'float32x2' },
    { shaderLocation: 1, offset: 8, format: 'float32x3' },
  ],
};

function makeDescriptor(
  module: GPUShaderModule,
  overrides: Partial<GPURenderPipelineDescriptor> = {},
): GPURenderPipelineDescriptor {
  return {
    layout: 'auto',
    vertex: { module, entryPoint: 'vs_main', buffers: [VERTEX_LAYOUT] },
    fragment: { module, entryPoint: 'fs_main', targets: [{ format: 'bgra8unorm' }] },
    primitive: { topology: 'triangle-list' },
    ...overrides,
  };
}

function createFakeDevice(): { device: Pick<GPUDevice, 'createRenderPipeline' | 'pushErrorScope' | 'popErrorScope'>; created: () => number } {
  let created = 0;
  const device = {
    pushErrorScope: () => undefined,
    popErrorScope: () => Promise.resolve(null),
    createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => {
      created++;
      return { label: descriptor.label } as unknown as GPURenderPipeline;
    },
  };
  return { device, created: () => created };
}

describe('createPipelineKey', () => {
  const shader = fakeShaderModule();

  it('returns the same key for structurally identical descriptors', () => {
    expect(createPipelineKey(makeDescriptor(shader))).toBe(createPipelineKey(makeDescriptor(shader)));
  });

  it('distinguishes different primitive topologies', () => {
    const a = createPipelineKey(makeDescriptor(shader, { primitive: { topology: 'triangle-list' } }));
    const b = createPipelineKey(makeDescriptor(shader, { primitive: { topology: 'triangle-strip' } }));
    expect(a).not.toBe(b);
  });

  it('distinguishes different shader modules', () => {
    expect(createPipelineKey(makeDescriptor(shader))).not.toBe(
      createPipelineKey(makeDescriptor(fakeShaderModule())),
    );
  });

  it('distinguishes different vertex layouts and target formats', () => {
    const base = createPipelineKey(makeDescriptor(shader));
    const otherStride = createPipelineKey(
      makeDescriptor(shader, {
        vertex: { module: shader, entryPoint: 'vs_main', buffers: [{ ...VERTEX_LAYOUT, arrayStride: 24 }] },
      }),
    );
    const otherFormat = createPipelineKey(
      makeDescriptor(shader, {
        fragment: { module: shader, entryPoint: 'fs_main', targets: [{ format: 'rgba8unorm' }] },
      }),
    );
    expect(base).not.toBe(otherStride);
    expect(base).not.toBe(otherFormat);
  });

  it('normalizes omitted defaults', () => {
    const withExplicitDefaults = createPipelineKey(
      makeDescriptor(shader, {
        primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'none' },
      }),
    );
    const withOmittedPrimitive = createPipelineKey(makeDescriptor(shader, { primitive: undefined }));
    expect(withExplicitDefaults).toBe(withOmittedPrimitive);
  });
});

describe('PipelineCache', () => {
  const shader = fakeShaderModule();

  it('creates a pipeline once and reuses it for equal descriptors', () => {
    const { device, created } = createFakeDevice();
    const cache = new PipelineCache(device);

    const first = cache.get(makeDescriptor(shader));
    const second = cache.get(makeDescriptor(shader));

    expect(first).toBe(second);
    expect(created()).toBe(1);
    expect(cache.size).toBe(1);
  });

  it('creates separate pipelines when the render state differs', () => {
    const { device, created } = createFakeDevice();
    const cache = new PipelineCache(device);

    cache.get(makeDescriptor(shader, { primitive: { topology: 'triangle-list' } }));
    cache.get(makeDescriptor(shader, { primitive: { topology: 'triangle-strip' } }));

    expect(created()).toBe(2);
    expect(cache.size).toBe(2);
  });

  it('reports membership with has() and empties with clear()', () => {
    const { device } = createFakeDevice();
    const cache = new PipelineCache(device);
    const descriptor = makeDescriptor(shader);

    expect(cache.has(descriptor)).toBe(false);
    cache.get(descriptor);
    expect(cache.has(descriptor)).toBe(true);

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.has(descriptor)).toBe(false);
  });

  it('drops a pipeline from the cache when async validation reports an error', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let created = 0;
    let scopes = 0;
    const device = {
      pushErrorScope: vi.fn(),
      popErrorScope: () => {
        scopes++;
        const error = scopes === 1 ? ({ message: 'invalid shader stage' } as GPUValidationError) : null;
        return Promise.resolve(error);
      },
      createRenderPipeline: () => {
        created++;
        return {} as GPURenderPipeline;
      },
    };
    const cache = new PipelineCache(device);
    const descriptor = makeDescriptor(shader, { label: 'broken-pipeline' });

    cache.get(descriptor);
    expect(cache.has(descriptor)).toBe(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(device.pushErrorScope).toHaveBeenCalledWith('validation');
    expect(cache.has(descriptor)).toBe(false);
    expect(cache.size).toBe(0);
    expect(consoleError).toHaveBeenCalledWith(
      '[wgsl-engine] Failed to create render pipeline "broken-pipeline": invalid shader stage',
    );

    // The next call retries instead of returning the broken pipeline.
    cache.get(descriptor);
    await Promise.resolve();
    await Promise.resolve();
    expect(created).toBe(2);
    expect(cache.has(descriptor)).toBe(true);
    expect(consoleError).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
