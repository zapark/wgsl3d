import { afterEach, describe, expect, it, vi } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { createBoxGeometry, createBoxGeometryData } from '../src/core/buffer/primitives/box';
import { createPlaneGeometry, createPlaneGeometryData } from '../src/core/buffer/primitives/plane';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import { Texture } from '../src/core/gpu/Texture';
import { defineMaterial } from '../src/core/material/defineMaterial';
import { Material } from '../src/core/material/Material';
import {
  BasicMaterial,
  BlinnPhongMaterial,
  LambertMaterial,
  PbrMaterial,
  basicDefinition,
  blinnPhongDefinition,
  pbrDefinition,
  lambertDefinition,
} from '../src/core/material/materials';
import { Mat4 } from '../src/core/math/Mat4';
import { Vec3 } from '../src/core/math/Vec3';
import { InstancedMesh } from '../src/core/scene/InstancedMesh';
import { AmbientLight, DirectionalLight, PointLight, SpotLight } from '../src/core/scene/Light';
import { Fog } from '../src/core/scene/Fog';
import { Mesh } from '../src/core/scene/Mesh';
import { Scene } from '../src/core/scene/Scene';
import { createFallbackRenderer } from '../src/core/webgl/createFallbackRenderer';
import { createWebGLMaterialShader, createWebGLShadowShader, resolveWebGLMaterialKind } from '../src/core/webgl/shaders';
import { WebGLRenderer } from '../src/core/webgl/WebGLRenderer';

interface FakeCall {
  name: string;
  args: unknown[];
  result?: unknown;
}

function createFakeGL(overrides: Record<string, (...args: any[]) => unknown> = {}): { gl: WebGL2RenderingContext; calls: FakeCall[] } {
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
    getExtension: () => null,
    getParameter: () => 0,
    isContextLost: () => false,
    getUniformLocation: (_program: unknown, name: string) => ({ name }),
    checkFramebufferStatus: () => constantOf('FRAMEBUFFER_COMPLETE'),
    ...overrides,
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

function fakeCanvas(gl: WebGL2RenderingContext | null): HTMLCanvasElement {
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

function uniformCalls(calls: FakeCall[], uniformName: string): FakeCall[] {
  return calls.filter(
    (call) => call.name.startsWith('uniform') && (call.args[0] as { name?: string } | undefined)?.name === uniformName,
  );
}

function lastUniform(calls: FakeCall[], uniformName: string): FakeCall {
  const list = uniformCalls(calls, uniformName);
  if (list.length === 0) throw new Error(`Uniform "${uniformName}" was never uploaded.`);
  return list[list.length - 1];
}

function createTestRenderer(
  options: ConstructorParameters<typeof WebGLRenderer>[1] = {},
  glOverrides: Record<string, (...args: any[]) => unknown> = {},
) {
  const { gl, calls } = createFakeGL(glOverrides);
  const canvas = fakeCanvas(gl);
  const renderer = new WebGLRenderer(canvas, options);
  return { gl, calls, canvas, renderer };
}

function quadWithIndexCount(indexCount: number): Geometry {
  return new Geometry(null, {
    vertices: createPlaneGeometryData(1, 1).vertices,
    indices: new Uint16Array(indexCount).fill(0),
  });
}

describe('WebGL shader sources', () => {
  it('generates GLSL ES 3.00 material shaders for static and instanced draws', () => {
    const staticLambert = createWebGLMaterialShader('lambert', false);
    expect(staticLambert.vertex).toContain('#version 300 es');
    expect(staticLambert.vertex).not.toContain('iModel0');

    const instancedLambert = createWebGLMaterialShader('lambert', true);
    expect(instancedLambert.vertex).toContain('layout(location = 4) in vec4 iModel0');
    expect(instancedLambert.vertex).toContain('layout(location = 12) in vec4 iColor');
    expect(instancedLambert.vertex).toContain('aColor * iColor.rgb');

    for (const kind of ['basic', 'lambert', 'blinn-phong'] as const) {
      const sources = createWebGLMaterialShader(kind, false);
      expect(sources.fragment).toContain('#version 300 es');
      expect(sources.fragment).toContain('precision highp sampler2DShadow');
      expect(sources.fragment).toContain('dFdx');
      expect(sources.fragment).toContain('texture(uShadowTexture');
      expect(sources.fragment).toContain('materialAmbient');
      expect(sources.fragment).toContain('materialLight');
    }
    expect(createWebGLMaterialShader('basic', false).fragment).toContain('return vec3(0.0);');
    expect(createWebGLMaterialShader('lambert', false).fragment).toContain('lambertDiffuse');
    expect(createWebGLMaterialShader('blinn-phong', false).fragment).toContain('blinnPhongSpecular');
    const lambertFragment = createWebGLMaterialShader('lambert', false).fragment;
    expect(lambertFragment).toContain('vec3 faceNormal = gl_FrontFacing ? vNormal : -vNormal;');
    expect(lambertFragment).toContain('perturbNormalFromMap(\n    faceNormal,');
    expect(lambertFragment).toContain('sampleShadow(vWorldPosition, faceNormal)');
    expect(lambertFragment).toContain('uniform vec4 uRenderParams;');
    expect(lambertFragment).toContain('bool linearWorkflow = uRenderParams.z > 0.5;');
    expect(lambertFragment).toContain('decodeColor(uMaterialColor.rgb, linearWorkflow)');
    expect(lambertFragment).toContain('decodeColor(vColor, linearWorkflow)');
    expect(lambertFragment).toContain('decodeColor(sampled.rgb, linearWorkflow)');
    expect(lambertFragment).toContain('decodeColor(uAmbientColor, linearWorkflow)');
    expect(lambertFragment).toContain('decodeColor(uLightColors[i], linearWorkflow)');
    expect(lambertFragment).toContain('decodeColor(uPointLightColors[i].rgb, linearWorkflow)');
    expect(lambertFragment).toContain('decodeColor(uSpotLightColors[i].rgb, linearWorkflow)');
    expect(lambertFragment).toContain('if (uRenderParams.w > 0.5) {\n    shaded = linearToSrgb(shaded);\n  }');
    expect(lambertFragment).toContain('vec3 srgbToLinear(vec3 color)');
    expect(lambertFragment).toContain('vec3 linearToSrgb(vec3 color)');
    expect(lambertFragment).toContain('<= 0.04045');
    expect(lambertFragment).toContain('0.0031308');
    expect(lambertFragment).toContain('for (int y = -1; y <= 1; y++)');
    expect(lambertFragment).toContain('for (int x = -1; x <= 1; x++)');
    expect(lambertFragment).toContain('uRenderParams.y * radius');
    expect(lambertFragment).toContain('lit /= 9.0;');

    const staticShadow = createWebGLShadowShader(false);
    expect(staticShadow.vertex).toContain('uModel');
    expect(staticShadow.vertex).not.toContain('iModel0');
    const instancedShadow = createWebGLShadowShader(true);
    expect(instancedShadow.vertex).toContain('layout(location = 7) in vec4 iModel3');
    expect(instancedShadow.fragment).toContain('fragColor = vec4(1.0);');

    for (const declaration of [
      'uniform vec4 uPointLightPositions[4];',
      'uniform vec4 uPointLightColors[4];',
      'uniform vec4 uSpotLightPositions[4];',
      'uniform vec4 uSpotLightDirections[4];',
      'uniform vec4 uSpotLightColors[4];',
      'uniform vec4 uSpotLightParams[4];',
    ]) {
      expect(lambertFragment).toContain(declaration);
    }
    expect(lambertFragment).toContain('uPointLightPositions[i].xyz - vWorldPosition');
    expect(lambertFragment).toContain('pow(ratio, uPointLightColors[i].w)');
    expect(lambertFragment).toContain('uSpotLightPositions[i].xyz - vWorldPosition');
    expect(lambertFragment).toContain('smoothstep(uSpotLightDirections[i].w, uSpotLightParams[i].x, cosAngle)');
    expect(lambertFragment).toContain('pow(ratio, uSpotLightColors[i].w) * cone');
    expect(lambertFragment.match(/for \(int i = 0; i < 4; i\+\+\)/g)).toHaveLength(3);

    expect(lambertFragment).toContain('precision highp sampler2DArrayShadow;');
    expect(lambertFragment).toContain('uniform sampler2DShadow uSpotShadowTexture;');
    expect(lambertFragment).toContain('uniform sampler2DArrayShadow uPointShadowTexture;');
    for (const declaration of [
      'uniform mat4 uSpotShadowViewProjection;',
      'uniform vec4 uSpotShadowParams;',
      'uniform vec4 uPointShadowParams;',
      'uniform vec4 uShadowRenderParams;',
      'uniform vec4 uPointShadowRange;',
    ]) {
      expect(lambertFragment).toContain(declaration);
    }
    expect(lambertFragment).toContain('sampleSpotShadow(vWorldPosition, faceNormal)');
    expect(lambertFragment).toContain('samplePointShadow(vWorldPosition, faceNormal, uPointLightPositions[i].xyz)');
    expect(lambertFragment).toContain('ndc = vec2(delta.z * sign, delta.y) / ad.x;');
    expect(lambertFragment).toContain('layer = delta.x >= 0.0 ? 0 : 1;');
    expect(lambertFragment).toContain('ndc = vec2(delta.x * sign, delta.z) / ad.y;');
    expect(lambertFragment).toContain('layer = delta.y >= 0.0 ? 2 : 3;');
    expect(lambertFragment).toContain('ndc = vec2(delta.x * sign, delta.y) / ad.z;');
    expect(lambertFragment).toContain('layer = delta.z >= 0.0 ? 4 : 5;');
  });

  it('maps built-in definitions to matching kinds and everything else to lambert', () => {
    expect(resolveWebGLMaterialKind(basicDefinition)).toBe('basic');
    expect(resolveWebGLMaterialKind(blinnPhongDefinition)).toBe('blinn-phong');
    expect(resolveWebGLMaterialKind(lambertDefinition)).toBe('lambert');
    const custom = defineMaterial({ name: 'custom', wgsl: '', ambientFunction: 'a', lightFunction: 'b' });
    expect(resolveWebGLMaterialKind(custom)).toBe('lambert');
  });
});

describe('device-neutral resources (device = null)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('Geometry keeps CPU data and skips WebGPU buffers', () => {
    const vertices = new Float32Array(2 * 11).fill(1);
    const indices = new Uint16Array([0, 1, 0]);
    const geometry = new Geometry(null, { vertices, indices });
    expect(geometry.vertexBuffer).toBeNull();
    expect(geometry.indexBuffer).toBeNull();
    expect(geometry.vertices).toBe(vertices);
    expect(geometry.indices).toBe(indices);
    expect(geometry.vertexCount).toBe(2);
    expect(geometry.indexCount).toBe(3);
    expect(geometry.indexFormat).toBe('uint16');
    expect(() => geometry.destroy()).not.toThrow();

    const box = createBoxGeometry(null);
    expect(box.vertexBuffer).toBeNull();
    expect(box.vertexCount).toBe(24);
    expect(box.indexCount).toBe(36);
    expect(createPlaneGeometry(null, 2, 3).vertexBuffer).toBeNull();
  });

  it('Texture.fromData keeps a CPU copy of the pixels without GPU resources', () => {
    const data = new Uint8Array([1, 2, 3, 255, 5, 6, 7, 255]);
    const texture = Texture.fromData(null, data, 2, 1, {
      magFilter: 'nearest',
      addressModeU: 'clamp-to-edge',
      label: 'cpu',
    });
    data[0] = 99;
    expect(texture.texture).toBeNull();
    expect(texture.view).toBeNull();
    expect(texture.sampler).toBeNull();
    expect(texture.width).toBe(2);
    expect(texture.height).toBe(1);
    expect(Array.from(texture.pixels!)).toEqual([1, 2, 3, 255, 5, 6, 7, 255]);
    expect(texture.magFilter).toBe('nearest');
    expect(texture.minFilter).toBe('linear');
    expect(texture.addressModeU).toBe('clamp-to-edge');
    expect(texture.addressModeV).toBe('repeat');
    expect(texture.flipY).toBe(false);
    expect(() => texture.destroy()).not.toThrow();
    expect(() => Texture.fromData(null, new Uint8Array(3), 1, 1)).toThrow('Texture data is too small');
  });

  it('Texture.fromSource extracts RGBA pixels through a 2D canvas when device is null', () => {
    const imageData = new Uint8ClampedArray([9, 8, 7, 255, 6, 5, 4, 128, 3, 2, 1, 255, 0, 0, 0, 0]);
    const drawImage = vi.fn();
    const getImageData = vi.fn(() => ({ data: imageData }));
    class FakeOffscreenCanvas {
      width: number;
      height: number;
      constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
      }
      getContext(type: string) {
        expect(type).toBe('2d');
        return { drawImage, getImageData };
      }
    }
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
    const source = { width: 2, height: 2 } as unknown as GPUCopyExternalImageSource;
    const texture = Texture.fromSource(null, source, { flipY: true });
    expect(texture.texture).toBeNull();
    expect(texture.width).toBe(2);
    expect(texture.height).toBe(2);
    expect(texture.flipY).toBe(true);
    expect(drawImage).toHaveBeenCalledWith(source, 0, 0, 2, 2);
    expect(getImageData).toHaveBeenCalledWith(0, 0, 2, 2);
    expect(Array.from(texture.pixels!)).toEqual(Array.from(imageData));
  });

  it('InstancedMesh keeps instanceData on the CPU and skips GPU upload without a device', () => {
    const geometry = new Geometry(null, createBoxGeometryData(1));
    const instanced = new InstancedMesh(null, geometry, new LambertMaterial(), 3);
    expect(instanced.instanceBuffer).toBeNull();
    expect(instanced.capacity).toBe(3);
    expect(instanced.count).toBe(3);
    instanced.setTransformAt(1, [1, 2, 3], [0, Math.PI / 2, 0], [2, 2, 2]);
    instanced.setColorAt(1, 0xff0000);
    const base = 36;
    expect(instanced.instanceData[base + 12]).toBeCloseTo(1);
    expect(instanced.instanceData[base + 13]).toBeCloseTo(2);
    expect(instanced.instanceData[base + 14]).toBeCloseTo(3);
    expect(instanced.instanceData[base + 32]).toBeCloseTo(1);
    expect(instanced.instanceData[base + 33]).toBeCloseTo(0);
    const writeBuffer = vi.fn();
    instanced.uploadIfDirty({ writeBuffer } as unknown as GPUQueue);
    expect(writeBuffer).not.toHaveBeenCalled();
    expect(() => instanced.destroy()).not.toThrow();
  });
});

