import { beforeAll, describe, expect, it } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import type { Engine } from '../src/core/gpu/Engine';
import { BlinnPhongMaterial, LambertMaterial } from '../src/core/material/materials';
import type { Material } from '../src/core/material/Material';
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

interface DrawRecord {
  pipeline: GPURenderPipelineDescriptor | null;
  vertexBuffer: GPUBuffer | null;
  stencilReference: number;
}

interface FakeDevice {
  device: GPUDevice;
  pipelines: GPURenderPipelineDescriptor[];
  draws: DrawRecord[];
  passes: GPURenderPassDescriptor[];
  stencilReferenceCalls: number[];
}

function createFakeDevice(): FakeDevice {
  const pipelines: GPURenderPipelineDescriptor[] = [];
  const draws: DrawRecord[] = [];
  const passes: GPURenderPassDescriptor[] = [];
  const stencilReferenceCalls: number[] = [];
  const pipelineRecords = new Map<GPURenderPipeline, GPURenderPipelineDescriptor>();

  const device = {
    queue: {
      writeBuffer: () => undefined,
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
    createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => {
      pipelines.push(descriptor);
      const pipeline = { label: descriptor.label } as unknown as GPURenderPipeline;
      pipelineRecords.set(pipeline, descriptor);
      return pipeline;
    },
    createCommandEncoder: () => ({
      beginRenderPass: (descriptor: GPURenderPassDescriptor) => {
        passes.push(descriptor);
        let currentPipeline: GPURenderPipelineDescriptor | null = null;
        let currentVertexBuffer: GPUBuffer | null = null;
        let stencilReference = 0;
        return {
          descriptor,
          setBindGroup: () => undefined,
          setPipeline: (pipeline: GPURenderPipeline) => {
            currentPipeline = pipelineRecords.get(pipeline) ?? null;
          },
          setVertexBuffer: (_slot: number, buffer: GPUBuffer) => {
            currentVertexBuffer = buffer;
          },
          setIndexBuffer: () => undefined,
          setStencilReference: (value: number) => {
            stencilReference = value;
            stencilReferenceCalls.push(value);
          },
          drawIndexed: () => {
            draws.push({ pipeline: currentPipeline, vertexBuffer: currentVertexBuffer, stencilReference });
          },
          end: () => undefined,
        } as unknown as GPURenderPassEncoder;
      },
      finish: () => ({}) as GPUCommandBuffer,
    }),
  };

  return { device: device as unknown as GPUDevice, pipelines, draws, passes, stencilReferenceCalls };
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

function createMesh(device: GPUDevice, material: Material, position: [number, number, number]): Mesh {
  const geometry = new Geometry(device, {
    vertices: new Float32Array(11 * 3),
    indices: new Uint16Array([0, 1, 2]),
  });
  const mesh = new Mesh(geometry, material);
  mesh.position.set(...position);
  return mesh;
}

function cameraAtOrigin(): PerspectiveCamera {
  const camera = new PerspectiveCamera();
  camera.position.set(0, 0, 0);
  return camera;
}

beforeAll(() => ensureWebGpuGlobals());

describe('Renderer transparency', () => {
  it('draws opaque meshes first in scene order, then transparent meshes back-to-front', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device), { frustumCulling: false });
    const scene = new Scene();

    // Deliberately interleaved scene insertion order and depths.
    const opaqueNear = createMesh(gpu.device, new LambertMaterial({ color: 0xff0000 }), [0, 0, -2]);
    const glassNear = createMesh(gpu.device, new LambertMaterial({ color: 0x00ff00, opacity: 0.5 }), [0, 0, -1]);
    const glassFar = createMesh(gpu.device, new LambertMaterial({ color: 0x0000ff, opacity: 0.5 }), [0, 0, -5]);
    const opaqueFar = createMesh(gpu.device, new LambertMaterial({ color: 0xffff00 }), [0, 0, -3]);
    const glassMid = createMesh(gpu.device, new BlinnPhongMaterial({ color: 0x00ffff, opacity: 0.4 }), [0, 0, -3]);
    const glassTie = createMesh(gpu.device, new LambertMaterial({ color: 0xff00ff, opacity: 0.4 }), [0, 0, -3]);

    for (const mesh of [opaqueNear, glassNear, glassFar, opaqueFar, glassMid, glassTie]) scene.add(mesh);

    renderer.render(scene, cameraAtOrigin());

    const order = gpu.draws.map((draw) => draw.vertexBuffer);
    expect(order).toEqual([
      opaqueNear.geometry.vertexBuffer,
      opaqueFar.geometry.vertexBuffer,
      // Equal-distance transparent meshes keep their scene order.
      glassFar.geometry.vertexBuffer,
      glassMid.geometry.vertexBuffer,
      glassTie.geometry.vertexBuffer,
      glassNear.geometry.vertexBuffer,
    ]);

    const opaquePipeline = gpu.draws[0].pipeline!;
    const blendPipeline = gpu.draws[2].pipeline!;
    expect(gpu.draws[1].pipeline).toBe(opaquePipeline);
    expect(blendPipeline.fragment!.targets![0]!.blend).toBeDefined();
    expect(gpu.draws[3].pipeline).not.toBe(blendPipeline);
    expect(gpu.draws[3].pipeline!.fragment!.targets![0]!.blend).toBeDefined();
    expect(gpu.draws[4].pipeline).toBe(blendPipeline);
    expect(gpu.draws[5].pipeline).toBe(blendPipeline);
  });

  it('re-sorts transparent meshes when the camera moves', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device), { frustumCulling: false });
    const scene = new Scene();
    const meshA = createMesh(gpu.device, new LambertMaterial({ opacity: 0.5 }), [0, 0, 2]);
    const meshB = createMesh(gpu.device, new LambertMaterial({ opacity: 0.5 }), [0, 0, -1]);
    scene.add(meshA);
    scene.add(meshB);

    const camera = cameraAtOrigin();
    // Camera at z=0: A is farther (2) than B (1).
    renderer.render(scene, camera);
    expect(gpu.draws.map((draw) => draw.vertexBuffer)).toEqual([
      meshA.geometry.vertexBuffer,
      meshB.geometry.vertexBuffer,
    ]);

    // Camera at z=6: B is farther (7) than A (4).
    gpu.draws.length = 0;
    camera.position.set(0, 0, 6);
    renderer.render(scene, camera);
    expect(gpu.draws.map((draw) => draw.vertexBuffer)).toEqual([
      meshB.geometry.vertexBuffer,
      meshA.geometry.vertexBuffer,
    ]);

    // Camera at z=-6: A is farther (8) than B (5).
    gpu.draws.length = 0;
    camera.position.set(0, 0, -6);
    renderer.render(scene, camera);
    expect(gpu.draws.map((draw) => draw.vertexBuffer)).toEqual([
      meshA.geometry.vertexBuffer,
      meshB.geometry.vertexBuffer,
    ]);
  });

  it('selects blend and depth-write pipeline variants from material state and caches them', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device), { frustumCulling: false });
    const material = new BlinnPhongMaterial({ color: 0xf2735c });
    const scene = new Scene();
    scene.add(createMesh(gpu.device, material, [0, 0, -3]));
    const camera = cameraAtOrigin();

    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(1);
    expect(gpu.pipelines[0].fragment!.targets![0]!.blend).toBeUndefined();
    expect(gpu.pipelines[0].depthStencil!.depthWriteEnabled).toBe(true);
    expect(gpu.pipelines[0].depthStencil!.depthCompare).toBe('less');

    // Dropping opacity below 1 switches to the blended, depth-read-only pipeline.
    material.setOpacity(0.5);
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(2);
    expect(gpu.pipelines[1].fragment!.targets![0]!.blend).toEqual({
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    });
    expect(gpu.pipelines[1].depthStencil!.depthWriteEnabled).toBe(false);

    // Same state again: pipeline cache hit.
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(2);

    // Forcing depth writes on a transparent material creates another variant.
    material.setDepthWrite(true);
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(3);
    expect(gpu.pipelines[2].depthStencil!.depthWriteEnabled).toBe(true);
    expect(gpu.pipelines[2].fragment!.targets![0]!.blend).toBeDefined();

    // An opaque material forced to blend uses the blended pipeline even at opacity 1.
    material.setDepthWrite(null);
    material.setOpacity(1);
    material.setTransparent(true);
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(3);
    expect(gpu.draws[gpu.draws.length - 1].pipeline!.fragment!.targets![0]!.blend).toBeDefined();

    // Back to fully opaque: the original pipeline is reused from the cache.
    material.setTransparent(false);
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(3);
    expect(gpu.draws[gpu.draws.length - 1].pipeline).toBe(gpu.pipelines[0]);
  });

  it('builds pipeline variants for blend modes, culling, winding and depth compare', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device), { frustumCulling: false });
    const material = new LambertMaterial({ opacity: 0.5 });
    const scene = new Scene();
    scene.add(createMesh(gpu.device, material, [0, 0, -3]));
    const camera = cameraAtOrigin();

    const lastPipeline = (): GPURenderPipelineDescriptor => gpu.draws[gpu.draws.length - 1].pipeline!;

    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(1);
    expect(lastPipeline().primitive).toEqual({ topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' });
    expect(lastPipeline().depthStencil!.depthCompare).toBe('less');

    // Additive blending: src * srcAlpha + dst * 1, alpha accumulates.
    material.setBlendMode('additive');
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(2);
    expect(lastPipeline().fragment!.targets![0]!.blend).toEqual({
      color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    });

    // Multiply blending: src * dst, destination alpha preserved.
    material.setBlendMode('multiply');
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(3);
    expect(lastPipeline().fragment!.targets![0]!.blend).toEqual({
      color: { srcFactor: 'dst', dstFactor: 'zero', operation: 'add' },
      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
    });

    material.setCullMode('none');
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(4);
    expect(lastPipeline().primitive!.cullMode).toBe('none');
    expect(lastPipeline().fragment!.targets![0]!.blend).toEqual({
      color: { srcFactor: 'dst', dstFactor: 'zero', operation: 'add' },
      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
    });

    material.setFrontFace('cw');
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(5);
    expect(lastPipeline().primitive!.frontFace).toBe('cw');

    material.setDepthCompare('less-equal');
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(6);
    expect(lastPipeline().depthStencil!.depthCompare).toBe('less-equal');

    // Same state again: cache hit.
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(6);

    // Forcing blending off with a non-normal blend mode returns to the opaque pipeline.
    material.setBlendMode('additive');
    material.setTransparent(false);
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(7);
    expect(lastPipeline().fragment!.targets![0]!.blend).toBeUndefined();
    expect(lastPipeline().primitive).toEqual({ topology: 'triangle-list', cullMode: 'none', frontFace: 'cw' });
    expect(lastPipeline().depthStencil!.depthCompare).toBe('less-equal');
  });

  it('maps custom blend overrides into GPU blend state and keys the pipeline cache by them', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device), { frustumCulling: false });
    const material = new LambertMaterial({
      blend: {
        srcColor: 'one',
        dstColor: 'one-minus-src-color',
        srcAlpha: 'dst-alpha',
        dstAlpha: 'one-minus-dst-alpha',
        equationColor: 'max',
        equationAlpha: 'reverse-subtract',
      },
    });
    const scene = new Scene();
    scene.add(createMesh(gpu.device, material, [0, 0, -3]));
    const camera = cameraAtOrigin();

    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(1);
    // Custom blending implies the transparent pipeline (depth writes off).
    expect(gpu.pipelines[0].depthStencil!.depthWriteEnabled).toBe(false);
    expect(gpu.pipelines[0].fragment!.targets![0]!.blend).toEqual({
      color: { srcFactor: 'one', dstFactor: 'one-minus-src', operation: 'max' },
      alpha: { srcFactor: 'dst-alpha', dstFactor: 'one-minus-dst-alpha', operation: 'reverse-subtract' },
    });

    // Same resolved blend state: cache hit.
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(1);

    // Partial overrides merge on top of the blendMode preset.
    material.setBlendMode('additive').setBlend({ equationColor: 'subtract', srcColor: 'src-alpha-saturated' });
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(2);
    expect(gpu.pipelines[1].fragment!.targets![0]!.blend).toEqual({
      color: { srcFactor: 'src-alpha-saturated', dstFactor: 'one', operation: 'subtract' },
      alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    });

    // The same overrides over a different preset produce a distinct pipeline.
    material.setBlendMode('normal');
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(3);
    expect(gpu.pipelines[2].fragment!.targets![0]!.blend!.color).toEqual({
      srcFactor: 'src-alpha-saturated',
      dstFactor: 'one-minus-src-alpha',
      operation: 'subtract',
    });

    // Clearing the overrides on the normal preset with opacity 1 returns to the opaque pipeline.
    material.setOpacity(1).setBlend(null);
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(4);
    expect(gpu.pipelines[3].fragment!.targets![0]!.blend).toBeUndefined();
  });

  it('attaches non-zero depth bias to the pipeline and reuses pipelines for zero bias', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device), { frustumCulling: false });
    const material = new LambertMaterial();
    const scene = new Scene();
    scene.add(createMesh(gpu.device, material, [0, 0, -3]));
    const camera = cameraAtOrigin();

    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(1);
    const defaultDepth = gpu.pipelines[0].depthStencil!;
    expect(defaultDepth.format).toBe('depth24plus-stencil8');
    expect(defaultDepth.depthBias).toBeUndefined();
    expect(defaultDepth.depthBiasSlopeScale).toBeUndefined();
    expect(defaultDepth.depthBiasClamp).toBeUndefined();
    expect(defaultDepth.stencilFront).toBeUndefined();
    expect(defaultDepth.stencilBack).toBeUndefined();
    expect(defaultDepth.stencilReadMask).toBeUndefined();
    expect(defaultDepth.stencilWriteMask).toBeUndefined();

    material.setDepthBias(-2, -1.5, 0.25);
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(2);
    const biased = gpu.pipelines[1].depthStencil!;
    expect(biased.depthBias).toBe(-2);
    expect(biased.depthBiasSlopeScale).toBe(-1.5);
    expect(biased.depthBiasClamp).toBe(0.25);
    expect(biased.depthCompare).toBe('less');
    expect(biased.stencilFront).toBeUndefined();

    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(2);

    // Slope-only bias is a distinct variant.
    material.setDepthBias(0, 1.5);
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(3);
    expect(gpu.pipelines[2].depthStencil!.depthBias).toBe(0);
    expect(gpu.pipelines[2].depthStencil!.depthBiasSlopeScale).toBe(1.5);
    expect(gpu.pipelines[2].depthStencil!.depthBiasClamp).toBe(0);

    // Back to zero bias: the original pipeline is reused from the cache.
    material.setDepthBias(0, 0, 0);
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(3);
    expect(gpu.draws[gpu.draws.length - 1].pipeline).toBe(gpu.pipelines[0]);
  });

  it('writes stencil pipeline state, clears stencil and updates the reference only on change', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device), { frustumCulling: false });
    const scene = new Scene();
    const mask = createMesh(
      gpu.device,
      new LambertMaterial({ color: 0xff0000, stencil: { passOp: 'replace', reference: 5 } }),
      [0, 0, -3],
    );
    const overlay = createMesh(
      gpu.device,
      new LambertMaterial({ color: 0x00ff00, stencil: { compare: 'equal', reference: 5, writeMask: 0 } }),
      [0, 0, -4],
    );
    const plain = createMesh(gpu.device, new LambertMaterial(), [0, 0, -5]);
    scene.add(mask);
    scene.add(overlay);
    scene.add(plain);
    const camera = cameraAtOrigin();

    renderer.render(scene, camera);
    const attachment = gpu.passes[0].depthStencilAttachment!;
    expect(attachment.depthLoadOp).toBe('clear');
    expect((attachment as GPURenderPassDepthStencilAttachment).stencilClearValue).toBe(0);
    expect((attachment as GPURenderPassDepthStencilAttachment).stencilLoadOp).toBe('clear');
    expect((attachment as GPURenderPassDepthStencilAttachment).stencilStoreOp).toBe('store');

    // mask (replace) / overlay (equal) / plain (no stencil) pipelines, in opaque draw order.
    expect(gpu.pipelines).toHaveLength(3);
    const maskDepth = gpu.pipelines[0].depthStencil!;
    const expectedMaskFace = { compare: 'always', failOp: 'keep', depthFailOp: 'keep', passOp: 'replace' };
    expect(maskDepth.stencilFront).toEqual(expectedMaskFace);
    expect(maskDepth.stencilBack).toEqual(expectedMaskFace);
    expect(maskDepth.stencilFront).not.toBe(maskDepth.stencilBack);
    expect(maskDepth.stencilReadMask).toBe(0xff);
    expect(maskDepth.stencilWriteMask).toBe(0xff);
    const overlayDepth = gpu.pipelines[1].depthStencil!;
    expect(overlayDepth.stencilFront!.compare).toBe('equal');
    expect(overlayDepth.stencilFront!.passOp).toBe('keep');
    expect(overlayDepth.stencilWriteMask).toBe(0);
    const plainDepth = gpu.pipelines[2].depthStencil!;
    expect(plainDepth.format).toBe('depth24plus-stencil8');
    expect(plainDepth.stencilFront).toBeUndefined();

    // Only the mask changes the reference (0 -> 5); overlay reuses reference 5 and plain never touches it.
    expect(gpu.stencilReferenceCalls).toEqual([5]);
    expect(gpu.draws.map((draw) => draw.stencilReference)).toEqual([5, 5, 5]);

    // Updating the reference does not create a new pipeline, but re-sets the reference.
    (mask.material as Material).setStencil({ passOp: 'replace', reference: 7 });
    (overlay.material as Material).setStencil({ compare: 'equal', reference: 7, writeMask: 0 });
    gpu.draws.length = 0;
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(3);
    expect(gpu.stencilReferenceCalls).toEqual([5, 7]);
    expect(gpu.draws.map((draw) => draw.stencilReference)).toEqual([7, 7, 7]);

    // Changing a pipeline-level stencil field builds a new variant.
    (overlay.material as Material).setStencil({ compare: 'not-equal', reference: 7, writeMask: 0 });
    renderer.render(scene, camera);
    expect(gpu.pipelines).toHaveLength(4);
    expect(gpu.pipelines[3].depthStencil!.stencilFront!.compare).toBe('not-equal');
  });
});
