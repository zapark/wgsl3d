export interface EngineOptions {
  /** Canvas to render into via a configured WebGPU context. Omit for device-only use (e.g. offscreen rendering). */
  canvas?: HTMLCanvasElement | OffscreenCanvas;
  /** Reuse an existing GPUDevice (for example one owned by three.js WebGPURenderer). */
  device?: GPUDevice;
  powerPreference?: GPUPowerPreference;
  /** Color cleared at the start of every frame. Defaults to opaque black. */
  clearColor?: GPUColor;
  alphaMode?: GPUCanvasAlphaMode;
  label?: string;
  /**
   * Requests the `timestamp-query` feature when acquiring a new device so
   * `Renderer` GPU frame timings work. Ignored when an existing `device` is
   * supplied.
   */
  timestampQuery?: boolean;
}

export class Engine {
  /** Available after `init()` resolves. */
  device!: GPUDevice;
  /** Preferred canvas format. Only set when the engine was created with a canvas. */
  format!: GPUTextureFormat;
  readonly canvas: HTMLCanvasElement | OffscreenCanvas | null;

  private readonly options: EngineOptions;
  private context: GPUCanvasContext | null = null;
  private clearColor: GPUColor;
  private ownsDevice = false;
  private initialized = false;

  constructor(options: EngineOptions = {}) {
    this.options = options;
    this.canvas = options.canvas ?? null;
    this.clearColor = options.clearColor ?? { r: 0, g: 0, b: 0, a: 1 };
  }

  static isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'gpu' in navigator;
  }

  async init(): Promise<this> {
    if (this.initialized) return this;

    const { device, owned } = await acquireDevice(this.options);
    this.device = device;
    this.ownsDevice = owned;
    void device.lost.then((info) => {
      if (info.reason !== 'destroyed') {
        console.warn(`[wgsl-engine] GPU device lost (${info.reason}): ${info.message}`);
      }
    });

    if (this.canvas) {
      const context = this.canvas.getContext('webgpu');
      if (!context) {
        throw new Error('[wgsl-engine] Failed to acquire a WebGPU canvas context.');
      }
      this.format = navigator.gpu.getPreferredCanvasFormat();
      context.configure({
        device,
        format: this.format,
        alphaMode: this.options.alphaMode ?? 'opaque',
      });
      this.context = context;
    }

    this.initialized = true;
    return this;
  }

  getClearColor(): GPUColor {
    return this.clearColor;
  }

  setClearColor(color: GPUColor): void {
    this.clearColor = color;
  }

  /** Texture view of the canvas for the current frame. Only valid when the engine has a canvas. */
  getCurrentTextureView(): GPUTextureView {
    if (!this.context) {
      throw new Error('[wgsl-engine] Engine has no canvas surface; pass `canvas` to the Engine constructor.');
    }
    return this.context.getCurrentTexture().createView();
  }

  /**
   * Resizes the canvas backing store to its CSS size times the device pixel
   * ratio (capped at `maxPixelRatio`). Returns true when the size changed.
   */
  resizeToDisplaySize(maxPixelRatio = 2): boolean {
    if (!(this.canvas instanceof HTMLCanvasElement)) return false;
    // clientWidth/clientHeight exclude borders, unlike getBoundingClientRect().
    const cssWidth = this.canvas.clientWidth;
    const cssHeight = this.canvas.clientHeight;
    if (cssWidth === 0 || cssHeight === 0) return false;
    const dpr = Math.min(window.devicePixelRatio || 1, maxPixelRatio);
    const width = Math.max(1, Math.round(cssWidth * dpr));
    const height = Math.max(1, Math.round(cssHeight * dpr));
    if (this.canvas.width === width && this.canvas.height === height) return false;
    this.canvas.width = width;
    this.canvas.height = height;
    return true;
  }

  /** Clears the canvas to the current clear color. */
  clear(color?: GPUColor): void {
    if (color) this.clearColor = color;
    const encoder = this.device.createCommandEncoder({ label: 'wgsl-engine:clear' });
    const pass = encoder.beginRenderPass({
      label: 'wgsl-engine:clear-pass',
      colorAttachments: [
        {
          view: this.getCurrentTextureView(),
          clearValue: this.clearColor,
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  destroy(): void {
    this.context?.unconfigure();
    this.context = null;
    if (this.ownsDevice) this.device?.destroy();
    this.initialized = false;
  }
}

async function acquireDevice(options: EngineOptions): Promise<{ device: GPUDevice; owned: boolean }> {
  if (options.device) {
    return { device: options.device, owned: false };
  }
  if (!Engine.isSupported()) {
    throw new Error(
      'WebGPU is not available in this browser. Use a recent desktop Chrome/Edge (113+), Firefox (141+) or Safari (26+), and serve the page over https:// or localhost.',
    );
  }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: options.powerPreference });
  if (!adapter) {
    throw new Error(
      'WebGPU is available, but no GPU adapter could be acquired (the GPU may be blocklisted or disabled).',
    );
  }
  const requiredFeatures: GPUFeatureName[] = [];
  if (options.timestampQuery && adapter.features?.has('timestamp-query')) {
    requiredFeatures.push('timestamp-query');
  }
  const device = await adapter.requestDevice({
    label: options.label ?? 'wgsl-engine',
    requiredFeatures,
  });
  return { device, owned: true };
}