describe('WebGLRenderer', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('throws a clear error when WebGL 2 is unavailable', () => {
    expect(() => new WebGLRenderer(fakeCanvas(null))).toThrow('[wgsl-engine] WebGL 2 is not available on this canvas.');
  });

  it('isSupported probes for a WebGL 2 context', () => {
    expect(WebGLRenderer.isSupported()).toBe(false);
    vi.stubGlobal('WebGL2RenderingContext', class {});
    const { gl } = createFakeGL();
    expect(WebGLRenderer.isSupported(fakeCanvas(gl))).toBe(true);
    expect(WebGLRenderer.isSupported(fakeCanvas(null))).toBe(false);
  });

  it('clears, enables depth/cull state and uploads clip-fixed viewProjection, lights and material uniforms', () => {
    const { gl, calls, renderer } = createTestRenderer({ clearColor: '#102030' });
    const scene = new Scene();
    scene.add(new AmbientLight({ color: [0.5, 0.5, 0.5], intensity: 0.4 }));
    scene.add(new DirectionalLight({ direction: [1, -2, 0], color: [1, 0.5, 0.25], intensity: 2 }));
    const geometry = new Geometry(null, createPlaneGeometryData(1, 1));
    scene.add(new Mesh(geometry, new LambertMaterial({ color: 0x336699, uvScale: 3 })));
    const camera = new PerspectiveCamera({ position: [0, 2, 4], aspect: 4 / 3 });
    renderer.render(scene, camera);

    expect(callsNamed(calls, 'clearColor')[0].args.slice(0, 4)).toEqual([16 / 255, 32 / 255, 48 / 255, 1]);
    expect(callsNamed(calls, 'clear').pop()!.args[0]).toBe(
      gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT,
    );
    const enabled = callsNamed(calls, 'enable').map((call) => call.args[0]);
    expect(enabled).toEqual(expect.arrayContaining([gl.DEPTH_TEST, gl.CULL_FACE]));
    expect(callsNamed(calls, 'cullFace')[0].args[0]).toBe(gl.BACK);
    expect(callsNamed(calls, 'frontFace')[0].args[0]).toBe(gl.CCW);
    expect(callsNamed(calls, 'disable')[0].args[0]).toBe(gl.BLEND);
    expect(callsNamed(calls, 'viewport')[0].args).toEqual([0, 0, 320, 240]);

    const draws = callsNamed(calls, 'drawElements');
    expect(draws).toHaveLength(1);
    expect(draws[0].args.slice(1)).toEqual([geometry.indexCount, gl.UNSIGNED_SHORT, 0]);

    const clipFix = new Mat4();
    clipFix.elements.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2, 0, 0, 0, -1, 1]);
    const expectedViewProjection = new Mat4().multiplyMatrices(clipFix, camera.updateViewProjection());
    const uploadedViewProjection = lastUniform(calls, 'uViewProjection').args[2] as Float32Array;
    for (let i = 0; i < 16; i++) {
      expect(uploadedViewProjection[i]).toBeCloseTo(expectedViewProjection.elements[i], 5);
    }

    expect(lastUniform(calls, 'uCameraPosition').args.slice(1)).toEqual([0, 2, 4]);
    const ambient = lastUniform(calls, 'uAmbientColor').args.slice(1).map((value) => Number(value));
    for (const component of ambient) expect(component).toBeCloseTo(0.2, 6);

    const directions = Array.from(lastUniform(calls, 'uLightDirections[0]').args[1] as Float32Array);
    const length = Math.sqrt(5);
    expect(directions[0]).toBeCloseTo(-1 / length, 5);
    expect(directions[1]).toBeCloseTo(2 / length, 5);
    expect(directions[2]).toBeCloseTo(0, 5);
    const lightColors = Array.from(lastUniform(calls, 'uLightColors[0]').args[1] as Float32Array);
    expect(lightColors.slice(0, 3)).toEqual([2, 1, 0.5]);

    const materialColor = lastUniform(calls, 'uMaterialColor').args.slice(1).map((value) => Number(value));
    expect(materialColor[0]).toBeCloseTo(0x33 / 255, 6);
    expect(materialColor[1]).toBeCloseTo(0x66 / 255, 6);
    expect(materialColor[2]).toBeCloseTo(0x99 / 255, 6);
    expect(materialColor[3]).toBe(1);
    expect(lastUniform(calls, 'uMaterialParams').args.slice(1).map((value) => Number(value))).toEqual([1, 1, 1, 3]);

    expect(lastUniform(calls, 'uBaseColorTexture').args[1]).toBe(0);
    expect(lastUniform(calls, 'uNormalTexture').args[1]).toBe(1);
    expect(lastUniform(calls, 'uShadowTexture').args[1]).toBe(2);
    expect(lastUniform(calls, 'uShadowParams').args.slice(1)).toEqual([0, 0, 1, -1]);
    expect(lastUniform(calls, 'uRenderParams').args.slice(1)).toEqual([0, 0, 0, 0]);

    // Without a shadow-casting light the 1x1 default depth textures back units 2, 6 and 7.
    const textures = callsNamed(calls, 'createTexture').map((call) => call.result);
    expect(textures).toHaveLength(5);
    expect(callsNamed(calls, 'activeTexture').map((call) => call.args[0])).toEqual([
      gl.TEXTURE2,
      gl.TEXTURE6,
      gl.TEXTURE7,
      gl.TEXTURE0,
      gl.TEXTURE1,
      gl.TEXTURE3,
      gl.TEXTURE4,
      gl.TEXTURE5,
    ]);
    const bound = callsNamed(calls, 'bindTexture').map((call) => call.args[1]);
    expect(bound).toEqual(expect.arrayContaining([textures[3], textures[0], textures[1], textures[2], textures[4]]));
    expect(lastUniform(calls, 'uMetallicRoughnessTexture').args[1]).toBe(3);
    expect(lastUniform(calls, 'uEmissiveTexture').args[1]).toBe(4);
    expect(lastUniform(calls, 'uOcclusionTexture').args[1]).toBe(5);
    expect(lastUniform(calls, 'uSpotShadowTexture').args[1]).toBe(6);
    expect(lastUniform(calls, 'uPointShadowTexture').args[1]).toBe(7);
    expect(lastUniform(calls, 'uSpotShadowParams').args.slice(1)).toEqual([0, 0, 0, -1]);
    expect(lastUniform(calls, 'uPointShadowParams').args.slice(1)).toEqual([0, 0, 0, -1]);
    expect(lastUniform(calls, 'uShadowRenderParams').args.slice(1)).toEqual([0, 0, 0, 0]);
  });

  it('parses clear colors from objects, arrays and hex strings', () => {
    const { calls, renderer } = createTestRenderer();
    const scene = new Scene();
    const camera = new PerspectiveCamera();
    const firstClear = () => callsNamed(calls, 'clearColor').at(-1)!.args.slice(0, 4);

    renderer.setClearColor({ r: 1, g: 0.5, b: 0.25, a: 0.75 });
    renderer.render(scene, camera);
    expect(firstClear()).toEqual([1, 0.5, 0.25, 0.75]);

    renderer.setClearColor([0.1, 0.2, 0.3, 1] as unknown as GPUColor);
    renderer.render(scene, camera);
    expect(firstClear()).toEqual([0.1, 0.2, 0.3, 1]);

    renderer.setClearColor('#abc');
    renderer.render(scene, camera);
    expect(firstClear()[0]).toBeCloseTo(0xaa / 255, 6);
    expect(firstClear()[1]).toBeCloseTo(0xbb / 255, 6);
    expect(firstClear()[2]).toBeCloseTo(0xcc / 255, 6);
    expect(firstClear()[3]).toBe(1);

    expect(() => renderer.setClearColor('red')).toThrow('is not a supported hex color');
  });

  it('draws opaque meshes first, then transparent meshes back-to-front with blending and depthMask', () => {
    const { gl, calls, renderer } = createTestRenderer();
    const scene = new Scene();
    const camera = new PerspectiveCamera({ position: [0, 0, 5] });
    scene.add(new Mesh(quadWithIndexCount(3), new LambertMaterial()));
    const glassFar = new Mesh(quadWithIndexCount(9), new LambertMaterial({ opacity: 0.5 }));
    glassFar.position.set(0, 0, -2);
    const glassNear = new Mesh(quadWithIndexCount(6), new LambertMaterial({ opacity: 0.5 }));
    glassNear.position.set(0, 0, 3);
    const opaqueSecond = new Mesh(quadWithIndexCount(12), new LambertMaterial());
    scene.add(glassFar);
    scene.add(glassNear);
    scene.add(opaqueSecond);
    renderer.render(scene, camera);

    const drawCounts = callsNamed(calls, 'drawElements').map((call) => call.args[1]);
    expect(drawCounts).toEqual([3, 12, 9, 6]);
    expect(callsNamed(calls, 'blendFuncSeparate')[0].args).toEqual([
      gl.SRC_ALPHA,
      gl.ONE_MINUS_SRC_ALPHA,
      gl.ONE,
      gl.ONE_MINUS_SRC_ALPHA,
    ]);
    const depthMasks = callsNamed(calls, 'depthMask').map((call) => call.args[0]);
    expect(depthMasks).toEqual([true, true, false, true]);
    expect(callsNamed(calls, 'enable').some((call) => call.args[0] === gl.BLEND)).toBe(true);
  });

  it('maps per-material cull mode, winding, blend mode and depth compare onto GL state', () => {
    const { gl, calls, renderer } = createTestRenderer();
    const scene = new Scene();
    const camera = new PerspectiveCamera({ position: [0, 0, 5] });
    const opaqueNormal = new Mesh(quadWithIndexCount(3), new LambertMaterial());
    const opaqueDouble = new Mesh(quadWithIndexCount(6), new LambertMaterial({ cullMode: 'none' }));
    const opaqueReversed = new Mesh(
      quadWithIndexCount(9),
      new LambertMaterial({ cullMode: 'back', frontFace: 'cw', depthCompare: 'less-equal' }),
    );
    const opaqueFrontCulled = new Mesh(
      quadWithIndexCount(18),
      new LambertMaterial({ cullMode: 'front', depthCompare: 'always' }),
    );
    const additive = new Mesh(quadWithIndexCount(12), new LambertMaterial({ blendMode: 'additive' }));
    const multiply = new Mesh(quadWithIndexCount(15), new LambertMaterial({ blendMode: 'multiply' }));
    for (const mesh of [opaqueNormal, opaqueDouble, opaqueReversed, additive, multiply, opaqueFrontCulled]) {
      scene.add(mesh);
    }
    renderer.render(scene, camera);

    // Opaque meshes keep scene order; additive/multiply meshes are transparent and keep their relative order.
    const drawCalls = callsNamed(calls, 'drawElements');
    expect(drawCalls.map((call) => call.args[1])).toEqual([3, 6, 9, 18, 12, 15]);

    const intervals = drawCalls.map((draw, index) => {
      const start = index === 0 ? 0 : calls.indexOf(drawCalls[index - 1]) + 1;
      return calls.slice(start, calls.indexOf(draw));
    });
    const lastArg = (interval: FakeCall[], name: string, argIndex = 0): unknown => {
      const matching = interval.filter((call) => call.name === name);
      return matching.length > 0 ? matching[matching.length - 1].args[argIndex] : undefined;
    };

    // Default opaque state: back-face culling, CCW front faces, LESS depth test, no blend.
    expect(lastArg(intervals[0], 'cullFace')).toBe(gl.BACK);
    expect(lastArg(intervals[0], 'frontFace')).toBe(gl.CCW);
    expect(lastArg(intervals[0], 'depthFunc')).toBe(gl.LESS);
    expect(intervals[0].some((call) => call.name === 'disable' && call.args[0] === gl.BLEND)).toBe(true);

    // cullMode 'none' disables CULL_FACE.
    expect(intervals[1].some((call) => call.name === 'disable' && call.args[0] === gl.CULL_FACE)).toBe(true);

    // frontFace 'cw' and depthCompare 'less-equal'.
    expect(lastArg(intervals[2], 'frontFace')).toBe(gl.CW);
    expect(lastArg(intervals[2], 'cullFace')).toBe(gl.BACK);
    expect(lastArg(intervals[2], 'depthFunc')).toBe(gl.LEQUAL);

    // cullMode 'front' and depthCompare 'always'.
    expect(lastArg(intervals[3], 'cullFace')).toBe(gl.FRONT);
    expect(lastArg(intervals[3], 'depthFunc')).toBe(gl.ALWAYS);
    expect(lastArg(intervals[3], 'frontFace')).toBe(gl.CCW);

    // Additive blending: src * srcAlpha + dst * 1.
    expect(intervals[4].some((call) => call.name === 'enable' && call.args[0] === gl.BLEND)).toBe(true);
    expect(lastArg(intervals[4], 'blendFuncSeparate', 0)).toBe(gl.SRC_ALPHA);
    expect(intervals[4].find((call) => call.name === 'blendFuncSeparate')!.args).toEqual([
      gl.SRC_ALPHA,
      gl.ONE,
      gl.ONE,
      gl.ONE,
    ]);

    // Multiply blending: src * dst, destination alpha preserved; state switches back to this material's defaults.
    expect(intervals[5].find((call) => call.name === 'blendFuncSeparate')!.args).toEqual([
      gl.DST_COLOR,
      gl.ZERO,
      gl.ZERO,
      gl.ONE,
    ]);
    expect(lastArg(intervals[5], 'cullFace')).toBe(gl.BACK);
    expect(lastArg(intervals[5], 'depthFunc')).toBe(gl.LESS);
    expect(lastArg(intervals[5], 'frontFace')).toBe(gl.CCW);
  });

  it('requests a stencil buffer when creating the WebGL 2 context', () => {
    const { gl } = createFakeGL();
    let attributes: WebGLContextAttributes | undefined;
    const canvas = {
      width: 320,
      height: 240,
      clientWidth: 320,
      clientHeight: 240,
      getContext: (type: string, options?: WebGLContextAttributes) => {
        if (type === 'webgl2') {
          attributes = options;
          return gl;
        }
        return null;
      },
    } as unknown as HTMLCanvasElement;
    new WebGLRenderer(canvas);
    expect(attributes?.stencil).toBe(true);
  });

  it('maps custom blend factors and equations onto blendFuncSeparate / blendEquationSeparate', () => {
    const { gl, calls, renderer } = createTestRenderer();
    const scene = new Scene();
    const camera = new PerspectiveCamera({ position: [0, 0, 5] });
    const maxBlend = new Mesh(
      quadWithIndexCount(3),
      new LambertMaterial({
        blend: {
          srcColor: 'one',
          dstColor: 'one-minus-src-color',
          srcAlpha: 'one',
          dstAlpha: 'zero',
          equationColor: 'max',
          equationAlpha: 'reverse-subtract',
        },
      }),
    );
    maxBlend.position.set(0, 0, 1);
    const minBlend = new Mesh(
      quadWithIndexCount(6),
      new LambertMaterial({
        blend: { srcColor: 'src-alpha-saturated', dstColor: 'dst-alpha', srcAlpha: 'dst-color', dstAlpha: 'one-minus-dst-alpha', equationColor: 'min', equationAlpha: 'subtract' },
      }),
    );
    minBlend.position.set(0, 0, -1);
    scene.add(maxBlend);
    scene.add(minBlend);
    renderer.render(scene, camera);

    // Transparent pass draws far-to-near: minBlend then maxBlend.
    const drawCalls = callsNamed(calls, 'drawElements');
    expect(drawCalls.map((call) => call.args[1])).toEqual([6, 3]);
    expect(callsNamed(calls, 'polygonOffset')).toHaveLength(0);

    const funcs = callsNamed(calls, 'blendFuncSeparate');
    expect(funcs[0].args).toEqual([gl.SRC_ALPHA_SATURATE, gl.DST_ALPHA, gl.DST_COLOR, gl.ONE_MINUS_DST_ALPHA]);
    expect(funcs[1].args).toEqual([gl.ONE, gl.ONE_MINUS_SRC_COLOR, gl.ONE, gl.ZERO]);
    const equations = callsNamed(calls, 'blendEquationSeparate');
    expect(equations[0].args).toEqual([gl.MIN, gl.FUNC_SUBTRACT]);
    expect(equations[1].args).toEqual([gl.MAX, gl.FUNC_REVERSE_SUBTRACT]);
  });

  it('maps depth bias onto POLYGON_OFFSET_FILL and disables it when the bias is zero', () => {
    const { gl, calls, renderer } = createTestRenderer();
    const scene = new Scene();
    const camera = new PerspectiveCamera({ position: [0, 0, 5] });
    const biased = new Mesh(quadWithIndexCount(3), new LambertMaterial({ depthBias: -2, depthBiasSlopeScale: -1, depthBiasClamp: 0.5 }));
    const plain = new Mesh(quadWithIndexCount(6), new LambertMaterial());
    scene.add(biased);
    scene.add(plain);
    renderer.render(scene, camera);

    const drawCalls = callsNamed(calls, 'drawElements');
    expect(drawCalls.map((call) => call.args[1])).toEqual([3, 6]);
    const intervals = drawCalls.map((draw, index) => {
      const start = index === 0 ? 0 : calls.indexOf(drawCalls[index - 1]) + 1;
      return calls.slice(start, calls.indexOf(draw));
    });

    // polygonOffset(factor, units) receives slope scale first and constant bias second.
    expect(intervals[0].some((call) => call.name === 'enable' && call.args[0] === gl.POLYGON_OFFSET_FILL)).toBe(true);
    expect(intervals[0].find((call) => call.name === 'polygonOffset')!.args).toEqual([-1, -2]);
    expect(intervals[1].some((call) => call.name === 'disable' && call.args[0] === gl.POLYGON_OFFSET_FILL)).toBe(true);
    expect(intervals[1].some((call) => call.name === 'polygonOffset')).toBe(false);
  });

  it('applies stencil state per material, clears the stencil buffer and restores defaults', () => {
    const { gl, calls, renderer } = createTestRenderer();
    const scene = new Scene();
    const camera = new PerspectiveCamera({ position: [0, 0, 5] });
    const mask = new Mesh(
      quadWithIndexCount(3),
      new LambertMaterial({ stencil: { passOp: 'replace', reference: 5, writeMask: 0xff } }),
    );
    const overlay = new Mesh(
      quadWithIndexCount(6),
      new LambertMaterial({ stencil: { compare: 'equal', reference: 5, readMask: 0x7f, writeMask: 0 } }),
    );
    const operations = new Mesh(
      quadWithIndexCount(9),
      new LambertMaterial({
        stencil: {
          compare: 'greater-equal',
          reference: 1,
          readMask: 0x0f,
          writeMask: 0xf0,
          failOp: 'zero',
          depthFailOp: 'increment-wrap',
          passOp: 'decrement-wrap',
        },
      }),
    );
    const clamped = new Mesh(
      quadWithIndexCount(12),
      new LambertMaterial({
        stencil: { compare: 'not-equal', failOp: 'increment-clamp', depthFailOp: 'decrement-clamp', passOp: 'invert' },
      }),
    );
    const plain = new Mesh(quadWithIndexCount(15), new LambertMaterial());
    for (const mesh of [mask, overlay, operations, clamped, plain]) scene.add(mesh);
    renderer.render(scene, camera);

    // Clear resets stencil state and includes the stencil buffer bit.
    const clearIndex = calls.findIndex((call) => call.name === 'clear' && call.args[0] === (gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT));
    expect(clearIndex).toBeGreaterThan(-1);
    const beforeClear = calls.slice(0, clearIndex);
    expect(beforeClear.some((call) => call.name === 'stencilMask' && call.args[0] === 0xff)).toBe(true);
    expect(beforeClear.some((call) => call.name === 'clearStencil' && call.args[0] === 0)).toBe(true);
    expect(beforeClear.some((call) => call.name === 'disable' && call.args[0] === gl.STENCIL_TEST)).toBe(true);

    const drawCalls = callsNamed(calls, 'drawElements');
    expect(drawCalls.map((call) => call.args[1])).toEqual([3, 6, 9, 12, 15]);
    const intervals = drawCalls.map((draw, index) => {
      const start = index === 0 ? 0 : calls.indexOf(drawCalls[index - 1]) + 1;
      return calls.slice(start, calls.indexOf(draw));
    });
    const findLast = (interval: FakeCall[], name: string) => interval.filter((call) => call.name === name).pop();

    expect(intervals[0].some((call) => call.name === 'enable' && call.args[0] === gl.STENCIL_TEST)).toBe(true);
    expect(findLast(intervals[0], 'stencilFunc')!.args).toEqual([gl.ALWAYS, 5, 0xff]);
    expect(findLast(intervals[0], 'stencilOp')!.args).toEqual([gl.KEEP, gl.KEEP, gl.REPLACE]);
    expect(findLast(intervals[0], 'stencilMask')!.args).toEqual([0xff]);

    expect(findLast(intervals[1], 'stencilFunc')!.args).toEqual([gl.EQUAL, 5, 0x7f]);
    expect(findLast(intervals[1], 'stencilOp')!.args).toEqual([gl.KEEP, gl.KEEP, gl.KEEP]);
    expect(findLast(intervals[1], 'stencilMask')!.args).toEqual([0]);

    expect(findLast(intervals[2], 'stencilFunc')!.args).toEqual([gl.GEQUAL, 1, 0x0f]);
    expect(findLast(intervals[2], 'stencilOp')!.args).toEqual([gl.ZERO, gl.INCR_WRAP, gl.DECR_WRAP]);
    expect(findLast(intervals[2], 'stencilMask')!.args).toEqual([0xf0]);

    expect(findLast(intervals[3], 'stencilFunc')!.args).toEqual([gl.NOTEQUAL, 0, 0xff]);
    expect(findLast(intervals[3], 'stencilOp')!.args).toEqual([gl.INCR, gl.DECR, gl.INVERT]);

    expect(intervals[4].some((call) => call.name === 'disable' && call.args[0] === gl.STENCIL_TEST)).toBe(true);

    // End-of-frame restore resets stencil test, mask, func and ops.
    const tail = calls.slice(calls.indexOf(drawCalls[drawCalls.length - 1]));
    expect(tail.some((call) => call.name === 'disable' && call.args[0] === gl.STENCIL_TEST)).toBe(true);
    expect(findLast(tail, 'stencilMask')!.args).toEqual([0xff]);
    expect(findLast(tail, 'stencilFunc')!.args).toEqual([gl.ALWAYS, 0, 0xff]);
    expect(findLast(tail, 'stencilOp')!.args).toEqual([gl.KEEP, gl.KEEP, gl.KEEP]);
  });

  it('applies per-material cull state in the shadow pass', () => {
    const { gl, calls, renderer } = createTestRenderer();
    const scene = new Scene();
    scene.add(new DirectionalLight({ direction: [0, -1, 0], castShadow: true, shadowMapSize: 4, shadowExtent: 2 }));
    const geometry = new Geometry(null, createBoxGeometryData());
    const caster = new Mesh(geometry, new LambertMaterial());
    const doubleSided = new Mesh(geometry, new LambertMaterial({ cullMode: 'none' }));
    scene.add(caster);
    scene.add(doubleSided);
    renderer.render(scene, new PerspectiveCamera({ position: [0, 3, 6] }));

    const fboBindIndices = calls.reduce<number[]>((acc, call, index) => {
      if (call.name === 'bindFramebuffer') acc.push(index);
      return acc;
    }, []);
    const shadowPassCalls = calls.slice(fboBindIndices[2], fboBindIndices[3]);
    const shadowDraws = shadowPassCalls.filter((call) => call.name === 'drawElements');
    expect(shadowDraws).toHaveLength(2);
    const secondDrawIndex = shadowPassCalls.indexOf(shadowDraws[1]);
    const beforeSecondDraw = shadowPassCalls.slice(0, secondDrawIndex);
    expect(beforeSecondDraw.some((call) => call.name === 'disable' && call.args[0] === gl.CULL_FACE)).toBe(true);
    // Main pass restores back-face culling for the opaque meshes.
    const mainPassCalls = calls.slice(fboBindIndices[3]);
    expect(mainPassCalls.some((call) => call.name === 'cullFace' && call.args[0] === gl.BACK)).toBe(true);
  });

  it('supports InstancedMesh via drawElementsInstanced with divisor attributes', () => {
    const { gl, calls, renderer } = createTestRenderer();
    const geometry = new Geometry(null, createBoxGeometryData(1));
    const instanced = new InstancedMesh(null, geometry, new LambertMaterial(), 3);
    instanced.setTransformAt(0, [1, 2, 3]);
    instanced.setTransformAt(1, [4, 5, 6]);
    instanced.setCount(2);
    const scene = new Scene();
    scene.add(instanced);
    renderer.render(scene, new PerspectiveCamera());

    const draws = callsNamed(calls, 'drawElementsInstanced');
    expect(draws).toHaveLength(1);
    expect(draws[0].args.slice(1)).toEqual([geometry.indexCount, gl.UNSIGNED_SHORT, 0, 2]);
    expect(callsNamed(calls, 'drawElements')).toHaveLength(0);

    const locations = [4, 5, 6, 7, 8, 9, 10, 11, 12];
    expect(callsNamed(calls, 'vertexAttribDivisor').map((call) => call.args)).toEqual(
      locations.map((location) => [location, 1]),
    );
    const instancePointers = callsNamed(calls, 'vertexAttribPointer').filter((call) => (call.args[0] as number) >= 4);
    expect(instancePointers.map((call) => [call.args[0], call.args[1], call.args[4], call.args[5]])).toEqual(
      locations.map((location, index) => [location, 4, 144, index * 16]),
    );
    expect(callsNamed(calls, 'vertexAttribDivisor')).toHaveLength(9);
    expect(callsNamed(calls, 'uniformMatrix4fv').some((call) => (call.args[0] as { name?: string }).name === 'uModel')).toBe(false);

    const instanceUploads = callsNamed(calls, 'bufferData').filter((call) => call.args[1] === instanced.instanceData);
    expect(instanceUploads).toHaveLength(1);
    expect(instanceUploads[0].args[2]).toBe(gl.DYNAMIC_DRAW);

    instanced.setCount(0);
    const before = calls.length;
    renderer.render(scene, new PerspectiveCamera());
    expect(calls.slice(before).filter((call) => call.name.startsWith('draw'))).toHaveLength(0);
  });

  it('uploads CPU textures with sampler parameters and binds them on units 0/1', () => {
    const { gl, calls, renderer } = createTestRenderer();
    const pixels = new Uint8Array(16 * 4).fill(200);
    const map = Texture.fromData(null, pixels, 4, 4, {
      magFilter: 'nearest',
      minFilter: 'nearest',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'mirror-repeat',
    });
    const normalPixels = new Uint8Array(4 * 4).fill(128);
    const normalMap = Texture.fromData(null, normalPixels, 2, 2);
    const scene = new Scene();
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial({ map, normalMap })));
    renderer.render(scene, new PerspectiveCamera());

    const createdTextures = callsNamed(calls, 'createTexture');
    expect(createdTextures).toHaveLength(7);
    const mapTexture = createdTextures[5].result;
    const normalTexture = createdTextures[6].result;

    const uploads = callsNamed(calls, 'texImage2D');
    expect(uploads).toHaveLength(6);
    const mapUpload = uploads[4];
    expect(mapUpload.args[2]).toBe(gl.RGBA8);
    expect(mapUpload.args.slice(3, 5)).toEqual([4, 4]);
    expect(mapUpload.args.slice(6, 8)).toEqual([gl.RGBA, gl.UNSIGNED_BYTE]);
    expect(mapUpload.args[8]).toBe(map.pixels);
    expect(uploads[5].args[8]).toBe(normalMap.pixels);
    expect(Array.from(map.pixels!)).toEqual(Array.from(pixels));
    expect(Array.from(normalMap.pixels!)).toEqual(Array.from(normalPixels));

    const parameters = callsNamed(calls, 'texParameteri').map((call) => call.args.slice(1));
    expect(parameters).toContainEqual([gl.TEXTURE_MAG_FILTER, gl.NEAREST]);
    expect(parameters).toContainEqual([gl.TEXTURE_MIN_FILTER, gl.NEAREST]);
    expect(parameters).toContainEqual([gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE]);
    expect(parameters).toContainEqual([gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT]);

    const bindCalls = callsNamed(calls, 'bindTexture');
    const mapBindIndex = bindCalls.findIndex((call) => call.args[1] === mapTexture);
    const normalBindIndex = bindCalls.findIndex((call) => call.args[1] === normalTexture);
    expect(mapBindIndex).toBeGreaterThanOrEqual(0);
    expect(normalBindIndex).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf(bindCalls[mapBindIndex])).toBeLessThan(calls.indexOf(mapUpload));
    expect(lastUniform(calls, 'uBaseColorTexture').args[1]).toBe(0);
    expect(lastUniform(calls, 'uNormalTexture').args[1]).toBe(1);
  });

  it('generates mipmaps and selects the matching mipmap min filter', () => {
    const renderWith = (texture: Texture) => {
      const { gl, calls, renderer } = createTestRenderer();
      const scene = new Scene();
      scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial({ map: texture })));
      renderer.render(scene, new PerspectiveCamera());
      return { gl, calls };
    };
    const pixels = new Uint8Array(8 * 8 * 4).fill(255);

    const trilinear = renderWith(Texture.fromData(null, pixels, 8, 8, { generateMipmaps: true }));
    expect(callsNamed(trilinear.calls, 'generateMipmap')).toHaveLength(1);
    expect(callsNamed(trilinear.calls, 'generateMipmap')[0].args).toEqual([trilinear.gl.TEXTURE_2D]);
    const trilinearParams = callsNamed(trilinear.calls, 'texParameteri').map((call) => call.args.slice(1));
    expect(trilinearParams).toContainEqual([trilinear.gl.TEXTURE_MIN_FILTER, trilinear.gl.LINEAR_MIPMAP_LINEAR]);
    expect(trilinearParams).toContainEqual([trilinear.gl.TEXTURE_MAG_FILTER, trilinear.gl.LINEAR]);

    const nearestMip = renderWith(
      Texture.fromData(null, pixels, 8, 8, { generateMipmaps: true, mipmapFilter: 'nearest', magFilter: 'nearest' }),
    );
    const nearestMipParams = callsNamed(nearestMip.calls, 'texParameteri').map((call) => call.args.slice(1));
    expect(nearestMipParams).toContainEqual([nearestMip.gl.TEXTURE_MIN_FILTER, nearestMip.gl.LINEAR_MIPMAP_NEAREST]);
    expect(nearestMipParams).toContainEqual([nearestMip.gl.TEXTURE_MAG_FILTER, nearestMip.gl.NEAREST]);

    const nearestMin = renderWith(Texture.fromData(null, pixels, 8, 8, { generateMipmaps: true, minFilter: 'nearest' }));
    const nearestMinParams = callsNamed(nearestMin.calls, 'texParameteri').map((call) => call.args.slice(1));
    expect(nearestMinParams).toContainEqual([nearestMin.gl.TEXTURE_MIN_FILTER, nearestMin.gl.NEAREST_MIPMAP_LINEAR]);

    const plain = renderWith(Texture.fromData(null, pixels, 8, 8));
    expect(callsNamed(plain.calls, 'generateMipmap')).toHaveLength(0);
    const plainParams = callsNamed(plain.calls, 'texParameteri').map((call) => call.args.slice(1));
    expect(plainParams).toContainEqual([plain.gl.TEXTURE_MIN_FILTER, plain.gl.LINEAR]);
  });

  it('applies EXT_texture_filter_anisotropic when available and clamps it to the GL limit', () => {
    const ext = { TEXTURE_MAX_ANISOTROPY_EXT: 0x84fe, MAX_TEXTURE_MAX_ANISOTROPY_EXT: 0x84ff };
    const withExt = (maxAnisotropy: number) => {
      const { gl, calls, renderer } = createTestRenderer(
        {},
        {
          getExtension: (name: string) => (name === 'EXT_texture_filter_anisotropic' ? ext : null),
          getParameter: (pname: number) => (pname === ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT ? maxAnisotropy : 0),
        },
      );
      const texture = Texture.fromData(null, new Uint8Array(4 * 4 * 4), 4, 4, { generateMipmaps: true, maxAnisotropy: 16 });
      const scene = new Scene();
      scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial({ map: texture })));
      renderer.render(scene, new PerspectiveCamera());
      return { gl, calls, texture };
    };

    const clamped = withExt(8);
    expect(clamped.texture.maxAnisotropy).toBe(16);
    expect(callsNamed(clamped.calls, 'getExtension').map((call) => call.args)).toContainEqual([
      'EXT_texture_filter_anisotropic',
    ]);
    expect(callsNamed(clamped.calls, 'texParameterf').map((call) => call.args)).toEqual([
      [clamped.gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, 8],
    ]);

    const missing = createTestRenderer();
    const texture = Texture.fromData(null, new Uint8Array(4 * 4 * 4), 4, 4, { generateMipmaps: true, maxAnisotropy: 4 });
    const scene = new Scene();
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial({ map: texture })));
    missing.renderer.render(scene, new PerspectiveCamera());
    expect(callsNamed(missing.calls, 'texParameterf')).toHaveLength(0);
    expect(callsNamed(missing.calls, 'generateMipmap')).toHaveLength(1);
  });

  it('flips rows on upload when a fromSource texture was created with flipY', () => {
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        width: number;
        height: number;
        constructor(width: number, height: number) {
          this.width = width;
          this.height = height;
        }
        getContext() {
          return { drawImage: () => {}, getImageData: () => ({ data: new Uint8ClampedArray(16) }) };
        }
      },
    );
    const { gl, calls, renderer } = createTestRenderer();
    const texture = Texture.fromSource(null, { width: 2, height: 2 } as unknown as GPUCopyExternalImageSource, {
      flipY: true,
    });
    const scene = new Scene();
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial({ map: texture })));
    renderer.render(scene, new PerspectiveCamera());

    const flipCalls = callsNamed(calls, 'pixelStorei').filter((call) => call.args[0] === gl.UNPACK_FLIP_Y_WEBGL);
    expect(flipCalls.map((call) => call.args[1])).toContain(1);
    const flipIndex = calls.findIndex((call) => call.name === 'pixelStorei' && call.args[1] === 1);
    const uploadIndex = calls.findIndex((call, index) => index > flipIndex && call.name === 'texImage2D' && call.args[8] === texture.pixels);
    expect(uploadIndex).toBeGreaterThan(flipIndex);
    expect(flipCalls.at(-1)!.args[1]).toBe(0);
  });

  it('rejects textures that only hold data on the GPU', () => {
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16, STORAGE_BINDING: 8 });
    const { renderer } = createTestRenderer();
    const fakeDevice = {
      createTexture: () => ({ createView: () => ({}), destroy: () => {} }),
      createSampler: () => ({}),
      queue: { copyExternalImageToTexture: () => {} },
    } as unknown as GPUDevice;
    const gpuTexture = Texture.fromSource(fakeDevice, { width: 1, height: 1 } as unknown as GPUCopyExternalImageSource);
    expect(gpuTexture.pixels).toBeNull();
    const scene = new Scene();
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial({ map: gpuTexture })));
    expect(() => renderer.render(scene, new PerspectiveCamera())).toThrow(
      '[wgsl-engine] Texture has no CPU pixel data for the WebGL backend',
    );
  });

  it('renders a depth-only shadow pass for opaque casters and samples the shadow map in the main pass', () => {
    const { gl, calls, renderer } = createTestRenderer();
    const scene = new Scene();
    scene.add(
      new DirectionalLight({
        direction: [0, -1, 0],
        castShadow: true,
        shadowMapSize: 8,
        shadowExtent: 4,
        shadowBias: 0.002,
        shadowNormalBias: 0.05,
        shadowStrength: 0.8,
      }),
    );
    const casterGeometry = new Geometry(null, createBoxGeometryData());
    const caster = new Mesh(casterGeometry, new LambertMaterial());
    caster.position.set(0, 1, 0);
    const ground = new Mesh(new Geometry(null, createPlaneGeometryData(10, 10)), new LambertMaterial());
    ground.castShadow = false;
    const glass = new Mesh(casterGeometry, new LambertMaterial({ opacity: 0.4 }));
    glass.position.set(2, 0, 0);
    const instancedCaster = new InstancedMesh(null, casterGeometry, new LambertMaterial(), 2);
    scene.add(caster);
    scene.add(ground);
    scene.add(glass);
    scene.add(instancedCaster);
    renderer.render(scene, new PerspectiveCamera({ position: [0, 3, 6] }));

    const shadowTexture = callsNamed(calls, 'createTexture')[5].result;
    const shadowFramebuffer = callsNamed(calls, 'createFramebuffer')[0].result;
    const fboBindCalls = callsNamed(calls, 'bindFramebuffer');
    expect(fboBindCalls.map((call) => call.args[1])).toEqual([shadowFramebuffer, null, shadowFramebuffer, null, null]);

    const depthUpload = callsNamed(calls, 'texImage2D').filter((call) => call.args[2] === gl.DEPTH_COMPONENT24).at(-1)!;
    expect(depthUpload.args.slice(3, 5)).toEqual([8, 8]);
    expect(depthUpload.args.slice(6, 8)).toEqual([gl.DEPTH_COMPONENT, gl.UNSIGNED_INT]);
    expect(callsNamed(calls, 'framebufferTexture2D')[0].args).toEqual([
      gl.FRAMEBUFFER,
      gl.DEPTH_ATTACHMENT,
      gl.TEXTURE_2D,
      shadowTexture,
      0,
    ]);
    expect(callsNamed(calls, 'drawBuffers')[0].args[0]).toEqual([gl.NONE]);
    expect(callsNamed(calls, 'checkFramebufferStatus')).toHaveLength(1);
    expect(callsNamed(calls, 'viewport').map((call) => call.args)).toEqual([
      [0, 0, 8, 8],
      [0, 0, 320, 240],
    ]);
    expect(callsNamed(calls, 'colorMask').map((call) => call.args)).toEqual([
      [false, false, false, false],
      [true, true, true, true],
    ]);
    expect(callsNamed(calls, 'polygonOffset')[0].args).toEqual([2, 2]);

    const fboBindIndices = calls.reduce<number[]>((acc, call, index) => {
      if (call.name === 'bindFramebuffer') acc.push(index);
      return acc;
    }, []);
    const shadowPassCalls = calls.slice(fboBindIndices[2], fboBindIndices[3]);
    const mainPassCalls = calls.slice(fboBindIndices[3]);
    expect(shadowPassCalls.filter((call) => call.name === 'drawElements')).toHaveLength(1);
    const shadowInstancedDraws = shadowPassCalls.filter((call) => call.name === 'drawElementsInstanced');
    expect(shadowInstancedDraws).toHaveLength(1);
    expect(shadowInstancedDraws[0].args.slice(1)).toEqual([casterGeometry.indexCount, gl.UNSIGNED_SHORT, 0, 2]);
    expect(mainPassCalls.filter((call) => call.name === 'drawElements')).toHaveLength(3);
    expect(mainPassCalls.filter((call) => call.name === 'drawElementsInstanced')).toHaveLength(1);

    const texture2Index = mainPassCalls.findIndex((call) => call.name === 'activeTexture' && call.args[0] === gl.TEXTURE2);
    expect(texture2Index).toBeGreaterThanOrEqual(0);
    expect(mainPassCalls[texture2Index + 1].name).toBe('bindTexture');
    expect(mainPassCalls[texture2Index + 1].args[1]).toBe(shadowTexture);

    expect(lastUniform(calls, 'uShadowParams').args.slice(1)).toEqual([0.002, 0.05, 0.8, 0]);
    expect(lastUniform(calls, 'uRenderParams').args.slice(1)).toEqual([0, 1 / 8, 0, 0]);

    const extent = 4;
    const distance = extent * 2;
    const expectedView = new Mat4().lookAt(new Vec3(0, distance, 0), new Vec3(0, 0, 0), new Vec3(0, 0, 1));
    const expectedProjection = new Mat4().orthographic(-extent, extent, -extent, extent, 0.05, distance + extent * 2);
    const expectedShadow = new Mat4().multiplyMatrices(expectedProjection, expectedView);
    for (let col = 0; col < 4; col++) {
      expectedShadow.elements[col * 4 + 2] = 2 * expectedShadow.elements[col * 4 + 2] - expectedShadow.elements[col * 4 + 3];
    }
    const uploadedShadow = lastUniform(calls, 'uShadowViewProjection').args[2] as Float32Array;
    for (let i = 0; i < 16; i++) {
      expect(uploadedShadow[i]).toBeCloseTo(expectedShadow.elements[i], 5);
    }

    const parameters = callsNamed(calls, 'texParameteri').map((call) => [call.args[1], call.args[2]]);
    expect(parameters).toContainEqual([gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE]);
    expect(parameters).toContainEqual([gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]);
    expect(parameters).toContainEqual([gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE]);
  });

  it('uses the directional light index of the first shadow caster', () => {
    const { calls, renderer } = createTestRenderer();
    const scene = new Scene();
    scene.add(new DirectionalLight({ direction: [1, -1, 0] }));
    scene.add(new DirectionalLight({ direction: [0, -1, 0], castShadow: true, shadowMapSize: 4, shadowExtent: 2 }));
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial()));
    renderer.render(scene, new PerspectiveCamera());
    expect(lastUniform(calls, 'uShadowParams').args[3]).toBe(1);
    expect(lastUniform(calls, 'uRenderParams').args.slice(1)).toEqual([0, 1 / 4, 0, 0]);
  });

  it('packs the shadow PCF radius and texel size into uRenderParams and clamps invalid softness', () => {
    const { calls, renderer } = createTestRenderer();
    const light = new DirectionalLight({
      direction: [0, -1, 0],
      castShadow: true,
      shadowMapSize: 8,
      shadowExtent: 4,
      shadowSoftness: 2.5,
    });
    const scene = new Scene();
    scene.add(light);
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial()));
    const camera = new PerspectiveCamera();
    renderer.render(scene, camera);
    expect(lastUniform(calls, 'uRenderParams').args.slice(1)).toEqual([2.5, 1 / 8, 0, 0]);

    light.shadowSoftness = -3;
    renderer.render(scene, camera);
    expect(lastUniform(calls, 'uRenderParams').args.slice(1)).toEqual([0, 1 / 8, 0, 0]);

    light.shadowSoftness = 99;
    renderer.render(scene, camera);
    expect(lastUniform(calls, 'uRenderParams').args.slice(1)).toEqual([4, 1 / 8, 0, 0]);

    light.shadowSoftness = Number.NaN;
    renderer.render(scene, camera);
    expect(lastUniform(calls, 'uRenderParams').args.slice(1)).toEqual([0, 1 / 8, 0, 0]);
  });

  it('uploads the linear color workflow flags through uRenderParams', () => {
    const { calls, renderer } = createTestRenderer();
    const scene = new Scene();
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial()));
    const camera = new PerspectiveCamera();
    renderer.render(scene, camera);
    expect(lastUniform(calls, 'uRenderParams').args.slice(1)).toEqual([0, 0, 0, 0]);

    renderer.colorSpace = 'linear';
    renderer.render(scene, camera);
    expect(lastUniform(calls, 'uRenderParams').args.slice(1)).toEqual([0, 0, 1, 1]);
  });

  it('constructs with colorSpace linear and rejects unknown values', () => {
    const linear = createTestRenderer({ colorSpace: 'linear' });
    expect(linear.renderer.colorSpace).toBe('linear');
    const scene = new Scene();
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial()));
    linear.renderer.render(scene, new PerspectiveCamera());
    expect(lastUniform(linear.calls, 'uRenderParams').args.slice(1)).toEqual([0, 0, 1, 1]);

    expect(() => createTestRenderer({ colorSpace: 'srgb' as never })).toThrow(
      'WebGLRenderer colorSpace must be "display" or "linear"',
    );
  });

  it('warns once when more than four directional lights are present', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { renderer } = createTestRenderer();
    const scene = new Scene();
    for (let i = 0; i < 5; i++) scene.add(new DirectionalLight({ direction: [i + 1, -1, 0] }));
    const camera = new PerspectiveCamera();
    renderer.render(scene, camera);
    renderer.render(scene, camera);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('Only the first 4 directional lights are used.');
  });

  it('packs and uploads point and spot light uniforms', () => {
    const { calls, renderer } = createTestRenderer();
    const scene = new Scene();
    scene.add(new PointLight({ position: [1, 2, 3], color: [1, 0.5, 0.25], intensity: 2, range: 7, decay: 1.5 }));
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
    scene.add(new Mesh(new Geometry(null, createPlaneGeometryData(1, 1)), new LambertMaterial()));
    renderer.render(scene, new PerspectiveCamera());

    const pointPositions = Array.from(lastUniform(calls, 'uPointLightPositions[0]').args[1] as Float32Array);
    expect(pointPositions).toHaveLength(16);
    expect(pointPositions.slice(0, 4)).toEqual([1, 2, 3, 7]);
    expect(pointPositions.slice(4)).toEqual(Array(12).fill(0));
    const pointColors = Array.from(lastUniform(calls, 'uPointLightColors[0]').args[1] as Float32Array);
    expect(pointColors.slice(0, 4)).toEqual([2, 1, 0.5, 1.5]);

    const spotPositions = Array.from(lastUniform(calls, 'uSpotLightPositions[0]').args[1] as Float32Array);
    expect(spotPositions.slice(0, 4)).toEqual([0, 6, 0, 12]);
    const spotDirections = Array.from(lastUniform(calls, 'uSpotLightDirections[0]').args[1] as Float32Array);
    expect(spotDirections[0]).toBeCloseTo(0, 6);
    expect(spotDirections[1]).toBeCloseTo(-1, 6);
    expect(spotDirections[2]).toBeCloseTo(0, 6);
    expect(spotDirections[3]).toBeCloseTo(Math.cos((30 * Math.PI) / 180), 6);
    const spotColors = Array.from(lastUniform(calls, 'uSpotLightColors[0]').args[1] as Float32Array);
    expect(spotColors.slice(0, 4)).toEqual([3, 3, 0, 1]);
    const spotParams = Array.from(lastUniform(calls, 'uSpotLightParams[0]').args[1] as Float32Array);
    expect(spotParams[0]).toBeCloseTo(Math.cos((15 * Math.PI) / 180), 6);
    expect(spotParams.slice(1)).toEqual(Array(15).fill(0));
  });

  it('packs and uploads fog uniforms and the per-material fog flag', () => {
    const { calls, renderer } = createTestRenderer();
    const scene = new Scene();
    scene.add(new Mesh(new Geometry(null, createPlaneGeometryData(1, 1)), new BasicMaterial({ fog: false })));
    renderer.render(scene, new PerspectiveCamera());
    const fogColor = (): number[] => lastUniform(calls, 'uFogColor').args.slice(1).map((value) => Number(value));
    const fogParams = (): number[] => lastUniform(calls, 'uFogParams').args.slice(1).map((value) => Number(value));
    const materialPbrW = (): number => Number(lastUniform(calls, 'uMaterialPbr').args[4]);
    expect(fogColor()).toEqual([0, 0, 0, 0]);
    expect(fogParams()).toEqual([0, 0, 0, 0]);
    expect(materialPbrW()).toBe(0);

    scene.fog = new Fog({ color: [0.25, 0.5, 0.75], mode: 'linear', near: 12, far: 140 });
    renderer.render(scene, new PerspectiveCamera());
    expect(fogColor()).toEqual([0.25, 0.5, 0.75, 1]);
    expect(fogParams()).toEqual([1, 12, 140, 0]);

    scene.fog = new Fog({ color: 0x112233, mode: 'exp2', density: 0.03 });
    renderer.render(scene, new PerspectiveCamera());
    expect(fogColor()[0]).toBeCloseTo(0x11 / 255, 6);
    expect(fogColor()[3]).toBe(1);
    expect(fogParams()[0]).toBe(2);
    expect(fogParams()[1]).toBeCloseTo(0.03, 6);
    expect(fogParams().slice(2)).toEqual([100, 0]);

    scene.fog = null;
    renderer.render(scene, new PerspectiveCamera());
    expect(fogColor()).toEqual([0, 0, 0, 0]);
    expect(fogParams()).toEqual([0, 0, 0, 0]);

    const enabled = new Scene();
    enabled.add(new Mesh(new Geometry(null, createPlaneGeometryData(1, 1)), new LambertMaterial()));
    renderer.render(enabled, new PerspectiveCamera());
    expect(materialPbrW()).toBe(1);
  });

  it('warns once when more than four point or spot lights are present', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { renderer } = createTestRenderer();
    const scene = new Scene();
    for (let i = 0; i < 5; i++) {
      scene.add(new PointLight({ position: [i, 0, 0] }));
      scene.add(new SpotLight({ position: [0, i, 0] }));
    }
    const camera = new PerspectiveCamera();
    renderer.render(scene, camera);
    renderer.render(scene, camera);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toContain('Only the first 4 point lights are used.');
    expect(warn.mock.calls[1][0]).toContain('Only the first 4 spot lights are used.');
  });

  it('falls back to Lambert for custom WGSL definitions and warns once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { calls, renderer } = createTestRenderer();
    const customDefinition = defineMaterial({ name: 'toon', wgsl: '', ambientFunction: 'a', lightFunction: 'b' });
    const scene = new Scene();
    const geometry = new Geometry(null, createBoxGeometryData());
    scene.add(new Mesh(geometry, new Material(customDefinition)));
    scene.add(new Mesh(geometry, new Material(customDefinition)));
    const camera = new PerspectiveCamera();
    renderer.render(scene, camera);
    renderer.render(scene, camera);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('[wgsl-engine] WebGL fallback cannot run custom WGSL material "toon"');
    const fragmentSources = callsNamed(calls, 'shaderSource')
      .map((call) => String(call.args[1]))
      .filter((source) => source.includes('precision highp sampler2DShadow'));
    expect(fragmentSources).toHaveLength(1);
    expect(fragmentSources[0]).toContain('lambertDiffuse');
    expect(fragmentSources[0]).not.toContain('blinnPhongSpecular');
  });

  it('renders PbrMaterial with PBR uniforms, shader functions and map units 3/4/5', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { calls, renderer } = createTestRenderer();
    expect(resolveWebGLMaterialKind(pbrDefinition)).toBe('pbr');
    const pixels = new Uint8Array(4).fill(255);
    const metallicRoughnessMap = Texture.fromData(null, pixels, 1, 1);
    const emissiveMap = Texture.fromData(null, pixels, 1, 1);
    const occlusionMap = Texture.fromData(null, pixels, 1, 1);
    const scene = new Scene();
    scene.add(
      new Mesh(
        new Geometry(null, createBoxGeometryData()),
        new PbrMaterial({
          metallic: 0.75,
          roughness: 0.25,
          occlusionStrength: 0.5,
          emissive: [0.5, 0.25, 0.125],
          metallicRoughnessMap,
          emissiveMap,
          occlusionMap,
        }),
      ),
    );
    renderer.render(scene, new PerspectiveCamera());

    const fragments = callsNamed(calls, 'shaderSource')
      .map((call) => String(call.args[1]))
      .filter((source) => source.includes('precision highp sampler2DShadow'));
    expect(fragments).toHaveLength(1);
    expect(fragments[0]).toContain('pbrDistributionGGX');
    expect(fragments[0]).toContain('uniform sampler2D uMetallicRoughnessTexture');
    expect(fragments[0]).toContain('uniform vec4 uMaterialPbr');
    expect(fragments[0]).toContain('uMaterialEmissive');
    expect(fragments[0]).not.toContain('blinnPhongSpecular');

    expect(lastUniform(calls, 'uMaterialPbr').args.slice(1).map((value) => Number(value))).toEqual([
      0.75, 0.25, 0.5, 1,
    ]);
    const emissive = lastUniform(calls, 'uMaterialEmissive').args.slice(1).map((value) => Number(value));
    expect(emissive[0]).toBeCloseTo(0.5, 6);
    expect(emissive[1]).toBeCloseTo(0.25, 6);
    expect(emissive[2]).toBeCloseTo(0.125, 6);
    expect(emissive[3]).toBe(0);
    expect(lastUniform(calls, 'uMetallicRoughnessTexture').args[1]).toBe(3);
    expect(lastUniform(calls, 'uEmissiveTexture').args[1]).toBe(4);
    expect(lastUniform(calls, 'uOcclusionTexture').args[1]).toBe(5);
    // New default textures back unused slots without extra bound GL textures.
    expect(callsNamed(calls, 'createTexture')).toHaveLength(8);
    // PBR is a built-in GLSL lighting model, so no custom-WGSL fallback warning is emitted.
    expect(warn).not.toHaveBeenCalled();
  });

  it('compiles one program per lighting kind and instancing variant', () => {
    const { calls, renderer } = createTestRenderer();
    const scene = new Scene();
    const geometry = new Geometry(null, createBoxGeometryData());
    scene.add(new Mesh(geometry, new BasicMaterial()));
    scene.add(new Mesh(geometry, new BlinnPhongMaterial()));
    scene.add(new Mesh(geometry, new LambertMaterial()));
    scene.add(new InstancedMesh(null, geometry, new LambertMaterial(), 1));
    renderer.render(scene, new PerspectiveCamera());

    const sources = callsNamed(calls, 'shaderSource').map((call) => String(call.args[1]));
    const fragments = sources.filter((source) => source.includes('precision highp sampler2DShadow'));
    const vertices = sources.filter((source) => source.includes('layout(location = 0) in vec3 aPosition'));
    expect(fragments).toHaveLength(4);
    expect(new Set(fragments).size).toBe(3);
    expect(vertices).toHaveLength(4);
    expect(fragments.some((source) => source.includes('blinnPhongSpecular'))).toBe(true);
    expect(fragments.some((source) => source.includes('return vec3(0.0);'))).toBe(true);
    expect(vertices.filter((source) => source.includes('iModel0'))).toHaveLength(1);
  });

  it('renders spot and point shadow maps, binds them on units 6/7 and packs shadow uniforms', () => {
    const { gl, calls, renderer } = createTestRenderer();
    const scene = new Scene();
    scene.add(new SpotLight({ position: [5, 5, 5] }));
    scene.add(new PointLight({ position: [4, 4, 4] }));
    scene.add(
      new SpotLight({
        position: [0, 3, 0],
        target: [0, 0, 0],
        angle: 40,
        range: 10,
        castShadow: true,
        shadowMapSize: 8,
        shadowBias: 0.01,
        shadowNormalBias: 0.02,
        shadowStrength: 0.5,
        shadowSoftness: 2,
      }),
    );
    scene.add(
      new PointLight({
        position: [0, 2, 0],
        range: 8,
        castShadow: true,
        shadowMapSize: 4,
        shadowBias: 0.005,
        shadowNormalBias: 0.03,
        shadowStrength: 0.9,
        shadowSoftness: 3,
      }),
    );
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial()));

    renderer.render(scene, new PerspectiveCamera());

    // 5 default textures + spot depth texture + point depth array texture.
    const createdTextures = callsNamed(calls, 'createTexture');
    expect(createdTextures).toHaveLength(7);
    const spotShadowTexture = createdTextures[5].result;
    const pointShadowTexture = createdTextures[6].result;

    // Default 1x1 point shadow array in the constructor, then the 4x4x6 render target.
    const depthArrays = callsNamed(calls, 'texImage3D');
    expect(depthArrays).toHaveLength(2);
    expect(depthArrays[1].args.slice(0, 7)).toEqual([
      gl.TEXTURE_2D_ARRAY,
      0,
      gl.DEPTH_COMPONENT24,
      4,
      4,
      6,
      0,
    ]);
    expect(depthArrays[1].args.slice(7)).toEqual([gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null]);
    // Layer 0 for the completeness check, then each face of the cube for the shadow pass.
    expect(callsNamed(calls, 'framebufferTextureLayer').map((call) => call.args[4])).toEqual([0, 0, 1, 2, 3, 4, 5]);

    // 1 spot pass + 6 point faces + 1 main pass.
    expect(callsNamed(calls, 'drawElements')).toHaveLength(8);
    expect(callsNamed(calls, 'clear')).toHaveLength(8);

    const bindTextureCalls = callsNamed(calls, 'bindTexture');
    expect(
      bindTextureCalls.some((call) => call.args[0] === gl.TEXTURE_2D && call.args[1] === spotShadowTexture),
    ).toBe(true);
    expect(
      bindTextureCalls.some((call) => call.args[0] === gl.TEXTURE_2D_ARRAY && call.args[1] === pointShadowTexture),
    ).toBe(true);
    expect(callsNamed(calls, 'activeTexture').slice(-8).map((call) => call.args[0])).toEqual([
      gl.TEXTURE2,
      gl.TEXTURE6,
      gl.TEXTURE7,
      gl.TEXTURE0,
      gl.TEXTURE1,
      gl.TEXTURE3,
      gl.TEXTURE4,
      gl.TEXTURE5,
    ]);

    expect(lastUniform(calls, 'uSpotShadowParams').args.slice(1)).toEqual([0.01, 0.02, 0.5, 1]);
    expect(lastUniform(calls, 'uPointShadowParams').args.slice(1)).toEqual([0.005, 0.03, 0.9, 1]);
    expect(lastUniform(calls, 'uShadowRenderParams').args.slice(1)).toEqual([2, 1 / 8, 3, 1 / 4]);
    expect(lastUniform(calls, 'uPointShadowRange').args.slice(1)).toEqual([0.05, 8, 0, 0]);
    expect(lastUniform(calls, 'uSpotShadowTexture').args[1]).toBe(6);
    expect(lastUniform(calls, 'uPointShadowTexture').args[1]).toBe(7);

    // Spot shadow VP projects the world origin to the center of the depth range (GL NDC).
    const spotMatrix = lastUniform(calls, 'uSpotShadowViewProjection').args[2] as Float32Array;
    const spotDepth = (10 / 9.9) * (1 - 0.1 / 3);
    expect(spotMatrix[12] / spotMatrix[15]).toBeCloseTo(0, 5);
    expect(spotMatrix[13] / spotMatrix[15]).toBeCloseTo(0, 5);
    expect(spotMatrix[14] / spotMatrix[15]).toBeCloseTo(2 * spotDepth - 1, 4);

    // The -Y point face (layer 3) sees the origin 2 units away along its view direction.
    // Uploads: spot depth pass, six point faces, then the main material pass (unused directional slot).
    const shadowVpUploads = uniformCalls(calls, 'uShadowViewProjection').map((call) => call.args[2] as Float32Array);
    expect(shadowVpUploads).toHaveLength(8);
    expect(Array.from(shadowVpUploads[0])).toEqual(Array.from(spotMatrix));
    const faceMatrices = shadowVpUploads.slice(1, 7);
    const pointDepth = (8 / 7.95) * (1 - 0.05 / 2);
    expect(faceMatrices[3][12] / faceMatrices[3][15]).toBeCloseTo(0, 5);
    expect(faceMatrices[3][13] / faceMatrices[3][15]).toBeCloseTo(0, 5);
    expect(faceMatrices[3][14] / faceMatrices[3][15]).toBeCloseTo(2 * pointDepth - 1, 4);
  });

  it('warns once when more than one spot or point light casts shadows', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { calls, renderer } = createTestRenderer();
    const scene = new Scene();
    scene.add(new SpotLight({ position: [0, 2, 0], castShadow: true, shadowMapSize: 4 }));
    scene.add(new SpotLight({ position: [2, 2, 0], castShadow: true, shadowMapSize: 4 }));
    scene.add(new PointLight({ position: [0, 2, 0], castShadow: true, shadowMapSize: 4 }));
    scene.add(new PointLight({ position: [2, 2, 0], castShadow: true, shadowMapSize: 4 }));
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial()));
    const camera = new PerspectiveCamera();
    renderer.render(scene, camera);
    renderer.render(scene, camera);

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toContain('Only the first shadow-casting spot light is used.');
    expect(warn.mock.calls[1][0]).toContain('Only the first shadow-casting point light is used.');
    // 1 spot pass + 6 point faces + 1 main pass per frame.
    expect(callsNamed(calls, 'drawElements')).toHaveLength(16);
  });

  it('destroy deletes spot and point shadow resources', () => {
    const { calls, renderer } = createTestRenderer();
    const scene = new Scene();
    scene.add(new SpotLight({ position: [0, 2, 0], castShadow: true, shadowMapSize: 4 }));
    scene.add(new PointLight({ position: [0, 2, 0], castShadow: true, shadowMapSize: 4 }));
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial()));
    renderer.render(scene, new PerspectiveCamera());
    const before = calls.length;
    renderer.destroy();
    const after = calls.slice(before);
    expect(after.filter((call) => call.name === 'deleteTexture')).toHaveLength(7);
    expect(after.filter((call) => call.name === 'deleteFramebuffer')).toHaveLength(2);
  });

  it('runs the built-in post-processing chain through an offscreen scene framebuffer', () => {
    const { gl, calls, renderer } = createTestRenderer({ postProcessing: {} });
    const post = renderer.postProcessing!;
    expect(post).not.toBeNull();
    expect(post.hdr).toBe(false);
    expect(() => post.sceneFramebuffer).toThrow(
      '[wgsl-engine] WebGLPostProcessing.prepare() must be called before accessing the scene framebuffer.',
    );
    expect(() => post.render()).toThrow(
      '[wgsl-engine] WebGLPostProcessing.prepare() must be called before render().',
    );

    const scene = new Scene();
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial()));
    renderer.render(scene, new PerspectiveCamera());

    const createdFramebuffers = callsNamed(calls, 'createFramebuffer').map((call) => call.result);
    expect(createdFramebuffers).toHaveLength(4);
    expect(callsNamed(calls, 'createRenderbuffer')).toHaveLength(1);
    expect(post.sceneFramebuffer).toBe(createdFramebuffers[0]);

    // Scene target 320x240, half-res bloom A/B 160x120, FXAA chain target 320x240, all RGBA8/UNSIGNED_BYTE.
    const postTargets = callsNamed(calls, 'texImage2D').filter(
      (call) => call.args[2] === gl.RGBA8 && call.args[8] === null,
    );
    expect(postTargets.map((call) => [call.args[3], call.args[4]])).toEqual([
      [320, 240],
      [160, 120],
      [160, 120],
      [320, 240],
    ]);
    expect(postTargets.every((call) => call.args[7] === gl.UNSIGNED_BYTE)).toBe(true);

    // The main pass clears the offscreen scene target rather than the default framebuffer.
    const clearIndex = calls.findIndex((call) => call.name === 'clear');
    const bindBeforeClear = calls.slice(0, clearIndex).filter((call) => call.name === 'bindFramebuffer').at(-1)!;
    expect(bindBeforeClear.args[1]).toBe(post.sceneFramebuffer);

    // Extract + 2 blur iterations (H+V) + composite + FXAA.
    const drawArrays = callsNamed(calls, 'drawArrays');
    expect(drawArrays).toHaveLength(7);
    expect(drawArrays.every((call) => call.args[0] === gl.TRIANGLES && call.args[1] === 0 && call.args[2] === 3)).toBe(
      true,
    );
    expect(callsNamed(calls, 'viewport').filter((call) => call.args[2] === 160 && call.args[3] === 120)).toHaveLength(5);
    expect(callsNamed(calls, 'viewport').filter((call) => call.args[2] === 320 && call.args[3] === 240).length).toBeGreaterThanOrEqual(3);

    const sources = callsNamed(calls, 'shaderSource').map((call) => String(call.args[1]));
    expect(sources.some((source) => source.includes('acesTonemap'))).toBe(true);
    expect(sources.some((source) => source.includes('0.2270270270'))).toBe(true);
    expect(sources.some((source) => source.includes('lumaNW'))).toBe(true);
    expect(sources.some((source) => source.includes('weight = smoothstep(threshold, threshold + 0.25, brightness)'))).toBe(
      true,
    );

    expect(lastUniform(calls, 'uSceneTexture').args[1]).toBe(0);
    expect(lastUniform(calls, 'uBloomTexture').args[1]).toBe(1);
    const frameParams = lastUniform(calls, 'uFrame').args.slice(1).map((value) => Number(value));
    expect(frameParams[0]).toBe(1);
    expect(frameParams[1]).toBeCloseTo(0.6, 6);
    expect(frameParams.slice(2)).toEqual([2, 1]);
    expect(lastUniform(calls, 'uGrade').args.slice(1)).toEqual([1, 1, 0, 0]);
    expect(lastUniform(calls, 'uTint').args.slice(1)).toEqual([1, 1, 1, 0]);
    const viewportParams = lastUniform(calls, 'uViewport').args.slice(1).map((value) => Number(value));
    expect(viewportParams.slice(0, 2)).toEqual([320, 240]);
    expect(viewportParams[2]).toBeCloseTo(320 / 240, 6);
    expect(viewportParams[3]).toBe(0);
    const fxaaParams = lastUniform(calls, 'uParams').args.slice(1).map((value) => Number(value));
    expect(fxaaParams[0]).toBeCloseTo(1 / 320, 7);
    expect(fxaaParams[1]).toBeCloseTo(1 / 240, 7);
    expect(fxaaParams.slice(2)).toEqual([0, 0]);

    // Disabling post-processing at runtime renders straight to the canvas without post shaders.
    post.enabled = false;
    const beforeDisabled = calls.length;
    renderer.render(scene, new PerspectiveCamera());
    const disabled = calls.slice(beforeDisabled);
    expect(callsNamed(disabled, 'drawArrays')).toHaveLength(0);
    expect(callsNamed(disabled, 'createFramebuffer')).toHaveLength(0);
    const disabledClear = disabled.findIndex((call) => call.name === 'clear');
    const disabledBind = disabled.slice(0, disabledClear).filter((call) => call.name === 'bindFramebuffer').at(-1)!;
    expect(disabledBind.args[1]).toBeNull();

    const beforeDestroy = calls.length;
    renderer.destroy();
    const after = calls.slice(beforeDestroy);
    // 1 material program + 4 post stage programs.
    expect(after.filter((call) => call.name === 'deleteProgram')).toHaveLength(5);
    expect(after.filter((call) => call.name === 'deleteFramebuffer')).toHaveLength(4);
    // 5 default textures + 4 post target textures.
    expect(after.filter((call) => call.name === 'deleteTexture')).toHaveLength(9);
    expect(after.filter((call) => call.name === 'deleteRenderbuffer')).toHaveLength(1);
    // Geometry VAO + fullscreen post VAO.
    expect(after.filter((call) => call.name === 'deleteVertexArray')).toHaveLength(2);
  });

  it('suppresses in-shader sRGB encode when post-processing is active with the linear workflow', () => {
    const scene = new Scene();
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial()));

    const linearPost = createTestRenderer({ colorSpace: 'linear', postProcessing: {} });
    linearPost.renderer.render(scene, new PerspectiveCamera());
    expect(lastUniform(linearPost.calls, 'uRenderParams').args.slice(1)).toEqual([0, 0, 1, 0]);

    linearPost.renderer.postProcessing!.enabled = false;
    linearPost.renderer.render(scene, new PerspectiveCamera());
    expect(lastUniform(linearPost.calls, 'uRenderParams').args.slice(1)).toEqual([0, 0, 1, 1]);
  });

  it('uses RGBA16F post targets when float color buffers are supported', () => {
    const { gl, calls, renderer } = createTestRenderer(
      { postProcessing: { bloom: false, fxaa: false, tonemap: 'reinhard' } },
      { getExtension: (name: string) => (name === 'EXT_color_buffer_float' ? { name } : null) },
    );
    expect(renderer.postProcessing!.hdr).toBe(true);
    const scene = new Scene();
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial()));
    renderer.render(scene, new PerspectiveCamera());

    const hdrTargets = callsNamed(calls, 'texImage2D').filter((call) => call.args[2] === gl.RGBA16F);
    // Scene target + two half-res bloom targets (allocated even when bloom is off); no FXAA chain target.
    expect(hdrTargets.map((call) => [call.args[3], call.args[4]])).toEqual([
      [320, 240],
      [160, 120],
      [160, 120],
    ]);
    expect(hdrTargets.every((call) => call.args[7] === gl.HALF_FLOAT && call.args[8] === null)).toBe(true);
    expect(callsNamed(calls, 'createFramebuffer')).toHaveLength(3);
    expect(callsNamed(calls, 'createRenderbuffer')).toHaveLength(1);

    // Without bloom and FXAA only the composite stage runs, straight into the default framebuffer.
    expect(callsNamed(calls, 'drawArrays')).toHaveLength(1);
    expect(lastUniform(calls, 'uFrame').args.slice(1)).toEqual([1, 0, 1, 1]);
    expect(callsNamed(calls, 'bindFramebuffer').at(-1)!.args[1]).toBeNull();
  });

  it('resizeToDisplaySize matches CSS size times clamped devicePixelRatio', () => {
    const { renderer, canvas } = createTestRenderer();
    vi.stubGlobal('window', { devicePixelRatio: 3 });
    canvas.width = 10;
    canvas.height = 10;
    expect(renderer.resizeToDisplaySize()).toBe(true);
    expect([canvas.width, canvas.height]).toEqual([640, 480]);
    expect(renderer.resizeToDisplaySize()).toBe(false);
    expect(renderer.resizeToDisplaySize(1)).toBe(true);
    expect([canvas.width, canvas.height]).toEqual([320, 240]);
    (canvas as unknown as { clientWidth: number }).clientWidth = 0;
    expect(renderer.resizeToDisplaySize()).toBe(false);
  });

  it('destroy deletes cached GL resources', () => {
    const { calls, renderer } = createTestRenderer();
    const scene = new Scene();
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial()));
    renderer.render(scene, new PerspectiveCamera());
    const programCount = callsNamed(calls, 'createProgram').length;
    const textureCount = callsNamed(calls, 'createTexture').length;
    const before = calls.length;
    renderer.destroy();
    const after = calls.slice(before);
    expect(after.filter((call) => call.name === 'deleteProgram')).toHaveLength(programCount);
    expect(after.filter((call) => call.name === 'deleteTexture')).toHaveLength(textureCount);
    expect(after.filter((call) => call.name === 'deleteBuffer')).toHaveLength(2);
    expect(after.filter((call) => call.name === 'deleteVertexArray')).toHaveLength(1);
    expect(after.filter((call) => call.name === 'deleteFramebuffer')).toHaveLength(0);
  });
});

