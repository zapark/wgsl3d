import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import type { Engine } from '../src/core/gpu/Engine';
import { LambertMaterial } from '../src/core/material/materials';
import type { Material } from '../src/core/material/Material';
import { Renderer } from '../src/core/Renderer';
import { AmbientLight, DirectionalLight, PointLight, SpotLight } from '../src/core/scene/Light';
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

interface DrawRecord {
  pipeline: GPURenderPipelineDescriptor | null;
  vertexBuffer: GPUBuffer | null;
}

interface PassRecord {
  descriptor: GPURenderPassDescriptor;
  draws: DrawRecord[];
  bindGroups: Map<number, GPUBindGroupDescriptor>;
}

interface FakeTexture {
  descriptor: GPUTextureDescriptor;
  views: Array<{ texture: FakeTexture; descriptor?: unknown }>;
  destroyed: boolean;
}

interface FakeBindGroup {
  descriptor: GPUBindGroupDescriptor;
}

interface FakeBuffer {
  descriptor: { label?: string; size?: number };
  writes: Float32Array[];
}

interface FakeDevice {
  device: GPUDevice;
  pipelines: GPURenderPipelineDescriptor[];
  passes: PassRecord[];
  textures: FakeTexture[];
  samplers: Array<{ descriptor: Record<string, unknown> }>;
  bindGroups: FakeBindGroup[];
  buffers: FakeBuffer[];
  frameUniforms: () => Float32Array;
}

