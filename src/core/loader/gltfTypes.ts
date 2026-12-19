/** Minimal glTF 2.0 JSON schema subset consumed by the loader. */
export interface GLTFDocument {
  asset?: { version?: string; generator?: string };
  scene?: number;
  scenes?: GLTFScene[];
  nodes?: GLTFNode[];
  meshes?: GLTFMesh[];
  skins?: GLTFSkin[];
  animations?: GLTFAnimation[];
  materials?: GLTFMaterial[];
  textures?: GLTFTexture[];
  images?: GLTFImage[];
  samplers?: GLTFSampler[];
  accessors?: GLTFAccessor[];
  bufferViews?: GLTFBufferView[];
  buffers?: GLTFBuffer[];
  extensionsUsed?: string[];
  extensionsRequired?: string[];
}

export interface GLTFScene {
  name?: string;
  nodes?: number[];
}

export interface GLTFNode {
  name?: string;
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  camera?: number;
  skin?: number;
  weights?: number[];
}

export interface GLTFMesh {
  name?: string;
  primitives: GLTFPrimitive[];
  weights?: number[];
}

export interface GLTFPrimitive {
  attributes: Record<string, number>;
  indices?: number;
  material?: number;
  mode?: number;
  targets?: Array<Record<string, number>>;
  extensions?: Record<string, unknown>;
}

export interface GLTFSkin {
  name?: string;
  joints: number[];
  inverseBindMatrices?: number;
  skeleton?: number;
}

export interface GLTFAnimation {
  name?: string;
  channels: GLTFAnimationChannel[];
  samplers: GLTFAnimationSampler[];
}

export interface GLTFAnimationChannel {
  sampler: number;
  target?: { node?: number; path?: string };
}

export interface GLTFAnimationSampler {
  input: number;
  output: number;
  interpolation?: string;
}

export interface GLTFTextureInfo {
  index: number;
  texCoord?: number;
}

export interface GLTFNormalTextureInfo extends GLTFTextureInfo {
  scale?: number;
}

export interface GLTFOcclusionTextureInfo extends GLTFTextureInfo {
  strength?: number;
}

export interface GLTFPbrMetallicRoughness {
  baseColorFactor?: number[];
  baseColorTexture?: GLTFTextureInfo;
  metallicFactor?: number;
  roughnessFactor?: number;
  metallicRoughnessTexture?: GLTFTextureInfo;
}

export type GLTFAlphaMode = 'OPAQUE' | 'MASK' | 'BLEND';

export interface GLTFMaterial {
  name?: string;
  pbrMetallicRoughness?: GLTFPbrMetallicRoughness;
  normalTexture?: GLTFNormalTextureInfo;
  occlusionTexture?: GLTFOcclusionTextureInfo;
  emissiveTexture?: GLTFTextureInfo;
  emissiveFactor?: number[];
  alphaMode?: GLTFAlphaMode;
  alphaCutoff?: number;
  doubleSided?: boolean;
  extensions?: Record<string, unknown>;
}

export interface GLTFTexture {
  name?: string;
  source?: number;
  sampler?: number;
}

export interface GLTFImage {
  name?: string;
  uri?: string;
  mimeType?: string;
  bufferView?: number;
}

export interface GLTFSampler {
  name?: string;
  magFilter?: number;
  minFilter?: number;
  wrapS?: number;
  wrapT?: number;
}

export interface GLTFAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4' | 'MAT2' | 'MAT3' | 'MAT4' | string;
  max?: number[];
  min?: number[];
  sparse?: unknown;
}

export interface GLTFBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
  target?: number;
}

export interface GLTFBuffer {
  uri?: string;
  byteLength: number;
}

export const GLTF_COMPONENT_TYPE = {
  BYTE: 5120,
  UNSIGNED_BYTE: 5121,
  SHORT: 5122,
  UNSIGNED_SHORT: 5123,
  UNSIGNED_INT: 5125,
  FLOAT: 5126,
} as const;
