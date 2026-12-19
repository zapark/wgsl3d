import { beforeAll, describe, expect, it } from 'vitest';
import { parseGLB, isGLB } from '../src/core/loader/glb';
import { loadGLTF, type GLTFImageInput } from '../src/core/loader/gltf';
import { buildGeometryData, computeVertexNormals, readAccessorFloats } from '../src/core/loader/gltfGeometry';
import { createGLTFMaterial, linearToSrgb } from '../src/core/loader/gltfMaterial';
import type { GLTFDocument } from '../src/core/loader/gltfTypes';
import { PbrMaterial, BasicMaterial } from '../src/core/material/materials';
import { Mat4 } from '../src/core/math/Mat4';
import { Vec3 } from '../src/core/math/Vec3';
import { Scene } from '../src/core/scene/Scene';
import type { Texture } from '../src/core/gpu/Texture';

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
}

interface FakeBufferRecord {
  descriptor: GPUBufferDescriptor;
  arrayBuffer: ArrayBuffer;
  bytes: Uint8Array;
  destroyed: boolean;
}

interface FakeTextureRecord {
  descriptor: GPUTextureDescriptor;
  destroyed: boolean;
}

interface FakeDevice {
  device: GPUDevice;
  buffers: FakeBufferRecord[];
  textures: FakeTextureRecord[];
  samplers: GPUSamplerDescriptor[];
  copies: Array<{ source: unknown; destination: GPUCopyExternalImageDestInfo; copySize: GPUExtent3D }>;
}

function createFakeDevice(): FakeDevice {
  const buffers: FakeBufferRecord[] = [];
  const textures: FakeTextureRecord[] = [];
  const samplers: GPUSamplerDescriptor[] = [];
  const copies: FakeDevice['copies'] = [];

  const device = {
    createBuffer(descriptor: GPUBufferDescriptor) {
      const arrayBuffer = new ArrayBuffer(descriptor.size ?? 0);
      const record: FakeBufferRecord = { descriptor, arrayBuffer, bytes: new Uint8Array(arrayBuffer), destroyed: false };
      buffers.push(record);
      return {
        descriptor,
        getMappedRange: () => arrayBuffer,
        unmap: () => undefined,
        destroy: () => {
          record.destroyed = true;
        },
      };
    },
    createTexture(descriptor: GPUTextureDescriptor) {
      const record: FakeTextureRecord = { descriptor, destroyed: false };
      textures.push(record);
      return {
        createView: () => ({}) as GPUTextureView,
        destroy: () => {
          record.destroyed = true;
        },
      };
    },
    createSampler(descriptor: GPUSamplerDescriptor) {
      samplers.push(descriptor);
      return { descriptor } as unknown as GPUSampler;
    },
    queue: {
      writeBuffer: () => undefined,
      writeTexture: () => undefined,
      copyExternalImageToTexture(
        source: GPUCopyExternalImageSourceInfo,
        destination: GPUCopyExternalImageDestInfo,
        copySize: GPUExtent3D,
      ) {
        copies.push({ source: source.source, destination, copySize });
      },
    },
  };
  return { device: device as unknown as GPUDevice, buffers, textures, samplers, copies };
}

function padTo4(bytes: Uint8Array, pad = 0): Uint8Array {
  const length = Math.ceil(bytes.byteLength / 4) * 4;
  const out = new Uint8Array(length).fill(pad);
  out.set(bytes);
  return out;
}

