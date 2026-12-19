import type { GeometryData } from '../buffer/Geometry';
import { MAX_SKIN_JOINTS } from '../scene/Skeleton';
import { linearToSrgb } from './gltfMaterial';
import { GLTF_COMPONENT_TYPE, type GLTFAccessor, type GLTFDocument, type GLTFPrimitive } from './gltfTypes';

const TYPE_COMPONENTS: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
};

const COMPONENT_BYTES: Record<number, number> = {
  [GLTF_COMPONENT_TYPE.BYTE]: 1,
  [GLTF_COMPONENT_TYPE.UNSIGNED_BYTE]: 1,
  [GLTF_COMPONENT_TYPE.SHORT]: 2,
  [GLTF_COMPONENT_TYPE.UNSIGNED_SHORT]: 2,
  [GLTF_COMPONENT_TYPE.UNSIGNED_INT]: 4,
  [GLTF_COMPONENT_TYPE.FLOAT]: 4,
};

const TRIANGLES_MODE = 4;
const FLOATS_PER_VERTEX = 11;

function resolveAccessorLayout(
  doc: GLTFDocument,
  buffers: readonly Uint8Array[],
  accessorIndex: number,
): { accessor: GLTFAccessor; components: number; view: DataView; baseOffset: number; stride: number; elementSize: number } {
  const accessor = doc.accessors?.[accessorIndex];
  if (!accessor) {
    throw new Error(`[wgsl-engine] glTF accessor ${accessorIndex} is missing.`);
  }
  if (accessor.sparse) {
    throw new Error(`[wgsl-engine] Sparse glTF accessors are not supported (accessor ${accessorIndex}).`);
  }
  const components = TYPE_COMPONENTS[accessor.type];
  if (!components) {
    throw new Error(`[wgsl-engine] Unsupported glTF accessor type "${accessor.type}" (accessor ${accessorIndex}).`);
  }
  const componentBytes = COMPONENT_BYTES[accessor.componentType];
  if (!componentBytes) {
    throw new Error(
      `[wgsl-engine] Unsupported glTF componentType ${accessor.componentType} (accessor ${accessorIndex}).`,
    );
  }
  const elementSize = components * componentBytes;
  if (accessor.bufferView === undefined) {
    return { accessor, components, view: new DataView(new ArrayBuffer(0)), baseOffset: 0, stride: elementSize, elementSize };
  }
  const bufferView = doc.bufferViews?.[accessor.bufferView];
  if (!bufferView) {
    throw new Error(`[wgsl-engine] glTF bufferView ${accessor.bufferView} is missing (accessor ${accessorIndex}).`);
  }
  const buffer = buffers[bufferView.buffer];
  if (!buffer) {
    throw new Error(`[wgsl-engine] glTF buffer ${bufferView.buffer} is missing (accessor ${accessorIndex}).`);
  }
  const stride = bufferView.byteStride ?? elementSize;
  if (stride < elementSize) {
    throw new Error(
      `[wgsl-engine] glTF bufferView ${accessor.bufferView} byteStride ${stride} is smaller than element size ${elementSize}.`,
    );
  }
  const viewStart = bufferView.byteOffset ?? 0;
  const dataStart = viewStart + (accessor.byteOffset ?? 0);
  const viewEnd = viewStart + bufferView.byteLength;
  if (accessor.byteOffset !== undefined && dataStart > viewEnd) {
    throw new Error(
      `[wgsl-engine] glTF accessor ${accessorIndex} starts past the end of bufferView ${accessor.bufferView}.`,
    );
  }
  if (viewEnd > buffer.byteLength) {
    throw new Error(
      `[wgsl-engine] glTF bufferView ${accessor.bufferView} overruns buffer ${bufferView.buffer} (${viewEnd} > ${buffer.byteLength}).`,
    );
  }
  const lastByte = accessor.count === 0 ? dataStart : dataStart + (accessor.count - 1) * stride + elementSize;
  if (lastByte > Math.min(viewEnd, buffer.byteLength)) {
    throw new Error(
      `[wgsl-engine] glTF accessor ${accessorIndex} reads past the end of bufferView ${accessor.bufferView} (${lastByte} > ${Math.min(viewEnd, buffer.byteLength)}).`,
    );
  }
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  return { accessor, components, view, baseOffset: dataStart, stride, elementSize };
}