function createFakeDevice(): FakeDevice {
  const pipelines: GPURenderPipelineDescriptor[] = [];
  const passes: PassRecord[] = [];
  const textures: FakeTexture[] = [];
  const samplers: Array<{ descriptor: Record<string, unknown> }> = [];
  const bindGroups: FakeBindGroup[] = [];
  const buffers: FakeBuffer[] = [];
  const pipelineRecords = new Map<GPURenderPipeline, GPURenderPipelineDescriptor>();
  const bufferRecords = new Map<GPUBuffer, FakeBuffer>();
  let frameBuffer: FakeBuffer | null = null;
  let frameData: Float32Array | null = null;

  const device = {
    queue: {
      writeBuffer: (buffer: GPUBuffer, _offset: number, data: ArrayBufferView) => {
        const record = bufferRecords.get(buffer);
        if (!record) return;
        if (record.descriptor.label === 'wgsl-engine:frame-uniforms') {
          frameData = new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
          return;
        }
        record.writes.push(new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)));
      },
      writeTexture: () => undefined,
      submit: () => undefined,
    },
    createBindGroupLayout: (descriptor: unknown) => ({ descriptor }),
    createPipelineLayout: (descriptor: unknown) => ({ descriptor }),
    createSampler: (descriptor: Record<string, unknown>) => {
      const sampler = { descriptor };
      samplers.push(sampler);
      return sampler;
    },
    createBuffer: (descriptor: { label?: string; size?: number }) => {
      const handle = {
        descriptor,
        getMappedRange: () => new ArrayBuffer(descriptor.size ?? 0),
        unmap: () => undefined,
        destroy: () => undefined,
      };
      const record: FakeBuffer = { descriptor, writes: [] };
      bufferRecords.set(handle as unknown as GPUBuffer, record);
      buffers.push(record);
      if (descriptor.label === 'wgsl-engine:frame-uniforms') frameBuffer = record;
      return handle;
    },
    createBindGroup: (descriptor: GPUBindGroupDescriptor) => {
      const bindGroup = { descriptor };
      bindGroups.push(bindGroup);
      return bindGroup;
    },
    createShaderModule: (descriptor: unknown) => ({ descriptor }),
    createTexture: (descriptor: GPUTextureDescriptor) => {
      const texture: FakeTexture = { descriptor, views: [], destroyed: false };
      textures.push(texture);
      const handle = {
        descriptor,
        createView: (viewDescriptor?: unknown) => {
          const view = { texture, descriptor: viewDescriptor };
          texture.views.push(view);
          return view as unknown as GPUTextureView;
        },
        destroy: () => {
          texture.destroyed = true;
        },
      };
      return handle;
    },
    pushErrorScope: () => undefined,
    popErrorScope: () => Promise.resolve(null),
    createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => {
      pipelines.push(descriptor);
      const pipeline = { label: descriptor.label } as unknown as GPURenderPipeline;
      pipelineRecords.set(pipeline, descriptor);
      return pipeline;
    },
    createCommandEncoder: () => ({
      beginRenderPass: (descriptor: GPURenderPassDescriptor) => {
        const record: PassRecord = { descriptor, draws: [], bindGroups: new Map() };
        passes.push(record);
        let currentPipeline: GPURenderPipelineDescriptor | null = null;
        let currentVertexBuffer: GPUBuffer | null = null;
        return {
          descriptor,
          setBindGroup: (slot: number, group: FakeBindGroup) => {
            record.bindGroups.set(slot, group.descriptor);
          },
          setPipeline: (pipeline: GPURenderPipeline) => {
            currentPipeline = pipelineRecords.get(pipeline) ?? null;
          },
          setVertexBuffer: (_slot: number, buffer: GPUBuffer) => {
            currentVertexBuffer = buffer;
          },
          setIndexBuffer: () => undefined,
          drawIndexed: () => {
            record.draws.push({ pipeline: currentPipeline, vertexBuffer: currentVertexBuffer });
          },
          end: () => undefined,
        } as unknown as GPURenderPassEncoder;
      },
      finish: () => ({}) as GPUCommandBuffer,
    }),
  };

  return {
    device: device as unknown as GPUDevice,
    pipelines,
    passes,
    textures,
    samplers,
    bindGroups,
    buffers,
    frameUniforms: () => {
      expect(frameBuffer).not.toBeNull();
      expect(frameData).not.toBeNull();
      return frameData!;
    },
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

function createMesh(device: GPUDevice, material: Material, position: [number, number, number] = [0, 0, -3]): Mesh {
  const geometry = new Geometry(device, {
    vertices: new Float32Array(11 * 3),
    indices: new Uint16Array([0, 1, 2]),
  });
  const mesh = new Mesh(geometry, material);
  mesh.position.set(...position);
  return mesh;
}

function camera(): PerspectiveCamera {
  return new PerspectiveCamera();
}

function shadowMaps(gpu: FakeDevice): FakeTexture[] {
  return gpu.textures.filter((texture) => texture.descriptor.label === 'wgsl-engine:shadow-map');
}

function currentShadowMap(gpu: FakeDevice): FakeTexture {
  const maps = shadowMaps(gpu);
  return maps[maps.length - 1];
}

function shadowBindGroup(gpu: FakeDevice): GPUBindGroupDescriptor {
  const groups = gpu.bindGroups.filter((group) => group.descriptor.label === 'wgsl-engine:frame-bind-group');
  return groups[groups.length - 1].descriptor;
}

function bindingResource(descriptor: GPUBindGroupDescriptor, binding: number): unknown {
  return (descriptor.entries as GPUBindGroupEntry[]).find((entry) => entry.binding === binding)?.resource;
}

function projectShadow(m: Float32Array, x: number, y: number, z: number): [number, number, number] {
  const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
  const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
  const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
  const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
  return [cx / cw, cy / cw, cz / cw];
}

beforeAll(() => ensureWebGpuGlobals());

describe('Renderer shadows', () => {
  it('skips the shadow pass and disables shadow sampling when no light casts shadows', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    scene.add(new DirectionalLight({ direction: [0, -1, 0] }));
    scene.add(createMesh(gpu.device, new LambertMaterial()));

    renderer.render(scene, camera());

    expect(gpu.passes).toHaveLength(1);
    expect(gpu.passes[0].descriptor.colorAttachments).toHaveLength(1);
    expect(gpu.passes[0].draws).toHaveLength(1);
    expect(gpu.pipelines.map((pipeline) => pipeline.label)).not.toContain('wgsl-engine:shadow');

    const shadowMap = currentShadowMap(gpu);
    expect(shadowMap.descriptor.size).toEqual([1, 1]);
    expect(shadowMap.descriptor.format).toBe('depth32float');
    expect(shadowMap.descriptor.usage).toBe(GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING);

    expect(gpu.frameUniforms()[76 + 3]).toBe(-1);
    // renderParams: no shadow softness / texel size without a shadow-casting light.
    expect(Array.from(gpu.frameUniforms().slice(176, 180))).toEqual([0, 0, 0, 0]);
  });

  it('renders opaque castShadow meshes into the shadow map before the main pass', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    const light = new DirectionalLight({ direction: [-0.5, -1, -0.5], castShadow: true });
    scene.add(light);

    const caster = createMesh(gpu.device, new LambertMaterial());
    const ground = createMesh(gpu.device, new LambertMaterial());
    ground.castShadow = false;
    const glass = createMesh(gpu.device, new LambertMaterial({ opacity: 0.5 }));
    const hidden = createMesh(gpu.device, new LambertMaterial());
    hidden.castShadow = false;
    scene.add(caster);
    scene.add(ground);
    scene.add(glass);
    scene.add(hidden);

    renderer.render(scene, camera());

    expect(gpu.passes).toHaveLength(2);
    const [shadowPass, mainPass] = gpu.passes;

    // Shadow pass: depth-only attachment with no color targets.
    expect(shadowPass.descriptor.colorAttachments).toHaveLength(0);
    const depthAttachment = shadowPass.descriptor.depthStencilAttachment!;
    expect(depthAttachment.depthClearValue).toBe(1);
    expect(depthAttachment.depthLoadOp).toBe('clear');
    expect(depthAttachment.depthStoreOp).toBe('store');

    const shadowMap = currentShadowMap(gpu);
    expect(shadowMap.descriptor.size).toEqual([1024, 1024]);
    expect(shadowMap.descriptor.format).toBe('depth32float');
    expect(depthAttachment.view).toBe(shadowMap.views[0]);

    // Only opaque mesh casting shadows is drawn into the depth map.
    expect(shadowPass.draws.map((draw) => draw.vertexBuffer)).toEqual([caster.geometry.vertexBuffer]);
    const shadowPipeline = shadowPass.draws[0].pipeline!;
    expect(shadowPipeline.label).toBe('wgsl-engine:shadow');
    expect(shadowPipeline.fragment).toBeUndefined();
    expect(shadowPipeline.vertex!.entryPoint).toBe('vs_shadow');
    expect(shadowPipeline.depthStencil).toMatchObject({
      format: 'depth32float',
      depthWriteEnabled: true,
      depthCompare: 'less',
    });

    // Main pass draws every mesh as before; the shadow pipeline is cached.
    expect(mainPass.draws.map((draw) => draw.vertexBuffer)).toEqual([
      caster.geometry.vertexBuffer,
      ground.geometry.vertexBuffer,
      hidden.geometry.vertexBuffer,
      glass.geometry.vertexBuffer,
    ]);
    expect(gpu.pipelines.filter((pipeline) => pipeline.label === 'wgsl-engine:shadow')).toHaveLength(1);

    // Frame bind group binds the shadow depth texture and comparison sampler.
    const frameGroup = shadowBindGroup(gpu);
    expect(bindingResource(frameGroup, 1)).toBe(shadowMap.views[0]);
    const shadowSampler = gpu.samplers.find((sampler) => sampler.descriptor.label === 'wgsl-engine:shadow-sampler')!;
    expect(shadowSampler.descriptor).toMatchObject({
      compare: 'less-equal',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    expect(bindingResource(frameGroup, 2)).toBe(shadowSampler);
  });

  it('packs the shadow light index, parameters and light view-projection into frame uniforms', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    scene.add(new AmbientLight({ intensity: 0.2 }));
    scene.add(new DirectionalLight({ direction: [1, -0.4, 0], intensity: 0.5 }));
    scene.add(
      new DirectionalLight({
        direction: [0, -1, 0],
        castShadow: true,
        shadowExtent: 6,
        shadowBias: 0.01,
        shadowNormalBias: 0.02,
        shadowStrength: 0.7,
      }),
    );
    scene.add(createMesh(gpu.device, new LambertMaterial()));

    renderer.render(scene, camera());

    const frame = gpu.frameUniforms();
    // shadowParams: bias, normalBias, strength, light index among directional lights.
    expect(frame[76]).toBeCloseTo(0.01, 6);
    expect(frame[77]).toBeCloseTo(0.02, 6);
    expect(frame[78]).toBeCloseTo(0.7, 6);
    expect(frame[79]).toBe(1);

    const viewProjection = frame.slice(60, 76);
    // Straight-down light with extent 6: eye at (0, 12, 0), near 0.05, far 24.
    const origin = projectShadow(viewProjection, 0, 0, 0);
    expect(origin[0]).toBeCloseTo(0, 5);
    expect(origin[1]).toBeCloseTo(0, 5);
    expect(origin[2]).toBeCloseTo((12 - 0.05) / (24 - 0.05), 4);

    // The frustum spans [-extent, extent] on both axes around the origin.
    const plusZ = projectShadow(viewProjection, 0, 0, 6);
    expect(plusZ[0]).toBeCloseTo(0, 5);
    expect(plusZ[1]).toBeCloseTo(1, 4);
    const plusX = projectShadow(viewProjection, 6, 0, 0);
    expect(Math.abs(plusX[0])).toBeCloseTo(1, 4);
    expect(plusX[1]).toBeCloseTo(0, 5);
  });

  it('toggles the shadow pass and rebuilds the shadow map when castShadow or size changes', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    const light = new DirectionalLight({ direction: [-0.4, -1, -0.3], castShadow: true });
    scene.add(light);
    const mesh = createMesh(gpu.device, new LambertMaterial());
    scene.add(mesh);

    renderer.render(scene, camera());
    expect(gpu.passes).toHaveLength(2);
    const initialShadowMap = shadowMaps(gpu)[0];
    expect(initialShadowMap.descriptor.size).toEqual([1, 1]);
    expect(initialShadowMap.destroyed).toBe(true);
    const firstShadowMap = currentShadowMap(gpu);
    expect(firstShadowMap.descriptor.size).toEqual([1024, 1024]);
    expect(bindingResource(shadowBindGroup(gpu), 1)).toBe(firstShadowMap.views[0]);

    // Turning the flag off removes the depth pass and disables sampling.
    light.castShadow = false;
    renderer.render(scene, camera());
    expect(gpu.passes).toHaveLength(3);
    expect(gpu.passes[2].descriptor.colorAttachments).toHaveLength(1);
    expect(gpu.frameUniforms()[79]).toBe(-1);
    expect(firstShadowMap.destroyed).toBe(false);

    // Re-enabling with a new resolution recreates the texture and frame bind group.
    light.castShadow = true;
    light.shadowMapSize = 256;
    renderer.render(scene, camera());
    expect(gpu.passes).toHaveLength(5);
    const secondShadowMap = currentShadowMap(gpu);
    expect(secondShadowMap.descriptor.size).toEqual([256, 256]);
    expect(firstShadowMap.destroyed).toBe(true);
    expect(gpu.passes[3].descriptor.depthStencilAttachment!.view).toBe(secondShadowMap.views[0]);
    expect(bindingResource(shadowBindGroup(gpu), 1)).toBe(secondShadowMap.views[0]);
    expect(gpu.frameUniforms()[79]).toBe(0);

    // Same size again reuses the shadow map and the cached shadow pipeline.
    renderer.render(scene, camera());
    expect(shadowMaps(gpu)).toHaveLength(3);
    expect(gpu.pipelines.filter((pipeline) => pipeline.label === 'wgsl-engine:shadow')).toHaveLength(1);
  });

  it('uses only the first shadow-casting directional light and warns once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const gpu = createFakeDevice();
      const renderer = new Renderer(createFakeEngine(gpu.device));
      const scene = new Scene();
      const first = new DirectionalLight({ direction: [-0.4, -1, -0.3], castShadow: true });
      const second = new DirectionalLight({ direction: [0.6, -1, 0.2], castShadow: true });
      scene.add(first);
      scene.add(second);
      scene.add(createMesh(gpu.device, new LambertMaterial()));

      renderer.render(scene, camera());
      expect(gpu.frameUniforms()[79]).toBe(0);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('Only the first shadow-casting directional light is used.');

      renderer.render(scene, camera());
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('builds shadow pipelines per material cull mode and winding', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    scene.add(new DirectionalLight({ direction: [-0.5, -1, -0.5], castShadow: true }));

    const backCuller = createMesh(gpu.device, new LambertMaterial());
    const doubleSided = createMesh(gpu.device, new LambertMaterial({ cullMode: 'none' }));
    const reversed = createMesh(gpu.device, new LambertMaterial({ cullMode: 'back', frontFace: 'cw' }));
    const frontCuller = createMesh(gpu.device, new LambertMaterial({ cullMode: 'front' }));
    scene.add(backCuller);
    scene.add(doubleSided);
    scene.add(reversed);
    scene.add(frontCuller);

    renderer.render(scene, camera());

    const shadowPass = gpu.passes[0];
    expect(shadowPass.draws).toHaveLength(4);
    expect(shadowPass.draws[0].pipeline!.primitive).toMatchObject({ cullMode: 'back', frontFace: 'ccw' });
    expect(shadowPass.draws[1].pipeline!.primitive).toMatchObject({ cullMode: 'none', frontFace: 'ccw' });
    expect(shadowPass.draws[2].pipeline!.primitive).toMatchObject({ cullMode: 'back', frontFace: 'cw' });
    expect(shadowPass.draws[3].pipeline!.primitive).toMatchObject({ cullMode: 'front', frontFace: 'ccw' });
    expect(gpu.pipelines.filter((pipeline) => pipeline.label === 'wgsl-engine:shadow')).toHaveLength(4);

    // Main pass pipelines carry the same per-material primitive state.
    const mainPipelines = gpu.passes[1].draws.map((draw) => draw.pipeline!);
    expect(mainPipelines.map((pipeline) => pipeline.primitive)).toEqual([
      { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
      { topology: 'triangle-list', cullMode: 'none', frontFace: 'ccw' },
      { topology: 'triangle-list', cullMode: 'back', frontFace: 'cw' },
      { topology: 'triangle-list', cullMode: 'front', frontFace: 'ccw' },
    ]);

    // Rendering again reuses every cached shadow pipeline.
    renderer.render(scene, camera());
    expect(gpu.pipelines.filter((pipeline) => pipeline.label === 'wgsl-engine:shadow')).toHaveLength(4);
  });

  it('packs the shadow PCF radius and texel size into renderParams and clamps invalid softness', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    const light = new DirectionalLight({
      direction: [0, -1, 0],
      castShadow: true,
      shadowMapSize: 512,
      shadowSoftness: 2.5,
    });
    scene.add(light);
    scene.add(createMesh(gpu.device, new LambertMaterial()));

    renderer.render(scene, camera());
    expect(gpu.frameUniforms()[176]).toBeCloseTo(2.5, 6);
    expect(gpu.frameUniforms()[177]).toBeCloseTo(1 / 512, 8);

    light.shadowSoftness = -3;
    renderer.render(scene, camera());
    expect(gpu.frameUniforms()[176]).toBe(0);
    expect(gpu.frameUniforms()[177]).toBeCloseTo(1 / 512, 8);

    light.shadowSoftness = 99;
    renderer.render(scene, camera());
    expect(gpu.frameUniforms()[176]).toBe(4);

    light.shadowSoftness = Number.NaN;
    renderer.render(scene, camera());
    expect(gpu.frameUniforms()[176]).toBe(0);
  });

  it('destroys the shadow map with the renderer', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const shadowMap = currentShadowMap(gpu);
    renderer.destroy();
    expect(shadowMap.destroyed).toBe(true);
  });
});

