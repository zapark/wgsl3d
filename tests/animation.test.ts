import { describe, expect, it } from 'vitest';
import { CameraPath } from '../src/core/animation/CameraPath';
import type { CameraPathKey } from '../src/core/animation/CameraPath';
import { Timeline, easings, evaluateEasing } from '../src/core/animation/Timeline';
import { OrthographicCamera } from '../src/core/camera/OrthographicCamera';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';

function expectVec(actual: { x: number; y: number; z: number }, expected: readonly [number, number, number]): void {
  expect(actual.x).toBeCloseTo(expected[0], 6);
  expect(actual.y).toBeCloseTo(expected[1], 6);
  expect(actual.z).toBeCloseTo(expected[2], 6);
}

function pathKey(partial: Partial<CameraPathKey> & Pick<CameraPathKey, 'time' | 'position'>): CameraPathKey {
  return { target: [0, 0, 0], ...partial };
}

describe('easings', () => {
  it('evaluates the built-in curves with clamping', () => {
    expect(evaluateEasing('linear', 0.25)).toBe(0.25);
    expect(evaluateEasing('smoothstep', 0.25)).toBeCloseTo(0.15625, 6);
    expect(evaluateEasing('smoothstep', 0.5)).toBe(0.5);
    expect(evaluateEasing('ease-in', 0.5)).toBe(0.125);
    expect(evaluateEasing('ease-out', 0.5)).toBe(0.875);
    expect(evaluateEasing('ease-in-out', 0.25)).toBe(0.0625);
    expect(evaluateEasing('ease-in-out', 0.5)).toBe(0.5);
    expect(evaluateEasing('ease-in-out', 0.75)).toBe(0.9375);
    for (const name of Object.keys(easings) as Array<keyof typeof easings>) {
      expect(evaluateEasing(name, 0)).toBe(0);
      expect(evaluateEasing(name, 1)).toBe(1);
      expect(evaluateEasing(name, -3)).toBe(0);
      expect(evaluateEasing(name, 4)).toBe(1);
    }
  });

  it('supports custom easing functions and rejects unknown names', () => {
    expect(evaluateEasing((t) => t * t, 0.5)).toBe(0.25);
    expect(evaluateEasing((t) => t * 2, 3)).toBe(2);
    expect(() => evaluateEasing('bounce' as never, 0.5)).toThrow(/unknown easing/);
  });
});

