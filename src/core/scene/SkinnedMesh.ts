import type { Geometry } from '../buffer/Geometry';
import type { Material } from '../material/Material';
import { Mesh } from './Mesh';
import type { Skeleton } from './Skeleton';

/**
 * A mesh deformed by a `Skeleton`. Its vertices carry skin attributes
 * (`Geometry.skinData`: 4 joint indices + 4 weights) and vertex shading
 * multiplies positions/normals by the blended joint matrices instead of the
 * mesh's own model matrix. `frustumCulled` defaults to false because the
 * bind-pose bounds do not follow the deformation.
 */
export class SkinnedMesh extends Mesh {
  skeleton: Skeleton;

  constructor(geometry: Geometry, material: Material, skeleton: Skeleton) {
    super(geometry, material);
    this.skeleton = skeleton;
    this.frustumCulled = false;
  }
}