function readComponent(view: DataView, offset: number, componentType: number, normalized: boolean, accessorIndex: number): number {
  switch (componentType) {
    case GLTF_COMPONENT_TYPE.FLOAT: {
      const value = view.getFloat32(offset, true);
      return Number.isFinite(value) ? value : 0;
    }
    case GLTF_COMPONENT_TYPE.BYTE: {
      const value = view.getInt8(offset);
      return normalized ? Math.max(value / 127, -1) : value;
    }
    case GLTF_COMPONENT_TYPE.UNSIGNED_BYTE: {
      const value = view.getUint8(offset);
      return normalized ? value / 255 : value;
    }
    case GLTF_COMPONENT_TYPE.SHORT: {
      const value = view.getInt16(offset, true);
      return normalized ? Math.max(value / 32767, -1) : value;
    }
    case GLTF_COMPONENT_TYPE.UNSIGNED_SHORT: {
      const value = view.getUint16(offset, true);
      return normalized ? value / 65535 : value;
    }
    case GLTF_COMPONENT_TYPE.UNSIGNED_INT: {
      const value = view.getUint32(offset, true);
      return normalized ? value / 4294967295 : value;
    }
    default:
      throw new Error(`[wgsl-engine] Unsupported glTF componentType ${componentType} (accessor ${accessorIndex}).`);
  }
}

function readIntegerComponent(view: DataView, offset: number, componentType: number, accessorIndex: number): number {
  switch (componentType) {
    case GLTF_COMPONENT_TYPE.UNSIGNED_BYTE:
      return view.getUint8(offset);
    case GLTF_COMPONENT_TYPE.UNSIGNED_SHORT:
      return view.getUint16(offset, true);
    case GLTF_COMPONENT_TYPE.UNSIGNED_INT:
      return view.getUint32(offset, true);
    default:
      throw new Error(
        `[wgsl-engine] glTF index accessor ${accessorIndex} must use an unsigned integer component type, got ${componentType}.`,
      );
  }
}

/** Reads a glTF accessor as tightly packed floats (normalized integers are scaled to their float range). */
export function readAccessorFloats(doc: GLTFDocument, buffers: readonly Uint8Array[], accessorIndex: number): Float32Array {
  const layout = resolveAccessorLayout(doc, buffers, accessorIndex);
  const { accessor, components, view, baseOffset, stride } = layout;
  const out = new Float32Array(accessor.count * components);
  if (accessor.bufferView === undefined || accessor.count === 0) return out;
  const normalized = accessor.normalized === true && accessor.componentType !== GLTF_COMPONENT_TYPE.FLOAT;
  const componentBytes = COMPONENT_BYTES[accessor.componentType]!;
  for (let i = 0; i < accessor.count; i++) {
    const elementOffset = baseOffset + i * stride;
    for (let c = 0; c < components; c++) {
      out[i * components + c] = readComponent(
        view,
        elementOffset + c * componentBytes,
        accessor.componentType,
        normalized,
        accessorIndex,
      );
    }
  }
  return out;
}

/** Reads an index accessor as unsigned integers. */
export function readAccessorIndices(doc: GLTFDocument, buffers: readonly Uint8Array[], accessorIndex: number): Uint32Array {
  const layout = resolveAccessorLayout(doc, buffers, accessorIndex);
  const { accessor, components, view, baseOffset, stride } = layout;
  if (components !== 1) {
    throw new Error(`[wgsl-engine] glTF index accessor ${accessorIndex} must be of type SCALAR, got ${accessor.type}.`);
  }
  if (
    accessor.componentType !== GLTF_COMPONENT_TYPE.UNSIGNED_BYTE &&
    accessor.componentType !== GLTF_COMPONENT_TYPE.UNSIGNED_SHORT &&
    accessor.componentType !== GLTF_COMPONENT_TYPE.UNSIGNED_INT
  ) {
    throw new Error(
      `[wgsl-engine] glTF index accessor ${accessorIndex} must use an unsigned integer component type, got ${accessor.componentType}.`,
    );
  }
  const out = new Uint32Array(accessor.count);
  if (accessor.bufferView === undefined) return out;
  for (let i = 0; i < accessor.count; i++) {
    out[i] = readIntegerComponent(view, baseOffset + i * stride, accessor.componentType, accessorIndex);
  }
  return out;
}

