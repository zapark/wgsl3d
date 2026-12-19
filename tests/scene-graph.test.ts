import { describe, expect, it } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { createBoxGeometryData } from '../src/core/buffer/primitives/box';
import { createPlaneGeometryData } from '../src/core/buffer/primitives/plane';
import { Camera } from '../src/core/camera/Camera';
import { OrbitController } from '../src/core/camera/OrbitController';
import { OrthographicCamera } from '../src/core/camera/OrthographicCamera';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import { BasicMaterial } from '../src/core/material/materials';
import { BoundingBox } from '../src/core/math/BoundingBox';
import { BoundingSphere } from '../src/core/math/BoundingSphere';
import { Frustum } from '../src/core/math/Frustum';
import { Mat4 } from '../src/core/math/Mat4';
import { Vec3 } from '../src/core/math/Vec3';
import { Group } from '../src/core/scene/Group';
import { InstancedMesh } from '../src/core/scene/InstancedMesh';
import { Mesh } from '../src/core/scene/Mesh';
import { Object3D } from '../src/core/scene/Object3D';
import { Scene } from '../src/core/scene/Scene';

class FakeElement {
  style: Record<string, string> = {};
  clientWidth = 800;
  clientHeight = 600;
  private readonly listeners = new Map<string, Set<(event: any) => void>>();

  addEventListener(type: string, listener: (event: any) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: any) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  setPointerCapture(): void {}

  releasePointerCapture(): void {}

  hasPointerCapture(): boolean {
    return false;
  }

  dispatch(type: string, event: Record<string, unknown> = {}): void {
    const full = { preventDefault() {}, pointerId: 1, button: 0, shiftKey: false, ...event };
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(full);
  }
}

function requireCamera<T extends Camera>(camera: T): T {
  expect(camera).toBeInstanceOf(Camera);
  return camera;
}

describe('Camera base class and OrthographicCamera', () => {
  it('shares clip distances, view matrix and view-projection between camera types', () => {
    const perspective = requireCamera(new PerspectiveCamera({ fov: 60, aspect: 1, near: 0.1, far: 100, position: [0, 2, 4], target: [0, 0, 0] }));
    const orthographic = requireCamera(new OrthographicCamera({ near: 0.5, far: 40, position: [0, 2, 4], target: [0, 0, 0] }));
    expect(perspective.getWorldHeight(10)).toBeCloseTo(2 * 10 * Math.tan(Math.PI / 6), 6);

    const expectedView = new Mat4().lookAt(perspective.position, perspective.target, perspective.up);
    for (let i = 0; i < 16; i++) {
      expect(orthographic.getViewMatrix().elements[i]).toBeCloseTo(expectedView.elements[i], 6);
    }

    const viewProjection = orthographic.updateViewProjection();
    const expected = new Mat4().multiplyMatrices(orthographic.getProjectionMatrix(), orthographic.getViewMatrix());
    for (let i = 0; i < 16; i++) {
      expect(viewProjection.elements[i]).toBeCloseTo(expected.elements[i], 6);
    }

    // WebGPU clip-space depth of a point between near and far lies in [0, 1].
    const clip = new Vec3(0, 0, 0);
    const e = viewProjection.elements;
    const clipZ = e[2] * clip.x + e[6] * clip.y + e[10] * clip.z + e[14];
    const clipW = e[3] * clip.x + e[7] * clip.y + e[11] * clip.z + e[15];
    expect(clipZ / clipW).toBeGreaterThan(0);
    expect(clipZ / clipW).toBeLessThan(1);
  });

  it('builds an orthographic projection scaled by zoom and reports the matching world height', () => {
    const camera = new OrthographicCamera({
      left: -4,
      right: 4,
      bottom: -2,
      top: 2,
      near: 0.5,
      far: 50,
      position: [0, 0, 8],
      target: [0, 0, 0],
    });
    expect(camera.zoom).toBe(1);
    expect(camera.getWorldHeight()).toBe(4);

    const zoomOne = new Mat4().orthographic(-4, 4, -2, 2, 0.5, 50);
    const projection = camera.getProjectionMatrix();
    for (let i = 0; i < 16; i++) expect(projection.elements[i]).toBeCloseTo(zoomOne.elements[i], 6);

    camera.zoom = 2;
    expect(camera.getWorldHeight()).toBe(2);
    const zoomTwo = new Mat4().orthographic(-2, 2, -1, 1, 0.5, 50);
    const zoomedProjection = camera.getProjectionMatrix();
    for (let i = 0; i < 16; i++) expect(zoomedProjection.elements[i]).toBeCloseTo(zoomTwo.elements[i], 6);

    // Non-positive zoom safely falls back to 1.
    camera.zoom = 0;
    expect(camera.getWorldHeight()).toBe(4);
  });
});

