import { beforeAll, describe, expect, it } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { createBoxGeometryData } from '../src/core/buffer/primitives/box';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import type { Engine } from '../src/core/gpu/Engine';
import { BasicMaterial } from '../src/core/material/materials';
import { BoundingBox } from '../src/core/math/BoundingBox';
import { BVH } from '../src/core/math/BVH';
import { Frustum } from '../src/core/math/Frustum';
import { Mat4 } from '../src/core/math/Mat4';
import { OBB } from '../src/core/math/OBB';
import { Vec3 } from '../src/core/math/Vec3';
import { Renderer } from '../src/core/Renderer';
import { Mesh } from '../src/core/scene/Mesh';
import { Scene } from '../src/core/scene/Scene';

function ensureWebGpuGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
  g.GPUBufferUsage ??= {
    MAP_READ: 1,
    MAP_WRITE: 2,
    COPY_SRC: 4,
    COPY_DST: 8,
    INDEX: 16,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
    INDIRECT: 256,
    QUERY_RESOLVE: 512,
  };
  g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
}

beforeAll(() => ensureWebGpuGlobals());

function translationRotationScale(
  position: [number, number, number],
  rotation: [number, number, number],
  scale: [number, number, number] = [1, 1, 1],
): Mat4 {
  return new Mat4().compose(new Vec3(...position), new Vec3(...rotation), new Vec3(...scale));
}

