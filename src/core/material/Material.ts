import type { Texture } from '../gpu/Texture';
import { colorToRgb, type ColorValue } from '../math/Color';
import { MATERIAL_UNIFORM_LAYOUT } from '../shader/uniformLayout';
import type { MaterialDefinition } from './defineMaterial';

/**
 * Floats in the group-1 uniform, derived from `MATERIAL_UNIFORM_LAYOUT`
 * (color vec4, params vec4, pbrParams vec4, emissive vec4).
 */
export const MATERIAL_UNIFORM_FLOATS = MATERIAL_UNIFORM_LAYOUT.floats;

const COLOR_OFFSET = MATERIAL_UNIFORM_LAYOUT.offsets.color;
const PARAMS_OFFSET = MATERIAL_UNIFORM_LAYOUT.offsets.params;
const PBR_PARAMS_OFFSET = MATERIAL_UNIFORM_LAYOUT.offsets.pbrParams;
const EMISSIVE_OFFSET = MATERIAL_UNIFORM_LAYOUT.offsets.emissive;

/** Scalar applied to both normal-map axes, or `[x, y]` for independent scales. */
export type NormalScale = number | readonly [number, number];

export type CullMode = 'none' | 'front' | 'back';

export type FrontFace = 'ccw' | 'cw';

export type BlendMode = 'normal' | 'additive' | 'multiply';

export type DepthCompare =
  | 'never'
  | 'less'
  | 'equal'
  | 'less-equal'
  | 'greater'
  | 'not-equal'
  | 'greater-equal'
  | 'always';

export type BlendFactor =
  | 'zero'
  | 'one'
  | 'src-color'
  | 'one-minus-src-color'
  | 'src-alpha'
  | 'one-minus-src-alpha'
  | 'dst-color'
  | 'one-minus-dst-color'
  | 'dst-alpha'
  | 'one-minus-dst-alpha'
  | 'src-alpha-saturated';

export type BlendEquation = 'add' | 'subtract' | 'reverse-subtract' | 'min' | 'max';

export interface BlendState {
  srcColor: BlendFactor;
  dstColor: BlendFactor;
  srcAlpha: BlendFactor;
  dstAlpha: BlendFactor;
  equationColor: BlendEquation;
  equationAlpha: BlendEquation;
}

export type StencilOp =
  | 'keep'
  | 'zero'
  | 'replace'
  | 'invert'
  | 'increment-clamp'
  | 'decrement-clamp'
  | 'increment-wrap'
  | 'decrement-wrap';

export interface StencilState {
  compare: DepthCompare;
  /** Stencil reference value compared against / written by op (0..255). */
  reference: number;
  /** Mask applied to both the reference comparison and the buffer value (0..255). */
  readMask: number;
  /** Mask controlling which stencil bits operations may change (0..255). */
  writeMask: number;
  failOp: StencilOp;
  depthFailOp: StencilOp;
  passOp: StencilOp;
}

export const BLEND_PRESETS: Record<BlendMode, BlendState> = {
  normal: {
    srcColor: 'src-alpha',
    dstColor: 'one-minus-src-alpha',
    srcAlpha: 'one',
    dstAlpha: 'one-minus-src-alpha',
    equationColor: 'add',
    equationAlpha: 'add',
  },
  additive: {
    srcColor: 'src-alpha',
    dstColor: 'one',
    srcAlpha: 'one',
    dstAlpha: 'one',
    equationColor: 'add',
    equationAlpha: 'add',
  },
  multiply: {
    srcColor: 'dst-color',
    dstColor: 'zero',
    srcAlpha: 'zero',
    dstAlpha: 'one',
    equationColor: 'add',
    equationAlpha: 'add',
  },
};

const DEFAULT_STENCIL: StencilState = {
  compare: 'always',
  reference: 0,
  readMask: 0xff,
  writeMask: 0xff,
  failOp: 'keep',
  depthFailOp: 'keep',
  passOp: 'keep',
};

function assertStencilByte(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > 255) {
    throw new Error(`[wgsl-engine] Material stencil ${name} must be an integer in 0..255, got ${value}.`);
  }
}