function buildGLB(json: unknown, bin?: Uint8Array): Uint8Array {
  const jsonBytes = padTo4(new TextEncoder().encode(JSON.stringify(json)), 0x20);
  const binBytes = bin ? padTo4(bin, 0) : null;
  const total = 12 + 8 + jsonBytes.byteLength + (binBytes ? 8 + binBytes.byteLength : 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.byteLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  if (binBytes) {
    const offset = 20 + jsonBytes.byteLength;
    view.setUint32(offset, binBytes.byteLength, true);
    view.setUint32(offset + 4, 0x004e4942, true);
    out.set(binBytes, offset + 8);
  }
  return out;
}

function expectVec(actual: { x: number; y: number; z: number }, expected: readonly [number, number, number]): void {
  expect(actual.x).toBeCloseTo(expected[0], 5);
  expect(actual.y).toBeCloseTo(expected[1], 5);
  expect(actual.z).toBeCloseTo(expected[2], 5);
}

function expectMatrixClose(a: Mat4, b: Mat4): void {
  for (let i = 0; i < 16; i++) {
    expect(a.elements[i]).toBeCloseTo(b.elements[i]!, 5);
  }
}

/** Binary layout shared by the full-asset tests: quad positions, uvs, indices, 4-byte image. */
function buildQuadModel() {
  const bin = new Uint8Array(48 + 32 + 12 + 4);
  const view = new DataView(bin.buffer);
  const positions = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0];
  positions.forEach((value, i) => view.setFloat32(i * 4, value, true));
  const uvs = [0, 1, 1, 1, 1, 0, 0, 0];
  uvs.forEach((value, i) => view.setFloat32(48 + i * 4, value, true));
  [0, 1, 2, 0, 2, 3].forEach((value, i) => view.setUint16(80 + i * 2, value, true));
  bin.set([137, 80, 78, 71], 92);
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ name: 'Main', nodes: [0] }],
    nodes: [
      {
        name: 'parent',
        translation: [1, 2, 3],
        rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2],
        children: [1, 2],
      },
      { name: 'childA', mesh: 0, translation: [0, 1, 0], scale: [2, 2, 2] },
      { name: 'childB', mesh: 0, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 0, 0, 1] },
    ],
    meshes: [{ name: 'quad', primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 4, type: 'VEC2' },
      { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 48 },
      { buffer: 0, byteOffset: 48, byteLength: 32 },
      { buffer: 0, byteOffset: 80, byteLength: 12 },
      { buffer: 0, byteOffset: 92, byteLength: 4 },
    ],
    buffers: [{ byteLength: bin.byteLength }],
    images: [{ bufferView: 3, mimeType: 'image/png', name: 'checker' }],
    samplers: [{ magFilter: 9728, minFilter: 9728, wrapS: 33071, wrapT: 33648 }],
    textures: [
      { source: 0, sampler: 0 },
      { source: 0, sampler: 0 },
    ],
    materials: [
      {
        name: 'checker',
        pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], baseColorTexture: { index: 0 }, roughnessFactor: 0.5 },
      },
      {
        name: 'glass',
        pbrMetallicRoughness: { baseColorFactor: [0.2, 0.5, 1, 0.4] },
        alphaMode: 'BLEND',
      },
    ],
  } satisfies GLTFDocument;
  return { bin, json };
}

beforeAll(() => ensureGlobals());

describe('parseGLB / isGLB', () => {
  it('parses the JSON and BIN chunks of a GLB container', () => {
    const bin = new Uint8Array([1, 2, 3, 4, 5]);
    const glb = buildGLB({ asset: { version: '2.0' }, scenes: [{ nodes: [] }] }, bin);
    expect(isGLB(glb)).toBe(true);
    expect(isGLB(new Uint8Array([0x7b, 0x7d]))).toBe(false);
    expect(isGLB(new ArrayBuffer(2))).toBe(false);

    const parsed = parseGLB(glb);
    expect(parsed.json.asset?.version).toBe('2.0');
    expect(parsed.json.scenes).toEqual([{ nodes: [] }]);
    expect(parsed.binaryChunk).not.toBeNull();
    expect(Array.from(parsed.binaryChunk!.subarray(0, 5))).toEqual([1, 2, 3, 4, 5]);
  });

  it('allows a JSON-only GLB without a binary chunk', () => {
    const parsed = parseGLB(buildGLB({ asset: { version: '2.0' } }));
    expect(parsed.binaryChunk).toBeNull();
  });

  it('rejects malformed containers with descriptive errors', () => {
    expect(() => parseGLB(new Uint8Array(4))).toThrow(/at least 12 header bytes/);
    const badMagic = buildGLB({ asset: { version: '2.0' } });
    badMagic[0] = 0;
    expect(() => parseGLB(badMagic)).toThrow(/bad magic/);
    const badVersion = buildGLB({ asset: { version: '2.0' } });
    new DataView(badVersion.buffer).setUint32(4, 1, true);
    expect(() => parseGLB(badVersion)).toThrow(/Unsupported GLB version 1/);
    const truncated = buildGLB({ asset: { version: '2.0' } });
    new DataView(truncated.buffer).setUint32(8, truncated.byteLength + 100, true);
    expect(() => parseGLB(truncated)).toThrow(/exceeds data length/);
    const badJson = buildGLB({ asset: { version: '2.0' } });
    const jsonLength = new DataView(badJson.buffer).getUint32(12, true);
    badJson.set(new TextEncoder().encode('{oops'), 20);
    new DataView(badJson.buffer).setUint32(12, Math.min(jsonLength, 5), true);
    expect(() => parseGLB(badJson)).toThrow(/Invalid GLB/);
  });
});