describe('OBB', () => {
  it('fits bounding boxes and transforms with rotation/scale into an oriented box', () => {
    const box = new BoundingBox().setFromVertices(
      new Float32Array([
        -2, -1, -0.5,
        2, 1, 0.5,
      ]),
      3,
    );
    const obb = new OBB().setFromBoundingBox(box);
    expect(obb.isEmpty()).toBe(false);
    expect([obb.center.x, obb.center.y, obb.center.z]).toEqual([0, 0, 0]);
    expect([obb.halfSize.x, obb.halfSize.y, obb.halfSize.z]).toEqual([2, 1, 0.5]);

    // Translate + rotate 90° around Z + scale X by 2.
    const matrix = translationRotationScale([10, 0, 0], [0, 0, Math.PI / 2], [2, 1, 1]);
    obb.applyMatrix4(matrix);
    expect(obb.center.x).toBeCloseTo(10, 6);
    expect(obb.center.y).toBeCloseTo(0, 6);
    expect(obb.center.z).toBeCloseTo(0, 6);
    // Local X axis maps to world +Y (length 2), local Y to world -X.
    expect(obb.axes[0].x).toBeCloseTo(0, 6);
    expect(obb.axes[0].y).toBeCloseTo(1, 6);
    expect(obb.axes[1].x).toBeCloseTo(-1, 6);
    expect(obb.axes[1].y).toBeCloseTo(0, 6);
    expect(obb.axes[2].z).toBeCloseTo(1, 6);
    expect(obb.halfSize.x).toBeCloseTo(4, 6);
    expect(obb.halfSize.y).toBeCloseTo(1, 6);
    expect(obb.halfSize.z).toBeCloseTo(0.5, 6);

    const size = new Vec3();
    obb.getSize(size);
    expect([size.x, size.y, size.z]).toEqual([8, 2, 1]);
  });

  it('treats empty boxes as empty and makes all queries fail', () => {
    const obb = new OBB().setFromBoundingBox(new BoundingBox());
    expect(obb.isEmpty()).toBe(true);
    const original = obb.clone();
    obb.applyMatrix4(translationRotationScale([5, 0, 0], [0, 1, 0]));
    expect(obb.isEmpty()).toBe(true);
    expect(original.isEmpty()).toBe(true);
    expect(obb.containsPoint(new Vec3())).toBe(false);
    expect(obb.intersectsSphere(new Vec3(), 100)).toBe(false);
    expect(obb.intersectsBox(new BoundingBox().setFromVertices(new Float32Array([-1, -1, -1, 1, 1, 1]), 3))).toBe(false);
    expect(obb.intersectsOBB(original)).toBe(false);
    expect(obb.intersectRay(new Vec3(), new Vec3(0, 0, -1))).toBeNull();
    expect(obb.toBoundingBox(new BoundingBox()).isEmpty()).toBe(true);
  });

  it('tests points, spheres, boxes and other OBBs', () => {
    // Unit box rotated 45° around Z, centered at (10, 0, 0).
    const obb = new OBB()
      .setFromBoundingBox(new BoundingBox().setFromVertices(new Float32Array([-1, -1, -1, 1, 1, 1]), 3))
      .applyMatrix4(translationRotationScale([10, 0, 0], [0, 0, Math.PI / 4]));

    // (√2, 0, 0) from the center projects onto both in-plane axes at ±1 (on the edge).
    expect(obb.containsPoint(new Vec3(10 + Math.SQRT2 - 1e-6, 0, 0))).toBe(true);
    expect(obb.containsPoint(new Vec3(10 + 1.5, 0, 0))).toBe(false);
    expect(obb.containsPoint(new Vec3(10, 0, 0.999))).toBe(true);
    expect(obb.containsPoint(new Vec3(10, 0, 1.001))).toBe(false);

    // Sphere touching the world-axis extreme at x = 10 + √2.
    expect(obb.intersectsSphere(new Vec3(10 + Math.SQRT2 + 1, 0, 0), 1.01)).toBe(true);
    expect(obb.intersectsSphere(new Vec3(10 + Math.SQRT2 + 1.05, 0, 0), 1)).toBe(false);

    const right = new BoundingBox().setFromVertices(
      new Float32Array([10 + Math.SQRT2 - 0.05, -0.25, -0.25, 20, 0.25, 0.25]),
      3,
    );
    expect(obb.intersectsBox(right)).toBe(true);
    const gap = new BoundingBox().setFromVertices(
      new Float32Array([10 + Math.SQRT2 + 0.05, -0.25, -0.25, 20, 0.25, 0.25]),
      3,
    );
    expect(obb.intersectsBox(gap)).toBe(false);

    // Another 45° box separated along the OBB's own local X axis.
    const localShift = obb.axes[0].clone().multiplyScalar(2.1);
    const neighbor = obb.clone();
    neighbor.center.add(localShift);
    expect(obb.intersectsOBB(neighbor)).toBe(false);
    neighbor.center.copy(obb.center).add(obb.axes[0].clone().multiplyScalar(1.9));
    expect(obb.intersectsOBB(neighbor)).toBe(true);

    // Wrapping AABB contains the oriented corners.
    const worldBox = obb.toBoundingBox(new BoundingBox());
    expect(worldBox.min.x).toBeCloseTo(10 - Math.SQRT2, 6);
    expect(worldBox.max.x).toBeCloseTo(10 + Math.SQRT2, 6);
    expect(worldBox.min.z).toBeCloseTo(-1, 6);
    expect(worldBox.max.z).toBeCloseTo(1, 6);
  });

  it('intersects rays in the OBB local frame with the slab rule', () => {
    const obb = new OBB()
      .setFromBoundingBox(new BoundingBox().setFromVertices(new Float32Array([-1, -1, -1, 1, 1, 1]), 3))
      .applyMatrix4(translationRotationScale([0, 0, 0], [0, 0, Math.PI / 4]));

    // Ray along -Z through the center enters at local z = 1 → world distance 3 from z = 4.
    expect(obb.intersectRay(new Vec3(0, 0, 4), new Vec3(0, 0, -1))).toBeCloseTo(3, 6);
    // Inside the box reports 0.
    expect(obb.intersectRay(new Vec3(0, 0, 0), new Vec3(0, 0, -1))).toBe(0);
    // Ray behind the box, miss, and parallel miss.
    expect(obb.intersectRay(new Vec3(0, 0, -4), new Vec3(0, 0, -1))).toBeNull();
    expect(obb.intersectRay(new Vec3(1.2, 0, 4), new Vec3(0, 0, -1))).toBeCloseTo(3, 6);
    expect(obb.intersectRay(new Vec3(2, 0, 4), new Vec3(0, 0, -1))).toBeNull();
    expect(obb.intersectRay(new Vec3(1.2, 0, 4), new Vec3(0, 0, 1))).toBeNull();
    expect(obb.intersectRay(new Vec3(5, 0, 4), new Vec3(0, 0, -1))).toBeNull();

    // Direction does not need to be normalized: t is in units of `direction`.
    expect(obb.intersectRay(new Vec3(0, 0, 4), new Vec3(0, 0, -2))).toBeCloseTo(1.5, 6);
  });

  it('culls rotated boxes tighter than their world AABB against a perspective frustum', () => {
    const camera = new PerspectiveCamera({ fov: 90, aspect: 1, near: 0.1, far: 100 });
    const frustum = new Frustum().setFromViewProjection(camera.updateViewProjection());

    // Long box aligned with the right frustum plane x + z = 0 (fov 90° → 45° half-angle).
    const localBox = new BoundingBox().setFromVertices(new Float32Array([-1, -1, -1, 1, 1, 1]), 3);
    const obb = new OBB()
      .setFromBoundingBox(localBox)
      .applyMatrix4(translationRotationScale([6, 0, -5], [0, Math.PI / 4, 0], [2, 0.5, 0.5]));
    const aabb = obb.toBoundingBox(new BoundingBox());

    // The inflated world AABB pokes back inside the frustum, the true OBB does not.
    expect(frustum.intersectsBox(aabb)).toBe(true);
    expect(frustum.intersectsOBB(obb)).toBe(false);

    // Moving the OBB toward the view center brings it back into the frustum.
    const centered = obb.clone();
    centered.applyMatrix4(translationRotationScale([-1.5, 0, 0], [0, 0, 0]));
    expect(frustum.intersectsOBB(centered)).toBe(true);
  });

  it('writes world OBBs from Mesh.getWorldOBB using geometry bounds and worldMatrix', () => {
    const geometry = new Geometry(null, createBoxGeometryData(2));
    const mesh = new Mesh(geometry, new BasicMaterial());
    mesh.position.set(1, 2, 3);
    mesh.rotation.z = Math.PI / 2;
    mesh.scale.set(2, 1, 1);
    mesh.updateWorldMatrix();

    const obb = new OBB();
    expect(mesh.getWorldOBB(obb)).toBe(true);
    expect(obb.isEmpty()).toBe(false);
    expect(obb.center.x).toBeCloseTo(1, 6);
    expect(obb.center.y).toBeCloseTo(2, 6);
    expect(obb.center.z).toBeCloseTo(3, 6);
    expect(obb.halfSize.x).toBeCloseTo(2, 6);
    expect(obb.halfSize.y).toBeCloseTo(1, 6);
    expect(obb.halfSize.z).toBeCloseTo(1, 6);
    expect(obb.axes[0].y).toBeCloseTo(1, 6);
    expect(obb.axes[1].x).toBeCloseTo(-1, 6);

    const empty = new Mesh(new Geometry(null, { vertices: new Float32Array(0), indices: new Uint16Array(0) }));
    expect(empty.getWorldOBB(obb)).toBe(false);
    expect(obb.isEmpty()).toBe(true);
  });
});

