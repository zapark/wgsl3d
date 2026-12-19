import { Vec3 } from '../math/Vec3';
import type { Camera } from './Camera';
import { OrthographicCamera } from './OrthographicCamera';

export interface OrbitControllerOptions {
  /** Radians of orbit rotation per CSS pixel of pointer drag. */
  rotateSpeed?: number;
  /** Zoom factor exponent per wheel delta unit: radius *= exp(deltaY * zoomSpeed). */
  zoomSpeed?: number;
  minDistance?: number;
  maxDistance?: number;
  minPolarAngle?: number;
  maxPolarAngle?: number;
  /** Whether pointer drags rotate/pan the camera. Wheel zoom stays active. Defaults to true. */
  enabled?: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Orbit camera controls around `camera.target`.
 * Left drag orbits, right drag (or Shift + left drag) pans, wheel zooms.
 */
export class OrbitController {
  /** When false, pointer drags are ignored (wheel zoom still works). Defaults to true. */
  enabled: boolean;
  private readonly camera: Camera;
  private readonly domElement: HTMLElement;
  private readonly rotateSpeed: number;
  private readonly zoomSpeed: number;
  private readonly minDistance: number;
  private readonly maxDistance: number;
  private readonly minPolarAngle: number;
  private readonly maxPolarAngle: number;

  // Spherical coordinates of the camera relative to camera.target.
  private radius = 1;
  private theta = 0; // azimuth around +Y; 0 places the camera on the +Z side
  private phi = Math.PI / 2; // polar angle from +Y

  private activePointerId: number | null = null;
  private mode: 'rotate' | 'pan' | null = null;
  private lastX = 0;
  private lastY = 0;

  private readonly panForward = new Vec3();
  private readonly panRight = new Vec3();
  private readonly panUp = new Vec3();

  constructor(camera: Camera, domElement: HTMLElement, options: OrbitControllerOptions = {}) {
    this.camera = camera;
    this.domElement = domElement;
    this.enabled = options.enabled ?? true;
    this.rotateSpeed = options.rotateSpeed ?? 0.005;
    this.zoomSpeed = options.zoomSpeed ?? 0.001;
    this.minDistance = options.minDistance ?? 0.1;
    this.maxDistance = options.maxDistance ?? 100;
    this.minPolarAngle = options.minPolarAngle ?? 0.01;
    this.maxPolarAngle = options.maxPolarAngle ?? Math.PI - 0.01;

    this.syncFromCamera();

    domElement.style.touchAction = 'none';
    domElement.addEventListener('pointerdown', this.onPointerDown);
    domElement.addEventListener('pointermove', this.onPointerMove);
    domElement.addEventListener('pointerup', this.onPointerUp);
    domElement.addEventListener('pointercancel', this.onPointerUp);
    domElement.addEventListener('lostpointercapture', this.onPointerUp);
    domElement.addEventListener('wheel', this.onWheel, { passive: false });
    domElement.addEventListener('contextmenu', this.onContextMenu);
  }

  /** Re-reads spherical coordinates from the current camera position and target. */
  syncFromCamera(): void {
    const { camera } = this;
    const offsetX = camera.position.x - camera.target.x;
    const offsetY = camera.position.y - camera.target.y;
    const offsetZ = camera.position.z - camera.target.z;
    const distance = Math.hypot(offsetX, offsetY, offsetZ);

    this.radius = clamp(distance || this.minDistance, this.minDistance, this.maxDistance);
    this.theta = Math.atan2(offsetX, offsetZ);
    const cosPhi = distance > 0 ? offsetY / distance : 0;
    this.phi = clamp(Math.acos(clamp(cosPhi, -1, 1)), this.minPolarAngle, this.maxPolarAngle);
    this.update();
  }

  /** Rotates by deltas in radians. */
  rotate(deltaTheta: number, deltaPhi: number): void {
    this.theta += deltaTheta;
    this.phi = clamp(this.phi + deltaPhi, this.minPolarAngle, this.maxPolarAngle);
    this.update();
  }

  /**
   * Multiplies the orbit distance by `factor` for perspective cameras. For
   * orthographic cameras the zoom is divided by `factor` instead, keeping the
   * orbit distance and panning speed unchanged.
   */
  zoom(factor: number): void {
    if (this.camera instanceof OrthographicCamera) {
      this.camera.zoom = clamp(this.camera.zoom / factor, 0.05, 100);
      return;
    }
    this.radius = clamp(this.radius * factor, this.minDistance, this.maxDistance);
    this.update();
  }

  /** Applies the spherical coordinates to `camera.position`. */
  update(): void {
    const { camera, radius, theta, phi } = this;
    const sinPhi = Math.sin(phi);
    camera.position.set(
      camera.target.x + radius * sinPhi * Math.sin(theta),
      camera.target.y + radius * Math.cos(phi),
      camera.target.z + radius * sinPhi * Math.cos(theta),
    );
  }

  dispose(): void {
    const el = this.domElement;
    el.removeEventListener('pointerdown', this.onPointerDown);
    el.removeEventListener('pointermove', this.onPointerMove);
    el.removeEventListener('pointerup', this.onPointerUp);
    el.removeEventListener('pointercancel', this.onPointerUp);
    el.removeEventListener('lostpointercapture', this.onPointerUp);
    el.removeEventListener('wheel', this.onWheel);
    el.removeEventListener('contextmenu', this.onContextMenu);
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (!this.enabled || this.activePointerId !== null) return;
    if (event.button !== 0 && event.button !== 2) return;

    this.mode = event.button === 2 || event.shiftKey ? 'pan' : 'rotate';
    this.activePointerId = event.pointerId;
    this.lastX = event.clientX;
    this.lastY = event.clientY;
    this.domElement.setPointerCapture(event.pointerId);
    event.preventDefault();
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!this.enabled || event.pointerId !== this.activePointerId) return;

    const dx = event.clientX - this.lastX;
    const dy = event.clientY - this.lastY;
    this.lastX = event.clientX;
    this.lastY = event.clientY;

    if (this.mode === 'rotate') {
      // Dragging right/down orbits the camera left/up so the scene follows the pointer.
      this.rotate(-dx * this.rotateSpeed, -dy * this.rotateSpeed);
    } else if (this.mode === 'pan') {
      this.panBy(dx, dy);
    }
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (event.pointerId !== this.activePointerId) return;
    this.activePointerId = null;
    this.mode = null;
    if (this.domElement.hasPointerCapture?.(event.pointerId)) {
      this.domElement.releasePointerCapture(event.pointerId);
    }
  };

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    this.zoom(Math.exp(event.deltaY * this.zoomSpeed));
  };

  private readonly onContextMenu = (event: Event): void => {
    event.preventDefault();
  };

  private panBy(dx: number, dy: number): void {
    const { camera } = this;
    const forward = this.panForward.copy(camera.target).sub(camera.position).normalize();
    const right = this.panRight.crossVectors(forward, camera.up).normalize();
    const up = this.panUp.crossVectors(right, forward);

    const height = this.domElement.clientHeight || 1;
    const worldPerPixel = camera.getWorldHeight(this.radius) / height;
    const moveRight = -dx * worldPerPixel;
    const moveUp = dy * worldPerPixel;

    const offsetX = right.x * moveRight + up.x * moveUp;
    const offsetY = right.y * moveRight + up.y * moveUp;
    const offsetZ = right.z * moveRight + up.z * moveUp;

    camera.target.set(camera.target.x + offsetX, camera.target.y + offsetY, camera.target.z + offsetZ);
    camera.position.set(camera.position.x + offsetX, camera.position.y + offsetY, camera.position.z + offsetZ);
  }
}
