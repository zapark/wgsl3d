import { describe, expect, it } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { createBoxGeometryData } from '../src/core/buffer/primitives/box';
import { OrthographicCamera } from '../src/core/camera/OrthographicCamera';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import { BasicMaterial } from '../src/core/material/materials';
import { Vec3 } from '../src/core/math/Vec3';
import { Group } from '../src/core/scene/Group';
import { InstancedMesh } from '../src/core/scene/InstancedMesh';
import { Mesh } from '../src/core/scene/Mesh';
import { Raycaster } from '../src/core/scene/Raycaster';
import { Scene } from '../src/core/scene/Scene';

function boxGeometry(size = 2): Geometry {
  return new Geometry(null, createBoxGeometryData(size));
}

/** Single CCW triangle in the XY plane at z = 0 spanning x ∈ [-1, 1], y ∈ [-1, 1]. */
function triangleGeometry(): Geometry {
  const vertices = new Float32Array([
    -1, -1, 0, 0, 0, 1, 1, 1, 1, 0, 0,
    1, -1, 0, 0, 0, 1, 1, 1, 1, 1, 0,
    0, 1, 0, 0, 0, 1, 1, 1, 1, 0.5, 1,
  ]);
  return new Geometry(null, { vertices, indices: new Uint16Array([0, 1, 2]) });
}

function frontFaceIndices(geometry: Geometry): number[] {
  const indices = geometry.indices;
  const vertices = geometry.vertices;
  const faces: number[] = [];
  for (let face = 0; face < indices.length / 3; face++) {
    let onFront = true;
    for (let k = 0; k < 3; k++) {
      if (Math.abs(vertices[indices[face * 3 + k] * 11 + 2] - 1) > 1e-6) onFront = false;
    }
    if (onFront) faces.push(face);
  }
  return faces;
}

describe('Raycaster.setFromCamera', () => {
  it('builds a perspective ray from the camera position through the NDC point', () => {
    const camera = new PerspectiveCamera({
      fov: 60,
      aspect: 1,
      near: 0.1,
      far: 50,
      position: [0, 0, 5],
      target: [0, 0, 0],
    });
    const geometry = boxGeometry();
    const mesh = new Mesh(geometry, new BasicMaterial());
    const raycaster = new Raycaster();

    raycaster.setFromCamera(camera, 0, 0);
    expect(raycaster.origin.x).toBeCloseTo(0, 6);
    expect(raycaster.origin.y).toBeCloseTo(0, 6);
    expect(raycaster.origin.z).toBeCloseTo(5, 6);
    expect(raycaster.direction.x).toBeCloseTo(0, 6);
    expect(raycaster.direction.y).toBeCloseTo(0, 6);
    expect(raycaster.direction.z).toBeCloseTo(-1, 6);

    const hits = raycaster.intersectObject(mesh);
    expect(hits).toHaveLength(1);
    const hit = hits[0];
    expect(hit.object).toBe(mesh);
    expect(hit.instanceId).toBeUndefined();
    expect(hit.distance).toBeCloseTo(4, 5);
    expect(hit.point.x).toBeCloseTo(0, 5);
    expect(hit.point.y).toBeCloseTo(0, 5);
    expect(hit.point.z).toBeCloseTo(1, 5);
    expect(frontFaceIndices(geometry)).toContain(hit.faceIndex);
  });

  it('maps NDC offsets through the perspective field of view', () => {
    const camera = new PerspectiveCamera({
      fov: 60,
      aspect: 1,
      near: 0.1,
      far: 50,
      position: [0, 0, 5],
      target: [0, 0, 0],
    });
    const mesh = new Mesh(boxGeometry(), new BasicMaterial());
    mesh.position.set(1, 0, 0);
    const raycaster = new Raycaster();

    raycaster.setFromCamera(camera, 0.5, 0);
    const slope = 0.5 * Math.tan(Math.PI / 6);
    expect(raycaster.direction.x / -raycaster.direction.z).toBeCloseTo(slope, 5);
    expect(raycaster.direction.length()).toBeCloseTo(1, 6);

    const hits = raycaster.intersectObject(mesh);
    expect(hits).toHaveLength(1);
    const expectedX = 4 * slope;
    expect(hits[0].point.x).toBeCloseTo(expectedX, 4);
    expect(hits[0].point.y).toBeCloseTo(0, 5);
    expect(hits[0].point.z).toBeCloseTo(1, 5);
    expect(hits[0].distance).toBeCloseTo(Math.hypot(expectedX, 4), 4);

    // The mirrored NDC point misses the box, which only covers x ∈ [0, 2].
    raycaster.setFromCamera(camera, -0.5, 0);
    expect(raycaster.intersectObject(mesh)).toHaveLength(0);
  });

  it('starts orthographic rays on the near plane with a parallel direction', () => {
    const camera = new OrthographicCamera({
      left: -4,
      right: 4,
      bottom: -3,
      top: 3,
      near: 0.1,
      far: 50,
      position: [0, 0, 5],
      target: [0, 0, 0],
    });
    const raycaster = new Raycaster();
    raycaster.setFromCamera(camera, 0.5, 0.5);
    expect(raycaster.origin.x).toBeCloseTo(2, 5);
    expect(raycaster.origin.y).toBeCloseTo(1.5, 5);
    expect(raycaster.origin.z).toBeCloseTo(4.9, 5);
    expect(raycaster.direction.x).toBeCloseTo(0, 6);
    expect(raycaster.direction.y).toBeCloseTo(0, 6);
    expect(raycaster.direction.z).toBeCloseTo(-1, 6);

    const mesh = new Mesh(boxGeometry(), new BasicMaterial());
    mesh.position.set(2, 1.5, 0);
    const hits = raycaster.intersectObject(mesh);
    expect(hits).toHaveLength(1);
    expect(hits[0].point.x).toBeCloseTo(2, 5);
    expect(hits[0].point.y).toBeCloseTo(1.5, 5);
    expect(hits[0].point.z).toBeCloseTo(1, 5);
    expect(hits[0].distance).toBeCloseTo(3.9, 5);

    raycaster.setFromCamera(camera, -0.5, 0.5);
    expect(raycaster.intersectObject(mesh)).toHaveLength(0);
  });
});

