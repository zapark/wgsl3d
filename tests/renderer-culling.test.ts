import { beforeAll, describe, expect, it } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { createBoxGeometryData } from '../src/core/buffer/primitives/box';
import { createPlaneGeometryData } from '../src/core/buffer/primitives/plane';
import { OrthographicCamera } from '../src/core/camera/OrthographicCamera';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import type { Engine } from '../src/core/gpu/Engine';
import { BasicMaterial, LambertMaterial } from '../src/core/material/materials';
import type { Material } from '../src/core/material/Material';
import { Mat4 } from '../src/core/math/Mat4';
import { Renderer } from '../src/core/Renderer';
import { Group } from '../src/core/scene/Group';
import { InstancedMesh } from '../src/core/scene/InstancedMesh';
import { DirectionalLight } from '../src/core/scene/Light';
import { Mesh } from '../src/core/scene/Mesh';
import { Scene } from '../src/core/scene/Scene';
import { WebGLRenderer } from '../src/core/webgl/WebGLRenderer';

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

interface GpuDraw {
  isShadow: boolean;
  vertexBuffer: GPUBuffer | null;
  indexCount: number;
  instances: number;
}

interface FakeGpu {
  device: GPUDevice;
  draws: GpuDraw[];
  /** Copies of 32-float object uniform uploads (model matrix + normal matrix). */
  objectUniformWrites: Float32Array[];
}

