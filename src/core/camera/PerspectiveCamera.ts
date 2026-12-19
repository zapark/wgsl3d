import { Mat4 } from '../math/Mat4';
import { Camera } from './Camera';
import type { CameraOptions } from './Camera';

const DEG_TO_RAD = Math.PI / 180;

export interface PerspectiveCameraOptions extends CameraOptions {
  /** Vertical field of view in degrees. Defaults to 60. */
  fov?: number;
  /** Width divided by height. Defaults to 1. */
  aspect?: number;
}

export class PerspectiveCamera extends Camera {
  fov: number;
  aspect: number;

  constructor(options: PerspectiveCameraOptions = {}) {
    super(options);
    this.fov = options.fov ?? 60;
    this.aspect = options.aspect ?? 1;
  }

  getProjectionMatrix(): Mat4 {
    return this.projectionMatrix.perspective(this.fov * DEG_TO_RAD, this.aspect, this.near, this.far);
  }

  getWorldHeight(distance: number): number {
    return 2 * distance * Math.tan((this.fov * DEG_TO_RAD) / 2);
  }
}
