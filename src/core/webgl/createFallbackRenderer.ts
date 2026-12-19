import type { Engine } from '../gpu/Engine';
import { Engine as EngineClass } from '../gpu/Engine';
import type { Camera } from '../camera/Camera';
import type { PostProcessingOptions } from '../post/PostProcessing';
import { Renderer } from '../Renderer';
import type { ColorSpace, FrameCallback } from '../Renderer';
import type { Scene } from '../scene/Scene';
import { WebGLRenderer, type WebGLRendererOptions } from './WebGLRenderer';

export interface FallbackRendererOptions {
  canvas: HTMLCanvasElement;
  /** Color cleared at the start of every frame. Defaults to opaque black. */
  clearColor?: GPUColor;
  /**
   * `'auto'` (default) tries WebGPU first and falls back to WebGL 2 when the
   * adapter or device is unavailable; `'webgl'` skips WebGPU entirely.
   */
  prefer?: 'auto' | 'webgl';
  /**
   * Multisample anti-aliasing: `1` (off) or `4`. On WebGPU this selects the
   * internal MSAA sample count; on WebGL 2 it toggles context `antialias`.
   */
  msaa?: 1 | 4;
  powerPreference?: GPUPowerPreference;
  alphaMode?: GPUCanvasAlphaMode;
  /** Post-processing chain applied on both backends (custom WGSL post passes stay WebGPU-only). */
  postProcessing?: PostProcessingOptions;
  /** Enables per-mesh frustum culling on both backends. Defaults to true. */
  frustumCulling?: boolean;
  /** Color workflow applied to both backends. Defaults to `'display'`. */
  colorSpace?: ColorSpace;
  /**
   * Requests GPU timestamp frame timing on WebGPU (`Renderer.gpuTimings`).
   * Ignored on the WebGL 2 backend, which has no timestamp-query equivalent.
   */
  timing?: boolean;
  /** Extra drawing-buffer options for the WebGL 2 renderer. */
  webgl?: Omit<WebGLRendererOptions, 'clearColor' | 'powerPreference' | 'frustumCulling' | 'colorSpace' | 'antialias' | 'postProcessing'>;
  label?: string;
}

export interface FallbackRenderer {
  readonly backend: 'webgpu' | 'webgl';
  /** The WebGPU device, or `null` on the WebGL backend. Pass it to geometry/texture/mesh constructors. */
  readonly device: GPUDevice | null;
  /** The underlying `Engine` (WebGPU only). */
  readonly engine: Engine | null;
  /** The WebGL 2 context (WebGL backend only). */
  readonly gl: WebGL2RenderingContext | null;
  readonly renderer: Renderer | WebGLRenderer;
  /** Why WebGPU was skipped or failed when `backend === 'webgl'` in `'auto'` mode. */
  readonly fallbackReason: string | null;
  render(scene: Scene, camera: Camera): void;
  start(callback: FrameCallback): () => void;
  resizeToDisplaySize(maxPixelRatio?: number): boolean;
  setClearColor(color: GPUColor): void;
  destroy(): void;
}

/**
 * Creates a renderer that prefers WebGPU and falls back to WebGL 2. Build
 * scene resources with the returned `device` (which is `null` on the WebGL
 * backend) so the same scene graph works on either backend.
 */
export async function createFallbackRenderer(options: FallbackRendererOptions): Promise<FallbackRenderer> {
  const { canvas, clearColor, prefer = 'auto', msaa = 1 } = options;
  if (msaa !== 1 && msaa !== 4) {
    throw new Error(`[wgsl-engine] createFallbackRenderer msaa must be 1 or 4, got ${String(msaa)}.`);
  }
  let webgpuError: unknown = null;

  if (prefer !== 'webgl') {
    try {
      const engine = new EngineClass({
        canvas,
        powerPreference: options.powerPreference,
        clearColor,
        alphaMode: options.alphaMode,
        label: options.label,
        timestampQuery: options.timing,
      });
      await engine.init();
      const renderer = new Renderer(engine, {
        postProcessing: options.postProcessing,
        frustumCulling: options.frustumCulling,
        colorSpace: options.colorSpace,
        msaa,
        timing: options.timing,
      });
      return {
        backend: 'webgpu',
        device: engine.device,
        engine,
        gl: null,
        renderer,
        fallbackReason: null,
        render: (scene, camera) => renderer.render(scene, camera),
        start: (callback) => renderer.start(callback),
        resizeToDisplaySize: (maxPixelRatio) => engine.resizeToDisplaySize(maxPixelRatio),
        setClearColor: (color) => engine.setClearColor(color),
        destroy: () => {
          renderer.destroy();
          engine.destroy();
        },
      };
    } catch (error) {
      webgpuError = error;
    }
  }

  try {
    const renderer = new WebGLRenderer(canvas, {
      ...options.webgl,
      ...(options.msaa !== undefined ? { antialias: msaa > 1 } : {}),
      clearColor,
      powerPreference: options.powerPreference,
      frustumCulling: options.frustumCulling,
      colorSpace: options.colorSpace,
      postProcessing: options.postProcessing,
    });
    return {
      backend: 'webgl',
      device: null,
      engine: null,
      gl: renderer.gl,
      renderer,
      fallbackReason: prefer === 'webgl' ? null : errorMessage(webgpuError),
      render: (scene, camera) => renderer.render(scene, camera),
      start: (callback) => renderer.start(callback),
      resizeToDisplaySize: (maxPixelRatio) => renderer.resizeToDisplaySize(maxPixelRatio),
      setClearColor: (color) => renderer.setClearColor(color),
      destroy: () => renderer.destroy(),
    };
  } catch (webglError) {
    const reasons: string[] = [];
    if (webgpuError) reasons.push(`WebGPU: ${errorMessage(webgpuError)}`);
    reasons.push(`WebGL 2: ${errorMessage(webglError)}`);
    throw new Error(`[wgsl-engine] Neither WebGPU nor WebGL 2 could be initialized. ${reasons.join(' ')}`);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
