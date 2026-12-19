/** Built-in easing curve names. */
export type EasingName = 'linear' | 'smoothstep' | 'ease-in' | 'ease-out' | 'ease-in-out';

/** Custom easing curve; receives an input in [0, 1] and returns the eased fraction. */
export type EasingFunction = (t: number) => number;

/** Built-in easing name or a custom function. */
export type Easing = EasingName | EasingFunction;

/** How `Timeline.apply(time)` maps times outside `[0, duration]`. */
export type LoopMode = 'clamp' | 'loop' | 'ping-pong';

/** Built-in easing curves: linear, cubic smoothstep, and cubic in/out. */
export const easings: Readonly<Record<EasingName, EasingFunction>> = {
  linear: (t) => t,
  smoothstep: (t) => t * t * (3 - 2 * t),
  'ease-in': (t) => t * t * t,
  'ease-out': (t) => 1 - (1 - t) ** 3,
  'ease-in-out': (t) => (t < 0.5 ? 4 * t * t * t : 1 - (2 - 2 * t) ** 3 / 2),
};

const EASING_NAMES = 'linear, smoothstep, ease-in, ease-out, ease-in-out';

/** Resolves an easing name/function into a clamped function over [0, 1]. */
export function resolveEasing(easing: Easing | undefined, label: string): EasingFunction {
  const candidate = easing ?? 'linear';
  let fn: EasingFunction;
  if (typeof candidate === 'function') {
    fn = candidate;
  } else {
    const named = easings[candidate as EasingName];
    if (!named) {
      throw new Error(
        `[wgsl-engine] ${label} has unknown easing "${String(candidate)}" (expected ${EASING_NAMES} or a function).`,
      );
    }
    fn = named;
  }
  return (t) => fn(t <= 0 ? 0 : t >= 1 ? 1 : t);
}

/** Evaluates an easing curve at `t` (clamped to [0, 1]). */
export function evaluateEasing(easing: Easing, t: number): number {
  return resolveEasing(easing, 'evaluateEasing')(t);
}

export interface Keyframe<T> {
  /** Time in seconds. Keyframe times must be strictly increasing within a track. */
  time: number;
  value: T;
  /** Easing for the interval from this keyframe to the next. Defaults to the track's `defaultEasing`, then 'linear'. */
  easing?: Easing;
}

export type ScalarKeyframe = Keyframe<number>;
export type Vec3Keyframe = Keyframe<readonly [number, number, number]>;

export interface ScalarTrackOptions {
  /** Writes the evaluated number back to the animated property. */
  set: (value: number) => void;
  keys: readonly ScalarKeyframe[];
  /** Easing used by keyframes that omit `easing`. Defaults to 'linear'. */
  defaultEasing?: Easing;
}

export interface Vec3TrackOptions {
  /** Writes the evaluated vector back to the animated property, e.g. `(x, y, z) => light.color.set(x, y, z)`. */
  set: (x: number, y: number, z: number) => void;
  keys: readonly Vec3Keyframe[];
  /** Easing used by keyframes that omit `easing`. Defaults to 'linear'. */
  defaultEasing?: Easing;
}

interface ScalarKey {
  time: number;
  value: number;
  easing: EasingFunction;
}

interface Vec3Key {
  time: number;
  value: readonly [number, number, number];
  easing: EasingFunction;
}

function assertFinite(value: number, label: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`[wgsl-engine] ${label} must be a finite number, got ${value}.`);
  }
}

function assertKeyTimes(keys: readonly { time: number }[], label: string): void {
  if (!Array.isArray(keys) || keys.length === 0) {
    throw new Error(`[wgsl-engine] ${label} requires at least one keyframe.`);
  }
  for (let i = 0; i < keys.length; i++) {
    assertFinite(keys[i].time, `${label} keyframe ${i} time`);
    if (i > 0 && keys[i].time <= keys[i - 1].time) {
      throw new Error(
        `[wgsl-engine] ${label} keyframe times must be strictly increasing: keyframe ${i} time ${keys[i].time} must be greater than keyframe ${i - 1} time ${keys[i - 1].time}.`,
      );
    }
  }
}

function intervalIndex(keys: readonly { time: number }[], time: number): number {
  let low = 0;
  let high = keys.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (keys[mid].time <= time) low = mid;
    else high = mid;
  }
  return low;
}

/**
 * Keyframe timeline for numeric properties. Tracks are driven through setters,
 * so any scalar (intensity, fov, ...) or Vec3 property (position, rotation,
 * scale, light color) can be animated without the timeline knowing the owner.
 * `apply(time)` evaluates every track at absolute `time` and is idempotent, so
 * previewing and offline rendering can share the same timeline.
 */
export class Timeline {
  /** How times outside `[0, duration]` are mapped. Defaults to 'clamp'. */
  loopMode: LoopMode = 'clamp';

  private readonly tracks: Array<(time: number) => void> = [];
  private maxTime = 0;