describe('Renderer OBB culling', () => {
  it('culls a rotated mesh whose OBB misses the frustum while its world AABB overlaps', () => {
    const gpu = createFakeDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    const mesh = new Mesh(new Geometry(gpu.device, createBoxGeometryData(2)), new BasicMaterial());
    mesh.castShadow = false;
    mesh.position.set(6, 0, -5);
    mesh.rotation.y = Math.PI / 4;
    mesh.scale.set(2, 0.5, 0.5);
    scene.add(mesh);

    const camera = new PerspectiveCamera({ fov: 90, aspect: 1, near: 0.1, far: 100 });
    camera.updateViewProjection();
    mesh.updateWorldMatrix();
    const frustum = new Frustum().setFromViewProjection(camera.updateViewProjection());
    const worldBox = new BoundingBox();
    expect(mesh.getWorldBoundingBox(worldBox)).toBe(true);
    expect(frustum.intersectsBox(worldBox)).toBe(true);

    renderer.render(scene, camera);
    expect(gpu.draws).toHaveLength(0);
    expect(renderer.stats).toMatchObject({ drawn: 0, culled: 1 });

    // A second mesh inside the view keeps rendering.
    const inside = new Mesh(new Geometry(gpu.device, createBoxGeometryData(2)), new BasicMaterial());
    inside.castShadow = false;
    scene.add(inside);
    gpu.draws.length = 0;
    renderer.render(scene, camera);
    expect(gpu.draws).toHaveLength(1);
    expect(renderer.stats).toMatchObject({ drawn: 1, culled: 1 });
  });
});

interface GpuDraw {
  vertexBuffer: GPUBuffer | null;
  indexCount: number;
}

