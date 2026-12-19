import { Geometry, type GeometryData } from '../core/buffer/Geometry';
import { createSphereGeometryData } from '../core/buffer/primitives/sphere';
import type { Camera } from '../core/camera/Camera';
import { BasicMaterial } from '../core/material/materials';
import { Mat4 } from '../core/math/Mat4';
import {
  multiplyQuaternions,
  quaternionFromAxisAngle,
  quaternionFromEulerXYZ,
  quaternionToEulerXYZ,
} from '../core/math/quaternion';
import { Vec3 } from '../core/math/Vec3';
import { Group } from '../core/scene/Group';
import { PointLight, SpotLight } from '../core/scene/Light';
import { Mesh } from '../core/scene/Mesh';
import { Object3D } from '../core/scene/Object3D';
import type { Raycaster } from '../core/scene/Raycaster';

export type TransformGizmoMode = 'translate' | 'rotate' | 'scale';
export type TransformGizmoAxis = 'x' | 'y' | 'z';
export type TransformGizmoHandle =
  | { kind: 'axis'; axis: TransformGizmoAxis }
  | { kind: 'center' };

/** Objects the gizmo can manipulate: transformable scene nodes and positioned lights. */
export type GizmoTarget = Object3D | PointLight | SpotLight;

/** Plain numeric copy of a target's local transform, used for undo/redo records. */
export interface TransformSnapshot {
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
}

export interface TransformGizmoOptions {
  device: GPUDevice | null;
  /** Gizmo world length as a fraction of the visible world height at the target. Defaults to 0.16. */
  screenScale?: number;
  /** Called after every drag update. */
  onChange?: (target: GizmoTarget) => void;
  /** Called once when a handle drag starts, with the target's transform before the drag. */
  onDragStart?: (target: GizmoTarget, before: TransformSnapshot) => void;
  /** Called once when a drag ends; `changed` is false when the transform did not move. */
  onDragEnd?: (
    target: GizmoTarget,
    before: TransformSnapshot,
    after: TransformSnapshot,
    changed: boolean,
  ) => void;
}

export function isTransformableTarget(value: unknown): value is GizmoTarget {
  return value instanceof Object3D || value instanceof PointLight || value instanceof SpotLight;
}

export function supportsGizmoMode(target: GizmoTarget, mode: TransformGizmoMode): boolean {
  return mode === 'translate' || target instanceof Object3D;
}

export function snapshotTarget(target: GizmoTarget): TransformSnapshot {
  if (target instanceof Object3D) {
    return {
      position: [target.position.x, target.position.y, target.position.z],
      rotation: [target.rotation.x, target.rotation.y, target.rotation.z],
      scale: [target.scale.x, target.scale.y, target.scale.z],
    };
  }
  return {
    position: [target.position.x, target.position.y, target.position.z],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
  };
}

export function restoreTargetSnapshot(target: GizmoTarget, snapshot: TransformSnapshot): void {
  target.position.set(snapshot.position[0], snapshot.position[1], snapshot.position[2]);
  if (target instanceof Object3D) {
    target.rotation.set(snapshot.rotation[0], snapshot.rotation[1], snapshot.rotation[2]);
    target.scale.set(snapshot.scale[0], snapshot.scale[1], snapshot.scale[2]);
  }
}

export function snapshotsEqual(a: TransformSnapshot, b: TransformSnapshot): boolean {
  const epsilon = 1e-9;
  for (const key of ['position', 'rotation', 'scale'] as const) {
    for (let i = 0; i < 3; i++) {
      if (Math.abs(a[key][i] - b[key][i]) > epsilon) return false;
    }
  }
  return true;
}

const STRIDE = 11;
const AXIS_COLORS: Record<TransformGizmoAxis, number> = {
  x: 0xff4d5a,
  y: 0x6bdc6b,
  z: 0x4d9dff,
};
const HIGHLIGHT_COLOR = 0xffe066;
const CENTER_COLOR = 0xf2f4f8;

