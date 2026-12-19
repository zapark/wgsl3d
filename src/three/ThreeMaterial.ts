import {
  Vector3,
  Vector4,
  MeshBasicNodeMaterial,
  AdditiveBlending,
  AddEquation,
  AlwaysDepth,
  AlwaysStencilFunc,
  BackSide,
  CustomBlending,
  DecrementStencilOp,
  DecrementWrapStencilOp,
  DoubleSide,
  DstAlphaFactor,
  DstColorFactor,
  EqualDepth,
  EqualStencilFunc,
  FrontSide,
  GreaterDepth,
  GreaterEqualDepth,
  GreaterEqualStencilFunc,
  GreaterStencilFunc,
  IncrementStencilOp,
  IncrementWrapStencilOp,
  InvertStencilOp,
  KeepStencilOp,
  LessDepth,
  LessEqualDepth,
  LessEqualStencilFunc,
  LessStencilFunc,
  MaxEquation,
  MinEquation,
  MultiplyBlending,
  NeverDepth,
  NeverStencilFunc,
  NormalBlending,
  NotEqualDepth,
  NotEqualStencilFunc,
  OneFactor,
  OneMinusDstAlphaFactor,
  OneMinusDstColorFactor,
  OneMinusSrcAlphaFactor,
  OneMinusSrcColorFactor,
  ReplaceStencilOp,
  ReverseSubtractEquation,
  SrcAlphaFactor,
  SrcAlphaSaturateFactor,
  SrcColorFactor,
  SubtractEquation,
  ZeroFactor,
  ZeroStencilOp,
  type Node,
  type Texture as ThreeTexture,
} from 'three/webgpu';
import {
  add,
  cameraPosition,
  clamp,
  dot,
  length,
  mix,
  mul,
  normalWorld,
  normalize,
  positionWorld,
  pow,
  smoothstep,
  sub,
  texture,
  uniform,
  uv,
  vec3,
  vec4,
  wgslFn,
  type CodeNodeInclude,
} from 'three/tsl';
import normalMapWgsl from '../materials/wgsl/normalMap.wgsl?raw';
import type { MaterialDefinition } from '../core/material/defineMaterial';
import {
  BLEND_PRESETS,
  normalScaleToPair,
  type BlendEquation,
  type BlendFactor,
  type BlendMode,
  type BlendState,
  type CullMode,
  type DepthCompare,
  type NormalScale,
  type StencilOp,
  type StencilState,
} from '../core/material/Material';
import { colorToRgb, type ColorValue } from '../core/math/Color';
import type { AmbientLight, DirectionalLight, PointLight, SpotLight } from '../core/scene/Light';
import { splitWgslFunctions } from './wgslFunctions';