function normalizeNormals(normals: Float32Array): void {
  for (let i = 0; i < normals.length; i += 3) {
    const x = normals[i]!;
    const y = normals[i + 1]!;
    const z = normals[i + 2]!;
    const length = Math.hypot(x, y, z);
    if (length > 1e-8) {
      normals[i] = x / length;
      normals[i + 1] = y / length;
      normals[i + 2] = z / length;
    } else {
      normals[i] = 0;
      normals[i + 1] = 1;
      normals[i + 2] = 0;
    }
  }
}

/** Area-weighted smooth vertex normals for a triangle mesh. */
export function computeVertexNormals(positions: ArrayLike<number>, indices: ArrayLike<number>, vertexCount: number): Float32Array {
  const normals = new Float32Array(vertexCount * 3);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i]!;
    const b = indices[i + 1]!;
    const c = indices[i + 2]!;
    const ax = positions[a * 3]!, ay = positions[a * 3 + 1]!, az = positions[a * 3 + 2]!;
    const e1x = positions[b * 3]! - ax, e1y = positions[b * 3 + 1]! - ay, e1z = positions[b * 3 + 2]! - az;
    const e2x = positions[c * 3]! - ax, e2y = positions[c * 3 + 1]! - ay, e2z = positions[c * 3 + 2]! - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    for (const index of [a, b, c]) {
      normals[index * 3] += nx;
      normals[index * 3 + 1] += ny;
      normals[index * 3 + 2] += nz;
    }
  }
  normalizeNormals(normals);
  return normals;
}

/**
 * Converts one glTF primitive (TRIANGLES) into the engine's interleaved
 * `[position, normal, color, uv]` vertex layout (stride 44) and 32-bit indices.
 */