function pushBox(
  vertices: number[],
  indices: number[],
  min: readonly [number, number, number],
  max: readonly [number, number, number],
): void {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const faces: ReadonlyArray<{ normal: readonly [number, number, number]; corners: ReadonlyArray<readonly [number, number, number]> }> = [
    { normal: [0, 0, 1], corners: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]] },
    { normal: [0, 0, -1], corners: [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]] },
    { normal: [1, 0, 0], corners: [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]] },
    { normal: [-1, 0, 0], corners: [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]] },
    { normal: [0, 1, 0], corners: [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]] },
    { normal: [0, -1, 0], corners: [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]] },
  ];
  for (const face of faces) {
    const base = vertices.length / STRIDE;
    for (const corner of face.corners) {
      vertices.push(corner[0], corner[1], corner[2], face.normal[0], face.normal[1], face.normal[2], 1, 1, 1, 0, 0);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

function pushCone(
  vertices: number[],
  indices: number[],
  baseY: number,
  tipY: number,
  radius: number,
  segments = 18,
): void {
  const height = tipY - baseY;
  for (let i = 0; i < segments; i++) {
    const angle = (i / segments) * Math.PI * 2;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const normalLength = Math.hypot(height, radius);
    const nx = (height / normalLength) * cos;
    const ny = radius / normalLength;
    const nz = (height / normalLength) * sin;
    const base = vertices.length / STRIDE;
    vertices.push(
      radius * cos, baseY, radius * sin, nx, ny, nz, 1, 1, 1, 0, 0,
      0, tipY, 0, nx, ny, nz, 1, 1, 1, 0, 0,
    );
    indices.push(base, base + 1, base + 2);
  }
}

function pushTorus(
  vertices: number[],
  indices: number[],
  majorRadius: number,
  tubeRadius: number,
  majorSegments = 64,
  minorSegments = 8,
): void {
  // Torus around the +Y axis (lies in the XZ plane).
  for (let ui = 0; ui < majorSegments; ui++) {
    const u = (ui / majorSegments) * Math.PI * 2;
    const cu = Math.cos(u);
    const su = Math.sin(u);
    for (let vi = 0; vi < minorSegments; vi++) {
      const v = (vi / minorSegments) * Math.PI * 2;
      const cv = Math.cos(v);
      const sv = Math.sin(v);
      const r = majorRadius + tubeRadius * cv;
      vertices.push(r * cu, tubeRadius * sv, r * su, cu * cv, sv, su * cv, 1, 1, 1, 0, 0);
    }
  }
  for (let ui = 0; ui < majorSegments; ui++) {
    const nextU = (ui + 1) % majorSegments;
    for (let vi = 0; vi < minorSegments; vi++) {
      const nextV = (vi + 1) % minorSegments;
      const a = ui * minorSegments + vi;
      const b = nextU * minorSegments + vi;
      const c = nextU * minorSegments + nextV;
      const d = ui * minorSegments + nextV;
      indices.push(a, b, c, a, c, d);
    }
  }
}

function toGeometryData(vertices: number[], indices: number[]): GeometryData {
  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) };
}

function createArrowGeometryData(): GeometryData {
  const vertices: number[] = [];
  const indices: number[] = [];
  pushBox(vertices, indices, [-0.022, 0.12, -0.022], [0.022, 0.76, 0.022]);
  pushCone(vertices, indices, 0.72, 1.0, 0.085);
  return toGeometryData(vertices, indices);
}

function createScaleHandleGeometryData(): GeometryData {
  const vertices: number[] = [];
  const indices: number[] = [];
  pushBox(vertices, indices, [-0.02, 0.12, -0.02], [0.02, 0.88, 0.02]);
  pushBox(vertices, indices, [-0.075, 0.88, -0.075], [0.075, 1.03, 0.075]);
  return toGeometryData(vertices, indices);
}

function createRingGeometryData(): GeometryData {
  const vertices: number[] = [];
  const indices: number[] = [];
  pushTorus(vertices, indices, 0.9, 0.022, 64, 8);
  return toGeometryData(vertices, indices);
}

function createCenterBoxGeometryData(): GeometryData {
  const vertices: number[] = [];
  const indices: number[] = [];
  pushBox(vertices, indices, [-0.085, -0.085, -0.085], [0.085, 0.085, 0.085]);
  return toGeometryData(vertices, indices);
}

