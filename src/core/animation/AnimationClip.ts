import { quaternionToEulerXYZ, slerpQuaternion } from '../math/quaternion';
import type { Object3D } from '../scene/Object3D';

export type AnimationLoopMode = 'once' | 'repeat' | 'pingpong';
export type AnimationInterpolation = 'STEP' | 'LINEAR' | 'CUBICSPLINE';
export type AnimationPath = 'translation' | 'rotation' | 'scale';

/** One sampled property of an `Object3D`, stored in glTF accessor layout. */
export interface AnimationTrack {
  /** Object whose local transform is driven by this track (usually a glTF node / skeleton joint). */
  target: Object3D;
  path: AnimationPath;
  interpolation: AnimationInterpolation;
  /** Keyframe times in seconds, strictly increasing. */
  times: Float32Array;
  /**
   * Raw sampler output in glTF layout. `STEP` / `LINEAR` tracks store one value
   * per key (vec3 for translation/scale, quaternion `[x, y, z, w]` for rotation);
   * `CUBICSPLINE` tracks store three values per key: in-tangent, value, out-tangent.
   */
  values: Float32Array;
}

export class AnimationClip {
  readonly name: string;
  readonly tracks: readonly AnimationTrack[];
  /** Largest keyframe time across all tracks (0 for an empty clip). */
  readonly duration: number;

  constructor(name: string, tracks: readonly AnimationTrack[]) {
    this.name = name;
    let duration = 0;
    for (const track of tracks) {
      validateTrack(name, track);
      const last = track.times[track.times.length - 1]!;
      if (last > duration) duration = last;
    }
    this.tracks = [...tracks];
    this.duration = duration;
  }

  /** Samples every track at `time` (seconds) and writes the results to the targets' local transforms. */
  evaluate(time: number): this {
    const t = Number.isFinite(time) ? time : 0;
    for (const track of this.tracks) sampleTrack(track, t);
    return this;
  }
}

export interface AnimationMixerOptions {
  /** Loop behaviour: `'once'` clamps, `'repeat'` wraps, `'pingpong'` mirrors. Defaults to `'repeat'`. */
  loop?: AnimationLoopMode;
  /** Playback speed multiplier (negative plays backwards). Defaults to 1. */
  speed?: number;
  /** Initial accumulated time in seconds. Defaults to 0. */
  time?: number;
}

/**
 * Drives an `AnimationClip` over time. `time` is the accumulated (unwrapped)
 * play time; `clipTime` maps it into `[0, duration]` according to `loop`.
 * Rendering is deterministic: call `update(delta)` per frame (preview) or
 * `setTime(seconds)` per frame (offline export).
 */
export class AnimationMixer {
  readonly clip: AnimationClip;
  loop: AnimationLoopMode;
  speed: number;
  time: number;

  constructor(clip: AnimationClip, options: AnimationMixerOptions = {}) {
    this.clip = clip;
    this.loop = options.loop ?? 'repeat';
    if (this.loop !== 'once' && this.loop !== 'repeat' && this.loop !== 'pingpong') {
      throw new Error(
        `[wgsl-engine] AnimationMixer loop must be "once", "repeat" or "pingpong", got "${String(this.loop)}".`,
      );
    }
    this.speed = options.speed ?? 1;
    this.time = options.time ?? 0;
  }

  get duration(): number {
    return this.clip.duration;
  }

  /** Play time mapped into `[0, duration]` using the active loop mode. */
  get clipTime(): number {
    const duration = this.clip.duration;
    if (duration <= 0) return 0;
    switch (this.loop) {
      case 'once':
        return Math.min(duration, Math.max(0, this.time));
      case 'repeat':
        return ((this.time % duration) + duration) % duration;
      case 'pingpong': {
        const period = 2 * duration;
        const m = ((this.time % period) + period) % period;
        return m <= duration ? m : period - m;
      }
    }
  }

  /** Advances accumulated time by `deltaSeconds * speed` and applies the clip. */
  update(deltaSeconds: number): this {
    this.time += deltaSeconds * this.speed;
    return this.apply();
  }

  /** Sets accumulated time directly and applies the clip. */
  setTime(seconds: number): this {
    this.time = seconds;
    return this.apply();
  }

  /** Evaluates the clip at `clipTime` and writes the poses to the targets. */
  apply(): this {
    this.clip.evaluate(this.clipTime);
    return this;
  }
}

const scratchQuaternion = new Float32Array(4);

function validateTrack(clipName: string, track: AnimationTrack): void {
  const { path, interpolation, times, values } = track;
  if (path !== 'translation' && path !== 'rotation' && path !== 'scale') {
    throw new Error(`[wgsl-engine] AnimationClip "${clipName}" has unsupported track path "${String(path)}".`);
  }
  if (interpolation !== 'STEP' && interpolation !== 'LINEAR' && interpolation !== 'CUBICSPLINE') {
    throw new Error(
      `[wgsl-engine] AnimationClip "${clipName}" has unsupported interpolation "${String(interpolation)}".`,
    );
  }
  if (times.length === 0) {
    throw new Error(`[wgsl-engine] AnimationClip "${clipName}" track "${path}" has no keyframes.`);
  }
  for (let i = 0; i < times.length; i++) {
    const t = times[i]!;
    if (!Number.isFinite(t)) {
      throw new Error(`[wgsl-engine] AnimationClip "${clipName}" track "${path}" has a non-finite keyframe time.`);
    }
    if (i > 0 && t <= times[i - 1]!) {
      throw new Error(
        `[wgsl-engine] AnimationClip "${clipName}" track "${path}" keyframe times must be strictly increasing (${times[i - 1]} >= ${t}).`,
      );
    }
  }
  const components = path === 'rotation' ? 4 : 3;
  const expected = times.length * components * (interpolation === 'CUBICSPLINE' ? 3 : 1);
  if (values.length !== expected) {
    throw new Error(
      `[wgsl-engine] AnimationClip "${clipName}" track "${path}" values length ${values.length} does not match ${times.length} keys (expected ${expected}).`,
    );
  }
}

