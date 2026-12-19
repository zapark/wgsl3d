import { Geometry, type GeometryData } from '../Geometry';

const FLOATS_PER_VERTEX = 11;

/** UVs for the 4 corners in winding order (bottom-left, bottom-right, top-right, top-left). */
const FACE_UVS: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [1, 1],
  [1, 0],
  [0, 0],
];

interface BoxFace {
  normal: readonly [number, number, number];
  /** 4 corners counter-clockwise as seen from outside the cube. */
  corners: ReadonlyArray<readonly [number, number, number]>;
  color: readonly [number, number, number];
}

export interface BoxGeometryOptions {
  /**
   * Give every face its own vertex color (default true). Pass false for white
   * vertex colors so the material color shows through unchanged.
   */
  colored?: boolean;
}

/** CPU-side cube data: 24 vertices (4 per face) and 36 indices, CCW from outside. */
export function createBoxGeometryData(size = 1, options: BoxGeometryOptions = {}): GeometryData {
  const h = size / 2;
  const colored = options.colored ?? true;
  const white: readonly [number, number, number] = [1, 1, 1];
  const faces: BoxFace[] = [
    { normal: [0, 0, 1], corners: [[-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h]], color: colored ? [0.36, 0.62, 0.98] : white }, // +Z
    { normal: [0, 0, -1], corners: [[h, -h, -h], [-h, -h, -h], [-h, h, -h], [h, h, -h]], color: colored ? [0.98, 0.56, 0.36] : white }, // -Z
    { normal: [1, 0, 0], corners: [[h, -h, h], [h, -h, -h], [h, h, -h], [h, h, h]], color: colored ? [0.98, 0.78, 0.36] : white }, // +X
    { normal: [-1, 0, 0], corners: [[-h, -h, -h], [-h, -h, h], [-h, h, h], [-h, h, -h]], color: colored ? [0.94, 0.45, 0.52] : white }, // -X
    { normal: [0, 1, 0], corners: [[-h, h, h], [h, h, h], [h, h, -h], [-h, h, -h]], color: colored ? [0.55, 0.9, 0.72] : white }, // +Y
    { normal: [0, -1, 0], corners: [[-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h]], color: colored ? [0.62, 0.55, 0.95] : white }, // -Y
  ];

  const vertices = new Float32Array(faces.length * 4 * FLOATS_PER_VERTEX);
  const indices = new Uint16Array(faces.length * 6);

  faces.forEach((face, faceIndex) => {
    face.corners.forEach(([x, y, z], corner) => {
      const offset = (faceIndex * 4 + corner) * FLOATS_PER_VERTEX;
      vertices[offset] = x;
      vertices[offset + 1] = y;
      vertices[offset + 2] = z;
      vertices[offset + 3] = face.normal[0];
      vertices[offset + 4] = face.normal[1];
      vertices[offset + 5] = face.normal[2];
      vertices[offset + 6] = face.color[0];
      vertices[offset + 7] = face.color[1];
      vertices[offset + 8] = face.color[2];
      vertices[offset + 9] = FACE_UVS[corner][0];
      vertices[offset + 10] = FACE_UVS[corner][1];
    });

    const base = faceIndex * 4;
    const i = faceIndex * 6;
    indices[i] = base;
    indices[i + 1] = base + 1;
    indices[i + 2] = base + 2;
    indices[i + 3] = base;
    indices[i + 4] = base + 2;
    indices[i + 5] = base + 3;
  });

  return { vertices, indices, source: { kind: 'box', size, colored } };
}

export function createBoxGeometry(
  device: GPUDevice | null,
  size = 1,
  options: BoxGeometryOptions = {},
): Geometry {
  const data = createBoxGeometryData(size, options);
  return new Geometry(device, { ...data, label: 'box' });
}
