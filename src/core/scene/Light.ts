import { colorToRgb, type ColorValue } from '../math/Color';
import { Vec3 } from '../math/Vec3';

/** Maximum number of directional lights packed into FrameUniforms. */
export const MAX_DIRECTIONAL_LIGHTS = 4;
/** Maximum number of point lights packed into FrameUniforms. */
export const MAX_POINT_LIGHTS = 4;
/** Maximum number of spot lights packed into FrameUniforms. */
export const MAX_SPOT_LIGHTS = 4;

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`[wgsl-engine] ${name} must be a positive finite number, got ${value}.`);
  }
}

function assertFiniteNonNegative(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`[wgsl-engine] ${name} must be a non-negative finite number, got ${value}.`);
  }
}

export interface AmbientLightOptions {
  color?: ColorValue;
  intensity?: number;
  /** Optional label shown in editors and saved scene documents. */
  name?: string;
}

/** Uniform ambient light added to every lit material. */
export class AmbientLight {
  name: string;
  readonly color = new Vec3(1, 1, 1);
  intensity: number;

  constructor(options: AmbientLightOptions = {}) {
    this.name = options.name ?? '';
    this.color.set(...colorToRgb(options.color ?? 0xffffff));
    this.intensity = options.intensity ?? 1;
  }
}

export interface DirectionalLightOptions {
  /** Direction the light travels (from the light source into the scene). Defaults to straight down. */
  direction?: readonly [number, number, number];
  color?: ColorValue;
  intensity?: number;
  /** Cast a shadow map from this light. Only the first shadow-casting directional light is used. */
  castShadow?: boolean;
  /** Shadow map resolution in pixels (square). Defaults to 1024. */
  shadowMapSize?: number;
  /** Half-size of the orthographic shadow frustum around the origin (world units). Defaults to 6. */
  shadowExtent?: number;
  /** Constant depth bias subtracted from the projected depth when sampling the shadow map. */
  shadowBias?: number;
  /** World-space offset along the surface normal applied before shadow projection. */
  shadowNormalBias?: number;
  /** Shadow strength in 0..1 (0 = lit, 1 = fully occluded). Defaults to 1. */
  shadowStrength?: number;
  /** PCF blur radius in shadow-map texels (0 = hard single-tap shadow, clamped to 0..4 at render time). Defaults to 0. */
  shadowSoftness?: number;
  /** Optional label shown in editors and saved scene documents. */
  name?: string;
}

/** Infinite directional light (like sunlight). At most MAX_DIRECTIONAL_LIGHTS are used per frame. */
export class DirectionalLight {
  name: string;
  readonly direction = new Vec3(0, -1, 0);
  readonly color = new Vec3(1, 1, 1);
  intensity: number;
  castShadow: boolean;
  shadowMapSize: number;
  shadowExtent: number;
  shadowBias: number;
  shadowNormalBias: number;
  shadowStrength: number;
  shadowSoftness: number;

  constructor(options: DirectionalLightOptions = {}) {
    this.name = options.name ?? '';
    if (options.direction) {
      this.direction.set(...options.direction);
      if (this.direction.lengthSq() === 0) this.direction.set(0, -1, 0);
      this.direction.normalize();
    }
    this.color.set(...colorToRgb(options.color ?? 0xffffff));
    this.intensity = options.intensity ?? 1;
    this.castShadow = options.castShadow ?? false;
    this.shadowMapSize = options.shadowMapSize ?? 1024;
    this.shadowExtent = options.shadowExtent ?? 6;
    this.shadowBias = options.shadowBias ?? 0.0015;
    this.shadowNormalBias = options.shadowNormalBias ?? 0.04;
    this.shadowStrength = options.shadowStrength ?? 1;
    this.shadowSoftness = options.shadowSoftness ?? 0;
  }
}

export interface PointLightOptions {
  /** World-space position of the light source. Defaults to the origin. */
  position?: readonly [number, number, number];
  color?: ColorValue;
  intensity?: number;
  /** Cutoff distance (world units, > 0): the light contributes nothing beyond it. Defaults to 10. */
  range?: number;
  /** Falloff exponent (>= 0): attenuation is `clamp(1 - distance / range, 0, 1) ^ decay`. Defaults to 2. */
  decay?: number;
  /** Cast a cube shadow map from this light. Only the first shadow-casting point light is used. */
  castShadow?: boolean;
  /** Shadow map resolution per cube face in pixels (square). Defaults to 512. */
  shadowMapSize?: number;
  /** Constant depth bias subtracted from the projected depth when sampling the shadow map. */
  shadowBias?: number;
  /** World-space offset along the surface normal applied before shadow projection. */
  shadowNormalBias?: number;
  /** Shadow strength in 0..1 (0 = lit, 1 = fully occluded). Defaults to 1. */
  shadowStrength?: number;
  /** PCF blur radius in shadow-map texels (0 = hard single-tap shadow, clamped to 0..4 at render time). Defaults to 0. */
  shadowSoftness?: number;
  /** Optional label shown in editors and saved scene documents. */
  name?: string;
}

/**
 * Omnidirectional point light with a finite range. At most MAX_POINT_LIGHTS are
 * used per frame. Attenuation is `pow(clamp(1 - distance / range, 0, 1), decay)`,
 * multiplied into the light color before the material light function is called.
 */
