/** Summary of a sliding window of frame times. */
export interface FrameMetricsSnapshot {
  /** Number of samples currently in the window. */
  frames: number;
  averageMs: number;
  minMs: number;
  maxMs: number;
  /** Frames per second implied by `averageMs` (0 when empty). */
  fps: number;
}

/**
 * Sliding-window frame time accumulator for CPU-side benchmarking. Push
 * per-frame durations in milliseconds with `add()`; read `snapshot()` for
 * average/min/max/fps over the most recent `capacity` frames.
 */
export class FrameMetrics {
  readonly capacity: number;
  private readonly samples: Float64Array;
  private writeIndex = 0;
  private filled = 0;

  constructor(capacity = 120) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError(`[wgsl-engine] FrameMetrics capacity must be an integer >= 1, got ${capacity}.`);
    }
    this.capacity = capacity;
    this.samples = new Float64Array(capacity);
  }

  /** Number of samples currently stored (up to `capacity`). */
  get count(): number {
    return this.filled;
  }

  /** Adds one frame duration in milliseconds; non-finite or negative values throw. */
  add(frameMs: number): void {
    if (!Number.isFinite(frameMs) || frameMs < 0) {
      throw new RangeError(`[wgsl-engine] FrameMetrics sample must be a finite non-negative number, got ${frameMs}.`);
    }
    this.samples[this.writeIndex] = frameMs;
    this.writeIndex = (this.writeIndex + 1) % this.capacity;
    if (this.filled < this.capacity) this.filled++;
  }

  reset(): void {
    this.writeIndex = 0;
    this.filled = 0;
  }

  snapshot(): FrameMetricsSnapshot {
    if (this.filled === 0) {
      return { frames: 0, averageMs: 0, minMs: 0, maxMs: 0, fps: 0 };
    }
    let sum = 0;
    let min = Infinity;
    let max = 0;
    for (let i = 0; i < this.filled; i++) {
      const sample = this.samples[i];
      sum += sample;
      if (sample < min) min = sample;
      if (sample > max) max = sample;
    }
    const averageMs = sum / this.filled;
    return {
      frames: this.filled,
      averageMs,
      minMs: min,
      maxMs: max,
      fps: averageMs > 0 ? 1000 / averageMs : 0,
    };
  }
}