export interface ThreeMaterialOptions {
  color?: ColorValue;
  /** Alpha in 0..1. Defaults to 1. */
  opacity?: number;
  /** Enables alpha blending on the three material. Defaults to `opacity < 1 || blendMode !== 'normal' || blend`. */
  transparent?: boolean;
  /** Whether fragments write depth. Defaults to `!transparent`. */
  depthWrite?: boolean;
  /** Face culling: maps to three's material `side`. Defaults to `'back'`. */
  cullMode?: CullMode;
  /** Blend equation used when blending is enabled. Defaults to `'normal'`. */
  blendMode?: BlendMode;
  /** Custom blend overrides merged on top of the `blendMode` preset; switches three to `CustomBlending`. */
  blend?: Partial<BlendState> | null;
  /** Depth test comparison. Defaults to `'less'`. */
  depthCompare?: DepthCompare;
  /** Winding order defining front faces. Defaults to `'ccw'`. */
  frontFace?: 'ccw' | 'cw';
  /** Constant depth bias (maps to `polygonOffsetUnits`). Defaults to 0. */
  depthBias?: number;
  /** Slope-scaled depth bias (maps to `polygonOffsetFactor`). Defaults to 0. */
  depthBiasSlopeScale?: number;
  /** Stencil overrides; non-default fields enable `stencilWrite` with the mapped compare/ops/masks. */
  stencil?: Partial<StencilState> | null;
  shininess?: number;
  normalScale?: NormalScale;
  uvScale?: number;
  /** Base color map (three Texture); its alpha multiplies opacity. */
  map?: ThreeTexture | null;
  /** Tangent-space normal map, sampled with the same UVs as `map`. */
  normalMap?: ThreeTexture | null;
  /** PBR metallic factor (0..1), multiplied by `metallicRoughnessMap.b`. */
  metallic?: number;
  /** PBR roughness factor (0..1), multiplied by `metallicRoughnessMap.g`. */
  roughness?: number;
  /** Occlusion-map strength (0..1). Defaults to 0 (occlusion ignored). */
  occlusionStrength?: number;
  /** Self-illumination color added after lighting. Defaults to black. */
  emissive?: ColorValue;
  /** glTF metallic-roughness map: green = roughness, blue = metallic. */
  metallicRoughnessMap?: ThreeTexture | null;
  /** Emissive map multiplied by `emissive`. */
  emissiveMap?: ThreeTexture | null;
  /** Occlusion map (red channel) darkening the ambient term by `occlusionStrength`. */
  occlusionMap?: ThreeTexture | null;
  /** Ambient light sampled once per material. Defaults to none (black). */
  ambient?: AmbientLight;
  /** Directional lights sampled by the material. Defaults to none. */
  lights?: ReadonlyArray<DirectionalLight>;
  /** Point lights sampled by the material with the engine's range/decay falloff. */
  pointLights?: ReadonlyArray<PointLight>;
  /** Spot lights sampled by the material with the engine's range/decay/cone falloff. */
  spotLights?: ReadonlyArray<SpotLight>;
}

type WgslCallable = (params: Record<string, unknown>) => Node;

const DEFAULT_STENCIL: StencilState = {
  compare: 'always',
  reference: 0,
  readMask: 0xff,
  writeMask: 0xff,
  failOp: 'keep',
  depthFailOp: 'keep',
  passOp: 'keep',
};

/**
 * Builds a three.js node material whose color comes entirely from a
 * wgsl-engine material definition: the same pure WGSL functions the engine
 * uses are wrapped with TSL `wgslFn` and called with TSL's world-space
 * inputs. Each function becomes its own `wgslFn` node; helper functions are
 * attached as includes only where they are referenced. Optional `map` /
 * `normalMap` textures are sampled in TSL and fed into the same pure WGSL
 * base color and normal-mapping functions the engine wrapper uses.
 *
 * For definitions with `pbrAmbientFunction` / `pbrLightFunction` the 7-arg
 * variants are called with a metallic/roughness/occlusion vector built from
 * the options and the metallic-roughness map.
 */
