import { Mat4 } from '../math/Mat4';
import type { Object3D } from './Object3D';

/** Maximum number of joints in a single skeleton (must match the WGSL / GLSL skin uniform array size). */
export const MAX_SKIN_JOINTS = 128;
/** Floats stored in `Skeleton.jointMatrices` (128 mat4). */
export const JOINT_MATRICES_FLOATS = MAX_SKIN_JOINTS * 16;

/**
 * Set of joints driving a `SkinnedMesh`. `update()` packs
 * `jointMatrices[i] = bones[i].worldMatrix * boneInverses[i]` into a flat
 * column-major array ready for upload as the skin uniform. Per the glTF
 * specification the skinned mesh node's own world transform is ignored, so
 * `bones[i].worldMatrix` must already include the ancestors' transforms.
 */
export class Skeleton {
  readonly bones: Object3D[];
  readonly boneInverses: Mat4[];
  /** Packed joint matrices (`MAX_SKIN_JOINTS` entries, unused tail stays zero). */
  readonly jointMatrices = new Float32Array(JOINT_MATRICES_FLOATS);

  constructor(bones: Object3D[], boneInverses: Mat4[] = bones.map(() => new Mat4())) {
    if (bones.length > MAX_SKIN_JOINTS) {
      throw new Error(
        `[wgsl-engine] Skeleton has ${bones.length} joints; at most ${MAX_SKIN_JOINTS} are supported.`,
      );
    }
    if (boneInverses.length !== bones.length) {
      throw new Error(
        `[wgsl-engine] Skeleton boneInverses count (${boneInverses.length}) does not match bones count (${bones.length}).`,
      );
    }
    this.bones = [...bones];
    this.boneInverses = [...boneInverses];
  }

  get boneCount(): number {
    return this.bones.length;
  }

  /**
   * Recomputes every joint matrix from the bones' current `worldMatrix`.
   * Call after world matrices are refreshed (renderers do this once per frame
   * after updating the scene graph).
   */
  update(): this {
    const { bones, boneInverses, jointMatrices } = this;
    for (let i = 0; i < bones.length; i++) {
      scratch.multiplyMatrices(bones[i]!.worldMatrix, boneInverses[i]!);
      jointMatrices.set(scratch.elements, i * 16);
    }
    return this;
  }
}

const scratch = new Mat4();
