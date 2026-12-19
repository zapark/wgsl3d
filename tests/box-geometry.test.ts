import { describe, expect, it } from 'vitest';
import { createBoxGeometryData } from '../src/core/buffer/primitives/box';

const STRIDE = 11;

describe('createBoxGeometryData', () => {
  const size = 2;
  const { vertices, indices } = createBoxGeometryData(size);
  const vertexCount = vertices.length / STRIDE;

  it('produces 24 vertices (4 per face) and 36 indices', () => {
    expect(vertexCount).toBe(24);
    expect(indices.length).toBe(36);
    expect(indices).toBeInstanceOf(Uint16Array);
  });

  it('covers all 8 corners of the cube', () => {
    const corners = new Set<string>();
    for (let v = 0; v < vertexCount; v++) {
      corners.add(`${vertices[v * STRIDE]},${vertices[v * STRIDE + 1]},${vertices[v * STRIDE + 2]}`);
    }
    expect(corners.size).toBe(8);
    for (const corner of corners) {
      for (const coordinate of corner.split(',')) {
        expect(Math.abs(Number(coordinate))).toBe(1); // size / 2
      }
    }
  });

  it('orders every triangle counter-clockwise as seen from outside the cube', () => {
    for (let t = 0; t < indices.length; t += 3) {
      const i0 = indices[t], i1 = indices[t + 1], i2 = indices[t + 2];
      const p = (i: number) => [vertices[i * STRIDE], vertices[i * STRIDE + 1], vertices[i * STRIDE + 2]] as const;
      const [a, b, c] = [p(i0), p(i1), p(i2)];

      const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const normal = [
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
      ];
      // Both triangles of a face live in the same 4-vertex block.
      const faceBase = Math.floor(t / 6) * 4;
      const center = [0, 1, 2].map((axis) => {
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += vertices[(faceBase + k) * STRIDE + axis];
        return sum / 4;
      });

      const facingOut = normal[0] * center[0] + normal[1] * center[1] + normal[2] * center[2];
      expect(facingOut).toBeGreaterThan(0);
    }
  });

  it('gives every face an outward unit normal shared by its 4 vertices', () => {
    for (let face = 0; face < 6; face++) {
      const normal = [vertices[face * 4 * STRIDE + 3], vertices[face * 4 * STRIDE + 4], vertices[face * 4 * STRIDE + 5]];
      expect(Math.hypot(...normal)).toBeCloseTo(1);
      for (let corner = 1; corner < 4; corner++) {
        const offset = (face * 4 + corner) * STRIDE;
        expect(vertices[offset + 3]).toBe(normal[0]);
        expect(vertices[offset + 4]).toBe(normal[1]);
        expect(vertices[offset + 5]).toBe(normal[2]);
      }
      // The face center lies along the normal (cube is centered at the origin).
      const center = [0, 1, 2].map((axis) => {
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += vertices[(face * 4 + k) * STRIDE + axis];
        return sum / 4;
      });
      const outward = center[0] * normal[0] + center[1] * normal[1] + center[2] * normal[2];
      expect(outward).toBeCloseTo(1); // size / 2
    }
  });

  it('maps each face corner to the full 0..1 UV square', () => {
    const expected = [
      [0, 1],
      [1, 1],
      [1, 0],
      [0, 0],
    ];
    for (let face = 0; face < 6; face++) {
      for (let corner = 0; corner < 4; corner++) {
        const offset = (face * 4 + corner) * STRIDE;
        expect(vertices[offset + 9]).toBe(expected[corner][0]);
        expect(vertices[offset + 10]).toBe(expected[corner][1]);
      }
    }
  });

  it('scales with the size parameter', () => {
    const small = createBoxGeometryData(0.5);
    expect(Math.max(...small.vertices.filter((_, i) => i % STRIDE < 3).map(Math.abs))).toBeCloseTo(0.25);
  });
});