describe('OrbitController with OrthographicCamera', () => {
  function setup(options = {}) {
    const camera = new OrthographicCamera({
      left: -8,
      right: 8,
      bottom: -5,
      top: 5,
      position: [0, 0, 6],
      target: [0, 0, 0],
    });
    const element = new FakeElement();
    const controller = new OrbitController(camera, element as unknown as HTMLElement, options);
    return { camera, element, controller };
  }

  it('zooms with the wheel by changing camera.zoom instead of orbit distance', () => {
    const { camera, element } = setup();
    element.dispatch('wheel', { deltaY: 100 });
    expect(camera.zoom).toBeCloseTo(Math.exp(-0.1), 6);
    expect(camera.position.distanceTo(camera.target)).toBeCloseTo(6);
    expect(camera.getWorldHeight()).toBeCloseTo(10 * Math.exp(0.1), 6);

    for (let i = 0; i < 80; i++) element.dispatch('wheel', { deltaY: -100 });
    expect(camera.zoom).toBeCloseTo(100, 6);
    for (let i = 0; i < 120; i++) element.dispatch('wheel', { deltaY: 100 });
    expect(camera.zoom).toBeCloseTo(0.05, 6);
    expect(camera.position.distanceTo(camera.target)).toBeCloseTo(6);
  });

  it('orbits and pans using the orthographic world height', () => {
    const { camera, element } = setup();
    element.dispatch('pointerdown', { clientX: 0, clientY: 0 });
    element.dispatch('pointermove', { clientX: 100, clientY: 0 });
    element.dispatch('pointerup', { clientX: 100, clientY: 0 });
    expect(camera.position.x).toBeLessThan(0);
    expect(camera.position.distanceTo(camera.target)).toBeCloseTo(6);
    expect(camera.zoom).toBe(1);

    const before = camera.target.clone();
    // Pan with a zoomed view: 640 units of world height? zoom 2 → height 5 over 600 px.
    camera.zoom = 2;
    element.dispatch('pointerdown', { button: 2, clientX: 0, clientY: 0 });
    element.dispatch('pointermove', { button: 2, clientX: 60, clientY: 0 });
    element.dispatch('pointerup', { button: 2, clientX: 60, clientY: 0 });
    const shift = camera.target.clone().sub(before);
    expect(shift.length()).toBeCloseTo(60 * (5 / 600), 5);
    expect(camera.position.clone().sub(camera.target).length()).toBeCloseTo(6);
  });
});

describe('Object3D hierarchy', () => {
  it('defaults visibility to true and name to an empty string', () => {
    const root = new Group();
    const child = new Object3D();
    root.add(child);
    expect(root.visible).toBe(true);
    expect(child.visible).toBe(true);
    expect(root.name).toBe('');
    expect(child.name).toBe('');
    child.visible = false;
    expect(root.visible).toBe(true);
  });

  it('manages parent/child links, reparenting and removal', () => {
    const groupA = new Group();
    const groupB = new Group();
    const child = new Object3D();

    expect(groupA.add(child)).toBe(child);
    expect(groupA.children).toEqual([child]);
    expect(child.parent).toBe(groupA);

    groupB.add(child);
    expect(groupA.children).toEqual([]);
    expect(groupB.children).toEqual([child]);
    expect(child.parent).toBe(groupB);

    expect(groupB.remove(child)).toBe(true);
    expect(groupB.remove(child)).toBe(false);
    expect(child.parent).toBeNull();
  });

  it('rejects adding an object as its own child or under its descendant', () => {
    const root = new Group();
    const child = new Group();
    const grandchild = new Object3D();
    root.add(child);
    child.add(grandchild);

    expect(() => root.add(root)).toThrow('Cannot add an object as a child of itself');
    expect(() => grandchild.add(root)).toThrow('Cannot add an object as a child of its own descendant');
    expect(root.parent).toBeNull();
    expect(root.children).toEqual([child]);
  });

  it('composes local matrices into world matrices down the hierarchy', () => {
    const root = new Group();
    root.position.set(1, 0, 0);
    const child = new Group();
    child.position.set(0, 2, 0);
    const leaf = new Mesh(new Geometry(null, createBoxGeometryData(1)), new BasicMaterial());
    leaf.position.set(0, 0, 3);
    root.add(child);
    child.add(leaf);

    root.updateWorldMatrix();
    expect(leaf.matrix.elements[12]).toBeCloseTo(0);
    expect(leaf.matrix.elements[14]).toBeCloseTo(3);
    expect(leaf.worldMatrix.elements[12]).toBeCloseTo(1);
    expect(leaf.worldMatrix.elements[13]).toBeCloseTo(2);
    expect(leaf.worldMatrix.elements[14]).toBeCloseTo(3);

    // Rotating the root 90° around Y carries the leaf's local +Z offset onto +X.
    root.rotation.y = Math.PI / 2;
    root.updateWorldMatrix();
    expect(leaf.worldMatrix.elements[12]).toBeCloseTo(4, 5);
    expect(leaf.worldMatrix.elements[13]).toBeCloseTo(2, 5);
    expect(leaf.worldMatrix.elements[14]).toBeCloseTo(0, 5);
  });

  it('accepts meshes as parents and traverses depth-first', () => {
    const root = new Group();
    const planet = new Mesh(new Geometry(null, createBoxGeometryData(1)), new BasicMaterial());
    planet.position.set(2, 0, 0);
    const moon = new Mesh(new Geometry(null, createBoxGeometryData(1)), new BasicMaterial());
    moon.position.set(0, 1, 0);
    const sibling = new Object3D();
    root.add(planet);
    planet.add(moon);
    root.add(sibling);

    root.updateWorldMatrix();
    expect(moon.worldMatrix.elements[12]).toBeCloseTo(2);
    expect(moon.worldMatrix.elements[13]).toBeCloseTo(1);

    const visited: Object3D[] = [];
    root.traverse((object) => visited.push(object));
    expect(visited).toEqual([root, planet, moon, sibling]);
  });

  it('lets Scene hold groups as children while still routing lights', () => {
    const scene = new Scene();
    const group = new Group();
    const mesh = new Mesh(new Geometry(null, createBoxGeometryData(1)), new BasicMaterial());
    group.add(mesh);
    expect(scene.add(group)).toBe(group);
    expect(scene.children).toEqual([group]);
    expect(group.parent).toBe(scene);

    expect(scene.remove(group)).toBe(true);
    expect(scene.children).toEqual([]);
    expect(group.parent).toBeNull();
    expect(scene.remove(group)).toBe(false);

    mesh.parent = null;
    scene.updateWorldMatrix();
    expect(scene.worldMatrix.elements[0]).toBe(1);
  });
});

