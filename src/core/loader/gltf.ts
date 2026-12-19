import { AnimationClip, type AnimationInterpolation, type AnimationTrack } from '../animation/AnimationClip';
import { Geometry } from '../buffer/Geometry';
import type { TextureOptions } from '../gpu/Texture';
import { Texture } from '../gpu/Texture';
import type { Material } from '../material/Material';
import { Mat4 } from '../math/Mat4';
import { quaternionToEulerXYZ } from '../math/quaternion';
import { Vec3 } from '../math/Vec3';
import { Mesh } from '../scene/Mesh';
import { Object3D } from '../scene/Object3D';
import type { Scene } from '../scene/Scene';
import { Skeleton } from '../scene/Skeleton';
import { SkinnedMesh } from '../scene/SkinnedMesh';
import { isGLB, parseGLB } from './glb';
import { buildGeometryData, readAccessorFloats } from './gltfGeometry';
import { createGLTFMaterial } from './gltfMaterial';
import type { GLTFDocument, GLTFImage, GLTFMaterial, GLTFNode, GLTFSampler } from './gltfTypes';

/** Raw image payload handed to a custom `decodeImage` callback. */
export type GLTFImageInput =
  | {
      kind: 'bufferView';
      imageIndex: number;
      name?: string;
      bytes: Uint8Array;
      mimeType: string;
    }
  | {
      kind: 'uri';
      imageIndex: number;
      name?: string;
      /** URI exactly as written in the document (may be relative or a data URI). */
      uri: string;
      /** URI resolved against the document base URL, ready to fetch. */
      resolvedUri: string;
    };

export type GLTFImageDecoder = (input: GLTFImageInput) => Promise<GPUCopyExternalImageSource>;

export interface GLTFLoaderOptions {
  /** Scene index to instantiate. Defaults to the document's default scene, or 0. */
  scene?: number;
  /** Base URL for resolving relative buffer/image URIs. Defaults to the directory of the given URL (or `''` for in-memory sources). */
  baseUrl?: string;
  /** Custom fetch implementation used for the document, external buffers and external images. */
  fetch?: typeof fetch;
  /** Custom image decoder; receives raw bytes or a resolved URI and returns an image source for `Texture.fromSource`. */
  decodeImage?: GLTFImageDecoder;
  /** Override material creation (e.g. to supply custom shaders). */
  createMaterial?: (material: GLTFMaterial | undefined, textures: readonly (Texture | null)[]) => Material;
  /** Whether loaded meshes cast shadows. Defaults to true. */
  castShadow?: boolean;
}

export interface GLTFAsset {
  /** Top-level scene nodes (the scene hierarchy is preserved; each node's local transform is kept intact). */
  readonly roots: Object3D[];
  /** Meshes for every primitive of every instantiated node (`SkinnedMesh` when the node has a skin), parented under their node objects. */
  readonly meshes: Mesh[];
  /** Materials created for the document plus an implicit default material when one was needed. */
  readonly materials: Material[];
  /** GPU textures created for the document's `textures` entries. */
  readonly textures: Texture[];
  /** Unique geometries (shared by nodes referencing the same glTF mesh). */
  readonly geometries: Geometry[];
  /** Animation clips built from the document's `animations` (tracks target the instantiated node objects). */
  readonly animations: AnimationClip[];
  /** Name of the instantiated scene, if present. */
  readonly sceneName: string | undefined;
  /** Adds every loaded scene root (and thus its hierarchy) to the given scene. */
  addTo(scene: Scene): GLTFAsset;
  /** Releases all GPU buffers and textures owned by this asset. */
  destroy(): void;
}

const SUPPORTED_EXTENSIONS = new Set(['KHR_materials_unlit']);
const WRAP_CLAMP_TO_EDGE = 33071;
const WRAP_MIRRORED_REPEAT = 33648;
const FILTER_NEAREST = 9728;

function defaultBaseUrl(url: string): string {
  const slash = url.lastIndexOf('/');
  return slash >= 0 ? url.slice(0, slash + 1) : '';
}

function resolveUri(uri: string, baseUrl: string): string {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(uri)) return uri;
  return baseUrl + uri;
}

