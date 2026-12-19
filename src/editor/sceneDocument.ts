import type { Geometry } from '../core/buffer/Geometry';
import type { PrimitiveGeometrySource } from '../core/buffer/Geometry';
import { createBoxGeometry } from '../core/buffer/primitives/box';
import { createPlaneGeometry } from '../core/buffer/primitives/plane';
import { createSphereGeometry } from '../core/buffer/primitives/sphere';
import type { Camera } from '../core/camera/Camera';
import { PerspectiveCamera } from '../core/camera/PerspectiveCamera';
import type {
  BlendMode,
  BlendState,
  CullMode,
  DepthCompare,
  FrontFace,
  Material,
  MaterialParams,
  StencilState,
} from '../core/material/Material';
import {
  BasicMaterial,
  BlinnPhongMaterial,
  LambertMaterial,
  PbrMaterial,
  basicDefinition,
  blinnPhongDefinition,
  lambertDefinition,
  pbrDefinition,
} from '../core/material/materials';
import type { ColorValue } from '../core/math/Color';
import { colorToRgb } from '../core/math/Color';
import type { Vec3 } from '../core/math/Vec3';
import { Fog, type FogMode } from '../core/scene/Fog';
import { Group } from '../core/scene/Group';
import { InstancedMesh } from '../core/scene/InstancedMesh';
import {
  AmbientLight,
  DirectionalLight,
  PointLight,
  SpotLight,
  type AmbientLightOptions,
  type DirectionalLightOptions,
  type PointLightOptions,
  type SpotLightOptions,
} from '../core/scene/Light';
import { Mesh } from '../core/scene/Mesh';
import type { Object3D } from '../core/scene/Object3D';
import type { Scene, SceneLight } from '../core/scene/Scene';
import { SkinnedMesh } from '../core/scene/SkinnedMesh';
import { Terrain } from '../core/terrain/Terrain';
import type { TerrainColorFn } from '../core/terrain/TerrainGeometry';
import type { ComponentInstance, ComponentParams, ParamValue } from '../components/types';

/** Version written into scene documents (v1 documents remain readable). */
export const SCENE_DOCUMENT_VERSION = 2;
const MIN_SCENE_DOCUMENT_VERSION = 1;

export type SceneVec3 = [number, number, number];
export type SceneColor = [number, number, number];

export interface SceneTransformDocument {
  /** Local position. */
  position: SceneVec3;
  /** Local Euler angles in radians (X → Y → Z, matching `Mat4.compose`). */
  rotation: SceneVec3;
  /** Local scale. */
  scale: SceneVec3;
}

export type MaterialType = 'basic' | 'lambert' | 'blinn-phong' | 'pbr';

/** Serialized state of a built-in, untextured material. */
export interface MaterialDocument {
  type: MaterialType;
  color: SceneColor;
  opacity: number;
  transparent: boolean;
  depthWrite: boolean;
  cullMode: CullMode;
  frontFace: FrontFace;
  blendMode: BlendMode;
  blend?: Partial<BlendState>;
  depthCompare: DepthCompare;
  depthBias: [number, number, number];
  stencil?: StencilState;
  shininess: number;
  normalScale: [number, number];
  uvScale: number;
  metallic: number;
  roughness: number;
  occlusionStrength: number;
  emissive: SceneColor;
  fog: boolean;
}

export interface TerrainDocument {
  columns: number;
  rows: number;
  width: number;
  depth: number;
  heightScale: number;
  chunksX: number;
  chunksZ: number;
  lodLevels: number;
  lodDistances: number[];
  /** Explicit skirt depth, or null when derived per chunk. */
  skirt: number | null;
  lodEnabled: boolean;
  /** Palette id returned by `SerializeSceneOptions.terrainColorAt`, or null when there is no color callback. */
  colorAt: string | null;
  /** Base64 of little-endian Float32 raw height samples (`columns * rows` values). */
  heights: string;
}

export interface TransformNodeDocument {
  name: string;
  transform: SceneTransformDocument;
  visible: boolean;
}

export interface MeshNodeDocument extends TransformNodeDocument {
  type: 'mesh';
  castShadow: boolean;
  geometry: PrimitiveGeometrySource;
  material: MaterialDocument;
}

export interface TerrainNodeDocument extends TransformNodeDocument {
  type: 'terrain';
  castShadow: boolean;
  material: MaterialDocument;
  terrain: TerrainDocument;
}

export interface GroupNodeDocument extends TransformNodeDocument {
  type: 'group';
  children: SceneNodeDocument[];
}

export interface ComponentNodeDocument {
  type: 'component';
  id: string;
  templateId: string;
  /** Template version at serialization time; omitted for legacy/unversioned instances. */
  templateVersion?: number;
  name?: string;
  position: SceneVec3;
  /** Rotation around +Y in radians. */
  rotationY: number;
  scale: number;
  tint?: SceneColor;
  /** Partial parameter overrides on top of template defaults. */
  params?: ComponentParams;
  tags?: string[];
}

export type SceneNodeDocument = GroupNodeDocument | MeshNodeDocument | TerrainNodeDocument;

export interface AmbientLightDocument {
  type: 'ambient';
  name: string;
  color: SceneColor;
  intensity: number;
}

