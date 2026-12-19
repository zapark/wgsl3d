import { colorToRgb, type ColorValue } from '../math/Color';
import { Vec3 } from '../math/Vec3';

export type FogMode = 'linear' | 'exp2';

export interface FogOptions {
  /** Fog color blended into shaded fragments. Defaults to white. */
  color?: ColorValue;
  /** `'linear'` blends between `near` and `far`; `'exp2'` uses exponential-squared density. Defaults to `'linear'`. */
  mode?: FogMode;
  /** Linear fog start distance in world units (>= 0). Defaults to 10. */
  near?: number;
  /** Linear fog end distance in world units (> near). Defaults to 100. */
  far?: number;
  /** Exponential-squared density (> 0), used when `mode` is `'exp2'`. Defaults to 0.02. */
  density?: number;
}

function assertFiniteNonNegative(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`[wgsl-engine] Fog ${name} must be a non-negative finite number, got ${value}.`);
  }
}

/**
 * Scene fog applied to materials that have fog enabled. Assign to
 * `scene.fog` to enable; set to `null` to disable. The sky/background can opt
 * out per material with `Material.setFog(false)`.
 */
export class Fog {
  readonly color = new Vec3(1, 1, 1);
  mode: FogMode;
  near: number;
  far: number;
  density: number;

  constructor(options: FogOptions = {}) {
    this.color.set(...colorToRgb(options.color ?? 0xffffff));
    this.mode = options.mode ?? 'linear';
    if (this.mode !== 'linear' && this.mode !== 'exp2') {
      throw new Error(`[wgsl-engine] Fog mode must be "linear" or "exp2", got "${String(this.mode)}".`);
    }
    this.near = options.near ?? 10;
    this.far = options.far ?? 100;
    this.density = options.density ?? 0.02;
    assertFiniteNonNegative('near', this.near);
    if (!Number.isFinite(this.far) || this.far <= this.near) {
      throw new Error(`[wgsl-engine] Fog far must be a finite number greater than near, got ${this.far}.`);
    }
    if (!Number.isFinite(this.density) || this.density <= 0) {
      throw new Error(`[wgsl-engine] Fog density must be a positive finite number, got ${this.density}.`);
    }
  }
}
