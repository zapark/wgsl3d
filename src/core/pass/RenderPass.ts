import type { Camera } from '../camera/Camera';
import type { Mat4 } from '../math/Mat4';
import type { Scene } from '../scene/Scene';

/** Per-frame data handed to every enabled custom `RenderPass`. */
export interface RenderPassContext {
  /** WebGPU device that owns the frame. */
  readonly device: GPUDevice;
  /** Command encoder shared by all custom passes of this frame; the Renderer finishes and submits it. */
  readonly encoder: GPUCommandEncoder;
  /** Scene rendered this frame. */
  readonly scene: Scene;
  /** Camera used to render the frame. */
  readonly camera: Camera;
  /** Camera view-projection matrix for this frame. */
  readonly viewProjection: Mat4;
  /** Final color attachment containing the rendered scene (post-processing already applied). */
  readonly colorView: GPUTextureView;
  /** Format of `colorView`. */
  readonly colorFormat: GPUTextureFormat;
  /** Output width in pixels. */
  readonly width: number;
  /** Output height in pixels. */
  readonly height: number;
}

/**
 * A custom render pass executed by `Renderer.render()` after the main scene
 * pass (and after post-processing when active), in registration order. Each
 * pass receives a shared command encoder and draws into the already-rendered
 * `colorView` (passes are expected to use `loadOp: 'load'` so the scene stays
 * visible underneath). WebGPU only; `WebGLRenderer` ignores registered passes.
 */
export abstract class RenderPass {
  /** Debug label; used as the default render pass label by convention. */
  readonly label: string;
  /** Disabled passes are skipped without being removed. Defaults to true. */
  enabled = true;

  constructor(label = 'render-pass') {
    this.label = label;
  }

  /** Encodes this pass into `context.encoder`; called once per frame while enabled. */
  abstract encode(context: RenderPassContext): void;

  /** Override to release GPU resources owned by the pass. Never called automatically by the Renderer. */
  destroy(): void {}
}
