import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import type { Engine } from '../src/core/gpu/Engine';
import { LambertMaterial } from '../src/core/material/materials';
import { Renderer } from '../src/core/Renderer';
import { AmbientLight, DirectionalLight, PointLight, SpotLight } from '../src/core/scene/Light';
import { Fog } from '../src/core/scene/Fog';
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

const FRAME_FLOATS = 220;
const AMBIENT_OFFSET = 24;
const LIGHT_DIRECTIONS_OFFSET = 28;
const LIGHT_COLORS_OFFSET = 44;
const POINT_POSITIONS_OFFSET = 80;
const POINT_COLORS_OFFSET = 96;
const SPOT_POSITIONS_OFFSET = 112;
const SPOT_DIRECTIONS_OFFSET = 128;
const SPOT_COLORS_OFFSET = 144;
const SPOT_PARAMS_OFFSET = 160;
const RENDER_PARAMS_OFFSET = 176;
const FOG_COLOR_OFFSET = 212;
const FOG_PARAMS_OFFSET = 216;

interface FakeGpu {
  device: GPUDevice;
  frameUniforms: () => Float32Array;
}

function createFakeDevice(): FakeGpu {
  let frameData: Float32Array | null = null;
  const device = {
    queue: {
      writeBuffer: (_buffer: GPUBuffer, _offset: number, data: Float32Array | ArrayBuffer) => {
        if (data instanceof Float32Array && data.length === FRAME_FLOATS) frameData = data.slice();
      },
      writeTexture: () => undefined,
      submit: () => undefined,
    },
    createBindGroupLayout: (descriptor: unknown) => ({ descriptor }),
    createPipelineLayout: (descriptor: unknown) => ({ descriptor }),
    createSampler: (descriptor: unknown) => ({ descriptor }),
    createBuffer: (descriptor: { size?: number }) => ({
      descriptor,
      getMappedRange: () => new ArrayBuffer(descriptor.size ?? 0),
      unmap: () => undefined,
      destroy: () => undefined,
    }),
    createBindGroup: (descriptor: unknown) => ({ descriptor }),
    createShaderModule: (descriptor: unknown) => ({ descriptor }),
    createTexture: (descriptor: unknown) => ({
      descriptor,
      createView: () => ({ descriptor }) as unknown as GPUTextureView,
      destroy: () => undefined,
    }),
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
          draw: () => undefined,
          drawIndexed: () => undefined,
          end: () => undefined,
        }) as unknown as GPURenderPassEncoder,
      finish: () => ({}) as GPUCommandBuffer,
    }),
  };
  return {
    device: device as unknown as GPUDevice,
    frameUniforms: () => {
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

function createRenderer(): { gpu: FakeGpu; renderer: Renderer } {
  const gpu = createFakeDevice();
  return { gpu, renderer: new Renderer(createFakeEngine(gpu.device)) };
}

function addMesh(device: GPUDevice, scene: Scene): void {
  const geometry = new Geometry(device, {
    vertices: new Float32Array(11 * 3),
    indices: new Uint16Array([0, 1, 2]),
  });
  scene.add(new Mesh(geometry, new LambertMaterial()));
}

beforeAll(() => ensureWebGpuGlobals());

describe('Renderer point and spot lights', () => {
  it('packs point and spot lights into the extended frame uniform layout', () => {
    const { gpu, renderer } = createRenderer();
    const scene = new Scene();
    scene.add(new AmbientLight({ color: [0.5, 0.5, 0.5], intensity: 0.4 }));
    scene.add(new DirectionalLight({ direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }));
    scene.add(new PointLight({ position: [1, 2, 3], color: [1, 0.5, 0.25], intensity: 2, range: 7, decay: 1.5 }));
    scene.add(new PointLight({ position: [-1, 0, 2], color: [0, 1, 0], intensity: 1 }));
    scene.add(
      new SpotLight({
        position: [0, 6, 0],
        target: [0, 0, 0],
        color: [1, 1, 0],
        intensity: 3,
        range: 12,
        decay: 1,
        angle: 30,
        penumbra: 0.5,
      }),
    );
    scene.add(new SpotLight({ position: [4, 4, 4], direction: [1, 0, 0], color: [0.5, 0.5, 0.5], intensity: 1 }));
    addMesh(gpu.device, scene);

    renderer.render(scene, new PerspectiveCamera());
    const frame = gpu.frameUniforms();

    expect(frame.length).toBe(FRAME_FLOATS);
    expect(frame[AMBIENT_OFFSET]).toBeCloseTo(0.2, 6);
    expect(frame[LIGHT_DIRECTIONS_OFFSET]).toBeCloseTo(0, 6);
    expect(frame[LIGHT_DIRECTIONS_OFFSET + 1]).toBeCloseTo(1, 6);
    expect(frame[LIGHT_COLORS_OFFSET]).toBe(1);

    // Point 0
    expect(Array.from(frame.slice(POINT_POSITIONS_OFFSET, POINT_POSITIONS_OFFSET + 4))).toEqual([1, 2, 3, 7]);
    expect(frame[POINT_COLORS_OFFSET]).toBeCloseTo(2, 6);
    expect(frame[POINT_COLORS_OFFSET + 1]).toBeCloseTo(1, 6);
    expect(frame[POINT_COLORS_OFFSET + 2]).toBeCloseTo(0.5, 6);
    expect(frame[POINT_COLORS_OFFSET + 3]).toBeCloseTo(1.5, 6);
    // Point 1 (defaults: range 10, decay 2)
    expect(Array.from(frame.slice(POINT_POSITIONS_OFFSET + 4, POINT_POSITIONS_OFFSET + 8))).toEqual([-1, 0, 2, 10]);
    expect(Array.from(frame.slice(POINT_COLORS_OFFSET + 4, POINT_COLORS_OFFSET + 8))).toEqual([0, 1, 0, 2]);

    // Spot 0
    expect(Array.from(frame.slice(SPOT_POSITIONS_OFFSET, SPOT_POSITIONS_OFFSET + 4))).toEqual([0, 6, 0, 12]);
    expect(frame[SPOT_DIRECTIONS_OFFSET]).toBeCloseTo(0, 6);
    expect(frame[SPOT_DIRECTIONS_OFFSET + 1]).toBeCloseTo(-1, 6);
    expect(frame[SPOT_DIRECTIONS_OFFSET + 2]).toBeCloseTo(0, 6);
    expect(frame[SPOT_DIRECTIONS_OFFSET + 3]).toBeCloseTo(Math.cos((30 * Math.PI) / 180), 6);
    expect(frame[SPOT_COLORS_OFFSET]).toBeCloseTo(3, 6);
    expect(frame[SPOT_COLORS_OFFSET + 1]).toBeCloseTo(3, 6);
    expect(frame[SPOT_COLORS_OFFSET + 2]).toBeCloseTo(0, 6);
    expect(frame[SPOT_COLORS_OFFSET + 3]).toBeCloseTo(1, 6);
    expect(frame[SPOT_PARAMS_OFFSET]).toBeCloseTo(Math.cos((15 * Math.PI) / 180), 6);
    expect(Array.from(frame.slice(SPOT_PARAMS_OFFSET + 1, SPOT_PARAMS_OFFSET + 4))).toEqual([0, 0, 0]);

    // Spot 1 (defaults: range 14, decay 2, angle 25, penumbra 0.3, straight +X direction)
    expect(Array.from(frame.slice(SPOT_POSITIONS_OFFSET + 4, SPOT_POSITIONS_OFFSET + 8))).toEqual([4, 4, 4, 14]);
    expect(frame[SPOT_DIRECTIONS_OFFSET + 4]).toBe(1);
    expect(frame[SPOT_DIRECTIONS_OFFSET + 5]).toBe(0);
    expect(frame[SPOT_DIRECTIONS_OFFSET + 6]).toBe(0);
    expect(frame[SPOT_DIRECTIONS_OFFSET + 7]).toBeCloseTo(Math.cos((25 * Math.PI) / 180), 6);
    expect(frame[SPOT_COLORS_OFFSET + 4]).toBeCloseTo(0.5, 6);
    expect(frame[SPOT_COLORS_OFFSET + 7]).toBeCloseTo(2, 6);
    expect(frame[SPOT_PARAMS_OFFSET + 4]).toBeCloseTo(Math.cos((25 * 0.7 * Math.PI) / 180), 6);

    // Unused slots stay zero.
    expect(Array.from(frame.slice(POINT_POSITIONS_OFFSET + 8, POINT_COLORS_OFFSET))).toEqual(Array(8).fill(0));
    expect(Array.from(frame.slice(SPOT_POSITIONS_OFFSET + 8, SPOT_DIRECTIONS_OFFSET))).toEqual(Array(8).fill(0));
  });

  it('clears unused light slots when lights are removed between frames', () => {
    const { gpu, renderer } = createRenderer();
    const scene = new Scene();
    const point = new PointLight({ position: [1, 2, 3] });
    const spot = new SpotLight({ position: [0, 5, 0], target: [0, 0, 0] });
    scene.add(point);
    scene.add(spot);
    addMesh(gpu.device, scene);

    const camera = new PerspectiveCamera();
    renderer.render(scene, camera);
    expect(gpu.frameUniforms()[POINT_POSITIONS_OFFSET]).toBe(1);
    expect(gpu.frameUniforms()[SPOT_POSITIONS_OFFSET + 1]).toBe(5);

    scene.remove(point);
    scene.remove(spot);
    renderer.render(scene, camera);
    const frame = gpu.frameUniforms();
    expect(Array.from(frame.slice(POINT_POSITIONS_OFFSET, SPOT_POSITIONS_OFFSET))).toEqual(Array(32).fill(0));
    expect(Array.from(frame.slice(SPOT_POSITIONS_OFFSET, RENDER_PARAMS_OFFSET))).toEqual(Array(64).fill(0));
    expect(Array.from(frame.slice(RENDER_PARAMS_OFFSET, 180))).toEqual([0, 0, 0, 0]);
    // Shadow slots reset every frame and mark all three shadow lights as disabled (-1).
    expect(Array.from(frame.slice(180, 196))).toEqual(Array(16).fill(0));
    expect(Array.from(frame.slice(196, 200))).toEqual([0, 0, 0, -1]);
    expect(Array.from(frame.slice(200, 204))).toEqual([0, 0, 0, -1]);
    expect(Array.from(frame.slice(204, 212))).toEqual(Array(8).fill(0));
    expect(Array.from(frame.slice(212, FRAME_FLOATS))).toEqual(Array(8).fill(0));
  });

  it('normalizes mutated spot directions and clamps degenerate values while packing', () => {
    const { gpu, renderer } = createRenderer();
    const scene = new Scene();
    const spot = new SpotLight({ position: [0, 0, 0], direction: [1, 0, 0] });
    spot.direction.set(0, 0, 0);
    spot.range = 0;
    spot.angle = 180;
    spot.penumbra = 2;
    scene.add(spot);
    addMesh(gpu.device, scene);

    renderer.render(scene, new PerspectiveCamera());
    const frame = gpu.frameUniforms();
    expect(frame[SPOT_POSITIONS_OFFSET + 3]).toBeCloseTo(1e-4, 8);
    expect(Array.from(frame.slice(SPOT_DIRECTIONS_OFFSET, SPOT_DIRECTIONS_OFFSET + 3))).toEqual([0, -1, 0]);
    expect(frame[SPOT_DIRECTIONS_OFFSET + 3]).toBeCloseTo(0, 6);
    const cosInner = frame[SPOT_PARAMS_OFFSET];
    expect(cosInner).toBeGreaterThan(frame[SPOT_DIRECTIONS_OFFSET + 3]);
  });

  it('warns once when more than four point or spot lights are present', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { gpu, renderer } = createRenderer();
    const scene = new Scene();
    for (let i = 0; i < 5; i++) {
      scene.add(new PointLight({ position: [i + 1, 0, 0], intensity: i + 1 }));
      scene.add(new SpotLight({ position: [0, i + 1, 0], direction: [0, -1, 0], intensity: i + 1 }));
    }
    addMesh(gpu.device, scene);

    const camera = new PerspectiveCamera();
    renderer.render(scene, camera);
    renderer.render(scene, camera);

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toContain('Only the first 4 point lights are used.');
    expect(warn.mock.calls[1][0]).toContain('Only the first 4 spot lights are used.');

    // Only the first four lights of each kind are packed; the fifth is ignored.
    const frame = gpu.frameUniforms();
    expect(frame[POINT_POSITIONS_OFFSET + 3 * 4]).toBe(4);
    expect(frame[SPOT_POSITIONS_OFFSET + 3 * 4 + 1]).toBe(4);
    expect(frame[POINT_POSITIONS_OFFSET + 3 * 4 + 1]).toBe(0);
  });

  it('packs four directional, four point and four spot lights independently', () => {
    const { gpu, renderer } = createRenderer();
    const scene = new Scene();
    for (let i = 0; i < 4; i++) {
      scene.add(new DirectionalLight({ direction: [i, -1, 0], intensity: 1 }));
      scene.add(new PointLight({ position: [i, 0, 0], intensity: 1 }));
      scene.add(new SpotLight({ position: [0, i, 0], direction: [0, -1, 0], intensity: 1 }));
    }
    addMesh(gpu.device, scene);

    renderer.render(scene, new PerspectiveCamera());
    const frame = gpu.frameUniforms();
    expect(frame[LIGHT_COLORS_OFFSET + 3 * 4]).toBe(1);
    expect(frame[POINT_COLORS_OFFSET + 3 * 4]).toBe(1);
    expect(frame[SPOT_COLORS_OFFSET + 3 * 4]).toBe(1);
  });

  it('packs color workflow flags into renderParams and switches at runtime', () => {
    const { gpu, renderer } = createRenderer();
    const scene = new Scene();
    addMesh(gpu.device, scene);

    renderer.render(scene, new PerspectiveCamera());
    expect(Array.from(gpu.frameUniforms().slice(RENDER_PARAMS_OFFSET, RENDER_PARAMS_OFFSET + 4))).toEqual([0, 0, 0, 0]);

    renderer.colorSpace = 'linear';
    renderer.render(scene, new PerspectiveCamera());
    // linear workflow decodes inputs and encodes the output when no post chain is active.
    expect(Array.from(gpu.frameUniforms().slice(RENDER_PARAMS_OFFSET, RENDER_PARAMS_OFFSET + 4))).toEqual([0, 0, 1, 1]);

    const postRenderer = new Renderer(createFakeEngine(gpu.device), { colorSpace: 'linear', postProcessing: {} });
    postRenderer.render(scene, new PerspectiveCamera());
    // With post-processing enabled the composite stage performs the sRGB encode.
    expect(Array.from(gpu.frameUniforms().slice(RENDER_PARAMS_OFFSET, RENDER_PARAMS_OFFSET + 4))).toEqual([0, 0, 1, 0]);

    const postDisabler = new Renderer(createFakeEngine(gpu.device), { colorSpace: 'linear', postProcessing: {} });
    postDisabler.postProcessing!.enabled = false;
    postDisabler.render(scene, new PerspectiveCamera());
    expect(Array.from(gpu.frameUniforms().slice(RENDER_PARAMS_OFFSET, RENDER_PARAMS_OFFSET + 4))).toEqual([0, 0, 1, 1]);
  });

  it('packs linear and exp2 fog into the frame uniforms and clears it when removed', () => {
    const { gpu, renderer } = createRenderer();
    const scene = new Scene();
    addMesh(gpu.device, scene);
    const camera = new PerspectiveCamera();

    renderer.render(scene, camera);
    expect(Array.from(gpu.frameUniforms().slice(FOG_COLOR_OFFSET, FRAME_FLOATS))).toEqual(Array(8).fill(0));

    scene.fog = new Fog({ color: [0.25, 0.5, 0.75], mode: 'linear', near: 12, far: 140 });
    renderer.render(scene, camera);
    let frame = gpu.frameUniforms();
    expect(Array.from(frame.slice(FOG_COLOR_OFFSET, FOG_COLOR_OFFSET + 4))).toEqual([0.25, 0.5, 0.75, 1]);
    expect(Array.from(frame.slice(FOG_PARAMS_OFFSET, FOG_PARAMS_OFFSET + 4))).toEqual([1, 12, 140, 0]);

    scene.fog.mode = 'exp2';
    scene.fog.density = 0.035;
    renderer.render(scene, camera);
    frame = gpu.frameUniforms();
    expect(Array.from(frame.slice(FOG_COLOR_OFFSET, FOG_COLOR_OFFSET + 4))).toEqual([0.25, 0.5, 0.75, 1]);
    expect(Array.from(frame.slice(FOG_PARAMS_OFFSET, FOG_PARAMS_OFFSET + 4)).slice(0, 2)).toEqual([2, expect.closeTo(0.035, 6)]);
    expect(Array.from(frame.slice(FOG_PARAMS_OFFSET + 2, FOG_PARAMS_OFFSET + 4))).toEqual([140, 0]);

    scene.fog = null;
    renderer.render(scene, camera);
    expect(Array.from(gpu.frameUniforms().slice(FOG_COLOR_OFFSET, FRAME_FLOATS))).toEqual(Array(8).fill(0));
  });

  it('rejects unknown colorSpace values', () => {
    const gpu = createFakeDevice();
    expect(() => new Renderer(createFakeEngine(gpu.device), { colorSpace: 'srgb' as never })).toThrow(
      'colorSpace must be "display" or "linear"',
    );
  });
});