describe('Timeline', () => {
  it('interpolates scalar tracks with linear, smoothstep and per-key easing', () => {
    let linear = 0;
    let keyed = 0;
    const timeline = new Timeline()
      .addScalar({
        keys: [
          { time: 0, value: 0 },
          { time: 1, value: 10 },
          { time: 2, value: 4 },
        ],
        set: (v) => (linear = v),
      })
      .addScalar({
        defaultEasing: 'smoothstep',
        keys: [
          { time: 0, value: 0, easing: 'ease-in' },
          { time: 1, value: 10 },
          { time: 2, value: 4 },
        ],
        set: (v) => (keyed = v),
      });
    expect(timeline.trackCount).toBe(2);
    expect(timeline.duration).toBe(2);

    timeline.apply(0.25);
    expect(linear).toBeCloseTo(2.5, 6);
    expect(keyed).toBeCloseTo(10 * 0.25 ** 3, 6);

    timeline.apply(1.5);
    expect(linear).toBeCloseTo(7, 6);
    // smoothstep(0.5) = 0.5 -> midpoint between 10 and 4
    expect(keyed).toBeCloseTo(7, 6);

    timeline.apply(2);
    expect(linear).toBe(4);
    expect(keyed).toBe(4);
  });

  it('holds the first/last key outside the keyed range and supports single keys', () => {
    let value = -1;
    const timeline = new Timeline().addScalar({
      keys: [
        { time: 1, value: 5 },
        { time: 2, value: 9 },
      ],
      set: (v) => (value = v),
    });
    timeline.apply(0);
    expect(value).toBe(5);
    timeline.apply(-10);
    expect(value).toBe(5);
    timeline.apply(10);
    expect(value).toBe(9);

    let constant = -1;
    new Timeline()
      .addScalar({ keys: [{ time: 3, value: 42 }], set: (v) => (constant = v) })
      .apply(1.5);
    expect(constant).toBe(42);
  });

  it('animates Vec3 positions and colors through setters', () => {
    const position = { x: 0, y: 0, z: 0 };
    const color = { r: 1, g: 0, b: 0 };
    const timeline = new Timeline()
      .addVec3({
        keys: [
          { time: 0, value: [0, 0, 0] },
          { time: 2, value: [4, 8, -4] },
        ],
        defaultEasing: 'smoothstep',
        set: (x, y, z) => {
          position.x = x;
          position.y = y;
          position.z = z;
        },
      })
      .addVec3({
        keys: [
          { time: 0, value: [1, 0, 0] },
          { time: 2, value: [0, 1, 0.5] },
        ],
        set: (r, g, b) => {
          color.r = r;
          color.g = g;
          color.b = b;
        },
      });
    timeline.apply(1);
    expect(position.x).toBeCloseTo(2, 6);
    expect(position.y).toBeCloseTo(4, 6);
    expect(position.z).toBeCloseTo(-2, 6);
    expect(color.r).toBeCloseTo(0.5, 6);
    expect(color.g).toBeCloseTo(0.5, 6);
    expect(color.b).toBeCloseTo(0.25, 6);
  });

  it('maps out-of-range times with clamp, loop and ping-pong', () => {
    let value = 0;
    const timeline = new Timeline().addScalar({
      keys: [
        { time: 0, value: 0 },
        { time: 2, value: 20 },
      ],
      set: (v) => (value = v),
    });

    timeline.loopMode = 'clamp';
    timeline.apply(3);
    expect(value).toBe(20);
    timeline.apply(-1);
    expect(value).toBe(0);

    timeline.loopMode = 'loop';
    timeline.apply(2.5);
    expect(value).toBeCloseTo(5, 6);
    timeline.apply(4);
    expect(value).toBeCloseTo(0, 6);
    timeline.apply(-0.5);
    expect(value).toBeCloseTo(15, 6);

    timeline.loopMode = 'ping-pong';
    timeline.apply(2.5);
    expect(value).toBeCloseTo(15, 6);
    timeline.apply(4);
    expect(value).toBeCloseTo(0, 6);
    timeline.apply(5);
    expect(value).toBeCloseTo(10, 6);
    timeline.apply(-0.5);
    expect(value).toBeCloseTo(5, 6);
  });

  it('is idempotent and can seek forward and backward', () => {
    const obj = { x: 0, y: 0, z: 0, set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; return this; } };
    const timeline = new Timeline().addVec3({
      keys: [
        { time: 0, value: [0, 1, 2] },
        { time: 1, value: [3, 4, 5] },
        { time: 3, value: [9, 0, -3] },
      ],
      defaultEasing: 'ease-in-out',
      set: (x, y, z) => obj.set(x, y, z),
    });
    timeline.apply(1.4);
    const first = { ...obj };
    timeline.apply(2.7);
    timeline.apply(1.4);
    expect(obj).toEqual(first);
    timeline.apply(1.4);
    expect(obj).toEqual(first);
  });

  it('tracks the largest key time across tracks and clears', () => {
    const timeline = new Timeline()
      .addScalar({ keys: [{ time: 0, value: 0 }, { time: 4, value: 1 }], set: () => {} })
      .addVec3({ keys: [{ time: 0, value: [0, 0, 0] }, { time: 7, value: [1, 1, 1] }], set: () => {} });
    expect(timeline.duration).toBe(7);
    expect(timeline.clear()).toBe(timeline);
    expect(timeline.duration).toBe(0);
    expect(timeline.trackCount).toBe(0);
    timeline.apply(5);
  });

  it('rejects invalid keyframes, setters, easings and times', () => {
    expect(() => new Timeline().addScalar({ keys: [], set: () => {} })).toThrow(/at least one keyframe/);
    expect(() =>
      new Timeline().addScalar({
        keys: [
          { time: 1, value: 0 },
          { time: 1, value: 1 },
        ],
        set: () => {},
      }),
    ).toThrow(/strictly increasing/);
    expect(() =>
      new Timeline().addScalar({
        keys: [
          { time: 2, value: 0 },
          { time: 1, value: 1 },
        ],
        set: () => {},
      }),
    ).toThrow(/strictly increasing/);
    expect(() => new Timeline().addScalar({ keys: [{ time: Number.NaN, value: 0 }], set: () => {} })).toThrow(/finite/);
    expect(() => new Timeline().addScalar({ keys: [{ time: 0, value: Number.POSITIVE_INFINITY }], set: () => {} })).toThrow(
      /finite/,
    );
    expect(() =>
      new Timeline().addScalar({ keys: [{ time: 0, value: 0, easing: 'bounce' as never }], set: () => {} }),
    ).toThrow(/unknown easing/);
    expect(() => new Timeline().addScalar({ keys: [{ time: 0, value: 0 }], set: null as never })).toThrow(/set function/);
    expect(() =>
      new Timeline().addVec3({ keys: [{ time: 0, value: [0, 0] as never }], set: () => {} }),
    ).toThrow(/triple/);
    expect(() =>
      new Timeline().addVec3({ keys: [{ time: 0, value: [0, Number.NaN, 0] }], set: () => {} }),
    ).toThrow(/finite/);
    expect(() => new Timeline().apply(Number.NaN)).toThrow(/finite/);
  });
});