describe('createFallbackRenderer', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('falls back to WebGL 2 with device = null when WebGPU is unavailable', async () => {
    const { gl, calls } = createFakeGL();
    const canvas = fakeCanvas(gl);
    const app = await createFallbackRenderer({ canvas, clearColor: '#0a0b0c' as unknown as GPUColor });
    expect(app.backend).toBe('webgl');
    expect(app.device).toBeNull();
    expect(app.engine).toBeNull();
    expect(app.gl).toBe(gl);
    expect(app.renderer).toBeInstanceOf(WebGLRenderer);
    expect(app.fallbackReason).toContain('WebGPU is not available');

    const scene = new Scene();
    scene.add(new Mesh(new Geometry(app.device, createBoxGeometryData()), new LambertMaterial()));
    app.render(scene, new PerspectiveCamera());
    expect(callsNamed(calls, 'drawElements')).toHaveLength(1);
    expect(app.resizeToDisplaySize()).toBe(false);
    app.setClearColor({ r: 1, g: 0, b: 0, a: 1 });
    app.render(scene, new PerspectiveCamera());
    expect(callsNamed(calls, 'clearColor').at(-1)!.args.slice(0, 4)).toEqual([1, 0, 0, 1]);
    app.destroy();
  });

  it('skips WebGPU when prefer is webgl and reports no fallback reason', async () => {
    const { gl } = createFakeGL();
    const app = await createFallbackRenderer({ canvas: fakeCanvas(gl), prefer: 'webgl' });
    expect(app.backend).toBe('webgl');
    expect(app.fallbackReason).toBeNull();
    app.destroy();
  });

  it('forwards colorSpace to the WebGL fallback renderer', async () => {
    const { gl, calls } = createFakeGL();
    const app = await createFallbackRenderer({ canvas: fakeCanvas(gl), prefer: 'webgl', colorSpace: 'linear' });
    expect(app.renderer.colorSpace).toBe('linear');
    const scene = new Scene();
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial()));
    app.render(scene, new PerspectiveCamera());
    expect(lastUniform(calls, 'uRenderParams').args.slice(1)).toEqual([0, 0, 1, 1]);
    app.destroy();
    await expect(createFallbackRenderer({ canvas: fakeCanvas(gl), prefer: 'webgl', colorSpace: 'srgb' as never })).rejects.toThrow(
      'colorSpace must be "display" or "linear"',
    );
  });

  it('forwards postProcessing to the WebGL fallback renderer', async () => {
    const { gl, calls } = createFakeGL();
    const app = await createFallbackRenderer({
      canvas: fakeCanvas(gl),
      prefer: 'webgl',
      postProcessing: { bloomIntensity: 0.25 },
    });
    expect(app.renderer).toBeInstanceOf(WebGLRenderer);
    const post = (app.renderer as WebGLRenderer).postProcessing;
    expect(post).not.toBeNull();
    expect(post!.bloomIntensity).toBe(0.25);
    const scene = new Scene();
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData()), new LambertMaterial()));
    app.render(scene, new PerspectiveCamera());
    expect(callsNamed(calls, 'drawArrays').length).toBeGreaterThan(0);
    app.destroy();
  });

  it('throws a combined error when neither backend can initialize', async () => {
    await expect(createFallbackRenderer({ canvas: fakeCanvas(null) })).rejects.toThrow(
      /Neither WebGPU nor WebGL 2 could be initialized\. WebGPU: WebGPU is not available.* WebGL 2: \[wgsl-engine\] WebGL 2 is not available/,
    );
  });

  it('maps msaa to WebGL context antialias only when explicitly requested', async () => {
    const { gl } = createFakeGL();
    const contexts: WebGLContextAttributes[] = [];
    const canvas = {
      width: 320,
      height: 240,
      clientWidth: 320,
      clientHeight: 240,
      getContext: (type: string, attributes?: WebGLContextAttributes) => {
        if (type !== 'webgl2') return null;
        contexts.push(attributes ?? {});
        return gl;
      },
    } as unknown as HTMLCanvasElement;

    const msaaOff = await createFallbackRenderer({ canvas, prefer: 'webgl', msaa: 1 });
    const msaaOn = await createFallbackRenderer({ canvas, prefer: 'webgl', msaa: 4 });
    const defaultOn = await createFallbackRenderer({ canvas, prefer: 'webgl' });
    expect(contexts.map((attributes) => attributes.antialias)).toEqual([false, true, true]);
    msaaOff.destroy();
    msaaOn.destroy();
    defaultOn.destroy();

    await expect(createFallbackRenderer({ canvas, prefer: 'webgl', msaa: 2 as never })).rejects.toThrow(
      '[wgsl-engine] createFallbackRenderer msaa must be 1 or 4, got 2.',
    );
  });
});