export function createThreeMaterial(
  definition: MaterialDefinition,
  options: ThreeMaterialOptions = {},
): MeshBasicNodeMaterial {
  const functions = splitWgslFunctions(definition.wgsl);
  const nodes = buildFunctionNodes(functions);

  const ambientFunction = definition.pbrAmbientFunction ?? definition.ambientFunction;
  const lightFunction = definition.pbrLightFunction ?? definition.lightFunction;
  const ambientUsesPbr = definition.pbrAmbientFunction !== undefined;
  const lightUsesPbr = definition.pbrLightFunction !== undefined;
  const ambientNode = nodes.get(ambientFunction);
  const lightNode = nodes.get(lightFunction);

  if (ambientNode === undefined) {
    throw new Error(
      `createThreeMaterial: ambient function "${ambientFunction}" was not found in material "${definition.name}" WGSL.`,
    );
  }
  if (lightNode === undefined) {
    throw new Error(
      `createThreeMaterial: light function "${lightFunction}" was not found in material "${definition.name}" WGSL.`,
    );
  }

  const ambientCall = ambientNode as unknown as WgslCallable;
  const lightCall = lightNode as unknown as WgslCallable;

  const rawColor = colorToRgb(options.color ?? definition.defaults?.color ?? [1, 1, 1]);
  const opacity = Math.min(1, Math.max(0, options.opacity ?? definition.defaults?.opacity ?? 1));
  const cullMode = options.cullMode ?? definition.defaults?.cullMode ?? 'back';
  const frontFace = options.frontFace ?? definition.defaults?.frontFace ?? 'ccw';
  const blendMode = options.blendMode ?? definition.defaults?.blendMode ?? 'normal';
  const blendOverrides =
    options.blend !== undefined ? options.blend : (definition.defaults?.blend ?? null);
  const hasCustomBlend = blendOverrides !== null && Object.keys(blendOverrides).length > 0;
  const depthCompare = options.depthCompare ?? definition.defaults?.depthCompare ?? 'less';
  const transparent =
    options.transparent ?? definition.defaults?.transparent ?? (opacity < 1 || blendMode !== 'normal' || hasCustomBlend);
  const depthWrite = options.depthWrite ?? definition.defaults?.depthWrite ?? !transparent;
  const depthBias = options.depthBias ?? definition.defaults?.depthBias ?? 0;
  const depthBiasSlopeScale = options.depthBiasSlopeScale ?? definition.defaults?.depthBiasSlopeScale ?? 0;
  const stencil: StencilState = {
    ...DEFAULT_STENCIL,
    ...(options.stencil !== undefined ? (options.stencil ?? {}) : (definition.defaults?.stencil ?? {})),
  };
  const hasCustomStencil = (Object.keys(stencil) as (keyof StencilState)[]).some(
    (key) => stencil[key] !== DEFAULT_STENCIL[key],
  );
  const shininess = options.shininess ?? definition.defaults?.shininess ?? 1;
  const normalScale = normalScaleToPair(options.normalScale ?? definition.defaults?.normalScale ?? 1);
  const uvScale = options.uvScale ?? definition.defaults?.uvScale ?? 1;
  const metallic = clamp01(options.metallic ?? definition.defaults?.metallic ?? 0);
  const roughness = clamp01(options.roughness ?? definition.defaults?.roughness ?? 1);
  const occlusionStrength = clamp01(options.occlusionStrength ?? definition.defaults?.occlusionStrength ?? 0);
  const rawEmissive = colorToRgb(options.emissive ?? definition.defaults?.emissive ?? [0, 0, 0]);

  // wgsl-engine authors colors in display space and outputs them unconverted;
  // three treats shader input/output as linear light and sRGB-encodes the frame.
  // Converting inputs to linear here keeps the visible color the same on both hosts.
  const baseColorUniform = uniform(
    new Vector3(srgbToLinear(rawColor[0]), srgbToLinear(rawColor[1]), srgbToLinear(rawColor[2])),
  );
  const params = uniform(new Vector4(shininess, 0, 0, 0));

  const texCoords = mul(uv(), uniform(uvScale));

  let baseColor: Node<'vec3'> = baseColorUniform;
  let alpha: Node<'float'> | null = null;
  if (options.map) {
    const sampled = texture(options.map, texCoords);
    const sampledRgb = sampled.rgb as unknown as Node<'vec3'>;
    baseColor = mul(baseColorUniform, sampledRgb) as unknown as Node<'vec3'>;
    alpha = mul(uniform(opacity), sampled.a) as unknown as Node<'float'>;
  } else if (opacity < 1) {
    alpha = uniform(opacity) as unknown as Node<'float'>;
  }

  let pbr: Node<'vec4'> = uniform(new Vector4(metallic, roughness, occlusionStrength, 0));
  if (options.metallicRoughnessMap) {
    const mr = texture(options.metallicRoughnessMap, texCoords);
    pbr = vec4(
      mul(uniform(metallic), mr.b),
      mul(uniform(roughness), mr.g),
      uniform(occlusionStrength),
      0,
    ) as unknown as Node<'vec4'>;
  }

  const geometricNormal = normalize(normalWorld);
  let normal: Node<'vec3'> = geometricNormal;
  if (options.normalMap) {
    const perturbNode = buildFunctionNodes(splitWgslFunctions(normalMapWgsl)).get('perturbNormalFromMap');
    if (perturbNode === undefined) {
      throw new Error('createThreeMaterial: perturbNormalFromMap function is missing from normalMap.wgsl.');
    }
    const perturbNormal = perturbNode as unknown as WgslCallable;
    const encoded = texture(options.normalMap, texCoords).xyz;
    const tangentNormal = sub(mul(encoded, 2.0), 1.0) as unknown as Node<'vec3'>;
    const scaledTangentNormal = vec3(
      mul(tangentNormal.x, normalScale[0]),
      mul(tangentNormal.y, normalScale[1]),
      tangentNormal.z,
    );
    normal = perturbNormal({
      normal: geometricNormal,
      worldPosition: positionWorld,
      uv: texCoords,
      tangentNormal: scaledTangentNormal,
    }) as Node<'vec3'>;
  }

  const ambient = options.ambient;
  const ambientColor = uniform(
    ambient
      ? new Vector3(
          srgbToLinear(ambient.color.x) * ambient.intensity,
          srgbToLinear(ambient.color.y) * ambient.intensity,
          srgbToLinear(ambient.color.z) * ambient.intensity,
        )
      : new Vector3(0, 0, 0),
  );

  const viewDir = normalize(sub(cameraPosition, positionWorld));

  let shaded = (
    ambientUsesPbr
      ? ambientCall({ baseColor, ambientColor, params, pbr })
      : ambientCall({ baseColor, ambientColor, params })
  ) as Node<'vec3'>;

  if (options.occlusionMap) {
    const occlusion = mix(1.0, texture(options.occlusionMap, texCoords).r, uniform(occlusionStrength)) as unknown as Node<'float'>;
    shaded = mul(shaded, occlusion) as unknown as Node<'vec3'>;
  }

  const shade = (lightDir: Node<'vec3'>, lightColor: Node<'vec3'>): Node<'vec3'> =>
    (lightUsesPbr
      ? lightCall({ normal, viewDir, baseColor, lightDir, lightColor, params, pbr })
      : lightCall({ normal, viewDir, baseColor, lightDir, lightColor, params })) as Node<'vec3'>;

  for (const light of options.lights ?? []) {
    // Engine convention: lightDirections point from the surface toward the light.
    const lightDir = vec3(-light.direction.x, -light.direction.y, -light.direction.z);
    const lightColor = linearLightColor(light.color.x, light.color.y, light.color.z, light.intensity);
    shaded = add(shaded, shade(lightDir, lightColor));
  }

  for (const light of options.pointLights ?? []) {
    const toLight = sub(vec3(light.position.x, light.position.y, light.position.z), positionWorld) as unknown as Node<'vec3'>;
    const distance = length(toLight) as unknown as Node<'float'>;
    const range = Math.max(1e-4, light.range);
    const ratio = clamp(sub(1.0, mul(distance, 1 / range)), 0.0, 1.0) as unknown as Node<'float'>;
    const attenuation = pow(ratio, Math.max(0, light.decay)) as unknown as Node<'float'>;
    const baseLight = linearLightColor(light.color.x, light.color.y, light.color.z, light.intensity);
    const lightColor = mul(baseLight, attenuation) as unknown as Node<'vec3'>;
    shaded = add(shaded, shade(normalize(toLight), lightColor));
  }

  for (const light of options.spotLights ?? []) {
    const toLight = sub(vec3(light.position.x, light.position.y, light.position.z), positionWorld) as unknown as Node<'vec3'>;
    const distance = length(toLight) as unknown as Node<'float'>;
    const range = Math.max(1e-4, light.range);
    const ratio = clamp(sub(1.0, mul(distance, 1 / range)), 0.0, 1.0) as unknown as Node<'float'>;
    const lightDir = normalize(toLight) as unknown as Node<'vec3'>;
    const angle = Math.min(90, Math.max(0.01, light.angle));
    const penumbra = Math.min(1, Math.max(0, light.penumbra));
    const cosOuter = Math.cos((angle * Math.PI) / 180);
    const innerAngle = angle * (1 - penumbra);
    const cosInner = Math.max(Math.cos((innerAngle * Math.PI) / 180), cosOuter + 1e-4);
    const spotDirection = vec3(light.direction.x, light.direction.y, light.direction.z);
    const cosAngle = dot(mul(lightDir, -1), spotDirection) as unknown as Node<'float'>;
    const cone = smoothstep(cosOuter, cosInner, cosAngle) as unknown as Node<'float'>;
    const falloff = mul(pow(ratio, Math.max(0, light.decay)), cone) as unknown as Node<'float'>;
    const baseLight = linearLightColor(light.color.x, light.color.y, light.color.z, light.intensity);
    const lightColor = mul(baseLight, falloff) as unknown as Node<'vec3'>;
    shaded = add(shaded, shade(lightDir, lightColor));
  }

  let emissive: Node<'vec3'> = uniform(
    new Vector3(srgbToLinear(rawEmissive[0]), srgbToLinear(rawEmissive[1]), srgbToLinear(rawEmissive[2])),
  );
  if (options.emissiveMap) {
    const sampled = texture(options.emissiveMap, texCoords).rgb as unknown as Node<'vec3'>;
    emissive = mul(emissive, sampled) as unknown as Node<'vec3'>;
  }
  shaded = add(shaded, emissive) as unknown as Node<'vec3'>;

  const material = new MeshBasicNodeMaterial();
  material.name = `wgsl-engine:${definition.name}`;
  material.colorNode = shaded;
  if (alpha !== null) material.opacityNode = alpha;
  material.transparent = transparent;
  material.depthWrite = depthWrite;
  material.side =
    cullMode === 'none' ? DoubleSide : (cullMode === 'back') === (frontFace === 'ccw') ? FrontSide : BackSide;
  if (hasCustomBlend && blendOverrides !== null) {
    const merged: BlendState = { ...BLEND_PRESETS[blendMode], ...blendOverrides };
    material.blending = CustomBlending;
    material.blendSrc = THREE_BLEND_FACTORS[merged.srcColor] as MeshBasicNodeMaterial['blendSrc'];
    material.blendDst = THREE_BLEND_FACTORS[merged.dstColor] as MeshBasicNodeMaterial['blendDst'];
    material.blendSrcAlpha = THREE_BLEND_FACTORS[merged.srcAlpha] as MeshBasicNodeMaterial['blendSrcAlpha'];
    material.blendDstAlpha = THREE_BLEND_FACTORS[merged.dstAlpha] as MeshBasicNodeMaterial['blendDstAlpha'];
    material.blendEquation = THREE_BLEND_EQUATIONS[merged.equationColor];
    material.blendEquationAlpha = THREE_BLEND_EQUATIONS[merged.equationAlpha];
  } else {
    material.blending =
      blendMode === 'additive' ? AdditiveBlending : blendMode === 'multiply' ? MultiplyBlending : NormalBlending;
  }
  material.depthFunc = THREE_DEPTH_FUNCS[depthCompare];
  if (depthBias !== 0 || depthBiasSlopeScale !== 0) {
    material.polygonOffset = true;
    material.polygonOffsetFactor = depthBiasSlopeScale;
    material.polygonOffsetUnits = depthBias;
  }
  if (hasCustomStencil) {
    material.stencilWrite = true;
    material.stencilFunc = THREE_STENCIL_FUNCS[stencil.compare];
    material.stencilRef = stencil.reference;
    material.stencilFuncMask = stencil.readMask;
    material.stencilWriteMask = stencil.writeMask;
    material.stencilFail = THREE_STENCIL_OPS[stencil.failOp];
    material.stencilZFail = THREE_STENCIL_OPS[stencil.depthFailOp];
    material.stencilZPass = THREE_STENCIL_OPS[stencil.passOp];
  }
  return material;
}