function assertFiniteNumber(name: string, value: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`[wgsl-engine] Material ${name} must be a finite number, got ${value}.`);
  }
}

export function normalScaleToPair(value: NormalScale): [number, number] {
  return typeof value === 'number' ? [value, value] : [value[0], value[1]];
}

export interface MaterialParams {
  color?: ColorValue;
  /** Alpha in 0..1 (stored in color.a / uniformData[3]). Defaults to 1. */
  opacity?: number;
  /**
   * Enables alpha blending and transparent-queue sorting. Defaults to
   * `opacity < 1 || blendMode !== 'normal'`; pass `true` to force blending for
   * an opaque-looking material or `false` to keep an opacity value without
   * blending.
   */
  transparent?: boolean;
  /** Whether fragments write depth. Defaults to `!transparent`. */
  depthWrite?: boolean;
  /** Face culling mode. Defaults to `'back'`. */
  cullMode?: CullMode;
  /** Winding order that defines a front face. Defaults to `'ccw'`. */
  frontFace?: FrontFace;
  /**
   * Blend equation used when blending is enabled. Non-normal modes count as
   * transparent unless `transparent` is explicitly set. Defaults to `'normal'`.
   */
  blendMode?: BlendMode;
  /**
   * Custom blend factor / equation overrides merged on top of the `blendMode`
   * preset. Setting any override counts as transparent unless `transparent`
   * is explicitly `false`; pass `null` to return to the preset.
   */
  blend?: Partial<BlendState> | null;
  /** Depth test comparison. Defaults to `'less'`. */
  depthCompare?: DepthCompare;
  /** Constant depth bias added in the main pass. Defaults to 0. */
  depthBias?: number;
  /** Slope-scaled depth bias. Defaults to 0. */
  depthBiasSlopeScale?: number;
  /** Upper clamp applied to the depth bias (WebGPU only; ignored by WebGL). Defaults to 0. */
  depthBiasClamp?: number;
  /** Stencil test state (front and back faces share one state). Pass `null` to reset to the inert default. */
  stencil?: Partial<StencilState> | null;
  /** Blinn-Phong specular exponent (stored in params.x). */
  shininess?: number;
  /** Normal-map XY strength (stored in params.yz). Defaults to 1. */
  normalScale?: NormalScale;
  /** Multiplier applied to mesh UVs before sampling textures (stored in params.w). Defaults to 1. */
  uvScale?: number;
  /** Base color texture multiplied into the material/vertex color. Its alpha multiplies opacity. */
  map?: Texture | null;
  /** Tangent-space normal map; the texture's sampler is shared with `map`. */
  normalMap?: Texture | null;
  /** Metallic (0..1, stored in pbrParams.x). Multiplied by the metallic-roughness map's blue channel. */
  metallic?: number;
  /** Roughness (0..1, stored in pbrParams.y). Multiplied by the metallic-roughness map's green channel. */
  roughness?: number;
  /** Self-illumination color added after lighting. Multiplied by the emissive map. Defaults to black. */
  emissive?: ColorValue;
  /** How strongly the occlusion map's red channel darkens ambient light (0..1, stored in pbrParams.z). */
  occlusionStrength?: number;
  /** glTF metallic-roughness texture: green = roughness, blue = metallic (red unused). */
  metallicRoughnessMap?: Texture | null;
  /** Emissive color texture multiplied by `emissive`. */
  emissiveMap?: Texture | null;
  /** Occlusion texture: red channel = ambient occlusion. */
  occlusionMap?: Texture | null;
  /** Whether scene fog (`scene.fog`) affects this material. Defaults to true. */
  fog?: boolean;
}