export interface DirectionalLightDocument {
  type: 'directional';
  name: string;
  direction: SceneVec3;
  color: SceneColor;
  intensity: number;
  castShadow: boolean;
  shadowMapSize: number;
  shadowExtent: number;
  shadowBias: number;
  shadowNormalBias: number;
  shadowStrength: number;
  shadowSoftness: number;
}

export interface PointLightDocument {
  type: 'point';
  name: string;
  position: SceneVec3;
  color: SceneColor;
  intensity: number;
  range: number;
  decay: number;
  castShadow: boolean;
  shadowMapSize: number;
  shadowBias: number;
  shadowNormalBias: number;
  shadowStrength: number;
  shadowSoftness: number;
}

export interface SpotLightDocument {
  type: 'spot';
  name: string;
  position: SceneVec3;
  direction: SceneVec3;
  color: SceneColor;
  intensity: number;
  range: number;
  decay: number;
  angle: number;
  penumbra: number;
  castShadow: boolean;
  shadowMapSize: number;
  shadowBias: number;
  shadowNormalBias: number;
  shadowStrength: number;
  shadowSoftness: number;
}

export type SceneLightDocument =
  | AmbientLightDocument
  | DirectionalLightDocument
  | PointLightDocument
  | SpotLightDocument;

export interface FogDocument {
  color: SceneColor;
  mode: FogMode;
  near: number;
  far: number;
  density: number;
}

export interface CameraDocument {
  position: SceneVec3;
  target: SceneVec3;
  up: SceneVec3;
  near: number;
  far: number;
  /** Vertical field of view in degrees; present for perspective cameras. */
  fov?: number;
}

export interface SceneDocument {
  version: typeof SCENE_DOCUMENT_VERSION;
  camera: CameraDocument | null;
  fog: FogDocument | null;
  lights: SceneLightDocument[];
  nodes: SceneNodeDocument[];
  /** Component instances (sceneDocument v2); optional when reading v1 documents. */
  components?: ComponentNodeDocument[];
}

export interface SerializeSceneOptions {
  /** Camera whose view state is stored in `camera`. */
  camera?: Camera;
  /** Objects skipped together with their subtrees (editor gizmos, helpers, markers). */
  ignore?: readonly Object3D[];
  /** Component instances stored in `components` (sceneDocument v2). */
  components?: readonly ComponentInstance[];
  /** Returns a palette id for terrains that use a `colorAt` callback; required to serialize such terrains. */
  terrainColorAt?: (terrain: Terrain) => string | undefined;
  /** Overrides geometry source detection for a mesh, e.g. to serialize custom geometry. */
  geometry?: (mesh: Mesh) => PrimitiveGeometrySource | undefined;
}

export interface DeserializeSceneOptions {
  /** Pass the WebGPU device, or null for the WebGL fallback. */
  device: GPUDevice | null;
  /** Resolves palette ids stored on terrain nodes back to `colorAt` callbacks. */
  terrainColorAt?: (id: string, node: TerrainNodeDocument) => TerrainColorFn | undefined;
}

export interface DeserializedScene {
  children: Object3D[];
  lights: SceneLight[];
  fog: Fog | null;
  camera: CameraDocument | null;
  terrains: Terrain[];
  meshes: Mesh[];
  /** Component instances decoded from v2 `components` (empty for v1 documents). */
  components: ComponentInstance[];
  /** Adds the decoded children, lights and fog to `scene` (and applies the camera when provided). */
  applyTo(scene: Scene, options?: { camera?: Camera }): void;
}

function tuple3(values: ArrayLike<number>): SceneColor {
  return [values[0], values[1], values[2]];
}

function vec3Tuple(vector: Vec3): SceneVec3 {
  return [vector.x, vector.y, vector.z];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readVec3(value: unknown, label: string): SceneVec3 {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    typeof value[0] !== 'number' || !Number.isFinite(value[0]) ||
    typeof value[1] !== 'number' || !Number.isFinite(value[1]) ||
    typeof value[2] !== 'number' || !Number.isFinite(value[2])
  ) {
    throw new Error(`[wgsl-engine] Scene document ${label} must be an array of three finite numbers.`);
  }
  return [value[0], value[1], value[2]];
}

function readOptionalColor(value: unknown, label: string): SceneColor | undefined {
  if (value === undefined || value === null) return undefined;
  return readVec3(value, label);
}

function readFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`[wgsl-engine] Scene document ${label} must be a finite number, got ${String(value)}.`);
  }
  return value;
}

function readPositiveNumber(value: unknown, label: string): number {
  const number = readFiniteNumber(value, label);
  if (number <= 0) {
    throw new Error(`[wgsl-engine] Scene document ${label} must be a positive number, got ${number}.`);
  }
  return number;
}

function readInteger(value: unknown, label: string, minimum: number): number {
  const number = readFiniteNumber(value, label);
  if (!Number.isInteger(number) || number < minimum) {
    throw new Error(`[wgsl-engine] Scene document ${label} must be an integer >= ${minimum}, got ${number}.`);
  }
  return number;
}

function readOptionalNumber(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  return readFiniteNumber(value, label);
}

function readOptionalBoolean(value: unknown, label: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  return readBoolean(value, label, false);
}

function readString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`[wgsl-engine] Scene document ${label} must be a string.`);
  }
  return value;
}