function linearLightColor(r: number, g: number, b: number, intensity: number): Node<'vec3'> {
  return vec3(srgbToLinear(r) * intensity, srgbToLinear(g) * intensity, srgbToLinear(b) * intensity);
}

const THREE_DEPTH_FUNCS: Record<DepthCompare, MeshBasicNodeMaterial['depthFunc']> = {
  never: NeverDepth,
  less: LessDepth,
  equal: EqualDepth,
  'less-equal': LessEqualDepth,
  greater: GreaterDepth,
  'not-equal': NotEqualDepth,
  'greater-equal': GreaterEqualDepth,
  always: AlwaysDepth,
};

const THREE_STENCIL_FUNCS = {
  never: NeverStencilFunc,
  less: LessStencilFunc,
  equal: EqualStencilFunc,
  'less-equal': LessEqualStencilFunc,
  greater: GreaterStencilFunc,
  'not-equal': NotEqualStencilFunc,
  'greater-equal': GreaterEqualStencilFunc,
  always: AlwaysStencilFunc,
} satisfies Record<DepthCompare, number>;

const THREE_BLEND_FACTORS = {
  zero: ZeroFactor,
  one: OneFactor,
  'src-color': SrcColorFactor,
  'one-minus-src-color': OneMinusSrcColorFactor,
  'src-alpha': SrcAlphaFactor,
  'one-minus-src-alpha': OneMinusSrcAlphaFactor,
  'dst-color': DstColorFactor,
  'one-minus-dst-color': OneMinusDstColorFactor,
  'dst-alpha': DstAlphaFactor,
  'one-minus-dst-alpha': OneMinusDstAlphaFactor,
  'src-alpha-saturated': SrcAlphaSaturateFactor,
} satisfies Record<BlendFactor, number>;

