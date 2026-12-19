import { describe, expect, it } from 'vitest';
import { createBoxGeometry } from '../src/core/buffer/primitives/box';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import { BasicMaterial } from '../src/core/material/materials';
import {
  multiplyQuaternions,
  quaternionFromAxisAngle,
  quaternionFromEulerXYZ,
  quaternionToEulerXYZ,
} from '../src/core/math/quaternion';
import { Vec3 } from '../src/core/math/Vec3';
import { PointLight } from '../src/core/scene/Light';
import { Group } from '../src/core/scene/Group';
import { Mesh } from '../src/core/scene/Mesh';
import { Raycaster } from '../src/core/scene/Raycaster';
import { Scene } from '../src/core/scene/Scene';
import {
  TransformGizmo,
  restoreTargetSnapshot,
  snapshotTarget,
  snapshotsEqual,
  supportsGizmoMode,
} from '../src/editor/TransformGizmo';

function makeCamera(): PerspectiveCamera {
  return new PerspectiveCamera({
    fov: 45,
    aspect: 1,
    near: 0.1,
    far: 100,
    position: [0, 6, 10],
    target: [0, 0, 0],
  });
}

function makeMesh(): Mesh {
  const mesh = new Mesh(createBoxGeometry(null, 2), new BasicMaterial());
  mesh.name = 'target';
  return mesh;
}

/** Ray through a world point from the camera position. */
function rayTo(camera: PerspectiveCamera, point: Vec3, raycaster = new Raycaster()): Raycaster {
  return raycaster.set(camera.position, new Vec3(point.x - camera.position.x, point.y - camera.position.y, point.z - camera.position.z));
}

function withGizmo(camera: PerspectiveCamera, target: Mesh | PointLight, mode: 'translate' | 'rotate' | 'scale' = 'translate'): TransformGizmo {
  const gizmo = new TransformGizmo({ device: null });
  gizmo.setMode(mode);
  gizmo.attach(target);
  gizmo.update(camera);
  return gizmo;
}

describe('quaternion helpers', () => {
  it('converts Euler XYZ angles to quaternions and back', () => {
    const euler = [0.3, -0.7, 0.2] as const;
    const q = quaternionFromEulerXYZ(euler[0], euler[1], euler[2]);
    expect(Math.hypot(q[0], q[1], q[2], q[3])).toBeCloseTo(1, 6);
    const out = { x: 0, y: 0, z: 0 };
    quaternionToEulerXYZ(q[0], q[1], q[2], q[3], out);
    expect(out.x).toBeCloseTo(euler[0], 5);
    expect(out.y).toBeCloseTo(euler[1], 5);
    expect(out.z).toBeCloseTo(euler[2], 5);
  });

  it('multiplies quaternions and builds axis-angle rotations', () => {
    const identity = quaternionFromAxisAngle(1, 0, 0, 0);
    expect(identity[0]).toBeCloseTo(0);
    expect(identity[3]).toBeCloseTo(1);

    const qx = quaternionFromEulerXYZ(Math.PI / 2, 0, 0);
    const qz = quaternionFromEulerXYZ(0, 0, Math.PI / 2);
    const combined = multiplyQuaternions(qz, qx);
    const out = { x: 0, y: 0, z: 0 };
    quaternionToEulerXYZ(combined[0], combined[1], combined[2], combined[3], out);
    expect(out.x).toBeCloseTo(Math.PI / 2, 5);
    expect(out.z).toBeCloseTo(Math.PI / 2, 5);

    const yaw = quaternionFromAxisAngle(0, 1, 0, Math.PI / 2);
    quaternionToEulerXYZ(yaw[0], yaw[1], yaw[2], yaw[3], out);
    expect(out.y).toBeCloseTo(Math.PI / 2, 5);
  });
});

