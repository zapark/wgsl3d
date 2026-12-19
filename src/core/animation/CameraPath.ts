import type { Camera } from '../camera/Camera';
import { resolveEasing, type Easing, type EasingFunction } from './Timeline';

export type CameraPathVector = readonly [number, number, number];

export interface CameraPathKey {
  /** Time in seconds. Strictly increasing, except a `cut: true` key may repeat the previous key's time. */
  time: number;
  /** World-space camera position at this key. Interpolated with a Catmull-Rom spline. */
  position: CameraPathVector;
  /** World-space point the camera looks at. Every key of a shot must use either `target` or `direction`. */
  target?: CameraPathVector;
  /** Forward direction (normalized). Alternative to `target`. */
  direction?: CameraPathVector;
  /** World up vector (normalized). Defaults to [0, 1, 0] when a shot omits it on every key. */
  up?: CameraPathVector;
  /** Vertical field of view in degrees; applied when the camera exposes a numeric `fov`. */
  fov?: number;
  /** Orthographic zoom; applied when the camera exposes a numeric `zoom`. */
  zoom?: number;
  /** Easing for the interval from this key to the next key of the same shot. Defaults to 'linear'. */
  easing?: Easing;
  /** Starts a new shot at this key (hard cut). May share its time with the previous key. */
  cut?: boolean;
}

type Tuple3 = [number, number, number];

interface NormalizedKey {
  time: number;
  position: Tuple3;
  target: Tuple3 | null;
  direction: Tuple3 | null;
  up: Tuple3 | null;
  fov: number | null;
  zoom: number | null;
  easing: EasingFunction;
}

interface Shot {
  start: number;
  keys: NormalizedKey[];
  useTarget: boolean;
  hasUp: boolean;
  hasFov: boolean;
  hasZoom: boolean;
}

interface PathState {
  position: Tuple3;
  target: Tuple3 | null;
  direction: Tuple3 | null;
  up: Tuple3;
  fov: number | null;
  zoom: number | null;
}

const DEFAULT_UP: Tuple3 = [0, 1, 0];

function readVec3(value: CameraPathVector, label: string): Tuple3 {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error(`[wgsl-engine] ${label} must be a [x, y, z] triple.`);
  }
  const [x, y, z] = value;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new Error(`[wgsl-engine] ${label} must contain finite numbers, got [${x}, ${y}, ${z}].`);
  }
  return [x, y, z];
}

function normalize3(v: Tuple3, label: string): Tuple3 {
  const length = Math.hypot(v[0], v[1], v[2]);
  if (!(length > 0)) {
    throw new Error(`[wgsl-engine] ${label} must be non-zero.`);
  }
  return [v[0] / length, v[1] / length, v[2] / length];
}

function normalizeOrFallback(v: Tuple3, fallback: Tuple3): Tuple3 {
  const length = Math.hypot(v[0], v[1], v[2]);
  if (!(length > 1e-12)) return [fallback[0], fallback[1], fallback[2]];
  return [v[0] / length, v[1] / length, v[2] / length];
}

function assertPositive(value: number, label: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`[wgsl-engine] ${label} must be a positive finite number, got ${value}.`);
  }
}

function hermite(p0: number, p1: number, m0: number, m1: number, dt: number, u: number): number {
  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  return h00 * p0 + h10 * dt * m0 + h01 * p1 + h11 * dt * m1;
}

function tangentAt(
  keys: readonly NormalizedKey[],
  index: number,
  pick: (key: NormalizedKey) => Tuple3,
  component: number,
): number {
  const n = keys.length;
  if (index === 0) {
    return (pick(keys[1])[component] - pick(keys[0])[component]) / (keys[1].time - keys[0].time);
  }
  if (index === n - 1) {
    return (pick(keys[n - 1])[component] - pick(keys[n - 2])[component]) / (keys[n - 1].time - keys[n - 2].time);
  }
  return (pick(keys[index + 1])[component] - pick(keys[index - 1])[component]) / (keys[index + 1].time - keys[index - 1].time);
}