function readBoolean(value: unknown, label: string, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') {
    throw new Error(`[wgsl-engine] Scene document ${label} must be a boolean.`);
  }
  return value;
}

function encodeFloat32Base64(values: Float32Array): string {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < values.length; i++) view.setFloat32(i * 4, values[i], true);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function decodeFloat32Base64(text: string): Float32Array {
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    throw new Error('[wgsl-engine] Scene document terrain heights are not valid base64.');
  }
  if (binary.length % 4 !== 0) {
    throw new Error(
      `[wgsl-engine] Scene document terrain heights byte length must be a multiple of 4, got ${binary.length}.`,
    );
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const values = new Float32Array(bytes.length / 4);
  for (let i = 0; i < values.length; i++) values[i] = view.getFloat32(i * 4, true);
  return values;
}

/** Serializes a built-in, untextured material into a plain JSON document. */
export function materialToDocument(material: Material): MaterialDocument {
  if (
    material.map ||
    material.normalMap ||
    material.metallicRoughnessMap ||
    material.emissiveMap ||
    material.occlusionMap
  ) {
    throw new Error(
      `[wgsl-engine] Scene document cannot serialize material "${material.definition.name}" with textures.`,
    );
  }
  let type: MaterialType;
  if (material.definition === basicDefinition) type = 'basic';
  else if (material.definition === lambertDefinition) type = 'lambert';
  else if (material.definition === blinnPhongDefinition) type = 'blinn-phong';
  else if (material.definition === pbrDefinition) type = 'pbr';
  else {
    throw new Error(
      `[wgsl-engine] Scene document does not support custom material definition "${material.definition.name}".`,
    );
  }
  const normalScale = material.normalScale;
  const doc: MaterialDocument = {
    type,
    color: tuple3(material.color),
    opacity: material.opacity,
    transparent: material.transparent,
    depthWrite: material.depthWrite,
    cullMode: material.cullMode,
    frontFace: material.frontFace,
    blendMode: material.blendMode,
    depthCompare: material.depthCompare,
    depthBias: [material.depthBias, material.depthBiasSlopeScale, material.depthBiasClamp],
    shininess: material.shininess,
    normalScale: [normalScale[0], normalScale[1]],
    uvScale: material.uvScale,
    metallic: material.metallic,
    roughness: material.roughness,
    occlusionStrength: material.occlusionStrength,
    emissive: tuple3(material.emissive),
    fog: material.fog,
  };
  if (material.hasCustomBlend) doc.blend = { ...material.blend };
  if (material.hasCustomStencil) doc.stencil = material.stencil;
  return doc;
}

/** Reconstructs a built-in material from a scene document. */
export function materialFromDocument(doc: MaterialDocument): Material {
  if (!isRecord(doc)) {
    throw new Error('[wgsl-engine] Scene document material must be an object.');
  }
  const type = doc.type as unknown;
  if (type !== 'basic' && type !== 'lambert' && type !== 'blinn-phong' && type !== 'pbr') {
    throw new Error(`[wgsl-engine] Unknown scene document material type "${String(type)}".`);
  }
  const params: MaterialParams = {
    color: doc.color,
    opacity: doc.opacity,
    transparent: doc.transparent,
    depthWrite: doc.depthWrite,
    cullMode: doc.cullMode,
    frontFace: doc.frontFace,
    blendMode: doc.blendMode,
    blend: doc.blend ?? null,
    depthCompare: doc.depthCompare,
    stencil: doc.stencil ?? null,
    shininess: doc.shininess,
    normalScale: doc.normalScale,
    uvScale: doc.uvScale,
    metallic: doc.metallic,
    roughness: doc.roughness,
    occlusionStrength: doc.occlusionStrength,
    emissive: doc.emissive,
    fog: doc.fog,
  };
  if (doc.depthBias !== undefined) {
    const bias = readVec3(doc.depthBias, 'material depthBias');
    params.depthBias = bias[0];
    params.depthBiasSlopeScale = bias[1];
    params.depthBiasClamp = bias[2];
  }
  switch (type) {
    case 'basic':
      return new BasicMaterial(params);
    case 'lambert':
      return new LambertMaterial(params);
    case 'blinn-phong':
      return new BlinnPhongMaterial(params);
    default:
      return new PbrMaterial(params);
  }
}

/** Creates an independent copy of a built-in, untextured material. */
export function cloneMaterial(material: Material): Material {
  return materialFromDocument(materialToDocument(material));
}

/** Creates a built-in primitive geometry from its serialized source descriptor. */
export function geometryFromDocument(device: GPUDevice | null, doc: PrimitiveGeometrySource): Geometry {
  if (!isRecord(doc)) {
    throw new Error('[wgsl-engine] Scene document mesh geometry must be an object.');
  }
  switch (doc.kind) {
    case 'box': {
      const size = readPositiveNumber(doc.size, 'box.size');
      return createBoxGeometry(device, size, { colored: doc.colored ?? true });
    }
    case 'sphere': {
      const radius = readPositiveNumber(doc.radius, 'sphere.radius');
      const widthSegments = readInteger(doc.widthSegments, 'sphere.widthSegments', 3);
      const heightSegments = readInteger(doc.heightSegments, 'sphere.heightSegments', 2);
      return createSphereGeometry(device, radius, widthSegments, heightSegments);
    }
    case 'plane': {
      const width = readPositiveNumber(doc.width, 'plane.width');
      const height = readPositiveNumber(doc.height, 'plane.height');
      return createPlaneGeometry(device, width, height);
    }
    default:
      throw new Error(
        `[wgsl-engine] Unknown scene document geometry kind "${String((doc as { kind?: unknown }).kind)}".`,
      );
  }
}