describe('TransformGizmo', () => {
  it('snapshots and restores targets; lights only support translate', () => {
    const mesh = makeMesh();
    mesh.position.set(1, 2, 3);
    mesh.rotation.set(0.1, 0.2, 0.3);
    mesh.scale.set(2, 3, 4);
    const snapshot = snapshotTarget(mesh);
    mesh.position.set(9, 9, 9);
    restoreTargetSnapshot(mesh, snapshot);
    expect(mesh.position.x).toBe(1);
    expect(mesh.rotation.y).toBeCloseTo(0.2);
    expect(mesh.scale.z).toBe(4);
    expect(snapshotsEqual(snapshot, snapshotTarget(mesh))).toBe(true);

    const light = new PointLight({ position: [1, 2, 3] });
    const lightSnapshot = snapshotTarget(light);
    expect(lightSnapshot.rotation).toEqual([0, 0, 0]);
    expect(supportsGizmoMode(light, 'translate')).toBe(true);
    expect(supportsGizmoMode(light, 'rotate')).toBe(false);
    expect(supportsGizmoMode(mesh, 'scale')).toBe(true);
  });

  it('scales its world size with camera distance', () => {
    const camera = makeCamera();
    const gizmo = withGizmo(camera, makeMesh());
    const nearSize = gizmo.worldSize;
    camera.position.set(0, 12, 20);
    camera.target.set(0, 0, 0);
    gizmo.update(camera);
    expect(gizmo.worldSize).toBeCloseTo(nearSize * 2, 3);
  });

  it('hit-tests translate and scale axes and the center handle', () => {
    const camera = makeCamera();
    const mesh = makeMesh();
    const gizmo = withGizmo(camera, mesh, 'translate');
    const center = gizmo.worldCenterPoint;
    const size = gizmo.worldSize;
    gizmo.update(camera);

    const xPoint = new Vec3(center.x + size * 0.6, center.y, center.z);
    const xRay = rayTo(camera, xPoint);
    expect(gizmo.hitTest(xRay, camera)).toEqual({ kind: 'axis', axis: 'x' });
    expect(gizmo.hoveredHandle).toEqual({ kind: 'axis', axis: 'x' });

    const yPoint = new Vec3(center.x, center.y + size * 0.6, center.z);
    expect(gizmo.hitTest(rayTo(camera, yPoint), camera)).toEqual({ kind: 'axis', axis: 'y' });

    const zPoint = new Vec3(center.x, center.y, center.z + size * 0.6);
    const zRay = new Raycaster().set(new Vec3(5, 6, 10), new Vec3(zPoint.x - 5, zPoint.y - 6, zPoint.z - 10));
    expect(gizmo.hitTest(zRay, camera)).toEqual({ kind: 'axis', axis: 'z' });

    const centerRay = rayTo(camera, new Vec3(center.x, center.y, center.z));
    expect(gizmo.hitTest(centerRay, camera)).toEqual({ kind: 'center' });

    const missRay = new Raycaster().set(new Vec3(50, 50, 50), new Vec3(0, 0, -1));
    expect(gizmo.hitTest(missRay, camera)).toBeNull();
    expect(gizmo.hoveredHandle).toBeNull();

    gizmo.setMode('scale');
    gizmo.update(camera);
    expect(gizmo.hitTest(rayTo(camera, xPoint), camera)).toEqual({ kind: 'axis', axis: 'x' });
    expect(gizmo.hitTest(centerRay, camera)).toEqual({ kind: 'center' });
  });

  it('translates along a world axis and on the camera plane', () => {
    const camera = makeCamera();
    const mesh = makeMesh();
    const gizmo = withGizmo(camera, mesh, 'translate');
    const center = gizmo.worldCenterPoint.clone();
    const size = gizmo.worldSize;
    gizmo.update(camera);

    const events: string[] = [];
    const records: Array<{ before: [number, number, number]; after: [number, number, number] }> = [];
    const tracked = new TransformGizmo({
      device: null,
      onChange: () => events.push('change'),
      onDragStart: (_target, before) => records.push({ before: before.position, after: before.position }),
      onDragEnd: (_target, before, after, changed) => {
        records.push({ before: before.position, after: after.position });
        events.push(`end:${changed}`);
      },
    });
    tracked.attach(mesh);
    tracked.update(camera);

    const startRay = rayTo(camera, new Vec3(size * 0.6, 0, 0));
    expect(tracked.beginDrag(startRay, camera, 0, 0)).toBe(true);
    expect(tracked.dragging).toBe(true);
    tracked.dragUpdate(rayTo(camera, new Vec3(size * 0.6 + 2, 0, 0)), camera, 0, 0);
    expect(mesh.position.x).toBeCloseTo(2, 5);
    expect(mesh.position.y).toBeCloseTo(0, 5);
    expect(tracked.endDrag(camera)).toBe(true);
    expect(tracked.dragging).toBe(false);
    expect(events).toEqual(['change', 'end:true']);
    expect(records[records.length - 1].after[0]).toBeCloseTo(2, 5);

    // Center drag moves in the plane facing the camera.
    mesh.position.set(0, 0, 0);
    tracked.attach(mesh);
    tracked.update(camera);
    const centerRay = rayTo(camera, new Vec3(0, 0, 0));
    expect(tracked.beginDrag(centerRay, camera, 0, 0)).toBe(true);
    const dragTarget = new Vec3(2, 0, 0);
    tracked.dragUpdate(rayTo(camera, dragTarget), camera, 0, 0);
    expect(mesh.position.x).toBeCloseTo(2, 4);
    expect(mesh.position.y).toBeCloseTo(0, 4);
    expect(mesh.position.z).toBeCloseTo(0, 4);
    expect(tracked.endDrag(camera)).toBe(true);
    void center;
  });

  it('reports an unchanged drag when the pointer ray does not move', () => {
    const camera = makeCamera();
    const mesh = makeMesh();
    let changedResult = true;
    const gizmo = new TransformGizmo({
      device: null,
      onDragEnd: (_target, _before, _after, changed) => {
        changedResult = changed;
      },
    });
    gizmo.attach(mesh);
    gizmo.update(camera);
    const ray = rayTo(camera, new Vec3(gizmo.worldSize * 0.6, 0, 0));
    expect(gizmo.beginDrag(ray, camera, 0, 0)).toBe(true);
    gizmo.dragUpdate(ray, camera, 0, 0);
    expect(gizmo.endDrag(camera)).toBe(false);
    expect(changedResult).toBe(false);
  });

  it('rotates around a local axis ring using quaternion-composed Euler angles', () => {
    const camera = makeCamera();
    const mesh = makeMesh();
    const gizmo = withGizmo(camera, mesh, 'rotate');
    const size = gizmo.worldSize;
    const center = gizmo.worldCenterPoint.clone();
    const ringPoint = (angle: number) => new Vec3(center.x + 0.9 * size * Math.cos(angle), center.y, center.z + 0.9 * size * Math.sin(angle));
    gizmo.update(camera);

    // Y ring lies in the XZ plane around the origin.
    expect(gizmo.hitTest(rayTo(camera, ringPoint(0)), camera)).toEqual({ kind: 'axis', axis: 'y' });
    expect(gizmo.beginDrag(rayTo(camera, ringPoint(0)), camera, 0, 0)).toBe(true);
    // Rotate +90 deg around +Y: (r, 0, 0) -> (0, 0, -r).
    const current = new Vec3(center.x, center.y, center.z - 0.9 * size);
    gizmo.dragUpdate(rayTo(camera, current), camera, 0, 0);
    expect(mesh.rotation.y).toBeCloseTo(Math.PI / 2, 4);
    expect(mesh.rotation.x).toBeCloseTo(0, 4);
    expect(mesh.rotation.z).toBeCloseTo(0, 4);
    expect(gizmo.endDrag(camera)).toBe(true);
  });

  it('scales along a local axis and uniformly from the center', () => {
    const camera = makeCamera();
    const mesh = makeMesh();
    const gizmo = withGizmo(camera, mesh, 'scale');
    const size = gizmo.worldSize;
    const center = gizmo.worldCenterPoint.clone();
    gizmo.update(camera);

    const startPoint = new Vec3(center.x + size * 0.8, center.y, center.z);
    expect(gizmo.beginDrag(rayTo(camera, startPoint), camera, 0, 0)).toBe(true);
    const moved = new Vec3(center.x + size * 0.8 + size * 0.85, center.y, center.z);
    gizmo.dragUpdate(rayTo(camera, moved), camera, 0, 0);
    expect(mesh.scale.x).toBeCloseTo(2, 3);
    expect(mesh.scale.y).toBeCloseTo(1, 5);
    expect(mesh.scale.z).toBeCloseTo(1, 5);
    expect(gizmo.endDrag(camera)).toBe(true);

    // Uniform scale from the center uses vertical pointer movement.
    mesh.scale.set(1, 1, 1);
    gizmo.update(camera);
    const centerRay = rayTo(camera, new Vec3(center.x, center.y, center.z));
    expect(gizmo.beginDrag(centerRay, camera, 0, 0.1)).toBe(true);
    gizmo.dragUpdate(centerRay, camera, 0, 0.6);
    expect(mesh.scale.x).toBeCloseTo(2.5, 4);
    expect(mesh.scale.y).toBeCloseTo(2.5, 4);
    expect(mesh.scale.z).toBeCloseTo(2.5, 4);
    expect(gizmo.endDrag(camera)).toBe(true);

    // Scale never collapses below the minimum clamp.
    mesh.scale.set(1, 1, 1);
    gizmo.update(camera);
    expect(gizmo.beginDrag(centerRay, camera, 0, 0)).toBe(true);
    gizmo.dragUpdate(centerRay, camera, 0, -5);
    expect(mesh.scale.x).toBeGreaterThanOrEqual(0.01);
    gizmo.endDrag(camera);
  });

  it('translates parented objects in local space', () => {
    const camera = makeCamera();
    const scene = new Scene();
    const parent = new Group();
    parent.position.set(10, 0, 0);
    const child = makeMesh();
    child.name = 'child';
    parent.add(child);
    scene.add(parent);

    const gizmo = withGizmo(camera, child, 'translate');
    gizmo.update(camera);
    // Child sits at world x=10; gizmo updates its world center there.
    expect(gizmo.worldCenterPoint.x).toBeCloseTo(10, 5);
    expect(gizmo.position.x).toBeCloseTo(10, 5);

    const start = new Vec3(10 + gizmo.worldSize * 0.6, 0, 0);
    expect(gizmo.beginDrag(rayTo(camera, start), camera, 0, 0)).toBe(true);
    const moved = new Vec3(10 + gizmo.worldSize * 0.6 + 2, 0, 0);
    gizmo.dragUpdate(rayTo(camera, moved), camera, 0, 0);
    expect(child.position.x).toBeCloseTo(2, 4);
    gizmo.endDrag(camera);
    expect(parent.position.x).toBe(10);
  });

  it('drags point lights by position and hides unsupported modes', () => {
    const camera = makeCamera();
    const light = new PointLight({ position: [0, 0, 0] });
    const gizmo = withGizmo(camera, light, 'translate');
    gizmo.update(camera);
    const startPoint = new Vec3(gizmo.worldSize * 0.6, 0, 0);
    expect(gizmo.beginDrag(rayTo(camera, startPoint), camera, 0, 0)).toBe(true);
    gizmo.dragUpdate(rayTo(camera, new Vec3(gizmo.worldSize * 0.6 + 3, 0, 0)), camera, 0, 0);
    expect(light.position.x).toBeCloseTo(3, 4);
    expect(gizmo.endDrag(camera)).toBe(true);

    gizmo.setMode('rotate');
    gizmo.update(camera);
    expect(gizmo.visible).toBe(false);
    expect(gizmo.hitTest(rayTo(camera, startPoint), camera)).toBeNull();
    expect(gizmo.beginDrag(rayTo(camera, startPoint), camera, 0, 0)).toBe(false);

    gizmo.setMode('translate');
    gizmo.attach(null);
    gizmo.update(camera);
    expect(gizmo.visible).toBe(false);
  });

  it('highlights hovered handles and releases geometry on destroy', () => {
    const camera = makeCamera();
    const mesh = makeMesh();
    const scene = new Scene();
    scene.add(mesh);
    const gizmo = withGizmo(camera, mesh, 'translate');
    scene.add(gizmo);
    gizmo.update(camera);

    const xMaterial = (gizmo.children[0].children[0] as Mesh).material;
    expect(xMaterial.color[0]).toBeCloseTo(1, 3);
    gizmo.hitTest(rayTo(camera, new Vec3(gizmo.worldSize * 0.6, 0, 0)), camera);
    expect(xMaterial.color[0]).toBeCloseTo(1, 3);
    expect(xMaterial.color[1]).toBeGreaterThan(0.7);

    gizmo.clearHover();
    expect(gizmo.hoveredHandle).toBeNull();

    gizmo.destroy();
    expect(gizmo.parent).toBeNull();
    expect(gizmo.target).toBeNull();
    expect(scene.children).not.toContain(gizmo);
  });
});
