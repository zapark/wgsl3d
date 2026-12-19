export interface RenderTargetOptions {
  width: number;
  height: number;
  /** Attachment format the renderer draws into. Defaults to `rgba8unorm`. */
  format?: GPUTextureFormat;
  /**
   * Back the color view with an sRGB-format texture while rendering through a
   * raw unorm view. Shader output bytes stay untouched (display-referred
   * values), but sampling the texture's default view decodes sRGB to linear in
   * hardware. Supported for `rgba8unorm` and `bgra8unorm`.
   */
  srgb?: boolean;
  label?: string;
}

// Matches the Renderer's main-pass depth attachment so materials with custom
// stencil state can also draw into a RenderTarget.
const DEPTH_FORMAT: GPUTextureFormat = 'depth24plus-stencil8';
const SRGB_STORAGE_FORMATS: Partial<Record<GPUTextureFormat, GPUTextureFormat>> = {
  rgba8unorm: 'rgba8unorm-srgb',
  bgra8unorm: 'bgra8unorm-srgb',
};

/**
 * Offscreen color + depth surfaces the Renderer can draw into instead of the
 * canvas swapchain. The color texture is sampleable (`TEXTURE_BINDING`) so it
 * can be consumed directly as a texture by another host (e.g. three.js).
 */
export class RenderTarget {
  readonly device: GPUDevice;
  readonly format: GPUTextureFormat;
  readonly label: string;

  private readonly srgbStorageFormat: GPUTextureFormat | null;
  private colorTexture: GPUTexture;
  private colorView: GPUTextureView;
  private depthTexture: GPUTexture;
  private depthView: GPUTextureView;
  private currentWidth: number;
  private currentHeight: number;

  constructor(device: GPUDevice, options: RenderTargetOptions) {
    assertSize(options.width, options.height);
    this.device = device;
    this.format = options.format ?? 'rgba8unorm';
    this.label = options.label ?? 'wgsl-engine:render-target';
    this.srgbStorageFormat = options.srgb ? resolveSrgbStorageFormat(this.format) : null;
    this.currentWidth = options.width;
    this.currentHeight = options.height;

    const surfaces = this.createSurfaces(options.width, options.height);
    this.colorTexture = surfaces.colorTexture;
    this.colorView = surfaces.colorView;
    this.depthTexture = surfaces.depthTexture;
    this.depthView = surfaces.depthView;
  }

  get width(): number {
    return this.currentWidth;
  }

  get height(): number {
    return this.currentHeight;
  }

  /** Color texture; recreated on resize, so re-read it after calling `resize()`. */
  get texture(): GPUTexture {
    return this.colorTexture;
  }

  get view(): GPUTextureView {
    return this.colorView;
  }

  get depthTextureView(): GPUTextureView {
    return this.depthView;
  }

  /** Recreates the surfaces when the size differs. Returns true when resized. */
  resize(width: number, height: number): boolean {
    assertSize(width, height);
    if (width === this.currentWidth && height === this.currentHeight) return false;

    this.destroySurfaces();
    this.currentWidth = width;
    this.currentHeight = height;
    const surfaces = this.createSurfaces(width, height);
    this.colorTexture = surfaces.colorTexture;
    this.colorView = surfaces.colorView;
    this.depthTexture = surfaces.depthTexture;
    this.depthView = surfaces.depthView;
    return true;
  }

  destroy(): void {
    this.destroySurfaces();
  }

  private createSurfaces(width: number, height: number): {
    colorTexture: GPUTexture;
    colorView: GPUTextureView;
    depthTexture: GPUTexture;
    depthView: GPUTextureView;
  } {
    const colorTexture = this.device.createTexture({
      label: `${this.label}:color`,
      size: [width, height],
      format: this.srgbStorageFormat ?? this.format,
      ...(this.srgbStorageFormat ? { viewFormats: [this.format] } : {}),
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    const depthTexture = this.device.createTexture({
      label: `${this.label}:depth`,
      size: [width, height],
      format: DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    return {
      colorTexture,
      colorView: this.srgbStorageFormat ? colorTexture.createView({ format: this.format }) : colorTexture.createView(),
      depthTexture,
      depthView: depthTexture.createView(),
    };
  }

  private destroySurfaces(): void {
    this.colorTexture.destroy();
    this.depthTexture.destroy();
  }
}

function assertSize(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error(`[wgsl-engine] RenderTarget size must be positive integers, got ${width}x${height}.`);
  }
}

function resolveSrgbStorageFormat(format: GPUTextureFormat): GPUTextureFormat {
  const storageFormat = SRGB_STORAGE_FORMATS[format];
  if (!storageFormat) {
    throw new Error(
      `[wgsl-engine] RenderTarget option "srgb" requires a format with an sRGB counterpart (rgba8unorm or bgra8unorm), got "${format}".`,
    );
  }
  return storageFormat;
}
