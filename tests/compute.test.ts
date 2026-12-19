import { beforeAll, describe, expect, it } from 'vitest';
import { ComputeKernel, createComputeKernel } from '../src/core/compute/ComputeKernel';
import { ComputePass, runCompute } from '../src/core/compute/ComputePass';
import { StorageBuffer } from '../src/core/compute/StorageBuffer';
import { WgslCompilationError } from '../src/core/shader/compileShaderModule';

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
  g.GPUMapMode ??= { READ: 1, WRITE: 2 };
}

interface FakeBufferRecord {
  descriptor: GPUBufferDescriptor;
  bytes: Uint8Array;
  mapped: boolean;
  unmapped: boolean;
  destroyed: boolean;
  mapCalls: number;
}

interface CopyOp {
  source: GPUBuffer;
  sourceOffset: number;
  destination: GPUBuffer;
  destinationOffset: number;
  size: number;
}

interface FakeComputePassRecord {
  label?: string;
  pipelines: unknown[];
  bindGroups: Array<{ index: number; bindGroup: unknown }>;
  dispatches: Array<[number, number, number]>;
  ended: boolean;
}

interface FakeEncoderRecord {
  label?: string;
  copyOps: CopyOp[];
  passRecords: FakeComputePassRecord[];
  finished: boolean;
}

interface FakePipelineRecord {
  descriptor: GPUComputePipelineDescriptor;
}

interface FakeModuleRecord {
  label?: string;
  code: string;
}