function cloneGeometrySource(source: PrimitiveGeometrySource): PrimitiveGeometrySource {
  if (source.kind === 'box') {
    return { kind: 'box', size: source.size, ...(source.colored !== undefined ? { colored: source.colored } : {}) };
  }
  if (source.kind === 'sphere') {
    return {
      kind: 'sphere',
      radius: source.radius,
      widthSegments: source.widthSegments,
      heightSegments: source.heightSegments,
    };
  }
  return { kind: 'plane', width: source.width, height: source.height };
}

function readComponentParams(value: unknown, label: string): ComponentParams {
  if (!isRecord(value)) {
    throw new Error(`[wgsl-engine] Scene document ${label} params must be an object.`);
  }
  const params: ComponentParams = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'number') {
      if (!Number.isFinite(entry)) {
        throw new Error(`[wgsl-engine] Scene document ${label} params.${key} must be finite.`);
      }
      params[key] = entry;
    } else if (typeof entry === 'string' || typeof entry === 'boolean') {
      params[key] = entry as ParamValue;
    } else {
      throw new Error(
        `[wgsl-engine] Scene document ${label} params.${key} must be a number, string or boolean.`,
      );
    }
  }
  return params;
}

function readComponentTags(value: unknown, label: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new Error(`[wgsl-engine] Scene document ${label} tags must be an array of strings.`);
  }
  return value.map((entry, index) => readString(entry, `${label} tags[${index}]`));
}

/** Serializes one component instance into a sceneDocument v2 component node. */
export function componentInstanceToDocument(instance: ComponentInstance): ComponentNodeDocument {
  const doc: ComponentNodeDocument = {
    type: 'component',
    id: instance.id,
    templateId: instance.templateId,
    position: [instance.position[0], instance.position[1], instance.position[2]],
    rotationY: instance.rotationY,
    scale: instance.scale,
  };
  if (instance.templateVersion !== undefined) doc.templateVersion = instance.templateVersion;
  if (instance.name !== undefined) doc.name = instance.name;
  if (instance.tint !== undefined) doc.tint = [instance.tint[0], instance.tint[1], instance.tint[2]];
  if (instance.params !== undefined) doc.params = { ...(instance.params as ComponentParams) };
  if (instance.tags !== undefined) doc.tags = [...instance.tags];
  return doc;
}

/** Validates and decodes a sceneDocument v2 component node into an instance. */
export function componentInstanceFromDocument(raw: unknown): ComponentInstance {
  if (!isRecord(raw)) {
    throw new Error('[wgsl-engine] Scene document component node must be an object.');
  }
  if (raw.type !== 'component') {
    throw new Error('[wgsl-engine] Scene document component node must have type "component".');
  }
  const id = readString(raw.id, 'component id');
  if (id.trim() === '') {
    throw new Error('[wgsl-engine] Scene document component id must be a non-empty string.');
  }
  const templateId = readString(raw.templateId, `component "${id}" templateId`);
  if (templateId.trim() === '') {
    throw new Error(`[wgsl-engine] Scene document component "${id}" templateId must be a non-empty string.`);
  }
  const instance: ComponentInstance = {
    id,
    templateId,
    position: readVec3(raw.position, `component "${id}" position`),
    rotationY: readFiniteNumber(raw.rotationY, `component "${id}" rotationY`),
    scale: readPositiveNumber(raw.scale, `component "${id}" scale`),
  };
  if (raw.templateVersion !== undefined && raw.templateVersion !== null) {
    instance.templateVersion = readInteger(raw.templateVersion, `component "${id}" templateVersion`, 1);
  }
  if (raw.name !== undefined && raw.name !== null) {
    instance.name = readString(raw.name, `component "${id}" name`);
  }
  const tint = readOptionalColor(raw.tint, `component "${id}" tint`);
  if (tint !== undefined) instance.tint = tint;
  if (raw.params !== undefined && raw.params !== null) {
    instance.params = readComponentParams(raw.params, `component "${id}"`);
  }
  const tags = readComponentTags(raw.tags, `component "${id}"`);
  if (tags !== undefined) instance.tags = tags;
  return instance;
}

function transformToDocument(object: Object3D): SceneTransformDocument {
  return {
    position: vec3Tuple(object.position),
    rotation: vec3Tuple(object.rotation),
    scale: vec3Tuple(object.scale),
  };
}

function applyTransformDocument(object: Object3D, doc: SceneTransformDocument | undefined, label: string): void {
  if (!doc) return;
  if (doc.position !== undefined) {
    const position = readVec3(doc.position, `${label} position`);
    object.position.set(position[0], position[1], position[2]);
  }
  if (doc.rotation !== undefined) {
    const rotation = readVec3(doc.rotation, `${label} rotation`);
    object.rotation.set(rotation[0], rotation[1], rotation[2]);
  }
  if (doc.scale !== undefined) {
    const scale = readVec3(doc.scale, `${label} scale`);
    object.scale.set(scale[0], scale[1], scale[2]);
  }
}

