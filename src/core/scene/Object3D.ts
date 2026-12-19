import { Mat4 } from '../math/Mat4';
import { Vec3 } from '../math/Vec3';

/** Counters filled by `Object3D.updateWorldMatrix()` when a stats object is passed. */
export interface TransformStats {
  /** Objects whose local and/or world matrix was recomputed by this update. */
  updated: number;
  /** Objects whose matrices were already up to date and left untouched. */
  skipped: number;
}

export class Object3D {
  /** Optional debugging / picking label, empty by default. */
  name = '';
  readonly position = new Vec3();
  /** Euler angles in radians, applied in X → Y → Z order. */
  readonly rotation = new Vec3();
  readonly scale = new Vec3(1, 1, 1);
  /** Local transform matrix; refreshed by `updateMatrix()` / `updateWorldMatrix()`. */
  readonly matrix = new Mat4();
  /** World transform (parent world matrix × local matrix); refreshed by `updateWorldMatrix()`. */
  readonly worldMatrix = new Mat4();

  parent: Object3D | null = null;
  readonly children: Object3D[] = [];
  /**
   * When false, this object and its whole subtree are skipped by rendering,
   * shadow casting, frustum statistics and ray casting. Defaults to true.
   */
  visible = true;

  // Inputs used for the last `matrix.compose()`. Compared against position /
  // rotation / scale on each update so in-place Vec3 mutations stay detected.
  private readonly syncedPosition = new Vec3();
  private readonly syncedRotation = new Vec3();
  private readonly syncedScale = new Vec3(1, 1, 1);
  private lastParentWorldMatrix: Mat4 | null = null;
  private worldDirty = true;

  /** Attaches `child`, detaching it from any previous parent. Rejects cycles. */
  add<T extends Object3D>(child: T): T {
    if (child === (this as Object3D)) {
      throw new Error('[wgsl-engine] Cannot add an object as a child of itself.');
    }
    for (let ancestor: Object3D | null = this; ancestor; ancestor = ancestor.parent) {
      if (ancestor === child) {
        throw new Error('[wgsl-engine] Cannot add an object as a child of its own descendant.');
      }
    }
    if (child.parent) child.parent.remove(child);
    child.parent = this;
    child.worldDirty = true;
    this.children.push(child);
    return child;
  }

  /** Detaches `child` from this object; returns true when it was a child. */
  remove(child: Object3D): boolean {
    const index = this.children.indexOf(child);
    if (index === -1) return false;
    this.children.splice(index, 1);
    child.parent = null;
    child.worldDirty = true;
    child.lastParentWorldMatrix = null;
    return true;
  }

  /** Recomposes the local matrix from position/rotation/scale and marks the world matrix dirty. */
  updateMatrix(): this {
    this.syncedPosition.copy(this.position);
    this.syncedRotation.copy(this.rotation);
    this.syncedScale.copy(this.scale);
    this.matrix.compose(this.position, this.rotation, this.scale);
    this.worldDirty = true;
    return this;
  }

  /**
   * Refreshes this object's local matrix, its world matrix
   * (`parentWorldMatrix × matrix`, or `matrix` for a root) and recursively all
   * descendants' world matrices. Omit `parentWorldMatrix` for root objects.
   *
   * Matrices are only recomputed when position/rotation/scale changed, the
   * object was reparented, or an ancestor's world matrix changed this pass;
   * unchanged objects are skipped without recomposing or multiplying matrices.
   * Pass `stats` to count updated and skipped objects.
   */
  updateWorldMatrix(parentWorldMatrix: Mat4 | null = null, stats?: TransformStats): this {
    this.updateWorldMatrixRecursive(parentWorldMatrix, parentWorldMatrix !== null, stats);
    return this;
  }

  /** Visits this object and all descendants in depth-first pre-order. */
  traverse(callback: (object: Object3D) => void): void {
    callback(this);
    for (const child of this.children) child.traverse(callback);
  }

  private updateWorldMatrixRecursive(
    parentWorldMatrix: Mat4 | null,
    parentChanged: boolean,
    stats: TransformStats | undefined,
  ): void {
    const localChanged = this.syncLocalMatrix();
    const reparented = parentWorldMatrix !== this.lastParentWorldMatrix;
    const worldChanged = parentChanged || reparented || localChanged || this.worldDirty;
    if (worldChanged) {
      if (parentWorldMatrix) {
        this.worldMatrix.multiplyMatrices(parentWorldMatrix, this.matrix);
      } else {
        this.worldMatrix.copy(this.matrix);
      }
      this.worldDirty = false;
      if (stats) stats.updated++;
    } else if (stats) {
      stats.skipped++;
    }
    this.lastParentWorldMatrix = parentWorldMatrix;
    for (const child of this.children) {
      child.updateWorldMatrixRecursive(this.worldMatrix, worldChanged, stats);
    }
  }

  /** Recomposes `matrix` when position/rotation/scale changed; returns true when it did. */
  private syncLocalMatrix(): boolean {
    const p = this.position;
    const r = this.rotation;
    const s = this.scale;
    const sp = this.syncedPosition;
    const sr = this.syncedRotation;
    const ss = this.syncedScale;
    if (
      p.x === sp.x && p.y === sp.y && p.z === sp.z &&
      r.x === sr.x && r.y === sr.y && r.z === sr.z &&
      s.x === ss.x && s.y === ss.y && s.z === ss.z
    ) {
      return false;
    }
    sp.copy(p);
    sr.copy(r);
    ss.copy(s);
    this.matrix.compose(p, r, s);
    return true;
  }
}