function createFakeDevice(): FakeGpu {
  const draws: GpuDraw[] = [];
  const objectUniformWrites: Float32Array[] = [];
  const device = {
    queue: {
      writeBuffer: (_buffer: GPUBuffer, _offset: number, data: Float32Array | ArrayBuffer) => {
        if (data instanceof Float32Array && data.length === 32) objectUniformWrites.push(data.slice());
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
    createTexture: (descriptor: GPUTextureDescriptor) => ({
      descriptor,
      createView: () => ({ descriptor }) as unknown as GPUTextureView,
      destroy: () => undefined,
    }),
    pushErrorScope: () => undefined,
    popErrorScope: () => Promise.resolve(null),
    createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) =>
      ({ label: descriptor.label }) as unknown as GPURenderPipeline,
    createCommandEncoder: () => ({
      beginRenderPass: (descriptor: GPURenderPassDescriptor) => {
        const isShadow = (descriptor.colorAttachments as unknown[]).length === 0;
        let currentVertexBuffer: GPUBuffer | null = null;
        return {
          setBindGroup: () => undefined,
          setPipeline: () => undefined,
          setVertexBuffer: (slot: number, buffer: GPUBuffer) => {
            if (slot === 0) currentVertexBuffer = buffer;
          },
          setIndexBuffer: () => undefined,
          drawIndexed: (indexCount: number, instances = 1) => {
            draws.push({ isShadow, vertexBuffer: currentVertexBuffer, indexCount, instances });
          },
          end: () => undefined,
        } as unknown as GPURenderPassEncoder;
      },
      finish: () => ({}) as GPUCommandBuffer,
    }),
  };
  return { device: device as unknown as GPUDevice, draws, objectUniformWrites };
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

function boxMesh(device: GPUDevice, material: Material = new BasicMaterial()): Mesh {
  return new Mesh(new Geometry(device, createBoxGeometryData(2)), material);
}

function cameraAtTen(): PerspectiveCamera {
  return new PerspectiveCamera({ fov: 60, aspect: 1, near: 0.1, far: 50, position: [0, 0, 10], target: [0, 0, 0] });
}

beforeAll(() => ensureWebGpuGlobals());

describe('Renderer frustum culling', () => {
  it('culls meshes outside the frustum, tracks stats and honours runtime toggles', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    const visible = boxMesh(gpu.device);
    const far = boxMesh(gpu.device);
    far.position.set(0, 0, -100);
    const behind = boxMesh(gpu.device);
    behind.position.set(0, 0, 30);
    const side = boxMesh(gpu.device);
    side.position.set(60, 0, 0);
    const glass = boxMesh(gpu.device, new LambertMaterial({ opacity: 0.5 }));
    glass.position.set(0, 0, -200);
    for (const mesh of [visible, far, behind, side, glass]) scene.add(mesh);

    const camera = cameraAtTen();
    renderer.render(scene, camera);
    expect(gpu.draws.map((draw) => draw.vertexBuffer)).toEqual([visible.geometry.vertexBuffer]);
    expect(renderer.stats).toMatchObject({ drawn: 1, culled: 4 });

    gpu.draws.length = 0;
    renderer.frustumCulling = false;
    renderer.render(scene, camera);
    expect(gpu.draws).toHaveLength(5);
    expect(renderer.stats).toMatchObject({ drawn: 5, culled: 0 });

    gpu.draws.length = 0;
    renderer.frustumCulling = true;
    far.frustumCulled = false;
    renderer.render(scene, camera);
    expect(gpu.draws.map((draw) => draw.vertexBuffer)).toEqual([
      visible.geometry.vertexBuffer,
      far.geometry.vertexBuffer,
    ]);
    expect(renderer.stats).toMatchObject({ drawn: 2, culled: 3 });
  });

  it('respects the frustumCulling constructor option', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device), { frustumCulling: false });
    const scene = new Scene();
    const far = boxMesh(gpu.device);
    far.position.set(0, 0, -100);
    scene.add(far);
    renderer.render(scene, cameraAtTen());
    expect(gpu.draws).toHaveLength(1);
    expect(renderer.stats).toMatchObject({ drawn: 1, culled: 0 });
  });

  it('uses world matrices from nested groups for object uniforms and transparent sorting', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    const group = new Group();
    group.position.set(1, 0, -2);
    const child = new Group();
    child.position.set(2, 0, 0);
    const mesh = boxMesh(gpu.device);
    mesh.position.set(0, 1, 0);
    group.add(child);
    child.add(mesh);
    scene.add(group);

    renderer.render(scene, cameraAtTen());
    expect(mesh.matrix.elements[12]).toBeCloseTo(0);
    expect(mesh.matrix.elements[13]).toBeCloseTo(1);
    expect(mesh.matrix.elements[14]).toBeCloseTo(0);
    expect(mesh.worldMatrix.elements[12]).toBeCloseTo(3);
    expect(mesh.worldMatrix.elements[13]).toBeCloseTo(1);
    expect(mesh.worldMatrix.elements[14]).toBeCloseTo(-2);
    const uniform = gpu.objectUniformWrites.at(-1)!;
    expect(uniform[12]).toBeCloseTo(3);
    expect(uniform[13]).toBeCloseTo(1);
    expect(uniform[14]).toBeCloseTo(-2);
    expect(uniform[15]).toBeCloseTo(1);
    expect(renderer.stats).toMatchObject({ drawn: 1, culled: 0 });

    // Transparent meshes inside groups sort by world-space distance from the camera.
    const sortGpu = createFakeDevice();
    const sortRenderer = new Renderer(createFakeEngine(sortGpu.device));
    const sortScene = new Scene();
    const farGroup = new Group();
    farGroup.position.set(0, 0, -4);
    const farGlass = boxMesh(sortGpu.device, new LambertMaterial({ opacity: 0.5 }));
    farGroup.add(farGlass);
    const nearGroup = new Group();
    nearGroup.position.set(0, 0, 1);
    const nearGlass = boxMesh(sortGpu.device, new LambertMaterial({ opacity: 0.5 }));
    nearGroup.add(nearGlass);
    sortScene.add(farGroup);
    sortScene.add(nearGroup);

    sortRenderer.render(sortScene, cameraAtTen());
    expect(sortGpu.draws.map((draw) => draw.vertexBuffer)).toEqual([
      farGlass.geometry.vertexBuffer,
      nearGlass.geometry.vertexBuffer,
    ]);
  });

  it('never culls InstancedMesh without bounds and culls it after computeBoundingSphere', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    const geometry = new Geometry(gpu.device, createBoxGeometryData(2));
    const instanced = new InstancedMesh(gpu.device, geometry, new LambertMaterial(), 2);
    instanced.setTransformAt(0, [0, 0, -5]);
    instanced.setTransformAt(1, [1, 0, -5]);
    scene.add(instanced);

    const camera = cameraAtTen();
    renderer.render(scene, camera);
    expect(gpu.draws).toHaveLength(1);
    expect(gpu.draws[0].instances).toBe(2);
    expect(renderer.stats).toMatchObject({ drawn: 1, culled: 0 });

    instanced.setTransformAt(0, [100, 0, -5]);
    instanced.setTransformAt(1, [101, 0, -5]);
    instanced.computeBoundingSphere();
    gpu.draws.length = 0;
    renderer.render(scene, camera);
    expect(gpu.draws).toHaveLength(0);
    expect(renderer.stats).toMatchObject({ drawn: 0, culled: 1 });

    instanced.setTransformAt(0, [0, 0, -5]);
    instanced.setTransformAt(1, [1, 0, -5]);
    instanced.computeBoundingSphere();
    gpu.draws.length = 0;
    renderer.render(scene, camera);
    expect(gpu.draws).toHaveLength(1);
    expect(renderer.stats).toMatchObject({ drawn: 1, culled: 0 });
  });

  it('skips hidden subtrees in the main and shadow passes until they become visible', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    scene.add(
      new DirectionalLight({
        direction: [0, -1, 0],
        castShadow: true,
        shadowMapSize: 8,
        shadowExtent: 4,
      }),
    );
    const visible = boxMesh(gpu.device);
    const hidden = boxMesh(gpu.device);
    hidden.visible = false;
    const hiddenGroup = new Group();
    hiddenGroup.visible = false;
    const hiddenChild = boxMesh(gpu.device);
    hiddenGroup.add(hiddenChild);
    const toggledGroup = new Group();
    toggledGroup.visible = false;
    const revealed = boxMesh(gpu.device);
    toggledGroup.add(revealed);
    scene.add(visible);
    scene.add(hidden);
    scene.add(hiddenGroup);
    scene.add(toggledGroup);

    renderer.render(scene, cameraAtTen());
    expect(renderer.stats).toMatchObject({ drawn: 1, culled: 0 });
    expect(gpu.draws.filter((draw) => draw.isShadow).map((draw) => draw.vertexBuffer)).toEqual([
      visible.geometry.vertexBuffer,
    ]);
    expect(gpu.draws.filter((draw) => !draw.isShadow).map((draw) => draw.vertexBuffer)).toEqual([
      visible.geometry.vertexBuffer,
    ]);

    // Revealing the parent brings its visible child back into both passes.
    gpu.draws.length = 0;
    toggledGroup.visible = true;
    renderer.render(scene, cameraAtTen());
    expect(renderer.stats).toMatchObject({ drawn: 2, culled: 0 });
    expect(gpu.draws.filter((draw) => !draw.isShadow).map((draw) => draw.vertexBuffer)).toEqual([
      visible.geometry.vertexBuffer,
      revealed.geometry.vertexBuffer,
    ]);

    // Hidden meshes never reach the culling counters; a revealed off-screen mesh is culled normally.
    hidden.position.set(0, 0, -100);
    hidden.visible = true;
    gpu.draws.length = 0;
    renderer.render(scene, cameraAtTen());
    expect(renderer.stats).toMatchObject({ drawn: 2, culled: 1 });
    expect(gpu.draws.filter((draw) => !draw.isShadow)).toHaveLength(2);
  });

  it('culls with tight world AABBs instead of bounding spheres', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    const camera = new OrthographicCamera({
      left: -1,
      right: 1,
      bottom: -1,
      top: 1,
      near: 0.1,
      far: 20,
      position: [0, 0, 10],
      target: [0, 0, 0],
    });
    const inside = boxMesh(gpu.device);
    inside.castShadow = false;
    const rotated = boxMesh(gpu.device);
    rotated.castShadow = false;
    rotated.rotation.z = Math.PI / 4;
    // World AABB spans x ∈ [2.5 - √2, 2.5 + √2] (outside the x ≤ 1 frustum), while
    // its bounding sphere (radius √3, centered at x = 2.5) would still overlap it.
    rotated.position.set(2.5, 0, 0);
    scene.add(inside);
    scene.add(rotated);

    renderer.render(scene, camera);
    expect(gpu.draws.map((draw) => draw.vertexBuffer)).toEqual([inside.geometry.vertexBuffer]);
    expect(renderer.stats).toMatchObject({ drawn: 1, culled: 1 });
  });

  it('culls shadow casters against the light frustum independently of the camera', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    scene.add(
      new DirectionalLight({
        direction: [0, -1, 0],
        castShadow: true,
        shadowMapSize: 8,
        shadowExtent: 4,
      }),
    );
    const visibleCaster = boxMesh(gpu.device);
    // Inside the light's orthographic box (x/z within ±4 and y above the far plane)
    // but below the camera view: kept in the shadow pass, culled from the main pass.
    const offCameraCaster = boxMesh(gpu.device);
    offCameraCaster.position.set(0, -8, 0);
    // Far outside both the camera frustum and the light frustum.
    const farCaster = boxMesh(gpu.device);
    farCaster.position.set(0, 0, -100);
    const receiver = boxMesh(gpu.device);
    receiver.position.set(0, -1, 0);
    receiver.castShadow = false;
    scene.add(visibleCaster);
    scene.add(offCameraCaster);
    scene.add(farCaster);
    scene.add(receiver);

    renderer.render(scene, cameraAtTen());
    expect(renderer.stats).toEqual({
      drawn: 2,
      culled: 2,
      shadowDrawn: 2,
      shadowCulled: 1,
      transformsUpdated: 4,
      transformsSkipped: 0,
    });
    const shadowDraws = gpu.draws.filter((draw) => draw.isShadow).map((draw) => draw.vertexBuffer);
    const mainDraws = gpu.draws.filter((draw) => !draw.isShadow).map((draw) => draw.vertexBuffer);
    expect(shadowDraws).toEqual([visibleCaster.geometry.vertexBuffer, offCameraCaster.geometry.vertexBuffer]);
    expect(mainDraws).toEqual([visibleCaster.geometry.vertexBuffer, receiver.geometry.vertexBuffer]);

    // Turning frustum culling off also disables shadow-pass culling.
    gpu.draws.length = 0;
    renderer.frustumCulling = false;
    renderer.render(scene, cameraAtTen());
    expect(renderer.stats).toMatchObject({ drawn: 4, culled: 0, shadowDrawn: 3, shadowCulled: 0 });
    expect(gpu.draws.filter((draw) => draw.isShadow)).toHaveLength(3);

    // frustumCulled = false keeps a mesh in the shadow pass regardless of the light frustum.
    gpu.draws.length = 0;
    renderer.frustumCulling = true;
    farCaster.frustumCulled = false;
    renderer.render(scene, cameraAtTen());
    expect(renderer.stats).toMatchObject({ drawn: 3, culled: 1, shadowDrawn: 3, shadowCulled: 0 });
    expect(gpu.draws.filter((draw) => draw.isShadow)).toHaveLength(3);
  });

  it('skips unchanged transforms on subsequent frames and refreshes only moved subtrees', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();

    const moving = new Group();
    const movingChild = new Group();
    const movingLeaf = boxMesh(gpu.device);
    movingChild.add(movingLeaf);
    moving.add(movingChild);
    const staticGroup = new Group();
    const staticA = boxMesh(gpu.device);
    const staticB = boxMesh(gpu.device);
    staticGroup.add(staticA);
    staticGroup.add(staticB);
    scene.add(moving);
    scene.add(staticGroup);

    renderer.render(scene, cameraAtTen());
    // First frame composes/recomputes every object in the tree.
    expect(renderer.stats.transformsUpdated).toBe(6);
    expect(renderer.stats.transformsSkipped).toBe(0);
    expect(gpu.objectUniformWrites).toHaveLength(3);

    // Nothing moved: matrices stay untouched and all meshes are still drawn.
    gpu.objectUniformWrites.length = 0;
    renderer.render(scene, cameraAtTen());
    expect(renderer.stats.transformsUpdated).toBe(0);
    expect(renderer.stats.transformsSkipped).toBe(6);
    expect(gpu.objectUniformWrites).toHaveLength(3);

    // In-place rotation on the moving group refreshes only that subtree (3 objects).
    moving.rotation.y += 0.5;
    gpu.objectUniformWrites.length = 0;
    renderer.render(scene, cameraAtTen());
    expect(renderer.stats.transformsUpdated).toBe(3);
    expect(renderer.stats.transformsSkipped).toBe(3);
    expect(movingLeaf.worldMatrix.elements[15]).toBe(1);

    // Moving a single mesh via position.set refreshes only that leaf.
    staticB.position.set(0.5, 0, 0);
    renderer.render(scene, cameraAtTen());
    expect(renderer.stats.transformsUpdated).toBe(1);
    expect(renderer.stats.transformsSkipped).toBe(5);
    expect(gpu.objectUniformWrites.at(-1)![12]).toBeCloseTo(0.5);
  });
});

