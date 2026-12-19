import type { Camera } from '../camera/Camera';
import { RenderTarget } from '../gpu/RenderTarget';
import { Renderer } from '../Renderer';
import { WebGLRenderer } from '../webgl/WebGLRenderer';
import type { Scene } from '../scene/Scene';

/** Timing for one frame of an offline sequence. All values are in seconds except `frame`/`progress`. */
export interface FrameTiming {
  /** 0-based frame index. */
  frame: number;
  /** Deterministic timestamp: `startTime + frame / fps`. */
  time: number;
  /** Fixed timestep: `1 / fps`. */
  delta: number;
  /** `frame / (totalFrames - 1)` (1 for single-frame sequences). */
  progress: number;
}

/** One captured frame: packed RGBA8 pixels, top-left origin, row-major. */
export interface CapturedFrame {
  width: number;
  height: number;
  /** Tightly packed RGBA8 pixels, length = `width * height * 4`. */
  data: Uint8Array;
  frame: number;
  time: number;
}

export interface RenderSequenceOptions {
  /** WebGPU or WebGL 2 renderer. */
  renderer: Renderer | WebGLRenderer;
  scene: Scene;
  camera: Camera;
  /** Output width in pixels. */
  width: number;
  /** Output height in pixels. */
  height: number;
  /** Frames per second; defines the fixed timestep. Defaults to 30. */
  fps?: number;
  /** Total duration in seconds. Ignored when `frames` is provided. */
  duration?: number;
  /** Explicit frame count. Overrides `duration`. */
  frames?: number;
  /** Time of the first frame in seconds. Defaults to 0. */
  startTime?: number;
  /** WebGPU only: reuse this offscreen target (must match `width` x `height`). */
  target?: RenderTarget;
  /** Cancels the sequence before the next frame; frames already captured are kept. */
  signal?: AbortSignal;
  /** Update scene/camera state for this frame's time before rendering. May be async. */
  onFrame?: (timing: FrameTiming) => void | Promise<void>;
  /** Receives each rendered frame. Awaited before rendering the next frame. */
  onCapturedFrame: (frame: CapturedFrame, timing: FrameTiming) => void | Promise<void>;
  /** Called after each frame completes. */
  onProgress?: (completed: number, total: number, timing: FrameTiming) => void;
}

export interface RenderSequenceResult {
  width: number;
  height: number;
  fps: number;
  /** Number of frames actually captured (less than planned when aborted). */
  frames: number;
  /** Planned total duration: `plannedFrames / fps`. */
  duration: number;
}

/**
 * Renders a scene offline with a fixed timestep: for each frame it calls
 * `onFrame`, renders at the requested resolution (WebGPU through an offscreen
 * `RenderTarget`, WebGL 2 through the drawing buffer with a temporary canvas
 * size), reads the pixels back as top-left-origin RGBA8 and hands them to
 * `onCapturedFrame`. No `requestAnimationFrame` or wall-clock delta is used.
 */
export async function renderSequence(options: RenderSequenceOptions): Promise<RenderSequenceResult> {
  const { renderer, scene, camera, width, height, onFrame, onCapturedFrame, onProgress, signal } = options;
  assertPositiveInteger('width', width);
  assertPositiveInteger('height', height);
  const fps = options.fps ?? 30;
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new Error(`[wgsl-engine] renderSequence fps must be a positive finite number, got ${fps}.`);
  }
  const startTime = options.startTime ?? 0;
  if (!Number.isFinite(startTime)) {
    throw new Error(`[wgsl-engine] renderSequence startTime must be a finite number, got ${startTime}.`);
  }
  let totalFrames: number;
  if (options.frames !== undefined) {
    assertPositiveInteger('frames', options.frames);
    totalFrames = options.frames;
  } else if (options.duration !== undefined) {
    if (!Number.isFinite(options.duration) || options.duration <= 0) {
      throw new Error(`[wgsl-engine] renderSequence duration must be a positive finite number, got ${options.duration}.`);
    }
    totalFrames = Math.max(1, Math.round(options.duration * fps));
  } else {
    throw new Error('[wgsl-engine] renderSequence requires either "frames" or "duration".');
  }

  const isWebGL = renderer instanceof WebGLRenderer;
  const webgpuRenderer = isWebGL ? null : (renderer as Renderer);
  const webglRenderer = isWebGL ? (renderer as WebGLRenderer) : null;

  let target: RenderTarget | null = null;
  let ownsTarget = false;
  if (webgpuRenderer) {
    if (options.target) {
      if (options.target.width !== width || options.target.height !== height) {
        throw new Error(
          `[wgsl-engine] renderSequence target size must match output size (${width}x${height}), got ${options.target.width}x${options.target.height}.`,
        );
      }
      target = options.target;
    } else {
      target = new RenderTarget(webgpuRenderer.device, {
        width,
        height,
        format: 'rgba8unorm',
        label: 'wgsl-engine:offline-target',
      });
      ownsTarget = true;
    }
  }

  let previousCanvasWidth = 0;
  let previousCanvasHeight = 0;
  if (webglRenderer) {
    const canvas = webglRenderer.canvas;
    previousCanvasWidth = canvas.width;
    previousCanvasHeight = canvas.height;
    canvas.width = width;
    canvas.height = height;
  }

  let completed = 0;
  try {
    const delta = 1 / fps;
    for (let frame = 0; frame < totalFrames; frame++) {
      if (signal?.aborted) break;
      const timing: FrameTiming = {
        frame,
        time: startTime + frame * delta,
        delta,
        progress: totalFrames <= 1 ? 1 : frame / (totalFrames - 1),
      };
      if (onFrame) await onFrame(timing);

      let data: Uint8Array;
      let frameWidth = width;
      let frameHeight = height;
      if (webglRenderer) {
        webglRenderer.render(scene, camera);
        const pixels = webglRenderer.readPixels();
        data = pixels.data;
        frameWidth = pixels.width;
        frameHeight = pixels.height;
      } else {
        webgpuRenderer!.render(scene, camera, target);
        data = await webgpuRenderer!.readRenderTarget(target!);
      }

      await onCapturedFrame({ width: frameWidth, height: frameHeight, data, frame, time: timing.time }, timing);
      completed++;
      onProgress?.(completed, totalFrames, timing);
    }
  } finally {
    if (ownsTarget) target?.destroy();
    if (webglRenderer) {
      webglRenderer.canvas.width = previousCanvasWidth;
      webglRenderer.canvas.height = previousCanvasHeight;
    }
  }

  return { width, height, fps, frames: completed, duration: totalFrames / fps };
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`[wgsl-engine] renderSequence ${name} must be a positive integer, got ${value}.`);
  }
}
