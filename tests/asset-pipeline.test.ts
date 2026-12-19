import { describe, expect, it } from 'vitest';
import {
  BUSH_DEFAULT_PARAMS,
  BUSH_PARAM_SPECS,
  COMPONENT_ASSET_MANIFEST_FORMAT,
  COMPONENT_ASSET_MANIFEST_VERSION,
  ComponentLibrary,
  GRASS_DEFAULT_PARAMS,
  GRASS_PARAM_SPECS,
  IMPORTED_COMPONENT_PARAM_SPECS,
  IMPORTED_DEFAULT_COLOR,
  IMPORTED_DEFAULT_LEAF_COLOR,
  NaniteModelStreamDecoder,
  ROCK_DEFAULT_PARAMS,
  ROCK_PARAM_SPECS,
  bakeComponentAssets,
  buildBushComponent,
  buildCoarseDagFromNanite,
  buildGrassComponent,
  buildImportedComponent,
  buildImportedModel,
  buildRockComponent,
  bushComponent,
  clearBushGeometryCache,
  clearGrassGeometryCache,
  clearRockGeometryCache,
  convertGltfToMesh,
  createImportedComponentTemplate,
  decodeNaniteModel,
  encodeNaniteModel,
  fnv1aHex,
  grassComponent,
  gzipBytes,
  gunzipBytes,
  loadPrebakedTemplates,
  parseObjMesh,
  readNaniteModelStream,
  resolveBushParams,
  resolveGrassParams,
  resolveRockParams,
  rockComponent,
  serializeComponentAssetManifest,
  type ComponentAssetManifest,
  type ComponentTemplate,
  type ParamSpec,
} from '../src/index';

// ---- shared helpers -------------------------------------------------------

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function base64Of(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function alphaCounts(texture: Uint8Array): { transparent: number; opaque: number } {
  let transparent = 0;
  let opaque = 0;
  for (let i = 3; i < texture.length; i += 4) {
    if (texture[i] === 0) transparent++;
    else if (texture[i] > 128) opaque++;
  }
  return { transparent, opaque };
}

function expectTemplateDefaults(specs: readonly ParamSpec[], defaults: Record<string, unknown>): void {
  expect(specs.length).toBeGreaterThan(0);
  expect(Object.keys(defaults).sort()).toEqual(specs.map((spec) => spec.key).sort());
  for (const spec of specs) {
    expect(defaults[spec.key]).toEqual(spec.default);
    if (spec.kind === 'number' || spec.kind === 'integer') {
      expect(spec.min).toBeLessThanOrEqual(spec.max);
      expect(spec.default).toBeGreaterThanOrEqual(spec.min);
      expect(spec.default).toBeLessThanOrEqual(spec.max);
    }
  }
}

interface TriangleBin {
  bin: Uint8Array;
  doc: Record<string, unknown>;
}

/** Triangle (positions + uint16 indices) layout inside a single buffer. */
function triangleBin(extra?: {
  normals?: Float32Array;
  material?: Record<string, unknown>;
  leafMode?: boolean;
  node?: Record<string, unknown>;
}): TriangleBin {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const indices = new Uint16Array([0, 1, 2]);
  const parts: Uint8Array[] = [
    new Uint8Array(positions.buffer, positions.byteOffset, positions.byteLength),
  ];
  const bufferViews: Record<string, unknown>[] = [
    { buffer: 0, byteOffset: 0, byteLength: positions.byteLength, target: 34962 },
  ];
  const accessors: Record<string, unknown>[] = [
    { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
  ];
  let offset = positions.byteLength;
  const attributes: Record<string, number> = { POSITION: 0 };
  if (extra?.normals) {
    const normalBytes = new Uint8Array(extra.normals.buffer, extra.normals.byteOffset, extra.normals.byteLength);
    parts.push(normalBytes);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: normalBytes.byteLength, target: 34962 });
    accessors.push({ bufferView: bufferViews.length - 1, componentType: 5126, count: 3, type: 'VEC3' });
    attributes.NORMAL = accessors.length - 1;
    offset += normalBytes.byteLength;
  }
  const indexBytes = new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength);
  parts.push(indexBytes);
  bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: indexBytes.byteLength, target: 34963 });
  accessors.push({ bufferView: bufferViews.length - 1, componentType: 5123, count: 3, type: 'SCALAR' });
  const indexAccessor = accessors.length - 1;

  const primitive: Record<string, unknown> = {
    attributes,
    indices: indexAccessor,
    ...(extra?.material !== undefined ? { material: 0 } : {}),
  };
  const doc: Record<string, unknown> = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: offset + indexBytes.byteLength }],
    bufferViews,
    accessors,
    meshes: [{ name: 'tri', primitives: [primitive] }],
    nodes: [extra?.node ?? { name: 'root', mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
    ...(extra?.material !== undefined ? { materials: [extra.material] } : {}),
  };
  return { bin: concatBytes(parts), doc };
}

function makeGlb(doc: unknown, bin: Uint8Array): Uint8Array {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(doc));
  const jsonPad = (4 - (jsonBytes.byteLength % 4)) % 4;
  const jsonLen = jsonBytes.byteLength + jsonPad;
  const binPad = (4 - (bin.byteLength % 4)) % 4;
  const binLen = bin.byteLength + binPad;
  const total = 12 + 8 + jsonLen + 8 + binLen;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  for (let i = 0; i < jsonPad; i++) out[20 + jsonBytes.byteLength + i] = 0x20;
  const binStart = 20 + jsonLen;
  dv.setUint32(binStart, binLen, true);
  dv.setUint32(binStart + 4, 0x004e4942, true);
  out.set(bin, binStart + 8);
  return out;
}

