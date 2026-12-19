import type { Geometry } from '../buffer/Geometry';
import type { Camera } from '../camera/Camera';
import { OrthographicCamera } from '../camera/OrthographicCamera';
import { Mat4 } from '../math/Mat4';
import { OBB } from '../math/OBB';
import { Vec3 } from '../math/Vec3';
import { InstancedMesh } from './InstancedMesh';
import { Mesh } from './Mesh';
import type { Object3D } from './Object3D';

const FLOATS_PER_INSTANCE = 36;

/** A single ray hit returned by `Raycaster.intersectObject()` / `intersectObjects()`. */
export interface RaycastHit {
  /** The picked mesh. */
  object: Mesh;
  /** Zero-based triangle index within the geometry's index buffer. */
  faceIndex: number;
  /** Picked instance index for `InstancedMesh` hits; absent for regular meshes. */
  instanceId?: number;
  /** Distance from the ray origin along the normalized ray direction. */
  distance: number;
  /** World-space intersection point. */
  point: Vec3;
}

function unproject(matrix: Mat4, x: number, y: number, z: number, target: Vec3): Vec3 {
  const e = matrix.elements;
  const w = e[3] * x + e[7] * y + e[11] * z + e[15];
  const invW = w !== 0 ? 1 / w : 1;
  return target.set(
    (e[0] * x + e[4] * y + e[8] * z + e[12]) * invW,
    (e[1] * x + e[5] * y + e[9] * z + e[13]) * invW,
    (e[2] * x + e[6] * y + e[10] * z + e[14]) * invW,
  );
}

/**
 * CPU ray caster for picking `Mesh` and `InstancedMesh` objects. Works with
 * perspective and orthographic cameras, arbitrary nested transforms, hidden
 * subtrees (`visible = false`) and per-instance matrices.
 *
 * Hits are computed against CPU-side geometry (`Geometry.vertices/indices`)
 * and, for instancing, `InstancedMesh.instanceData`; instance matrices written
 * by a compute shader on the GPU are not reflected until they are also written
 * back to `instanceData`.
 */
export class Raycaster {
  readonly origin = new Vec3();
  /** Normalized world-space ray direction. */
  readonly direction = new Vec3(0, 0, -1);
  /** Minimum hit distance; closer intersections are ignored. */
  near = 0;
  /** Maximum hit distance; farther intersections are ignored. */
  far = Infinity;

  private readonly inverseViewProjection = new Mat4();
  private readonly nearPoint = new Vec3();
  private readonly farPoint = new Vec3();
  private readonly scratchMatrix = new Mat4();
  private readonly scratchInverse = new Mat4();
  private readonly scratchOBB = new OBB();
  private readonly localOrigin = new Vec3();
  private readonly localDirection = new Vec3();
  private hitT = 0;
  private hitFace = -1;

  /** Sets an arbitrary world-space ray; `direction` is normalized. */
  set(origin: Vec3, direction: Vec3): this {
    this.origin.copy(origin);
    this.direction.copy(direction);
    if (this.direction.lengthSq() > 0) this.direction.normalize();
    return this;
  }

  /**
   * Builds a world-space ray through normalized device coordinates
   * `(ndcX, ndcY)` (each in [-1, 1], +Y up, matching pointer input). Rays from
   * a perspective camera start at the camera position; rays from an
   * orthographic camera start on the near plane and stay parallel.
   */
  setFromCamera(camera: Camera, ndcX: number, ndcY: number): this {
    this.inverseViewProjection.copy(camera.updateViewProjection()).invert();
    unproject(this.inverseViewProjection, ndcX, ndcY, 0, this.nearPoint);
    unproject(this.inverseViewProjection, ndcX, ndcY, 1, this.farPoint);
    if (camera instanceof OrthographicCamera) {
      this.origin.copy(this.nearPoint);
    } else {
      this.origin.copy(camera.position);
    }
    this.direction.copy(this.farPoint).sub(this.origin);
    if (this.direction.lengthSq() > 0) this.direction.normalize();
    return this;
  }

  /**
   * Casts the ray against `object` (and, when `recursive` is true, all its
   * descendants). Returns world-space triangle hits sorted nearest first.
   */
  intersectObject(object: Object3D, recursive = true): RaycastHit[] {
    return this.intersectObjects([object], recursive);
  }