describe('glTF geometry conversion', () => {
  it('interleaves POSITION / computed NORMAL / COLOR_0 / TEXCOORD_0 and indices', () => {
    const bin = new Uint8Array(36 + 6 + 12 + 16);
    const view = new DataView(bin.buffer);
    // positions: triangle in XY plane
    [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((value, i) => view.setFloat32(i * 4, value, true));
    // uvs as normalized ushorts at byte offset 36
    [0, 0, 65535, 0, 0, 65535].forEach((value, i) => view.setUint16(36 + i * 2, value, true));
    // colors as normalized ubytes (vec4) at byte offset 48
    const colors = [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 128];
    bin.set(new Uint8Array(colors), 48);
    // indices as uint8 at byte offset 64
    bin.set([0, 1, 2], 64);

    const doc = {
      asset: { version: '2.0' },
      buffers: [{ byteLength: bin.byteLength }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36 },
        { buffer: 0, byteOffset: 36, byteLength: 12 },
        { buffer: 0, byteOffset: 48, byteLength: 12 },
        { buffer: 0, byteOffset: 64, byteLength: 3 },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
        { bufferView: 1, componentType: 5123, normalized: true, count: 3, type: 'VEC2' },
        { bufferView: 2, componentType: 5121, normalized: true, count: 3, type: 'VEC4' },
        { bufferView: 3, componentType: 5121, count: 3, type: 'SCALAR' },
      ],
    } satisfies GLTFDocument;
    const data = buildGeometryData(
      { attributes: { POSITION: 0, TEXCOORD_0: 1, COLOR_0: 2 }, indices: 3 },
      doc,
      [bin],
    );
    expect(data.vertices.length).toBe(3 * 11);
    expect(Array.from(data.indices)).toEqual([0, 1, 2]);

    const v = data.vertices;
    // vertex 0: pos(0,0,0) normal(0,0,1) color red uv(0,0)
    expect(Array.from(v.subarray(0, 11))).toEqual([0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0]);
    // vertex 1: pos(1,0,0) normal(0,0,1) color green uv(1,0)
    expect(v[11 + 0]).toBe(1);
    expect(v[11 + 6]).toBe(0);
    expect(v[11 + 7]).toBe(1);
    expect(v[11 + 9]).toBeCloseTo(1, 5);
    expect(v[11 + 10]).toBe(0);
    // vertex 2: pos(0,1,0) color blue uv(0,1)
    expect(v[22 + 1]).toBe(1);
    expect(v[22 + 8]).toBe(1);
    expect(v[22 + 9]).toBe(0);
    expect(v[22 + 10]).toBeCloseTo(1, 5);
  });

  it('respects byteStride, bufferView byteOffset and accessor byteOffset for interleaved data', () => {
    const bin = new Uint8Array(8 + 16 * 2 + 16 + 4);
    const view = new DataView(bin.buffer);
    // bufferView at byteOffset 4, elements of stride 16: [x, y, z, ignored]
    const base = 4;
    for (const [index, x, y, z] of [
      [0, 1, 2, 3],
      [1, 4, 5, 6],
    ] as const) {
      view.setFloat32(base + index * 16, x, true);
      view.setFloat32(base + index * 16 + 4, y, true);
      view.setFloat32(base + index * 16 + 8, z, true);
      view.setFloat32(base + index * 16 + 12, 999, true);
    }
    const doc = {
      buffers: [{ byteLength: bin.byteLength }],
      bufferViews: [{ buffer: 0, byteOffset: 4, byteLength: 32, byteStride: 16 }],
      accessors: [{ bufferView: 0, byteOffset: 0, componentType: 5126, count: 2, type: 'VEC3' }],
    } satisfies GLTFDocument;
    expect(Array.from(readAccessorFloats(doc, [bin], 0))).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('generates indices for non-indexed primitives and computes area-weighted smooth normals', () => {
    const bin = new Uint8Array(4 * 12);
    const view = new DataView(bin.buffer);
    // Two triangles forming a square in the XY plane, sharing vertices 0 and 2.
    const positions = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
    positions.forEach((value, i) => view.setFloat32(i * 4, value, true));
    // indices at offset 48 as uint16
    const interleaved = new Uint8Array(48 + 12);
    interleaved.set(bin);
    const iv = new DataView(interleaved.buffer);
    [0, 1, 2, 0, 2, 3].forEach((value, i) => iv.setUint16(48 + i * 2, value, true));
    const doc = {
      buffers: [{ byteLength: interleaved.byteLength }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 48 },
        { buffer: 0, byteOffset: 48, byteLength: 12 },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
        { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' },
      ],
    } satisfies GLTFDocument;
    const data = buildGeometryData({ attributes: { POSITION: 0 }, indices: 1 }, doc, [interleaved]);
    for (let i = 0; i < 4; i++) {
      expect(data.vertices[i * 11 + 3]).toBeCloseTo(0, 6);
      expect(data.vertices[i * 11 + 4]).toBeCloseTo(0, 6);
      expect(data.vertices[i * 11 + 5]).toBeCloseTo(1, 6);
    }

    // Non-indexed primitive: generated sequential indices + flat normal.
    const triBin = new Uint8Array(36);
    const triView = new DataView(triBin.buffer);
    [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((value, i) => triView.setFloat32(i * 4, value, true));
    const triDoc = {
      buffers: [{ byteLength: 36 }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    } satisfies GLTFDocument;
    const tri = buildGeometryData({ attributes: { POSITION: 0 } }, triDoc, [triBin]);
    expect(Array.from(tri.indices)).toEqual([0, 1, 2]);
    for (let i = 0; i < 3; i++) {
      expect(tri.vertices[i * 11 + 5]).toBeCloseTo(1, 6);
    }
  });

  it('rejects unsupported or malformed primitives', () => {
    const bin = new Uint8Array(36);
    new DataView(bin.buffer).setFloat32(0, 1, true);
    const doc = {
      buffers: [{ byteLength: 36 }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    } satisfies GLTFDocument;
    expect(() => buildGeometryData({ attributes: { POSITION: 0 }, mode: 1 }, doc, [bin])).toThrow(/Unsupported glTF primitive mode 1/);
    expect(() => buildGeometryData({ attributes: {} }, doc, [bin])).toThrow(/missing the POSITION/);
    const sparseDoc = {
      ...doc,
      accessors: [{ ...doc.accessors[0]!, sparse: {} }],
    } satisfies GLTFDocument;
    expect(() => buildGeometryData({ attributes: { POSITION: 0 } }, sparseDoc, [bin])).toThrow(/Sparse glTF accessors/);
    const truncatedDoc = {
      ...doc,
      accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' }],
    } satisfies GLTFDocument;
    expect(() => buildGeometryData({ attributes: { POSITION: 0 } }, truncatedDoc, [bin])).toThrow(/reads past the end/);
  });

  it('rejects out-of-range indices and non-triangle index counts', () => {
    const bin = new Uint8Array(36 + 8);
    const view = new DataView(bin.buffer);
    [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((value, i) => view.setFloat32(i * 4, value, true));
    [0, 1, 7, 0].forEach((value, i) => view.setUint16(36 + i * 2, value, true));
    const doc = {
      buffers: [{ byteLength: bin.byteLength }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36 },
        { buffer: 0, byteOffset: 36, byteLength: 8 },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
        { bufferView: 1, componentType: 5123, count: 4, type: 'SCALAR' },
      ],
    } satisfies GLTFDocument;
    expect(() => buildGeometryData({ attributes: { POSITION: 0 }, indices: 1 }, doc, [bin])).toThrow(/not a multiple of 3/);
    const outOfRange = {
      ...doc,
      accessors: [doc.accessors[0]!, { ...doc.accessors[1]!, count: 3 }],
    } satisfies GLTFDocument;
    expect(() => buildGeometryData({ attributes: { POSITION: 0 }, indices: 1 }, outOfRange, [bin])).toThrow(
      /index 7 at position 2 is out of range for 3 vertices/,
    );
  });

  it('computes normalized vertex normals for a shared-vertex mesh', () => {
    const normals = computeVertexNormals([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], [0, 1, 2, 0, 2, 3], 4);
    for (let i = 0; i < 4; i++) {
      expect(Math.hypot(normals[i * 3]!, normals[i * 3 + 1]!, normals[i * 3 + 2]!)).toBeCloseTo(1, 6);
      expect(normals[i * 3 + 2]).toBeCloseTo(1, 6);
    }
  });
});

describe('createGLTFMaterial', () => {
  it('maps the default material onto PBR with glTF metallic/roughness defaults', () => {
    const material = createGLTFMaterial(undefined);
    expect(material).toBeInstanceOf(PbrMaterial);
    expect(material.color).toEqual([1, 1, 1]);
    expect(material.opacity).toBe(1);
    expect(material.transparent).toBe(false);
    expect(material.metallic).toBe(1);
    expect(material.roughness).toBe(1);
    expect(material.map).toBeNull();
    expect(material.normalMap).toBeNull();
    expect(material.metallicRoughnessMap).toBeNull();
    expect(material.occlusionMap).toBeNull();
    expect(material.emissiveMap).toBeNull();
  });

  it('converts baseColorFactor to display space, maps PBR factors/roughness/normal texture and alphaMode BLEND', () => {
    const map = { id: 'base' } as unknown as Texture;
    const normalMap = { id: 'normal' } as unknown as Texture;
    const material = createGLTFMaterial(
      {
        pbrMetallicRoughness: {
          baseColorFactor: [0.5, 0.25, 0.1, 0.4],
          baseColorTexture: { index: 0 },
          roughnessFactor: 0,
          metallicFactor: 0.9,
        },
        normalTexture: { index: 1, scale: 0.5 },
        alphaMode: 'BLEND',
      },
      [map, normalMap],
    );
    expect(material).toBeInstanceOf(PbrMaterial);
    expect(material.color[0]).toBeCloseTo(linearToSrgb(0.5), 6);
    expect(material.color[1]).toBeCloseTo(linearToSrgb(0.25), 6);
    expect(material.color[2]).toBeCloseTo(linearToSrgb(0.1), 6);
    expect(material.opacity).toBeCloseTo(0.4, 6);
    expect(material.transparent).toBe(true);
    expect(material.depthWrite).toBe(false);
    expect(material.metallic).toBeCloseTo(0.9, 6);
    expect(material.roughness).toBe(0);
    expect(material.map).toBe(map);
    expect(material.normalMap).toBe(normalMap);
    expect(material.normalScale).toEqual([0.5, 0.5]);
  });

  it('maps metallic-roughness, occlusion, emissive (with strength), doubleSided and MASK', () => {
    const base = { id: 'base' } as unknown as Texture;
    const mr = { id: 'mr' } as unknown as Texture;
    const occlusion = { id: 'occlusion' } as unknown as Texture;
    const emissive = { id: 'emissive' } as unknown as Texture;
    const material = createGLTFMaterial(
      {
        pbrMetallicRoughness: {
          baseColorTexture: { index: 0 },
          metallicRoughnessTexture: { index: 1 },
        },
        occlusionTexture: { index: 2, strength: 0.7 },
        emissiveTexture: { index: 3 },
        emissiveFactor: [0.5, 0.25, 0],
        alphaMode: 'MASK',
        alphaCutoff: 0.5,
        doubleSided: true,
        extensions: { KHR_materials_emissive_strength: { emissiveStrength: 2 } },
      },
      [base, mr, occlusion, emissive],
    );
    expect(material).toBeInstanceOf(PbrMaterial);
    expect(material.transparent).toBe(false);
    expect(material.opacity).toBe(1);
    expect(material.cullMode).toBe('none');
    expect(material.metallic).toBe(1);
    expect(material.roughness).toBe(1);
    expect(material.map).toBe(base);
    expect(material.metallicRoughnessMap).toBe(mr);
    expect(material.occlusionMap).toBe(occlusion);
    expect(material.occlusionStrength).toBeCloseTo(0.7, 6);
    expect(material.emissiveMap).toBe(emissive);
    expect(material.emissive[0]).toBeCloseTo(linearToSrgb(0.5) * 2, 6);
    expect(material.emissive[1]).toBeCloseTo(linearToSrgb(0.25) * 2, 6);
    expect(material.emissive[2]).toBe(0);

    const unlit = createGLTFMaterial(
      {
        pbrMetallicRoughness: { baseColorFactor: [0, 1, 0, 0.5], baseColorTexture: { index: 0 } },
        alphaMode: 'BLEND',
        doubleSided: true,
        extensions: { KHR_materials_unlit: {} },
      },
      [{ id: 'base' } as unknown as Texture],
    );
    expect(unlit).toBeInstanceOf(BasicMaterial);
    expect(unlit.color[1]).toBe(1);
    expect(unlit.opacity).toBe(0.5);
    expect(unlit.transparent).toBe(true);
    expect(unlit.cullMode).toBe('none');
    expect(unlit.map).not.toBeNull();
  });
});

describe('loadGLTF', () => {
  it('loads a GLB with embedded image, shared meshes and preserved node hierarchy', async () => {
    const { bin, json } = buildQuadModel();
    const glb = buildGLB(json, bin);
    const fake = createFakeDevice();
    const decodeInputs: GLTFImageInput[] = [];
    let closed = 0;
    const fakeBitmap = { width: 2, height: 2, close: () => closed++ } as unknown as GPUCopyExternalImageSource;

    const asset = await loadGLTF(fake.device, glb.buffer as ArrayBuffer, {
      decodeImage: async (input) => {
        decodeInputs.push(input);
        return fakeBitmap;
      },
    });

    // Image decoded once from bufferView and closed after upload.
    expect(decodeInputs).toHaveLength(1);
    const input = decodeInputs[0]!;
    expect(input.kind).toBe('bufferView');
    if (input.kind === 'bufferView') {
      expect(input.imageIndex).toBe(0);
      expect(input.mimeType).toBe('image/png');
      expect(Array.from(input.bytes)).toEqual([137, 80, 78, 71]);
    }
    expect(closed).toBe(1);

    // Two textures created from the same image with sampler options mapped.
    expect(asset.textures).toHaveLength(2);
    expect(fake.textures.map((t) => t.descriptor.label)).toEqual(['gltf:texture-0:texture', 'gltf:texture-1:texture']);
    expect(fake.copies).toHaveLength(2);
    expect(fake.copies[0]!.source).toBe(fakeBitmap);
    expect(fake.samplers[0]).toEqual({
      label: 'gltf:texture-0:sampler',
      magFilter: 'nearest',
      minFilter: 'nearest',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'mirror-repeat',
    });

    // Materials: indexed entries mapped in order.
    expect(asset.materials).toHaveLength(2);
    const checker = asset.materials[0]!;
    expect(checker).toBeInstanceOf(PbrMaterial);
    expect(checker.roughness).toBe(0.5);
    expect(checker.metallic).toBe(1);
    expect(checker.map).toBe(asset.textures[0]);
    const glass = asset.materials[1]!;
    expect(glass.transparent).toBe(true);
    expect(glass.opacity).toBeCloseTo(0.4, 6);
    expect(glass.color[1]).toBeCloseTo(linearToSrgb(0.5), 6);

    // Geometry is shared between nodes referencing the same mesh.
    expect(asset.meshes).toHaveLength(2);
    expect(asset.geometries).toHaveLength(1);
    expect(asset.meshes[0]!.geometry).toBe(asset.meshes[1]!.geometry);
    expect(asset.meshes[0]!.material).toBe(checker);
    expect(asset.meshes[0]!.castShadow).toBe(true);
    expect(asset.sceneName).toBe('Main');
    const vertexBuffer = fake.buffers.find((b) => b.descriptor.label === 'gltf:mesh-0-primitive-0:vertices')!;
    const indexBuffer = fake.buffers.find((b) => b.descriptor.label === 'gltf:mesh-0-primitive-0:indices')!;
    expect(vertexBuffer.descriptor.usage! & GPUBufferUsage.VERTEX).toBe(GPUBufferUsage.VERTEX);
    expect(indexBuffer.descriptor.usage! & GPUBufferUsage.INDEX).toBe(GPUBufferUsage.INDEX);
    const floatView = new Float32Array(vertexBuffer.arrayBuffer);
    expect(floatView[0]).toBe(-1);
    expect(floatView[2]).toBe(0);
    expect(floatView[5]).toBe(1); // computed normal z
    expect(floatView[9]).toBe(0); // uv.u of vertex 0
    expect(floatView[10]).toBe(1); // uv.v of vertex 0
    expect(Array.from(new Uint32Array(indexBuffer.arrayBuffer, 0, 6))).toEqual([0, 1, 2, 0, 2, 3]);

    // Node hierarchy is preserved: parent -> childA (mesh 0) and childB (mesh 0).
    expect(asset.roots).toHaveLength(1);
    const root = asset.roots[0]!;
    expect(root.name).toBe('parent');
    expectVec(root.position, [1, 2, 3]);
    expect(root.rotation.z).toBeCloseTo(Math.PI / 2, 6);
    expect(root.children).toHaveLength(2);

    const childA = root.children[0]!;
    expect(childA.name).toBe('childA');
    expectVec(childA.position, [0, 1, 0]);
    expect(childA.rotation.x).toBeCloseTo(0, 6);
    expect(childA.rotation.y).toBeCloseTo(0, 6);
    expect(childA.rotation.z).toBeCloseTo(0, 6);
    expect(childA.scale.x).toBeCloseTo(2, 6);
    expect(childA.scale.y).toBeCloseTo(2, 6);
    expect(childA.scale.z).toBeCloseTo(2, 6);
    expect(childA.children).toEqual([asset.meshes[0]]);
    expectVec(asset.meshes[0]!.position, [0, 0, 0]);
    expectVec(asset.meshes[1]!.position, [0, 0, 0]);

    const parentWorld = new Mat4().compose(new Vec3(1, 2, 3), new Vec3(0, 0, Math.PI / 2), new Vec3(1, 1, 1));
    const childLocal = new Mat4().compose(new Vec3(0, 1, 0), new Vec3(0, 0, 0), new Vec3(2, 2, 2));
    const expectedA = new Mat4().multiplyMatrices(parentWorld, childLocal);
    expectMatrixClose(childA.matrix, childLocal);
    root.updateWorldMatrix();
    expectMatrixClose(childA.worldMatrix, expectedA);
    expectMatrixClose(asset.meshes[0]!.worldMatrix, expectedA);

    // childB: node.matrix translation (4,0,0) under parent.
    const childB = root.children[1]!;
    expect(childB.name).toBe('childB');
    expectVec(childB.position, [4, 0, 0]);
    expect(childB.rotation.x).toBeCloseTo(0, 6);
    expect(childB.rotation.y).toBeCloseTo(0, 6);
    expect(childB.rotation.z).toBeCloseTo(0, 6);
    expect(childB.scale.x).toBeCloseTo(1, 6);
    expect(childB.children).toEqual([asset.meshes[1]]);
    const expectedB = new Mat4().multiplyMatrices(
      parentWorld,
      new Mat4().compose(new Vec3(4, 0, 0), new Vec3(0, 0, 0), new Vec3(1, 1, 1)),
    );
    expectMatrixClose(childB.worldMatrix, expectedB);
    expectMatrixClose(asset.meshes[1]!.worldMatrix, expectedB);
    expect(asset.animations).toEqual([]);

    // addTo + destroy lifecycle
    const scene = new Scene();
    expect(asset.addTo(scene)).toBe(asset);
    expect(scene.children).toEqual(asset.roots);
    asset.destroy();
    expect(vertexBuffer.destroyed).toBe(true);
    expect(indexBuffer.destroyed).toBe(true);
    expect(fake.textures.every((t) => t.destroyed)).toBe(true);
  });

  it('loads a .gltf JSON document with external buffer and resolved image URIs', async () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const bin = new Uint8Array(positions.byteLength);
    bin.set(new Uint8Array(positions.buffer));
    const jsonDoc = {
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
      bufferViews: [{ buffer: 0, byteLength: bin.byteLength }],
      buffers: [{ uri: 'data/scene.bin', byteLength: bin.byteLength }],
      images: [{ uri: 'textures/albedo.png' }],
      textures: [{ source: 0 }],
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    } satisfies GLTFDocument;
    const jsonBytes = new TextEncoder().encode(JSON.stringify(jsonDoc));
    const requested: string[] = [];
    const fetcher = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      if (url.endsWith('.gltf')) {
        return { ok: true, status: 200, arrayBuffer: async () => jsonBytes.slice().buffer, blob: async () => ({}) };
      }
      if (url.endsWith('.bin')) {
        return { ok: true, status: 200, arrayBuffer: async () => bin.buffer.slice(0), blob: async () => ({}) };
      }
      return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), blob: async () => ({}) };
    }) as unknown as typeof fetch;
    const fake = createFakeDevice();
    const decoded: GLTFImageInput[] = [];
    const fakeBitmap = { width: 1, height: 1, close: () => undefined } as unknown as GPUCopyExternalImageSource;

    const asset = await loadGLTF(fake.device, 'https://example.test/models/scene.gltf', {
      fetch: fetcher,
      decodeImage: async (input) => {
        decoded.push(input);
        return fakeBitmap;
      },
    });

    expect(requested).toEqual(['https://example.test/models/scene.gltf', 'https://example.test/models/data/scene.bin']);
    expect(decoded).toHaveLength(1);
    expect(decoded[0]).toMatchObject({
      kind: 'uri',
      uri: 'textures/albedo.png',
      resolvedUri: 'https://example.test/models/textures/albedo.png',
    });
    expect(asset.meshes).toHaveLength(1);
    const mesh = asset.meshes[0]!;
    expect(mesh.geometry.indexCount).toBe(3); // generated sequential indices
    expect(mesh.material.map).toBe(asset.textures[0]);
    // computed normal (0, 0, 1) stored at floats 3..5 of vertex 0
    const vertexBuffer = fake.buffers.find((b) => b.descriptor.label?.endsWith(':vertices'))!;
    expect(new Float32Array(vertexBuffer.arrayBuffer)[5]).toBe(1);
  });

  it('honours scene selection, baseUrl override and custom createMaterial', async () => {
    const { bin, json } = buildQuadModel();
    const doc = {
      ...json,
      scenes: [
        { name: 'Empty', nodes: [] },
        { name: 'WithModel', nodes: [1] },
      ],
    };
    const { json: base } = { json: doc };
    const glb = buildGLB({ ...base, nodes: [{ mesh: 0 }, { mesh: 0 }] }, bin);
    const fake = createFakeDevice();
    const custom: Array<string | undefined> = [];
    const asset = await loadGLTF(fake.device, glb, {
      scene: 1,
      decodeImage: async () => ({ width: 1, height: 1 }) as unknown as GPUCopyExternalImageSource,
      createMaterial: (material) => {
        custom.push(material?.name);
        return createGLTFMaterial(material, []);
      },
    });
    expect(asset.sceneName).toBe('WithModel');
    expect(asset.meshes).toHaveLength(1);
    expect(custom).toEqual(['checker', 'glass']);

    await expect(
      loadGLTF(fake.device, glb, {
        scene: 5,
        decodeImage: async () => ({ width: 1, height: 1 }) as unknown as GPUCopyExternalImageSource,
      }),
    ).rejects.toThrow(/scene 5 is out of range/);
  });

  it('rejects unsupported required extensions and malformed documents', async () => {
    const fake = createFakeDevice();
    const doc = {
      asset: { version: '2.0' },
      extensionsRequired: ['KHR_draco_mesh_compression'],
      scenes: [{ nodes: [] }],
    };
    await expect(loadGLTF(fake.device, buildGLB(doc))).rejects.toThrow(
      /requires unsupported extension "KHR_draco_mesh_compression"/,
    );

    const badVersion = { asset: { version: '1.0' } };
    await expect(loadGLTF(fake.device, buildGLB(badVersion))).rejects.toThrow(/Unsupported glTF version "1.0"/);

    const badJson = new TextEncoder().encode('{ not json');
    await expect(loadGLTF(fake.device, badJson.buffer)).rejects.toThrow(/Failed to parse glTF JSON/);

    const missingBin = buildGLB({
      asset: { version: '2.0' },
      buffers: [{ byteLength: 12 }],
      scenes: [{ nodes: [] }],
    });
    await expect(loadGLTF(fake.device, missingBin)).rejects.toThrow(/no GLB binary chunk/);

    const shortBuffer = buildGLB(
      { asset: { version: '2.0' }, buffers: [{ byteLength: 64 }], scenes: [{ nodes: [] }] },
      new Uint8Array(8),
    );
    await expect(loadGLTF(fake.device, shortBuffer)).rejects.toThrow(/shorter than buffer 0 declares/);

    const cyclic = buildGLB({
      asset: { version: '2.0' },
      nodes: [{ children: [1] }, { children: [0] }],
      scenes: [{ nodes: [0] }],
    });
    await expect(loadGLTF(fake.device, cyclic)).rejects.toThrow(/cycle|more than once/);
  });

  it('reports HTTP failures for documents, buffers and external images', async () => {
    const fake = createFakeDevice();
    const notFound = (async () => ({
      ok: false,
      status: 404,
      arrayBuffer: async () => new ArrayBuffer(0),
      blob: async () => ({}),
    })) as unknown as typeof fetch;
    await expect(loadGLTF(fake.device, 'https://example.test/missing.glb', { fetch: notFound })).rejects.toThrow(
      /Failed to load glTF document "https:\/\/example.test\/missing.glb" \(HTTP 404\)/,
    );

    const doc = {
      asset: { version: '2.0' },
      scenes: [{ nodes: [] }],
      buffers: [{ uri: 'missing.bin', byteLength: 4 }],
    };
    const jsonBytes = new TextEncoder().encode(JSON.stringify(doc));
    const fetcher = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith('.gltf')) {
        return { ok: true, status: 200, arrayBuffer: async () => jsonBytes.slice().buffer, blob: async () => ({}) };
      }
      return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), blob: async () => ({}) };
    }) as unknown as typeof fetch;
    await expect(loadGLTF(fake.device, 'https://example.test/model.gltf', { fetch: fetcher })).rejects.toThrow(
      /Failed to load glTF buffer "https:\/\/example.test\/missing.bin" \(HTTP 404\)/,
    );
  });
});