function fogToDocument(fog: Fog): FogDocument {
  return {
    color: tuple3(vec3Tuple(fog.color)),
    mode: fog.mode,
    near: fog.near,
    far: fog.far,
    density: fog.density,
  };
}

function fogFromDocument(doc: unknown): Fog {
  if (!isRecord(doc)) {
    throw new Error('[wgsl-engine] Scene document fog must be an object or null.');
  }
  const color = readOptionalColor(doc.color, 'fog color');
  const mode = doc.mode === undefined ? undefined : (doc.mode as FogMode);
  return new Fog({
    color,
    mode,
    near: doc.near === undefined ? undefined : readFiniteNumber(doc.near, 'fog near'),
    far: doc.far === undefined ? undefined : readFiniteNumber(doc.far, 'fog far'),
    density: doc.density === undefined ? undefined : readFiniteNumber(doc.density, 'fog density'),
  });
}

function lightToDocument(light: SceneLight): SceneLightDocument {
  if (light instanceof AmbientLight) {
    return { type: 'ambient', name: light.name, color: vec3Tuple(light.color), intensity: light.intensity };
  }
  if (light instanceof DirectionalLight) {
    return {
      type: 'directional',
      name: light.name,
      direction: vec3Tuple(light.direction),
      color: vec3Tuple(light.color),
      intensity: light.intensity,
      castShadow: light.castShadow,
      shadowMapSize: light.shadowMapSize,
      shadowExtent: light.shadowExtent,
      shadowBias: light.shadowBias,
      shadowNormalBias: light.shadowNormalBias,
      shadowStrength: light.shadowStrength,
      shadowSoftness: light.shadowSoftness,
    };
  }
  if (light instanceof PointLight) {
    return {
      type: 'point',
      name: light.name,
      position: vec3Tuple(light.position),
      color: vec3Tuple(light.color),
      intensity: light.intensity,
      range: light.range,
      decay: light.decay,
      castShadow: light.castShadow,
      shadowMapSize: light.shadowMapSize,
      shadowBias: light.shadowBias,
      shadowNormalBias: light.shadowNormalBias,
      shadowStrength: light.shadowStrength,
      shadowSoftness: light.shadowSoftness,
    };
  }
  return {
    type: 'spot',
    name: light.name,
    position: vec3Tuple(light.position),
    direction: vec3Tuple(light.direction),
    color: vec3Tuple(light.color),
    intensity: light.intensity,
    range: light.range,
    decay: light.decay,
    angle: light.angle,
    penumbra: light.penumbra,
    castShadow: light.castShadow,
    shadowMapSize: light.shadowMapSize,
    shadowBias: light.shadowBias,
    shadowNormalBias: light.shadowNormalBias,
    shadowStrength: light.shadowStrength,
    shadowSoftness: light.shadowSoftness,
  };
}

function lightFromDocument(doc: SceneLightDocument): SceneLight {
  if (!isRecord(doc)) {
    throw new Error('[wgsl-engine] Scene document light must be an object.');
  }
  const type = doc.type as unknown;
  const name = doc.name === undefined ? '' : readString(doc.name, 'light name');
  switch (type) {
    case 'ambient': {
      const options: AmbientLightOptions = {
        color: readOptionalColor(doc.color, 'ambient light color'),
        intensity: readOptionalNumber(doc.intensity, 'ambient light intensity'),
        name,
      };
      return new AmbientLight(options);
    }
    case 'directional': {
      const options: DirectionalLightOptions = {
        name,
        direction: doc.direction === undefined ? undefined : readVec3(doc.direction, 'directional light direction'),
        color: readOptionalColor(doc.color, 'directional light color'),
        intensity: readOptionalNumber(doc.intensity, 'directional light intensity'),
        castShadow: readOptionalBoolean(doc.castShadow, 'directional light castShadow'),
        shadowMapSize: readOptionalNumber(doc.shadowMapSize, 'directional light shadowMapSize'),
        shadowExtent: readOptionalNumber(doc.shadowExtent, 'directional light shadowExtent'),
        shadowBias: readOptionalNumber(doc.shadowBias, 'directional light shadowBias'),
        shadowNormalBias: readOptionalNumber(doc.shadowNormalBias, 'directional light shadowNormalBias'),
        shadowStrength: readOptionalNumber(doc.shadowStrength, 'directional light shadowStrength'),
        shadowSoftness: readOptionalNumber(doc.shadowSoftness, 'directional light shadowSoftness'),
      };
      return new DirectionalLight(options);
    }
    case 'point': {
      const options: PointLightOptions = {
        name,
        position: doc.position === undefined ? undefined : readVec3(doc.position, 'point light position'),
        color: readOptionalColor(doc.color, 'point light color'),
        intensity: readOptionalNumber(doc.intensity, 'point light intensity'),
        range: readOptionalNumber(doc.range, 'point light range'),
        decay: readOptionalNumber(doc.decay, 'point light decay'),
        castShadow: readOptionalBoolean(doc.castShadow, 'point light castShadow'),
        shadowMapSize: readOptionalNumber(doc.shadowMapSize, 'point light shadowMapSize'),
        shadowBias: readOptionalNumber(doc.shadowBias, 'point light shadowBias'),
        shadowNormalBias: readOptionalNumber(doc.shadowNormalBias, 'point light shadowNormalBias'),
        shadowStrength: readOptionalNumber(doc.shadowStrength, 'point light shadowStrength'),
        shadowSoftness: readOptionalNumber(doc.shadowSoftness, 'point light shadowSoftness'),
      };
      return new PointLight(options);
    }
    case 'spot': {
      const options: SpotLightOptions = {
        name,
        position: doc.position === undefined ? undefined : readVec3(doc.position, 'spot light position'),
        direction: doc.direction === undefined ? undefined : readVec3(doc.direction, 'spot light direction'),
        color: readOptionalColor(doc.color, 'spot light color'),
        intensity: readOptionalNumber(doc.intensity, 'spot light intensity'),
        range: readOptionalNumber(doc.range, 'spot light range'),
        decay: readOptionalNumber(doc.decay, 'spot light decay'),
        angle: readOptionalNumber(doc.angle, 'spot light angle'),
        penumbra: readOptionalNumber(doc.penumbra, 'spot light penumbra'),
        castShadow: readOptionalBoolean(doc.castShadow, 'spot light castShadow'),
        shadowMapSize: readOptionalNumber(doc.shadowMapSize, 'spot light shadowMapSize'),
        shadowBias: readOptionalNumber(doc.shadowBias, 'spot light shadowBias'),
        shadowNormalBias: readOptionalNumber(doc.shadowNormalBias, 'spot light shadowNormalBias'),
        shadowStrength: readOptionalNumber(doc.shadowStrength, 'spot light shadowStrength'),
        shadowSoftness: readOptionalNumber(doc.shadowSoftness, 'spot light shadowSoftness'),
      };
      return new SpotLight(options);
    }
    default:
      throw new Error(`[wgsl-engine] Unknown scene document light type "${String(type)}".`);
  }
}