function orientAxisMesh(mesh: Mesh, axis: TransformGizmoAxis): void {
  // Geometry is authored along +Y; rotate it onto +X or +Z.
  if (axis === 'x') mesh.rotation.z = -Math.PI / 2;
  else if (axis === 'z') mesh.rotation.x = Math.PI / 2;
}

function configureGizmoMesh(mesh: Mesh, name: string): Mesh {
  mesh.name = name;
  mesh.castShadow = false;
  mesh.frustumCulled = false;
  return mesh;
}

function axisParamForRay(origin: Vec3, direction: Vec3, point: Vec3, axis: Vec3): number | null {
  const b = direction.x * axis.x + direction.y * axis.y + direction.z * axis.z;
  const denom = 1 - b * b;
  if (denom < 1e-6) return null;
  const wx = origin.x - point.x;
  const wy = origin.y - point.y;
  const wz = origin.z - point.z;
  const wa = wx * axis.x + wy * axis.y + wz * axis.z;
  const wd = wx * direction.x + wy * direction.y + wz * direction.z;
  return (wa - b * wd) / denom;
}

function intersectRayPlane(
  origin: Vec3,
  direction: Vec3,
  planePoint: Vec3,
  planeNormal: Vec3,
): Vec3 | null {
  const denom = direction.x * planeNormal.x + direction.y * planeNormal.y + direction.z * planeNormal.z;
  if (Math.abs(denom) < 1e-6) return null;
  const t =
    ((planePoint.x - origin.x) * planeNormal.x +
      (planePoint.y - origin.y) * planeNormal.y +
      (planePoint.z - origin.z) * planeNormal.z) /
    denom;
  if (t <= 0) return null;
  return new Vec3(origin.x + direction.x * t, origin.y + direction.y * t, origin.z + direction.z * t);
}

function raySphereHit(origin: Vec3, direction: Vec3, center: Vec3, radius: number): number | null {
  const ox = origin.x - center.x;
  const oy = origin.y - center.y;
  const oz = origin.z - center.z;
  const b = ox * direction.x + oy * direction.y + oz * direction.z;
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return null;
  const sqrt = Math.sqrt(disc);
  const near = -b - sqrt;
  if (near >= 0) return near;
  const far = -b + sqrt;
  return far >= 0 ? far : null;
}

interface DragState {
  handle: TransformGizmoHandle;
  target: GizmoTarget;
  mode: TransformGizmoMode;
  before: TransformSnapshot;
  originWorld: Vec3;
  axisWorld: Vec3;
  startAxisParam: number;
  startVector: Vec3;
  startPlanePoint: Vec3;
  planeNormal: Vec3;
  startNdcY: number;
}

const LOCAL_AXES: Record<TransformGizmoAxis, readonly [number, number, number]> = {
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
};

/**
 * Screen-constant transform gizmo with translate (world-axis arrows + center
 * drag on the camera plane), rotate (local-axis rings, quaternion-composed
 * Euler updates) and scale (local-axis handles + center uniform scale) modes.
 *
 * The gizmo is a `Group` of unlit meshes drawn on top (`depthCompare: 'always'`)
 * and ignored by serialization when passed in `ignore`. Hit testing and drag
 * math are analytic against the ray, so they work identically on WebGPU and
 * the WebGL 2 fallback and do not depend on the gizmo mesh triangles.
 */
export class TransformGizmo extends Group {
  mode: TransformGizmoMode = 'translate';
  target: GizmoTarget | null = null;
  hoveredHandle: TransformGizmoHandle | null = null;

  private readonly screenScale: number;
  private readonly onChange?: (target: GizmoTarget) => void;
  private readonly onDragStart?: (target: GizmoTarget, before: TransformSnapshot) => void;
  private readonly onDragEnd?: (
    target: GizmoTarget,
    before: TransformSnapshot,
    after: TransformSnapshot,
    changed: boolean,
  ) => void;

  private readonly translateGroup = new Group();
  private readonly rotateGroup = new Group();
  private readonly scaleGroup = new Group();
  private readonly geometries = new Set<Geometry>();
  private readonly axisMaterials: Record<TransformGizmoAxis, BasicMaterial>;
  private readonly centerMaterial: BasicMaterial;