function createFakeDevice(): { device: GPUDevice; draws: GpuDraw[] } {
  const draws: GpuDraw[] = [];
  const device = {
    queue: {
      writeBuffer: () => undefined,
      writeTexture: () => undefined,
      submit: () => undefined,
    },
    createBindGroupLayout: (descriptor: unknown) => ({ descriptor }),
    createPipelineLayout: (descriptor: unknown) => ({ descriptor }),
    createSampler: (descriptor: unknown) => ({ descriptor }),
    createBuffer: (descriptor: { size?: number }) => ({
      descriptor,
      getMappedRange: () => new ArrayBuffer(descriptor.size ?? 0),
      unmap: () => undefined,
      destroy: () => undefined,
    }),
    createBindGroup: (descriptor: unknown) => ({ descriptor }),
    createShaderModule: (descriptor: unknown) => ({ descriptor }),
    createTexture: (descriptor: unknown) => ({
      descriptor,
      createView: () => ({ descriptor }) as unknown as GPUTextureView,
      destroy: () => undefined,
    }),
    pushErrorScope: () => undefined,
    popErrorScope: () => Promise.resolve(null),
    createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) =>
      ({ label: descriptor.label }) as unknown as GPURenderPipeline,
    createCommandEncoder: () => ({
      beginRenderPass: () => {
        let vertexBuffer: GPUBuffer | null = null;
        return {
          setBindGroup: () => undefined,
          setPipeline: () => undefined,
          setVertexBuffer: (slot: number, buffer: GPUBuffer) => {
            if (slot === 0) vertexBuffer = buffer;
          },
          setIndexBuffer: () => undefined,
          drawIndexed: (indexCount: number) => {
            draws.push({ vertexBuffer, indexCount });
          },
          end: () => undefined,
        } as unknown as GPURenderPassEncoder;
      },
      finish: () => ({}) as GPUCommandBuffer,
    }),
  };
  return { device: device as unknown as GPUDevice, draws };
}

function createFakeEngine(device: GPUDevice): Engine {
  return {
    device,
    format: 'bgra8unorm',
    canvas: { width: 320, height: 240 },
    getCurrentTextureView: () => ({ id: 'canvas-view' }) as unknown as GPUTextureView,
    getClearColor: () => ({ r: 0, g: 0, b: 0, a: 1 }),
  } as unknown as Engine;
}

interface BruteHit {
  faceIndex: number;
  distance: number;
}

/** Reference Möller–Trumbore scan matching the Raycaster/BVH hit rules. */
function bruteForceRay(
  vertices: Float32Array,
  indices: ArrayLike<number>,
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  near: number,
  far: number,
): BruteHit | null {
  let bestT = far;
  let bestFace = -1;
  for (let i = 0, face = 0; i + 2 < indices.length; i += 3, face++) {
    const a = indices[i] * 11;
    const b = indices[i + 1] * 11;
    const c = indices[i + 2] * 11;
    const ax = vertices[a], ay = vertices[a + 1], az = vertices[a + 2];
    const e1x = vertices[b] - ax, e1y = vertices[b + 1] - ay, e1z = vertices[b + 2] - az;
    const e2x = vertices[c] - ax, e2y = vertices[c + 1] - ay, e2z = vertices[c + 2] - az;
    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (det > -1e-12 && det < 1e-12) continue;
    const invDet = 1 / det;
    const tx = ox - ax, ty = oy - ay, tz = oz - az;
    const u = (tx * px + ty * py + tz * pz) * invDet;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * invDet;
    if (v < 0 || u + v > 1) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
    if (t < near || t > bestT) continue;
    if (t === bestT && face >= bestFace) continue;
    bestT = t;
    bestFace = face;
  }
  return bestFace < 0 ? null : { faceIndex: bestFace, distance: bestT };
}

function makeTriangleSoup(triangleCount: number, seed = 123456789): { vertices: Float32Array; indices: Uint16Array } {
  let state = seed >>> 0;
  const random = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  const vertices = new Float32Array(triangleCount * 3 * 11);
  const indices = new Uint16Array(triangleCount * 3);
  for (let t = 0; t < triangleCount; t++) {
    const cx = (random() - 0.5) * 20;
    const cy = (random() - 0.5) * 20;
    const cz = (random() - 0.5) * 20;
    for (let k = 0; k < 3; k++) {
      const v = t * 3 + k;
      const o = v * 11;
      vertices[o] = cx + (random() - 0.5) * 3;
      vertices[o + 1] = cy + (random() - 0.5) * 3;
      vertices[o + 2] = cz + (random() - 0.5) * 3;
      indices[v] = v;
    }
  }
  return { vertices, indices };
}

