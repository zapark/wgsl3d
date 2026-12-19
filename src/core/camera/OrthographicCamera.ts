import { Mat4 } from '../math/Mat4';
import { Camera, type CameraOptions } from './Camera';

export interface OrthographicCameraOptions extends CameraOptions {
  left?: number;
  right?: number;
  bottom?: number;
  top?: number;
}

/**
 * Orthographic camera for WebGPU clip space (z in [0, 1]).
 * `zoom` scales the view volume around its center: larger values magnify the
 * scene, smaller values show more of it.
 */
export class OrthographicCamera extends Camera {
  left: number;
  right: number;
  bottom: number;
  top: number;
  zoom: number;

  constructor(options: OrthographicCameraOptions = {}) {
    super(options);
    this.left = options.left ?? -1;
    this.right = options.right ?? 1;
    this.bottom = options.bottom ?? -1;
    this.top = options.top ?? 1;
    this.zoom = 1;
  }

  getProjectionMatrix(): Mat4 {
    const zoom = this.zoom > 0 ? this.zoom : 1;
    return this.projectionMatrix.orthographic(
      this.left / zoom,
      this.right / zoom,
      this.bottom / zoom,
      this.top / zoom,
      this.near,
      this.far,
    );
  }

  getWorldHeight(): number {
    const zoom = this.zoom > 0 ? this.zoom : 1;
    return (this.top - this.bottom) / zoom;
  }
}