  private readonly worldCenter = new Vec3();
  private readonly worldRotation = new Vec3();
  private readonly axisDirs: Record<TransformGizmoAxis, Vec3> = {
    x: new Vec3(1, 0, 0),
    y: new Vec3(0, 1, 0),
    z: new Vec3(0, 0, 1),
  };
  private gizmoSize = 1;
  private drag: DragState | null = null;

  private readonly scratchWorld = new Mat4();
  private readonly scratchInverse = new Mat4();
  private readonly scratchRotation = new Mat4();
  private readonly scratchPosition = new Vec3();
  private readonly scratchEuler = new Vec3();
  private readonly scratchScale = new Vec3();
  private readonly scratchZero = new Vec3();
  private readonly scratchOne = new Vec3(1, 1, 1);

  constructor(options: TransformGizmoOptions) {
    super();
    const device = options.device;
    this.screenScale = options.screenScale ?? 0.16;
    this.onChange = options.onChange;
    this.onDragStart = options.onDragStart;
    this.onDragEnd = options.onDragEnd;
    this.name = '__transform_gizmo';
    this.visible = false;

    const material = (color: number): BasicMaterial =>
      new BasicMaterial({
        color,
        transparent: true,
        opacity: 1,
        depthWrite: false,
        depthCompare: 'always',
        cullMode: 'none',
        fog: false,
      });
    this.axisMaterials = {
      x: material(AXIS_COLORS.x),
      y: material(AXIS_COLORS.y),
      z: material(AXIS_COLORS.z),
    };
    this.centerMaterial = material(CENTER_COLOR);

    const geometry = (data: GeometryData, label: string): Geometry => {
      const created = new Geometry(device, { ...data, label });
      this.geometries.add(created);
      return created;
    };
    const arrowGeometry = geometry(createArrowGeometryData(), 'gizmo-arrow');
    const scaleGeometry = geometry(createScaleHandleGeometryData(), 'gizmo-scale');
    const ringGeometry = geometry(createRingGeometryData(), 'gizmo-ring');
    const centerSphere = geometry(createSphereGeometryData(0.11, 16, 8), 'gizmo-center-sphere');
    const centerBox = geometry(createCenterBoxGeometryData(), 'gizmo-center-box');

    const axes: TransformGizmoAxis[] = ['x', 'y', 'z'];
    for (const axis of axes) {
      const translateMesh = configureGizmoMesh(new Mesh(arrowGeometry, this.axisMaterials[axis]), `gizmo:translate:${axis}`);
      orientAxisMesh(translateMesh, axis);
      this.translateGroup.add(translateMesh);

      const rotateMesh = configureGizmoMesh(new Mesh(ringGeometry, this.axisMaterials[axis]), `gizmo:rotate:${axis}`);
      orientAxisMesh(rotateMesh, axis);
      this.rotateGroup.add(rotateMesh);

      const scaleMesh = configureGizmoMesh(new Mesh(scaleGeometry, this.axisMaterials[axis]), `gizmo:scale:${axis}`);
      orientAxisMesh(scaleMesh, axis);
      this.scaleGroup.add(scaleMesh);
    }
    const translateCenter = configureGizmoMesh(
      new Mesh(centerSphere, this.centerMaterial),
      'gizmo:translate:center',
    );
    this.translateGroup.add(translateCenter);
    const scaleCenter = configureGizmoMesh(new Mesh(centerBox, this.centerMaterial), 'gizmo:scale:center');
    this.scaleGroup.add(scaleCenter);

    this.rotateGroup.visible = false;
    this.scaleGroup.visible = false;
    this.add(this.translateGroup);
    this.add(this.rotateGroup);
    this.add(this.scaleGroup);
  }

  /** True while a handle drag is in progress. */
  get dragging(): boolean {
    return this.drag !== null;
  }

  /** Gizmo world length from the last `update()`; also the unit for hit thresholds. */
  get worldSize(): number {
    return this.gizmoSize;
  }

  /** World-space center of the gizmo from the last `update()`. */
  get worldCenterPoint(): Vec3 {
    return this.worldCenter;
  }