  /**
   * Casts the ray against several root objects. Hidden objects (`visible =
   * false` on the object or an ancestor) are skipped together with their
   * subtrees. Returns triangle hits sorted nearest first.
   */
  intersectObjects(objects: readonly Object3D[], recursive = true): RaycastHit[] {
    this.refreshWorldMatrices(objects);
    const hits: RaycastHit[] = [];
    const visit = (object: Object3D): void => {
      if (!object.visible) return;
      if (object instanceof Mesh) this.testMesh(object, hits);
      if (recursive) {
        for (const child of object.children) visit(child);
      }
    };
    for (const object of objects) visit(object);
    hits.sort((a, b) => a.distance - b.distance);
    return hits;
  }

  private refreshWorldMatrices(objects: readonly Object3D[]): void {
    const refreshed = new Set<Object3D>();
    for (const object of objects) {
      let root: Object3D = object;
      while (root.parent) root = root.parent;
      if (refreshed.has(root)) continue;
      refreshed.add(root);
      root.updateWorldMatrix(null);
    }
  }

  private testMesh(mesh: Mesh, hits: RaycastHit[]): void {
    const geometry = mesh.geometry;
    const localBox = geometry.computeBoundingBox();
    if (localBox.isEmpty()) return;

    if (mesh instanceof InstancedMesh) {
      const count = mesh.count;
      if (count === 0) return;
      const data = mesh.instanceData;
      const elements = this.scratchMatrix.elements;
      for (let i = 0; i < count; i++) {
        // Instance model matrices are stored in world space.
        const base = i * FLOATS_PER_INSTANCE;
        for (let k = 0; k < 16; k++) elements[k] = data[base + k];
        this.scratchOBB.setFromBoundingBox(localBox).applyMatrix4(this.scratchMatrix);
        if (this.scratchOBB.intersectRay(this.origin, this.direction) === null) continue;
        this.scratchInverse.copy(this.scratchMatrix).invert();
        this.transformRayToLocal();
        if (!this.testGeometry(geometry)) continue;
        this.pushHit(hits, mesh, i);
      }
      return;
    }

    this.scratchOBB.setFromBoundingBox(localBox).applyMatrix4(mesh.worldMatrix);
    if (this.scratchOBB.intersectRay(this.origin, this.direction) === null) return;
    this.scratchInverse.copy(mesh.worldMatrix).invert();
    this.transformRayToLocal();
    if (!this.testGeometry(geometry)) return;
    this.pushHit(hits, mesh);
  }

  /** Transforms the world ray into local space using `scratchInverse` (an affine inverse). */
  private transformRayToLocal(): void {
    const e = this.scratchInverse.elements;
    const ox = this.origin.x, oy = this.origin.y, oz = this.origin.z;
    const dx = this.direction.x, dy = this.direction.y, dz = this.direction.z;
    this.localOrigin.set(
      e[0] * ox + e[4] * oy + e[8] * oz + e[12],
      e[1] * ox + e[5] * oy + e[9] * oz + e[13],
      e[2] * ox + e[6] * oy + e[10] * oz + e[14],
    );
    this.localDirection.set(
      e[0] * dx + e[4] * dy + e[8] * dz,
      e[1] * dx + e[5] * dy + e[9] * dz,
      e[2] * dx + e[6] * dy + e[10] * dz,
    );
  }

  /**
   * Tests the local-space ray against the geometry's triangle BVH
   * (`Geometry.computeBVH()`, two-sided). Because the affine inverse transforms
   * the ray direction without renormalizing, the resulting `t` equals world
   * distance. Stores the nearest hit in `hitT` / `hitFace` and returns true
   * when found.
   */
  private testGeometry(geometry: Geometry): boolean {
    const hit = geometry.computeBVH().intersectRay(this.localOrigin, this.localDirection, this.near, this.far);
    if (!hit) return false;
    this.hitT = hit.distance;
    this.hitFace = hit.faceIndex;
    return true;
  }

  private pushHit(hits: RaycastHit[], mesh: Mesh, instanceId?: number): void {
    const t = this.hitT;
    const hit: RaycastHit = {
      object: mesh,
      faceIndex: this.hitFace,
      distance: t,
      point: new Vec3(
        this.origin.x + this.direction.x * t,
        this.origin.y + this.direction.y * t,
        this.origin.z + this.direction.z * t,
      ),
    };
    if (instanceId !== undefined) hit.instanceId = instanceId;
    hits.push(hit);
  }
}