describe('WebGL dynamic geometry updates', () => {
  it('re-uploads changed vertex data once with bufferSubData after Geometry.updateVertices', () => {
    const { calls, renderer } = createTestRenderer();
    const geometry = new Geometry(null, createBoxGeometryData(1));
    const scene = new Scene();
    scene.add(new Mesh(geometry, new LambertMaterial()));
    const camera = new PerspectiveCamera();

    renderer.render(scene, camera);
    expect(callsNamed(calls, 'bufferData').filter((call) => call.args[1] === geometry.vertices)).toHaveLength(1);
    expect(callsNamed(calls, 'bufferSubData')).toHaveLength(0);

    const vertices = geometry.vertices.slice();
    for (let i = 0; i < vertices.length; i += 11) vertices[i + 1] += 0.25;
    geometry.updateVertices(vertices);
    const before = calls.length;
    renderer.render(scene, camera);
    const uploads = calls.slice(before).filter((call) => call.name === 'bufferSubData');
    expect(uploads).toHaveLength(1);
    expect(uploads[0].args[1]).toBe(0);
    expect(uploads[0].args[2]).toBe(geometry.vertices);
    expect(geometry.vertices[1]).toBeCloseTo(vertices[1], 5);

    // Rendering again without a new update does not upload again.
    const beforeIdle = calls.length;
    renderer.render(scene, camera);
    expect(calls.slice(beforeIdle).filter((call) => call.name === 'bufferSubData')).toHaveLength(0);
  });
});