function spline3(
  keys: readonly NormalizedKey[],
  index: number,
  dt: number,
  u: number,
  pick: (key: NormalizedKey) => Tuple3,
): Tuple3 {
  const result: Tuple3 = [0, 0, 0];
  for (let component = 0; component < 3; component++) {
    const p0 = pick(keys[index])[component];
    const p1 = pick(keys[index + 1])[component];
    const m0 = tangentAt(keys, index, pick, component);
    const m1 = tangentAt(keys, index + 1, pick, component);
    result[component] = hermite(p0, p1, m0, m1, dt, u);
  }
  return result;
}

function stateFromKey(key: NormalizedKey): PathState {
  return {
    position: key.position,
    target: key.target,
    direction: key.direction,
    up: key.up ?? DEFAULT_UP,
    fov: key.fov,
    zoom: key.zoom,
  };
}

function evaluateShot(shot: Shot, time: number): PathState {
  const { keys } = shot;
  const first = keys[0];
  if (keys.length === 1 || time <= first.time) return stateFromKey(first);
  const last = keys[keys.length - 1];
  if (time >= last.time) return stateFromKey(last);

  let index = 0;
  while (index < keys.length - 2 && time >= keys[index + 1].time) index++;
  const k0 = keys[index];
  const k1 = keys[index + 1];
  const dt = k1.time - k0.time;
  const u = k0.easing((time - k0.time) / dt);

  const position = spline3(keys, index, dt, u, (key) => key.position);
  const trackPick = shot.useTarget ? (key: NormalizedKey) => key.target! : (key: NormalizedKey) => key.direction!;
  const tracked = spline3(keys, index, dt, u, trackPick);

  let target: Tuple3 | null = null;
  let direction: Tuple3 | null = null;
  if (shot.useTarget) {
    target = tracked;
  } else {
    direction = normalizeOrFallback(tracked, k0.direction!);
  }

  let up: Tuple3 = DEFAULT_UP;
  if (shot.hasUp) {
    up = normalizeOrFallback(spline3(keys, index, dt, u, (key) => key.up!), k0.up!);
  }

  const fov = shot.hasFov ? k0.fov! + (k1.fov! - k0.fov!) * u : null;
  const zoom = shot.hasZoom ? k0.zoom! + (k1.zoom! - k0.zoom!) * u : null;

  return { position, target, direction, up, fov, zoom };
}

/**
 * Time-indexed camera path: Catmull-Rom position spline plus animated look-at
 * target (or direction), up vector, perspective `fov` and orthographic `zoom`.
 * A key with `cut: true` starts a new shot with a hard cut, so multi-shot
 * sequences can be authored in one path and driven by `apply(camera, time)`.
 */
export class CameraPath {
  private readonly shots: Shot[] = [];
  private readonly end: number;

  constructor(keys: readonly CameraPathKey[]) {
    if (!Array.isArray(keys) || keys.length === 0) {
      throw new Error('[wgsl-engine] CameraPath requires at least one keyframe.');
    }
    const normalized: NormalizedKey[] = keys.map((key, i) => {
      const label = `CameraPath keyframe ${i}`;
      if (!Number.isFinite(key.time)) {
        throw new Error(`[wgsl-engine] ${label} time must be a finite number, got ${key.time}.`);
      }
      if (i > 0) {
        const prev = keys[i - 1];
        if (key.time < prev.time || (key.time === prev.time && !key.cut)) {
          throw new Error(
            `[wgsl-engine] ${label} time ${key.time} must be greater than the previous keyframe time ${prev.time} (only a "cut" keyframe may repeat the previous time).`,
          );
        }
      }
      const hasTarget = key.target !== undefined;
      const hasDirection = key.direction !== undefined;
      if (hasTarget === hasDirection) {
        throw new Error(`[wgsl-engine] ${label} must define exactly one of "target" or "direction".`);
      }
      const target = hasTarget ? readVec3(key.target!, `${label} target`) : null;
      const direction = hasDirection
        ? normalize3(readVec3(key.direction!, `${label} direction`), `${label} direction`)
        : null;
      const up = key.up !== undefined ? normalize3(readVec3(key.up, `${label} up`), `${label} up`) : null;
      if (key.fov !== undefined) assertPositive(key.fov, `${label} fov`);
      if (key.zoom !== undefined) assertPositive(key.zoom, `${label} zoom`);
      return {
        time: key.time,
        position: readVec3(key.position, `${label} position`),
        target,
        direction,
        up,
        fov: key.fov ?? null,
        zoom: key.zoom ?? null,
        easing: resolveEasing(key.easing, `${label} easing`),
      };
    });

    let startIndex = 0;
    for (let i = 1; i <= normalized.length; i++) {
      if (i === normalized.length || keys[i].cut) {
        this.shots.push(buildShot(normalized.slice(startIndex, i), normalized[startIndex].time));
        startIndex = i;
      }
    }
    this.end = normalized[normalized.length - 1].time;
  }