function cameraToDocument(camera: Camera): CameraDocument {
  const doc: CameraDocument = {
    position: vec3Tuple(camera.position),
    target: vec3Tuple(camera.target),
    up: vec3Tuple(camera.up),
    near: camera.near,
    far: camera.far,
  };
  if (camera instanceof PerspectiveCamera) doc.fov = camera.fov;
  return doc;
}

function readCameraDocument(value: unknown): CameraDocument {
  if (!isRecord(value)) {
    throw new Error('[wgsl-engine] Scene document camera must be an object or null.');
  }
  const doc: CameraDocument = {
    position: readVec3(value.position, 'camera position'),
    target: readVec3(value.target, 'camera target'),
    up: readVec3(value.up, 'camera up'),
    near: readPositiveNumber(value.near, 'camera near'),
    far: readPositiveNumber(value.far, 'camera far'),
  };
  if (value.fov !== undefined) doc.fov = readPositiveNumber(value.fov, 'camera fov');
  return doc;
}

/** Writes a serialized camera state back onto a live camera. */
export function applyCameraDocument(camera: Camera, doc: CameraDocument): void {
  const validated = readCameraDocument(doc);
  camera.position.set(validated.position[0], validated.position[1], validated.position[2]);
  camera.target.set(validated.target[0], validated.target[1], validated.target[2]);
  camera.up.set(validated.up[0], validated.up[1], validated.up[2]);
  camera.near = validated.near;
  camera.far = validated.far;
  if (camera instanceof PerspectiveCamera && validated.fov !== undefined) camera.fov = validated.fov;
}

function findTerrainColorAt(
  terrain: Terrain,
  options: SerializeSceneOptions,
): string | null {
  if (!terrain.colorAt) return null;
  const tag = options.terrainColorAt?.(terrain);
  if (tag === undefined) {
    throw new Error(
      `[wgsl-engine] Scene document cannot serialize Terrain "${terrain.name || '(unnamed)'}" with a colorAt callback unless options.terrainColorAt returns an id.`,
    );
  }
  return tag;
}

function serializeNode(
  object: Object3D,
  ignore: Set<Object3D>,
  options: SerializeSceneOptions,
): SceneNodeDocument {
  if (object instanceof Terrain) {
    const terrainDoc: TerrainDocument = {
      columns: object.columns,
      rows: object.rows,
      width: object.width,
      depth: object.depth,
      heightScale: object.heightScale,
      chunksX: object.chunksX,
      chunksZ: object.chunksZ,
      lodLevels: object.lodLevels,
      lodDistances: [...object.lodDistances],
      skirt: object.skirt ?? null,
      lodEnabled: object.lodEnabled,
      colorAt: findTerrainColorAt(object, options),
      heights: encodeFloat32Base64(object.getHeights()),
    };
    return {
      type: 'terrain',
      name: object.name,
      transform: transformToDocument(object),
      visible: object.visible,
      castShadow: object.castShadow,
      material: materialToDocument(object.material),
      terrain: terrainDoc,
    };
  }
  if (object instanceof InstancedMesh || object instanceof SkinnedMesh) {
    const kind = object instanceof InstancedMesh ? 'InstancedMesh' : 'SkinnedMesh';
    throw new Error(
      `[wgsl-engine] Scene document does not support ${kind} "${object.name || '(unnamed)'}".`,
    );
  }
  if (object instanceof Mesh) {
    const source = options.geometry?.(object) ?? object.geometry.source;
    if (!source) {
      throw new Error(
        `[wgsl-engine] Scene document cannot serialize mesh "${object.name || '(unnamed)'}" because its geometry has no primitive source.`,
      );
    }
    return {
      type: 'mesh',
      name: object.name,
      transform: transformToDocument(object),
      visible: object.visible,
      castShadow: object.castShadow,
      geometry: cloneGeometrySource(source),
      material: materialToDocument(object.material),
    };
  }
  if (object instanceof Group) {
    const children: SceneNodeDocument[] = [];
    for (const child of object.children) {
      if (ignore.has(child)) continue;
      children.push(serializeNode(child, ignore, options));
    }
    return {
      type: 'group',
      name: object.name,
      transform: transformToDocument(object),
      visible: object.visible,
      children,
    };
  }
  throw new Error(
    `[wgsl-engine] Scene document does not support object "${object.name || '(unnamed)'}" (${object.constructor.name}).`,
  );
}

