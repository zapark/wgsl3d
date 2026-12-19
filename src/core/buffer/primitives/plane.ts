import { Geometry, type GeometryData } from '../Geometry';

const FLOATS_PER_VERTEX = 11;

/**
 * CPU-side rectangle in the XZ plane facing +Y, centered at the origin.
 * Vertex color is white so the material color shows through unchanged.
 */
export function createPlaneGeometryData(width = 1, height = 1): GeometryData {
  const hw = width / 2;
  const hh = height / 2;
  const corners: ReadonlyArray<readonly [number, number]> = [
    [-hw, hh],
    [hw, hh],
    [hw, -hh],
    [-hw, -hh],
  ];

  const vertices = new Float32Array(4 * FLOATS_PER_VERTEX);
  corners.forEach(([x, z], index) => {
    const offset = index * FLOATS_PER_VERTEX;
    vertices[offset] = x;
    vertices[offset + 1] = 0;
    vertices[offset + 2] = z;
    vertices[offset + 3] = 0;
    vertices[offset + 4] = 1;
    vertices[offset + 5] = 0;
    vertices[offset + 6] = 1;
    vertices[offset + 7] = 1;
    vertices[offset + 8] = 1;
    // Image top (v = 0) maps to -Z so a texture reads upright from +Z.
    vertices[offset + 9] = (x + hw) / width;
    vertices[offset + 10] = (z + hh) / height;
  });

  const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
  return { vertices, indices, source: { kind: 'plane', width, height } };
}

export function createPlaneGeometry(device: GPUDevice | null, width = 1, height = 1): Geometry {
  return new Geometry(device, { ...createPlaneGeometryData(width, height), label: 'plane' });
}