describe('Renderer spot and point shadows', () => {
  it('renders directional, spot and six point shadow passes before the main pass', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    scene.add(new DirectionalLight({ direction: [0, -1, 0], castShadow: true, shadowMapSize: 64 }));
    // Non-casting lights first so the casting lights get light indices 1.
    scene.add(new SpotLight({ position: [5, 5, 5] }));
    scene.add(new PointLight({ position: [4, 4, 4] }));
    const spot = new SpotLight({
      position: [0, 3, 0],
      target: [0, 0, 0],
      angle: 40,
      range: 10,
      castShadow: true,
      shadowMapSize: 32,
      shadowBias: 0.01,
      shadowNormalBias: 0.02,
      shadowStrength: 0.5,
      shadowSoftness: 2,
    });
    const point = new PointLight({
      position: [0, 2, 0],
      range: 8,
      castShadow: true,
      shadowMapSize: 16,
      shadowBias: 0.005,
      shadowNormalBias: 0.03,
      shadowStrength: 0.9,
      shadowSoftness: 3,
    });
    scene.add(spot);
    scene.add(point);
    const caster = createMesh(gpu.device, new LambertMaterial());
    scene.add(caster);

    renderer.render(scene, camera());

    // 1 directional + 1 spot + 6 point faces + 1 main pass.
    expect(gpu.passes).toHaveLength(9);
    const mainPass = gpu.passes[8];
    expect(mainPass.descriptor.colorAttachments).toHaveLength(1);
    expect(mainPass.draws).toHaveLength(1);

    const spotMap = gpu.textures.filter((texture) => texture.descriptor.label === 'wgsl-engine:spot-shadow-map').at(-1)!;
    expect(spotMap.descriptor.size).toEqual([32, 32]);
    expect(spotMap.descriptor.format).toBe('depth32float');
    const pointMap = gpu.textures.filter((texture) => texture.descriptor.label === 'wgsl-engine:point-shadow-map').at(-1)!;
    expect(pointMap.descriptor.size).toEqual([16, 16, 6]);
    expect(pointMap.descriptor.format).toBe('depth32float');
    expect(pointMap.views.slice(1).map((view) => view.descriptor)).toEqual(
      Array.from({ length: 6 }, (_, face) => ({ dimension: '2d', baseArrayLayer: face, arrayLayerCount: 1 })),
    );
    expect(gpu.passes[1].descriptor.depthStencilAttachment!.view).toBe(spotMap.views[0]);
    for (let face = 0; face < 6; face++) {
      const pointPass = gpu.passes[2 + face];
      expect(pointPass.descriptor.depthStencilAttachment!.view).toBe(pointMap.views[1 + face]);
      expect(pointPass.descriptor.colorAttachments).toHaveLength(0);
      expect(pointPass.draws.map((draw) => draw.vertexBuffer)).toEqual([caster.geometry.vertexBuffer]);
    }

    const frameGroup = shadowBindGroup(gpu);
    expect(bindingResource(frameGroup, 1)).toBe(currentShadowMap(gpu).views[0]);
    expect(bindingResource(frameGroup, 3)).toBe(spotMap.views[0]);
    expect(bindingResource(frameGroup, 4)).toBe(pointMap.views[0]);

    const frame = gpu.frameUniforms();
    // Spot shadow params: bias, normalBias, strength, light index among spot lights.
    expect(frame[196]).toBeCloseTo(0.01, 6);
    expect(frame[197]).toBeCloseTo(0.02, 6);
    expect(frame[198]).toBeCloseTo(0.5, 6);
    expect(frame[199]).toBe(1);
    // Point shadow params and depth range (near = min(range * 0.05, 0.05), far = range).
    expect(frame[200]).toBeCloseTo(0.005, 6);
    expect(frame[201]).toBeCloseTo(0.03, 6);
    expect(frame[202]).toBeCloseTo(0.9, 6);
    expect(frame[203]).toBe(1);
    expect(frame[208]).toBeCloseTo(0.05, 6);
    expect(frame[209]).toBeCloseTo(8, 6);
    // PCF softness / texel size for spot and point maps.
    expect(frame[204]).toBe(2);
    expect(frame[205]).toBeCloseTo(1 / 32, 8);
    expect(frame[206]).toBe(3);
    expect(frame[207]).toBeCloseTo(1 / 16, 8);

    // Spot light at (0, 3, 0) looking down: origin projects to the center of the map.
    const spotProjected = projectShadow(frame.slice(180, 196), 0, 0, 0);
    expect(spotProjected[0]).toBeCloseTo(0, 5);
    expect(spotProjected[1]).toBeCloseTo(0, 5);
    const spotNear = 0.1;
    const spotFar = 10;
    expect(spotProjected[2]).toBeCloseTo((spotFar / (spotFar - spotNear)) * (1 - spotNear / 3), 4);

    // Shadow matrix slots: directional (0), spot (1), then the 6 point faces (2..7).
    const shadowBuffers = gpu.buffers.filter((buffer) => buffer.descriptor.label === 'wgsl-engine:shadow-uniforms');
    expect(shadowBuffers).toHaveLength(8);
    shadowBuffers.forEach((buffer) => expect(buffer.writes).toHaveLength(1));
    // Face 3 (-Y) looks down from the point light; the origin is straight below it.
    const pointProjected = projectShadow(shadowBuffers[5].writes[0], 0, 0, 0);
    expect(pointProjected[0]).toBeCloseTo(0, 5);
    expect(pointProjected[1]).toBeCloseTo(0, 5);
    expect(pointProjected[2]).toBeCloseTo((8 / (8 - 0.05)) * (1 - 0.05 / 2), 4);
  });

  it('uses only the first shadow-casting spot and point light and warns once each', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const gpu = createFakeDevice();
      const renderer = new Renderer(createFakeEngine(gpu.device));
      const scene = new Scene();
      scene.add(new SpotLight({ position: [0, 3, 0], castShadow: true, shadowMapSize: 8 }));
      scene.add(new SpotLight({ position: [0, 4, 0], castShadow: true, shadowMapSize: 8 }));
      scene.add(new PointLight({ position: [0, 2, 0], castShadow: true, shadowMapSize: 8 }));
      scene.add(new PointLight({ position: [1, 2, 0], castShadow: true, shadowMapSize: 8 }));
      scene.add(createMesh(gpu.device, new LambertMaterial()));

      renderer.render(scene, camera());
      // 1 spot + 6 point faces + 1 main pass.
      expect(gpu.passes).toHaveLength(8);
      expect(gpu.frameUniforms()[199]).toBe(0);
      expect(gpu.frameUniforms()[203]).toBe(0);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls[0][0]).toContain('Only the first shadow-casting spot light is used.');
      expect(warn.mock.calls[1][0]).toContain('Only the first shadow-casting point light is used.');

      renderer.render(scene, camera());
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });

  it('culls shadow casters against every active shadow frustum', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    scene.add(new SpotLight({ position: [0, 5, 0], target: [0, 0, 0], angle: 15, range: 8, castShadow: true, shadowMapSize: 16 }));
    const inside = createMesh(gpu.device, new LambertMaterial(), [0, 0, 0]);
    const outside = createMesh(gpu.device, new LambertMaterial(), [6, 0, 0]);
    scene.add(inside);
    scene.add(outside);

    renderer.render(scene, camera());
    expect(renderer.stats.shadowDrawn).toBe(1);
    expect(renderer.stats.shadowCulled).toBe(1);
    expect(gpu.passes[0].draws.map((draw) => draw.vertexBuffer)).toEqual([inside.geometry.vertexBuffer]);
  });

  it('destroys spot and point shadow maps with the renderer', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const spotMap = gpu.textures.filter((texture) => texture.descriptor.label === 'wgsl-engine:spot-shadow-map')[0];
    const pointMap = gpu.textures.filter((texture) => texture.descriptor.label === 'wgsl-engine:point-shadow-map')[0];
    expect(spotMap).toBeDefined();
    expect(pointMap).toBeDefined();
    renderer.destroy();
    expect(spotMap.destroyed).toBe(true);
    expect(pointMap.destroyed).toBe(true);
  });
});