function createFakeDevice(options: { compileMessages?: ReadonlyArray<Record<string, unknown>> } = {}): {
  device: GPUDevice;
  buffers: FakeBufferRecord[];
  bufferRecords: Map<GPUBuffer, FakeBufferRecord>;
  writes: Array<{ buffer: GPUBuffer; offset: number; bytes: number[] }>;
  submits: unknown[][];
  encoders: FakeEncoderRecord[];
  passes: FakeComputePassRecord[];
  modules: FakeModuleRecord[];
  pipelines: FakePipelineRecord[];
  bindGroups: GPUBindGroupDescriptor[];
} {
  const buffers: FakeBufferRecord[] = [];
  const bufferRecords = new Map<GPUBuffer, FakeBufferRecord>();
  const writes: Array<{ buffer: GPUBuffer; offset: number; bytes: number[] }> = [];
  const submits: unknown[][] = [];
  const encoders: FakeEncoderRecord[] = [];
  const passes: FakeComputePassRecord[] = [];
  const modules: FakeModuleRecord[] = [];
  const pipelines: FakePipelineRecord[] = [];
  const bindGroups: GPUBindGroupDescriptor[] = [];

  const device = {
    createShaderModule(descriptor: { label?: string; code: string }) {
      const module: FakeModuleRecord = { label: descriptor.label, code: descriptor.code };
      modules.push(module);
      return {
        ...module,
        getCompilationInfo: async () => ({ messages: options.compileMessages ?? [] }),
      } as unknown as GPUShaderModule;
    },
    createComputePipelineAsync: async (descriptor: GPUComputePipelineDescriptor) => {
      const record: FakePipelineRecord = { descriptor };
      pipelines.push(record);
      const pipeline = {
        descriptor,
        getBindGroupLayout(group: number) {
          if (descriptor.layout === 'auto') {
            return group === 0 ? ({ kind: 'auto', group } as unknown as GPUBindGroupLayout) : undefined;
          }
          return (descriptor.layout as unknown as { getBindGroupLayout?: (i: number) => GPUBindGroupLayout | undefined })
            ?.getBindGroupLayout?.(group);
        },
      };
      return pipeline as unknown as GPUComputePipeline;
    },
    createBindGroup(descriptor: GPUBindGroupDescriptor) {
      bindGroups.push(descriptor);
      return { descriptor } as unknown as GPUBindGroup;
    },
    createBuffer(descriptor: GPUBufferDescriptor) {
      const record: FakeBufferRecord = {
        descriptor,
        bytes: new Uint8Array(descriptor.size),
        mapped: descriptor.mappedAtCreation === true,
        unmapped: false,
        destroyed: false,
        mapCalls: 0,
      };
      buffers.push(record);
      const handle = {
        size: descriptor.size,
        getMappedRange: () => record.bytes.buffer,
        unmap: () => {
          record.mapped = false;
          record.unmapped = true;
        },
        mapAsync: async () => {
          record.mapCalls++;
          record.mapped = true;
        },
        destroy: () => {
          record.destroyed = true;
        },
      } as unknown as GPUBuffer;
      bufferRecords.set(handle, record);
      return handle;
    },
    createCommandEncoder(descriptor: { label?: string } = {}) {
      const encoder: FakeEncoderRecord = {
        label: descriptor.label,
        copyOps: [],
        passRecords: [],
        finished: false,
      };
      encoders.push(encoder);
      return {
        beginComputePass(passDescriptor: { label?: string } = {}) {
          const pass: FakeComputePassRecord = {
            label: passDescriptor.label,
            pipelines: [],
            bindGroups: [],
            dispatches: [],
            ended: false,
          };
          passes.push(pass);
          encoder.passRecords.push(pass);
          return {
            setPipeline(pipeline: unknown) {
              pass.pipelines.push(pipeline);
            },
            setBindGroup(index: number, bindGroup: unknown) {
              pass.bindGroups.push({ index, bindGroup });
            },
            dispatchWorkgroups(x: number, y: number, z: number) {
              pass.dispatches.push([x, y, z]);
            },
            end() {
              pass.ended = true;
            },
          } as unknown as GPUComputePassEncoder;
        },
        copyBufferToBuffer(
          source: GPUBuffer,
          sourceOffset: number,
          destination: GPUBuffer,
          destinationOffset: number,
          size: number,
        ) {
          encoder.copyOps.push({ source, sourceOffset, destination, destinationOffset, size });
        },
        finish() {
          encoder.finished = true;
          return { encoder } as unknown as GPUCommandBuffer;
        },
      };
    },
    queue: {
      writeBuffer(buffer: GPUBuffer, offset: number, data: ArrayBufferView) {
        const bytes = Array.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        writes.push({ buffer, offset, bytes });
        const record = bufferRecords.get(buffer);
        if (record) record.bytes.set(bytes, offset);
      },
      submit(commandBuffers: GPUCommandBuffer[]) {
        submits.push(commandBuffers);
        for (const commandBuffer of commandBuffers) {
          const encoder = (commandBuffer as unknown as { encoder: FakeEncoderRecord }).encoder;
          for (const op of encoder.copyOps) {
            const source = bufferRecords.get(op.source);
            const destination = bufferRecords.get(op.destination);
            if (!source || !destination) continue;
            destination.bytes.set(
              source.bytes.subarray(op.sourceOffset, op.sourceOffset + op.size),
              op.destinationOffset,
            );
          }
        }
      },
    },
  };
  return {
    device: device as unknown as GPUDevice,
    buffers,
    bufferRecords,
    writes,
    submits,
    encoders,
    passes,
    modules,
    pipelines,
    bindGroups,
  };
}

const WGSL = /* wgsl */ `
@group(0) @binding(0) var<uniform> params: vec4<f32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {}
`;

beforeAll(() => ensureGlobals());

