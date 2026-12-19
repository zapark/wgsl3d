/** GPU frame timings measured with WebGPU timestamp queries (milliseconds). */
export interface GpuFrameTimings {
  /** Total measured GPU time from frame start through the last scene/passes timestamp. */
  frameMs: number;
  /** Shadow-map passes (0 when the frame had no shadow-casting light). */
  shadowMs: number;
  /** Main forward pass (including the instance culling compute dispatch that precedes it). */
  sceneMs: number;
  /** Custom `RenderPass` work after the scene (includes active post-processing when enabled). */
  passesMs: number;
  hasShadow: boolean;
  hasPasses: boolean;
}

/** Timestamp query indices written by the renderer (4 per timed frame). */
export const TIMESTAMP_FRAME_START = 0;
export const TIMESTAMP_SHADOW_END = 1;
export const TIMESTAMP_SCENE_END = 2;
export const TIMESTAMP_PASSES_END = 3;

const QUERY_COUNT = 4;
const SLOT_COUNT = 4;
const BYTE_SIZE = QUERY_COUNT * 8;

interface SlotState {
  busy: boolean;
  hasShadow: boolean;
  hasPasses: boolean;
}

/**
 * Sliding pool of WebGPU timestamp query sets. The renderer calls `begin()`
 * at the start of a frame, `mark()` to write timestamp queries into command
 * encoders, and `finish()` after submitting all frame work. `timings` exposes
 * the most recent completed readback (a few frames behind). When no slot is
 * free, `begin()` returns null and that frame is simply not measured.
 */
export class GpuFrameTimer {
  private readonly device: GPUDevice;
  private readonly querySets: GPUQuerySet[] = [];
  private readonly resolveBuffers: GPUBuffer[] = [];
  private readonly readBuffers: GPUBuffer[] = [];
  private readonly slots: SlotState[] = [];
  private latest: GpuFrameTimings | null = null;

  constructor(device: GPUDevice) {
    this.device = device;
    for (let i = 0; i < SLOT_COUNT; i++) {
      this.querySets.push(
        device.createQuerySet({ label: `wgsl-engine:timestamps-${i}`, type: 'timestamp', count: QUERY_COUNT }),
      );
      this.resolveBuffers.push(
        device.createBuffer({
          label: `wgsl-engine:timestamps-resolve-${i}`,
          size: BYTE_SIZE,
          usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        }),
      );
      this.readBuffers.push(
        device.createBuffer({
          label: `wgsl-engine:timestamps-read-${i}`,
          size: BYTE_SIZE,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        }),
      );
      this.slots.push({ busy: false, hasShadow: false, hasPasses: false });
    }
  }

  /** Most recent completed frame timings, or null before the first readback resolves. */
  get timings(): GpuFrameTimings | null {
    return this.latest;
  }

  /** Reserves a free timestamp slot for one frame. Returns null when all slots are busy. */
  begin(): number | null {
    for (let i = 0; i < SLOT_COUNT; i++) {
      if (this.slots[i].busy) continue;
      this.slots[i] = { busy: true, hasShadow: false, hasPasses: false };
      return i;
    }
    return null;
  }

  /** Writes one timestamp query (`mark` is one of the `TIMESTAMP_*` indices) into `encoder`. */
  mark(slot: number, encoder: GPUCommandEncoder, mark: number): void {
    const state = this.slots[slot];
    if (!state) return;
    if (mark === TIMESTAMP_SHADOW_END) state.hasShadow = true;
    if (mark === TIMESTAMP_PASSES_END) state.hasPasses = true;
    // writeTimestamp is part of WebGPU but missing from older @webgpu/types releases.
    const commandEncoder = encoder as GPUCommandEncoder & {
      writeTimestamp?: (querySet: GPUQuerySet, queryIndex: number) => void;
    };
    commandEncoder.writeTimestamp?.(this.querySets[slot], mark);
  }

  /** Releases a reserved slot without producing timings (used when frame encoding throws). */
  abort(slot: number): void {
    const state = this.slots[slot];
    if (state) state.busy = false;
  }

  /** Resolves the slot's queries, submits the readback and resolves `timings` asynchronously. */
  finish(slot: number): void {
    const state = this.slots[slot];
    if (!state) return;
    const { device } = this;
    try {
      const encoder = device.createCommandEncoder({ label: 'wgsl-engine:timestamps' });
      encoder.resolveQuerySet(this.querySets[slot], 0, QUERY_COUNT, this.resolveBuffers[slot], 0);
      encoder.copyBufferToBuffer(this.resolveBuffers[slot], 0, this.readBuffers[slot], 0, BYTE_SIZE);
      device.queue.submit([encoder.finish()]);
    } catch (error) {
      state.busy = false;
      throw error;
    }

    const readBuffer = this.readBuffers[slot];
    readBuffer
      .mapAsync(GPUMapMode.READ)
      .then(() => {
        try {
          const range = readBuffer.getMappedRange();
          const values = new BigUint64Array(range.slice(0, BYTE_SIZE));
          const ts0 = Number(values[TIMESTAMP_FRAME_START]);
          const ts1 = Number(values[TIMESTAMP_SHADOW_END]);
          const ts2 = Number(values[TIMESTAMP_SCENE_END]);
          const ts3 = Number(values[TIMESTAMP_PASSES_END]);
          const toMs = (delta: number): number => Math.max(0, delta / 1e6);
          const hasShadow = state.hasShadow;
          const hasPasses = state.hasPasses;
          this.latest = {
            frameMs: toMs((hasPasses ? ts3 : ts2) - ts0),
            shadowMs: hasShadow ? toMs(ts1 - ts0) : 0,
            sceneMs: hasShadow ? toMs(ts2 - ts1) : toMs(ts2 - ts0),
            passesMs: hasPasses ? toMs(ts3 - ts2) : 0,
            hasShadow,
            hasPasses,
          };
        } finally {
          readBuffer.unmap();
          state.busy = false;
        }
      })
      .catch(() => {
        state.busy = false;
      });
  }

  /** Destroys query sets and readback buffers owned by the timer. */
  destroy(): void {
    for (const querySet of this.querySets) querySet.destroy();
    for (const buffer of this.resolveBuffers) buffer.destroy();
    for (const buffer of this.readBuffers) buffer.destroy();
    this.querySets.length = 0;
    this.resolveBuffers.length = 0;
    this.readBuffers.length = 0;
  }
}
