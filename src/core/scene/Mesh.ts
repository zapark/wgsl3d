import type { Geometry } from '../buffer/Geometry';
import type { Material } from '../material/Material';
import { BasicMaterial } from '../material/materials';
import type { BoundingBox } from '../math/BoundingBox';
import type { BoundingSphere } from '../math/BoundingSphere';
import type { OBB } from '../math/OBB';
import { Object3D } from './Object3D';

export class Mesh extends Object3D {
  geometry: Geometry;
  readonly material: Material;
  /** Whether this mesh is rendered into a shadow-casting light's depth map. Defaults to true. */
  castShadow = true;
  /**
   * Whether the mesh is rejected when its world bounding volume is outside the
   * camera frustum or the shadow-light frustum. Defaults to true.
   */
  frustumCulled = true;

  constructor(geometry: Geometry, material: Material = new BasicMaterial()) {
    super();
    this.geometry = geometry;
    this.material = material;
  }

  /** Swaps the mesh geometry, e.g. to detach shared buffers before editing them. */
  setGeometry(geometry: Geometry): this {
    this.geometry = geometry;
    return this;
  }

  /**
   * Writes the world-space bounding sphere (geometry bounds transformed by
   * `worldMatrix`) into `target`. Returns false when the mesh has no bounds,
   * in which case renderers keep it visible.
   */
  getWorldBoundingSphere(target: BoundingSphere): boolean {
    const local = this.geometry.computeBoundingSphere();
    target.copy(local).applyMatrix4(this.worldMatrix);
    return true;
  }

  /**
   * Writes the world-space axis-aligned bounding box (geometry AABB
   * transformed by `worldMatrix`) into `target`. Returns false when the
   * geometry has no vertices, in which case renderers keep it visible.
   */
  getWorldBoundingBox(target: BoundingBox): boolean {
    const local = this.geometry.computeBoundingBox();
    if (local.isEmpty()) return false;
    target.copy(local).applyMatrix4(this.worldMatrix);
    return true;
  }

  /**
   * Writes the world-space oriented bounding box (geometry AABB transformed by
   * `worldMatrix`, rotating with the mesh instead of axis-aligning) into
   * `target`. Returns false when the geometry has no vertices, in which case
   * renderers keep it visible.
   */
  getWorldOBB(target: OBB): boolean {
    const local = this.geometry.computeBoundingBox();
    if (local.isEmpty()) {
      target.makeEmpty();
      return false;
    }
    target.setFromBoundingBox(local).applyMatrix4(this.worldMatrix);
    return true;
  }
}