describe('Bounding volumes and geometry bounds', () => {
  it('computes and caches local geometry bounding spheres', () => {
    const geometry = new Geometry(null, createBoxGeometryData(2));
    const sphere = geometry.computeBoundingSphere();
    expect(geometry.boundingSphere).toBe(sphere);
    expect(geometry.computeBoundingSphere()).toBe(sphere);
    expect(sphere.center.x).toBeCloseTo(0);
    expect(sphere.center.y).toBeCloseTo(0);
    expect(sphere.center.z).toBeCloseTo(0);
    expect(sphere.radius).toBeCloseTo(Math.sqrt(3), 5);

    const plane = new Geometry(null, createPlaneGeometryData(6, 4));
    const planeSphere = plane.computeBoundingSphere();
    expect(planeSphere.radius).toBeCloseTo(Math.hypot(3, 2), 5);

    const empty = new Geometry(null, { vertices: new Float32Array(0), indices: new Uint16Array(0) });
    expect(empty.computeBoundingSphere().radius).toBe(0);
  });

  it('transforms bounding spheres by matrix translation, rotation and largest axis scale', () => {
    const sphere = new BoundingSphere();
    sphere.center.set(1, 0, 0);
    sphere.radius = 1;

    const matrix = new Mat4().compose(new Vec3(2, 3, 4), new Vec3(0, Math.PI / 2, 0), new Vec3(2, 1, 1));
    sphere.applyMatrix4(matrix);
    expect(sphere.center.x).toBeCloseTo(2, 5);
    expect(sphere.center.y).toBeCloseTo(3, 5);
    expect(sphere.center.z).toBeCloseTo(2, 5);
    expect(sphere.radius).toBeCloseTo(2, 5);

    const copy = new BoundingSphere().copy(new BoundingSphere());
    const source = new BoundingSphere();
    source.center.set(1, 2, 3);
    source.radius = 4;
    copy.copy(source);
    expect(copy.center.x).toBe(1);
    expect(copy.center.y).toBe(2);
    expect(copy.center.z).toBe(3);
    expect(copy.radius).toBe(4);
  });

  it('computes world bounding spheres for meshes from geometry and worldMatrix', () => {
    const mesh = new Mesh(new Geometry(null, createBoxGeometryData(2)), new BasicMaterial());
    expect(mesh.frustumCulled).toBe(true);
    mesh.position.set(5, 0, 0);
    mesh.scale.set(2, 2, 2);
    mesh.updateWorldMatrix();

    const world = new BoundingSphere();
    expect(mesh.getWorldBoundingSphere(world)).toBe(true);
    expect(world.center.x).toBeCloseTo(5);
    expect(world.radius).toBeCloseTo(2 * Math.sqrt(3), 5);

    const parent = new Group();
    parent.position.set(0, 10, 0);
    parent.add(mesh);
    parent.updateWorldMatrix();
    expect(mesh.getWorldBoundingSphere(world)).toBe(true);
    expect(world.center.y).toBeCloseTo(10);
  });

  it('computes and caches local geometry bounding boxes', () => {
    const geometry = new Geometry(null, createBoxGeometryData(2));
    const box = geometry.computeBoundingBox();
    expect(geometry.boundingBox).toBe(box);
    expect(geometry.computeBoundingBox()).toBe(box);
    expect(box.min.x).toBeCloseTo(-1);
    expect(box.min.y).toBeCloseTo(-1);
    expect(box.min.z).toBeCloseTo(-1);
    expect(box.max.x).toBeCloseTo(1);
    expect(box.max.y).toBeCloseTo(1);
    expect(box.max.z).toBeCloseTo(1);

    const plane = new Geometry(null, createPlaneGeometryData(6, 4));
    const planeBox = plane.computeBoundingBox();
    expect(planeBox.min.x).toBeCloseTo(-3, 5);
    expect(planeBox.max.x).toBeCloseTo(3, 5);
    expect(planeBox.min.z).toBeCloseTo(-2, 5);
    expect(planeBox.max.z).toBeCloseTo(2, 5);
    expect(planeBox.min.y).toBeCloseTo(0, 5);
    expect(planeBox.max.y).toBeCloseTo(0, 5);

    const empty = new Geometry(null, { vertices: new Float32Array(0), indices: new Uint16Array(0) });
    expect(empty.computeBoundingBox().isEmpty()).toBe(true);
  });

  it('computes world bounding boxes for meshes from geometry and worldMatrix', () => {
    const mesh = new Mesh(new Geometry(null, createBoxGeometryData(2)), new BasicMaterial());
    mesh.position.set(5, 1, 0);
    mesh.scale.set(2, 1, 0.5);
    mesh.rotation.set(0, Math.PI / 2, 0);
    mesh.updateWorldMatrix();

    const world = new BoundingBox();
    expect(mesh.getWorldBoundingBox(world)).toBe(true);
    // Local [-1, 1]³ scaled to (4, 2, 1), then 90° yaw swaps the X and Z extents.
    expect(world.min.x).toBeCloseTo(4.5, 5);
    expect(world.max.x).toBeCloseTo(5.5, 5);
    expect(world.min.y).toBeCloseTo(0, 5);
    expect(world.max.y).toBeCloseTo(2, 5);
    expect(world.min.z).toBeCloseTo(-2, 5);
    expect(world.max.z).toBeCloseTo(2, 5);

    const parent = new Group();
    parent.position.set(0, 10, 0);
    parent.add(mesh);
    parent.updateWorldMatrix();
    expect(mesh.getWorldBoundingBox(world)).toBe(true);
    expect(world.min.y).toBeCloseTo(10, 5);
    expect(world.max.y).toBeCloseTo(12, 5);

    const empty = new Mesh(
      new Geometry(null, { vertices: new Float32Array(0), indices: new Uint16Array(0) }),
      new BasicMaterial(),
    );
    empty.updateWorldMatrix();
    expect(empty.getWorldBoundingBox(world)).toBe(false);
  });

  it('computes instanced bounding spheres over active instances and invalidates on change', () => {
    const geometry = new Geometry(null, createBoxGeometryData(2));
    const instanced = new InstancedMesh(null, geometry, new BasicMaterial(), 3);
    const world = new BoundingSphere();

    expect(instanced.getWorldBoundingSphere(world)).toBe(false);

    instanced.setTransformAt(0, [0, 0, 0]);
    instanced.setTransformAt(1, [10, 0, 0]);
    instanced.setTransformAt(2, [-10, 0, 0]);
    expect(instanced.computeBoundingSphere()).toBe(instanced);
    expect(instanced.getWorldBoundingSphere(world)).toBe(true);
    expect(world.center.x).toBeCloseTo(0, 5);
    expect(world.center.y).toBeCloseTo(0, 5);
    expect(world.radius).toBeCloseTo(10 + Math.sqrt(3), 5);

    // Changing an instance invalidates the cache until recomputed.
    instanced.setTransformAt(2, [0, 20, 0], [0, 0, 0], [2, 2, 2]);
    expect(instanced.getWorldBoundingSphere(world)).toBe(false);
    instanced.computeBoundingSphere();
    expect(instanced.getWorldBoundingSphere(world)).toBe(true);
    expect(world.center.x).toBeCloseTo(5, 5);
    expect(world.center.y).toBeCloseTo(10, 5);
    expect(world.radius).toBeCloseTo(Math.hypot(5, 10) + 2 * Math.sqrt(3), 5);

    instanced.setCount(1);
    expect(instanced.getWorldBoundingSphere(world)).toBe(false);
    instanced.computeBoundingSphere();
    expect(instanced.getWorldBoundingSphere(world)).toBe(true);
    expect(world.center.x).toBeCloseTo(0, 5);
    expect(world.center.y).toBeCloseTo(0, 5);
    expect(world.radius).toBeCloseTo(Math.sqrt(3), 5);

    instanced.setCount(0);
    instanced.computeBoundingSphere();
    expect(instanced.getWorldBoundingSphere(world)).toBe(true);
    expect(world.radius).toBe(0);
  });

  it('offsets instanced bounding spheres by the transformed local geometry center', () => {
    const data = createBoxGeometryData(2);
    const vertices = new Float32Array(data.vertices);
    for (let i = 0; i < vertices.length; i += 11) vertices[i] += 4;
    const geometry = new Geometry(null, { vertices, indices: data.indices });
    const instanced = new InstancedMesh(null, geometry, new BasicMaterial(), 2);
    instanced.setTransformAt(0, [0, 0, 0]);
    instanced.setTransformAt(1, [10, 0, 0]);
    instanced.computeBoundingSphere();
    const world = new BoundingSphere();
    expect(instanced.getWorldBoundingSphere(world)).toBe(true);
    expect(world.center.x).toBeCloseTo(9, 5);
    expect(world.radius).toBeCloseTo(5 + Math.sqrt(3), 5);

    instanced.setTransformAt(1, [10, 0, 0], [0, 0, 0], [2, 2, 2]);
    instanced.computeBoundingSphere();
    instanced.getWorldBoundingSphere(world);
    expect(world.center.x).toBeCloseTo((4 + 18) / 2, 5);
    expect(world.radius).toBeCloseTo(7 + 2 * Math.sqrt(3), 5);
  });
});

