import { inflateSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import type { Engine } from '../src/core/gpu/Engine';
import { RenderTarget } from '../src/core/gpu/RenderTarget';
import { encodePng } from '../src/core/offline/png';
import { renderSequence } from '../src/core/offline/renderSequence';
import type { CapturedFrame, FrameTiming } from '../src/core/offline/renderSequence';
import { Renderer } from '../src/core/Renderer';
import { Scene } from '../src/core/scene/Scene';
import { WebGLRenderer } from '../src/core/webgl/WebGLRenderer';

function ensureGlobals(): void {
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
  g.GPUMapMode ??= { READ: 1, WRITE: 2 };
}

// ── Fake WebGPU device for readRenderTarget / renderSequence ─────────────

interface FakeBufferRecord {
  descriptor: { label?: string; size?: number; usage?: number };
  bytes: Uint8Array;
  buffer: unknown;
  mapAsyncCalls: number;
  lastMapMode: number | null;
  unmapCalls: number;
  destroyCalls: number;
}

interface FakeTextureRecord {
  descriptor: { label?: string; format?: string };
  texture: unknown;
  destroyCalls: number;
}

interface FakeCopyCall {
  texture: unknown;
  bytesPerRow: number;
  rowsPerImage: number;
  width: number;
  height: number;
  buffer: FakeBufferRecord;
}

function createFakeDevice() {
  const buffers: FakeBufferRecord[] = [];
  const textures: FakeTextureRecord[] = [];
  const copyCalls: FakeCopyCall[] = [];
  let fill: (texture: unknown, x: number, y: number, channel: number) => number = (_t, x, y, c) =>
    (x * 4 + c + y * 16) & 0xff;

  const device = {
    queue: {
      writeBuffer: () => undefined,
      writeTexture: () => undefined,
      submit: () => undefined,
    },
    createBindGroupLayout: (descriptor: unknown) => ({ descriptor }),
    createPipelineLayout: (descriptor: unknown) => ({ descriptor }),
    createSampler: (descriptor: unknown) => ({ descriptor }),
    createBuffer: (descriptor: { label?: string; size?: number; usage?: number }) => {
      const record: FakeBufferRecord = {
        descriptor,
        bytes: new Uint8Array(descriptor.size ?? 0),
        buffer: null,
        mapAsyncCalls: 0,
        lastMapMode: null,
        unmapCalls: 0,
        destroyCalls: 0,
      };
      const buffer = {
        descriptor,
        getMappedRange: () => record.bytes.buffer,
        mapAsync: async (mode: number) => {
          record.mapAsyncCalls++;
          record.lastMapMode = mode;
        },
        unmap: () => {
          record.unmapCalls++;
        },
        destroy: () => {
          record.destroyCalls++;
        },
      };
      record.buffer = buffer;
      buffers.push(record);
      return buffer;
    },
    createBindGroup: (descriptor: unknown) => ({ descriptor }),
    createShaderModule: (descriptor: unknown) => ({ descriptor }),
    createTexture: (descriptor: { label?: string; format?: string }) => {
      const record: FakeTextureRecord = { descriptor, texture: null, destroyCalls: 0 };
      const texture = {
        descriptor,
        format: descriptor.format,
        label: descriptor.label,
        createView: () => ({ descriptor }) as unknown as GPUTextureView,
        destroy: () => {
          record.destroyCalls++;
        },
      };
      record.texture = texture;
      textures.push(record);
      return texture;
    },
    pushErrorScope: () => undefined,
    popErrorScope: () => Promise.resolve(null),
    createRenderPipeline: (descriptor: { label?: string }) => ({ label: descriptor.label }) as unknown as GPURenderPipeline,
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
      copyTextureToBuffer: (
        source: { texture: unknown },
        destination: { buffer: unknown; bytesPerRow: number; rowsPerImage?: number },
        size: { width: number; height: number },
      ) => {
        const record = buffers.find((entry) => entry.buffer === destination.buffer)!;
        const { width, height } = size;
        const bytesPerRow = destination.bytesPerRow;
        record.bytes.fill(0xaa);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            for (let c = 0; c < 4; c++) {
              record.bytes[y * bytesPerRow + x * 4 + c] = fill(source.texture, x, y, c);
            }
          }
        }
        copyCalls.push({
          texture: source.texture,
          bytesPerRow,
          rowsPerImage: destination.rowsPerImage ?? 1,
          width,
          height,
          buffer: record,
        });
      },
      finish: () => ({}) as GPUCommandBuffer,
    }),
  };

  return {
    device: device as unknown as GPUDevice,
    buffers,
    textures,
    copyCalls,
    setFill: (fn: typeof fill) => {
      fill = fn;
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

// ── Fake WebGL 2 context for readPixels / renderSequence ──────────────────

interface FakeGlCall {
  name: string;
  args: unknown[];
}

function createOfflineFakeGL(canvas: { width: number; height: number }): {
  gl: WebGL2RenderingContext;
  calls: FakeGlCall[];
} {
  const calls: FakeGlCall[] = [];
  const constants = new Map<string, number>();
  let nextConstant = 0x2000;
  const constantOf = (name: string): number => {
    if (!constants.has(name)) constants.set(name, nextConstant++);
    return constants.get(name)!;
  };
  const specials: Record<string, (...args: any[]) => unknown> = {
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getShaderInfoLog: () => '',
    getProgramInfoLog: () => '',
    getExtension: () => null,
    getParameter: () => 0,
    isContextLost: () => false,
    getUniformLocation: (_program: unknown, name: string) => ({ name }),
    checkFramebufferStatus: () => constantOf('FRAMEBUFFER_COMPLETE'),
    readPixels: (
      _x: number,
      _y: number,
      width: number,
      height: number,
      _format: number,
      _type: number,
      out: Uint8Array,
    ) => {
      // WebGL rows are bottom-up: gl row 0 is the bottom of the image.
      for (let glY = 0; glY < height; glY++) {
        for (let x = 0; x < width; x++) {
          const i = (glY * width + x) * 4;
          out[i] = x;
          out[i + 1] = glY;
          out[i + 2] = 77;
          out[i + 3] = 255;
        }
      }
    },
  };
  const base: Record<string, unknown> = {};
  Object.defineProperty(base, 'drawingBufferWidth', { get: () => canvas.width });
  Object.defineProperty(base, 'drawingBufferHeight', { get: () => canvas.height });
  const gl = new Proxy(base, {
    get(target, prop) {
      if (typeof prop !== 'string') return undefined;
      if (prop in target) return (target as Record<string, unknown>)[prop];
      if (prop in specials) {
        return (...args: unknown[]) => {
          const result = specials[prop](...args);
          calls.push({ name: prop, args });
          return result;
        };
      }
      if (/^[A-Z][A-Z0-9_]*$/.test(prop)) return constantOf(prop);
      return (...args: unknown[]) => {
        const result = prop.startsWith('create') ? { kind: prop } : undefined;
        calls.push({ name: prop, args });
        return result;
      };
    },
  }) as unknown as WebGL2RenderingContext;
  return { gl, calls };
}

function createFakeCanvas(gl: WebGL2RenderingContext, width = 320, height = 240): HTMLCanvasElement {
  return {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    getContext: (type: string) => (type === 'webgl2' ? gl : null),
  } as unknown as HTMLCanvasElement;
}

function createFakeWebGLRenderer(width = 320, height = 240) {
  const canvas: { width: number; height: number } = { width, height };
  const { gl, calls } = createOfflineFakeGL(canvas);
  const element = createFakeCanvas(gl, width, height);
  Object.defineProperty(element, 'width', {
    get: () => canvas.width,
    set: (value: number) => {
      canvas.width = value;
    },
  });
  Object.defineProperty(element, 'height', {
    get: () => canvas.height,
    set: (value: number) => {
      canvas.height = value;
    },
  });
  const renderer = new WebGLRenderer(element);
  return { renderer, canvas, calls };
}

beforeAll(() => ensureGlobals());

// ── PNG ────────────────────────────────────────────────────────────────────

const TEST_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function testCrc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = TEST_CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

describe('encodePng', () => {
  it('encodes RGBA8 pixels into a valid PNG with filter-0 scanlines', async () => {
    const data = new Uint8Array([
      255, 0, 0, 255, // top-left: red
      0, 255, 0, 128, // top-right: half green
      0, 0, 255, 255, // bottom-left: blue
      10, 20, 30, 40, // bottom-right
    ]);
    const png = await encodePng({ width: 2, height: 2, data });

    expect(Array.from(png.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const chunks: Array<{ type: string; data: Uint8Array }> = [];
    let offset = 8;
    while (offset < png.length) {
      const length = readUint32BE(png, offset);
      const type = String.fromCharCode(png[offset + 4], png[offset + 5], png[offset + 6], png[offset + 7]);
      const chunkData = png.subarray(offset + 8, offset + 8 + length);
      const storedCrc = readUint32BE(png, offset + 8 + length);
      const computedCrc = testCrc32(png.subarray(offset + 4, offset + 8 + length));
      expect(storedCrc).toBe(computedCrc);
      chunks.push({ type, data: chunkData });
      offset += 12 + length;
    }
    expect(offset).toBe(png.length);
    expect(chunks.map((chunk) => chunk.type)).toEqual(['IHDR', 'IDAT', 'IEND']);

    const ihdr = chunks[0].data;
    expect(readUint32BE(ihdr, 0)).toBe(2);
    expect(readUint32BE(ihdr, 4)).toBe(2);
    expect(Array.from(ihdr.subarray(8))).toEqual([8, 6, 0, 0, 0]);

    const raw = new Uint8Array(inflateSync(chunks[1].data));
    expect(Array.from(raw)).toEqual([
      0, 255, 0, 0, 255, 0, 255, 0, 128, // filter 0 + row 0
      0, 0, 0, 255, 255, 10, 20, 30, 40, // filter 0 + row 1
    ]);
    expect(chunks[2].data.length).toBe(0);
  });

  it('rejects invalid dimensions and short pixel data', async () => {
    await expect(encodePng({ width: 0, height: 2, data: new Uint8Array(8) })).rejects.toThrow(
      /encodePng requires positive integer dimensions/,
    );
    await expect(encodePng({ width: 2, height: 2, data: new Uint8Array(15) })).rejects.toThrow(
      /encodePng pixel data must contain at least 16 bytes/,
    );
  });
});

// ── WebGL readPixels ──────────────────────────────────────────────────────

describe('WebGLRenderer.readPixels', () => {
  it('reads the drawing buffer and flips bottom-up rows to top-left origin', () => {
    const { renderer } = createFakeWebGLRenderer(3, 2);
    const pixels = renderer.readPixels();
    expect(pixels.width).toBe(3);
    expect(pixels.height).toBe(2);
    expect(pixels.data.length).toBe(3 * 2 * 4);
    // Top row of the output comes from GL row 1 (the top of the framebuffer).
    expect(Array.from(pixels.data.subarray(0, 4))).toEqual([0, 1, 77, 255]);
    expect(Array.from(pixels.data.subarray(4, 8))).toEqual([1, 1, 77, 255]);
    // Bottom row comes from GL row 0.
    expect(Array.from(pixels.data.subarray(12, 16))).toEqual([0, 0, 77, 255]);
  });
});

// ── renderSequence (WebGL 2) ──────────────────────────────────────────────

describe('renderSequence (WebGL 2)', () => {
  it('renders with a fixed timestep, flips rows and restores the canvas size', async () => {
    const { renderer, canvas, calls } = createFakeWebGLRenderer(320, 240);
    const camera = new PerspectiveCamera();
    const times: number[] = [];
    const deltas: number[] = [];
    const progresses: number[] = [];
    const sizesDuringFrames: Array<[number, number]> = [];
    const readPixelsBeforeFrame: number[] = [];
    const order: string[] = [];
    const captured: CapturedFrame[] = [];

    const result = await renderSequence({
      renderer,
      scene: new Scene(),
      camera,
      width: 4,
      height: 2,
      fps: 10,
      frames: 3,
      startTime: 1.5,
      onFrame: (timing) => {
        order.push('onFrame');
        times.push(timing.time);
        deltas.push(timing.delta);
        progresses.push(timing.progress);
        sizesDuringFrames.push([canvas.width, canvas.height]);
        readPixelsBeforeFrame.push(calls.filter((call) => call.name === 'readPixels').length);
      },
      onCapturedFrame: async (frame, timing) => {
        order.push('onCapturedFrame');
        await Promise.resolve();
        expect(timing.frame).toBe(frame.frame);
        captured.push(frame);
      },
    });

    expect(times).toEqual([1.5, 1.6, 1.7]);
    expect(deltas).toEqual([0.1, 0.1, 0.1]);
    expect(progresses[0]).toBe(0);
    expect(progresses[1]).toBeCloseTo(0.5, 10);
    expect(progresses[2]).toBe(1);
    expect(sizesDuringFrames).toEqual([
      [4, 2],
      [4, 2],
      [4, 2],
    ]);
    expect(readPixelsBeforeFrame).toEqual([0, 1, 2]);
    expect(order).toEqual(['onFrame', 'onCapturedFrame', 'onFrame', 'onCapturedFrame', 'onFrame', 'onCapturedFrame']);
    expect(calls.filter((call) => call.name === 'readPixels').length).toBe(3);
    expect(calls.filter((call) => call.name === 'clear').length).toBeGreaterThanOrEqual(3);

    expect(captured).toHaveLength(3);
    expect(captured[0].width).toBe(4);
    expect(captured[0].height).toBe(2);
    expect(captured[0].data.length).toBe(4 * 2 * 4);
    expect(captured[0].frame).toBe(0);
    expect(captured[0].time).toBe(1.5);
    // Row 0 is the top row (GL row 1) after the Y flip.
    expect(Array.from(captured[0].data.subarray(0, 4))).toEqual([0, 1, 77, 255]);
    expect(Array.from(captured[0].data.subarray(16, 20))).toEqual([0, 0, 77, 255]);

    expect(result).toEqual({ width: 4, height: 2, fps: 10, frames: 3, duration: 0.3 });
    expect(canvas.width).toBe(320);
    expect(canvas.height).toBe(240);
  });

  it('derives the frame count from duration and reports progress', async () => {
    const { renderer } = createFakeWebGLRenderer();
    const camera = new PerspectiveCamera();
    const times: number[] = [];
    const progressEvents: Array<[number, number]> = [];
    const result = await renderSequence({
      renderer,
      scene: new Scene(),
      camera,
      width: 2,
      height: 2,
      fps: 4,
      duration: 0.5,
      onFrame: (timing: FrameTiming) => {
        times.push(timing.time);
      },
      onCapturedFrame: () => undefined,
      onProgress: (completed, total) => {
        progressEvents.push([completed, total]);
      },
    });
    expect(times).toEqual([0, 0.25]);
    expect(progressEvents).toEqual([
      [1, 2],
      [2, 2],
    ]);
    expect(result).toEqual({ width: 2, height: 2, fps: 4, frames: 2, duration: 0.5 });
  });

  it('stops early on abort and still restores the canvas size', async () => {
    const { renderer, canvas } = createFakeWebGLRenderer(320, 240);
    const controller = new AbortController();
    let capturedCount = 0;
    const result = await renderSequence({
      renderer,
      scene: new Scene(),
      camera: new PerspectiveCamera(),
      width: 8,
      height: 8,
      fps: 30,
      duration: 2,
      signal: controller.signal,
      onCapturedFrame: () => {
        capturedCount++;
        controller.abort();
      },
    });
    expect(capturedCount).toBe(1);
    expect(result.frames).toBe(1);
    expect(result.duration).toBe(2);
    expect(canvas.width).toBe(320);
    expect(canvas.height).toBe(240);
  });

  it('validates options before rendering', async () => {
    const { renderer } = createFakeWebGLRenderer();
    const base = {
      renderer,
      scene: new Scene(),
      camera: new PerspectiveCamera(),
      width: 4,
      height: 4,
      onCapturedFrame: () => undefined,
    };
    await expect(renderSequence(base)).rejects.toThrow(/requires either "frames" or "duration"/);
    await expect(renderSequence({ ...base, width: 0, frames: 1 })).rejects.toThrow(/width must be a positive integer/);
    await expect(renderSequence({ ...base, fps: 0, frames: 1 })).rejects.toThrow(/fps must be a positive finite number/);
    await expect(renderSequence({ ...base, frames: 1.5 })).rejects.toThrow(/frames must be a positive integer/);
    await expect(renderSequence({ ...base, duration: 0 })).rejects.toThrow(/duration must be a positive finite number/);
  });
});

// ── Renderer.readRenderTarget / renderSequence (WebGPU) ───────────────────

describe('Renderer.readRenderTarget and renderSequence (WebGPU)', () => {
  it('reads a rgba8unorm target with 256-byte aligned rows stripped to tight RGBA8', async () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const target = new RenderTarget(gpu.device, { width: 5, height: 3, format: 'rgba8unorm', label: 'test-target' });

    const pixels = await renderer.readRenderTarget(target);

    expect(gpu.copyCalls).toHaveLength(1);
    const call = gpu.copyCalls[0];
    expect(call.texture).toBe(target.texture);
    expect(call.width).toBe(5);
    expect(call.height).toBe(3);
    expect(call.bytesPerRow).toBe(256);
    expect(call.rowsPerImage).toBe(3);
    expect(call.buffer.descriptor.usage).toBe(GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ);
    expect(call.buffer.mapAsyncCalls).toBe(1);
    expect(call.buffer.lastMapMode).toBe(GPUMapMode.READ);
    expect(call.buffer.unmapCalls).toBe(1);
    expect(call.buffer.destroyCalls).toBe(1);

    expect(pixels.length).toBe(5 * 3 * 4);
    for (let y = 0; y < 3; y++) {
      for (let x = 0; x < 5; x++) {
        for (let c = 0; c < 4; c++) {
          expect(pixels[(y * 5 + x) * 4 + c]).toBe((x * 4 + c + y * 16) & 0xff);
        }
      }
    }
  });

  it('swaps BGRA channel order for bgra8unorm targets', async () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    gpu.setFill((_texture, x, _y, c) => [10 + x, 20 + x, 30 + x, 255][c]);
    const target = new RenderTarget(gpu.device, { width: 2, height: 2, format: 'bgra8unorm', label: 'bgra-target' });

    const pixels = await renderer.readRenderTarget(target);

    expect(Array.from(pixels.subarray(0, 8))).toEqual([30, 20, 10, 255, 31, 21, 11, 255]);
    expect(Array.from(pixels.subarray(8, 16))).toEqual([30, 20, 10, 255, 31, 21, 11, 255]);
  });

  it('reads sRGB-storage targets without channel swap', async () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const target = new RenderTarget(gpu.device, { width: 2, height: 1, format: 'rgba8unorm', srgb: true });
    expect(target.texture.format).toBe('rgba8unorm-srgb');

    const pixels = await renderer.readRenderTarget(target);

    expect(gpu.copyCalls[0].bytesPerRow).toBe(256);
    expect(Array.from(pixels)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('rejects targets that are not 8-bit unorm color formats', async () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const target = new RenderTarget(gpu.device, { width: 2, height: 2, format: 'rgba16float' });

    await expect(renderer.readRenderTarget(target)).rejects.toThrow(
      /readRenderTarget requires an 8-bit unorm color format/,
    );
    expect(gpu.copyCalls).toHaveLength(0);
    expect(gpu.buffers.some((buffer) => buffer.descriptor.usage === (GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ))).toBe(false);
  });

  it('renders a sequence into an internal RenderTarget and destroys it afterwards', async () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const times: number[] = [];
    const captured: CapturedFrame[] = [];

    const result = await renderSequence({
      renderer,
      scene: new Scene(),
      camera: new PerspectiveCamera(),
      width: 4,
      height: 2,
      fps: 5,
      frames: 2,
      onFrame: (timing) => {
        times.push(timing.time);
      },
      onCapturedFrame: (frame) => {
        captured.push(frame);
      },
    });

    expect(times).toEqual([0, 0.2]);
    expect(result).toEqual({ width: 4, height: 2, fps: 5, frames: 2, duration: 0.4 });
    expect(captured).toHaveLength(2);
    expect(captured[0].width).toBe(4);
    expect(captured[0].height).toBe(2);
    expect(captured[0].data.length).toBe(32);
    expect(captured[0].data[0]).toBe(0);
    expect(captured[0].data[4]).toBe(4);
    expect(captured[0].data[16]).toBe(16);
    expect(captured[0].time).toBe(0);
    expect(captured[1].time).toBe(0.2);

    const targetRecord = gpu.textures.find((entry) => entry.descriptor.label === 'wgsl-engine:offline-target:color');
    const depthRecord = gpu.textures.find((entry) => entry.descriptor.label === 'wgsl-engine:offline-target:depth');
    expect(targetRecord).toBeDefined();
    expect(targetRecord!.destroyCalls).toBe(1);
    expect(depthRecord!.destroyCalls).toBe(1);
  });

  it('reuses a caller-provided target and validates its size', async () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const target = new RenderTarget(gpu.device, { width: 4, height: 2, format: 'rgba8unorm', label: 'reused-target' });
    const targetRecord = gpu.textures.find((entry) => entry.descriptor.label === 'reused-target:color')!;

    const result = await renderSequence({
      renderer,
      scene: new Scene(),
      camera: new PerspectiveCamera(),
      width: 4,
      height: 2,
      fps: 5,
      frames: 1,
      target,
      onCapturedFrame: () => undefined,
    });
    expect(result.frames).toBe(1);
    expect(targetRecord.destroyCalls).toBe(0);

    let called = false;
    await expect(
      renderSequence({
        renderer,
        scene: new Scene(),
        camera: new PerspectiveCamera(),
        width: 8,
        height: 2,
        fps: 5,
        frames: 1,
        target,
        onCapturedFrame: () => {
          called = true;
        },
      }),
    ).rejects.toThrow(/target size must match output size \(8x2\), got 4x2/);
    expect(called).toBe(false);
  });
});
