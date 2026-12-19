// Adaptive quality controller: trades error threshold (tau) and render scale against a frame-time budget.

export type AutoQualityState = 'idle' | 'steady' | 'degrade' | 'recover';

export interface AutoQualityOptions {
  /** When false, samples are ignored and `addSample` always returns null. Defaults to true. */
  enabled?: boolean;
  /** Target frame rate in frames per second; budget is `1000 / targetFps` ms. Defaults to 60. */
  targetFps?: number;
  /** Initial error threshold in pixels. Defaults to 2. */
  initialTau?: number;
  /** Lowest error threshold (finest cut). Defaults to 1. */
  minTau?: number;
  /** Highest error threshold (coarsest cut). Defaults to 8. */
  maxTau?: number;
  /** Factor applied to tau on each degrade / recover step (> 1). Defaults to 1.35. */
  tauStep?: number;
  /** Initial render scale in (0, maxRenderScale]. Defaults to maxRenderScale. */
  initialRenderScale?: number;
  /** Lowest render scale (strongest downgrade). Defaults to 0.5. */
  minRenderScale?: number;
  /** Highest render scale (native resolution). Defaults to 1. */
  maxRenderScale?: number;
  /** Factor applied to render scale on each degrade / recover step, in (0, 1). Defaults to 0.85. */
  renderScaleStep?: number;
  /** Frame samples per evaluation window. Defaults to 30. */
  sampleFrames?: number;
  /** Windows skipped after an adjustment before evaluating again. Defaults to 2. */
  cooldownWindows?: number;
  /** Degrade when window average milliseconds exceed `budget * degradeRatio` (> 1). Defaults to 1.15. */
  degradeRatio?: number;
  /** Recover when window average milliseconds fall below `budget * recoverRatio` (< 1). Defaults to 0.75. */
  recoverRatio?: number;
}

export interface AutoQualityDecision {
  action: 'degrade' | 'recover';
  /** What changed in this step. */
  changed: 'tau' | 'renderScale';
  tau: number;
  renderScale: number;
  averageMs: number;
  fps: number;
}

const EPSILON = 1e-6;

function finitePositive(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`[wgsl-engine] AutoQuality ${label} must be a finite number > 0, got ${String(value)}.`);
  }
  return value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Frame-sample driven auto quality. Each complete window of `sampleFrames`
 * samples is evaluated against the target frame budget:
 *
 * - Over budget: raise `tau` (coarser Nanite cut) toward `maxTau`; once `tau`
 *   is maxed, lower `renderScale` toward `minRenderScale`.
 * - Well under budget: raise `renderScale` toward `maxRenderScale`; once
 *   native resolution is restored, lower `tau` toward `minTau`.
 *
 * Adjustments are separated by `cooldownWindows` windows and guarded by
 * hysteresis (`degradeRatio` / `recoverRatio`) so the controller does not
 * oscillate around the budget.
 */
export class AutoQualityController {
  private _enabled: boolean;
  private _targetFps: number;
  private readonly _minTau: number;
  private readonly _maxTau: number;
  private readonly _tauStep: number;
  private readonly _minRenderScale: number;
  private readonly _maxRenderScale: number;
  private readonly _renderScaleStep: number;
  private readonly _sampleFrames: number;
  private readonly _cooldownWindows: number;
  private readonly _degradeRatio: number;
  private readonly _recoverRatio: number;
  private readonly _initialTau: number;
  private readonly _initialRenderScale: number;

  private _tau: number;
  private _renderScale: number;
  private _state: AutoQualityState = 'idle';
  private _adjustments = 0;
  private _averageMs = 0;
  private _fps = 0;
  private windowFrames = 0;
  private windowMs = 0;
  private cooldownLeft = 0;

