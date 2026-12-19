import { describe, expect, it } from 'vitest';
import { createPlaneGeometryData } from '../src/core/buffer/primitives/plane';
import { createSphereGeometryData } from '../src/core/buffer/primitives/sphere';

const STRIDE = 11;

describe('createSphereGeometryData', () => {
  const radius = 1;
  const widthSegments = 32;
  const heightSegments = 16;
  const { vertices, indices } = createSphereGeometryData(radius, widthSegments, heightSegments);
  const vertexCount = vertices.length / STRIDE;

  const position = (i: number) => [vertices[i * STRIDE], vertices[i * STRIDE + 1], vertices[i * STRIDE + 2]] as const;
  const normal = (i: number) => [vertices[i * STRIDE + 3], vertices[i * STRIDE + 4], vertices[i * STRIDE + 5]] as const;

  it('produces a full UV sphere with pole-degenerate triangles skipped', () => {
    expect(vertexCount).toBe((widthSegments + 1) * (heightSegments + 1));
    const quads = widthSegments * heightSegments;
    const triangles = quads * 2 - widthSegments * 2; // one degenerate triangle at each pole per column
    expect(indices.length).toBe(triangles * 3);
    expect(indices).toBeInstanceOf(Uint16Array);
  });

  it('places every vertex on the sphere and points normals radially out', () => {
    for (let v = 0; v < vertexCount; v++) {
      const p = position(v);
      const n = normal(v);
      expect(Math.hypot(...p)).toBeCloseTo(radius, 5);
      expect(Math.hypot(...n)).toBeCloseTo(1, 5);
      // Normal equals the normalized position (smooth shading).
      expect(n[0]).toBeCloseTo(p[0] / radius, 4);
      expect(n[1]).toBeCloseTo(p[1] / radius, 4);
      expect(n[2]).toBeCloseTo(p[2] / radius, 4);
    }
  });

  it('maps UVs across the sphere with poles at v = 0/1 and the seam at u = 0/1', () => {
    const cols = widthSegments + 1;
    const rows = heightSegments + 1;
    const at = (ix: number, iy: number) => {
      const offset = (iy * cols + ix) * STRIDE;
      return [vertices[offset + 9], vertices[offset + 10]] as const;
    };
    expect(at(0, 0)).toEqual([0, 0]);
    expect(at(cols - 1, 0)[0]).toBeCloseTo(1, 6);
    expect(at(cols - 1, 0)[1]).toBeCloseTo(0, 6);
    expect(at(0, rows - 1)).toEqual([0, 1]);
    expect(at(cols - 1, rows - 1)[0]).toBeCloseTo(1, 6);
    expect(at(cols - 1, rows - 1)[1]).toBeCloseTo(1, 6);
    const mid = at(widthSegments / 2, heightSegments / 2);
    expect(mid[0]).toBeCloseTo(0.5, 6);
    expect(mid[1]).toBeCloseTo(0.5, 6);
    for (let v = 0; v < vertexCount; v++) {
      expect(vertices[v * STRIDE + 9]).toBeGreaterThanOrEqual(0);
      expect(vertices[v * STRIDE + 9]).toBeLessThanOrEqual(1);
      expect(vertices[v * STRIDE + 10]).toBeGreaterThanOrEqual(0);
      expect(vertices[v * STRIDE + 10]).toBeLessThanOrEqual(1);
    }
  });

  it('uses white vertex colors so material color passes through', () => {
    for (let v = 0; v < vertexCount; v++) {
      expect(vertices[v * STRIDE + 6]).toBe(1);
      expect(vertices[v * STRIDE + 7]).toBe(1);
      expect(vertices[v * STRIDE + 8]).toBe(1);
    }
  });

  it('orders every triangle counter-clockwise as seen from outside', () => {
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [position(indices[t]), position(indices[t + 1]), position(indices[t + 2])];
      const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const cross = [
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
      ];
      expect(Math.hypot(...cross)).toBeGreaterThan(1e-6); // no degenerate triangles remain
      const center = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
      const facingOut = cross[0] * center[0] + cross[1] * center[1] + cross[2] * center[2];
      expect(facingOut).toBeGreaterThan(0);
    }
  });

  it('respects the radius parameter and keeps indices in range', () => {
    const big = createSphereGeometryData(2.5, 8, 6);
    const count = big.vertices.length / STRIDE;
    for (let v = 0; v < count; v++) {
      expect(Math.hypot(big.vertices[v * STRIDE], big.vertices[v * STRIDE + 1], big.vertices[v * STRIDE + 2])).toBeCloseTo(2.5, 5);
    }
    for (const index of big.indices) {
      expect(index).toBeLessThan(count);
    }
  });
});

describe('createPlaneGeometryData', () => {
  it('creates a 4-vertex XZ plane facing +Y', () => {
    const { vertices, indices } = createPlaneGeometryData(2, 4);
    expect(vertices.length / STRIDE).toBe(4);
    expect([...indices]).toEqual([0, 1, 2, 0, 2, 3]);

    for (let v = 0; v < 4; v++) {
      expect(vertices[v * STRIDE + 1]).toBe(0); // y = 0
      expect(vertices[v * STRIDE + 3]).toBe(0);
      expect(vertices[v * STRIDE + 4]).toBe(1);
      expect(vertices[v * STRIDE + 5]).toBe(0);
    }

    // Extents match width (x) and height (z).
    const xs = [0, 1, 2, 3].map((v) => vertices[v * STRIDE]);
    const zs = [0, 1, 2, 3].map((v) => vertices[v * STRIDE + 2]);
    expect(Math.min(...xs)).toBe(-1);
    expect(Math.max(...xs)).toBe(1);
    expect(Math.min(...zs)).toBe(-2);
    expect(Math.max(...zs)).toBe(2);
  });

  it('assigns world-aligned 0..1 UVs with the image top at -Z', () => {
    const { vertices: v } = createPlaneGeometryData(2, 4);
    // Corners: (-1,+2), (+1,+2), (+1,-2), (-1,-2) in (x, z).
    const uvs = [0, 1, 2, 3].map((i) => [v[i * STRIDE + 9], v[i * STRIDE + 10]]);
    expect(uvs).toEqual([
      [0, 1],
      [1, 1],
      [1, 0],
      [0, 0],
    ]);
  });

  it('winds triangles counter-clockwise as seen from +Y', () => {
    const { vertices, indices } = createPlaneGeometryData();
    const p = (i: number) => [vertices[i * STRIDE], vertices[i * STRIDE + 1], vertices[i * STRIDE + 2]] as const;
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [p(indices[t]), p(indices[t + 1]), p(indices[t + 2])];
      const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const crossY = ab[2] * ac[0] - ab[0] * ac[2];
      expect(crossY).toBeGreaterThan(0);
    }
  });
});