/**
 * Captures a scene as a plain JSON-serializable document: camera state, fog,
 * lights, and the transform hierarchy of groups, built-in primitive meshes and
 * terrains (including raw height samples). Objects listed in `ignore` and their
 * subtrees are skipped, which keeps editor gizmos and helpers out of the file.
 */
export function serializeScene(scene: Scene, options: SerializeSceneOptions = {}): SceneDocument {
  const ignore = new Set<Object3D>(options.ignore ?? []);
  const nodes: SceneNodeDocument[] = [];
  for (const child of scene.children) {
    if (ignore.has(child)) continue;
    nodes.push(serializeNode(child, ignore, options));
  }
  return {
    version: SCENE_DOCUMENT_VERSION,
    camera: options.camera ? cameraToDocument(options.camera) : null,
    fog: scene.fog ? fogToDocument(scene.fog) : null,
    lights: scene.lights.map(lightToDocument),
    nodes,
    components: (options.components ?? []).map(componentInstanceToDocument),
  };
}

function buildTerrain(
  doc: TerrainNodeDocument,
  options: DeserializeSceneOptions,
  terrains: Terrain[],
): Terrain {
  const name = doc.name ?? '';
  const terrainDoc = doc.terrain;
  if (!isRecord(terrainDoc)) {
    throw new Error(`[wgsl-engine] Scene document terrain "${name || '(unnamed)'}" is missing its terrain block.`);
  }
  const columns = readInteger(terrainDoc.columns, 'terrain columns', 2);
  const rows = readInteger(terrainDoc.rows, 'terrain rows', 2);
  const width = readPositiveNumber(terrainDoc.width, 'terrain width');
  const depth = readPositiveNumber(terrainDoc.depth, 'terrain depth');
  const heightScale = readPositiveNumber(terrainDoc.heightScale, 'terrain heightScale');
  const chunksX = terrainDoc.chunksX === undefined ? undefined : readInteger(terrainDoc.chunksX, 'terrain chunksX', 1);
  const chunksZ = terrainDoc.chunksZ === undefined ? undefined : readInteger(terrainDoc.chunksZ, 'terrain chunksZ', 1);
  const lodLevels = terrainDoc.lodLevels === undefined ? undefined : readInteger(terrainDoc.lodLevels, 'terrain lodLevels', 1);
  let lodDistances: number[] | undefined;
  if (terrainDoc.lodDistances !== undefined) {
    if (!Array.isArray(terrainDoc.lodDistances)) {
      throw new Error('[wgsl-engine] Scene document terrain lodDistances must be an array.');
    }
    lodDistances = terrainDoc.lodDistances.map((value, index) =>
      readFiniteNumber(value, `terrain lodDistances[${index}]`),
    );
  }
  let skirt: number | undefined;
  if (terrainDoc.skirt !== null && terrainDoc.skirt !== undefined) {
    skirt = readFiniteNumber(terrainDoc.skirt, 'terrain skirt');
    if (skirt < 0) throw new Error(`[wgsl-engine] Scene document terrain skirt must be non-negative, got ${skirt}.`);
  }
  const heights = decodeFloat32Base64(readString(terrainDoc.heights, 'terrain heights'));
  if (heights.length !== columns * rows) {
    throw new Error(
      `[wgsl-engine] Scene document terrain heights have ${heights.length} samples; expected columns * rows = ${columns * rows}.`,
    );
  }
  let colorAt: TerrainColorFn | undefined;
  if (terrainDoc.colorAt !== null && terrainDoc.colorAt !== undefined) {
    const id = readString(terrainDoc.colorAt, 'terrain colorAt');
    colorAt = options.terrainColorAt?.(id, doc);
    if (!colorAt) {
      throw new Error(`[wgsl-engine] Scene document terrain "${name || '(unnamed)'}" references unknown colorAt palette "${id}".`);
    }
  }
  const terrain = new Terrain({
    device: options.device,
    heights,
    columns,
    rows,
    width,
    depth,
    heightScale,
    material: materialFromDocument(doc.material),
    chunksX,
    chunksZ,
    lodLevels,
    lodDistances,
    skirt,
    castShadow: doc.castShadow ?? true,
    colorAt,
    label: name || 'terrain',
  });
  applyTransformDocument(terrain, doc.transform, 'terrain transform');
  terrain.visible = readBoolean(doc.visible, 'terrain visible', true);
  terrain.lodEnabled = readBoolean(terrainDoc.lodEnabled, 'terrain lodEnabled', true);
  terrains.push(terrain);
  return terrain;
}