describe('WebGL instance culling fallback', () => {
  it('compacts visible instances on the CPU when InstancedMesh.gpuCulling is enabled', async () => {
    const { gl, calls, renderer } = createTestRenderer();
    const geometry = new Geometry(null, createBoxGeometryData(1));
    const instanced = new InstancedMesh(null, geometry, new LambertMaterial(), 3, { gpuCulling: true });
    instanced.setTransformAt(0, [0, 0, -2]);
    instanced.setTransformAt(1, [1, 0, -3]);
    instanced.setTransformAt(2, [0, 0, 50]);
    const scene = new Scene();
    scene.add(instanced);
    const camera = new PerspectiveCamera({ position: [0, 0, 5], target: [0, 0, 0] });
    renderer.render(scene, camera);

    const draws = callsNamed(calls, 'drawElementsInstanced');
    expect(draws).toHaveLength(1);
    expect(draws[0].args.slice(1)).toEqual([geometry.indexCount, gl.UNSIGNED_SHORT, 0, 2]);

    const compactedUploads = callsNamed(calls, 'bufferData').filter(
      (call) => call.args[1] instanceof Float32Array && (call.args[1] as Float32Array).length === 2 * 36,
    );
    expect(compactedUploads).toHaveLength(1);
    const uploaded = compactedUploads[0].args[1] as Float32Array;
    expect(Array.from(uploaded.subarray(0, 36))).toEqual(Array.from(instanced.instanceData.subarray(0, 36)));
    expect(Array.from(uploaded.subarray(36, 72))).toEqual(Array.from(instanced.instanceData.subarray(36, 72)));
    expect(compactedUploads[0].args[2]).toBe(gl.DYNAMIC_DRAW);

    await expect(renderer.readInstanceCullingStats(instanced)).resolves.toEqual({ total: 3, visible: 2, culled: 1 });

    // Disabling gpuCulling uploads the full instanceData and draws every instance.
    instanced.gpuCulling = false;
    const before = calls.length;
    renderer.render(scene, camera);
    const frameCalls = calls.slice(before);
    const fullUploads = callsNamed(frameCalls, 'bufferData').filter((call) => call.args[1] === instanced.instanceData);
    expect(fullUploads).toHaveLength(1);
    const drawsAfter = callsNamed(frameCalls, 'drawElementsInstanced');
    expect(drawsAfter).toHaveLength(1);
    expect(drawsAfter[0].args.slice(1)).toEqual([geometry.indexCount, gl.UNSIGNED_SHORT, 0, 3]);
    await expect(renderer.readInstanceCullingStats(instanced)).resolves.toBeNull();
  });

  it('skips the draw when per-instance culling removes every instance', async () => {
    const { calls, renderer } = createTestRenderer();
    const geometry = new Geometry(null, createBoxGeometryData(1));
    const instanced = new InstancedMesh(null, geometry, new LambertMaterial(), 2, { gpuCulling: true });
    instanced.setTransformAt(0, [0, 0, 50]);
    instanced.setTransformAt(1, [3, 0, 60]);
    const scene = new Scene();
    scene.add(instanced);
    renderer.render(scene, new PerspectiveCamera({ position: [0, 0, 5], target: [0, 0, 0] }));

    expect(callsNamed(calls, 'drawElementsInstanced')).toHaveLength(0);
    await expect(renderer.readInstanceCullingStats(instanced)).resolves.toEqual({ total: 2, visible: 0, culled: 2 });
  });

  it('disables per-instance culling when renderer frustum culling is off', async () => {
    const { gl, calls, renderer } = createTestRenderer({ frustumCulling: false });
    const geometry = new Geometry(null, createBoxGeometryData(1));
    const instanced = new InstancedMesh(null, geometry, new LambertMaterial(), 2, { gpuCulling: true });
    instanced.setTransformAt(0, [0, 0, -2]);
    instanced.setTransformAt(1, [0, 0, 50]);
    const scene = new Scene();
    scene.add(instanced);
    renderer.render(scene, new PerspectiveCamera({ position: [0, 0, 5], target: [0, 0, 0] }));

    const draws = callsNamed(calls, 'drawElementsInstanced');
    expect(draws).toHaveLength(1);
    expect(draws[0].args.slice(1)).toEqual([geometry.indexCount, gl.UNSIGNED_SHORT, 0, 2]);
    expect(callsNamed(calls, 'bufferData').some((call) => call.args[1] === instanced.instanceData)).toBe(true);
    await expect(renderer.readInstanceCullingStats(instanced)).resolves.toBeNull();
  });
});
