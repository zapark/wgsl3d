import type { GLTFDocument } from './gltfTypes';

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_TYPE_JSON = 0x4e4f534a; // "JSON"
const CHUNK_TYPE_BIN = 0x004e4942; // "BIN\0"
const HEADER_BYTES = 12;
const CHUNK_HEADER_BYTES = 8;

export interface ParsedGLB {
  json: GLTFDocument;
  binaryChunk: Uint8Array | null;
}

/** True when the bytes start with the 4-byte GLB magic ("glTF"). */
export function isGLB(data: ArrayBuffer | Uint8Array): boolean {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength < 4) return false;
  return ((bytes[0]! | (bytes[1]! << 8) | (bytes[2]! << 16) | (bytes[3]! << 24)) >>> 0) === GLB_MAGIC;
}

/**
 * Parses a binary glTF 2.0 (`.glb`) container into its JSON document and
 * optional BIN chunk. Does not resolve buffers or images.
 */
export function parseGLB(data: ArrayBuffer | Uint8Array): ParsedGLB {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength < HEADER_BYTES) {
    throw new Error(`[wgsl-engine] Invalid GLB: expected at least ${HEADER_BYTES} header bytes, got ${bytes.byteLength}.`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== GLB_MAGIC) {
    throw new Error(`[wgsl-engine] Invalid GLB: bad magic 0x${magic.toString(16).padStart(8, '0')}.`);
  }
  const version = view.getUint32(4, true);
  if (version !== 2) {
    throw new Error(`[wgsl-engine] Unsupported GLB version ${version}; only glTF 2.0 is supported.`);
  }
  const declaredLength = view.getUint32(8, true);
  if (declaredLength > bytes.byteLength) {
    throw new Error(`[wgsl-engine] Invalid GLB: declared length ${declaredLength} exceeds data length ${bytes.byteLength}.`);
  }

  let json: GLTFDocument | null = null;
  let binaryChunk: Uint8Array | null = null;
  let offset = HEADER_BYTES;
  let chunkIndex = 0;
  while (offset + CHUNK_HEADER_BYTES <= declaredLength) {
    const chunkLength = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const chunkStart = offset + CHUNK_HEADER_BYTES;
    const chunkEnd = chunkStart + chunkLength;
    if (chunkEnd > declaredLength) {
      throw new Error(`[wgsl-engine] Invalid GLB: chunk ${chunkIndex} overruns the declared length.`);
    }
    if (chunkIndex === 0) {
      if (chunkType !== CHUNK_TYPE_JSON) {
        throw new Error(`[wgsl-engine] Invalid GLB: first chunk must be JSON, got 0x${chunkType.toString(16)}.`);
      }
      const text = new TextDecoder().decode(bytes.subarray(chunkStart, chunkEnd));
      try {
        json = JSON.parse(text) as GLTFDocument;
      } catch (error) {
        throw new Error(`[wgsl-engine] Invalid GLB: JSON chunk could not be parsed (${(error as Error).message}).`);
      }
    } else if (chunkType === CHUNK_TYPE_BIN && binaryChunk === null) {
      binaryChunk = bytes.subarray(chunkStart, chunkEnd);
    }
    offset = chunkEnd;
    chunkIndex++;
  }

  if (!json) {
    throw new Error('[wgsl-engine] Invalid GLB: missing JSON chunk.');
  }
  return { json, binaryChunk };
}