describe('Mat4.decompose', () => {
  function roundTrip(position: [number, number, number], rotation: [number, number, number], scale: [number, number, number]): void {
    const original = new Mat4().compose(
      new Vec3(...position),
      new Vec3(...rotation),
      new Vec3(...scale),
    );
    const p = new Vec3();
    const r = new Vec3();
    const s = new Vec3();
    original.decompose(p, r, s);
    const recomposed = new Mat4().compose(p, r, s);
    expectMatrixClose(recomposed, original);
  }

  it('round-trips compose output including negative scale', () => {
    roundTrip([1.5, -2, 3], [0.4, -0.7, 1.1], [2, 3, 0.5]);
    roundTrip([0, 0, 0], [0, 0, 0], [1, 1, 1]);
    roundTrip([2, 3, 4], [0.2, 0.3, -0.5], [-2, 1.5, 3]);
  });

  it('handles the gimbal-lock case |rotation.y| = π/2', () => {
    const original = new Mat4().compose(new Vec3(1, 2, 3), new Vec3(0.3, Math.PI / 2, 0), new Vec3(1, 2, 1));
    const p = new Vec3();
    const r = new Vec3();
    const s = new Vec3();
    original.decompose(p, r, s);
    expect(r.y).toBeCloseTo(Math.PI / 2, 5);
    expectMatrixClose(new Mat4().compose(p, r, s), original);
  });
});