export class Material {
  readonly definition: MaterialDefinition;
  /** CPU copy of the group-1 uniform buffer (color vec4 + params vec4). */
  readonly uniformData = new Float32Array(MATERIAL_UNIFORM_FLOATS);
  private baseColorTexture: Texture | null = null;
  private normalTexture: Texture | null = null;
  private metallicRoughnessTexture: Texture | null = null;
  private emissiveTexture: Texture | null = null;
  private occlusionTexture: Texture | null = null;
  private transparentExplicit: boolean | null = null;
  private depthWriteExplicit: boolean | null = null;
  private cullModeValue: CullMode = 'back';
  private frontFaceValue: FrontFace = 'ccw';
  private blendModeValue: BlendMode = 'normal';
  private blendOverrides: Partial<BlendState> | null = null;
  private depthCompareValue: DepthCompare = 'less';
  private depthBiasValue = 0;
  private depthBiasSlopeScaleValue = 0;
  private depthBiasClampValue = 0;
  private stencilValue: StencilState = { ...DEFAULT_STENCIL };

  constructor(definition: MaterialDefinition, params: MaterialParams = {}) {
    this.definition = definition;
    const defaults = definition.defaults ?? {};
    this.transparentExplicit = params.transparent ?? defaults.transparent ?? null;
    this.depthWriteExplicit = params.depthWrite ?? defaults.depthWrite ?? null;
    this.setColor(params.color ?? defaults.color ?? [1, 1, 1]);
    this.setOpacity(params.opacity ?? defaults.opacity ?? 1);
    this.setShininess(params.shininess ?? defaults.shininess ?? 1);
    this.setNormalScale(params.normalScale ?? defaults.normalScale ?? 1);
    this.setUvScale(params.uvScale ?? defaults.uvScale ?? 1);
    this.setCullMode(params.cullMode ?? defaults.cullMode ?? 'back');
    this.setFrontFace(params.frontFace ?? defaults.frontFace ?? 'ccw');
    this.setBlendMode(params.blendMode ?? defaults.blendMode ?? 'normal');
    this.setBlend(params.blend !== undefined ? params.blend : (defaults.blend ?? null));
    this.setDepthCompare(params.depthCompare ?? defaults.depthCompare ?? 'less');
    this.setDepthBias(
      params.depthBias ?? defaults.depthBias ?? 0,
      params.depthBiasSlopeScale ?? defaults.depthBiasSlopeScale ?? 0,
      params.depthBiasClamp ?? defaults.depthBiasClamp ?? 0,
    );
    this.setStencil(params.stencil !== undefined ? params.stencil : (defaults.stencil ?? null));
    this.setMetallic(params.metallic ?? defaults.metallic ?? 0);
    this.setRoughness(params.roughness ?? defaults.roughness ?? 1);
    this.setOcclusionStrength(params.occlusionStrength ?? defaults.occlusionStrength ?? 0);
    this.setEmissive(params.emissive ?? defaults.emissive ?? 0x000000);
    this.setMap(params.map ?? null);
    this.setNormalMap(params.normalMap ?? null);
    this.setMetallicRoughnessMap(params.metallicRoughnessMap ?? null);
    this.setEmissiveMap(params.emissiveMap ?? null);
    this.setOcclusionMap(params.occlusionMap ?? null);
    this.setFog(params.fog ?? defaults.fog ?? true);
  }

  get color(): [number, number, number] {
    return [this.uniformData[COLOR_OFFSET], this.uniformData[COLOR_OFFSET + 1], this.uniformData[COLOR_OFFSET + 2]];
  }

  setColor(value: ColorValue): this {
    const [r, g, b] = colorToRgb(value);
    this.uniformData[COLOR_OFFSET] = r;
    this.uniformData[COLOR_OFFSET + 1] = g;
    this.uniformData[COLOR_OFFSET + 2] = b;
    return this;
  }

  get opacity(): number {
    return this.uniformData[COLOR_OFFSET + 3];
  }

  setOpacity(value: number): this {
    this.uniformData[COLOR_OFFSET + 3] = Math.min(1, Math.max(0, value));
    return this;
  }

  /** Whether the material is drawn in the blended, back-to-front transparent pass. */
  get transparent(): boolean {
    return (
      this.transparentExplicit ?? (this.opacity < 1 || this.blendModeValue !== 'normal' || this.hasCustomBlend)
    );
  }

  /** Pass `null` to fall back to the automatic `opacity < 1 || blendMode !== 'normal'` rule. */
  setTransparent(value: boolean | null): this {
    this.transparentExplicit = value;
    return this;
  }

