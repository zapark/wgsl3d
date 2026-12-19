import { ExternalTexture, LinearFilter, SRGBColorSpace, type WebGPURenderer } from 'three/webgpu';
import type { Engine } from '../core/gpu/Engine';
import { RenderTarget } from '../core/gpu/RenderTarget';

export interface ThreeTextureBridgeOptions {
  /** Engine render resolution width. Defaults to 512. */
  width?: number;
  /** Engine render resolution height. Defaults to 512. */
  height?: number;
  /** Color format of the shared texture. Defaults to `rgba8unorm` (stored as sRGB). */
  format?: GPUTextureFormat;
  label?: string;
}

interface WebGPUBackendLike {
  isWebGPUBackend?: boolean;
  device?: GPUDevice | null;
}

/**
 * Channel A bridge: the engine renders into a GPUTexture on the GPUDevice
 * shared with three.js, and three samples that same texture through an
 * ExternalTexture (zero copy). Typical frame:
 *
 *   engineRenderer.render(scene, camera, bridge.target);
 *   bridge.sync();
 *   threeRenderer.render(threeScene, threeCamera);
 */
export class ThreeTextureBridge {
  /** Render target to hand to `Renderer.render(scene, camera, target)`. */
  readonly target: RenderTarget;
  /** three.js texture to sample in TSL, e.g. `material.colorNode = texture(bridge.texture)`. */
  readonly texture: ExternalTexture;

  private readonly label: string;
  private disposable = true;

  constructor(engine: Engine, renderer: WebGPURenderer, options: ThreeTextureBridgeOptions = {}) {
    const backend = renderer.backend as unknown as WebGPUBackendLike;
    if (backend.isWebGPUBackend !== true || !backend.device) {
      throw new Error(
        'ThreeTextureBridge requires a three.js WebGPURenderer running on the WebGPU backend. Call `await renderer.init()` first; the WebGL fallback is not supported.',
      );
    }
    if (backend.device !== engine.device) {
      throw new Error(
        'ThreeTextureBridge requires the engine and the three.js renderer to share one GPUDevice. Create the engine with `new Engine({ device: renderer.backend.device })` after `await renderer.init()`.',
      );
    }

    this.label = options.label ?? 'wgsl-engine:bridge';
    this.target = new RenderTarget(engine.device, {
      width: options.width ?? 512,
      height: options.height ?? 512,
      format: options.format ?? 'rgba8unorm',
      srgb: true,
      label: `${this.label}:target`,
    });

    // wgsl-engine writes display-referred bytes into a raw unorm view of an
    // sRGB-storage texture; three binds the texture's default sRGB view, so
    // sampling decodes to linear in hardware and three's sRGB output encoding
    // cancels out, matching what the engine would draw straight to a canvas.
    this.texture = new ExternalTexture(this.target.texture);
    (this.texture as unknown as { label?: string }).label = `${this.label}:texture`;
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.minFilter = LinearFilter;
    this.texture.magFilter = LinearFilter;
    this.texture.generateMipmaps = false;
  }

  /** Current engine render resolution. */
  get width(): number {
    return this.target.width;
  }

  get height(): number {
    return this.target.height;
  }

  /**
   * Resizes the engine render target. The three texture is refreshed on the
   * next `sync()`. Returns true when the size changed.
   */
  resize(width: number, height: number): boolean {
    this.assertAlive();
    return this.target.resize(width, height);
  }

  /**
   * Call once per frame after the engine rendered into `target` and before
   * three renders. Normal frames are zero-copy and need no upload; this only
   * rebinds the external texture when the render target was resized.
   */
  sync(): void {
    this.assertAlive();
    if (this.texture.sourceTexture === this.target.texture) return;

    this.texture.sourceTexture = this.target.texture;
    this.texture.dispose();
    this.texture.needsUpdate = true;
  }

  /** Releases the render target and detaches the texture from three. */
  dispose(): void {
    if (!this.disposable) return;
    this.disposable = false;
    this.texture.dispose();
    this.target.destroy();
  }

  private assertAlive(): void {
    if (!this.disposable) {
      throw new Error('ThreeTextureBridge has been disposed.');
    }
  }
}