export function buildGeometryData(
  primitive: GLTFPrimitive,
  doc: GLTFDocument,
  buffers: readonly Uint8Array[],
): GeometryData {
  const mode = primitive.mode ?? TRIANGLES_MODE;
  if (mode !== TRIANGLES_MODE) {
    throw new Error(`[wgsl-engine] Unsupported glTF primitive mode ${mode}; only TRIANGLES (4) is supported.`);
  }
  const positionIndex = primitive.attributes.POSITION;
  if (positionIndex === undefined) {
    throw new Error('[wgsl-engine] glTF primitive is missing the POSITION attribute.');
  }
  const vertexCount = doc.accessors?.[positionIndex]?.count ?? 0;
  const positions = readAccessorFloats(doc, buffers, positionIndex);
  if (positions.length !== vertexCount * 3) {
    throw new Error(`[wgsl-engine] glTF POSITION accessor ${positionIndex} must be VEC3 (${vertexCount} vertices).`);
  }

  let indices: Uint32Array;
  if (primitive.indices !== undefined) {
    indices = readAccessorIndices(doc, buffers, primitive.indices);
  } else {
    indices = new Uint32Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) indices[i] = i;
  }
  if (indices.length % 3 !== 0) {
    throw new Error(`[wgsl-engine] glTF TRIANGLES primitive index count ${indices.length} is not a multiple of 3.`);
  }
  for (let i = 0; i < indices.length; i++) {
    if (indices[i]! >= vertexCount) {
      throw new Error(
        `[wgsl-engine] glTF index ${indices[i]} at position ${i} is out of range for ${vertexCount} vertices.`,
      );
    }
  }

  let normals: Float32Array;
  if (primitive.attributes.NORMAL !== undefined) {
    normals = readAccessorFloats(doc, buffers, primitive.attributes.NORMAL);
    if (normals.length !== vertexCount * 3) {
      throw new Error(`[wgsl-engine] glTF NORMAL attribute count does not match POSITION (${vertexCount} vertices).`);
    }
    normalizeNormals(normals);
  } else {
    normals = computeVertexNormals(positions, indices, vertexCount);
  }

  let uvs: Float32Array | null = null;
  if (primitive.attributes.TEXCOORD_0 !== undefined) {
    uvs = readAccessorFloats(doc, buffers, primitive.attributes.TEXCOORD_0);
    if (uvs.length !== vertexCount * 2) {
      throw new Error(`[wgsl-engine] glTF TEXCOORD_0 attribute must be VEC2 (${vertexCount} vertices).`);
    }
  }

  let colors: Float32Array | null = null;
  if (primitive.attributes.COLOR_0 !== undefined) {
    colors = readAccessorFloats(doc, buffers, primitive.attributes.COLOR_0);
    if (colors.length !== vertexCount * 3 && colors.length !== vertexCount * 4) {
      throw new Error(`[wgsl-engine] glTF COLOR_0 attribute must be VEC3 or VEC4 (${vertexCount} vertices).`);
    }
  }

  const vertices = new Float32Array(vertexCount * FLOATS_PER_VERTEX);
  const colorStride = colors && colors.length === vertexCount * 4 ? 4 : 3;
  for (let i = 0; i < vertexCount; i++) {
    const out = i * FLOATS_PER_VERTEX;
    vertices[out] = positions[i * 3]!;
    vertices[out + 1] = positions[i * 3 + 1]!;
    vertices[out + 2] = positions[i * 3 + 2]!;
    vertices[out + 3] = normals[i * 3]!;
    vertices[out + 4] = normals[i * 3 + 1]!;
    vertices[out + 5] = normals[i * 3 + 2]!;
    if (colors) {
      vertices[out + 6] = linearToSrgb(colors[i * colorStride]!);
      vertices[out + 7] = linearToSrgb(colors[i * colorStride + 1]!);
      vertices[out + 8] = linearToSrgb(colors[i * colorStride + 2]!);
    } else {
      vertices[out + 6] = 1;
      vertices[out + 7] = 1;
      vertices[out + 8] = 1;
    }
    if (uvs) {
      vertices[out + 9] = uvs[i * 2]!;
      vertices[out + 10] = uvs[i * 2 + 1]!;
    }
  }

  let skinData: Float32Array | null = null;
  const jointsAttribute = primitive.attributes.JOINTS_0;
  const weightsAttribute = primitive.attributes.WEIGHTS_0;
  if (jointsAttribute !== undefined || weightsAttribute !== undefined) {
    if (jointsAttribute === undefined || weightsAttribute === undefined) {
      throw new Error('[wgsl-engine] glTF skinned primitive must provide both JOINTS_0 and WEIGHTS_0.');
    }
    const joints = readAccessorFloats(doc, buffers, jointsAttribute);
    if (joints.length !== vertexCount * 4) {
      throw new Error(`[wgsl-engine] glTF JOINTS_0 attribute must be VEC4 (${vertexCount} vertices).`);
    }
    const weights = readAccessorFloats(doc, buffers, weightsAttribute);
    if (weights.length !== vertexCount * 4) {
      throw new Error(`[wgsl-engine] glTF WEIGHTS_0 attribute must be VEC4 (${vertexCount} vertices).`);
    }
    skinData = new Float32Array(vertexCount * 8);
    for (let i = 0; i < vertexCount; i++) {
      const out = i * 8;
      let sum = 0;
      for (let c = 0; c < 4; c++) {
        const joint = joints[i * 4 + c]!;
        if (!Number.isInteger(joint) || joint < 0 || joint >= MAX_SKIN_JOINTS) {
          throw new Error(
            `[wgsl-engine] glTF JOINTS_0 value ${joint} at vertex ${i} is out of range (0..${MAX_SKIN_JOINTS - 1}).`,
          );
        }
        skinData[out + c] = joint;
        const weight = weights[i * 4 + c]!;
        const clamped = Number.isFinite(weight) && weight > 0 ? weight : 0;
        skinData[out + 4 + c] = clamped;
        sum += clamped;
      }
      if (sum > 0) {
        for (let c = 0; c < 4; c++) skinData[out + 4 + c] = skinData[out + 4 + c]! / sum;
      } else {
        skinData[out + 4] = 1;
      }
    }
  }

  return skinData ? { vertices, indices, skinData } : { vertices, indices };
}
