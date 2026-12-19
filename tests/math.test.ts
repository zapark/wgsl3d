import { describe, expect, it } from 'vitest';
import { Mat4 } from '../src/core/math/Mat4';
import { Vec3 } from '../src/core/math/Vec3';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';

function transform(m: Mat4, x: number, y: number, z: number, w = 1): [number, number, number, number] {
  const e = m.elements;
  return [
    e[0] * x + e[4] * y + e[8] * z + e[12] * w,
    e[1] * x + e[5] * y + e[9] * z + e[13] * w,
    e[2] * x + e[6] * y + e[10] * z + e[14] * w,
    e[3] * x + e[7] * y + e[11] * z + e[15] * w,
  ];
}

function project(m: Mat4, x: number, y: number, z: number): [number, number, number] {
  const [cx, cy, cz, cw] = transform(m, x, y, z);
  return [cx / cw, cy / cw, cz / cw];
}

function expectClose(actual: number, expected: number, digits = 5): void {
  expect(actual).toBeCloseTo(expected, digits);
}

describe('Vec3', () => {
  it('normalizes and computes dot/cross products', () => {
    const v = new Vec3(3, 4, 0);
    expect(v.length()).toBe(5);
    v.normalize();
    expect(v.length()).toBeCloseTo(1);

    const x = new Vec3(1, 0, 0);
    const y = new Vec3(0, 1, 0);
    expect(x.dot(y)).toBe(0);
    expect(new Vec3().crossVectors(x, y).z).toBe(1);
    // cross() mutates in place and must not clobber operands when aliasing `this`
    const a = new Vec3(0, 1, 0);
    a.cross(new Vec3(0, 0, 1));
    expect([a.x, a.y, a.z]).toEqual([1, 0, 0]);
  });
});

describe('Mat4.compose', () => {
  const zero = new Vec3();
  const one = new Vec3(1, 1, 1);

  it('translates and scales', () => {
    const translate = new Mat4().compose(new Vec3(1, 2, 3), zero, one);
    const scale = new Mat4().compose(zero, zero, new Vec3(2, 2, 2));
    const t = new Mat4().multiplyMatrices(translate, scale);
    const [x, y, z, w] = transform(t, 1, 0, 0);
    expect([x, y, z, w]).toEqual([3, 2, 3, 1]);
  });

  it('rotates +90° around Y: +X maps to -Z and +Z maps to +X', () => {
    const m = new Mat4().compose(zero, new Vec3(0, Math.PI / 2, 0), one);
    const px = transform(m, 1, 0, 0);
    const pz = transform(m, 0, 0, 1);
    expectClose(px[0], 0);
    expectClose(px[2], -1);
    expectClose(pz[0], 1);
    expectClose(pz[2], 0);
  });

  it('applies Euler angles in X → Y → Z order', () => {
    // Rx(90°) sends +Y to +Z, then Ry(90°) sends +Z to +X: combined X then Y gives +X.
    const m = new Mat4().compose(zero, new Vec3(Math.PI / 2, Math.PI / 2, 0), one);
    const py = transform(m, 0, 1, 0);
    expectClose(py[0], 1);
    expectClose(py[1], 0);
    expectClose(py[2], 0);
  });

  it('applies scale before rotation', () => {
    const m = new Mat4().compose(zero, new Vec3(0, Math.PI / 2, 0), new Vec3(2, 1, 1));
    const p = transform(m, 1, 0, 0);
    expectClose(p[0], 0);
    expectClose(p[2], -2);
  });

  it('supports in-place multiply (this * this)', () => {
    const m = new Mat4().compose(new Vec3(1, 0, 0), zero, one);
    m.multiply(m);
    const [x, y, z] = transform(m, 0, 0, 0);
    expect([x, y, z]).toEqual([2, 0, 0]);
  });
});