function sampleTrack(track: AnimationTrack, time: number): void {
  const { times, values, interpolation, path, target } = track;
  const components = path === 'rotation' ? 4 : 3;
  const count = times.length;
  let x = 0;
  let y = 0;
  let z = 0;
  let w = 1;

  if (time <= times[0]!) {
    const offset = valueOffset(0, components, interpolation);
    x = values[offset]!;
    y = values[offset + 1]!;
    z = values[offset + 2]!;
    if (components === 4) w = values[offset + 3]!;
  } else if (time >= times[count - 1]!) {
    const offset = valueOffset(count - 1, components, interpolation);
    x = values[offset]!;
    y = values[offset + 1]!;
    z = values[offset + 2]!;
    if (components === 4) w = values[offset + 3]!;
  } else {
    let lo = 0;
    let hi = count - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (times[mid]! <= time) lo = mid;
      else hi = mid;
    }
    const t0 = times[lo]!;
    const t1 = times[lo + 1]!;
    const alpha = t1 > t0 ? (time - t0) / (t1 - t0) : 0;
    const keyStride = interpolation === 'CUBICSPLINE' ? components * 3 : components;
    const o0 = lo * keyStride;
    const o1 = (lo + 1) * keyStride;
    if (interpolation === 'STEP') {
      x = values[o0]!;
      y = values[o0 + 1]!;
      z = values[o0 + 2]!;
      if (components === 4) w = values[o0 + 3]!;
    } else if (interpolation === 'LINEAR') {
      if (components === 4) {
        slerpQuaternion(values, o0, values, o1, alpha, scratchQuaternion, 0);
        x = scratchQuaternion[0]!;
        y = scratchQuaternion[1]!;
        z = scratchQuaternion[2]!;
        w = scratchQuaternion[3]!;
      } else {
        x = values[o0]! + (values[o1]! - values[o0]!) * alpha;
        y = values[o0 + 1]! + (values[o1 + 1]! - values[o0 + 1]!) * alpha;
        z = values[o0 + 2]! + (values[o1 + 2]! - values[o0 + 2]!) * alpha;
      }
    } else {
      const dt = t1 - t0;
      const s = alpha;
      const s2 = s * s;
      const s3 = s2 * s;
      const h00 = 2 * s3 - 3 * s2 + 1;
      const h10 = s3 - 2 * s2 + s;
      const h01 = -2 * s3 + 3 * s2;
      const h11 = s3 - s2;
      const p0 = o0 + components;
      const m0 = o0 + 2 * components;
      const p1 = o1 + components;
      const m1 = o1;
      x = h00 * values[p0]! + h10 * dt * values[m0]! + h01 * values[p1]! + h11 * dt * values[m1]!;
      y = h00 * values[p0 + 1]! + h10 * dt * values[m0 + 1]! + h01 * values[p1 + 1]! + h11 * dt * values[m1 + 1]!;
      z = h00 * values[p0 + 2]! + h10 * dt * values[m0 + 2]! + h01 * values[p1 + 2]! + h11 * dt * values[m1 + 2]!;
      if (components === 4) {
        w =
          h00 * values[p0 + 3]! +
          h10 * dt * values[m0 + 3]! +
          h01 * values[p1 + 3]! +
          h11 * dt * values[m1 + 3]!;
        scratchQuaternion[0] = x;
        scratchQuaternion[1] = y;
        scratchQuaternion[2] = z;
        scratchQuaternion[3] = w;
        normalizeScratch();
        x = scratchQuaternion[0]!;
        y = scratchQuaternion[1]!;
        z = scratchQuaternion[2]!;
        w = scratchQuaternion[3]!;
      }
    }
  }

  if (path === 'translation') {
    target.position.set(x, y, z);
  } else if (path === 'scale') {
    target.scale.set(x, y, z);
  } else {
    quaternionToEulerXYZ(x, y, z, w, target.rotation);
  }
}

function valueOffset(key: number, components: number, interpolation: AnimationInterpolation): number {
  return interpolation === 'CUBICSPLINE' ? key * components * 3 + components : key * components;
}

function normalizeScratch(): void {
  const x = scratchQuaternion[0]!;
  const y = scratchQuaternion[1]!;
  const z = scratchQuaternion[2]!;
  const w = scratchQuaternion[3]!;
  const length = Math.hypot(x, y, z, w);
  if (length > 1e-8) {
    scratchQuaternion[0] = x / length;
    scratchQuaternion[1] = y / length;
    scratchQuaternion[2] = z / length;
    scratchQuaternion[3] = w / length;
  } else {
    scratchQuaternion[0] = 0;
    scratchQuaternion[1] = 0;
    scratchQuaternion[2] = 0;
    scratchQuaternion[3] = 1;
  }
}