// ---------------------------------------------------------------------------
// WebGL 2 fallback renderer
// ---------------------------------------------------------------------------

interface FakeCall {
  name: string;
  args: unknown[];
  result?: unknown;
}

function createFakeGL(): { gl: WebGL2RenderingContext; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const constants = new Map<string, number>();
  let nextConstant = 0x1000;
  const constantOf = (name: string): number => {
    if (!constants.has(name)) constants.set(name, nextConstant++);
    return constants.get(name)!;
  };
  const specials: Record<string, (...args: any[]) => unknown> = {
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getShaderInfoLog: () => '',
    getProgramInfoLog: () => '',
    getParameter: () => 0,
    isContextLost: () => false,
    checkFramebufferStatus: () => constantOf('FRAMEBUFFER_COMPLETE'),
    getUniformLocation: (_program: unknown, name: string) => ({ name }),
  };
  const base: Record<string, unknown> = { drawingBufferWidth: 320, drawingBufferHeight: 240 };
  const gl = new Proxy(base, {
    get(target, prop) {
      if (typeof prop !== 'string') return undefined;
      if (prop in target) return target[prop];
      if (prop in specials) {
        return (...args: unknown[]) => {
          const result = specials[prop](...args);
          calls.push({ name: prop, args, result });
          return result;
        };
      }
      if (/^[A-Z][A-Z0-9_]*$/.test(prop)) return constantOf(prop);
      return (...args: unknown[]) => {
        const result = prop.startsWith('create') ? { kind: prop } : undefined;
        calls.push({ name: prop, args, result });
        return result;
      };
    },
  }) as unknown as WebGL2RenderingContext;
  return { gl, calls };
}

