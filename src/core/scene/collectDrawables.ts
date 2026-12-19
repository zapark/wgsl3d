import type { Camera } from '../camera/Camera';
import type { BoundingSphere } from '../math/BoundingSphere';
import type { Frustum } from '../math/Frustum';
import type { OBB } from '../math/OBB';
import { InstancedMesh } from './InstancedMesh';
import { Mesh } from './Mesh';
import type { Object3D, TransformStats } from './Object3D';
import type { Scene } from './Scene';

export interface DrawStats {
  /** Visible meshes submitted to the main pass this frame (after frustum culling). */
  drawn: number;
  /** Visible meshes rejected by camera frustum culling this frame. */
  culled: number;
  /** Opaque shadow casters submitted to the shadow pass this frame (after light-frustum culling). */
  shadowDrawn: number;
  /** Shadow casters rejected by shadow-light frustum culling this frame. */
  shadowCulled: number;
  /** Objects whose local and/or world matrix was recomputed while updating transforms. */
  transformsUpdated: number;
  /** Objects whose matrices were already up to date and skipped while updating transforms. */
  transformsSkipped: number;
}

export interface CollectedDrawables {
  /** Opaque meshes in traversal order, then transparent meshes sorted back-to-front. */
  drawOrder: Mesh[];
  /** Opaque shadow-casting meshes in traversal order, filtered against the active shadow-light frusta. */
  shadowCasters: Mesh[];
}

/**
 * Refreshes world matrices (skipping unchanged objects), applies frustum
 * culling against each mesh's world-space bounding volume (world OBB for `Mesh`,
 * cached instance sphere for `InstancedMesh`), updates `stats` in place and
 * returns the main pass draw order plus the shadow caster list. Subtrees with
 * `visible = false` are skipped entirely and do not contribute to draw/cull
 * `stats`.
 *
 * `frustum` is the camera frustum; `shadowFrustum` is a shadow light frustum,
 * a list of active shadow frusta (directional, spot, point faces), or `null`
 * when shadows are off or culling is disabled. Shadow casters are culled
 * independently of the camera, so objects outside the camera view still cast
 * shadows when they intersect at least one light frustum.
 */
export function collectDrawables(
  scene: Scene,
  camera: Camera,
  frustum: Frustum | null,
  shadowFrustum: Frustum | readonly Frustum[] | null,
  stats: DrawStats,
  scratchSphere: BoundingSphere,
  scratchOBB: OBB,
): CollectedDrawables {
  const shadowFrusta: readonly Frustum[] | null = Array.isArray(shadowFrustum)
    ? shadowFrustum.length > 0
      ? shadowFrustum
      : null
    : shadowFrustum
      ? [shadowFrustum as Frustum]
      : null;
  const opaque: Mesh[] = [];
  const transparent: Array<{ mesh: Mesh; distanceSq: number; index: number }> = [];
  const shadowCasters: Mesh[] = [];
  stats.drawn = 0;
  stats.culled = 0;
  stats.shadowDrawn = 0;
  stats.shadowCulled = 0;
  stats.transformsUpdated = 0;
  stats.transformsSkipped = 0;
  const transformStats: TransformStats = { updated: 0, skipped: 0 };

  const visit = (object: Object3D): void => {
    if (!object.visible) return;
    if (object instanceof Mesh) {
      const emptyInstanced = object instanceof InstancedMesh && object.count === 0;
      if (!emptyInstanced) {
        if (object.castShadow && !object.material.transparent) {
          if (intersectsShadowFrusta(object, shadowFrusta, scratchSphere, scratchOBB)) {
            shadowCasters.push(object);
            stats.shadowDrawn++;
          } else {
            stats.shadowCulled++;
          }
        }
        if (intersectsFrustum(object, frustum, scratchSphere, scratchOBB)) {
          stats.drawn++;
          if (object.material.transparent) {
            const e = object.worldMatrix.elements;
            const dx = e[12] - camera.position.x;
            const dy = e[13] - camera.position.y;
            const dz = e[14] - camera.position.z;
            transparent.push({ mesh: object, distanceSq: dx * dx + dy * dy + dz * dz, index: transparent.length });
          } else {
            opaque.push(object);
          }
        } else {
          stats.culled++;
        }
      }
    }
    for (const child of object.children) visit(child);
  };

  for (const root of scene.children) {
    root.updateWorldMatrix(null, transformStats);
    visit(root);
  }
  stats.transformsUpdated = transformStats.updated;
  stats.transformsSkipped = transformStats.skipped;

  transparent.sort((a, b) => b.distanceSq - a.distanceSq || a.index - b.index);
  for (const item of transparent) opaque.push(item.mesh);
  return { drawOrder: opaque, shadowCasters };
}

/**
 * Returns false when the mesh's world bounding volume lies outside `frustum`.
 * Meshes with `frustumCulled = false`, no frustum, or no bounds stay visible.
 */
function intersectsFrustum(
  mesh: Mesh,
  frustum: Frustum | null,
  scratchSphere: BoundingSphere,
  scratchOBB: OBB,
): boolean {
  if (!frustum || !mesh.frustumCulled) return true;
  if (mesh instanceof InstancedMesh) {
    if (!mesh.getWorldBoundingSphere(scratchSphere)) return true;
    return frustum.intersectsSphere(scratchSphere.center, scratchSphere.radius);
  }
  if (!mesh.getWorldOBB(scratchOBB)) return true;
  return frustum.intersectsOBB(scratchOBB);
}

/**
 * Returns true when the mesh's world bounding volume intersects at least one
 * shadow frustum. A `Frustum` value behaves like a single-element list;
 * meshes with `frustumCulled = false`, no frustum, or no bounds stay visible.
 */
function intersectsShadowFrusta(
  mesh: Mesh,
  frusta: Frustum | readonly Frustum[] | null,
  scratchSphere: BoundingSphere,
  scratchOBB: OBB,
): boolean {
  if (!frusta || !mesh.frustumCulled) return true;
  if (!Array.isArray(frusta)) return intersectsFrustum(mesh, frusta as Frustum, scratchSphere, scratchOBB);
  if (frusta.length === 0) return true;
  if (mesh instanceof InstancedMesh) {
    if (!mesh.getWorldBoundingSphere(scratchSphere)) return true;
    for (const frustum of frusta) {
      if (frustum.intersectsSphere(scratchSphere.center, scratchSphere.radius)) return true;
    }
    return false;
  }
  if (!mesh.getWorldOBB(scratchOBB)) return true;
  for (const frustum of frusta) {
    if (frustum.intersectsOBB(scratchOBB)) return true;
  }
  return false;
}