  attach(target: GizmoTarget | null): void {
    this.target = target;
    this.hoveredHandle = null;
    if (!target) {
      this.drag = null;
      this.visible = false;
    } else {
      this.visible = supportsGizmoMode(target, this.mode);
    }
    this.applyHighlight();
  }

  setMode(mode: TransformGizmoMode): void {
    this.mode = mode;
    this.hoveredHandle = null;
    this.translateGroup.visible = mode === 'translate';
    this.rotateGroup.visible = mode === 'rotate';
    this.scaleGroup.visible = mode === 'scale';
    this.visible = this.target !== null && supportsGizmoMode(this.target, mode);
    this.applyHighlight();
  }

  clearHover(): void {
    if (this.drag) return;
    if (this.hoveredHandle) {
      this.hoveredHandle = null;
      this.applyHighlight();
    }
  }

  /** Refreshes gizmo placement, orientation and screen-constant size for `camera`. */
  update(camera: Camera): void {
    const target = this.target;
    if (!target) {
      this.visible = false;
      return;
    }
    if (target instanceof Object3D) {
      let root: Object3D = target;
      while (root.parent) root = root.parent;
      root.updateWorldMatrix(null);
      this.scratchWorld.copy(target.worldMatrix).decompose(
        this.scratchPosition,
        this.scratchEuler,
        this.scratchScale,
      );
      this.worldCenter.copy(this.scratchPosition);
      this.worldRotation.copy(this.scratchEuler);
    } else {
      this.worldCenter.copy(target.position);
      this.worldRotation.set(0, 0, 0);
    }
    if (!supportsGizmoMode(target, this.mode)) {
      this.visible = false;
      return;
    }
    this.visible = true;
    const distance = camera.position.distanceTo(this.worldCenter);
    const visibleHeight = camera.getWorldHeight(Math.max(distance, camera.near));
    this.gizmoSize = Math.max(visibleHeight * this.screenScale, 1e-4);
    this.position.copy(this.worldCenter);
    if (this.mode === 'translate') {
      this.rotation.set(0, 0, 0);
      this.axisDirs.x.set(1, 0, 0);
      this.axisDirs.y.set(0, 1, 0);
      this.axisDirs.z.set(0, 0, 1);
    } else {
      this.rotation.copy(this.worldRotation);
      this.scratchRotation.compose(this.scratchZero, this.worldRotation, this.scratchOne);
      const e = this.scratchRotation.elements;
      this.axisDirs.x.set(e[0], e[1], e[2]);
      this.axisDirs.y.set(e[4], e[5], e[6]);
      this.axisDirs.z.set(e[8], e[9], e[10]);
    }
    this.scale.set(this.gizmoSize, this.gizmoSize, this.gizmoSize);
    this.applyHighlight();
  }

  /** Analytic hover test; returns the handle under the ray and updates hover highlighting. */
  hitTest(raycaster: Raycaster, camera: Camera): TransformGizmoHandle | null {
    this.update(camera);
    if (!this.visible || !this.target) {
      this.hoveredHandle = null;
      this.applyHighlight();
      return null;
    }
    const handle = this.detectHandle(raycaster.origin, raycaster.direction);
    this.hoveredHandle = handle;
    this.applyHighlight();
    return handle;
  }

