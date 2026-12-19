import { Geometry, type GeometryData } from '../Geometry';

const FLOATS_PER_VERTEX = 11;

/**
 * CPU-side UV sphere centered at the origin, Y up. Rings run from the +Y pole
 * (theta = 0) to the -Y pole (theta = PI); smooth normals point radially out.
 * Vertex color is white so the material color shows through unchanged.
 */
export function createSphereGeometryData(radius = 1, widthSegments = 32, heightSegments = 16): GeometryData {
  const normalizedWidth = Math.max(3, Math.floor(widthSegments));
  const normalizedHeight = Math.max(2, Math.floor(heightSegments));
  const cols = normalizedWidth + 1; // phi samples, seam duplicated
  const rows = normalizedHeight + 1; // theta samples from +Y to -Y
  const vertexCount = cols * rows;
  const vertices = new Float32Array(vertexCount * FLOATS_PER_VERTEX);

  for (let iy = 0; iy < rows; iy++) {
    const theta = (iy / (rows - 1)) * Math.PI;
    const sinTheta = Math.sin(theta);
    const cosTheta = Math.cos(theta);
    for (let ix = 0; ix < cols; ix++) {
      const phi = (ix / (cols - 1)) * Math.PI * 2;
      const nx = sinTheta * Math.cos(phi);
      const ny = cosTheta;
      const nz = sinTheta * Math.sin(phi);
      const offset = (iy * cols + ix) * FLOATS_PER_VERTEX;
      vertices[offset] = nx * radius;
      vertices[offset + 1] = ny * radius;
      vertices[offset + 2] = nz * radius;
      vertices[offset + 3] = nx;
      vertices[offset + 4] = ny;
      vertices[offset + 5] = nz;
      vertices[offset + 6] = 1;
      vertices[offset + 7] = 1;
      vertices[offset + 8] = 1;
      vertices[offset + 9] = ix / (cols - 1);
      vertices[offset + 10] = iy / (rows - 1);
    }
  }

  const indexList: number[] = [];
  for (let iy = 0; iy < rows - 1; iy++) {
    for (let ix = 0; ix < cols - 1; ix++) {
      const a = iy * cols + ix;
      const b = a + 1;
      const c = a + cols + 1;
      const d = a + cols;
      // CCW from outside: +phi then +theta.
      if (iy > 0) indexList.push(a, b, c); // skip degenerate triangle at the top pole
      if (iy < rows - 2) indexList.push(a, c, d); // skip degenerate triangle at the bottom pole
    }
  }

  const indices = vertexCount <= 65536 ? new Uint16Array(indexList) : new Uint32Array(indexList);
  return {
    vertices,
    indices,
    source: {
      kind: 'sphere',
      radius,
      widthSegments: normalizedWidth,
      heightSegments: normalizedHeight,
    },
  };
}

export function createSphereGeometry(
  device: GPUDevice | null,
  radius = 1,
  widthSegments = 32,
  heightSegments = 16,
): Geometry {
  return new Geometry(device, { ...createSphereGeometryData(radius, widthSegments, heightSegments), label: 'sphere' });
}