  constructor(options: AutoQualityOptions = {}) {
    this._enabled = options.enabled ?? true;
    this._targetFps = finitePositive(options.targetFps ?? 60, 'targetFps');
    this._minTau = finitePositive(options.minTau ?? 1, 'minTau');
    this._maxTau = finitePositive(options.maxTau ?? 8, 'maxTau');
    if (this._maxTau < this._minTau) {
      throw new Error(
        `[wgsl-engine] AutoQuality maxTau (${this._maxTau}) must be >= minTau (${this._minTau}).`,
      );
    }
    this._tauStep = finitePositive(options.tauStep ?? 1.35, 'tauStep');
    if (this._tauStep <= 1) {
      throw new Error(`[wgsl-engine] AutoQuality tauStep must be > 1, got ${this._tauStep}.`);
    }
    const minScale = finitePositive(options.minRenderScale ?? 0.5, 'minRenderScale');
    const maxScale = finitePositive(options.maxRenderScale ?? 1, 'maxRenderScale');
    if (minScale > maxScale) {
      throw new Error(
        `[wgsl-engine] AutoQuality minRenderScale (${minScale}) must be <= maxRenderScale (${maxScale}).`,
      );
    }
    if (maxScale > 1) {
      throw new Error(`[wgsl-engine] AutoQuality maxRenderScale must be <= 1, got ${maxScale}.`);
    }
    this._minRenderScale = minScale;
    this._maxRenderScale = maxScale;
    const scaleStep = finitePositive(options.renderScaleStep ?? 0.85, 'renderScaleStep');
    if (scaleStep >= 1) {
      throw new Error(`[wgsl-engine] AutoQuality renderScaleStep must be in (0, 1), got ${scaleStep}.`);
    }
    this._renderScaleStep = scaleStep;
    const sampleFrames = options.sampleFrames ?? 30;
    if (!Number.isInteger(sampleFrames) || sampleFrames < 1) {
      throw new Error(
        `[wgsl-engine] AutoQuality sampleFrames must be a positive integer, got ${String(sampleFrames)}.`,
      );
    }
    this._sampleFrames = sampleFrames;
    const cooldownWindows = options.cooldownWindows ?? 2;
    if (!Number.isInteger(cooldownWindows) || cooldownWindows < 0) {
      throw new Error(
        `[wgsl-engine] AutoQuality cooldownWindows must be a non-negative integer, got ${String(cooldownWindows)}.`,
      );
    }
    this._cooldownWindows = cooldownWindows;
    const degradeRatio = finitePositive(options.degradeRatio ?? 1.15, 'degradeRatio');
    if (degradeRatio <= 1) {
      throw new Error(`[wgsl-engine] AutoQuality degradeRatio must be > 1, got ${degradeRatio}.`);
    }
    this._degradeRatio = degradeRatio;
    const recoverRatio = finitePositive(options.recoverRatio ?? 0.75, 'recoverRatio');
    if (recoverRatio >= 1) {
      throw new Error(`[wgsl-engine] AutoQuality recoverRatio must be in (0, 1), got ${recoverRatio}.`);
    }
    this._recoverRatio = recoverRatio;

    const initialTau = finitePositive(options.initialTau ?? 2, 'initialTau');
    this._initialTau = clamp(initialTau, this._minTau, this._maxTau);
    const initialScale = finitePositive(options.initialRenderScale ?? maxScale, 'initialRenderScale');
    this._initialRenderScale = clamp(initialScale, minScale, maxScale);
    this._tau = this._initialTau;
    this._renderScale = this._initialRenderScale;
  }

  get enabled(): boolean {
    return this._enabled;
  }

  get targetFps(): number {
    return this._targetFps;
  }

  /** Frame budget in milliseconds (`1000 / targetFps`). */
  get budgetMs(): number {
    return 1000 / this._targetFps;
  }

  get tau(): number {
    return this._tau;
  }

  get renderScale(): number {
    return this._renderScale;
  }

  get qualityState(): AutoQualityState {
    return this._state;
  }

  /** Total number of quality adjustments performed since construction / reset. */
  get adjustments(): number {
    return this._adjustments;
  }

  get averageMs(): number {
    return this._averageMs;
  }

  get fps(): number {
    return this._fps;
  }

  get minTau(): number {
    return this._minTau;
  }

  get maxTau(): number {
    return this._maxTau;
  }

  get minRenderScale(): number {
    return this._minRenderScale;
  }

  get maxRenderScale(): number {
    return this._maxRenderScale;
  }

  get sampleFrames(): number {
    return this._sampleFrames;
  }

  setEnabled(enabled: boolean): void {
    if (this._enabled === enabled) return;
    this._enabled = enabled;
    this.windowFrames = 0;
    this.windowMs = 0;
    this.cooldownLeft = 0;
    if (!enabled) this._state = 'idle';
  }

  /** Updates the target frame rate; restarts the evaluation window on change. */
  setTargetFps(fps: number): number {
    const value = finitePositive(fps, 'targetFps');
    if (value !== this._targetFps) {
      this._targetFps = value;
      this.windowFrames = 0;
      this.windowMs = 0;
      this.cooldownLeft = 0;
    }
    return this._targetFps;
  }