/** glTF doc with a 4-vertex MASK quad leaf primitive plus a solid triangle. */
function leafyGltfDoc(): { doc: Record<string, unknown>; bin: Uint8Array } {
  const quadPos = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
  const quadIdx = new Uint16Array([0, 1, 2, 0, 2, 3]);
  const triPos = new Float32Array([2, 0, 0, 3, 0, 0, 2, 1, 0]);
  const triIdx = new Uint16Array([0, 1, 2]);
  const parts: Uint8Array[] = [
    new Uint8Array(quadPos.buffer),
    new Uint8Array(quadIdx.buffer),
    new Uint8Array(triPos.buffer),
    new Uint8Array(triIdx.buffer),
  ];
  const bin = concatBytes(parts);
  const quadPosLen = quadPos.byteLength;
  const quadIdxLen = quadIdx.byteLength;
  const triPosLen = triPos.byteLength;
  const doc: Record<string, unknown> = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: quadPosLen, target: 34962 },
      { buffer: 0, byteOffset: quadPosLen, byteLength: quadIdxLen, target: 34963 },
      { buffer: 0, byteOffset: quadPosLen + quadIdxLen, byteLength: triPosLen, target: 34962 },
      {
        buffer: 0,
        byteOffset: quadPosLen + quadIdxLen + triPosLen,
        byteLength: triIdx.byteLength,
        target: 34963,
      },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' },
      { bufferView: 2, componentType: 5126, count: 3, type: 'VEC3', min: [2, 0, 0], max: [3, 1, 0] },
      { bufferView: 3, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
    materials: [{ alphaMode: 'MASK', alphaCutoff: 0.5 }, { alphaMode: 'OPAQUE' }],
    meshes: [
      {
        name: 'leafy',
        primitives: [
          { attributes: { POSITION: 0 }, indices: 1, material: 0 },
          { attributes: { POSITION: 2 }, indices: 3, material: 1 },
        ],
      },
    ],
    nodes: [{ name: 'leaf-node', mesh: 0, translation: [1, 0, 0] }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
  return { doc, bin };
}

// ---- gzip -----------------------------------------------------------------

describe('gzipBytes / gunzipBytes', () => {
  it('round-trips text, binary and empty payloads', async () => {
    const text = new TextEncoder().encode('wgsl-engine asset pipeline '.repeat(120));
    const gz = await gzipBytes(text);
    expect(gz[0]).toBe(0x1f);
    expect(gz[1]).toBe(0x8b);
    expect(gz.byteLength).toBeLessThan(text.byteLength);
    expect(await gunzipBytes(gz)).toEqual(text);

    const binary = new Uint8Array(1024);
    for (let i = 0; i < binary.length; i++) binary[i] = (i * 37 + 11) & 0xff;
    expect(await gunzipBytes(await gzipBytes(binary))).toEqual(binary);

    expect(await gunzipBytes(await gzipBytes(new Uint8Array(0)))).toEqual(new Uint8Array(0));
  });

  it('rejects invalid gzip data', async () => {
    await expect(gunzipBytes(new Uint8Array([1, 2, 3, 4, 5, 6]))).rejects.toThrow();
  });
});

// ---- OBJ ------------------------------------------------------------------

describe('parseObjMesh', () => {
  const quadObj = [
    'o quad-panel',
    'g panel',
    'v 0 0 0',
    'v 2 0 0',
    'v 2 1 0',
    'v 0 1 0',
    'vt 0 0',
    'vt 1 0',
    'vt 1 1',
    'vt 0 1',
    'vn 0 0 1',
    'f 1/1/1 2/2/1 3/3/1 4/4/1',
  ].join('\n');

  it('triangulates polygons and preserves names, UVs and normals', () => {
    const mesh = parseObjMesh(quadObj);
    expect(mesh.name).toBe('quad-panel');
    expect(mesh.stats.barkTris).toBe(2);
    expect(mesh.stats.barkVertices).toBe(4);
    expect(mesh.stats.leafTris).toBe(0);
    expect(mesh.leaves).toBeNull();
    expect(mesh.bounds.min).toEqual([0, 0, 0]);
    expect(mesh.bounds.max).toEqual([2, 1, 0]);
    expect(Array.from(mesh.bark.idx)).toEqual([0, 1, 2, 0, 2, 3]);
    expect(Array.from(mesh.bark.uv.slice(0, 4))).toEqual([0, 0, 1, 0]);
    expect(mesh.bark.nrm[2]).toBeCloseTo(1, 6);
  });

  it('supports negative indices, v//vn, v/vt and bytes input', () => {
    const obj = [
      'v 0 0 0',
      'v 1 0 0',
      'v 1 0 1',
      'v 0 0 1',
      'vt 0.25 0.75',
      'vn 0 1 0',
      'f -4//1 -3//1 -2//1 -1//1',
      'v 3 0 0',
      'v 4 0 0',
      'v 3 0 1',
      'f 5/1 6/1 7/1',
    ].join('\n');
    const mesh = parseObjMesh(new TextEncoder().encode(obj), { name: 'override' });
    expect(mesh.name).toBe('override');
    expect(mesh.stats.barkTris).toBe(3);
    const face = parseObjMesh(['o gname', 'v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'vn 0 0 1', 'f 1//1 2//1 3//1'].join('\n'));
    expect(face.name).toBe('gname');
    expect(face.bark.nrm[2]).toBeCloseTo(1, 6);
  });

  it('computes smooth normals when missing and defaults UVs to zero', () => {
    const mesh = parseObjMesh(['v 0 0 0', 'v 1 0 0', 'v 1 0 1', 'v 0 0 1', 'f 1 2 3 4'].join('\n'));
    expect(mesh.stats.barkTris).toBe(2);
    const nrm = mesh.bark.nrm;
    for (let i = 0; i < 4; i++) {
      const x = nrm[i * 3];
      const y = nrm[i * 3 + 1];
      const z = nrm[i * 3 + 2];
      expect(Math.hypot(x, y, z)).toBeCloseTo(1, 5);
      expect(Math.abs(x)).toBeLessThan(1e-5);
      expect(Math.abs(z)).toBeLessThan(1e-5);
      expect(Math.abs(Math.abs(y) - 1)).toBeLessThan(1e-5);
    }
    expect(Array.from(mesh.bark.uv)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('rejects malformed OBJ sources with engine errors', () => {
    expect(() => parseObjMesh('v 0 0 0\nv 1 0 0\nv 0 1 0')).toThrow(/contains no faces/);
    expect(() => parseObjMesh('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 0')).toThrow(/index 0 is not valid/);
    expect(() => parseObjMesh('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 4')).toThrow(/out of range/);
    expect(() => parseObjMesh('v 0 0\nf 1 1 1')).toThrow(/needs 3 coordinates/);
    expect(() => parseObjMesh('v 0 0 abc\nv 1 0 0\nv 0 1 0\nf 1 2 3')).toThrow(/invalid vertex z/);
    expect(() => parseObjMesh('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2')).toThrow(/face needs at least 3 vertices/);
    expect(() => parseObjMesh('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1/1/1/1 2 3')).toThrow(/malformed face vertex/);
  });
});

// ---- glTF / GLB -----------------------------------------------------------

describe('convertGltfToMesh', () => {
  it('converts a data-URI glTF triangle with node transforms and sRGB color hint', () => {
    const { bin, doc } = triangleBin({ material: { pbrMetallicRoughness: { baseColorFactor: [1, 0.5, 0.25, 1] } } });
    doc.buffers = [{ byteLength: bin.byteLength, uri: `data:application/octet-stream;base64,${base64Of(bin)}` }];
    const mesh = convertGltfToMesh(JSON.stringify(doc));
    expect(mesh.stats.barkTris).toBe(1);
    expect(mesh.stats.barkVertices).toBe(3);
    expect(mesh.stats.leafTris).toBe(0);
    expect(mesh.name).toBe('tri');
    expect(mesh.color).toBe('#ffbc89');
    expect(mesh.bounds.min).toEqual([0, 0, 0]);
    expect(mesh.bounds.max).toEqual([1, 1, 0]);
    expect(Math.hypot(mesh.bark.nrm[0], mesh.bark.nrm[1], mesh.bark.nrm[2])).toBeCloseTo(1, 5);
  });

  it('bakes node hierarchy TRS, inverse-transpose normals and matrix transforms', () => {
    const normals = new Float32Array([1, 1, 0, 1, 1, 0, 1, 1, 0]);
    const { bin, doc } = triangleBin({ normals });
    const parents = [
      { translation: [10, 0, 0], scale: [2, 1, 1], children: [1] },
      { name: 'child', mesh: 0 },
    ];
    const withParents = { ...doc, nodes: parents, scenes: [{ nodes: [0] }] };
    const scaled = convertGltfToMesh(JSON.stringify(withParents), { buffers: [bin] });
    expect(scaled.bounds.min[0]).toBeCloseTo(10, 5);
    expect(scaled.bounds.max[0]).toBeCloseTo(12, 5);
    const len = Math.hypot(scaled.bark.nrm[0], scaled.bark.nrm[1], scaled.bark.nrm[2]);
    expect(scaled.bark.nrm[0] / len).toBeCloseTo(1 / Math.sqrt(5), 4);
    expect(scaled.bark.nrm[1] / len).toBeCloseTo(2 / Math.sqrt(5), 4);

    const matrixDoc = {
      ...doc,
      nodes: [{ mesh: 0, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 5, 0, 1] }],
    };
    const moved = convertGltfToMesh(JSON.stringify(matrixDoc), { buffers: [bin] });
    expect(moved.bounds.min[1]).toBeCloseTo(5, 5);
    expect(moved.bounds.max[1]).toBeCloseTo(6, 5);
  });

  it('flips triangle winding for negative-determinant transforms', () => {
    const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const { bin, doc } = triangleBin({ normals, node: { mesh: 0, scale: [-1, 1, 1] } });
    const mesh = convertGltfToMesh(JSON.stringify(doc), { buffers: [bin] });
    const idx = mesh.bark.idx;
    const pos = mesh.bark.pos;
    const ax = pos[idx[0] * 3];
    const ay = pos[idx[0] * 3 + 1];
    const az = pos[idx[0] * 3 + 2];
    const e1 = [pos[idx[1] * 3] - ax, pos[idx[1] * 3 + 1] - ay, pos[idx[1] * 3 + 2] - az];
    const e2 = [pos[idx[2] * 3] - ax, pos[idx[2] * 3 + 1] - ay, pos[idx[2] * 3 + 2] - az];
    const geoN = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const dot = geoN[0] * mesh.bark.nrm[0] + geoN[1] * mesh.bark.nrm[1] + geoN[2] * mesh.bark.nrm[2];
    expect(dot).toBeGreaterThan(0);
    expect(mesh.bark.pos[0]).toBeCloseTo(0, 6);
    expect(mesh.bounds.min[0]).toBeCloseTo(-1, 5);
  });

  it('turns MASK/BLEND primitives into leaf cards and keeps opaque primitives as bark', () => {
    const { doc, bin } = leafyGltfDoc();
    const leafy = convertGltfToMesh(JSON.stringify(doc), { buffers: [bin] });
    expect(leafy.stats.leafTris).toBe(2);
    expect(leafy.stats.leafVertices).toBe(4);
    expect(leafy.leaves?.vpl).toBe(4);
    expect(leafy.stats.barkTris).toBe(1);
    expect(leafy.bounds.min).toEqual([1, 0, 0]);
    expect(leafy.bounds.max).toEqual([4, 1, 0]);
    // default card UVs are assigned when TEXCOORD_0 is absent
    expect(Array.from(leafy.leaves!.uv.slice(0, 4))).toEqual([0, 0, 0, 1]);

    const solid = convertGltfToMesh(JSON.stringify(doc), { buffers: [bin], leafAlphaMode: false });
    expect(solid.stats.leafTris).toBe(0);
    expect(solid.leaves).toBeNull();
    expect(solid.stats.barkTris).toBe(3);

    const blendedDoc = {
      ...doc,
      materials: [{ alphaMode: 'BLEND' }, { alphaMode: 'OPAQUE' }],
    };
    const blended = convertGltfToMesh(JSON.stringify(blendedDoc), { buffers: [bin] });
    expect(blended.stats.leafTris).toBe(2);
  });

  it('converts non-indexed and .glb sources', () => {
    const positions = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]);
    const bin = new Uint8Array(positions.buffer);
    const doc = {
      asset: { version: '2.0' },
      buffers: [{ byteLength: bin.byteLength }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.byteLength, target: 34962 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [2, 2, 0] }],
      meshes: [{ name: 'glb-tri', primitives: [{ attributes: { POSITION: 0 } }] }],
      nodes: [{ mesh: 0 }],
      scenes: [{ nodes: [0] }],
    };
    const glb = makeGlb(doc, bin);
    const mesh = convertGltfToMesh(glb);
    expect(mesh.name).toBe('glb-tri');
    expect(mesh.stats.barkTris).toBe(1);
    expect(mesh.bounds.max[0]).toBeCloseTo(2, 5);
    expect(mesh.bounds.max[1]).toBeCloseTo(2, 5);
  });

  it('resolves external buffers through options.resolveBuffer', () => {
    const { bin, doc } = triangleBin();
    doc.buffers = [{ byteLength: bin.byteLength, uri: 'mesh.bin' }];
    const mesh = convertGltfToMesh(JSON.stringify(doc), {
      resolveBuffer: (uri) => (uri === 'mesh.bin' ? bin : undefined),
    });
    expect(mesh.stats.barkTris).toBe(1);
  });

  it('rejects unsupported or malformed glTF documents', () => {
    const { bin, doc } = triangleBin();
    const withData = (patch: Record<string, unknown>): string => {
      const next = {
        ...doc,
        buffers: [{ byteLength: bin.byteLength, uri: `data:application/octet-stream;base64,${base64Of(bin)}` }],
        ...patch,
      };
      return JSON.stringify(next);
    };
    expect(() => convertGltfToMesh('{not json')).toThrow(/Invalid glTF JSON/);
    expect(() => convertGltfToMesh(withData({ asset: { version: '1.0' } }))).toThrow(/Unsupported glTF version/);
    expect(() =>
      convertGltfToMesh(withData({ buffers: [{ byteLength: bin.byteLength, uri: 'missing.bin' }] })),
    ).toThrow(/buffer 0 \("missing\.bin"\) is missing/);
    expect(() =>
      convertGltfToMesh(withData({ meshes: [{ name: 'm', primitives: [{ mode: 1, attributes: { POSITION: 0 } }] }] })),
    ).toThrow(/Unsupported glTF primitive mode 1/);
    expect(() =>
      convertGltfToMesh(withData({ meshes: [{ name: 'm', primitives: [{ attributes: {} }] }] })),
    ).toThrow(/missing the POSITION attribute/);
    expect(() =>
      convertGltfToMesh(
        withData({
          meshes: [{ name: 'm', primitives: [{ attributes: { POSITION: 0 }, material: 5 }] }],
        }),
      ),
    ).toThrow(/material 5 is missing/);
    expect(() => convertGltfToMesh(withData({ scenes: [{ nodes: [4] }] }))).toThrow(/node 4 is missing/);
    expect(() => convertGltfToMesh(withData({ scene: 3 }))).toThrow(/scene 3 is missing/);
    expect(() => convertGltfToMesh(withData({ nodes: [{ children: [1] }, { children: [0] }] }))).toThrow(
      /cycle/,
    );
    expect(() =>
      convertGltfToMesh(withData({ nodes: [{ children: [1, 1] }, { mesh: 0 }], scenes: [{ nodes: [0] }] })),
    ).toThrow(/referenced more than once/);
    // malformed MASK card indices (not a triangle pair)
    const leafDoc = {
      asset: { version: '2.0' },
      buffers: [{ byteLength: 54 }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 48, target: 34962 },
        { buffer: 0, byteOffset: 48, byteLength: 6, target: 34963 },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' },
        { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
      ],
      materials: [{ alphaMode: 'MASK' }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
      nodes: [{ mesh: 0 }],
      scenes: [{ nodes: [0] }],
    };
    const leafBin = new Uint8Array(54);
    leafBin.set(new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]).buffer), 0);
    leafBin.set(new Uint16Array([0, 1, 2]), 48);
    expect(() =>
      convertGltfToMesh(JSON.stringify(leafDoc), { buffers: [leafBin] }),
    ).toThrow(/must contain triangle pairs/);
    // only leaf primitives and no bark
    const leafOnly = leafyGltfDoc();
    const leafOnlyDoc = {
      ...leafOnly.doc,
      meshes: [{ name: 'leafy', primitives: [(leafOnly.doc.meshes as { primitives: unknown[] }[])[0].primitives[0]] }],
      nodes: [{ mesh: 0 }],
    };
    expect(() => convertGltfToMesh(JSON.stringify(leafOnlyDoc), { buffers: [leafOnly.bin] })).toThrow(
      /no opaque TRIANGLES primitives/,
    );
  });
});