  /** Largest keyframe time across all tracks (0 when empty). */
  get duration(): number {
    return this.maxTime;
  }

  /** Number of registered tracks. */
  get trackCount(): number {
    return this.tracks.length;
  }

  /** Adds a scalar track. Returns `this` for chaining. */
  addScalar(options: ScalarTrackOptions): this {
    const label = `Timeline scalar track ${this.tracks.length}`;
    if (typeof options.set !== 'function') {
      throw new Error(`[wgsl-engine] ${label} requires a set function.`);
    }
    const defaultEasing = resolveEasing(options.defaultEasing, `${label} defaultEasing`);
    assertKeyTimes(options.keys, label);
    const keys: ScalarKey[] = options.keys.map((key, i) => {
      assertFinite(key.value, `${label} keyframe ${i} value`);
      return {
        time: key.time,
        value: key.value,
        easing: resolveEasing(key.easing ?? defaultEasing, `${label} keyframe ${i}`),
      };
    });
    this.maxTime = Math.max(this.maxTime, keys[keys.length - 1].time);
    const set = options.set;
    this.tracks.push((time) => {
      set(evaluateScalarKeys(keys, time));
    });
    return this;
  }

  /** Adds a Vec3 track (position, rotation, scale, color, ...). Returns `this` for chaining. */
  addVec3(options: Vec3TrackOptions): this {
    const label = `Timeline vec3 track ${this.tracks.length}`;
    if (typeof options.set !== 'function') {
      throw new Error(`[wgsl-engine] ${label} requires a set function.`);
    }
    const defaultEasing = resolveEasing(options.defaultEasing, `${label} defaultEasing`);
    assertKeyTimes(options.keys, label);
    const keys: Vec3Key[] = options.keys.map((key, i) => {
      const { value } = key;
      if (!Array.isArray(value) || value.length !== 3) {
        throw new Error(`[wgsl-engine] ${label} keyframe ${i} value must be a [x, y, z] triple.`);
      }
      const [x, y, z] = value;
      assertFinite(x, `${label} keyframe ${i} value[0]`);
      assertFinite(y, `${label} keyframe ${i} value[1]`);
      assertFinite(z, `${label} keyframe ${i} value[2]`);
      return {
        time: key.time,
        value: [x, y, z] as const,
        easing: resolveEasing(key.easing ?? defaultEasing, `${label} keyframe ${i}`),
      };
    });
    this.maxTime = Math.max(this.maxTime, keys[keys.length - 1].time);
    const set = options.set;
    this.tracks.push((time) => {
      const [x, y, z] = evaluateVec3Keys(keys, time);
      set(x, y, z);
    });
    return this;
  }

  /** Removes every track and resets `duration` to 0. Returns `this` for chaining. */
  clear(): this {
    this.tracks.length = 0;
    this.maxTime = 0;
    return this;
  }

  /**
   * Evaluates all tracks at `time` (seconds) and writes the results to their
   * setters. Times outside `[0, duration]` follow `loopMode`. Calling `apply`
   * with the same time always produces the same property values.
   */
  apply(time: number): void {
    if (!Number.isFinite(time)) {
      throw new Error(`[wgsl-engine] Timeline.apply time must be a finite number, got ${time}.`);
    }
    const local = this.toLocalTime(time);
    for (const track of this.tracks) track(local);
  }

  private toLocalTime(time: number): number {
    const duration = this.maxTime;
    if (duration <= 0) return 0;
    if (this.loopMode === 'loop') {
      const m = time % duration;
      return m < 0 ? m + duration : m;
    }
    if (this.loopMode === 'ping-pong') {
      const cycle = duration * 2;
      const m = ((time % cycle) + cycle) % cycle;
      return m <= duration ? m : cycle - m;
    }
    return time <= 0 ? 0 : time >= duration ? duration : time;
  }
}

function evaluateScalarKeys(keys: readonly ScalarKey[], time: number): number {
  const first = keys[0];
  if (time <= first.time) return first.value;
  const last = keys[keys.length - 1];
  if (time >= last.time) return last.value;
  const i = intervalIndex(keys, time);
  const k0 = keys[i];
  const k1 = keys[i + 1];
  const u = k0.easing((time - k0.time) / (k1.time - k0.time));
  return k0.value + (k1.value - k0.value) * u;
}

function evaluateVec3Keys(keys: readonly Vec3Key[], time: number): readonly [number, number, number] {
  const first = keys[0];
  if (time <= first.time) return first.value;
  const last = keys[keys.length - 1];
  if (time >= last.time) return last.value;
  const i = intervalIndex(keys, time);
  const k0 = keys[i];
  const k1 = keys[i + 1];
  const u = k0.easing((time - k0.time) / (k1.time - k0.time));
  return [
    k0.value[0] + (k1.value[0] - k0.value[0]) * u,
    k0.value[1] + (k1.value[1] - k0.value[1]) * u,
    k0.value[2] + (k1.value[2] - k0.value[2]) * u,
  ];
}