describe('Mat4.normalMatrixFrom', () => {
  const zero = new Vec3();
  const one = new Vec3(1, 1, 1);

  it('keeps rotations unchanged and drops translation', () => {
    const model = new Mat4().compose(new Vec3(5, -3, 7), new Vec3(0.4, Math.PI / 2, -0.3), one);
    const rotationOnly = new Mat4().compose(zero, new Vec3(0.4, Math.PI / 2, -0.3), one);
    const normal = new Mat4().normalMatrixFrom(model);
    for (let i = 0; i < 16; i++) {
      expectClose(normal.elements[i], rotationOnly.elements[i], 4);
    }
  });

  it('inverts non-uniform scale', () => {
    const model = new Mat4().compose(zero, zero, new Vec3(2, 4, 0.5));
    const normal = new Mat4().normalMatrixFrom(model);
    expectClose(normal.elements[0], 0.5);
    expectClose(normal.elements[5], 0.25);
    expectClose(normal.elements[10], 2);
    expect(normal.elements[3]).toBe(0);
    expect(normal.elements[12]).toBe(0);
    expect(normal.elements[15]).toBe(1);
  });

  it('applies inverse-transpose after rotation and non-uniform scale', () => {
    // M = T * Ry(90°) * S(2,1,1); N = (R*S)^-T = R * S^-1.
    const model = new Mat4().compose(new Vec3(1, 2, 3), new Vec3(0, Math.PI / 2, 0), new Vec3(2, 1, 1));
    const normal = new Mat4().normalMatrixFrom(model);
    const n = transform(normal, 1, 0, 0, 0);
    expectClose(n[0], 0);
    expectClose(n[1], 0);
    expectClose(n[2], -0.5);
    expect(n[3]).toBe(0);
  });

  it('stays finite for degenerate matrices', () => {
    const model = new Mat4().compose(zero, zero, new Vec3(0, 1, 1));
    const normal = new Mat4().normalMatrixFrom(model);
    for (const value of normal.elements) expect(Number.isFinite(value)).toBe(true);
  });
});

describe('Mat4.invert', () => {
  it('produces a matrix that undoes compose transformations', () => {
    const model = new Mat4().compose(new Vec3(3, -2, 5), new Vec3(0.3, -0.8, 1.1), new Vec3(2, 0.5, 3));
    const inverse = new Mat4().copy(model).invert();
    const product = new Mat4().multiplyMatrices(model, inverse);
    const identity = new Mat4().elements;
    for (let i = 0; i < 16; i++) expectClose(product.elements[i], identity[i], 4);

    // Round-trips a world point back into local space.
    const world = transform(model, 1, -2, 0.5);
    const local = transform(inverse, world[0], world[1], world[2]);
    expectClose(local[0], 1, 4);
    expectClose(local[1], -2, 4);
    expectClose(local[2], 0.5, 4);
    expectClose(local[3], 1, 4);
  });

  it('inverts perspective projections', () => {
    const perspective = new Mat4().perspective(Math.PI / 3, 16 / 9, 0.5, 80);
    const inverse = new Mat4().copy(perspective).invert();
    const product = new Mat4().multiplyMatrices(perspective, inverse);
    const identity = new Mat4().elements;
    for (let i = 0; i < 16; i++) expectClose(product.elements[i], identity[i], 3);
  });

  it('leaves singular matrices unchanged', () => {
    const singular = new Mat4().compose(new Vec3(), new Vec3(), new Vec3(0, 1, 1));
    const before = singular.elements.slice();
    singular.invert();
    expect(Array.from(singular.elements)).toEqual(Array.from(before));
  });
});

describe('Mat4.lookAt', () => {
  const eye = new Vec3(0, 0, 5);
  const target = new Vec3(0, 0, 0);
  const up = new Vec3(0, 1, 0);

  it('maps world points into camera space looking down -Z', () => {
    const view = new Mat4().lookAt(eye, target, up);
    expect(transform(view, 0, 0, 0)).toEqual([0, 0, -5, 1]);
    expect(transform(view, 1, 0, 0)).toEqual([1, 0, -5, 1]);
    expect(transform(view, 0, 2, 0)).toEqual([0, 2, -5, 1]);
  });

  it('handles an arbitrary offset camera position', () => {
    const view = new Mat4().lookAt(new Vec3(3, 0, 4), target, up);
    // Camera at (3,0,4) looks along -Z view axis; world origin lands on the optical axis at distance 5.
    const origin = transform(view, 0, 0, 0);
    expectClose(origin[0], 0);
    expectClose(origin[1], 0);
    expectClose(origin[2], -5);
  });
});