describe('BoundingBox', () => {
  function boxOf(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): BoundingBox {
    const box = new BoundingBox();
    box.min.set(minX, minY, minZ);
    box.max.set(maxX, maxY, maxZ);
    return box;
  }

  it('starts empty and supports setFromVertices, expandByPoint, union, copy and clone', () => {
    const box = new BoundingBox();
    expect(box.isEmpty()).toBe(true);
    box.expandByPoint(new Vec3(1, 2, 3));
    expect(box.isEmpty()).toBe(false);
    expect([box.min.x, box.min.y, box.min.z]).toEqual([1, 2, 3]);
    expect([box.max.x, box.max.y, box.max.z]).toEqual([1, 2, 3]);
    box.expandByPoint(new Vec3(-1, 4, 0));
    expect([box.min.x, box.min.y, box.min.z]).toEqual([-1, 2, 0]);
    expect([box.max.x, box.max.y, box.max.z]).toEqual([1, 4, 3]);

    const other = new BoundingBox();
    other.expandByPoint(new Vec3(5, 0, 0));
    box.union(other);
    expect([box.min.x, box.min.y, box.min.z]).toEqual([-1, 0, 0]);
    expect([box.max.x, box.max.y, box.max.z]).toEqual([5, 4, 3]);

    // Union with an empty box keeps the box unchanged; an empty box adopts the other.
    box.union(new BoundingBox());
    expect([box.min.x, box.min.y, box.min.z]).toEqual([-1, 0, 0]);
    const adopted = new BoundingBox().union(box);
    expect(adopted.min.x).toBe(-1);
    expect(adopted.max.x).toBe(5);

    const clone = box.clone();
    expect(clone).not.toBe(box);
    expect(clone.min).not.toBe(box.min);
    expect([clone.min.x, clone.max.y, clone.max.z]).toEqual([-1, 4, 3]);
    const copy = new BoundingBox().copy(box);
    expect([copy.min.y, copy.max.z]).toEqual([0, 3]);

    // Interleaved vertices with the default 11-float stride (position first).
    const vertices = new Float32Array(22);
    vertices.set([-2, 5, 1], 0);
    vertices.set([3, -1, 4], 11);
    const fitted = new BoundingBox().setFromVertices(vertices);
    expect([fitted.min.x, fitted.min.y, fitted.min.z]).toEqual([-2, -1, 1]);
    expect([fitted.max.x, fitted.max.y, fitted.max.z]).toEqual([3, 5, 4]);
    expect(new BoundingBox().setFromVertices(new Float32Array(0)).isEmpty()).toBe(true);

    box.makeEmpty();
    expect(box.isEmpty()).toBe(true);
  });

  it('transforms by affine matrices with translation, rotation and non-uniform scale', () => {
    const box = boxOf(-1, -1, -1, 1, 1, 1);
    const matrix = new Mat4().compose(new Vec3(2, 3, 4), new Vec3(0, Math.PI / 2, 0), new Vec3(2, 1, 0.5));
    box.applyMatrix4(matrix);
    expect(box.min.x).toBeCloseTo(1.5, 5);
    expect(box.max.x).toBeCloseTo(2.5, 5);
    expect(box.min.y).toBeCloseTo(2, 5);
    expect(box.max.y).toBeCloseTo(4, 5);
    expect(box.min.z).toBeCloseTo(2, 5);
    expect(box.max.z).toBeCloseTo(6, 5);

    // A 45° roll grows the axis-aligned extents to √2.
    const rolled = boxOf(-1, -1, 0, 1, 1, 0);
    rolled.applyMatrix4(new Mat4().compose(new Vec3(), new Vec3(0, 0, Math.PI / 4), new Vec3(1, 1, 1)));
    expect(rolled.max.x).toBeCloseTo(Math.SQRT2, 5);
    expect(rolled.max.y).toBeCloseTo(Math.SQRT2, 5);
    expect(rolled.min.x).toBeCloseTo(-Math.SQRT2, 5);

    const empty = new BoundingBox();
    empty.applyMatrix4(matrix);
    expect(empty.isEmpty()).toBe(true);
  });

  it('reports center/size, point containment, sphere and box overlaps', () => {
    const box = boxOf(0, 0, 0, 2, 2, 2);
    const center = box.getCenter(new Vec3());
    const size = box.getSize(new Vec3());
    expect([center.x, center.y, center.z]).toEqual([1, 1, 1]);
    expect([size.x, size.y, size.z]).toEqual([2, 2, 2]);
    const empty = new BoundingBox();
    const zero = new Vec3(9, 9, 9);
    expect(empty.getCenter(zero)).toBe(zero);
    expect([zero.x, zero.y, zero.z]).toEqual([0, 0, 0]);
    expect(empty.getSize(zero)).toBe(zero);

    expect(box.containsPoint(new Vec3(1, 1, 1))).toBe(true);
    expect(box.containsPoint(new Vec3(0, 2, 1))).toBe(true);
    expect(box.containsPoint(new Vec3(2.01, 1, 1))).toBe(false);
    expect(empty.containsPoint(new Vec3(0, 0, 0))).toBe(false);

    expect(box.intersectsSphere(new Vec3(1, 1, 1), 0.01)).toBe(true);
    expect(box.intersectsSphere(new Vec3(3, 1, 1), 0.9)).toBe(false);
    expect(box.intersectsSphere(new Vec3(3, 1, 1), 1.1)).toBe(true);
    expect(box.intersectsSphere(new Vec3(3, 3, 3), 1.8)).toBe(true);
    expect(box.intersectsSphere(new Vec3(3, 3, 3), 1.7)).toBe(false);
    expect(empty.intersectsSphere(new Vec3(0, 0, 0), 10)).toBe(false);

    expect(box.intersectsBox(boxOf(1, 1, 1, 3, 3, 3))).toBe(true);
    expect(box.intersectsBox(boxOf(2, 0, 0, 3, 2, 2))).toBe(true); // touching face
    expect(box.intersectsBox(boxOf(2.01, 0, 0, 3, 2, 2))).toBe(false);
    expect(box.intersectsBox(boxOf(-1, -1, -1, -0.01, 1, 1))).toBe(false);
    expect(box.intersectsBox(new BoundingBox())).toBe(false);
    expect(empty.intersectsBox(box)).toBe(false);
  });

  it('intersects rays with slab tests, including origins inside, misses and parallel axes', () => {
    const box = boxOf(-1, -1, -1, 1, 1, 1);
    expect(box.intersectRay(new Vec3(0, 0, 5), new Vec3(0, 0, -1))).toBeCloseTo(4, 5);
    expect(box.intersectRay(new Vec3(-3, 0, 0), new Vec3(1, 0, 0))).toBeCloseTo(2, 5);

    const diagonal = new Vec3(1, 1, 1).normalize();
    const t = box.intersectRay(new Vec3(-3, -3, -3), diagonal)!;
    expect(t).toBeCloseTo(2 * Math.sqrt(3), 5);

    // Origin inside the box returns 0.
    expect(box.intersectRay(new Vec3(0.2, 0.1, -0.3), new Vec3(0, 0, -1))).toBe(0);

    // Misses and rays pointing away from a box behind the origin.
    expect(box.intersectRay(new Vec3(2, 0, 5), new Vec3(0, 0, -1))).toBeNull();
    expect(box.intersectRay(new Vec3(0, 0, 5), new Vec3(0, 0, 1))).toBeNull();

    // Parallel to the X axis: misses when outside the Z slab, hits when inside it.
    expect(box.intersectRay(new Vec3(-5, 0, 5), new Vec3(1, 0, 0))).toBeNull();
    expect(box.intersectRay(new Vec3(-5, 0, 0), new Vec3(1, 0, 0))).toBeCloseTo(4, 5);
    expect(new BoundingBox().intersectRay(new Vec3(0, 0, 0), new Vec3(0, 0, -1))).toBeNull();
  });
});