  /** Last keyframe time in seconds. */
  get duration(): number {
    return this.end;
  }

  /** Number of shots (continuous segments separated by `cut` keys). */
  get shotCount(): number {
    return this.shots.length;
  }

  /** 0-based index of the shot active at `time`. */
  shotIndexAt(time: number): number {
    this.assertFiniteTime(time);
    return this.findShotIndex(time);
  }

  /**
   * Writes the path state at `time` (seconds) onto `camera`: `position`,
   * `target` (or `position + direction` when keys use `direction`), `up`, and
   * `fov`/`zoom` when the active shot defines them and the camera has that
   * numeric property. Returns `camera`.
   */
  apply(camera: Camera, time: number): Camera {
    this.assertFiniteTime(time);
    const shot = this.shots[this.findShotIndex(time)];
    const state = evaluateShot(shot, time);

    camera.position.set(state.position[0], state.position[1], state.position[2]);
    if (state.target) {
      camera.target.set(state.target[0], state.target[1], state.target[2]);
    } else if (state.direction) {
      camera.target.set(
        state.position[0] + state.direction[0],
        state.position[1] + state.direction[1],
        state.position[2] + state.direction[2],
      );
    }
    camera.up.set(state.up[0], state.up[1], state.up[2]);

    const projective = camera as unknown as { fov?: number; zoom?: number };
    if (state.fov !== null && typeof projective.fov === 'number') projective.fov = state.fov;
    if (state.zoom !== null && typeof projective.zoom === 'number') projective.zoom = state.zoom;
    return camera;
  }

  private assertFiniteTime(time: number): void {
    if (!Number.isFinite(time)) {
      throw new Error(`[wgsl-engine] CameraPath time must be a finite number, got ${time}.`);
    }
  }

  private findShotIndex(time: number): number {
    let index = 0;
    for (let i = 1; i < this.shots.length; i++) {
      if (time >= this.shots[i].start) index = i;
      else break;
    }
    return index;
  }
}

function buildShot(keys: NormalizedKey[], startTime: number): Shot {
  const first = keys[0];
  const useTarget = first.target !== null;
  const hasUp = first.up !== null;
  const hasFov = first.fov !== null;
  const hasZoom = first.zoom !== null;
  for (let i = 1; i < keys.length; i++) {
    const key = keys[i];
    if ((key.target !== null) !== useTarget) {
      throw new Error(
        `[wgsl-engine] CameraPath shot starting at t=${startTime}s mixes "target" and "direction" keys; use one per shot.`,
      );
    }
    if ((key.up !== null) !== hasUp) {
      throw new Error(
        `[wgsl-engine] CameraPath shot starting at t=${startTime}s must define "up" on every key or on none.`,
      );
    }
    if ((key.fov !== null) !== hasFov) {
      throw new Error(
        `[wgsl-engine] CameraPath shot starting at t=${startTime}s must define "fov" on every key or on none.`,
      );
    }
    if ((key.zoom !== null) !== hasZoom) {
      throw new Error(
        `[wgsl-engine] CameraPath shot starting at t=${startTime}s must define "zoom" on every key or on none.`,
      );
    }
  }
  return { start: startTime, keys, useTarget, hasUp, hasFov, hasZoom };
}