// ---- imported component template ------------------------------------------

describe('imported component template', () => {
  const quadObj = [
    'o import-quad',
    'v 0 0 0',
    'v 1 0 0',
    'v 1 1 0',
    'v 0 1 0',
    'vt 0 0',
    'vt 1 0',
    'vt 1 1',
    'vt 0 1',
    'f 1/1 2/2 3/3 4/4',
  ].join('\n');

  it('exposes color parameters and reuses geometry across color variants', () => {
    const mesh = parseObjMesh(quadObj);
    const template = createImportedComponentTemplate({ id: 'import-quad', source: mesh });
    expect(template.id).toBe('import-quad');
    expect(template.name).toBe('import-quad');
    expect(template.category).toBe('导入');
    expect(template.version).toBe(1);
    expect(template.params.map((spec) => spec.key)).toEqual(['color', 'leafColor']);
    expect(IMPORTED_COMPONENT_PARAM_SPECS.map((spec) => spec.key)).toEqual(['color', 'leafColor']);
    expect(template.defaults).toEqual({ color: IMPORTED_DEFAULT_COLOR, leafColor: IMPORTED_DEFAULT_LEAF_COLOR });

    const a = template.build(template.defaults);
    const b = template.build({ ...template.defaults, color: '#ff0000' });
    const c = template.build({ ...template.defaults, color: '#ff0000' }, { textureSize: 32 });
    expect(a.textureSize).toBe(64);
    expect(a.barkTexture.byteLength).toBe(64 * 64 * 4);
    expect(a.leafTexture.byteLength).toBe(64 * 64 * 4);
    expect(a.stats.barkTris).toBe(2);
    expect(a.stats.leafTris).toBe(0);
    expect(a.stats.barkClusters).toBeGreaterThan(0);
    expect(a.height).toBeCloseTo(1, 5);
    expect(a.bounds.max).toEqual([1, 1, 0]);
    expect(a.dag).toBe(b.dag);
    expect(a.barkTexture).not.toEqual(b.barkTexture);
    expect(a.stats).toEqual(b.stats);
    expect(c.textureSize).toBe(32);
    expect(c.barkTexture.byteLength).toBe(32 * 32 * 4);
  });

  it('bakes imported meshes into .wgnm models with coarse copies', () => {
    const mesh = parseObjMesh(quadObj);
    const model = buildImportedModel(mesh, { color: '#336699' }, { name: 'quad-model', textureSize: 32 });
    expect(model.modelBytes).toBe(model.bytes.byteLength);
    expect(model.result.textureSize).toBe(32);
    expect(model.coarseTris).toBeGreaterThan(0);
    expect(model.coarseClusters).toBeGreaterThan(0);
    const decoded = decodeNaniteModel(model.bytes);
    expect(decoded.header.name).toBe('quad-model');
    expect(decoded.full.stats.barkTris).toBe(model.result.dag.stats.barkTris);
    expect(decoded.coarse.stats.barkTris).toBe(model.coarseTris);
    expect(decoded.full.stats.leafTris).toBe(0);
    const direct = buildImportedComponent(mesh, { color: '#000000' });
    expect(direct.textureSize).toBe(64);
    expect(Array.from(direct.barkTexture.slice(0, 3))).toEqual([0, 0, 0]);
  });

  it('creates leaf textures and DAG leaves for glTF alpha primitives', () => {
    const { doc, bin } = leafyGltfDoc();
    const leafy = convertGltfToMesh(JSON.stringify(doc), { buffers: [bin] });
    const template = createImportedComponentTemplate({ id: 'leafy-import', source: leafy });
    const result = template.build(template.defaults, { textureSize: 32 });
    expect(result.stats.leafTris).toBe(2);
    expect(result.stats.barkTris).toBe(1);
    expect(result.stats.leafClusters).toBeGreaterThan(0);
    const counts = alphaCounts(result.leafTexture);
    expect(counts.transparent).toBeGreaterThan(0);
    expect(counts.opaque).toBeGreaterThan(0);
  });

  it('validates template options and colors', () => {
    const mesh = parseObjMesh(quadObj);
    expect(() => createImportedComponentTemplate({ id: '  ', source: mesh })).toThrow(/non-empty string id/);
    expect(() => createImportedComponentTemplate({ id: 'bad-color', source: mesh, color: 'red' })).toThrow(
      /not a valid hex color/,
    );
    expect(() =>
      createImportedComponentTemplate({ id: 'bad-leaf', source: mesh, leafColor: '#12' }),
    ).toThrow(/leafColor/);
    expect(() => buildImportedComponent(mesh, undefined, { leafColor: 'nope' })).toThrow(/leafColor/);
    expect(() => buildImportedComponent(mesh, undefined, { color: 'nope' })).toThrow(/not a valid hex color/);
  });
});