function fakeCanvas(gl: WebGL2RenderingContext): HTMLCanvasElement {
  return {
    width: 320,
    height: 240,
    clientWidth: 320,
    clientHeight: 240,
    getContext: (type: string) => (type === 'webgl2' ? gl : null),
  } as unknown as HTMLCanvasElement;
}

function callsNamed(calls: FakeCall[], name: string): FakeCall[] {
  return calls.filter((call) => call.name === name);
}

function lastUniformFloat(calls: FakeCall[], name: string): number[] {
  const list = calls.filter(
    (call) => call.name.startsWith('uniform') && (call.args[0] as { name?: string } | undefined)?.name === name,
  );
  if (list.length === 0) throw new Error(`Uniform "${name}" was never uploaded.`);
  return Array.from(list[list.length - 1].args[2] as Float32Array | number[]);
}

function createTestRenderer(options: ConstructorParameters<typeof WebGLRenderer>[1] = {}) {
  const { gl, calls } = createFakeGL();
  const renderer = new WebGLRenderer(fakeCanvas(gl), options);
  return { gl, calls, renderer };
}

function quad(indexCount: number): Geometry {
  return new Geometry(null, {
    vertices: createPlaneGeometryData(1, 1).vertices,
    indices: new Uint16Array(indexCount).fill(0),
  });
}