  /** Whether fragments write depth. Transparent materials default to `false`. */
  get depthWrite(): boolean {
    return this.depthWriteExplicit ?? !this.transparent;
  }

  /** Pass `null` to fall back to the automatic `!transparent` rule. */
  setDepthWrite(value: boolean | null): this {
    this.depthWriteExplicit = value;
    return this;
  }

  get cullMode(): CullMode {
    return this.cullModeValue;
  }

  setCullMode(value: CullMode): this {
    this.cullModeValue = value;
    return this;
  }

  get frontFace(): FrontFace {
    return this.frontFaceValue;
  }

  setFrontFace(value: FrontFace): this {
    this.frontFaceValue = value;
    return this;
  }

  get blendMode(): BlendMode {
    return this.blendModeValue;
  }

  /** Changing the blend mode affects `transparent` unless it was set explicitly. */
  setBlendMode(value: BlendMode): this {
    this.blendModeValue = value;
    return this;
  }

  /** Effective blend state: the `blendMode` preset with any custom overrides applied. */
  get blend(): BlendState {
    return { ...BLEND_PRESETS[this.blendModeValue], ...this.blendOverrides };
  }

  /** True when at least one custom blend factor or equation overrides the preset. */
  get hasCustomBlend(): boolean {
    return this.blendOverrides !== null;
  }

  /** Sets custom blend overrides merged on top of the `blendMode` preset; `null` restores the preset. */
  setBlend(value: Partial<BlendState> | null): this {
    if (value === null || value === undefined) {
      this.blendOverrides = null;
      return this;
    }
    const overrides: Partial<BlendState> = {};
    if (value.srcColor !== undefined) overrides.srcColor = value.srcColor;
    if (value.dstColor !== undefined) overrides.dstColor = value.dstColor;
    if (value.srcAlpha !== undefined) overrides.srcAlpha = value.srcAlpha;
    if (value.dstAlpha !== undefined) overrides.dstAlpha = value.dstAlpha;
    if (value.equationColor !== undefined) overrides.equationColor = value.equationColor;
    if (value.equationAlpha !== undefined) overrides.equationAlpha = value.equationAlpha;
    this.blendOverrides = Object.keys(overrides).length > 0 ? overrides : null;
    return this;
  }

  get depthCompare(): DepthCompare {
    return this.depthCompareValue;
  }

  setDepthCompare(value: DepthCompare): this {
    this.depthCompareValue = value;
    return this;
  }

  get depthBias(): number {
    return this.depthBiasValue;
  }

  get depthBiasSlopeScale(): number {
    return this.depthBiasSlopeScaleValue;
  }

  get depthBiasClamp(): number {
    return this.depthBiasClampValue;
  }

  /** Sets constant / slope-scaled / clamped depth bias applied in the main pass. */
  setDepthBias(value: number, slopeScale = 0, clamp = 0): this {
    assertFiniteNumber('depthBias', value);
    assertFiniteNumber('depthBiasSlopeScale', slopeScale);
    assertFiniteNumber('depthBiasClamp', clamp);
    this.depthBiasValue = value;
    this.depthBiasSlopeScaleValue = slopeScale;
    this.depthBiasClampValue = clamp;
    return this;
  }

  /** Effective stencil state (front and back faces share one state). */
  get stencil(): StencilState {
    return { ...this.stencilValue };
  }

  /** True when any stencil field differs from the inert default (compare always, all ops keep, reference 0). */
  get hasCustomStencil(): boolean {
    const s = this.stencilValue;
    return (
      s.compare !== DEFAULT_STENCIL.compare ||
      s.reference !== DEFAULT_STENCIL.reference ||
      s.readMask !== DEFAULT_STENCIL.readMask ||
      s.writeMask !== DEFAULT_STENCIL.writeMask ||
      s.failOp !== DEFAULT_STENCIL.failOp ||
      s.depthFailOp !== DEFAULT_STENCIL.depthFailOp ||
      s.passOp !== DEFAULT_STENCIL.passOp
    );
  }