// ---- built-in rock / bush / grass templates -------------------------------

describe('rock / bush / grass templates', () => {
  it('declares valid parameter schemas and clamps overrides', () => {
    expectTemplateDefaults(ROCK_PARAM_SPECS, ROCK_DEFAULT_PARAMS as unknown as Record<string, unknown>);
    expectTemplateDefaults(BUSH_PARAM_SPECS, BUSH_DEFAULT_PARAMS as unknown as Record<string, unknown>);
    expectTemplateDefaults(GRASS_PARAM_SPECS, GRASS_DEFAULT_PARAMS as unknown as Record<string, unknown>);
    expect(rockComponent.id).toBe('rock');
    expect(bushComponent.id).toBe('bush');
    expect(grassComponent.id).toBe('grass');

    expect(resolveRockParams()).toEqual(ROCK_DEFAULT_PARAMS);
    expect(resolveRockParams({ width: 99, height: -1, detail: 20, roughness: -5, flatten: 3 })).toMatchObject({
      width: 3,
      height: 0.3,
      detail: 4,
      roughness: 0,
      flatten: 1,
    });
    expect(resolveBushParams()).toEqual(BUSH_DEFAULT_PARAMS);
    expect(resolveBushParams({ stems: 0, height: 99, spread: 0, leafCount: 999, leafSize: 0 })).toMatchObject({
      stems: 3,
      height: 3,
      spread: 0.3,
      leafCount: 160,
      leafSize: 0.1,
    });
    expect(resolveGrassParams()).toEqual(GRASS_DEFAULT_PARAMS);
    expect(resolveGrassParams({ blades: 1, height: 99, spread: 0.01, width: 9, bend: -1 })).toMatchObject({
      blades: 8,
      height: 1.6,
      spread: 0.1,
      width: 0.16,
      bend: 0,
    });
  });

  it('builds a rock: deterministic bark-only DAG, cache reuse and color re-tint', () => {
    clearRockGeometryCache();
    const small = { detail: 1, width: 0.8, height: 0.7, roughness: 0.25, flatten: 0.4, seed: 5 };
    const red = buildRockComponent({ ...small, color: '#ff3300' }, { textureSize: 32 });
    const green = buildRockComponent({ ...small, color: '#00ff33' }, { textureSize: 32 });
    expect(red.dag).toBe(green.dag);
    expect(red.barkTexture).not.toEqual(green.barkTexture);
    expect(red.textureSize).toBe(32);
    expect(red.stats.barkTris).toBeGreaterThan(0);
    expect(red.stats.leafTris).toBe(0);
    expect(red.stats.leafClusters).toBe(0);
    expect(red.leafTexture.every((v) => v === 0)).toBe(true);
    expect(red.height).toBeCloseTo(red.bounds.max[1], 5);
    expect(red.bounds.min[1]).toBeGreaterThanOrEqual(-1e-4);

    clearRockGeometryCache();
    const rebuilt = buildRockComponent(small, { textureSize: 32 });
    expect(rebuilt.stats).toEqual(red.stats);
    expect(rebuilt.bounds).toEqual(red.bounds);
    const viaTemplate = rockComponent.build(resolveRockParams(small), { textureSize: 32 });
    expect(viaTemplate.stats).toEqual(red.stats);
  });

  it('builds a bush with tinted leaf mask textures', () => {
    clearBushGeometryCache();
    const small = { seed: 4, stems: 3, height: 1.1, spread: 0.5, leafCount: 16, leafSize: 0.2 };
    const a = buildBushComponent({ ...small, leafColor: '#ff0000' }, { textureSize: 32 });
    const b = buildBushComponent({ ...small, leafColor: '#0033ff' }, { textureSize: 32 });
    expect(a.dag).toBe(b.dag);
    expect(a.leafTexture).not.toEqual(b.leafTexture);
    expect(a.stats.barkTris).toBeGreaterThan(0);
    expect(a.stats.leafTris).toBeGreaterThan(0);
    expect(a.stats.leafClusters).toBeGreaterThan(0);
    const counts = alphaCounts(a.leafTexture);
    expect(counts.transparent).toBeGreaterThan(0);
    expect(counts.opaque).toBeGreaterThan(0);
    expect(a.height).toBeGreaterThan(0.8);
    expect(a.bounds.max[1]).toBeCloseTo(a.height, 5);
    clearBushGeometryCache();
    const again = buildBushComponent(small, { textureSize: 32 });
    expect(again.stats).toEqual(a.stats);
    expect(again.bounds).toEqual(a.bounds);
    expect(bushComponent.build(resolveBushParams(small), { textureSize: 32 }).stats).toEqual(a.stats);
  });

  it('builds grass with blade-shaped alpha cards and a root dome', () => {
    clearGrassGeometryCache();
    const small = { seed: 9, blades: 8, height: 0.45, spread: 0.15, width: 0.05, bend: 0.3 };
    const a = buildGrassComponent({ ...small, leafColor: '#22aa44' }, { textureSize: 32 });
    const b = buildGrassComponent({ ...small, seed: 10 }, { textureSize: 32 });
    expect(a.dag).not.toBe(b.dag);
    expect(a.stats.barkTris).toBeGreaterThan(0);
    expect(a.stats.leafTris).toBeGreaterThan(0);
    expect(a.stats.leafClusters).toBeGreaterThan(0);
    const counts = alphaCounts(a.leafTexture);
    expect(counts.transparent).toBeGreaterThan(0);
    expect(counts.opaque).toBeGreaterThan(0);
    expect(a.bounds.max[1]).toBeGreaterThan(0.27);
    expect(a.bounds.max[1]).toBeLessThanOrEqual(0.45 + 1e-4);
    expect(a.bounds.min[1]).toBeGreaterThanOrEqual(-1e-4);
    if (a.stats.leafTris !== 8 * 2) {
      // each blade is a two-triangle card; some tiny blades may be dropped by the DAG builder
      expect(a.stats.leafTris).toBeLessThanOrEqual(8 * 2);
    }
    expect(grassComponent.build(resolveGrassParams(small), { textureSize: 32 }).stats).toEqual(a.stats);
  });

  it('registers in the component library and builds a multi-type Nanite scene', () => {
    const library = new ComponentLibrary({ maxCacheEntries: 16, textureSize: 32 });
    library.register(rockComponent).register(bushComponent).register(grassComponent);
    const instances = [
      library.createInstance('rock', { position: [0, 0, 0] }),
      library.createInstance('bush', { position: [2, 0, 0], params: { stems: 3, leafCount: 16 } }),
      library.createInstance('grass', { position: [-2, 0, 0], params: { blades: 8, height: 0.4 } }),
    ];
    const scene = library.buildNaniteScene(instances, { textureSize: 32, errorThreshold: 2 });
    expect(scene.variants.length).toBe(3);
    expect(scene.types.length).toBe(3);
    expect(scene.instanceVariant).toEqual([0, 1, 2]);
    expect(scene.rendererOptions).toBeNull();
    expect(scene.variants.map((variant) => variant.templateId)).toEqual(['rock', 'bush', 'grass']);
    expect(scene.variants[0].key.startsWith('rock@1#')).toBe(true);
    expect(scene.variants[0].key.endsWith('@32')).toBe(true);
    expect(scene.barkLayers[1].byteLength).toBe(32 * 32 * 4);
    expect(library.stats.builds).toBe(3);
    expect(library.variantKey('rock', undefined, { textureSize: 32 })).toBe(scene.variants[0].key);
  });
});