const THREE_BLEND_EQUATIONS = {
  add: AddEquation,
  subtract: SubtractEquation,
  'reverse-subtract': ReverseSubtractEquation,
  min: MinEquation,
  max: MaxEquation,
} satisfies Record<BlendEquation, number>;

const THREE_STENCIL_OPS = {
  keep: KeepStencilOp,
  zero: ZeroStencilOp,
  replace: ReplaceStencilOp,
  invert: InvertStencilOp,
  'increment-clamp': IncrementStencilOp,
  'decrement-clamp': DecrementStencilOp,
  'increment-wrap': IncrementWrapStencilOp,
  'decrement-wrap': DecrementWrapStencilOp,
} satisfies Record<StencilOp, number>;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function buildFunctionNodes(functions: Map<string, string>): Map<string, CodeNodeInclude> {
  const nodes = new Map<string, CodeNodeInclude>();
  const resolving = new Set<string>();

  const resolve = (name: string): CodeNodeInclude => {
    const existing = nodes.get(name);
    if (existing !== undefined) return existing;

    const code = functions.get(name)!;
    resolving.add(name);

    const includes: CodeNodeInclude[] = [];
    for (const other of functions.keys()) {
      if (other !== name && !resolving.has(other) && referencesFunction(code, other)) {
        includes.push(resolve(other));
      }
    }

    resolving.delete(name);

    // wgslFn proxies are callable nodes: they work both as includes and as call targets.
    const node = wgslFn(code, includes) as unknown as CodeNodeInclude;
    nodes.set(name, node);
    return node;
  };

  for (const name of functions.keys()) resolve(name);
  return nodes;
}

function referencesFunction(code: string, name: string): boolean {
  return new RegExp(`\\b${name}\\b`).test(code);
}

function srgbToLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
}