describe('Frustum', () => {
  it('extracts planes from a perspective view-projection and tests spheres conservatively', () => {
    const camera = new PerspectiveCamera({
      fov: 60,
      aspect: 1,
      near: 1,
      far: 10,
      position: [0, 0, 5],
      target: [0, 0, 0],
    });
    const frustum = new Frustum().setFromViewProjection(camera.updateViewProjection());

    expect(frustum.intersectsSphere(new Vec3(0, 0, 0), 0.1)).toBe(true);
    expect(frustum.intersectsSphere(new Vec3(0, 0, 3.8), 0.05)).toBe(true);
    expect(frustum.intersectsSphere(new Vec3(0, 0, 4.2), 0.05)).toBe(false); // closer than near=1
    expect(frustum.intersectsSphere(new Vec3(0, 0, 6), 0.5)).toBe(false); // behind the eye
    expect(frustum.intersectsSphere(new Vec3(0, 0, -5.5), 0.2)).toBe(false); // beyond far=10
    expect(frustum.intersectsSphere(new Vec3(0, 0, -5.1), 0.5)).toBe(true); // touches far plane
    expect(frustum.intersectsSphere(new Vec3(50, 0, 0), 0.2)).toBe(false); // far to the side
    expect(frustum.intersectsSphere(new Vec3(0, 50, 0), 0.2)).toBe(false);
  });

  it('tests axis-aligned boxes against perspective and orthographic frustums', () => {
    const makeBox = (minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): BoundingBox => {
      const box = new BoundingBox();
      box.min.set(minX, minY, minZ);
      box.max.set(maxX, maxY, maxZ);
      return box;
    };
    const camera = new PerspectiveCamera({
      fov: 60,
      aspect: 1,
      near: 1,
      far: 10,
      position: [0, 0, 5],
      target: [0, 0, 0],
    });
    const frustum = new Frustum().setFromViewProjection(camera.updateViewProjection());

    expect(frustum.intersectsBox(makeBox(-0.5, -0.5, -0.5, 0.5, 0.5, 0.5))).toBe(true);
    expect(frustum.intersectsBox(makeBox(-0.1, -0.1, 4.2, 0.1, 0.1, 4.5))).toBe(false); // closer than near=1 (between eye and near plane)
    expect(frustum.intersectsBox(makeBox(-0.5, -0.5, 5.5, 0.5, 0.5, 6))).toBe(false); // behind the eye
    expect(frustum.intersectsBox(makeBox(-0.2, -0.2, -6, -0.1, -0.1, -5.2))).toBe(false); // beyond far plane (z = -5)
    expect(frustum.intersectsBox(makeBox(-0.2, -0.2, -5.5, 0.2, 0.2, -4.8))).toBe(true); // spans the far plane (z = -5)
    expect(frustum.intersectsBox(makeBox(50, -1, -1, 51, 1, 1))).toBe(false); // far to the side
    expect(frustum.intersectsBox(new BoundingBox())).toBe(true); // empty boxes stay visible

    // Orthographic volume x ∈ [-2, 2], y ∈ [-1, 1].
    const ortho = new OrthographicCamera({
      left: -2,
      right: 2,
      bottom: -1,
      top: 1,
      near: 1,
      far: 10,
      position: [0, 0, 5],
      target: [0, 0, 0],
    });
    frustum.setFromViewProjection(ortho.updateViewProjection());
    expect(frustum.intersectsBox(makeBox(1.8, -0.5, -0.5, 2.5, 0.5, 0.5))).toBe(true); // overlaps x = 2
    expect(frustum.intersectsBox(makeBox(2.05, -0.5, -0.5, 2.5, 0.5, 0.5))).toBe(false);
    expect(frustum.intersectsBox(makeBox(-0.5, 0.8, -0.5, 0.5, 1.4, 0.5))).toBe(true); // overlaps y = 1
    expect(frustum.intersectsBox(makeBox(-0.5, 1.05, -0.5, 0.5, 1.4, 0.5))).toBe(false);
    expect(frustum.intersectsBox(makeBox(-0.5, -0.5, 4.2, 0.5, 0.5, 4.5))).toBe(false); // closer than near=1
  });

  it('tests spheres against orthographic planes and reuses the instance for another camera', () => {
    const camera = new OrthographicCamera({
      left: -2,
      right: 2,
      bottom: -1,
      top: 1,
      near: 1,
      far: 10,
      position: [0, 0, 5],
      target: [0, 0, 0],
    });
    const frustum = new Frustum().setFromViewProjection(camera.updateViewProjection());

    expect(frustum.intersectsSphere(new Vec3(0, 0, 0), 0.1)).toBe(true);
    expect(frustum.intersectsSphere(new Vec3(2.3, 0, 0), 0.4)).toBe(true); // overlaps x = 2
    expect(frustum.intersectsSphere(new Vec3(2.3, 0, 0), 0.2)).toBe(false);
    expect(frustum.intersectsSphere(new Vec3(0, 1.3, 0), 0.4)).toBe(true);
    expect(frustum.intersectsSphere(new Vec3(0, 1.5, 0), 0.2)).toBe(false);
    expect(frustum.intersectsSphere(new Vec3(0, 0, 4.2), 0.05)).toBe(false); // closer than near=1
    expect(frustum.intersectsSphere(new Vec3(0, 0, 3.9), 0.2)).toBe(true);
    expect(frustum.intersectsSphere(new Vec3(0, 0, -5.2), 0.1)).toBe(false); // beyond far=10
    expect(frustum.intersectsSphere(new Vec3(0, 0, -5.2), 0.3)).toBe(true);

    // Orthographic zoom shrinks the view volume around its center.
    camera.zoom = 2;
    frustum.setFromViewProjection(camera.updateViewProjection());
    expect(frustum.intersectsSphere(new Vec3(1.5, 0, 0), 0.2)).toBe(false);
    expect(frustum.intersectsSphere(new Vec3(1.5, 0, 0), 0.6)).toBe(true);
    expect(frustum.intersectsSphere(new Vec3(0, 0, 0), 0.05)).toBe(true);
  });
});