  /** Sets the stencil state from defaults plus the given fields; `null` resets to the inert default. */
  setStencil(value: Partial<StencilState> | null): this {
    const next: StencilState = { ...DEFAULT_STENCIL, ...(value ?? {}) };
    assertStencilByte('reference', next.reference);
    assertStencilByte('readMask', next.readMask);
    assertStencilByte('writeMask', next.writeMask);
    this.stencilValue = next;
    return this;
  }

  get shininess(): number {
    return this.uniformData[PARAMS_OFFSET];
  }

  setShininess(value: number): this {
    this.uniformData[PARAMS_OFFSET] = value;
    return this;
  }

  get normalScale(): [number, number] {
    return [this.uniformData[PARAMS_OFFSET + 1], this.uniformData[PARAMS_OFFSET + 2]];
  }

  setNormalScale(value: NormalScale): this {
    const [x, y] = normalScaleToPair(value);
    this.uniformData[PARAMS_OFFSET + 1] = x;
    this.uniformData[PARAMS_OFFSET + 2] = y;
    return this;
  }

  get uvScale(): number {
    return this.uniformData[PARAMS_OFFSET + 3];
  }

  setUvScale(value: number): this {
    this.uniformData[PARAMS_OFFSET + 3] = value;
    return this;
  }

  get map(): Texture | null {
    return this.baseColorTexture;
  }

  setMap(texture: Texture | null): this {
    this.baseColorTexture = texture;
    return this;
  }

  get normalMap(): Texture | null {
    return this.normalTexture;
  }

  setNormalMap(texture: Texture | null): this {
    this.normalTexture = texture;
    return this;
  }

  get metallic(): number {
    return this.uniformData[PBR_PARAMS_OFFSET];
  }

  setMetallic(value: number): this {
    this.uniformData[PBR_PARAMS_OFFSET] = Math.min(1, Math.max(0, value));
    return this;
  }

  get roughness(): number {
    return this.uniformData[PBR_PARAMS_OFFSET + 1];
  }

  setRoughness(value: number): this {
    this.uniformData[PBR_PARAMS_OFFSET + 1] = Math.min(1, Math.max(0, value));
    return this;
  }

  get occlusionStrength(): number {
    return this.uniformData[PBR_PARAMS_OFFSET + 2];
  }

  setOcclusionStrength(value: number): this {
    this.uniformData[PBR_PARAMS_OFFSET + 2] = Math.min(1, Math.max(0, value));
    return this;
  }

  get emissive(): [number, number, number] {
    return [
      this.uniformData[EMISSIVE_OFFSET],
      this.uniformData[EMISSIVE_OFFSET + 1],
      this.uniformData[EMISSIVE_OFFSET + 2],
    ];
  }

  setEmissive(value: ColorValue): this {
    const [r, g, b] = colorToRgb(value);
    this.uniformData[EMISSIVE_OFFSET] = r;
    this.uniformData[EMISSIVE_OFFSET + 1] = g;
    this.uniformData[EMISSIVE_OFFSET + 2] = b;
    return this;
  }

  get metallicRoughnessMap(): Texture | null {
    return this.metallicRoughnessTexture;
  }

  setMetallicRoughnessMap(texture: Texture | null): this {
    this.metallicRoughnessTexture = texture;
    return this;
  }

  get emissiveMap(): Texture | null {
    return this.emissiveTexture;
  }

  setEmissiveMap(texture: Texture | null): this {
    this.emissiveTexture = texture;
    return this;
  }

  get occlusionMap(): Texture | null {
    return this.occlusionTexture;
  }

  setOcclusionMap(texture: Texture | null): this {
    this.occlusionTexture = texture;
    return this;
  }

  /** Whether scene fog affects this material (stored in pbrParams.w). */
  get fog(): boolean {
    return this.uniformData[PBR_PARAMS_OFFSET + 3] > 0.5;
  }

  setFog(enabled: boolean): this {
    this.uniformData[PBR_PARAMS_OFFSET + 3] = enabled ? 1 : 0;
    return this;
  }
}