describe('Raycaster.intersectObject(s)', () => {
  it('hits triangles from both sides and rejects misses', () => {
    const mesh = new Mesh(triangleGeometry(), new BasicMaterial());
    const raycaster = new Raycaster();

    raycaster.set(new Vec3(0, 0, 5), new Vec3(0, 0, -1));
    let hits = raycaster.intersectObject(mesh);
    expect(hits).toHaveLength(1);
    expect(hits[0].faceIndex).toBe(0);
    expect(hits[0].distance).toBeCloseTo(5, 5);
    expect(hits[0].point.x).toBeCloseTo(0, 5);
    expect(hits[0].point.y).toBeCloseTo(0, 5);
    expect(hits[0].point.z).toBeCloseTo(0, 5);

    // Back face: normals point +Z but the triangle is hit from behind too.
    raycaster.set(new Vec3(0, 0, -5), new Vec3(0, 0, 1));
    hits = raycaster.intersectObject(mesh);
    expect(hits).toHaveLength(1);
    expect(hits[0].distance).toBeCloseTo(5, 5);

    raycaster.set(new Vec3(2, 0, 5), new Vec3(0, 0, -1));
    expect(raycaster.intersectObject(mesh)).toEqual([]);

    // `set` normalizes the direction so distances stay in world units.
    const normalized = new Raycaster().set(new Vec3(0, 0, 5), new Vec3(0, 0, -10));
    expect(normalized.direction.z).toBeCloseTo(-1, 6);
    expect(normalized.intersectObject(mesh)[0].distance).toBeCloseTo(5, 5);
  });

  it('sorts hits nearest first across roots and applies near/far limits', () => {
    const near = new Mesh(boxGeometry(), new BasicMaterial());
    const far = new Mesh(boxGeometry(), new BasicMaterial());
    far.position.set(0, 0, -1.5);
    const raycaster = new Raycaster().set(new Vec3(0, 0, 5), new Vec3(0, 0, -1));

    let hits = raycaster.intersectObjects([far, near]);
    expect(hits.map((hit) => hit.object)).toEqual([near, far]);
    expect(hits[0].distance).toBeCloseTo(4, 5);
    expect(hits[1].distance).toBeCloseTo(5.5, 5);
    expect(hits[1].point.z).toBeCloseTo(-0.5, 5);

    // A near plane slicing through the near box clips its front face and exposes the back face.
    raycaster.near = 4.5;
    const clipped = raycaster.intersectObjects([far, near]);
    expect(clipped.map((hit) => hit.object)).toEqual([far, near]);
    expect(clipped[0].distance).toBeCloseTo(5.5, 5);
    expect(clipped[1].distance).toBeCloseTo(6, 5);

    raycaster.near = 0;
    raycaster.far = 5;
    expect(raycaster.intersectObjects([far, near]).map((hit) => hit.object)).toEqual([near]);

    raycaster.far = Infinity;
    expect(raycaster.intersectObjects([near, far])).toHaveLength(2);
  });

  it('uses world matrices from nested groups and refreshes them automatically', () => {
    const scene = new Scene();
    const outer = new Group();
    outer.position.set(3, 0, 0);
    outer.rotation.y = Math.PI / 2;
    const inner = new Group();
    inner.position.set(0, 1, 0);
    const child = new Mesh(triangleGeometry(), new BasicMaterial());
    child.position.set(0, 0, 2);
    outer.add(inner);
    inner.add(child);
    scene.add(outer);

    // No updateWorldMatrix() call: the raycaster refreshes the hierarchy itself.
    // The yawed triangle lies in the world plane x = 5, so cast along -X.
    const raycaster = new Raycaster().set(new Vec3(10, 1, 0), new Vec3(-1, 0, 0));
    const hits = raycaster.intersectObject(outer);
    expect(hits).toHaveLength(1);
    expect(hits[0].object).toBe(child);
    expect(hits[0].distance).toBeCloseTo(5, 5);
    expect(hits[0].point.x).toBeCloseTo(5, 4);
    expect(hits[0].point.y).toBeCloseTo(1, 4);
    expect(hits[0].point.z).toBeCloseTo(0, 4);

    // Non-recursive casts only test the root objects themselves.
    expect(raycaster.intersectObject(outer, false)).toEqual([]);
    expect(raycaster.intersectObjects([outer], false)).toEqual([]);
    expect(raycaster.intersectObjects(scene.children)).toHaveLength(1);

    // Moving the group is picked up by the next cast.
    outer.position.set(6, 1, 0);
    raycaster.set(new Vec3(13, 2, 0), new Vec3(-1, 0, 0));
    const moved = raycaster.intersectObject(scene);
    expect(moved).toHaveLength(1);
    expect(moved[0].point.x).toBeCloseTo(8, 4);
    expect(moved[0].point.y).toBeCloseTo(2, 4);
  });

  it('skips objects and subtrees whose visible flag is false', () => {
    const root = new Group();
    const child = new Mesh(boxGeometry(), new BasicMaterial());
    root.add(child);
    const raycaster = new Raycaster().set(new Vec3(0, 0, 5), new Vec3(0, 0, -1));

    expect(raycaster.intersectObject(root)).toHaveLength(1);

    root.visible = false;
    expect(raycaster.intersectObject(root)).toHaveLength(0);
    root.visible = true;

    child.visible = false;
    expect(raycaster.intersectObject(root)).toHaveLength(0);
    expect(raycaster.intersectObject(child)).toHaveLength(0);
    child.visible = true;
    expect(raycaster.intersectObject(root)).toHaveLength(1);

    const scene = new Scene();
    const hidden = new Mesh(boxGeometry(), new BasicMaterial());
    hidden.visible = false;
    const shown = new Mesh(boxGeometry(), new BasicMaterial());
    scene.add(hidden);
    scene.add(shown);
    expect(raycaster.intersectObject(scene).map((hit) => hit.object)).toEqual([shown]);
  });

  it('returns no hits for empty geometries', () => {
    const empty = new Mesh(
      new Geometry(null, { vertices: new Float32Array(0), indices: new Uint16Array(0) }),
      new BasicMaterial(),
    );
    const raycaster = new Raycaster().set(new Vec3(0, 0, 5), new Vec3(0, 0, -1));
    expect(raycaster.intersectObject(empty)).toEqual([]);
  });
});