function quadMesh(indexCount: number, material: Material = new LambertMaterial()): Mesh {
  return new Mesh(quad(indexCount), material);
}

describe('WebGLRenderer frustum culling and hierarchy', () => {
  it('culls meshes outside the frustum, tracks stats and honours runtime toggles', () => {
    const { calls, renderer } = createTestRenderer();
    const scene = new Scene();
    const visible = quadMesh(3);
    const far = quadMesh(6);
    far.position.set(0, 0, -100);
    const behind = quadMesh(9);
    behind.position.set(0, 0, 30);
    const side = quadMesh(12);
    side.position.set(60, 0, 0);
    for (const mesh of [visible, far, behind, side]) scene.add(mesh);

    const camera = cameraAtTen();
    renderer.render(scene, camera);
    expect(callsNamed(calls, 'drawElements').map((call) => call.args[1])).toEqual([3]);
    expect(renderer.stats).toMatchObject({ drawn: 1, culled: 3 });

    const before = calls.length;
    renderer.frustumCulling = false;
    renderer.render(scene, camera);
    expect(
      calls.slice(before).filter((call) => call.name === 'drawElements').map((call) => call.args[1]),
    ).toEqual([3, 6, 9, 12]);
    expect(renderer.stats).toMatchObject({ drawn: 4, culled: 0 });

    const beforeForced = calls.length;
    renderer.frustumCulling = true;
    far.frustumCulled = false;
    renderer.render(scene, camera);
    expect(
      calls.slice(beforeForced).filter((call) => call.name === 'drawElements').map((call) => call.args[1]),
    ).toEqual([3, 6]);
    expect(renderer.stats).toMatchObject({ drawn: 2, culled: 2 });

    const disabled = createTestRenderer({ frustumCulling: false });
    disabled.renderer.render(scene, camera);
    expect(callsNamed(disabled.calls, 'drawElements')).toHaveLength(4);
    expect(disabled.renderer.stats).toMatchObject({ drawn: 4, culled: 0 });
  });

  it('uploads world matrices from nested groups and sorts transparent meshes by world position', () => {
    const { calls, renderer } = createTestRenderer();
    const scene = new Scene();
    const group = new Group();
    group.position.set(1, 0, -2);
    const child = new Group();
    child.position.set(2, 0, 0);
    const mesh = quadMesh(3);
    mesh.position.set(0, 1, 0);
    group.add(child);
    child.add(mesh);
    scene.add(group);

    renderer.render(scene, cameraAtTen());
    expect(renderer.stats).toMatchObject({ drawn: 1, culled: 0 });
    expect(mesh.matrix.elements[12]).toBeCloseTo(0);
    expect(mesh.matrix.elements[13]).toBeCloseTo(1);
    const model = lastUniformFloat(calls, 'uModel');
    expect(model[12]).toBeCloseTo(3);
    expect(model[13]).toBeCloseTo(1);
    expect(model[14]).toBeCloseTo(-2);

    const sort = createTestRenderer();
    const sortScene = new Scene();
    const farGroup = new Group();
    farGroup.position.set(0, 0, -4);
    const farGlass = quadMesh(9, new LambertMaterial({ opacity: 0.5 }));
    farGroup.add(farGlass);
    const nearGroup = new Group();
    nearGroup.position.set(0, 0, 1);
    const nearGlass = quadMesh(6, new LambertMaterial({ opacity: 0.5 }));
    nearGroup.add(nearGlass);
    sortScene.add(farGroup);
    sortScene.add(nearGroup);

    sort.renderer.render(sortScene, cameraAtTen());
    expect(callsNamed(sort.calls, 'drawElements').map((call) => call.args[1])).toEqual([9, 6]);
  });

  it('never culls InstancedMesh without bounds and culls it after computeBoundingSphere', () => {
    const { calls, renderer } = createTestRenderer();
    const scene = new Scene();
    const geometry = new Geometry(null, createBoxGeometryData(2));
    const instanced = new InstancedMesh(null, geometry, new LambertMaterial(), 2);
    instanced.setTransformAt(0, [0, 0, -5]);
    instanced.setTransformAt(1, [1, 0, -5]);
    scene.add(instanced);

    const camera = cameraAtTen();
    const countInstancedDraws = () => callsNamed(calls, 'drawElementsInstanced').length;
    renderer.render(scene, camera);
    expect(countInstancedDraws()).toBe(1);
    expect(renderer.stats).toMatchObject({ drawn: 1, culled: 0 });

    instanced.setTransformAt(0, [100, 0, -5]);
    instanced.setTransformAt(1, [101, 0, -5]);
    instanced.computeBoundingSphere();
    renderer.render(scene, camera);
    expect(countInstancedDraws()).toBe(1);
    expect(renderer.stats).toMatchObject({ drawn: 0, culled: 1 });

    instanced.setTransformAt(0, [0, 0, -5]);
    instanced.setTransformAt(1, [1, 0, -5]);
    instanced.computeBoundingSphere();
    renderer.render(scene, camera);
    expect(countInstancedDraws()).toBe(2);
    expect(renderer.stats).toMatchObject({ drawn: 1, culled: 0 });
  });

  it('skips hidden objects and subtrees for draws and stats', () => {
    const { calls, renderer } = createTestRenderer();
    const scene = new Scene();
    const visible = quadMesh(3);
    const hidden = quadMesh(6);
    hidden.visible = false;
    const group = new Group();
    group.visible = false;
    const child = quadMesh(9);
    group.add(child);
    scene.add(visible);
    scene.add(hidden);
    scene.add(group);

    renderer.render(scene, cameraAtTen());
    expect(callsNamed(calls, 'drawElements').map((call) => call.args[1])).toEqual([3]);
    expect(renderer.stats).toMatchObject({ drawn: 1, culled: 0 });

    const before = calls.length;
    group.visible = true;
    renderer.render(scene, cameraAtTen());
    expect(
      calls.slice(before).filter((call) => call.name === 'drawElements').map((call) => call.args[1]),
    ).toEqual([3, 9]);
    expect(renderer.stats).toMatchObject({ drawn: 2, culled: 0 });
  });

  it('renders and culls with an OrthographicCamera, including zoom changes', () => {
    const { calls, renderer } = createTestRenderer();
    const scene = new Scene();
    const origin = quadMesh(3);
    const side = quadMesh(6);
    side.position.set(10, 0, 0);
    const mid = quadMesh(9);
    mid.position.set(2.5, 0, 0);
    for (const mesh of [origin, side, mid]) scene.add(mesh);

    const camera = new OrthographicCamera({
      left: -2,
      right: 2,
      bottom: -1,
      top: 1,
      near: 0.1,
      far: 50,
      position: [0, 0, 10],
      target: [0, 0, 0],
    });

    renderer.render(scene, camera);
    expect(callsNamed(calls, 'drawElements').map((call) => call.args[1])).toEqual([3, 9]);
    expect(renderer.stats).toMatchObject({ drawn: 2, culled: 1 });

    const clipFix = new Mat4();
    clipFix.elements.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2, 0, 0, 0, -1, 1]);
    const expectedViewProjection = new Mat4().multiplyMatrices(clipFix, camera.updateViewProjection());
    const uploaded = lastUniformFloat(calls, 'uViewProjection');
    for (let i = 0; i < 16; i++) {
      expect(uploaded[i]).toBeCloseTo(expectedViewProjection.elements[i], 5);
    }

    const before = calls.length;
    camera.zoom = 2;
    renderer.render(scene, camera);
    expect(
      calls.slice(before).filter((call) => call.name === 'drawElements').map((call) => call.args[1]),
    ).toEqual([3]);
    expect(renderer.stats).toMatchObject({ drawn: 1, culled: 2 });
  });

  it('culls shadow casters against the light frustum independently of the camera', () => {
    const { calls, renderer } = createTestRenderer();
    const scene = new Scene();
    scene.add(
      new DirectionalLight({
        direction: [0, -1, 0],
        castShadow: true,
        shadowMapSize: 8,
        shadowExtent: 4,
      }),
    );
    const visibleCaster = quadMesh(3);
    // Inside the light frustum (±4 around the origin) but below the camera view.
    const offCameraCaster = quadMesh(6);
    offCameraCaster.position.set(0, -7, 0);
    // Outside both the camera frustum and the light frustum.
    const farCaster = quadMesh(9);
    farCaster.position.set(0, 0, -100);
    const receiver = quadMesh(12);
    receiver.position.set(0, -1, 0);
    receiver.castShadow = false;
    for (const mesh of [visibleCaster, offCameraCaster, farCaster, receiver]) scene.add(mesh);

    renderer.render(scene, cameraAtTen());
    expect(renderer.stats).toEqual({
      drawn: 2,
      culled: 2,
      shadowDrawn: 2,
      shadowCulled: 1,
      transformsUpdated: 4,
      transformsSkipped: 0,
    });
    // Shadow pass draws casters 3 and 6; main pass draws 3 and 12.
    expect(callsNamed(calls, 'drawElements').map((call) => call.args[1])).toEqual([3, 6, 3, 12]);

    // Next frame nothing moved, so every transform is skipped.
    renderer.render(scene, cameraAtTen());
    expect(renderer.stats).toMatchObject({ transformsUpdated: 0, transformsSkipped: 4 });

    // Turning frustum culling off also disables shadow-pass culling.
    const before = calls.length;
    renderer.frustumCulling = false;
    renderer.render(scene, cameraAtTen());
    expect(renderer.stats).toMatchObject({ drawn: 4, culled: 0, shadowDrawn: 3, shadowCulled: 0 });
    expect(
      calls.slice(before).filter((call) => call.name === 'drawElements').map((call) => call.args[1]),
    ).toEqual([3, 6, 9, 3, 6, 9, 12]);
  });
});
