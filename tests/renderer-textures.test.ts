import { beforeAll, describe, expect, it } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import type { Engine } from '../src/core/gpu/Engine';
import { Texture } from '../src/core/gpu/Texture';
import { BlinnPhongMaterial, LambertMaterial } from '../src/core/material/materials';
import { Renderer } from '../src/core/Renderer';
import { Mesh } from '../src/core/scene/Mesh';
import { Scene } from '../src/core/scene/Scene';

function ensureWebGpuGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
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
  g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
}

interface FakeTextureRecord {
  descriptor: GPUTextureDescriptor;
  view: GPUTextureView;
  destroyed: boolean;
}

interface FakeWriteTexture {
  label: string | undefined;
  bytes: number[];
  dataLayout: GPUTexelCopyBufferLayout;
  size: GPUExtent3D;
}

interface FakeBindGroup {
  descriptor: GPUBindGroupDescriptor;
}

interface FakeRenderPass {
  descriptor: GPURenderPassDescriptor;
  pipeline: unknown;
  bindGroup: unknown;
  drawCount: number;
}

interface FakeTextureView {
  texture: FakeTextureRecord;
  descriptor?: GPUTextureViewDescriptor;
  view: GPUTextureView;
}

interface FakeDevice {
  device: GPUDevice;
  textures: FakeTextureRecord[];
  samplers: Array<{ object: GPUSampler; descriptor: GPUSamplerDescriptor }>;
  bindGroups: FakeBindGroup[];
  writeTextures: FakeWriteTexture[];
  textureViews: FakeTextureView[];
  renderPipelines: Array<{ label?: string; descriptor: GPURenderPipelineDescriptor }>;
  renderPasses: FakeRenderPass[];
  submissions: string[][];
}

function createFakeDevice(): FakeDevice {
  const textures: FakeTextureRecord[] = [];
  const samplers: Array<{ object: GPUSampler; descriptor: GPUSamplerDescriptor }> = [];
  const bindGroups: FakeBindGroup[] = [];
  const writeTextures: FakeWriteTexture[] = [];
  const textureViews: FakeTextureView[] = [];
  const renderPipelines: Array<{ label?: string; descriptor: GPURenderPipelineDescriptor }> = [];
  const renderPasses: FakeRenderPass[] = [];
  const submissions: string[][] = [];
  let nextId = 0;

  const device = {
    queue: {
      writeBuffer: () => undefined,
      writeTexture(destination: GPUTexelCopyTextureInfo, data: AllowSharedBufferSource, dataLayout: GPUTexelCopyBufferLayout, size: GPUExtent3D) {
        const bytes = data instanceof Uint8Array ? Array.from(data) : Array.from(new Uint8Array(data as ArrayBuffer));
        const record = (destination.texture as unknown as { gpu?: FakeTextureRecord }).gpu;
        writeTextures.push({ label: record?.descriptor.label, bytes, dataLayout, size });
      },
      submit: (buffers: GPUCommandBuffer[]) => {
        submissions.push(
          buffers.map((buffer) => (buffer as unknown as { label?: string }).label ?? ''),
        );
      },
    },
    createBindGroupLayout: (descriptor: unknown) => ({ descriptor, id: `layout-${nextId++}` }),
    createPipelineLayout: (descriptor: unknown) => ({ descriptor }),
    createSampler: (descriptor: GPUSamplerDescriptor) => {
      const object = { descriptor, id: `sampler-${nextId++}` } as unknown as GPUSampler;
      samplers.push({ object, descriptor });
      return object;
    },
    createBuffer: (descriptor: { size?: number }) => ({
      descriptor,
      getMappedRange: () => new ArrayBuffer(descriptor.size ?? 0),
      unmap: () => undefined,
      destroy: () => undefined,
    }),
    createBindGroup: (descriptor: GPUBindGroupDescriptor) => {
      bindGroups.push({ descriptor });
      return { descriptor } as unknown as GPUBindGroup;
    },
    createShaderModule: (descriptor: unknown) => ({ descriptor }),
    createTexture: (descriptor: GPUTextureDescriptor) => {
      const record = { descriptor, destroyed: false } as FakeTextureRecord;
      const view = { owner: record, id: `view-${nextId++}` } as unknown as GPUTextureView;
      record.view = view;
      textures.push(record);
      const texture = {
        gpu: record,
        createView: (viewDescriptor?: GPUTextureViewDescriptor) => {
          if (!viewDescriptor) {
            textureViews.push({ texture: record, view });
            return view;
          }
          const mipView = { owner: record, descriptor: viewDescriptor, id: `view-${nextId++}` } as unknown as GPUTextureView;
          textureViews.push({ texture: record, descriptor: viewDescriptor, view: mipView });
          return mipView;
        },
        destroy: () => {
          record.destroyed = true;
        },
      };
      (record as unknown as { gpu?: unknown }).gpu = texture;
      return texture as unknown as GPUTexture;
    },
    pushErrorScope: () => undefined,
    popErrorScope: () => Promise.resolve(null),
    createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => {
      renderPipelines.push({ label: descriptor.label, descriptor });
      return { label: descriptor.label } as unknown as GPURenderPipeline;
    },
    createCommandEncoder: (encoderDescriptor?: { label?: string }) => ({
      label: encoderDescriptor?.label,
      beginRenderPass: (descriptor: GPURenderPassDescriptor) => {
        const record: FakeRenderPass = { descriptor, pipeline: undefined, bindGroup: undefined, drawCount: 0 };
        renderPasses.push(record);
        return {
          setPipeline: (pipeline: unknown) => {
            record.pipeline = pipeline;
          },
          setBindGroup: (index: number, group: unknown) => {
            if (index === 0) record.bindGroup = group;
          },
          setVertexBuffer: () => undefined,
          setIndexBuffer: () => undefined,
          drawIndexed: () => undefined,
          draw: (count: number) => {
            record.drawCount += count;
          },
          end: () => undefined,
        };
      },
      finish: () => ({ label: encoderDescriptor?.label }) as unknown as GPUCommandBuffer,
    }),
  };

  return {
    device: device as unknown as GPUDevice,
    textures,
    samplers,
    bindGroups,
    writeTextures,
    textureViews,
    renderPipelines,
    renderPasses,
    submissions,
  };
}