describe('Raycaster with InstancedMesh', () => {
  it('tests active instances in world space and reports instanceId', () => {
    const geometry = boxGeometry();
    const instanced = new InstancedMesh(null, geometry, new BasicMaterial(), 3);
    // The mesh's own transform is ignored: instance matrices are world-space.
    instanced.position.set(100, 0, 0);
    instanced.setTransformAt(0, [0, 0, -2]);
    instanced.setTransformAt(1, [2, 0, -2]);
    instanced.setTransformAt(2, [0, 0, 0], [0, 0, 0], [0.5, 0.5, 0.5]);
    const raycaster = new Raycaster().set(new Vec3(0, 0, 5), new Vec3(0, 0, -1));

    let hits = raycaster.intersectObject(instanced);
    expect(hits).toHaveLength(2);
    expect(hits[0].object).toBe(instanced);
    expect(hits[0].instanceId).toBe(2);
    expect(hits[0].distance).toBeCloseTo(4.5, 5);
    expect(hits[0].point.z).toBeCloseTo(0.5, 5);
    expect(hits[1].instanceId).toBe(0);
    expect(hits[1].distance).toBeCloseTo(6, 5);
    expect(hits[1].point.z).toBeCloseTo(-1, 5);

    // Off-axis ray picks the instance placed at x = 2.
    raycaster.set(new Vec3(2, 0, 5), new Vec3(0, 0, -1));
    hits = raycaster.intersectObject(instanced);
    expect(hits).toHaveLength(1);
    expect(hits[0].instanceId).toBe(1);
    expect(hits[0].distance).toBeCloseTo(6, 5);

    // Only active instances (0..count-1) are tested.
    instanced.setCount(1);
    raycaster.set(new Vec3(2, 0, 5), new Vec3(0, 0, -1));
    expect(raycaster.intersectObject(instanced)).toEqual([]);
    raycaster.set(new Vec3(0, 0, 5), new Vec3(0, 0, -1));
    expect(raycaster.intersectObject(instanced).map((hit) => hit.instanceId)).toEqual([0]);

    instanced.visible = false;
    expect(raycaster.intersectObject(instanced)).toEqual([]);
    instanced.visible = true;
    instanced.setCount(0);
    expect(raycaster.intersectObject(instanced)).toEqual([]);
  });

  it('respects per-instance rotation', () => {
    const instanced = new InstancedMesh(null, triangleGeometry(), new BasicMaterial(), 2);
    // Upright quad facing +Z, and one yawed 90° so its triangle faces +X.
    instanced.setTransformAt(0, [0, 4, 0]);
    instanced.setTransformAt(1, [0, 0, 0], [0, Math.PI / 2, 0]);
    const raycaster = new Raycaster();

    // Center ray hits instance 0 at (0, 4, 0); ray along -X hits yawed instance 1 at (0, 0, 0).
    raycaster.set(new Vec3(0, 4, 5), new Vec3(0, 0, -1));
    let hits = raycaster.intersectObject(instanced);
    expect(hits).toHaveLength(1);
    expect(hits[0].instanceId).toBe(0);
    expect(hits[0].point.y).toBeCloseTo(4, 5);
    expect(hits[0].distance).toBeCloseTo(5, 5);

    raycaster.set(new Vec3(5, 0, 0), new Vec3(-1, 0, 0));
    hits = raycaster.intersectObject(instanced);
    expect(hits).toHaveLength(1);
    expect(hits[0].instanceId).toBe(1);
    expect(hits[0].point.x).toBeCloseTo(0, 5);
    expect(hits[0].distance).toBeCloseTo(5, 5);
  });
});