// ---- asset pack bake / load ------------------------------------------------

describe('asset pack baking and prebaked templates', () => {
  const rockParams = { detail: 2, width: 0.9, height: 0.7, roughness: 0.25, flatten: 0.4, seed: 3 };
  const rockColorParams = { ...rockParams, color: '#ff8866' };
  const grassParams = { blades: 8, height: 0.4, spread: 0.15, width: 0.05, bend: 0.3, seed: 7 };

  async function bakeRaw(): Promise<Awaited<ReturnType<typeof bakeComponentAssets>>> {
    return bakeComponentAssets(
      [
        { template: rockComponent, params: rockParams },
        { template: rockComponent, params: rockColorParams },
        { template: grassComponent, params: grassParams, label: '草 · 小' },
      ],
      {
        textureSize: 32,
        thumbnailSize: 24,
        compress: false,
        prefix: 'pack',
        generator: 'test-pipeline',
        generatedAt: '2026-01-02T03:04:05.000Z',
      },
    );
  }

  it('bakes .wgnm models, textures, PNG thumbnails and hashes into a manifest', async () => {
    const baked = await bakeRaw();
    const { manifest, files } = baked;
    expect(manifest.format).toBe(COMPONENT_ASSET_MANIFEST_FORMAT);
    expect(manifest.version).toBe(COMPONENT_ASSET_MANIFEST_VERSION);
    expect(manifest.generator).toBe('test-pipeline');
    expect(manifest.generatedAt).toBe('2026-01-02T03:04:05.000Z');
    expect(manifest.compression).toBe('none');
    expect(manifest.templates.map((entry) => entry.id)).toEqual(['rock', 'grass']);
    expect(manifest.templates[0].version).toBe(1);
    expect(manifest.templates[0].params.map((spec) => spec.key)).toEqual(
      ROCK_PARAM_SPECS.map((spec) => spec.key),
    );
    expect(manifest.templates[0].defaults).toEqual(ROCK_DEFAULT_PARAMS);
    expect(manifest.variants.length).toBe(3);
    expect(Object.keys(files).length).toBe(12);

    for (const variant of manifest.variants) {
      expect(variant.key).toBe(`${variant.templateId}@1#${variant.paramsHash}@32`);
      expect(variant.compression).toBe('none');
      expect(variant.modelFile).toBe(`pack/${variant.templateId}-${variant.paramsHash}-32.wgnm`);
      expect(variant.modelFile in files).toBe(true);
      expect(variant.modelStoredBytes).toBe(variant.modelBytes);
      expect(variant.barkBytes).toBe(32 * 32 * 4);
      expect(variant.leafBytes).toBe(32 * 32 * 4);
      expect(variant.modelHash).toBe(fnv1aHex(files[variant.modelFile]));
      expect(variant.barkHash).toBe(fnv1aHex(files[variant.barkFile]));
      expect(variant.leafHash).toBe(fnv1aHex(files[variant.leafFile]));
      expect(variant.thumbnailHash).toBe(fnv1aHex(files[variant.thumbnailFile]));
      expect(variant.thumbnailSize).toBe(24);
      const png = files[variant.thumbnailFile];
      expect(Array.from(png.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
      const model = decodeNaniteModel(files[variant.modelFile]);
      const expectedName =
        variant.label ?? (variant.templateId === 'rock' ? rockComponent.name : grassComponent.name);
      expect(model.header.name).toBe(expectedName);
      expect(model.full.stats.barkTris).toBe(variant.stats.barkTris);
      expect(model.full.stats.leafTris).toBe(variant.stats.leafTris);
      expect(model.coarse.stats.barkClusters).toBeGreaterThan(0);
    }
    // color-only variants share identical geometry bytes
    const [defaultRock, warmRock] = manifest.variants;
    expect(defaultRock.paramsHash).not.toBe(warmRock.paramsHash);
    expect(defaultRock.modelHash).toBe(warmRock.modelHash);
    expect(defaultRock.barkHash).not.toBe(warmRock.barkHash);
    // manifestFile is serialized UTF-8 JSON matching the manifest
    expect(JSON.parse(new TextDecoder().decode(baked.manifestFile))).toEqual(manifest);
    expect(baked.manifestFile).toEqual(serializeComponentAssetManifest(manifest));
    expect(fnv1aHex(new TextEncoder().encode('hello'))).toBe('4f9f2cab');
  });

  it('loads prebaked templates that hit verified variants and reject unknown parameters', async () => {
    const baked = await bakeRaw();
    const templates = await loadPrebakedTemplates(baked.manifest, (path) => baked.files[path]);
    expect(templates.map((template) => template.id)).toEqual(['rock', 'grass']);
    const rockTemplate = templates[0];
    expect(rockTemplate.name).toBe(rockComponent.name);
    expect(rockTemplate.params.map((spec) => spec.key)).toEqual(ROCK_PARAM_SPECS.map((spec) => spec.key));
    expect(rockTemplate.defaults).toEqual(ROCK_DEFAULT_PARAMS as unknown as Record<string, unknown>);

    const variant = baked.manifest.variants[0];
    const first = rockTemplate.build({ ...variant.params }, { textureSize: 32 });
    expect(first.dag.stats.barkTris).toBe(variant.stats.barkTris);
    expect(first.dag.stats.leafTris).toBe(variant.stats.leafTris);
    expect(first.height).toBe(variant.height);
    expect(first.textureSize).toBe(32);
    expect(first.barkTexture).toEqual(baked.files[variant.barkFile]);
    expect(first.leafTexture).toEqual(baked.files[variant.leafFile]);
    expect(first.barkTexture).not.toBe(baked.files[variant.barkFile]);

    // returned buffers are fresh copies every build
    first.barkTexture[0] ^= 0xff;
    const second = rockTemplate.build({ ...variant.params }, { textureSize: 32 });
    expect(second.barkTexture).toEqual(baked.files[variant.barkFile]);

    // defaults were not baked for the rock template -> missing variant error
    expect(() => rockTemplate.build({}, { textureSize: 32 })).toThrow(
      /Prebaked component variant rock@1#.+@32 is missing/,
    );
    // a variant outside the manifest also fails
    expect(() =>
      rockTemplate.build({ ...variant.params, seed: Number(variant.params.seed) + 1 }, { textureSize: 32 }),
    ).toThrow(/is missing from the asset manifest/);

    // library integration: buildNaniteScene resolves the prebaked variant
    const library = new ComponentLibrary({ textureSize: 32 });
    for (const template of templates) library.register(template);
    const scene = library.buildNaniteScene(
      [library.createInstance('rock', { params: variant.params as never })],
      { textureSize: 32 },
    );
    expect(scene.variants[0].result.dag.stats.barkTris).toBe(variant.stats.barkTris);
    expect(scene.variants[0].key).toBe(variant.key);
  });

  it('supports async readers and compressed packs', async () => {
    const baked = await bakeComponentAssets(
      [{ template: rockComponent, params: rockParams, label: '岩石 · 压缩' }],
      {
        textureSize: 32,
        thumbnailSize: 24,
        compress: true,
        prefix: 'gz',
        generatedAt: '2026-01-02T03:04:05.000Z',
      },
    );
    const { manifest, files } = baked;
    expect(manifest.compression).toBe('gzip');
    const variant = manifest.variants[0];
    for (const file of [variant.modelFile, variant.barkFile, variant.leafFile, variant.thumbnailFile]) {
      expect(file.endsWith('.gz')).toBe(true);
      expect(file.startsWith('gz/')).toBe(true);
    }
    expect(variant.modelStoredBytes).toBe(files[variant.modelFile].byteLength);
    expect(variant.modelStoredBytes).toBeLessThan(variant.modelBytes);
    expect(files[variant.modelFile][0]).toBe(0x1f);
    expect(files[variant.modelFile][1]).toBe(0x8b);
    expect(FNV_FOR_TEST(variant.modelHash)).toBe(true);

    const templates = await loadPrebakedTemplates(manifest, async (path) => {
      await Promise.resolve();
      const bytes = files[path];
      if (!bytes) throw new Error(`missing ${path}`);
      return bytes;
    });
    const result = templates[0].build({ ...variant.params }, { textureSize: 32 });
    expect(result.dag.stats.barkTris).toBe(variant.stats.barkTris);
    expect(result.barkTexture.byteLength).toBe(32 * 32 * 4);
    const expectedBark = await gunzipBytes(files[variant.barkFile]);
    expect(result.barkTexture).toEqual(expectedBark);
  });

  it('detects corrupted, truncated, mismatched and malformed packs', async () => {
    const baked = await bakeRaw();
    const read = (files: Record<string, Uint8Array>) => (path: string) => {
      const bytes = files[path];
      if (!bytes) throw new Error(`missing ${path}`);
      return bytes;
    };
    const cloneManifest = (): ComponentAssetManifest => JSON.parse(JSON.stringify(baked.manifest));
    const variant = baked.manifest.variants[0];

    await expect(
      loadPrebakedTemplates({ ...cloneManifest(), format: 'other' as never }, read(baked.files)),
    ).rejects.toThrow(/Unsupported component asset manifest format "other"/);
    await expect(loadPrebakedTemplates({ ...cloneManifest(), version: 2 }, read(baked.files))).rejects.toThrow(
      /Unsupported component asset manifest version 2; expected 1/,
    );
    await expect(
      loadPrebakedTemplates({ ...cloneManifest(), templates: null as never }, read(baked.files)),
    ).rejects.toThrow(/templates and variants must be arrays/);
    const duplicate = cloneManifest();
    duplicate.variants.push(JSON.parse(JSON.stringify(variant)));
    await expect(loadPrebakedTemplates(duplicate, read(baked.files))).rejects.toThrow(/more than once/);
    const missingKey = cloneManifest();
    missingKey.variants[0].key = '';
    await expect(loadPrebakedTemplates(missingKey, read(baked.files))).rejects.toThrow(/missing its key/);

    const corruptHash = { ...baked.files, [variant.modelFile]: new Uint8Array(baked.files[variant.modelFile]) };
    corruptHash[variant.modelFile][corruptHash[variant.modelFile].length - 1] ^= 0x55;
    await expect(loadPrebakedTemplates(cloneManifest(), read(corruptHash))).rejects.toThrow(/FNV-1a integrity check/);

    const truncated = { ...baked.files, [variant.barkFile]: baked.files[variant.barkFile].slice(0, 100) };
    await expect(loadPrebakedTemplates(cloneManifest(), read(truncated))).rejects.toThrow(
      /Asset file ".+" has 100 bytes; expected 4096/,
    );

    const wrongSize = cloneManifest();
    wrongSize.variants[0].barkBytes = 10;
    await expect(loadPrebakedTemplates(wrongSize, read(baked.files))).rejects.toThrow(
      /do not match textureSize 32/,
    );

    const missingFile = () => new Uint8Array(0);
    await expect(loadPrebakedTemplates(cloneManifest(), missingFile)).rejects.toThrow(/has 0 bytes; expected/);

    await expect(
      loadPrebakedTemplates(null as never, read(baked.files)),
    ).rejects.toThrow(/Invalid component asset manifest: expected an object/);

    // gzip pack with a garbage compressed payload
    const gz = await bakeComponentAssets([{ template: grassComponent, params: grassParams }], {
      textureSize: 32,
      thumbnailSize: 16,
      compress: true,
    });
    const gzVariant = gz.manifest.variants[0];
    const badGzip = { ...gz.files, [gzVariant.modelFile]: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) };
    await expect(loadPrebakedTemplates(gz.manifest, read(badGzip))).rejects.toThrow(
      /could not be decompressed/,
    );
  });

  it('rejects invalid bake requests', async () => {
    await expect(bakeComponentAssets([])).rejects.toThrow(/at least one bake request/);
    await expect(
      bakeComponentAssets([
        { template: rockComponent, params: rockParams, textureSize: 32 },
        { template: rockComponent, params: rockParams, textureSize: 32 },
      ]),
    ).rejects.toThrow(/duplicate variant/);
    const badTemplate = { ...rockComponent, id: '  ' } as unknown as ComponentTemplate<object>;
    await expect(bakeComponentAssets([{ template: badTemplate }])).rejects.toThrow(/non-empty id/);
    const wrongTexture = {
      ...rockComponent,
      id: 'wrong-texture',
      build: (params: object, options?: { textureSize?: number }) => {
        const result = rockComponent.build(params as never, options);
        return { ...result, barkTexture: result.barkTexture.slice(0, 16) };
      },
    } as unknown as ComponentTemplate<object>;
    await expect(bakeComponentAssets([{ template: wrongTexture, textureSize: 32 }])).rejects.toThrow(
      /do not match textureSize 32/,
    );
  });
});

// helper referenced above to assert hashes stay 8 hex chars
function FNV_FOR_TEST(hash: string): boolean {
  return /^[0-9a-f]{8}$/.test(hash);
}

// ---- .wgnm streaming --------------------------------------------------------

describe('NaniteModelStreamDecoder / readNaniteModelStream', () => {
  const rockResult = buildRockComponent(
    { detail: 1, width: 0.7, height: 0.6, roughness: 0.2, seed: 11 },
    { textureSize: 32 },
  );
  const coarseDag = buildCoarseDagFromNanite(rockResult.dag, undefined, 'rock:coarse');
  const modelBytes = encodeNaniteModel(rockResult.dag, coarseDag, {
    name: 'stream-rock',
    bounds: rockResult.bounds,
  });

  it('fires onHeader -> onCoarse -> onFull byte by byte, coarse before the end', () => {
    const events: string[] = [];
    let dataStart = 0;
    let expected = 0;
    let coarseReceived = 0;
    let fullReceived = 0;
    const decoder: NaniteModelStreamDecoder = new NaniteModelStreamDecoder({
      onHeader: (header, start) => {
        events.push('header');
        dataStart = start;
        expected = start + header.coarse.bytes + header.full.bytes;
      },
      onCoarse: (dag) => {
        events.push('coarse');
        coarseReceived = decoder.receivedBytes;
        expect(dag.stats.barkClusters).toBeGreaterThan(0);
      },
      onFull: (dag) => {
        events.push('full');
        fullReceived = decoder.receivedBytes;
        expect(dag.stats.barkTris).toBe(rockResult.dag.stats.barkTris);
      },
    });
    for (const byte of modelBytes) decoder.push(new Uint8Array([byte]));
    decoder.finish();
    expect(events).toEqual(['header', 'coarse', 'full']);
    expect(expected).toBe(modelBytes.byteLength);
    expect(dataStart).toBeGreaterThan(0);
    expect(coarseReceived).toBeGreaterThan(dataStart);
    expect(coarseReceived).toBeLessThan(modelBytes.byteLength);
    expect(fullReceived).toBe(modelBytes.byteLength);
    expect(decoder.done).toBe(true);
    expect(decoder.expectedBytes).toBe(modelBytes.byteLength);
    expect(decoder.header?.name).toBe('stream-rock');
    expect(decoder.coarse?.stats.barkClusters).toBe(coarseDag.stats.barkClusters);
    expect(decoder.full?.stats).toEqual({ ...rockResult.dag.stats, ms: 0 });
    expect(decoder.receivedBytes).toBe(0);
    decoder.finish();
    expect(() => decoder.push(new Uint8Array([1]))).toThrow(/after completion/);
  });

  it('streams through readNaniteModelStream with async iterables and ReadableStreams', async () => {
    async function* chunked(data: Uint8Array, pattern: readonly number[]): AsyncGenerator<Uint8Array> {
      let offset = 0;
      let i = 0;
      while (offset < data.byteLength) {
        const size = pattern[i++ % pattern.length];
        const end = Math.min(data.byteLength, offset + size);
        yield data.slice(offset, end);
        offset = end;
      }
    }
    const order: string[] = [];
    const decoded = await readNaniteModelStream(chunked(modelBytes, [1, 5, 37, 3, 129]), {
      onHeader: () => order.push('header'),
      onCoarse: () => order.push('coarse'),
      onFull: () => order.push('full'),
    });
    expect(order).toEqual(['header', 'coarse', 'full']);
    expect(decoded.header.name).toBe('stream-rock');
    expect(decoded.full.stats).toEqual({ ...rockResult.dag.stats, ms: 0 });
    expect(decoded.coarse.stats.barkTris).toBe(coarseDag.stats.barkTris);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < modelBytes.byteLength; offset += 53) {
          controller.enqueue(modelBytes.slice(offset, Math.min(modelBytes.byteLength, offset + 53)));
        }
        controller.close();
      },
    });
    const fromStream = await readNaniteModelStream(stream);
    expect(fromStream.header.name).toBe('stream-rock');
    expect(fromStream.full.stats).toEqual({ ...rockResult.dag.stats, ms: 0 });
  });

  it('reports truncated, empty and corrupted streams with engine errors', () => {
    const empty = new NaniteModelStreamDecoder();
    expect(() => empty.finish()).toThrow(/ended before the header was complete \(0 bytes\)/);

    const shortHeader = new NaniteModelStreamDecoder();
    shortHeader.push(modelBytes.slice(0, 8));
    expect(() => shortHeader.finish()).toThrow(/ended before the header was complete/);

    const truncated = new NaniteModelStreamDecoder();
    truncated.push(modelBytes.slice(0, modelBytes.byteLength - 1));
    expect(() => truncated.finish()).toThrow(/ended early \(\d+ of \d+ bytes\)/);

    const badMagic = new Uint8Array(modelBytes);
    badMagic[0] = 0x58;
    const magicDecoder = new NaniteModelStreamDecoder();
    expect(() => magicDecoder.push(badMagic)).toThrow(/bad magic/);

    const badVersion = new Uint8Array(modelBytes);
    new DataView(badVersion.buffer).setUint32(4, 99, true);
    const versionDecoder = new NaniteModelStreamDecoder();
    expect(() => versionDecoder.push(badVersion)).toThrow(/Unsupported \.wgnm version 99; expected/);

    expect(() => new NaniteModelStreamDecoder().push(new Uint8Array(0))).not.toThrow();
  });
});