export class PointLight {
  name: string;
  readonly position = new Vec3(0, 0, 0);
  readonly color = new Vec3(1, 1, 1);
  intensity: number;
  range: number;
  decay: number;
  castShadow: boolean;
  shadowMapSize: number;
  shadowBias: number;
  shadowNormalBias: number;
  shadowStrength: number;
  shadowSoftness: number;

  constructor(options: PointLightOptions = {}) {
    this.name = options.name ?? '';
    if (options.position) this.position.set(...options.position);
    this.color.set(...colorToRgb(options.color ?? 0xffffff));
    this.intensity = options.intensity ?? 1;
    this.range = options.range ?? 10;
    this.decay = options.decay ?? 2;
    this.castShadow = options.castShadow ?? false;
    this.shadowMapSize = options.shadowMapSize ?? 512;
    this.shadowBias = options.shadowBias ?? 0.0015;
    this.shadowNormalBias = options.shadowNormalBias ?? 0.04;
    this.shadowStrength = options.shadowStrength ?? 1;
    this.shadowSoftness = options.shadowSoftness ?? 0;
    assertFinitePositive('PointLight range', this.range);
    assertFiniteNonNegative('PointLight decay', this.decay);
  }
}

export interface SpotLightOptions {
  /** World-space position of the light source. Defaults to the origin. */
  position?: readonly [number, number, number];
  /** World-space point the light aims at. Takes precedence over `direction` when provided. */
  target?: readonly [number, number, number];
  /** Direction the light travels (from the light source into the scene). Defaults to straight down. */
  direction?: readonly [number, number, number];
  color?: ColorValue;
  intensity?: number;
  /** Cutoff distance (world units, > 0). Defaults to 14. */
  range?: number;
  /** Falloff exponent (>= 0). Defaults to 2. */
  decay?: number;
  /** Half-angle of the full-brightness cone in degrees, in (0, 90]. Defaults to 25. */
  angle?: number;
  /** Soft edge fraction in 0..1 between the inner cone (`angle * (1 - penumbra)`) and `angle`. Defaults to 0.3. */
  penumbra?: number;
  /** Cast a perspective shadow map from this light. Only the first shadow-casting spot light is used. */
  castShadow?: boolean;
  /** Shadow map resolution in pixels (square). Defaults to 1024. */
  shadowMapSize?: number;
  /** Constant depth bias subtracted from the projected depth when sampling the shadow map. */
  shadowBias?: number;
  /** World-space offset along the surface normal applied before shadow projection. */
  shadowNormalBias?: number;
  /** Shadow strength in 0..1 (0 = lit, 1 = fully occluded). Defaults to 1. */
  shadowStrength?: number;
  /** PCF blur radius in shadow-map texels (0 = hard single-tap shadow, clamped to 0..4 at render time). Defaults to 0. */
  shadowSoftness?: number;
  /** Optional label shown in editors and saved scene documents. */
  name?: string;
}

/**
 * Cone-shaped spot light with a finite range. At most MAX_SPOT_LIGHTS are used
 * per frame. Attenuation combines the range falloff with `smoothstep` over the
 * penumbra between the inner and outer cone angles.
 */
export class SpotLight {
  name: string;
  readonly position = new Vec3(0, 0, 0);
  readonly direction = new Vec3(0, -1, 0);
  readonly color = new Vec3(1, 1, 1);
  intensity: number;
  range: number;
  decay: number;
  /** Half-angle of the outer cone in degrees. */
  angle: number;
  /** Soft edge fraction in 0..1 between the inner and outer cone. */
  penumbra: number;
  castShadow: boolean;
  shadowMapSize: number;
  shadowBias: number;
  shadowNormalBias: number;
  shadowStrength: number;
  shadowSoftness: number;

  constructor(options: SpotLightOptions = {}) {
    this.name = options.name ?? '';
    if (options.position) this.position.set(...options.position);
    if (options.target) {
      this.direction.set(
        options.target[0] - this.position.x,
        options.target[1] - this.position.y,
        options.target[2] - this.position.z,
      );
    } else if (options.direction) {
      this.direction.set(...options.direction);
    }
    if (this.direction.lengthSq() === 0) this.direction.set(0, -1, 0);
    this.direction.normalize();
    this.color.set(...colorToRgb(options.color ?? 0xffffff));
    this.intensity = options.intensity ?? 1;
    this.range = options.range ?? 14;
    this.decay = options.decay ?? 2;
    this.angle = options.angle ?? 25;
    this.penumbra = options.penumbra ?? 0.3;
    this.castShadow = options.castShadow ?? false;
    this.shadowMapSize = options.shadowMapSize ?? 1024;
    this.shadowBias = options.shadowBias ?? 0.0015;
    this.shadowNormalBias = options.shadowNormalBias ?? 0.04;
    this.shadowStrength = options.shadowStrength ?? 1;
    this.shadowSoftness = options.shadowSoftness ?? 0;
    assertFinitePositive('SpotLight range', this.range);
    assertFiniteNonNegative('SpotLight decay', this.decay);
    if (!Number.isFinite(this.angle) || this.angle <= 0 || this.angle > 90) {
      throw new Error(`[wgsl-engine] SpotLight angle must be in (0, 90] degrees, got ${this.angle}.`);
    }
    if (!Number.isFinite(this.penumbra) || this.penumbra < 0 || this.penumbra > 1) {
      throw new Error(`[wgsl-engine] SpotLight penumbra must be in [0, 1], got ${this.penumbra}.`);
    }
  }
}