function createFakeEngine(device: GPUDevice): Engine {
  return {
    device,
    format: 'bgra8unorm',
    canvas: { width: 320, height: 240 },
    getCurrentTextureView: () => ({ id: 'canvas-view' }) as unknown as GPUTextureView,
    getClearColor: () => ({ r: 0, g: 0, b: 0, a: 1 }),
  } as unknown as Engine;
}

function createScene(device: GPUDevice, material: LambertMaterial | BlinnPhongMaterial): Scene {
  const geometry = new Geometry(device, {
    vertices: new Float32Array(11 * 3),
    indices: new Uint16Array([0, 1, 2]),
  });
  const scene = new Scene();
  scene.add(new Mesh(geometry, material));
  return scene;
}

function materialBindGroups(gpu: FakeDevice): FakeBindGroup[] {
  return gpu.bindGroups.filter((group) => (group.descriptor.entries as GPUBindGroupEntry[]).length === 7);
}

function resourceFor(group: FakeBindGroup, binding: number): unknown {
  const entry = (group.descriptor.entries as GPUBindGroupEntry[]).find((item) => item.binding === binding);
  return entry?.resource;
}

beforeAll(() => ensureWebGpuGlobals());

describe('Renderer material textures', () => {
  it('binds a 1x1 white base color texture and flat normal texture by default', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device), { frustumCulling: false });

    const white = gpu.textures.find((texture) => texture.descriptor.label === 'wgsl-engine:white')!;
    const flatNormal = gpu.textures.find((texture) => texture.descriptor.label === 'wgsl-engine:flat-normal')!;
    expect(white).toBeDefined();
    expect(flatNormal).toBeDefined();
    expect(white.descriptor.size).toEqual([1, 1]);
    expect(white.descriptor.format).toBe('rgba8unorm');
    expect(white.descriptor.usage).toBe(GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST);
    expect(gpu.writeTextures.find((write) => write.label === 'wgsl-engine:white')?.bytes).toEqual([255, 255, 255, 255]);
    expect(gpu.writeTextures.find((write) => write.label === 'wgsl-engine:flat-normal')?.bytes).toEqual([128, 128, 255, 255]);
    const defaultSampler = gpu.samplers.find((sampler) => sampler.descriptor.label === 'wgsl-engine:default-sampler')!;
    expect(defaultSampler).toBeDefined();
    expect(defaultSampler.descriptor).toMatchObject({
      label: 'wgsl-engine:default-sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
    });

    const material = new LambertMaterial();
    renderer.render(createScene(gpu.device, material), new PerspectiveCamera());

    const groups = materialBindGroups(gpu);
    expect(groups).toHaveLength(1);
    expect(resourceFor(groups[0], 1)).toBe(white.view);
    expect(resourceFor(groups[0], 2)).toBe(defaultSampler.object);
    expect(resourceFor(groups[0], 3)).toBe(flatNormal.view);
    // PBR map slots fall back to the 1x1 white texture when unset.
    expect(resourceFor(groups[0], 4)).toBe(white.view);
    expect(resourceFor(groups[0], 5)).toBe(white.view);
    expect(resourceFor(groups[0], 6)).toBe(white.view);
  });

  it('binds material map and normalMap views and rebuilds the bind group when they change', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device), { frustumCulling: false });
    const white = gpu.textures.find((texture) => texture.descriptor.label === 'wgsl-engine:white')!;
    const flatNormal = gpu.textures.find((texture) => texture.descriptor.label === 'wgsl-engine:flat-normal')!;

    const pixels = new Uint8Array(2 * 2 * 4).fill(200);
    const map = Texture.fromData(gpu.device, pixels, 2, 2, { label: 'map' });
    const normalMap = Texture.fromData(gpu.device, pixels, 2, 2, { label: 'normal' });
    const replacement = Texture.fromData(gpu.device, pixels, 2, 2, { label: 'replacement' });

    const material = new BlinnPhongMaterial({ map, normalMap });
    const scene = createScene(gpu.device, material);
    const camera = new PerspectiveCamera();

    renderer.render(scene, camera);
    let groups = materialBindGroups(gpu);
    expect(groups).toHaveLength(1);
    expect(resourceFor(groups[0], 1)).toBe(map.view);
    expect(resourceFor(groups[0], 2)).toBe(map.sampler);
    expect(resourceFor(groups[0], 3)).toBe(normalMap.view);

    // Nothing changed: the cached bind group is reused.
    renderer.render(scene, camera);
    expect(materialBindGroups(gpu)).toHaveLength(1);

    // Swapping the base map rebuilds the bind group with the new view/sampler.
    material.setMap(replacement);
    renderer.render(scene, camera);
    groups = materialBindGroups(gpu);
    expect(groups).toHaveLength(2);
    expect(resourceFor(groups[1], 1)).toBe(replacement.view);
    expect(resourceFor(groups[1], 2)).toBe(replacement.sampler);
    expect(resourceFor(groups[1], 3)).toBe(normalMap.view);

    // Clearing the normal map falls back to the flat normal texture.
    material.setNormalMap(null);
    renderer.render(scene, camera);
    groups = materialBindGroups(gpu);
    expect(groups).toHaveLength(3);
    expect(resourceFor(groups[2], 3)).toBe(flatNormal.view);

    // Clearing the base map falls back to white and the default sampler.
    material.setMap(null);
    renderer.render(scene, camera);
    groups = materialBindGroups(gpu);
    expect(groups).toHaveLength(4);
    expect(resourceFor(groups[3], 1)).toBe(white.view);
    expect(resourceFor(groups[3], 2)).toBe(gpu.samplers[0].object);
    expect(resourceFor(groups[3], 3)).toBe(flatNormal.view);

    renderer.render(scene, camera);
    expect(materialBindGroups(gpu)).toHaveLength(4);
  });

  it('uses a normal-map sampler when only normalMap is set, and destroys owned fallback textures', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device), { frustumCulling: false });
    const pixels = new Uint8Array(4);
    const normalMap = Texture.fromData(gpu.device, pixels, 1, 1, { label: 'normal' });
    const material = new LambertMaterial({ normalMap });
    renderer.render(createScene(gpu.device, material), new PerspectiveCamera());

    const [group] = materialBindGroups(gpu);
    expect(resourceFor(group, 2)).toBe(normalMap.sampler);

    const defaults = gpu.textures.filter((texture) =>
      texture.descriptor.label === 'wgsl-engine:white' || texture.descriptor.label === 'wgsl-engine:flat-normal',
    );
    expect(defaults).toHaveLength(2);
    renderer.destroy();
    expect(defaults.every((texture) => texture.destroyed)).toBe(true);
  });
});