describe('Mat4.perspective (WebGPU depth range [0, 1])', () => {
  const near = 1;
  const far = 11;
  const aspect = 1;
  const proj = new Mat4().perspective(Math.PI / 2, aspect, near, far);

  it('maps the near plane to z = 0 and the far plane to z = 1', () => {
    expectClose(project(proj, 0, 0, -near)[2], 0);
    expectClose(project(proj, 0, 0, -far)[2], 1);
  });

  it('keeps depth monotonic and inside [0, 1] between near and far', () => {
    const zNear = project(proj, 0, 0, -2)[2];
    const zMid = project(proj, 0, 0, -6)[2];
    expect(zNear).toBeGreaterThan(0);
    expect(zMid).toBeGreaterThan(zNear);
    expect(zMid).toBeLessThan(1);
  });

  it('maps a 90° vertical FOV so y = -z hits the top NDC edge', () => {
    const p = project(proj, 0, 1, -1);
    expectClose(p[1], 1);
    expectClose(project(proj, 1, 0, -1)[0], 1);
  });

  it('applies the aspect ratio horizontally', () => {
    const wide = new Mat4().perspective(Math.PI / 2, 2, near, far);
    expectClose(project(wide, 2, 0, -1)[0], 1);
  });
});

describe('Mat4 orthographic', () => {
  it('maps the view box corners to WebGPU NDC with z in [0, 1]', () => {
    const m = new Mat4().orthographic(-2, 2, -1, 1, 1, 11);
    // Right-handed view space: visible points have z in [-far, -near].
    expectClose(project(m, -2, 1, -1)[0], -1);
    expectClose(project(m, 2, 1, -1)[0], 1);
    expectClose(project(m, 2, -1, -1)[1], -1);
    expectClose(project(m, 2, 1, -1)[1], 1);
    // Near plane (z = -near) maps to depth 0, far plane (z = -far) to depth 1.
    expectClose(project(m, 0, 0, -1)[2], 0);
    expectClose(project(m, 0, 0, -11)[2], 1);
    const center = project(m, 0, 0, -6);
    expectClose(center[0], 0);
    expectClose(center[1], 0);
    expectClose(center[2], 0.5);
  });

  it('keeps off-center view boxes shifted as expected', () => {
    const m = new Mat4().orthographic(0, 10, 0, 4, 2, 6);
    expectClose(project(m, 0, 0, -2)[0], -1);
    expectClose(project(m, 10, 4, -2)[0], 1);
    expectClose(project(m, 0, 0, -2)[1], -1);
    expectClose(project(m, 10, 4, -2)[1], 1);
    expectClose(project(m, 5, 2, -4)[2], 0.5);
  });
});

describe('PerspectiveCamera', () => {
  it('produces a view-projection matrix where the target sits on the optical axis inside the depth range', () => {
    const camera = new PerspectiveCamera({
      fov: 60,
      aspect: 16 / 9,
      near: 0.1,
      far: 100,
      position: [0, 0, 5],
    });
    const vp = camera.updateViewProjection();
    const ndc = project(vp, 0, 0, 0);
    expectClose(ndc[0], 0);
    expectClose(ndc[1], 0);
    expect(ndc[2]).toBeGreaterThan(0);
    expect(ndc[2]).toBeLessThan(1);
  });

  it('reflects aspect and position changes on the next update', () => {
    const camera = new PerspectiveCamera({ fov: 90, aspect: 1, position: [0, 0, 5] });
    camera.updateViewProjection();
    const before = project(camera.updateViewProjection(), 1, 0, 0)[0];
    camera.aspect = 2;
    const after = project(camera.updateViewProjection(), 1, 0, 0)[0];
    expectClose(before, 0.2);
    expectClose(after, 0.1);
  });
});
