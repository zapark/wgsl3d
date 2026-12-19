import { beforeAll, describe, expect, it } from 'vitest';
import { MipmapGenerator } from '../src/core/gpu/MipmapGenerator';

function ensureGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
}

interface RecordedPass {
  descriptor: GPURenderPassDescriptor;
  pipeline: unknown;
  bindGroup: unknown;
  vertexCount: number;
}

interface ViewRecord {
  owner: string;
  descriptor?: GPUTextureViewDescriptor;
}

function createFakeDevice() {
  const shaderModules: GPUShaderModuleDescriptor[] = [];
  const bindGroupLayouts: GPUBindGroupLayoutDescriptor[] = [];
  const pipelineLayouts: GPUPipelineLayoutDescriptor[] = [];
  const pipelines: GPURenderPipelineDescriptor[] = [];
  const pipelineObjects: GPURenderPipeline[] = [];
  const samplers: GPUSamplerDescriptor[] = [];
  const bindGroups: GPUBindGroupDescriptor[] = [];
  const passes: RecordedPass[] = [];
  const viewRecords: ViewRecord[] = [];

  const device = {
    createShaderModule: (descriptor: GPUShaderModuleDescriptor) => {
      shaderModules.push(descriptor);
      return { descriptor } as unknown as GPUShaderModule;
    },
    createBindGroupLayout: (descriptor: GPUBindGroupLayoutDescriptor) => {
      bindGroupLayouts.push(descriptor);
      return { descriptor, kind: 'bind-group-layout' } as unknown as GPUBindGroupLayout;
    },
    createPipelineLayout: (descriptor: GPUPipelineLayoutDescriptor) => {
      pipelineLayouts.push(descriptor);
      return { descriptor, kind: 'pipeline-layout' } as unknown as GPUPipelineLayout;
    },
    createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => {
      pipelines.push(descriptor);
      const object = { descriptor, kind: 'pipeline' } as unknown as GPURenderPipeline;
      pipelineObjects.push(object);
      return object;
    },
    createSampler: (descriptor: GPUSamplerDescriptor) => {
      samplers.push(descriptor);
      return { descriptor, kind: 'sampler' } as unknown as GPUSampler;
    },
    createBindGroup: (descriptor: GPUBindGroupDescriptor) => {
      bindGroups.push(descriptor);
      return { descriptor, kind: 'bind-group' } as unknown as GPUBindGroup;
    },
  };

  function makeTexture(owner: string): GPUTexture {
    return {
      createView: (descriptor?: GPUTextureViewDescriptor) => {
        const view = { owner, descriptor };
        viewRecords.push(view);
        return view as unknown as GPUTextureView;
      },
    } as unknown as GPUTexture;
  }

  function makeEncoder(): GPUCommandEncoder {
    return {
      beginRenderPass: (descriptor: GPURenderPassDescriptor) => {
        const record: RecordedPass = { descriptor, pipeline: undefined, bindGroup: undefined, vertexCount: 0 };
        passes.push(record);
        return {
          setPipeline: (pipeline: unknown) => {
            record.pipeline = pipeline;
          },
          setBindGroup: (index: number, group: unknown) => {
            if (index === 0) record.bindGroup = group;
          },
          draw: (count: number) => {
            record.vertexCount += count;
          },
          end: () => undefined,
        } as unknown as GPURenderPassEncoder;
      },
      finish: () => ({ kind: 'command-buffer' }) as unknown as GPUCommandBuffer,
    } as unknown as GPUCommandEncoder;
  }

  return {
    device: device as unknown as GPUDevice,
    makeTexture,
    makeEncoder,
    shaderModules,
    bindGroupLayouts,
    pipelineLayouts,
    pipelines,
    pipelineObjects,
    samplers,
    bindGroups,
    passes,
    viewRecords,
  };
}

beforeAll(() => ensureGlobals());