describe('Renderer mipmap generation', () => {
  function mipPasses(gpu: FakeDevice): FakeRenderPass[] {
    return gpu.renderPasses.filter((pass) => pass.descriptor.label?.startsWith('wgsl-engine:mipmap-level-') === true);
  }

  it('generates mip levels once on first bind, one pass per level, before the frame pass', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device), { frustumCulling: false });
    const pixels = new Uint8Array(8 * 8 * 4).fill(180);
    const map = Texture.fromData(gpu.device, pixels, 8, 8, {
      label: 'map',
      generateMipmaps: true,
      maxAnisotropy: 4,
    });
    const material = new LambertMaterial({ map });
    const scene = createScene(gpu.device, material);
    const camera = new PerspectiveCamera();

    renderer.render(scene, camera);

    const passes = mipPasses(gpu);
    expect(passes.map((pass) => pass.descriptor.label)).toEqual([
      'wgsl-engine:mipmap-level-1',
      'wgsl-engine:mipmap-level-2',
      'wgsl-engine:mipmap-level-3',
    ]);

    const pipeline = gpu.renderPipelines.find((entry) => entry.label === 'wgsl-engine:mipmap-pipeline');
    expect(pipeline).toBeDefined();
    expect(pipeline!.descriptor.fragment?.targets).toEqual([{ format: 'rgba8unorm' }]);
    expect((pipeline!.descriptor.fragment?.module as unknown as { descriptor: { code: string } }).descriptor.code).toContain(
      'textureSampleLevel',
    );

    const mapTexture = gpu.textures.find((texture) => texture.descriptor.label === 'map:texture')!;
    expect(mapTexture.descriptor.mipLevelCount).toBe(4);

    for (let level = 1; level <= 3; level++) {
      const pass = passes[level - 1];
      const targetView = (pass.descriptor.colorAttachments[0] as GPURenderPassColorAttachment).view as unknown as {
        descriptor?: GPUTextureViewDescriptor;
      };
      expect(targetView.descriptor).toMatchObject({ baseMipLevel: level, mipLevelCount: 1 });
      expect(pass.drawCount).toBe(3);

      const mipGroup = gpu.bindGroups.filter((group) => group.descriptor.label === 'wgsl-engine:mipmap-bind-group')[level - 1];
      const sourceView = resourceFor(mipGroup, 0) as unknown as { descriptor?: GPUTextureViewDescriptor };
      expect(sourceView.descriptor).toMatchObject({ baseMipLevel: level - 1, mipLevelCount: 1 });
      const samplerResource = resourceFor(mipGroup, 1) as { descriptor: GPUSamplerDescriptor };
      expect(samplerResource.descriptor).toMatchObject({
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
    }

    // The mip encoder is submitted ahead of the frame that samples the chain.
    expect(gpu.submissions).toEqual([['wgsl-engine:mipmap'], ['wgsl-engine:frame']]);

    // Re-binding the same material does not regenerate the chain.
    renderer.render(scene, camera);
    expect(mipPasses(gpu)).toHaveLength(3);
    expect(gpu.submissions).toHaveLength(3);
  });

  it('generates mipmaps for normal maps and skips single-level textures', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device), { frustumCulling: false });
    const pixels = new Uint8Array(4 * 4 * 4).fill(128);
    const normalMap = Texture.fromData(gpu.device, pixels, 4, 4, { label: 'normal', generateMipmaps: true });
    const plain = Texture.fromData(gpu.device, pixels, 4, 4, { label: 'plain' });
    const mipPassesBefore = mipPasses(gpu).length;

    const material = new LambertMaterial({ normalMap });
    const scene = createScene(gpu.device, material);
    const camera = new PerspectiveCamera();
    renderer.render(scene, camera);
    expect(mipPasses(gpu).length - mipPassesBefore).toBe(2);

    material.setNormalMap(null);
    material.setMap(plain);
    renderer.render(scene, camera);
    expect(mipPasses(gpu).length - mipPassesBefore).toBe(2);
  });
});