  /** Starts dragging the handle under the ray. Returns false when no handle is hit. */
  beginDrag(raycaster: Raycaster, camera: Camera, ndcX: number, ndcY: number): boolean {
    void ndcX;
    if (this.drag) return false;
    const handle = this.hitTest(raycaster, camera);
    if (!handle || !this.target) return false;
    const target = this.target;
    const before = snapshotTarget(target);
    const drag: DragState = {
      handle,
      target,
      mode: this.mode,
      before,
      originWorld: this.worldCenter.clone(),
      axisWorld: new Vec3(),
      startAxisParam: 0,
      startVector: new Vec3(),
      startPlanePoint: new Vec3(),
      planeNormal: new Vec3(camera.position.x - this.worldCenter.x, camera.position.y - this.worldCenter.y, camera.position.z - this.worldCenter.z).normalize(),
      startNdcY: ndcY,
    };
    if (handle.kind === 'axis') {
      drag.axisWorld.copy(this.axisDirs[handle.axis]);
      if (this.mode === 'rotate') {
        const point = intersectRayPlane(raycaster.origin, raycaster.direction, drag.originWorld, drag.axisWorld);
        if (!point) return false;
        drag.startVector.copy(point).sub(drag.originWorld).normalize();
      } else {
        const param = axisParamForRay(raycaster.origin, raycaster.direction, drag.originWorld, drag.axisWorld);
        if (param === null) return false;
        drag.startAxisParam = param;
      }
    } else if (this.mode === 'translate') {
      const point = intersectRayPlane(raycaster.origin, raycaster.direction, drag.originWorld, drag.planeNormal);
      if (!point) return false;
      drag.startPlanePoint.copy(point);
    }
    this.drag = drag;
    this.onDragStart?.(target, before);
    return true;
  }

  /** Applies the current pointer ray to the active drag. */
  dragUpdate(raycaster: Raycaster, camera: Camera, ndcX: number, ndcY: number): void {
    void camera;
    void ndcX;
    const drag = this.drag;
    if (!drag) return;
    const { target, before, handle, mode } = drag;
    const origin = raycaster.origin;
    const direction = raycaster.direction;

    if (handle.kind === 'center') {
      if (mode === 'translate') {
        const point = intersectRayPlane(origin, direction, drag.originWorld, drag.planeNormal);
        if (!point) return;
        const delta = point.sub(drag.startPlanePoint);
        const local = this.worldDeltaToLocal(target, delta);
        target.position.set(before.position[0] + local.x, before.position[1] + local.y, before.position[2] + local.z);
      } else if (mode === 'scale' && target instanceof Object3D) {
        const factor = Math.max(0.01, 1 + (ndcY - drag.startNdcY) * 3);
        target.scale.set(before.scale[0] * factor, before.scale[1] * factor, before.scale[2] * factor);
      }
    } else if (mode === 'rotate' && target instanceof Object3D) {
      const point = intersectRayPlane(origin, direction, drag.originWorld, drag.axisWorld);
      if (!point) return;
      const current = point.sub(drag.originWorld).normalize();
      const cross = new Vec3().crossVectors(drag.startVector, current);
      const sin = cross.dot(drag.axisWorld);
      const cos = drag.startVector.dot(current);
      const angle = Math.atan2(sin, cos);
      const localAxis = LOCAL_AXES[handle.axis];
      const q0 = quaternionFromEulerXYZ(before.rotation[0], before.rotation[1], before.rotation[2]);
      const qDelta = quaternionFromAxisAngle(localAxis[0], localAxis[1], localAxis[2], angle);
      const q1 = multiplyQuaternions(q0, qDelta);
      const euler = { x: 0, y: 0, z: 0 };
      quaternionToEulerXYZ(q1[0], q1[1], q1[2], q1[3], euler);
      target.rotation.set(euler.x, euler.y, euler.z);
    } else if (handle.kind === 'axis') {
      const param = axisParamForRay(origin, direction, drag.originWorld, drag.axisWorld);
      if (param === null) return;
      const delta = param - drag.startAxisParam;
      if (mode === 'translate') {
        const worldDelta = drag.axisWorld.clone().multiplyScalar(delta);
        const local = this.worldDeltaToLocal(target, worldDelta);
        target.position.set(before.position[0] + local.x, before.position[1] + local.y, before.position[2] + local.z);
      } else if (mode === 'scale' && target instanceof Object3D) {
        const factor = 1 + delta / (this.gizmoSize * 0.85);
        const scale = [
          before.scale[0],
          before.scale[1],
          before.scale[2],
        ];
        const index = handle.axis === 'x' ? 0 : handle.axis === 'y' ? 1 : 2;
        scale[index] = Math.max(0.01, before.scale[index] * Math.max(0.01, factor));
        target.scale.set(scale[0], scale[1], scale[2]);
      }
    }
    this.onChange?.(target);
  }