describe('ComputeKernel', () => {
  it('compiles the WGSL module and creates an auto-layout compute pipeline', async () => {
    const { device, modules, pipelines } = createFakeDevice();
    const kernel = await createComputeKernel(device, { wgsl: WGSL, label: 'sim' });

    expect(kernel.label).toBe('sim');
    expect(modules).toHaveLength(1);
    expect(modules[0].label).toBe('sim:module');
    expect(modules[0].code).toBe(WGSL);

    expect(pipelines).toHaveLength(1);
    const descriptor = pipelines[0].descriptor;
    expect(descriptor.label).toBe('sim:pipeline');
    expect(descriptor.layout).toBe('auto');
    expect(descriptor.compute.entryPoint).toBe('main');
    expect(descriptor.compute.constants).toBeUndefined();
    expect((descriptor.compute.module as unknown as FakeModuleRecord).code).toBe(WGSL);
    expect(kernel.pipeline).toBeDefined();
  });

  it('honours custom entryPoint, constants, explicit layout and default label', async () => {
    const { device, pipelines } = createFakeDevice();
    const layout = {
      kind: 'explicit',
      getBindGroupLayout: (group: number) => ({ kind: 'explicit', group }) as unknown as GPUBindGroupLayout,
    } as unknown as GPUPipelineLayout;
    const kernel = await ComputeKernel.create(device, {
      wgsl: WGSL,
      entryPoint: 'simulate',
      constants: { WORKGROUP_SIZE: 64 },
      layout,
    });
    expect(kernel.label).toBe('wgsl-engine:compute-kernel');
    expect(pipelines[0].descriptor.label).toBe('wgsl-engine:compute-kernel:pipeline');
    expect(pipelines[0].descriptor.layout).toBe(layout);
    expect(pipelines[0].descriptor.compute.entryPoint).toBe('simulate');
    expect(pipelines[0].descriptor.compute.constants).toEqual({ WORKGROUP_SIZE: 64 });
  });

  it('rejects empty WGSL source before compiling', async () => {
    const { device, modules, pipelines } = createFakeDevice();
    await expect(createComputeKernel(device, { wgsl: '   ' })).rejects.toThrow(/non-empty WGSL/);
    expect(modules).toHaveLength(0);
    expect(pipelines).toHaveLength(0);
  });

  it('surfaces WGSL compilation errors with line context', async () => {
    const { device, pipelines } = createFakeDevice({
      compileMessages: [
        { type: 'error', message: 'unexpected token', lineNum: 2, linePos: 5, offset: 10, length: 3 },
      ],
    });
    const failure = createComputeKernel(device, { wgsl: 'bad\nwgsl', label: 'broken' });
    await expect(failure).rejects.toBeInstanceOf(WgslCompilationError);
    await expect(createComputeKernel(device, { wgsl: 'bad\nwgsl', label: 'broken' })).rejects.toThrow(
      /unexpected token/,
    );
    expect(pipelines).toHaveLength(0);
  });

  it('creates bind groups with the pipeline layout', async () => {
    const { device, bindGroups } = createFakeDevice();
    const kernel = await createComputeKernel(device, { wgsl: WGSL, label: 'sim' });
    const buffer = { size: 16 } as unknown as GPUBuffer;
    const entries: GPUBindGroupEntry[] = [{ binding: 0, resource: { buffer } }];

    const group = kernel.createBindGroup(0, entries);
    expect(group).toBeDefined();
    expect(bindGroups).toHaveLength(1);
    expect((bindGroups[0].layout as unknown as { kind: string; group: number }).kind).toBe('auto');
    expect((bindGroups[0].layout as unknown as { group: number }).group).toBe(0);
    expect(bindGroups[0].label).toBe('sim:group-0');
    expect(bindGroups[0].entries).toHaveLength(1);

    kernel.createBindGroup(0, entries, 'custom-label');
    expect(bindGroups[1].label).toBe('custom-label');

    expect(() => kernel.createBindGroup(1, entries)).toThrow(/no bind group layout for group 1/);
    expect(() => kernel.createBindGroup(-1, entries)).toThrow(RangeError);
  });
});

