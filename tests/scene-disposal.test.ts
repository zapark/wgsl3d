import { beforeAll, describe, expect, it } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { createBoxGeometryData } from '../src/core/buffer/primitives/box';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import type { Engine } from '../src/core/gpu/Engine';
import { Texture } from '../src/core/gpu/Texture';
import { BasicMaterial, LambertMaterial } from '../src/core/material/materials';
import { Renderer } from '../src/core/Renderer';
import { Group } from '../src/core/scene/Group';
import { InstancedMesh } from '../src/core/scene/InstancedMesh';
import { AmbientLight, DirectionalLight } from '../src/core/scene/Light';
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

interface TrackedBuffer {
  label: string | undefined;
  destroyCount: number;
}

interface TrackedTexture {
  label: string | undefined;
  destroyCount: number;
}

interface TrackingDevice {
  device: GPUDevice;
  buffers: TrackedBuffer[];
  textures: TrackedTexture[];
}

function createTrackingDevice(): TrackingDevice {
  const buffers: TrackedBuffer[] = [];
  const textures: TrackedTexture[] = [];
  const device = {
    queue: {
      writeBuffer: () => undefined,
      writeTexture: () => undefined,
      copyExternalImageToTexture: () => undefined,
      submit: () => undefined,
    },
    createBindGroupLayout: (descriptor: unknown) => ({ descriptor }),
    createPipelineLayout: (descriptor: unknown) => ({ descriptor }),
    createSampler: (descriptor: unknown) => ({ descriptor }),
    createBuffer: (descriptor: { label?: string; size?: number }) => {
      const tracked: TrackedBuffer = { label: descriptor.label, destroyCount: 0 };
      buffers.push(tracked);
      return {
        descriptor,
        label: descriptor.label,
        size: descriptor.size ?? 0,
        getMappedRange: () => new ArrayBuffer(descriptor.size ?? 0),
        unmap: () => undefined,
        destroy: () => {
          tracked.destroyCount += 1;
        },
      };
    },
    createBindGroup: (descriptor: unknown) => ({ descriptor }),
    createShaderModule: (descriptor: unknown) => ({ descriptor }),
    createTexture: (descriptor: { label?: string }) => {
      const tracked: TrackedTexture = { label: descriptor.label, destroyCount: 0 };
      textures.push(tracked);
      return {
        descriptor,
        label: descriptor.label,
        createView: () => ({ descriptor }) as unknown as GPUTextureView,
        destroy: () => {
          tracked.destroyCount += 1;
        },
      };
    },
    pushErrorScope: () => undefined,
    popErrorScope: () => Promise.resolve(null),
    createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) =>
      ({ label: descriptor.label }) as unknown as GPURenderPipeline,
    createCommandEncoder: () => ({
      beginRenderPass: () =>
        ({
          setBindGroup: () => undefined,
          setPipeline: () => undefined,
          setVertexBuffer: () => undefined,
          setIndexBuffer: () => undefined,
          drawIndexed: () => undefined,
          end: () => undefined,
        }) as unknown as GPURenderPassEncoder,
      finish: () => ({}) as GPUCommandBuffer,
    }),
  };
  return { device: device as unknown as GPUDevice, buffers, textures };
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

function destroyCountOf(items: { label: string | undefined; destroyCount: number }[], label: string): number[] {
  return items.filter((item) => item.label === label).map((item) => item.destroyCount);
}

beforeAll(() => ensureWebGpuGlobals());

