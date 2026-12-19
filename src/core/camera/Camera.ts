import { Mat4 } from '../math/Mat4';
import { Vec3 } from '../math/Vec3';

export interface CameraOptions {
  /** Near clipping distance along the view direction. Defaults to 0.1. */
  near?: number;
  /** Far clipping distance along the view direction. Defaults to 100. */
  far?: number;
  position?: readonly [number, number, number];
  target?: readonly [number, number, number];
}

/**
 * Base class for cameras. Owns position/target/up, the shared view matrix and
 * view-projection cache, and clip distances. Subclasses provide the projection
 * and the visible world height used for panning and orthographic zoom.
 */
export abstract class Camera {
  near: number;
  far: number;
  readonly position = new Vec3();
  readonly target = new Vec3();
  readonly up = new Vec3(0, 1, 0);

  protected readonly viewMatrix = new Mat4();
  protected readonly projectionMatrix = new Mat4();
  protected readonly viewProjectionMatrix = new Mat4();

  constructor(options: CameraOptions = {}) {
    this.near = options.near ?? 0.1;
    this.far = options.far ?? 100;
    if (options.position) this.position.set(...options.position);
    if (options.target) this.target.set(...options.target);
  }

  getViewMatrix(): Mat4 {
    return this.viewMatrix.lookAt(this.position, this.target, this.up);
  }

  /** Recomputes and returns this camera's projection matrix (WebGPU clip z in [0, 1]). */
  abstract getProjectionMatrix(): Mat4;

  /** Recomputes and returns projection * view (clip = P * V * world). */
  updateViewProjection(): Mat4 {
    this.getViewMatrix();
    this.getProjectionMatrix();
    return this.viewProjectionMatrix.multiplyMatrices(this.projectionMatrix, this.viewMatrix);
  }

  /** Visible world-space height at `distance` from the eye; drives pan speed and ortho zoom. */
  abstract getWorldHeight(distance: number): number;
}