  /** Manually overrides tau; clamps to `[minTau, maxTau]` and restarts the evaluation window. */
  setTau(tau: number): number {
    const value = finitePositive(tau, 'tau');
    this._tau = clamp(value, this._minTau, this._maxTau);
    this.windowFrames = 0;
    this.windowMs = 0;
    this.cooldownLeft = 0;
    return this._tau;
  }

  /** Manually overrides render scale; clamps to `[minRenderScale, maxRenderScale]`. */
  setRenderScale(scale: number): number {
    const value = finitePositive(scale, 'renderScale');
    this._renderScale = clamp(value, this._minRenderScale, this._maxRenderScale);
    this.windowFrames = 0;
    this.windowMs = 0;
    this.cooldownLeft = 0;
    return this._renderScale;
  }

  /** Restores initial tau / render scale, clears samples, cooldown, state and counter. */
  reset(): void {
    this._tau = this._initialTau;
    this._renderScale = this._initialRenderScale;
    this._state = 'idle';
    this._adjustments = 0;
    this._averageMs = 0;
    this._fps = 0;
    this.windowFrames = 0;
    this.windowMs = 0;
    this.cooldownLeft = 0;
  }

  /**
   * Records one frame duration in milliseconds. Returns a decision when an
   * adjustment was applied in this call, otherwise null.
   */
  addSample(deltaMs: number): AutoQualityDecision | null {
    if (typeof deltaMs !== 'number' || !Number.isFinite(deltaMs) || deltaMs < 0) {
      throw new Error(`[wgsl-engine] AutoQuality sample must be a finite number >= 0, got ${String(deltaMs)}.`);
    }
    if (!this._enabled) return null;
    this.windowMs += deltaMs;
    this.windowFrames++;
    if (this.windowFrames < this._sampleFrames) return null;

    const averageMs = this.windowMs / this.windowFrames;
    this.windowFrames = 0;
    this.windowMs = 0;
    this._averageMs = averageMs;
    this._fps = averageMs > 0 ? 1000 / averageMs : 0;

    if (this.cooldownLeft > 0) {
      this.cooldownLeft--;
      return null;
    }

    const budget = this.budgetMs;
    if (averageMs > budget * this._degradeRatio) {
      if (this._tau < this._maxTau - EPSILON) {
        this._tau = Math.min(this._maxTau, this._tau * this._tauStep);
        this._state = 'degrade';
        this._adjustments++;
        this.cooldownLeft = this._cooldownWindows;
        return {
          action: 'degrade',
          changed: 'tau',
          tau: this._tau,
          renderScale: this._renderScale,
          averageMs,
          fps: this._fps,
        };
      }
      if (this._renderScale > this._minRenderScale + EPSILON) {
        this._renderScale = Math.max(this._minRenderScale, this._renderScale * this._renderScaleStep);
        this._state = 'degrade';
        this._adjustments++;
        this.cooldownLeft = this._cooldownWindows;
        return {
          action: 'degrade',
          changed: 'renderScale',
          tau: this._tau,
          renderScale: this._renderScale,
          averageMs,
          fps: this._fps,
        };
      }
      this._state = 'steady';
      return null;
    }

    if (averageMs < budget * this._recoverRatio) {
      if (this._renderScale < this._maxRenderScale - EPSILON) {
        this._renderScale = Math.min(this._maxRenderScale, this._renderScale / this._renderScaleStep);
        this._state = 'recover';
        this._adjustments++;
        this.cooldownLeft = this._cooldownWindows;
        return {
          action: 'recover',
          changed: 'renderScale',
          tau: this._tau,
          renderScale: this._renderScale,
          averageMs,
          fps: this._fps,
        };
      }
      if (this._tau > this._minTau + EPSILON) {
        this._tau = Math.max(this._minTau, this._tau / this._tauStep);
        this._state = 'recover';
        this._adjustments++;
        this.cooldownLeft = this._cooldownWindows;
        return {
          action: 'recover',
          changed: 'tau',
          tau: this._tau,
          renderScale: this._renderScale,
          averageMs,
          fps: this._fps,
        };
      }
      this._state = 'steady';
      return null;
    }

    this._state = 'steady';
    return null;
  }
}