describe('CameraPath', () => {
  it('interpolates linearly between two keys and holds outside them', () => {
    const path = new CameraPath([
      pathKey({ time: 0, position: [0, 0, 10], target: [0, 0, 0] }),
      pathKey({ time: 2, position: [4, 2, 6], target: [1, 1, 0] }),
    ]);
    const camera = new PerspectiveCamera();
    expect(path.duration).toBe(2);
    expect(path.shotCount).toBe(1);

    path.apply(camera, 1);
    expectVec(camera.position, [2, 1, 8]);
    expectVec(camera.target, [0.5, 0.5, 0]);

    path.apply(camera, -5);
    expectVec(camera.position, [0, 0, 10]);
    expectVec(camera.target, [0, 0, 0]);
    path.apply(camera, 99);
    expectVec(camera.position, [4, 2, 6]);
    expectVec(camera.target, [1, 1, 0]);
  });

  it('follows a Catmull-Rom spline through the keys', () => {
    const path = new CameraPath([
      pathKey({ time: 0, position: [0, 0, 0] }),
      pathKey({ time: 1, position: [1, 0, 0] }),
      pathKey({ time: 2, position: [1, 1, 0] }),
    ]);
    const camera = new PerspectiveCamera();
    path.apply(camera, 1);
    expectVec(camera.position, [1, 0, 0]);
    // Hermite evaluation on the first span with finite-difference tangents
    path.apply(camera, 0.5);
    expectVec(camera.position, [0.5625, -0.0625, 0]);
    // Tangents around the middle key come from both neighbours, so the curve
    // leaves key 1 along (0.5, 0.5, 0) and reaches key 1 symmetrically.
    path.apply(camera, 1.5);
    expectVec(camera.position, [1.0625, 0.4375, 0]);
  });

  it('interpolates direction keys, normalizes them and sets target ahead of position', () => {
    const path = new CameraPath([
      pathKey({ time: 0, position: [0, 0, 0], target: undefined, direction: [0, 0, -2] }),
      pathKey({ time: 2, position: [0, 0, -4], target: undefined, direction: [0, 1, 0] }),
    ]);
    const camera = new PerspectiveCamera();
    path.apply(camera, 0);
    expectVec(camera.target, [0, 0, -1]);
    path.apply(camera, 2);
    expectVec(camera.position, [0, 0, -4]);
    expectVec(camera.target, [0, 1, -4]);
    path.apply(camera, 1);
    const dx = camera.target.x - camera.position.x;
    const dy = camera.target.y - camera.position.y;
    const dz = camera.target.z - camera.position.z;
    expect(Math.hypot(dx, dy, dz)).toBeCloseTo(1, 6);
  });

  it('drives up vectors, defaulting to +Y, and applies fov/zoom to matching cameras', () => {
    const path = new CameraPath([
      pathKey({ time: 0, position: [0, 0, 5], up: [0, 1, 0], fov: 60, zoom: 1 }),
      pathKey({ time: 2, position: [0, 0, 5], up: [-0.4, 1, 0], fov: 80, zoom: 2 }),
    ]);
    const perspective = new PerspectiveCamera({ fov: 45 });
    path.apply(perspective, 1);
    expect(perspective.fov).toBeCloseTo(70, 6);
    const topLength = Math.hypot(-0.4, 1);
    const midX = -0.4 / topLength / 2;
    const midY = (1 + 1 / topLength) / 2;
    const midLength = Math.hypot(midX, midY);
    expectVec(perspective.up, [midX / midLength, midY / midLength, 0]);
    expect((perspective as unknown as { zoom?: number }).zoom).toBeUndefined();

    const ortho = new OrthographicCamera();
    path.apply(ortho, 1);
    expect(ortho.zoom).toBeCloseTo(1.5, 6);
    expect((ortho as unknown as { fov?: number }).fov).toBeUndefined();

    const plain = new CameraPath([
      pathKey({ time: 0, position: [0, 0, 5] }),
      pathKey({ time: 1, position: [0, 0, 6] }),
    ]);
    perspective.fov = 55;
    perspective.up.set(0.3, 1, 0);
    plain.apply(perspective, 0.5);
    expectVec(perspective.position, [0, 0, 5.5]);
    expect(perspective.fov).toBe(55);
    expectVec(perspective.up, [0, 1, 0]);
  });

  it('supports hard cuts between shots, including repeated cut times and gaps', () => {
    const path = new CameraPath([
      pathKey({ time: 0, position: [0, 0, 10] }),
      pathKey({ time: 2, position: [2, 0, 10] }),
      pathKey({ time: 2, position: [-5, 3, -5], cut: true }),
      pathKey({ time: 4, position: [-5, 3, -8] }),
    ]);
    const camera = new PerspectiveCamera();
    expect(path.shotCount).toBe(2);
    expect(path.duration).toBe(4);
    expect(path.shotIndexAt(1.9)).toBe(0);
    expect(path.shotIndexAt(2)).toBe(1);
    path.apply(camera, 1.999);
    expect(camera.position.x).toBeLessThan(2);
    path.apply(camera, 2);
    expectVec(camera.position, [-5, 3, -5]);
    path.apply(camera, 3);
    expectVec(camera.position, [-5, 3, -6.5]);

    const gapped = new CameraPath([
      pathKey({ time: 0, position: [0, 0, 0] }),
      pathKey({ time: 1, position: [1, 0, 0] }),
      pathKey({ time: 3, position: [9, 9, 9], cut: true }),
    ]);
    expect(gapped.shotCount).toBe(2);
    gapped.apply(camera, 2.5);
    expectVec(camera.position, [1, 0, 0]);
    expect(gapped.shotIndexAt(2.99)).toBe(0);
    gapped.apply(camera, 3);
    expectVec(camera.position, [9, 9, 9]);
    expect(gapped.shotIndexAt(3)).toBe(1);
  });

  it('eases the interpolation parameter with per-key easing', () => {
    const path = new CameraPath([
      pathKey({ time: 0, position: [0, 0, 0], easing: 'ease-in' }),
      pathKey({ time: 1, position: [1, 0, 0] }),
    ]);
    const camera = new PerspectiveCamera();
    path.apply(camera, 0.5);
    expect(camera.position.x).toBeCloseTo(0.125, 6);
  });

  it('rejects invalid keys, shots and times', () => {
    expect(() => new CameraPath([])).toThrow(/at least one keyframe/);
    expect(() =>
      new CameraPath([
        pathKey({ time: 0, position: [0, 0, 0] }),
        pathKey({ time: 0, position: [1, 0, 0] }),
      ]),
    ).toThrow(/repeated|greater than/);
    expect(() =>
      new CameraPath([
        pathKey({ time: 1, position: [0, 0, 0] }),
        pathKey({ time: 0.5, position: [1, 0, 0], cut: true }),
      ]),
    ).toThrow(/greater than/);
    expect(() => new CameraPath([{ time: 0, position: [0, 0, 0] }])).toThrow(/target.*direction/);
    expect(() =>
      new CameraPath([{ time: 0, position: [0, 0, 0], target: [0, 0, 0], direction: [0, 0, -1] }]),
    ).toThrow(/exactly one/);
    expect(() =>
      new CameraPath([
        pathKey({ time: 0, position: [0, 0, 0] }),
        pathKey({ time: 1, position: [1, 0, 0], target: undefined, direction: [0, 0, -1] }),
      ]),
    ).toThrow(/mixes "target" and "direction"/);
    expect(() =>
      new CameraPath([
        pathKey({ time: 0, position: [0, 0, 0], fov: 50 }),
        pathKey({ time: 1, position: [1, 0, 0] }),
      ]),
    ).toThrow(/define "fov" on every key/);
    expect(() =>
      new CameraPath([
        pathKey({ time: 0, position: [0, 0, 0], up: [0, 1, 0] }),
        pathKey({ time: 1, position: [1, 0, 0] }),
      ]),
    ).toThrow(/define "up" on every key/);
    expect(() =>
      new CameraPath([pathKey({ time: 0, position: [0, 0, 0], target: undefined, direction: [0, 0, 0] })]),
    ).toThrow(/non-zero/);
    expect(() => new CameraPath([pathKey({ time: 0, position: [0, 0, Number.NaN] })])).toThrow(/finite/);
    expect(() => new CameraPath([pathKey({ time: Number.NaN, position: [0, 0, 0] })])).toThrow(/finite/);
    expect(() => new CameraPath([pathKey({ time: 0, position: [0, 0, 0], fov: 0 })])).toThrow(/positive/);
    expect(() => new CameraPath([pathKey({ time: 0, position: [0, 0, 0], zoom: -1 })])).toThrow(/positive/);
    expect(() =>
      new CameraPath([pathKey({ time: 0, position: [0, 0, 0], easing: 'bounce' as never })]),
    ).toThrow(/unknown easing/);
    expect(() => new CameraPath([pathKey({ time: 0, position: [0, 0, 0] })]).apply(new PerspectiveCamera(), Number.NaN)).toThrow(
      /finite/,
    );
  });
});