describe('Transform dirty flags', () => {
  it('skips unchanged objects and recomposes only changed transforms', () => {
    const root = new Group();
    const child = new Group();
    child.position.set(0, 2, 0);
    const leaf = new Mesh(new Geometry(null, createBoxGeometryData(1)), new BasicMaterial());
    leaf.position.set(0, 0, 3);
    const still = new Mesh(new Geometry(null, createBoxGeometryData(1)), new BasicMaterial());
    root.add(child);
    child.add(leaf);
    root.add(still);

    const first = { updated: 0, skipped: 0 };
    root.updateWorldMatrix(null, first);
    expect(first).toEqual({ updated: 4, skipped: 0 });
    expect(leaf.worldMatrix.elements[13]).toBeCloseTo(2, 5);
    expect(leaf.worldMatrix.elements[14]).toBeCloseTo(3, 5);

    // Nothing moved: every object is skipped and keeps its matrices.
    const second = { updated: 0, skipped: 0 };
    root.updateWorldMatrix(null, second);
    expect(second).toEqual({ updated: 0, skipped: 4 });

    // In-place mutation of a middle group refreshes that group and its descendant only.
    child.rotation.y = Math.PI / 2;
    const third = { updated: 0, skipped: 0 };
    root.updateWorldMatrix(null, third);
    expect(third).toEqual({ updated: 2, skipped: 2 });
    expect(leaf.worldMatrix.elements[12]).toBeCloseTo(3, 5);
    expect(leaf.worldMatrix.elements[14]).toBeCloseTo(0, 5);

    // Mutating a static leaf's scale recomposes just that leaf.
    still.scale.set(2, 1, 1);
    const fourth = { updated: 0, skipped: 0 };
    root.updateWorldMatrix(null, fourth);
    expect(fourth).toEqual({ updated: 1, skipped: 3 });
    expect(still.matrix.elements[0]).toBeCloseTo(2, 5);

    // Explicit updateMatrix() recomposes the local matrix and forces the world refresh.
    leaf.rotation.set(0.3, 0.4, 0.5);
    leaf.updateMatrix();
    const expected = new Mat4().compose(leaf.position, leaf.rotation, leaf.scale);
    for (let i = 0; i < 16; i++) expect(leaf.matrix.elements[i]).toBeCloseTo(expected.elements[i], 5);
    const fifth = { updated: 0, skipped: 0 };
    root.updateWorldMatrix(null, fifth);
    expect(fifth).toEqual({ updated: 1, skipped: 3 });
    const forced = { updated: 0, skipped: 0 };
    root.updateWorldMatrix(null, forced);
    expect(forced).toEqual({ updated: 0, skipped: 4 });
  });

  it('recomputes world matrices after reparenting and detaching', () => {
    const parentA = new Group();
    parentA.position.set(5, 0, 0);
    const parentB = new Group();
    parentB.position.set(0, 7, 0);
    const child = new Group();
    const leaf = new Mesh(new Geometry(null, createBoxGeometryData(1)), new BasicMaterial());
    parentA.add(child);
    child.add(leaf);
    parentA.updateWorldMatrix();
    expect(leaf.worldMatrix.elements[12]).toBeCloseTo(5);
    expect(leaf.worldMatrix.elements[13]).toBeCloseTo(0);

    // Reparenting requires a refresh even though no transform input changed.
    parentB.add(child);
    const moved = { updated: 0, skipped: 0 };
    parentB.updateWorldMatrix(null, moved);
    expect(moved.updated).toBe(3);
    expect(leaf.worldMatrix.elements[12]).toBeCloseTo(0);
    expect(leaf.worldMatrix.elements[13]).toBeCloseTo(7);

    // Detaching and updating the new root drops the old parent transform.
    parentB.remove(child);
    const detached = { updated: 0, skipped: 0 };
    child.updateWorldMatrix(null, detached);
    expect(detached).toEqual({ updated: 2, skipped: 0 });
    expect(leaf.worldMatrix.elements[13]).toBeCloseTo(0);
  });

  it('treats an explicit parent world matrix argument as a refresh', () => {
    const parent = new Group();
    parent.position.set(3, 0, 0);
    parent.updateWorldMatrix();
    const child = new Mesh(new Geometry(null, createBoxGeometryData(1)), new BasicMaterial());
    child.position.set(1, 0, 0);

    const first = { updated: 0, skipped: 0 };
    child.updateWorldMatrix(parent.worldMatrix, first);
    expect(first).toEqual({ updated: 1, skipped: 0 });
    expect(child.worldMatrix.elements[12]).toBeCloseTo(4);

    // Mutating the parent world matrix in place and passing it again still refreshes.
    parent.position.set(6, 0, 0);
    parent.updateWorldMatrix();
    const second = { updated: 0, skipped: 0 };
    child.updateWorldMatrix(parent.worldMatrix, second);
    expect(second).toEqual({ updated: 1, skipped: 0 });
    expect(child.worldMatrix.elements[12]).toBeCloseTo(7);
  });
});