describe('MipmapGenerator', () => {
  it('builds a blit pipeline with a filtering layout and clamp sampler', () => {
    const gpu = createFakeDevice();
    new MipmapGenerator(gpu.device, 'rgba8unorm');

    expect(gpu.shaderModules).toHaveLength(1);
    const code = gpu.shaderModules[0].code;
    expect(gpu.shaderModules[0].label).toBe('wgsl-engine:mipmap-shader');
    expect(code).toContain('@vertex');
    expect(code).toContain('@fragment');
    expect(code).toContain('textureSampleLevel');
    expect(code).toContain('texture_2d<f32>');

    expect(gpu.bindGroupLayouts[0].entries).toEqual([
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ]);
    expect(gpu.pipelineLayouts[0].label).toBe('wgsl-engine:mipmap-pipeline-layout');
    expect(gpu.pipelineLayouts[0].bindGroupLayouts).toHaveLength(1);
    expect((gpu.pipelineLayouts[0].bindGroupLayouts[0] as unknown as { kind: string }).kind).toBe('bind-group-layout');
    const pipeline = gpu.pipelines[0];
    expect(pipeline.label).toBe('wgsl-engine:mipmap-pipeline');
    expect(pipeline.vertex.entryPoint).toBe('vs_main');
    expect((pipeline.fragment as GPUFragmentState).entryPoint).toBe('fs_main');
    expect((pipeline.fragment as GPUFragmentState).targets).toEqual([{ format: 'rgba8unorm' }]);
    expect(pipeline.primitive?.topology).toBe('triangle-list');
    expect(gpu.samplers[0]).toEqual({
      label: 'wgsl-engine:mipmap-sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
  });

  it('encodes one fullscreen pass per level, sampling the previous level into the next', () => {
    const gpu = createFakeDevice();
    const generator = new MipmapGenerator(gpu.device, 'rgba8unorm');
    const texture = gpu.makeTexture('source-thumb');
    generator.encode(texture, 4, gpu.makeEncoder());

    expect(gpu.passes.map((pass) => pass.descriptor.label)).toEqual([
      'wgsl-engine:mipmap-level-1',
      'wgsl-engine:mipmap-level-2',
      'wgsl-engine:mipmap-level-3',
    ]);
    expect(gpu.viewRecords).toHaveLength(6);

    for (let level = 1; level <= 3; level++) {
      const pass = gpu.passes[level - 1];
      const attachment = (pass.descriptor.colorAttachments as GPURenderPassColorAttachment[])[0];
      const target = attachment.view as unknown as ViewRecord;
      expect(target.owner).toBe('source-thumb');
      expect(target.descriptor).toMatchObject({ baseMipLevel: level, mipLevelCount: 1 });
      expect(attachment.loadOp).toBe('clear');
      expect(attachment.storeOp).toBe('store');

      const group = gpu.bindGroups[level - 1];
      expect(group.label).toBe('wgsl-engine:mipmap-bind-group');
      const source = (group.entries as GPUBindGroupEntry[])[0].resource as unknown as ViewRecord;
      expect(source.owner).toBe('source-thumb');
      expect(source.descriptor).toMatchObject({ baseMipLevel: level - 1, mipLevelCount: 1 });
      const sampler = (group.entries as GPUBindGroupEntry[])[1].resource as unknown as { kind: string };
      expect(sampler.kind).toBe('sampler');

      expect(pass.pipeline).toBe(gpu.pipelineObjects[0]);
      expect((pass.bindGroup as unknown as { descriptor: GPUBindGroupDescriptor }).descriptor).toBe(gpu.bindGroups[level - 1]);
      expect(pass.vertexCount).toBe(3);
    }
  });

  it('encodes nothing for a single-level texture', () => {
    const gpu = createFakeDevice();
    const generator = new MipmapGenerator(gpu.device, 'rgba8unorm');
    generator.encode(gpu.makeTexture('flat'), 1, gpu.makeEncoder());
    expect(gpu.passes).toHaveLength(0);
    expect(gpu.viewRecords).toHaveLength(0);
  });
});