describe('ComputePass', () => {
  it('encodes multiple dispatches into one compute pass and submits once', async () => {
    const { device, encoders, passes, submits } = createFakeDevice();
    const pipeline = { id: 'pipeline' } as unknown as GPUComputePipeline;
    const group0 = { id: 'group0' } as unknown as GPUBindGroup;
    const group2 = { id: 'group2' } as unknown as GPUBindGroup;

    const pass = new ComputePass(device, 'frame-sim');
    expect(pass.isSubmitted).toBe(false);
    expect(encoders).toHaveLength(0);

    pass
      .setPipeline(pipeline)
      .setBindGroup(0, group0)
      .setBindGroup(2, group2)
      .dispatchWorkgroups(8, 4, 2)
      .dispatchWorkgroups(3);

    expect(encoders).toHaveLength(1);
    expect(encoders[0].label).toBe('frame-sim:encoder');
    expect(passes).toHaveLength(1);
    expect(passes[0].label).toBe('frame-sim:pass');
    expect(passes[0].pipelines).toEqual([pipeline]);
    expect(passes[0].bindGroups).toEqual([
      { index: 0, bindGroup: group0 },
      { index: 2, bindGroup: group2 },
    ]);
    expect(passes[0].dispatches).toEqual([
      [8, 4, 2],
      [3, 1, 1],
    ]);
    expect(passes[0].ended).toBe(false);
    expect(submits).toHaveLength(0);

    pass.submit();
    expect(pass.isSubmitted).toBe(true);
    expect(passes[0].ended).toBe(true);
    expect(encoders[0].finished).toBe(true);
    expect(submits).toHaveLength(1);
    expect(submits[0]).toHaveLength(1);

    expect(() => pass.submit()).toThrow(/already been submitted/);
    expect(() => pass.setPipeline(pipeline)).toThrow(/already been submitted/);
    expect(() => pass.setBindGroup(0, group0)).toThrow(/already been submitted/);
    expect(() => pass.dispatchWorkgroups(1)).toThrow(/already been submitted/);
  });

  it('validates workgroup counts and bind group indices before recording', async () => {
    const { device, encoders } = createFakeDevice();
    const pass = new ComputePass(device);
    expect(() => pass.dispatchWorkgroups(-1)).toThrow(RangeError);
    expect(() => pass.dispatchWorkgroups(1.5)).toThrow(/non-negative integer/);
    expect(() => pass.dispatchWorkgroups(1, -2)).toThrow(/non-negative integer/);
    expect(() => pass.dispatchWorkgroups(1, 1, Number.NaN)).toThrow(RangeError);
    expect(() => pass.setBindGroup(-1, {} as GPUBindGroup)).toThrow(RangeError);
    expect(() => pass.setBindGroup(0.5, {} as GPUBindGroup)).toThrow(RangeError);
    expect(encoders).toHaveLength(0);
  });

  it('submitting an empty pass does not submit anything', () => {
    const { device, submits, encoders } = createFakeDevice();
    const pass = new ComputePass(device);
    pass.submit();
    expect(pass.isSubmitted).toBe(true);
    expect(submits).toHaveLength(0);
    expect(encoders).toHaveLength(0);
  });
});

describe('runCompute', () => {
  it('dispatches a kernel with bind groups and single or multi-axis workgroup counts', async () => {
    const { device, encoders, passes, submits } = createFakeDevice();
    const kernel = await createComputeKernel(device, { wgsl: WGSL, label: 'sim' });
    const group0 = { id: 'group0' } as unknown as GPUBindGroup;
    const group1 = { id: 'group1' } as unknown as GPUBindGroup;

    runCompute(device, kernel, { bindGroups: [group0, group1], workgroups: [4, 2], label: 'dispatch-a' });
    expect(encoders).toHaveLength(1);
    expect(passes).toHaveLength(1);
    expect(passes[0].label).toBe('dispatch-a:pass');
    expect(passes[0].pipelines).toEqual([kernel.pipeline]);
    expect(passes[0].bindGroups).toEqual([
      { index: 0, bindGroup: group0 },
      { index: 1, bindGroup: group1 },
    ]);
    expect(passes[0].dispatches).toEqual([[4, 2, 1]]);
    expect(passes[0].ended).toBe(true);
    expect(submits).toHaveLength(1);

    runCompute(device, kernel, { workgroups: 16 });
    expect(passes).toHaveLength(2);
    expect(passes[1].label).toBe('wgsl-engine:compute:pass');
    expect(passes[1].bindGroups).toEqual([]);
    expect(passes[1].dispatches).toEqual([[16, 1, 1]]);
    expect(submits).toHaveLength(2);
  });

  it('rejects workgroup arrays outside 1..3 entries', async () => {
    const { device, encoders } = createFakeDevice();
    const kernel = await createComputeKernel(device, { wgsl: WGSL });
    expect(() => runCompute(device, kernel, { workgroups: [] })).toThrow(RangeError);
    expect(() => runCompute(device, kernel, { workgroups: [1, 2, 3, 4] })).toThrow(/1 to 3 entries/);
    expect(encoders).toHaveLength(0);
  });
});

