// glTF 2.0 (JSON or GLB) subset -> ImportedMesh: indexed / non-indexed TRIANGLES primitives with node
// hierarchy transforms baked into world space. Opaque primitives become bark; primitives whose material
// uses alphaMode MASK / BLEND become leaf card quads (one quad card per 4 vertices or per triangle pair).
import { isGLB, parseGLB } from '../../core/loader/glb';
import { computeVertexNormals, readAccessorFloats, readAccessorIndices } from '../../core/loader/gltfGeometry';
import { linearToSrgb } from '../../core/loader/gltfMaterial';
import type { GLTFDocument, GLTFMaterial, GLTFNode, GLTFPrimitive } from '../../core/loader/gltfTypes';
import { finalizeImportedMesh, normalizeNormals, type ImportedMesh } from './mesh';

export interface GltfImportOptions {
  /** Scene index to traverse; defaults to the document scene (or 0). */
  scene?: number;
  /** Preloaded buffer contents by buffer index (takes priority over URIs and the GLB chunk). */
  buffers?: readonly Uint8Array[];
  /** Resolves external buffer URIs (relative to the caller's document location). */
  resolveBuffer?: (uri: string, bufferIndex: number) => Uint8Array | undefined;
  /** When false, MASK / BLEND primitives are treated as solid bark instead of leaf cards. Defaults to true. */
  leafAlphaMode?: boolean;
  /** Overrides the captured mesh / node name. */
  name?: string;
}

const TRIANGLES_MODE = 4;

interface BarkChunk {
  pos: Float32Array;
  nrm: Float32Array;
  uv: Float32Array | null;
  idx: Uint32Array;
}

const DEFAULT_CARD_UVS: readonly (readonly [number, number])[] = [
  [0, 0],
  [0, 1],
  [1, 1],
  [1, 0],
];

function mat4Identity(): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

/** Column-major 4x4 product `a * b`. */
function mat4Multiply(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k];
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

function mat4FromNode(node: GLTFNode): number[] {
  if (node.matrix !== undefined) {
    if (!Array.isArray(node.matrix) || node.matrix.length !== 16) {
      throw new Error(`[wgsl-engine] glTF node matrix must have 16 elements, got ${String(node.matrix?.length)}.`);
    }
    for (const value of node.matrix) {
      if (!Number.isFinite(value)) throw new Error('[wgsl-engine] glTF node matrix contains a non-finite value.');
    }
    return [...node.matrix];
  }
  const t = node.translation ?? [0, 0, 0];
  const r = node.rotation ?? [0, 0, 0, 1];
  const s = node.scale ?? [1, 1, 1];
  if (t.length < 3 || r.length < 4 || s.length < 3) {
    throw new Error('[wgsl-engine] glTF node TRS values must be length 3 (translation / scale) and 4 (rotation).');
  }
  const tx = t[0], ty = t[1], tz = t[2];
  const qx = r[0], qy = r[1], qz = r[2], qw = r[3];
  const sx = s[0], sy = s[1], sz = s[2];
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;
  const m = [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ];
  for (const value of m) {
    if (!Number.isFinite(value)) throw new Error('[wgsl-engine] glTF node TRS values contain a non-finite value.');
  }
  return m;
}

/** Row-major inverse-transpose of the world matrix's upper 3x3, plus the 3x3 determinant. */
function normalMatrixOf(m: readonly number[]): { matrix: number[]; det: number } {
  const a00 = m[0], a01 = m[4], a02 = m[8];
  const a10 = m[1], a11 = m[5], a12 = m[9];
  const a20 = m[2], a21 = m[6], a22 = m[10];
  const c00 = a11 * a22 - a12 * a21;
  const c01 = -(a10 * a22 - a12 * a20);
  const c02 = a10 * a21 - a11 * a20;
  const det = a00 * c00 + a01 * c01 + a02 * c02;
  if (Math.abs(det) < 1e-12) {
    return { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], det: 0 };
  }
  const c10 = -(a01 * a22 - a02 * a21);
  const c11 = a00 * a22 - a02 * a20;
  const c12 = -(a00 * a21 - a01 * a20);
  const c20 = a01 * a12 - a02 * a11;
  const c21 = -(a00 * a12 - a02 * a10);
  const c22 = a00 * a11 - a01 * a10;
  const inv = 1 / det;
  return {
    matrix: [
      c00 * inv, c01 * inv, c02 * inv,
      c10 * inv, c11 * inv, c12 * inv,
      c20 * inv, c21 * inv, c22 * inv,
    ],
    det,
  };
}