describe('Scene.destroy', () => {
  it('releases unique geometries, instanced buffers and material textures once and empties the scene', () => {
    const gpu = createTrackingDevice();
    const scene = new Scene();

    const sharedGeometry = new Geometry(gpu.device, { ...createBoxGeometryData(1), label: 'shared-box' });
    const extraGeometry = new Geometry(gpu.device, { ...createBoxGeometryData(2), label: 'extra-box' });
    const sharedMap = Texture.fromData(gpu.device, new Uint8Array([255, 0, 0, 255]), 1, 1, { label: 'shared-map' });
    const sharedNormal = Texture.fromData(gpu.device, new Uint8Array([128, 128, 255, 255]), 1, 1, { label: 'shared-normal' });
    const mappedMaterial = new LambertMaterial({ map: sharedMap, normalMap: sharedNormal });
    const plainMaterial = new BasicMaterial();

    const group = new Group();
    const meshA = new Mesh(sharedGeometry, mappedMaterial);
    const meshB = new Mesh(sharedGeometry, mappedMaterial);
    const meshC = new Mesh(extraGeometry, plainMaterial);
    const instanced = new InstancedMesh(gpu.device, sharedGeometry, mappedMaterial, 2);
    group.add(meshA);
    group.add(meshB);
    scene.add(group);
    scene.add(meshC);
    scene.add(instanced);
    scene.add(new AmbientLight());
    scene.add(new DirectionalLight());

    scene.destroy();

    // Each geometry buffer is destroyed exactly once even though it is shared.
    expect(destroyCountOf(gpu.buffers, 'shared-box:vertices')).toEqual([1]);
    expect(destroyCountOf(gpu.buffers, 'shared-box:indices')).toEqual([1]);
    expect(destroyCountOf(gpu.buffers, 'extra-box:vertices')).toEqual([1]);
    expect(destroyCountOf(gpu.buffers, 'extra-box:indices')).toEqual([1]);
    expect(destroyCountOf(gpu.buffers, 'wgsl-engine:instances')).toEqual([1]);
    // Shared material textures are destroyed once each.
    expect(destroyCountOf(gpu.textures, 'shared-map:texture')).toEqual([1]);
    expect(destroyCountOf(gpu.textures, 'shared-normal:texture')).toEqual([1]);

    expect(scene.children).toEqual([]);
    expect(scene.lights).toEqual([]);

    // Calling destroy again on the emptied scene is a no-op.
    scene.destroy();
    expect(gpu.buffers.every((buffer) => buffer.destroyCount <= 1)).toBe(true);
    expect(gpu.textures.every((texture) => texture.destroyCount <= 1)).toBe(true);
  });
});

describe('Renderer.destroy', () => {
  it('destroys owned uniform buffers and textures but leaves scene resources to Scene.destroy', () => {
    const gpu = createTrackingDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    const geometry = new Geometry(gpu.device, { ...createBoxGeometryData(1), label: 'box' });
    const material = new LambertMaterial();
    scene.add(new Mesh(geometry, material));
    scene.add(new DirectionalLight({ castShadow: true, shadowMapSize: 8 }));
    renderer.render(
      scene,
      new PerspectiveCamera({ fov: 60, aspect: 1, near: 0.1, far: 50, position: [0, 0, 5], target: [0, 0, 0] }),
    );

    const ownedUniforms = gpu.buffers.filter((buffer) => buffer.label?.endsWith('uniforms') === true);
    expect(ownedUniforms.map((buffer) => buffer.label).sort()).toEqual([
      'wgsl-engine:frame-uniforms',
      'wgsl-engine:material-lambert:uniforms',
      'wgsl-engine:object:uniforms',
      ...Array(8).fill('wgsl-engine:shadow-uniforms'),
    ]);
    expect(ownedUniforms.every((buffer) => buffer.destroyCount === 0)).toBe(true);

    renderer.destroy();

    expect(ownedUniforms.map((buffer) => buffer.destroyCount)).toEqual(Array(ownedUniforms.length).fill(1));
    // Default solid textures, the shadow map and the depth texture belong to the renderer.
    expect(gpu.textures.every((texture) => texture.destroyCount === 1)).toBe(true);
    const shadowMaps = gpu.textures.filter((texture) => texture.label === 'wgsl-engine:shadow-map');
    expect(shadowMaps.length).toBeGreaterThan(0);
    // Geometry buffers are owned by the geometry/scene, not the renderer.
    expect(destroyCountOf(gpu.buffers, 'box:vertices')).toEqual([0]);
    expect(destroyCountOf(gpu.buffers, 'box:indices')).toEqual([0]);

    // Scene.destroy stays safe after the renderer has been shut down.
    scene.destroy();
    expect(destroyCountOf(gpu.buffers, 'box:vertices')).toEqual([1]);
    expect(destroyCountOf(gpu.buffers, 'box:indices')).toEqual([1]);
  });
});