  /** Ends the active drag and reports the before/after snapshots. Returns true when the transform changed. */
  endDrag(camera?: Camera): boolean {
    const drag = this.drag;
    if (!drag) return false;
    this.drag = null;
    const after = snapshotTarget(drag.target);
    const changed = !snapshotsEqual(drag.before, after);
    if (camera) this.update(camera);
    this.applyHighlight();
    this.onDragEnd?.(drag.target, drag.before, after, changed);
    return changed;
  }

  /** Releases the gizmo geometry buffers. */
  destroy(): void {
    if (this.parent) this.parent.remove(this);
    for (const geometry of this.geometries) geometry.destroy();
    this.geometries.clear();
    this.target = null;
    this.drag = null;
  }

  private detectHandle(origin: Vec3, direction: Vec3): TransformGizmoHandle | null {
    const size = this.gizmoSize;
    let best: { handle: TransformGizmoHandle; rayT: number } | null = null;
    if (this.mode === 'rotate') {
      const ringRadius = size * 0.9;
      const band = size * 0.11;
      for (const axis of ['x', 'y', 'z'] as const) {
        const normal = this.axisDirs[axis];
        const point = intersectRayPlane(origin, direction, this.worldCenter, normal);
        if (!point) continue;
        const radial = point.distanceTo(this.worldCenter);
        if (Math.abs(radial - ringRadius) > band) continue;
        const rayT = point.distanceTo(origin);
        if (!best || rayT < best.rayT) best = { handle: { kind: 'axis', axis }, rayT };
      }
      return best?.handle ?? null;
    }
    for (const axis of ['x', 'y', 'z'] as const) {
      const axisDir = this.axisDirs[axis];
      const threshold = size * 0.13;
      const s0 = size * 0.12;
      const s1 = size * 1.04;
      const param = axisParamForRay(origin, direction, this.worldCenter, axisDir);
      if (param === null) continue;
      const s = Math.min(s1, Math.max(s0, param));
      const px = this.worldCenter.x + axisDir.x * s;
      const py = this.worldCenter.y + axisDir.y * s;
      const pz = this.worldCenter.z + axisDir.z * s;
      const rayT = (px - origin.x) * direction.x + (py - origin.y) * direction.y + (pz - origin.z) * direction.z;
      if (rayT <= 0) continue;
      const cx = origin.x + direction.x * rayT;
      const cy = origin.y + direction.y * rayT;
      const cz = origin.z + direction.z * rayT;
      const distance = Math.hypot(px - cx, py - cy, pz - cz);
      if (distance > threshold) continue;
      if (!best || rayT < best.rayT) best = { handle: { kind: 'axis', axis }, rayT };
    }
    const centerT = raySphereHit(origin, direction, this.worldCenter, size * 0.12);
    if (centerT !== null && (!best || centerT < best.rayT)) {
      best = { handle: { kind: 'center' }, rayT: centerT };
    }
    return best?.handle ?? null;
  }

  private worldDeltaToLocal(target: GizmoTarget, worldDelta: Vec3): Vec3 {
    if (!(target instanceof Object3D) || !target.parent) return worldDelta.clone();
    let root: Object3D = target.parent;
    while (root.parent) root = root.parent;
    root.updateWorldMatrix(null);
    this.scratchInverse.copy(target.parent.worldMatrix).invert();
    const e = this.scratchInverse.elements;
    return new Vec3(
      e[0] * worldDelta.x + e[4] * worldDelta.y + e[8] * worldDelta.z,
      e[1] * worldDelta.x + e[5] * worldDelta.y + e[9] * worldDelta.z,
      e[2] * worldDelta.x + e[6] * worldDelta.y + e[10] * worldDelta.z,
    );
  }

  private applyHighlight(): void {
    const active = this.drag?.handle ?? this.hoveredHandle;
    for (const axis of ['x', 'y', 'z'] as const) {
      const highlighted = active !== null && active.kind === 'axis' && active.axis === axis;
      this.axisMaterials[axis].setColor(highlighted ? HIGHLIGHT_COLOR : AXIS_COLORS[axis]);
    }
    this.centerMaterial.setColor(active !== null && active.kind === 'center' ? HIGHLIGHT_COLOR : CENTER_COLOR);
  }
}