describe('StorageBuffer', () => {
  it('creates a storage buffer seeded from typed data via mappedAtCreation', () => {
    const { device, buffers } = createFakeDevice();
    const storage = new StorageBuffer(device, new Float32Array([1, 2, 3, 4]), { label: 'particles' });

    expect(storage.size).toBe(16);
    expect(buffers).toHaveLength(1);
    const record = buffers[0];
    expect(record.descriptor.label).toBe('particles');
    expect(record.descriptor.size).toBe(16);
    expect(record.descriptor.mappedAtCreation).toBe(true);
    expect(record.descriptor.usage).toBe(
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    );
    expect(record.unmapped).toBe(true);
    expect(Array.from(new Float32Array(record.bytes.buffer))).toEqual([1, 2, 3, 4]);
  });

  it('zero-fills byte sizes, rounds up to 4 bytes and merges extra usage flags', () => {
    const { device, buffers } = createFakeDevice();
    const storage = new StorageBuffer(device, 6, { usage: GPUBufferUsage.VERTEX });
    expect(storage.size).toBe(8);
    expect(buffers[0].descriptor.size).toBe(8);
    expect(buffers[0].descriptor.usage).toBe(
      GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    );
    expect(Array.from(buffers[0].bytes)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);

    const rounded = new StorageBuffer(device, new Uint8Array([1, 2, 3]));
    expect(rounded.size).toBe(4);
    expect(Array.from(buffers[1].bytes)).toEqual([1, 2, 3, 0]);
  });

  it('rejects invalid sizes and empty data', () => {
    const { device, buffers } = createFakeDevice();
    expect(() => new StorageBuffer(device, 0)).toThrow(RangeError);
    expect(() => new StorageBuffer(device, -4)).toThrow(/positive integer/);
    expect(() => new StorageBuffer(device, 2.5)).toThrow(RangeError);
    expect(() => new StorageBuffer(device, new Uint8Array(0))).toThrow(/must not be empty/);
    expect(buffers).toHaveLength(0);
  });

  it('writes through queue.writeBuffer with offset and range validation', () => {
    const { device, writes } = createFakeDevice();
    const storage = new StorageBuffer(device, new Float32Array(4));
    const data = new Float32Array([7, 8]);
    storage.write(data, 8);
    expect(writes).toEqual([{ buffer: storage.buffer, offset: 8, bytes: Array.from(new Uint8Array(data.buffer)) }]);

    expect(() => storage.write(new Float32Array(8), 0)).toThrow(/overruns buffer/);
    expect(() => storage.write(new Float32Array(1), 2)).toThrow(/multiple of 4/);
    expect(() => storage.write(new Uint8Array(3), 0)).toThrow(/multiple of 4/);
    expect(() => storage.write(new Float32Array(1), -4)).toThrow(RangeError);
  });

  it('reads back bytes through a staging copy and releases the staging buffer', async () => {
    const { device, buffers, encoders, submits } = createFakeDevice();
    const storage = new StorageBuffer(device, new Float32Array([1, 2, 3, 4]));
    storage.write(new Float32Array([9, 10]), 4);

    const result = await storage.read({ byteOffset: 4, byteLength: 8 });
    expect(result.byteLength).toBe(8);
    expect(Array.from(new Float32Array(result))).toEqual([9, 10]);

    expect(buffers).toHaveLength(2);
    const staging = buffers[1];
    expect(staging.descriptor.size).toBe(8);
    expect(staging.descriptor.usage).toBe(GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    expect(staging.mapCalls).toBe(1);
    expect(staging.unmapped).toBe(true);
    expect(staging.destroyed).toBe(true);

    expect(encoders).toHaveLength(1);
    expect(encoders[0].copyOps).toEqual([
      { source: storage.buffer, sourceOffset: 4, destination: expect.anything(), destinationOffset: 0, size: 8 },
    ]);
    expect(submits).toHaveLength(1);

    const full = await storage.read();
    expect(Array.from(new Float32Array(full))).toEqual([1, 9, 10, 4]);
    expect(buffers).toHaveLength(3);
  });

  it('validates read ranges and destroys the buffer', async () => {
    const { device, buffers, submits } = createFakeDevice();
    const storage = new StorageBuffer(device, new Float32Array(4));
    await expect(storage.read({ byteOffset: 0, byteLength: 20 })).rejects.toThrow(/overruns buffer/);
    await expect(storage.read({ byteOffset: 2, byteLength: 4 })).rejects.toThrow(/multiple of 4/);
    await expect(storage.read({ byteOffset: 8, byteLength: 0 })).rejects.toThrow(RangeError);
    expect(submits).toHaveLength(0);

    storage.destroy();
    expect(buffers[0].destroyed).toBe(true);
    expect(buffers[0].mapped).toBe(false);
  });
});