function toUint8Array(data: ArrayBuffer | Uint8Array): Uint8Array {
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

function validateDocument(doc: GLTFDocument): void {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('[wgsl-engine] Invalid glTF: JSON root must be an object.');
  }
  const version = doc.asset?.version;
  if (version !== undefined && !version.startsWith('2')) {
    throw new Error(`[wgsl-engine] Unsupported glTF version "${version}"; only 2.x is supported.`);
  }
  for (const extension of doc.extensionsRequired ?? []) {
    if (!SUPPORTED_EXTENSIONS.has(extension)) {
      throw new Error(`[wgsl-engine] glTF requires unsupported extension "${extension}".`);
    }
  }
}

async function fetchBytes(fetcher: typeof fetch, uri: string, what: string): Promise<Uint8Array> {
  const response = await fetcher(uri);
  if (!response.ok) {
    throw new Error(`[wgsl-engine] Failed to load glTF ${what} "${uri}" (HTTP ${response.status}).`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

async function loadBuffers(
  doc: GLTFDocument,
  binaryChunk: Uint8Array | null,
  baseUrl: string,
  fetcher: typeof fetch,
): Promise<Uint8Array[]> {
  const defs = doc.buffers ?? [];
  const buffers: Uint8Array[] = [];
  for (let i = 0; i < defs.length; i++) {
    const def = defs[i]!;
    if (def.uri === undefined) {
      if (i !== 0 || !binaryChunk) {
        throw new Error(`[wgsl-engine] glTF buffer ${i} has no uri and no GLB binary chunk is available.`);
      }
      if (binaryChunk.byteLength < def.byteLength) {
        throw new Error(
          `[wgsl-engine] GLB binary chunk is shorter than buffer 0 declares (${binaryChunk.byteLength} < ${def.byteLength}).`,
        );
      }
      buffers.push(binaryChunk);
      continue;
    }
    const uri = resolveUri(def.uri, baseUrl);
    const bytes = await fetchBytes(fetcher, uri, 'buffer');
    if (bytes.byteLength < def.byteLength) {
      throw new Error(
        `[wgsl-engine] glTF buffer ${i} "${uri}" is shorter than declared (${bytes.byteLength} < ${def.byteLength}).`,
      );
    }
    buffers.push(bytes);
  }
  return buffers;
}

function defaultDecodeImage(input: GLTFImageInput, fetcher: typeof fetch): Promise<GPUCopyExternalImageSource> {
  if (input.kind === 'bufferView') {
    if (typeof createImageBitmap !== 'function') {
      throw new Error('[wgsl-engine] Cannot decode embedded glTF images: createImageBitmap is unavailable.');
    }
    const blob = new Blob([input.bytes as unknown as BlobPart], { type: input.mimeType });
    return createImageBitmap(blob) as unknown as Promise<GPUCopyExternalImageSource>;
  }
  return (async () => {
    if (typeof createImageBitmap !== 'function') {
      throw new Error('[wgsl-engine] Cannot decode glTF images: createImageBitmap is unavailable.');
    }
    const response = await fetcher(input.resolvedUri);
    if (!response.ok) {
      throw new Error(`[wgsl-engine] Failed to load glTF image "${input.resolvedUri}" (HTTP ${response.status}).`);
    }
    return (await createImageBitmap(await response.blob())) as unknown as GPUCopyExternalImageSource;
  })();
}

function imageBytes(doc: GLTFDocument, buffers: readonly Uint8Array[], image: GLTFImage, imageIndex: number): Uint8Array {
  const bufferView = doc.bufferViews?.[image.bufferView!];
  if (!bufferView) {
    throw new Error(`[wgsl-engine] glTF bufferView ${image.bufferView} is missing (image ${imageIndex}).`);
  }
  const buffer = buffers[bufferView.buffer];
  if (!buffer) {
    throw new Error(`[wgsl-engine] glTF buffer ${bufferView.buffer} is missing (image ${imageIndex}).`);
  }
  const start = bufferView.byteOffset ?? 0;
  const end = start + bufferView.byteLength;
  if (end > buffer.byteLength) {
    throw new Error(
      `[wgsl-engine] glTF image ${imageIndex} bufferView ${image.bufferView} overruns buffer ${bufferView.buffer} (${end} > ${buffer.byteLength}).`,
    );
  }
  return buffer.subarray(start, end);
}

function wrapMode(value: number | undefined): GPUAddressMode {
  if (value === WRAP_CLAMP_TO_EDGE) return 'clamp-to-edge';
  if (value === WRAP_MIRRORED_REPEAT) return 'mirror-repeat';
  return 'repeat';
}

function filterMode(value: number | undefined): GPUFilterMode {
  return value === FILTER_NEAREST ? 'nearest' : 'linear';
}

function textureOptions(sampler: GLTFSampler | undefined, label: string): TextureOptions {
  return {
    label,
    magFilter: filterMode(sampler?.magFilter),
    minFilter: filterMode(sampler?.minFilter),
    addressModeU: wrapMode(sampler?.wrapS),
    addressModeV: wrapMode(sampler?.wrapT),
    flipY: false,
  };
}

const scratchPosition = new Vec3();
const scratchRotation = new Vec3();
const scratchScale = new Vec3();

function createNodeObject(node: GLTFNode): Object3D {
  const object = new Object3D();
  object.name = node.name ?? '';
  if (node.matrix) {
    if (node.matrix.length !== 16) {
      throw new Error(`[wgsl-engine] glTF node matrix must have 16 elements, got ${node.matrix.length}.`);
    }
    scratchMatrix.elements.set(node.matrix);
    scratchMatrix.decompose(scratchPosition, scratchRotation, scratchScale);
    object.position.copy(scratchPosition);
    object.rotation.copy(scratchRotation);
    object.scale.copy(scratchScale);
  } else {
    const t = node.translation ?? [0, 0, 0];
    const r = node.rotation ?? [0, 0, 0, 1];
    const s = node.scale ?? [1, 1, 1];
    const x = r[0] ?? 0;
    const y = r[1] ?? 0;
    const z = r[2] ?? 0;
    const w = r[3] ?? 1;
    const length = Math.hypot(x, y, z, w);
    if (length > 0) {
      quaternionToEulerXYZ(x / length, y / length, z / length, w / length, object.rotation);
    } else {
      object.rotation.set(0, 0, 0);
    }
    object.position.set(t[0] ?? 0, t[1] ?? 0, t[2] ?? 0);
    object.scale.set(s[0] ?? 1, s[1] ?? 1, s[2] ?? 1);
  }
  object.updateMatrix();
  return object;
}

const scratchMatrix = new Mat4();

/**
 * Loads a glTF 2.0 asset (`.glb` binary or `.gltf` JSON, including external
 * buffers/images and data URIs) and instantiates one scene as an engine
 * `Object3D` hierarchy: node transforms are preserved, skinned nodes become
 * `SkinnedMesh` instances driven by a `Skeleton`, and `animations` become
 * `AnimationClip`s targeting the instantiated nodes.
 */
export async function loadGLTF(
  device: GPUDevice | null,
  source: string | ArrayBuffer | Uint8Array,
  options: GLTFLoaderOptions = {},
): Promise<GLTFAsset> {
  const fetcher: typeof fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  let bytes: Uint8Array;
  let baseUrl: string;
  if (typeof source === 'string') {
    bytes = await fetchBytes(fetcher, source, 'document');
    baseUrl = options.baseUrl ?? defaultBaseUrl(source);
  } else {
    bytes = toUint8Array(source);
    baseUrl = options.baseUrl ?? '';
  }

  let doc: GLTFDocument;
  let binaryChunk: Uint8Array | null = null;
  if (isGLB(bytes)) {
    const parsed = parseGLB(bytes);
    doc = parsed.json;
    binaryChunk = parsed.binaryChunk;
  } else {
    let text: string;
    try {
      text = new TextDecoder().decode(bytes);
    } catch (error) {
      throw new Error(`[wgsl-engine] Failed to decode glTF JSON: ${(error as Error).message}`);
    }
    try {
      doc = JSON.parse(text) as GLTFDocument;
    } catch (error) {
      throw new Error(`[wgsl-engine] Failed to parse glTF JSON: ${(error as Error).message}`);
    }
  }
  validateDocument(doc);

  const buffers = await loadBuffers(doc, binaryChunk, baseUrl, fetcher);
  const decodeImage = options.decodeImage ?? ((input: GLTFImageInput) => defaultDecodeImage(input, fetcher));
  const createMaterial = options.createMaterial ?? createGLTFMaterial;

  const geometries: Geometry[] = [];
  const gltfTextures: (Texture | null)[] = [];
  const decodedImages = new Map<number, Promise<GPUCopyExternalImageSource>>();

  const decodeImageIndex = (imageIndex: number): Promise<GPUCopyExternalImageSource> => {
    let pending = decodedImages.get(imageIndex);
    if (!pending) {
      pending = (async () => {
        const image = doc.images?.[imageIndex];
        if (!image) {
          throw new Error(`[wgsl-engine] glTF image ${imageIndex} is missing.`);
        }
        if (image.bufferView !== undefined) {
          if (!image.mimeType) {
            throw new Error(`[wgsl-engine] glTF image ${imageIndex} uses a bufferView but has no mimeType.`);
          }
          const data = imageBytes(doc, buffers, image, imageIndex);
          return decodeImage({ kind: 'bufferView', imageIndex, name: image.name, bytes: data, mimeType: image.mimeType });
        }
        if (image.uri !== undefined) {
          return decodeImage({
            kind: 'uri',
            imageIndex,
            name: image.name,
            uri: image.uri,
            resolvedUri: resolveUri(image.uri, baseUrl),
          });
        }
        throw new Error(`[wgsl-engine] glTF image ${imageIndex} has neither uri nor bufferView.`);
      })();
      decodedImages.set(imageIndex, pending);
    }
    return pending;
  };

  try {
    for (let i = 0; i < (doc.textures ?? []).length; i++) {
      const def = doc.textures![i]!;
      if (def.source === undefined) {
        gltfTextures.push(null);
        continue;
      }
      const image = await decodeImageIndex(def.source);
      const sampler = def.sampler !== undefined ? doc.samplers?.[def.sampler] : undefined;
      gltfTextures.push(Texture.fromSource(device, image, textureOptions(sampler, `gltf:texture-${i}`)));
    }
  } finally {
    for (const pending of decodedImages.values()) {
      try {
        const image = await pending;
        const closable = image as unknown as { close?: () => void };
        closable.close?.();
      } catch {
        // Decode failures are surfaced when the texture is awaited above.
      }
    }
  }

  const indexedMaterials: Material[] = [];
  const allMaterials: Material[] = [];
  let defaultMaterial: Material | null = null;
  const materialFor = (index: number | undefined): Material => {
    if (index !== undefined) {
      const existing = indexedMaterials[index];
      if (existing) return existing;
    }
    if (!defaultMaterial) {
      defaultMaterial = createMaterial(undefined, gltfTextures);
      allMaterials.push(defaultMaterial);
    }
    return defaultMaterial;
  };
  for (const def of doc.materials ?? []) {
    const material = createMaterial(def, gltfTextures);
    indexedMaterials.push(material);
    allMaterials.push(material);
  }

  const geometryCache = new Map<number, Geometry[]>();
  const geometriesForMesh = (meshIndex: number): Geometry[] => {
    const cached = geometryCache.get(meshIndex);
    if (cached) return cached;
    const meshDef = doc.meshes?.[meshIndex];
    if (!meshDef) {
      throw new Error(`[wgsl-engine] glTF mesh ${meshIndex} is missing.`);
    }
    const list = meshDef.primitives.map((primitive, primitiveIndex) => {
      const data = buildGeometryData(primitive, doc, buffers);
      const geometry = new Geometry(device, {
        vertices: data.vertices,
        indices: data.indices,
        skinData: data.skinData ?? null,
        label: `gltf:mesh-${meshIndex}-primitive-${primitiveIndex}`,
      });
      geometries.push(geometry);
      return geometry;
    });
    geometryCache.set(meshIndex, list);
    return list;
  };

  const nodes = doc.nodes ?? [];
  const scenes = doc.scenes ?? [];
  let rootNodes: number[];
  let sceneName: string | undefined;
  if (scenes.length > 0) {
    const sceneIndex = options.scene ?? doc.scene ?? 0;
    const sceneDef = scenes[sceneIndex];
    if (!sceneDef) {
      throw new Error(`[wgsl-engine] glTF scene ${sceneIndex} is out of range (0..${scenes.length - 1}).`);
    }
    rootNodes = sceneDef.nodes ?? [];
    sceneName = sceneDef.name;
  } else {
    const childNodes = new Set<number>();
    for (const node of nodes) for (const child of node.children ?? []) childNodes.add(child);
    rootNodes = nodes.map((_, index) => index).filter((index) => !childNodes.has(index));
  }

  const meshes: Mesh[] = [];
  const animations: AnimationClip[] = [];
  const nodeObjects = new Map<number, Object3D>();
  let roots: Object3D[] = [];
  let textures: Texture[] = [];

  try {
    const orderedNodeIndices: number[] = [];
    const visited = new Set<number>();
    const visitNode = (nodeIndex: number): void => {
      const nodeDef = nodes[nodeIndex];
      if (!nodeDef) {
        throw new Error(`[wgsl-engine] glTF node ${nodeIndex} is missing.`);
      }
      if (visited.has(nodeIndex)) {
        throw new Error(`[wgsl-engine] glTF node hierarchy references node ${nodeIndex} more than once (cycle or shared node).`);
      }
      visited.add(nodeIndex);
      orderedNodeIndices.push(nodeIndex);
      for (const child of nodeDef.children ?? []) visitNode(child);
    };
    for (const root of rootNodes) visitNode(root);

    // Pass 1: one Object3D per instantiated node with its local transform.
    for (const nodeIndex of orderedNodeIndices) {
      nodeObjects.set(nodeIndex, createNodeObject(nodes[nodeIndex]!));
    }
    // Pass 2: parent/child links.
    for (const nodeIndex of orderedNodeIndices) {
      const nodeDef = nodes[nodeIndex]!;
      const object = nodeObjects.get(nodeIndex)!;
      for (const child of nodeDef.children ?? []) object.add(nodeObjects.get(child)!);
    }
    roots = rootNodes.map((nodeIndex) => nodeObjects.get(nodeIndex)!);

    // Pass 3: skeletons (cached per glTF skin index).
    const skinCache = new Map<number, Skeleton>();
    const skeletonForSkin = (skinIndex: number): Skeleton => {
      const cached = skinCache.get(skinIndex);
      if (cached) return cached;
      const skinDef = doc.skins?.[skinIndex];
      if (!skinDef) {
        throw new Error(`[wgsl-engine] glTF skin ${skinIndex} is missing.`);
      }
      const bones: Object3D[] = [];
      for (const jointNode of skinDef.joints ?? []) {
        const bone = nodeObjects.get(jointNode);
        if (!bone) {
          throw new Error(
            `[wgsl-engine] glTF skin ${skinIndex} references joint node ${jointNode} outside the instantiated scene.`,
          );
        }
        bones.push(bone);
      }
      let boneInverses: Mat4[];
      if (skinDef.inverseBindMatrices !== undefined) {
        const floats = readAccessorFloats(doc, buffers, skinDef.inverseBindMatrices);
        if (floats.length !== bones.length * 16) {
          throw new Error(
            `[wgsl-engine] glTF skin ${skinIndex} inverseBindMatrices count (${floats.length}) does not match ${bones.length} joints × 16.`,
          );
        }
        boneInverses = [];
        for (let i = 0; i < bones.length; i++) {
          const inverse = new Mat4();
          inverse.elements.set(floats.subarray(i * 16, i * 16 + 16));
          boneInverses.push(inverse);
        }
      } else {
        boneInverses = bones.map(() => new Mat4());
      }
      const skeleton = new Skeleton(bones, boneInverses);
      skinCache.set(skinIndex, skeleton);
      return skeleton;
    };

    // Pass 4: mesh primitives attached to their node objects.
    for (const nodeIndex of orderedNodeIndices) {
      const nodeDef = nodes[nodeIndex]!;
      if (nodeDef.mesh === undefined) continue;
      const meshDef = doc.meshes?.[nodeDef.mesh];
      if (!meshDef) {
        throw new Error(`[wgsl-engine] glTF mesh ${nodeDef.mesh} is missing.`);
      }
      const meshGeometries = geometriesForMesh(nodeDef.mesh);
      const skeleton = nodeDef.skin !== undefined ? skeletonForSkin(nodeDef.skin) : null;
      for (let i = 0; i < meshGeometries.length; i++) {
        const primitive = meshDef.primitives[i]!;
        const geometry = meshGeometries[i]!;
        if (skeleton) {
          if (!geometry.skinData) {
            throw new Error(
              `[wgsl-engine] glTF node ${nodeIndex} has skin ${nodeDef.skin} but mesh ${nodeDef.mesh} primitive ${i} has no JOINTS_0/WEIGHTS_0 attributes.`,
            );
          }
          const skinData = geometry.skinData;
          for (let v = 0; v < geometry.vertexCount; v++) {
            const offset = v * 8;
            for (let c = 0; c < 4; c++) {
              if (skinData[offset + 4 + c]! <= 0) continue;
              const joint = skinData[offset + c]!;
              if (joint >= skeleton.boneCount) {
                throw new Error(
                  `[wgsl-engine] glTF mesh ${nodeDef.mesh} primitive ${i} references joint index ${joint} but skin ${nodeDef.skin} only has ${skeleton.boneCount} joints.`,
                );
              }
            }
          }
        } else if (geometry.skinData) {
          throw new Error(
            `[wgsl-engine] glTF mesh ${nodeDef.mesh} primitive ${i} has skinning attributes but node ${nodeIndex} has no skin.`,
          );
        }
        const material = materialFor(primitive.material);
        const mesh = skeleton
          ? new SkinnedMesh(geometry, material, skeleton)
          : new Mesh(geometry, material);
        mesh.castShadow = options.castShadow ?? true;
        nodeObjects.get(nodeIndex)!.add(mesh);
        meshes.push(mesh);
      }
    }

    animations.push(...buildAnimations(doc, buffers, nodeObjects));
    textures = gltfTextures.filter((texture): texture is Texture => texture !== null);
  } catch (error) {
    for (const geometry of geometries) geometry.destroy();
    for (const pendingTexture of gltfTextures) pendingTexture?.destroy();
    throw error;
  }

  const asset: GLTFAsset = {
    roots,
    meshes,
    materials: allMaterials,
    textures,
    geometries,
    animations,
    sceneName,
    addTo(scene: Scene): GLTFAsset {
      for (const root of roots) scene.add(root);
      return asset;
    },
    destroy(): void {
      for (const geometry of geometries) geometry.destroy();
      for (const texture of textures) texture.destroy();
    },
  };
  return asset;
}

function buildAnimations(
  doc: GLTFDocument,
  buffers: readonly Uint8Array[],
  nodeObjects: ReadonlyMap<number, Object3D>,
): AnimationClip[] {
  const clips: AnimationClip[] = [];
  const defs = doc.animations ?? [];
  for (let a = 0; a < defs.length; a++) {
    const def = defs[a]!;
    const name = def.name ?? `animation-${a}`;
    const channels = def.channels ?? [];
    const samplers = def.samplers ?? [];
    const tracks: AnimationTrack[] = [];
    for (let c = 0; c < channels.length; c++) {
      const channel = channels[c]!;
      const target = channel.target;
      const path = target?.path;
      if (
        !target ||
        target.node === undefined ||
        (path !== 'translation' && path !== 'rotation' && path !== 'scale')
      ) {
        continue;
      }
      const nodeObject = nodeObjects.get(target.node);
      if (!nodeObject) continue;
      const samplerDef = samplers[channel.sampler];
      if (!samplerDef) {
        throw new Error(
          `[wgsl-engine] glTF animation "${name}" channel ${c} references missing sampler ${channel.sampler}.`,
        );
      }
      const inputAccessor = doc.accessors?.[samplerDef.input];
      if (!inputAccessor) {
        throw new Error(`[wgsl-engine] glTF accessor ${samplerDef.input} is missing (animation "${name}" channel ${c}).`);
      }
      if (inputAccessor.type !== 'SCALAR') {
        throw new Error(
          `[wgsl-engine] glTF animation "${name}" input accessor ${samplerDef.input} must be SCALAR, got ${inputAccessor.type}.`,
        );
      }
      const times = readAccessorFloats(doc, buffers, samplerDef.input);
      if (times.length === 0) continue;
      const interpolation = (samplerDef.interpolation ?? 'LINEAR') as AnimationInterpolation;
      if (interpolation !== 'STEP' && interpolation !== 'LINEAR' && interpolation !== 'CUBICSPLINE') {
        throw new Error(
          `[wgsl-engine] glTF animation "${name}" uses unsupported interpolation "${String(samplerDef.interpolation)}".`,
        );
      }
      const outputAccessor = doc.accessors?.[samplerDef.output];
      if (!outputAccessor) {
        throw new Error(`[wgsl-engine] glTF accessor ${samplerDef.output} is missing (animation "${name}" channel ${c}).`);
      }
      const expectedType = path === 'rotation' ? 'VEC4' : 'VEC3';
      if (outputAccessor.type !== expectedType) {
        throw new Error(
          `[wgsl-engine] glTF animation "${name}" output accessor ${samplerDef.output} must be ${expectedType} for ${path}, got ${outputAccessor.type}.`,
        );
      }
      const values = readAccessorFloats(doc, buffers, samplerDef.output);
      const expected = times.length * (path === 'rotation' ? 4 : 3) * (interpolation === 'CUBICSPLINE' ? 3 : 1);
      if (values.length !== expected) {
        throw new Error(
          `[wgsl-engine] glTF animation "${name}" channel ${c} output length ${values.length} does not match ${times.length} keys of ${expectedType} (${interpolation}).`,
        );
      }
      tracks.push({ target: nodeObject, path, interpolation, times, values });
    }
    clips.push(new AnimationClip(name, tracks));
  }
  return clips;
}