function linearFactorToHex(factor: readonly number[]): string | undefined {
  if (factor.length < 3) return undefined;
  for (let i = 0; i < 3; i++) if (!Number.isFinite(factor[i])) return undefined;
  const channel = (v: number): string =>
    Math.round(Math.min(1, Math.max(0, linearToSrgb(v))) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${channel(factor[0])}${channel(factor[1])}${channel(factor[2])}`;
}

function decodeDataUri(uri: string): Uint8Array {
  const comma = uri.indexOf(',');
  if (comma < 0) throw new Error('[wgsl-engine] glTF buffer data URI is malformed (missing comma).');
  if (!uri.slice(0, comma).includes(';base64')) {
    throw new Error('[wgsl-engine] glTF buffer data URI must be base64-encoded.');
  }
  let binary: string;
  try {
    binary = atob(uri.slice(comma + 1));
  } catch {
    throw new Error('[wgsl-engine] glTF buffer data URI contains invalid base64 data.');
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function resolveBuffers(
  doc: GLTFDocument,
  options: GltfImportOptions,
  binaryChunk: Uint8Array | null,
): Uint8Array[] {
  const buffers = doc.buffers ?? [];
  return buffers.map((buffer, index) => {
    const provided = options.buffers?.[index];
    if (provided) return provided;
    const uri = buffer.uri;
    if (uri !== undefined && uri.startsWith('data:')) return decodeDataUri(uri);
    if (uri === undefined && binaryChunk !== null && index === 0) return binaryChunk;
    const resolved = options.resolveBuffer?.(uri ?? '', index);
    if (resolved) return resolved;
    throw new Error(
      `[wgsl-engine] glTF buffer ${index}${uri !== undefined ? ` ("${uri}")` : ''} is missing; ` +
        'supply it via options.buffers, options.resolveBuffer or a .glb binary chunk.',
    );
  });
}

function parseGltfSource(
  source: string | Uint8Array | GLTFDocument,
): { doc: GLTFDocument; binaryChunk: Uint8Array | null } {
  if (typeof source === 'string') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch (error) {
      throw new Error(`[wgsl-engine] Invalid glTF JSON (${(error as Error).message}).`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('[wgsl-engine] Invalid glTF document: expected a JSON object.');
    }
    return { doc: parsed as GLTFDocument, binaryChunk: null };
  }
  if (source instanceof Uint8Array) {
    if (isGLB(source)) {
      const glb = parseGLB(source);
      return { doc: glb.json, binaryChunk: glb.binaryChunk };
    }
    return parseGltfSource(new TextDecoder().decode(source));
  }
  if (source && typeof source === 'object' && !Array.isArray(source)) {
    return { doc: source, binaryChunk: null };
  }
  throw new Error('[wgsl-engine] Invalid glTF source: expected JSON text, bytes or a glTF document object.');
}

function flipWinding(indices: Uint32Array): Uint32Array {
  const out = new Uint32Array(indices);
  for (let i = 0; i + 2 < out.length; i += 3) {
    const t = out[i + 1];
    out[i + 1] = out[i + 2];
    out[i + 2] = t;
  }
  return out;
}

/**
 * Converts a glTF 2.0 scene (JSON text, GLB bytes or a parsed document) into an `ImportedMesh`:
 * solid TRIANGLES primitives become bark, MASK / BLEND primitives become 4-vertex leaf cards, and
 * node transforms are baked into world space (negative determinants keep outward winding).
 */
export function convertGltfToMesh(
  source: string | Uint8Array | GLTFDocument,
  options: GltfImportOptions = {},
): ImportedMesh {
  const { doc, binaryChunk } = parseGltfSource(source);
  if (typeof doc.asset?.version === 'string' && !doc.asset.version.startsWith('2')) {
    throw new Error(`[wgsl-engine] Unsupported glTF version "${doc.asset.version}"; only 2.x is supported.`);
  }
  const buffers = resolveBuffers(doc, options, binaryChunk);
  const nodes = doc.nodes ?? [];
  const meshes = doc.meshes ?? [];
  const materials = doc.materials ?? [];

  const barkChunks: BarkChunk[] = [];
  const leafPos: number[] = [];
  const leafNrm: number[] = [];
  const leafUv: number[] = [];
  let suggestedColor: string | undefined;

  const materialOf = (primitive: GLTFPrimitive): GLTFMaterial | undefined => {
    if (primitive.material === undefined) return undefined;
    const material = materials[primitive.material];
    if (!material) {
      throw new Error(`[wgsl-engine] glTF material ${primitive.material} is missing.`);
    }
    return material;
  };

  const processPrimitive = (
    meshName: string,
    primIndex: number,
    primitive: GLTFPrimitive,
    world: readonly number[],
    normalMat: readonly number[],
    det: number,
  ): void => {
    const mode = primitive.mode ?? TRIANGLES_MODE;
    if (mode !== TRIANGLES_MODE) {
      throw new Error(
        `[wgsl-engine] Unsupported glTF primitive mode ${mode} in mesh "${meshName}" (primitive ${primIndex}); only TRIANGLES (4) can be converted.`,
      );
    }
    const attributes = primitive.attributes ?? {};
    if (attributes.POSITION === undefined) {
      throw new Error(`[wgsl-engine] glTF mesh "${meshName}" primitive ${primIndex} is missing the POSITION attribute.`);
    }
    const localPos = readAccessorFloats(doc, buffers, attributes.POSITION);
    if (localPos.length === 0) return;
    if (localPos.length % 3 !== 0) {
      throw new Error(`[wgsl-engine] glTF POSITION attribute of mesh "${meshName}" must be VEC3.`);
    }
    const vertexCount = localPos.length / 3;
    let localNrm: Float32Array | null = null;
    if (attributes.NORMAL !== undefined) {
      localNrm = readAccessorFloats(doc, buffers, attributes.NORMAL);
      if (localNrm.length !== vertexCount * 3) {
        throw new Error(
          `[wgsl-engine] glTF NORMAL attribute count of mesh "${meshName}" does not match POSITION (${vertexCount} vertices).`,
        );
      }
      normalizeNormals(localNrm);
    }
    let localUv: Float32Array | null = null;
    if (attributes.TEXCOORD_0 !== undefined) {
      localUv = readAccessorFloats(doc, buffers, attributes.TEXCOORD_0);
      if (localUv.length !== vertexCount * 2) {
        throw new Error(
          `[wgsl-engine] glTF TEXCOORD_0 attribute of mesh "${meshName}" must be VEC2 (${vertexCount} vertices).`,
        );
      }
    }
    const material = materialOf(primitive);
    const alphaMode = material?.alphaMode ?? 'OPAQUE';
    const isLeaf = options.leafAlphaMode !== false && (alphaMode === 'MASK' || alphaMode === 'BLEND');

    const worldPos = new Float32Array(vertexCount * 3);
    for (let i = 0; i < vertexCount; i++) {
      const x = localPos[i * 3];
      const y = localPos[i * 3 + 1];
      const z = localPos[i * 3 + 2];
      worldPos[i * 3] = world[0] * x + world[4] * y + world[8] * z + world[12];
      worldPos[i * 3 + 1] = world[1] * x + world[5] * y + world[9] * z + world[13];
      worldPos[i * 3 + 2] = world[2] * x + world[6] * y + world[10] * z + world[14];
    }
    let worldNrm: Float32Array | null = null;
    if (localNrm) {
      worldNrm = new Float32Array(vertexCount * 3);
      for (let i = 0; i < vertexCount; i++) {
        const x = localNrm[i * 3];
        const y = localNrm[i * 3 + 1];
        const z = localNrm[i * 3 + 2];
        worldNrm[i * 3] = normalMat[0] * x + normalMat[1] * y + normalMat[2] * z;
        worldNrm[i * 3 + 1] = normalMat[3] * x + normalMat[4] * y + normalMat[5] * z;
        worldNrm[i * 3 + 2] = normalMat[6] * x + normalMat[7] * y + normalMat[8] * z;
      }
      normalizeNormals(worldNrm);
    }

    if (isLeaf) {
      const pushCard = (corners: readonly [number, number, number, number]): void => {
        let faceNormal: [number, number, number] | null = null;
        if (!worldNrm) {
          const ax = worldPos[corners[0] * 3];
          const ay = worldPos[corners[0] * 3 + 1];
          const az = worldPos[corners[0] * 3 + 2];
          const e1x = worldPos[corners[1] * 3] - ax;
          const e1y = worldPos[corners[1] * 3 + 1] - ay;
          const e1z = worldPos[corners[1] * 3 + 2] - az;
          const e2x = worldPos[corners[2] * 3] - ax;
          const e2y = worldPos[corners[2] * 3 + 1] - ay;
          const e2z = worldPos[corners[2] * 3 + 2] - az;
          const nx = e1y * e2z - e1z * e2y;
          const ny = e1z * e2x - e1x * e2z;
          const nz = e1x * e2y - e1y * e2x;
          const length = Math.hypot(nx, ny, nz);
          faceNormal = length > 1e-8 ? [nx / length, ny / length, nz / length] : [0, 1, 0];
        }
        for (let c = 0; c < 4; c++) {
          const index = corners[c];
          leafPos.push(worldPos[index * 3], worldPos[index * 3 + 1], worldPos[index * 3 + 2]);
          if (worldNrm) {
            leafNrm.push(worldNrm[index * 3], worldNrm[index * 3 + 1], worldNrm[index * 3 + 2]);
          } else if (faceNormal) {
            leafNrm.push(faceNormal[0], faceNormal[1], faceNormal[2]);
          }
          if (localUv) {
            leafUv.push(localUv[index * 2], localUv[index * 2 + 1]);
          } else {
            leafUv.push(DEFAULT_CARD_UVS[c][0], DEFAULT_CARD_UVS[c][1]);
          }
        }
      };
      const flipped = det < 0;
      if (primitive.indices !== undefined) {
        const indices = readAccessorIndices(doc, buffers, primitive.indices);
        if (indices.length % 6 !== 0) {
          throw new Error(
            `[wgsl-engine] glTF leaf primitive ${primIndex} of mesh "${meshName}" must contain triangle pairs (6 indices per card).`,
          );
        }
        for (let i = 0; i < indices.length; i++) {
          if (indices[i] >= vertexCount) {
            throw new Error(
              `[wgsl-engine] glTF index ${indices[i]} of mesh "${meshName}" is out of range for ${vertexCount} vertices.`,
            );
          }
        }
        for (let c = 0; c < indices.length; c += 6) {
          const i0 = indices[c];
          const i1 = indices[c + 1];
          const i2 = indices[c + 2];
          const i3 = indices[c + 5];
          const shared = indices[c + 3] === i0 && indices[c + 4] === i2;
          if (!shared || new Set([i0, i1, i2, i3]).size !== 4) {
            throw new Error(
              `[wgsl-engine] glTF leaf primitive ${primIndex} of mesh "${meshName}" card ${c / 6} is not a quad ` +
                '(expected triangle pair indices i0,i1,i2,i0,i2,i3 with 4 distinct vertices).',
            );
          }
          pushCard(flipped ? [i0, i3, i2, i1] : [i0, i1, i2, i3]);
        }
      } else {
        if (vertexCount % 4 !== 0) {
          throw new Error(
            `[wgsl-engine] glTF non-indexed leaf primitive ${primIndex} of mesh "${meshName}" vertex count ${vertexCount} is not a multiple of 4.`,
          );
        }
        for (let v = 0; v < vertexCount; v += 4) {
          pushCard(flipped ? [v, v + 3, v + 2, v + 1] : [v, v + 1, v + 2, v + 3]);
        }
      }
      return;
    }

    let indices: Uint32Array;
    if (primitive.indices !== undefined) {
      indices = readAccessorIndices(doc, buffers, primitive.indices);
      if (indices.length % 3 !== 0) {
        throw new Error(
          `[wgsl-engine] glTF primitive ${primIndex} of mesh "${meshName}" index count ${indices.length} is not a multiple of 3.`,
        );
      }
      for (let i = 0; i < indices.length; i++) {
        if (indices[i] >= vertexCount) {
          throw new Error(
            `[wgsl-engine] glTF index ${indices[i]} of mesh "${meshName}" is out of range for ${vertexCount} vertices.`,
          );
        }
      }
    } else {
      if (vertexCount % 3 !== 0) {
        throw new Error(
          `[wgsl-engine] glTF non-indexed primitive ${primIndex} of mesh "${meshName}" vertex count ${vertexCount} is not a multiple of 3.`,
        );
      }
      indices = new Uint32Array(vertexCount);
      for (let i = 0; i < vertexCount; i++) indices[i] = i;
    }
    const finalIndices = det < 0 ? flipWinding(indices) : indices;
    const normals = worldNrm ?? computeVertexNormals(worldPos, finalIndices, vertexCount);
    if (suggestedColor === undefined && material?.pbrMetallicRoughness?.baseColorFactor) {
      suggestedColor = linearFactorToHex(material.pbrMetallicRoughness.baseColorFactor);
    }
    barkChunks.push({ pos: worldPos, nrm: normals, uv: localUv, idx: finalIndices });
  };

  const addMesh = (meshIndex: number, world: readonly number[], label: string): void => {
    const mesh = meshes[meshIndex];
    if (!mesh) throw new Error(`[wgsl-engine] glTF mesh ${meshIndex} (${label}) is missing.`);
    const primitiveList = mesh.primitives ?? [];
    if (primitiveList.length === 0) return;
    const meshName = mesh.name ?? `mesh ${meshIndex}`;
    const { matrix: normalMat, det } = normalMatrixOf(world);
    for (let p = 0; p < primitiveList.length; p++) {
      processPrimitive(meshName, p, primitiveList[p], world, normalMat, det);
    }
  };

  if (nodes.length > 0) {
    let roots: number[];
    const scenes = doc.scenes ?? [];
    if (scenes.length > 0) {
      const sceneIndex = options.scene ?? doc.scene ?? 0;
      const scene = scenes[sceneIndex];
      if (!scene) throw new Error(`[wgsl-engine] glTF scene ${sceneIndex} is missing.`);
      roots = [...(scene.nodes ?? [])];
    } else {
      const children = new Set<number>();
      for (const node of nodes) for (const child of node.children ?? []) children.add(child);
      roots = nodes.map((_, index) => index).filter((index) => !children.has(index));
    }
    const visited = new Set<number>();
    const stack: number[] = [];
    const visit = (nodeIndex: number, parent: readonly number[]): void => {
      const node = nodes[nodeIndex];
      if (!node) throw new Error(`[wgsl-engine] glTF node ${nodeIndex} is missing.`);
      if (stack.includes(nodeIndex)) throw new Error('[wgsl-engine] glTF node hierarchy contains a cycle.');
      if (visited.has(nodeIndex)) {
        throw new Error(`[wgsl-engine] glTF node ${nodeIndex} is referenced more than once in the scene hierarchy.`);
      }
      visited.add(nodeIndex);
      stack.push(nodeIndex);
      const world = mat4Multiply(parent, mat4FromNode(node));
      if (node.mesh !== undefined) addMesh(node.mesh, world, node.name ?? `node ${nodeIndex}`);
      for (const child of node.children ?? []) visit(child, world);
      stack.pop();
    };
    for (const root of roots) visit(root, mat4Identity());
  } else {
    for (let meshIndex = 0; meshIndex < meshes.length; meshIndex++) {
      addMesh(meshIndex, mat4Identity(), `mesh ${meshIndex}`);
    }
  }

  if (barkChunks.length === 0) {
    throw new Error('[wgsl-engine] glTF contains no opaque TRIANGLES primitives to convert.');
  }

  let totalVertices = 0;
  let totalIndices = 0;
  for (const chunk of barkChunks) {
    totalVertices += chunk.pos.length / 3;
    totalIndices += chunk.idx.length;
  }
  const barkPos = new Float32Array(totalVertices * 3);
  const barkNrm = new Float32Array(totalVertices * 3);
  const barkUv = new Float32Array(totalVertices * 2);
  const barkIdx = new Uint32Array(totalIndices);
  let vertexOffset = 0;
  let indexOffset = 0;
  for (const chunk of barkChunks) {
    const chunkVertices = chunk.pos.length / 3;
    barkPos.set(chunk.pos, vertexOffset * 3);
    barkNrm.set(chunk.nrm, vertexOffset * 3);
    if (chunk.uv) barkUv.set(chunk.uv, vertexOffset * 2);
    for (let i = 0; i < chunk.idx.length; i++) barkIdx[indexOffset + i] = chunk.idx[i] + vertexOffset;
    vertexOffset += chunkVertices;
    indexOffset += chunk.idx.length;
  }

  const leaves =
    leafPos.length > 0
      ? {
          pos: new Float32Array(leafPos),
          nrm: new Float32Array(leafNrm),
          uv: new Float32Array(leafUv),
          vpl: 4,
        }
      : null;
  const capturedName = options.name ?? meshes.find((mesh) => typeof mesh.name === 'string' && mesh.name !== '')?.name;
  return finalizeImportedMesh(
    { pos: barkPos, nrm: barkNrm, uv: barkUv, idx: barkIdx },
    leaves,
    {
      ...(capturedName !== undefined ? { name: capturedName } : {}),
      ...(suggestedColor !== undefined ? { color: suggestedColor } : {}),
    },
  );
}