function buildNode(
  raw: SceneNodeDocument,
  options: DeserializeSceneOptions,
  terrains: Terrain[],
  meshes: Mesh[],
  components: ComponentInstance[],
): Object3D | null {
  if (!isRecord(raw)) {
    throw new Error('[wgsl-engine] Scene document node must be an object.');
  }
  const record = raw as Record<string, unknown>;
  const type = record.type;
  if (type === 'component') {
    components.push(componentInstanceFromDocument(raw));
    return null;
  }
  const name = record.name === undefined ? '' : readString(record.name, 'node name');
  if (type === 'group') {
    const doc = raw as GroupNodeDocument;
    const group = new Group();
    group.name = name;
    applyTransformDocument(group, doc.transform, `group "${name}" transform`);
    group.visible = readBoolean(record.visible, 'group visible', true);
    const children = Array.isArray(doc.children) ? doc.children : [];
    for (const child of children) {
      const built = buildNode(child, options, terrains, meshes, components);
      if (built) group.add(built);
    }
    return group;
  }
  if (type === 'mesh') {
    const doc = raw as MeshNodeDocument;
    const geometry = geometryFromDocument(options.device, doc.geometry);
    const mesh = new Mesh(geometry, materialFromDocument(doc.material));
    mesh.name = name;
    applyTransformDocument(mesh, doc.transform, `mesh "${name}" transform`);
    mesh.visible = readBoolean(record.visible, 'mesh visible', true);
    mesh.castShadow = readBoolean(record.castShadow, 'mesh castShadow', true);
    meshes.push(mesh);
    return mesh;
  }
  if (type === 'terrain') {
    return buildTerrain(raw as TerrainNodeDocument, options, terrains);
  }
  throw new Error(`[wgsl-engine] Unknown scene document node type "${String(type)}".`);
}

/**
 * Rebuilds a scene from a document produced by `serializeScene()`. The result
 * holds detached objects; call `applyTo(scene)` to add them, or inspect
 * `terrains` / `meshes` directly.
 */
export function deserializeScene(
  document: SceneDocument,
  options: DeserializeSceneOptions,
): DeserializedScene {
  if (!isRecord(document)) {
    throw new Error('[wgsl-engine] Scene document must be a JSON object.');
  }
  const version = document.version as number;
  if (version !== 1 && version !== SCENE_DOCUMENT_VERSION) {
    throw new Error(
      `[wgsl-engine] Unsupported scene document version ${String(document.version)}; expected ${MIN_SCENE_DOCUMENT_VERSION} or ${SCENE_DOCUMENT_VERSION}.`,
    );
  }
  const nodesRaw: unknown = document.nodes;
  if (!Array.isArray(nodesRaw)) {
    throw new Error('[wgsl-engine] Scene document "nodes" must be an array.');
  }
  const terrains: Terrain[] = [];
  const meshes: Mesh[] = [];
  const components: ComponentInstance[] = [];
  const children: Object3D[] = [];
  for (const node of nodesRaw) {
    const built = buildNode(node as SceneNodeDocument, options, terrains, meshes, components);
    if (built) children.push(built);
  }

  const componentsRaw: unknown = document.components ?? [];
  if (!Array.isArray(componentsRaw)) {
    throw new Error('[wgsl-engine] Scene document "components" must be an array.');
  }
  for (const component of componentsRaw) components.push(componentInstanceFromDocument(component));

  const lightsRaw: unknown = document.lights ?? [];
  if (!Array.isArray(lightsRaw)) {
    throw new Error('[wgsl-engine] Scene document "lights" must be an array.');
  }
  const lights = lightsRaw.map((light) => lightFromDocument(light as SceneLightDocument));

  let fog: Fog | null = null;
  if (document.fog !== null && document.fog !== undefined) fog = fogFromDocument(document.fog);

  let camera: CameraDocument | null = null;
  if (document.camera !== null && document.camera !== undefined) {
    camera = readCameraDocument(document.camera);
  }

  const result: DeserializedScene = {
    children,
    lights,
    fog,
    camera,
    terrains,
    meshes,
    components,
    applyTo(scene: Scene, applyOptions?: { camera?: Camera }): void {
      for (const child of children) scene.add(child);
      for (const light of lights) scene.add(light);
      scene.fog = fog;
      if (applyOptions?.camera && camera) applyCameraDocument(applyOptions.camera, camera);
    },
  };
  return result;
}

/** Converts a `#rrggbb` color string into linear RGB floats in 0..1 (handy for editor inputs). */
export function hexToColorTuple(hex: string): SceneColor {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!match) {
    throw new Error(`[wgsl-engine] Expected a #rrggbb color string, got "${hex}".`);
  }
  const rgb = colorToRgb(Number.parseInt(match[1], 16));
  return [rgb[0], rgb[1], rgb[2]];
}

/** Formats RGB floats in 0..1 as a `#rrggbb` string for `<input type="color">`. */
export function colorTupleToHex(color: ColorValue): string {
  const [r, g, b] = colorToRgb(color);
  const channel = (value: number): string =>
    Math.max(0, Math.min(255, Math.round(value * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}