describe('BVH', () => {
  it('hits box geometry and agrees with a brute-force scan on random rays', () => {
    const boxData = createBoxGeometryData(2);
    const boxBvh = new BVH(boxData.vertices, boxData.indices);
    expect(boxBvh.triangleCount).toBe(12);
    expect(boxBvh.nodeCount).toBeGreaterThan(1);
    const hit = boxBvh.intersectRay(new Vec3(0, 0, 5), new Vec3(0, 0, -1));
    expect(hit).not.toBeNull();
    expect(hit!.distance).toBeCloseTo(4, 6);
    expect(hit!.faceIndex).toBeGreaterThanOrEqual(0);
    expect(hit!.faceIndex).toBeLessThan(12);

    const soup = makeTriangleSoup(120, 987654321);
    const loose = new BVH(soup.vertices, soup.indices, { maxLeafTriangles: 4 });
    const tight = new BVH(soup.vertices, soup.indices, { maxLeafTriangles: 1 });
    expect(loose.triangleCount).toBe(120);
    expect(tight.triangleCount).toBe(120);
    expect(tight.nodeCount).toBeGreaterThan(loose.nodeCount);

    let seed = 42;
    const random = (): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 0x100000000;
    };
    let hits = 0;
    for (let r = 0; r < 250; r++) {
      const origin = new Vec3((random() - 0.5) * 30, (random() - 0.5) * 30, (random() - 0.5) * 30);
      const target = new Vec3((random() - 0.5) * 16, (random() - 0.5) * 16, (random() - 0.5) * 16);
      const direction = target.sub(origin).normalize();
      const expected = bruteForceRay(
        soup.vertices, soup.indices,
        origin.x, origin.y, origin.z,
        direction.x, direction.y, direction.z,
        0.2, 100,
      );
      const actual = loose.intersectRay(origin, direction, 0.2, 100);
      const actualTight = tight.intersectRay(origin, direction, 0.2, 100);
      if (expected === null) {
        expect(actual).toBeNull();
        expect(actualTight).toBeNull();
      } else {
        hits++;
        expect(actual).not.toBeNull();
        expect(actual!.faceIndex).toBe(expected.faceIndex);
        expect(actual!.distance).toBeCloseTo(expected.distance, 5);
        expect(actualTight!.faceIndex).toBe(expected.faceIndex);
        expect(actualTight!.distance).toBeCloseTo(expected.distance, 5);
      }
    }
    expect(hits).toBeGreaterThan(20);
  });

  it('honours near/far bounds, non-normalized directions and back-face hits', () => {
    const vertices = new Float32Array(3 * 11);
    vertices.set([-1, -1, 0, 0, 0, 1, 0, 0, 0, 0, 0], 0);
    vertices.set([3, -1, 0, 0, 0, 1, 0, 0, 0, 0, 0], 11);
    vertices.set([-1, 3, 0, 0, 0, 1, 0, 0, 0, 0, 0], 22);
    const bvh = new BVH(vertices, new Uint16Array([0, 1, 2]));
    expect(bvh.triangleCount).toBe(1);
    expect(bvh.nodeCount).toBe(1);
    const origin = new Vec3(0, 0, 5);
    const direction = new Vec3(0, 0, -1);

    expect(bvh.intersectRay(origin, direction)?.distance).toBeCloseTo(5, 6);
    expect(bvh.intersectRay(origin, direction, 4.9, Infinity)?.distance).toBeCloseTo(5, 6);
    expect(bvh.intersectRay(origin, direction, 5.1, Infinity)).toBeNull();
    expect(bvh.intersectRay(origin, direction, 0, 5)).toBeNull(); // hits exactly at `far` are ignored
    expect(bvh.intersectRay(origin, direction, 0, 5.01)?.distance).toBeCloseTo(5, 6);
    expect(bvh.intersectRay(origin, new Vec3(0, 0, -2))?.distance).toBeCloseTo(2.5, 6);

    // Two-sided: the same triangle is hit from behind.
    const back = bvh.intersectRay(new Vec3(0, 0, -5), new Vec3(0, 0, 1));
    expect(back?.distance).toBeCloseTo(5, 6);
    expect(back?.faceIndex).toBe(0);

    // Parallel ray outside the triangle misses.
    expect(bvh.intersectRay(new Vec3(5, 0, 5), new Vec3(0, 0, -1))).toBeNull();

    // Box geometry: a ray from behind hits its back face too.
    const boxData = createBoxGeometryData(2);
    const boxBvh = new BVH(boxData.vertices, boxData.indices);
    expect(boxBvh.intersectRay(new Vec3(0, 0, -5), new Vec3(0, 0, 1))?.distance).toBeCloseTo(4, 6);
  });

  it('handles empty geometry and exposes a cached Geometry.computeBVH()', () => {
    const empty = new BVH(new Float32Array(0), new Uint16Array(0));
    expect(empty.triangleCount).toBe(0);
    expect(empty.nodeCount).toBe(0);
    expect(empty.intersectRay(new Vec3(), new Vec3(0, 0, -1))).toBeNull();

    const geometry = new Geometry(null, createBoxGeometryData(2));
    expect(geometry.bvh).toBeNull();
    const first = geometry.computeBVH();
    const second = geometry.computeBVH();
    expect(first).toBe(second);
    expect(geometry.bvh).toBe(first);
    expect(first.triangleCount).toBe(12);
  });
});
