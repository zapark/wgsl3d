// Offline cluster DAG generator for the nanite-style demos: builds procedural
// high-poly meshes, clusters each into a LOD DAG and writes .wglmesh assets:
//   - demo/32-cluster-dag/knot.wglmesh               (bumpy (2,3) torus knot)
//   - demo/33-cluster-instance-field/orb.wglmesh     (bumpy orb)
//   - demo/34-nanite-terrain-scene/{orb,ring,knot}.wglmesh
//   - demo/35-cluster-cut-inspector/knot.wglmesh
//   - demo/36-gpu-cluster-cut/knot.wglmesh
// Run with: npm run build:wglmesh  (or: node scripts/build-wglmesh.mjs)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildClusterDag } from '../src/core/cluster/clusterDag.ts';
import { encodeWglMesh } from '../src/core/cluster/wglmesh.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FLOATS_PER_VERTEX = 11;

function normalize3(x, y, z) {
  const length = Math.hypot(x, y, z);
  if (length < 1e-8) return [0, 1, 0];
  return [x / length, y / length, z / length];
}

function cross3(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function hslToRgb(hue, saturation, lightness) {
  const h = (((hue % 360) + 360) % 360) / 360;
  const q = lightness < 0.5 ? lightness * (1 + saturation) : lightness + saturation - lightness * saturation;
  const p = 2 * lightness - q;
  const channel = (t) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [channel(h + 1 / 3), channel(h), channel(h - 1 / 3)];
}

/** Area-weighted smooth vertex normals written into the normal slots (3..5). */
function writeSmoothNormals(vertices, indices) {
  for (let t = 0; t < indices.length; t += 3) {
    const ia = indices[t] * FLOATS_PER_VERTEX;
    const ib = indices[t + 1] * FLOATS_PER_VERTEX;
    const ic = indices[t + 2] * FLOATS_PER_VERTEX;
    const e1 = [vertices[ib] - vertices[ia], vertices[ib + 1] - vertices[ia + 1], vertices[ib + 2] - vertices[ia + 2]];
    const e2 = [vertices[ic] - vertices[ia], vertices[ic + 1] - vertices[ia + 1], vertices[ic + 2] - vertices[ia + 2]];
    const face = cross3(e1, e2);
    for (const base of [ia, ib, ic]) {
      vertices[base + 3] += face[0];
      vertices[base + 4] += face[1];
      vertices[base + 5] += face[2];
    }
  }
  const vertexCount = vertices.length / FLOATS_PER_VERTEX;
  for (let i = 0; i < vertexCount; i++) {
    const base = i * FLOATS_PER_VERTEX;
    const [nx, ny, nz] = normalize3(vertices[base + 3], vertices[base + 4], vertices[base + 5]);
    vertices[base + 3] = nx;
    vertices[base + 4] = ny;
    vertices[base + 5] = nz;
  }
}

function buildKnotGeometryData() {
  const U_SEGMENTS = 180;
  const V_SEGMENTS = 24;
  const KNOT_R = 2.0;
  const KNOT_r = 0.85;
  const TUBE_RADIUS = 0.42;
  const uCount = U_SEGMENTS;
  const vCount = V_SEGMENTS;
  const vertexCount = uCount * vCount;
  const vertices = new Float32Array(vertexCount * FLOATS_PER_VERTEX);
  const indices = new Uint32Array(uCount * vCount * 6);

  const curvePoint = (u) => {
    const p = 2;
    const q = 3;
    const cosQ = Math.cos(q * u);
    const radius = KNOT_R + KNOT_r * cosQ;
    return [radius * Math.cos(p * u), KNOT_r * Math.sin(q * u), radius * Math.sin(p * u)];
  };

  // Sample the knot curve and build parallel-transport frames (avoids twist flips).
  const points = [];
  const tangents = [];
  const eps = 1e-4;
  for (let i = 0; i < uCount; i++) {
    const u = (i / uCount) * Math.PI * 2;
    points.push(curvePoint(u));
    const before = curvePoint(u - eps);
    const after = curvePoint(u + eps);
    tangents.push(normalize3(after[0] - before[0], after[1] - before[1], after[2] - before[2]));
  }
  const normals = [];
  const binormals = [];
  const reference = [0, 1, 0];
  let transport = normalize3(
    reference[0] - tangents[0][0] * dot3(reference, tangents[0]),
    reference[1] - tangents[0][1] * dot3(reference, tangents[0]),
    reference[2] - tangents[0][2] * dot3(reference, tangents[0]),
  );
  for (let i = 0; i < uCount; i++) {
    const t = tangents[i];
    const projection = dot3(transport, t);
    let n = normalize3(transport[0] - t[0] * projection, transport[1] - t[1] * projection, transport[2] - t[2] * projection);
    if (Math.hypot(n[0], n[1], n[2]) < 1e-4) {
      n = normalize3(t[1] === 0 && t[2] === 0 ? 1 : -t[1], 0, t[2]);
    }
    transport = n;
    normals.push(n);
    binormals.push(normalize3(...cross3(t, n)));
  }

  const colorAt = (u, v, bump) => {
    const hue = 195 + 160 * (u / (Math.PI * 2)) + 28 * Math.sin(3 * v + 2 * u);
    const lightness = 0.46 + 0.12 * Math.sin(u * 5 + v) + 0.05 * (bump - 1);
    return hslToRgb(hue, 0.62, Math.min(0.72, Math.max(0.32, lightness)));
  };

  for (let i = 0; i < uCount; i++) {
    const u = (i / uCount) * Math.PI * 2;
    const p = points[i];
    const n = normals[i];
    const b = binormals[i];
    for (let j = 0; j < vCount; j++) {
      const v = (j / vCount) * Math.PI * 2;
      const bump =
        1 +
        0.2 * Math.sin(7 * u) * Math.cos(3 * v) +
        0.1 * Math.sin(13 * u + 2 * v) +
        0.08 * Math.cos(5 * u - 4 * v);
      const radius = TUBE_RADIUS * bump;
      const cv = Math.cos(v);
      const sv = Math.sin(v);
      const x = p[0] + radius * (cv * n[0] + sv * b[0]);
      const y = p[1] + radius * (cv * n[1] + sv * b[1]);
      const z = p[2] + radius * (cv * n[2] + sv * b[2]);
      const color = colorAt(u, v, bump);
      const base = (i * vCount + j) * FLOATS_PER_VERTEX;
      vertices[base] = x;
      vertices[base + 1] = y;
      vertices[base + 2] = z;
      vertices[base + 6] = color[0];
      vertices[base + 7] = color[1];
      vertices[base + 8] = color[2];
      vertices[base + 9] = i / uCount;
      vertices[base + 10] = j / vCount;
    }
  }

  let indexOut = 0;
  for (let i = 0; i < uCount; i++) {
    const iNext = (i + 1) % uCount;
    for (let j = 0; j < vCount; j++) {
      const jNext = (j + 1) % vCount;
      const a = i * vCount + j;
      const b = iNext * vCount + j;
      const c = iNext * vCount + jNext;
      const d = i * vCount + jNext;
      // Winding chosen so face normals point away from the tube centerline.
      indices[indexOut++] = a;
      indices[indexOut++] = c;
      indices[indexOut++] = b;
      indices[indexOut++] = a;
      indices[indexOut++] = d;
      indices[indexOut++] = c;
    }
  }

  writeSmoothNormals(vertices, indices);
  return { vertices, indices };
}

/** Closed bumpy sphere with a single pole vertex per cap (no UV-seam duplicates). */
function buildOrbGeometryData() {
  const U_SEGMENTS = 112;
  const V_SEGMENTS = 40;
  const BASE_RADIUS = 1.85;
  const uCount = U_SEGMENTS;
  const ringCount = V_SEGMENTS - 1;
  const vertexCount = 2 + ringCount * uCount;
  const vertices = new Float32Array(vertexCount * FLOATS_PER_VERTEX);
  const indices = new Uint32Array((2 * V_SEGMENTS - 2) * uCount * 3);

  const displacement = (dx, dy, dz) =>
    1 +
    0.13 * Math.sin(5 * dx + 2 * dy) * Math.cos(4 * dz - 1.5 * dy) +
    0.07 * Math.sin(9 * dz + 4 * dx) +
    0.04 * Math.cos(11 * dy);

  const writeVertex = (index, dx, dy, dz, u, v) => {
    const bump = displacement(dx, dy, dz);
    const radius = BASE_RADIUS * bump;
    const hue =
      190 +
      105 * (0.5 + 0.5 * dz) +
      22 * Math.sin(4 * dx + 3 * dy) +
      12 * Math.cos(3 * dz - 2 * dx);
    const lightness = 0.47 + 0.11 * Math.sin(6 * dx) * Math.sin(5 * dy + 1.2) + 0.05 * (bump - 1);
    const color = hslToRgb(hue, 0.64, Math.min(0.72, Math.max(0.34, lightness)));
    const base = index * FLOATS_PER_VERTEX;
    vertices[base] = dx * radius;
    vertices[base + 1] = dy * radius;
    vertices[base + 2] = dz * radius;
    vertices[base + 6] = color[0];
    vertices[base + 7] = color[1];
    vertices[base + 8] = color[2];
    vertices[base + 9] = u;
    vertices[base + 10] = v;
  };

  const northPole = 0;
  const southPole = 1 + ringCount * uCount;
  writeVertex(northPole, 0, 1, 0, 0.5, 0);
  for (let j = 1; j < V_SEGMENTS; j++) {
    const phi = (j / V_SEGMENTS) * Math.PI;
    const sinPhi = Math.sin(phi);
    const dy = Math.cos(phi);
    for (let i = 0; i < uCount; i++) {
      const theta = (i / uCount) * Math.PI * 2;
      const dx = sinPhi * Math.cos(theta);
      const dz = sinPhi * Math.sin(theta);
      writeVertex(1 + (j - 1) * uCount + i, dx, dy, dz, i / uCount, 1 - j / V_SEGMENTS);
    }
  }
  writeVertex(southPole, 0, -1, 0, 0.5, 1);

  const ringVertex = (j, i) => 1 + (j - 1) * uCount + (i % uCount);
  let indexOut = 0;
  // North cap.
  for (let i = 0; i < uCount; i++) {
    indices[indexOut++] = northPole;
    indices[indexOut++] = ringVertex(1, i + 1);
    indices[indexOut++] = ringVertex(1, i);
  }
  // Middle bands.
  for (let j = 1; j < ringCount; j++) {
    for (let i = 0; i < uCount; i++) {
      const a = ringVertex(j, i);
      const b = ringVertex(j, i + 1);
      const c = ringVertex(j + 1, i + 1);
      const d = ringVertex(j + 1, i);
      indices[indexOut++] = a;
      indices[indexOut++] = b;
      indices[indexOut++] = d;
      indices[indexOut++] = b;
      indices[indexOut++] = c;
      indices[indexOut++] = d;
    }
  }
  // South cap.
  for (let i = 0; i < uCount; i++) {
    indices[indexOut++] = southPole;
    indices[indexOut++] = ringVertex(ringCount, i);
    indices[indexOut++] = ringVertex(ringCount, i + 1);
  }

  writeSmoothNormals(vertices, indices);
  return { vertices, indices };
}

/** Closed bumpy torus (major ring in the XZ plane, hole along Y). */
function buildRingGeometryData() {
  const U_SEGMENTS = 168;
  const V_SEGMENTS = 24;
  const MAJOR_RADIUS = 2.05;
  const MINOR_RADIUS = 0.78;
  const uCount = U_SEGMENTS;
  const vCount = V_SEGMENTS;
  const vertices = new Float32Array(uCount * vCount * FLOATS_PER_VERTEX);
  const indices = new Uint32Array(uCount * vCount * 6);

  for (let i = 0; i < uCount; i++) {
    const u = (i / uCount) * Math.PI * 2;
    for (let j = 0; j < vCount; j++) {
      const v = (j / vCount) * Math.PI * 2;
      const bump =
        1 +
        0.12 * Math.sin(9 * u + 3 * v) +
        0.07 * Math.sin(15 * u - 4 * v) +
        0.05 * Math.cos(5 * v + 2 * u);
      const minor = MINOR_RADIUS * bump;
      const ring = MAJOR_RADIUS + minor * Math.cos(v);
      const hue = 22 + 52 * (0.5 + 0.5 * Math.sin(3 * u + 2 * v)) + 16 * Math.sin(7 * u) + 10 * Math.sin(2 * v);
      const lightness = 0.46 + 0.12 * Math.sin(2 * u + v) + 0.05 * (bump - 1);
      const color = hslToRgb(hue, 0.72, Math.min(0.7, Math.max(0.34, lightness)));
      const base = (i * vCount + j) * FLOATS_PER_VERTEX;
      vertices[base] = ring * Math.cos(u);
      vertices[base + 1] = minor * Math.sin(v);
      vertices[base + 2] = ring * Math.sin(u);
      vertices[base + 6] = color[0];
      vertices[base + 7] = color[1];
      vertices[base + 8] = color[2];
      vertices[base + 9] = i / uCount;
      vertices[base + 10] = j / vCount;
    }
  }

  let indexOut = 0;
  for (let i = 0; i < uCount; i++) {
    const iNext = (i + 1) % uCount;
    for (let j = 0; j < vCount; j++) {
      const jNext = (j + 1) % vCount;
      const a = i * vCount + j;
      const b = iNext * vCount + j;
      const c = iNext * vCount + jNext;
      const d = i * vCount + jNext;
      // Winding chosen so face normals point away from the tube centerline.
      indices[indexOut++] = a;
      indices[indexOut++] = d;
      indices[indexOut++] = b;
      indices[indexOut++] = b;
      indices[indexOut++] = d;
      indices[indexOut++] = c;
    }
  }

  writeSmoothNormals(vertices, indices);
  return { vertices, indices };
}

function buildAsset(label, name, geometryData, targets) {
  const dag = buildClusterDag(geometryData, {
    name,
    maxTriangles: 64,
    targetRatio: 0.5,
    branchingFactor: 2,
  });
  const bytes = encodeWglMesh(dag);
  for (const target of targets) {
    const outPath = join(ROOT, target);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, bytes);
  }

  const levelCounts = new Map();
  let leafTriangles = 0;
  for (const cluster of dag.clusters) {
    levelCounts.set(cluster.level, (levelCounts.get(cluster.level) ?? 0) + 1);
    if (cluster.level === 0) leafTriangles += cluster.indexCount / 3;
  }
  const levelSummary = [...levelCounts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([level, count]) => `L${level}:${count}`)
    .join(' ');
  const root = dag.clusters[dag.roots[0]];
  console.log(
    `[build-wglmesh] ${label} -> ${targets.join(', ')}\n` +
      `  source: ${dag.sourceTriangles} triangles, ${dag.sourceVertices} vertices\n` +
      `  dag: ${dag.clusters.length} clusters, ${dag.levels} levels (${levelSummary}), ` +
      `${dag.vertices.length / FLOATS_PER_VERTEX} vertices, ${dag.indices.length / 3} triangles\n` +
      `  leaf triangles: ${leafTriangles}, root: ${root.indexCount / 3} triangles, error ${root.error.toFixed(3)}\n` +
      `  file: ${bytes.length} bytes`,
  );
}

const knot = buildKnotGeometryData();
const orb = buildOrbGeometryData();
const ring = buildRingGeometryData();

buildAsset('cluster-knot', 'cluster-knot', knot, [
  'demo/32-cluster-dag/knot.wglmesh',
  'demo/34-nanite-terrain-scene/knot.wglmesh',
  'demo/35-cluster-cut-inspector/knot.wglmesh',
  'demo/36-gpu-cluster-cut/knot.wglmesh',
]);
buildAsset('cluster-orb', 'cluster-orb', orb, [
  'demo/33-cluster-instance-field/orb.wglmesh',
  'demo/34-nanite-terrain-scene/orb.wglmesh',
]);
buildAsset('cluster-ring', 'cluster-ring', ring, ['demo/34-nanite-terrain-scene/ring.wglmesh']);
