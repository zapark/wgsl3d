export interface TextureOptions {
  /** Magnification filter. Defaults to `'linear'`. */
  magFilter?: GPUFilterMode;
  /** Minification filter within a mip level. Defaults to `'linear'`. */
  minFilter?: GPUFilterMode;
  /**
   * Allocates a full mipmap chain and enables mip filtering. WebGPU generates
   * levels with WGSL blit passes on first use; the WebGL backend calls
   * `generateMipmap`. Defaults to `false` (single level).
   */
  generateMipmaps?: boolean;
  /** Filter between mip levels when `generateMipmaps` is enabled. Defaults to `'linear'`. */
  mipmapFilter?: GPUFilterMode;
  /**
   * Requested anisotropic filtering (positive integer). Only effective when
   * mipmaps are enabled and `magFilter`, `minFilter` and `mipmapFilter` are all
   * `'linear'`; clamped to the device's `maxSamplerAnisotropy` on WebGPU.
   * Defaults to `1`.
   */
  maxAnisotropy?: number;
  /** Horizontal wrap mode. Defaults to `'repeat'`. */
  addressModeU?: GPUAddressMode;
  /** Vertical wrap mode. Defaults to `'repeat'`. */
  addressModeV?: GPUAddressMode;
  /** Flip rows on upload from an external source. Defaults to `false`. */
  flipY?: boolean;
  label?: string;
}

const TEXTURE_FORMAT: GPUTextureFormat = 'rgba8unorm';
const BYTES_PER_PIXEL = 4;

function mipLevelCountFor(width: number, height: number): number {
  let size = Math.max(width, height);
  let levels = 1;
  while (size > 1) {
    size = Math.floor(size / 2);
    levels++;
  }
  return levels;
}

/**
 * RGBA8 2D texture paired with the sampler materials bind it with. Texels are
 * sampled as stored (display-referred values, no sRGB decode), matching how the
 * engine treats colors and vertex colors. Created with STORAGE_BINDING as well,
 * so compute shaders can write the texture through a `texture_storage_2d`
 * binding before materials sample it.
 *
 * With `generateMipmaps` set, `Renderer` fills the remaining mip levels via
 * `MipmapGenerator` the first time the texture is bound; `WebGLRenderer` calls
 * `generateMipmap` when uploading.
 *
 * Pass `device` to create WebGPU resources, or `null` to keep the texture
 * device-neutral for `WebGLRenderer`: pixel bytes stay in `pixels` on the CPU
 * and no GPU texture/sampler is allocated.
 */
export class Texture {
  readonly texture: GPUTexture | null;
  readonly view: GPUTextureView | null;
  readonly sampler: GPUSampler | null;
  readonly width: number;
  readonly height: number;
  readonly format: GPUTextureFormat = TEXTURE_FORMAT;
  readonly magFilter: GPUFilterMode;
  readonly minFilter: GPUFilterMode;
  readonly generateMipmaps: boolean;
  readonly mipmapFilter: GPUFilterMode;
  /** Effective anisotropy baked into the sampler; `1` unless mipmaps and all-linear filters are enabled. */
  readonly maxAnisotropy: number;
  /** Allocated mip levels (`1` when `generateMipmaps` is disabled). */
  readonly mipLevelCount: number;
  readonly addressModeU: GPUAddressMode;
  readonly addressModeV: GPUAddressMode;
  /**
   * Tightly packed RGBA8 pixels (top row first) for the WebGL fallback, or
   * `null` when created from an external source with a GPUDevice (only the GPU
   * texture holds the data in that case).
   */
  readonly pixels: Uint8Array | null;
  /** Whether rows should be flipped when uploaded to WebGL (`fromSource` with `flipY`). */
  readonly flipY: boolean;

  private constructor(
    device: GPUDevice | null,
    width: number,
    height: number,
    options: TextureOptions,
    pixels: Uint8Array | null,
    flipY: boolean,
    label?: string,
  ) {
    this.width = width;
    this.height = height;
    this.magFilter = options.magFilter ?? 'linear';
    this.minFilter = options.minFilter ?? 'linear';
    this.generateMipmaps = options.generateMipmaps ?? false;
    this.mipmapFilter = options.mipmapFilter ?? 'linear';
    const requestedAnisotropy = options.maxAnisotropy ?? 1;
    if (!Number.isInteger(requestedAnisotropy) || requestedAnisotropy < 1) {
      throw new Error(`[wgsl-engine] Texture maxAnisotropy must be a positive integer, got ${requestedAnisotropy}.`);
    }
    this.mipLevelCount = this.generateMipmaps ? mipLevelCountFor(width, height) : 1;
    // WebGPU rejects maxAnisotropy > 1 unless every filter is linear, so the
    // effective value falls back to 1 instead of failing validation.
    const linearFilters =
      this.magFilter === 'linear' && this.minFilter === 'linear' && this.mipmapFilter === 'linear';
    let anisotropy = this.generateMipmaps && linearFilters ? requestedAnisotropy : 1;
    const limit = (device?.limits as { maxSamplerAnisotropy?: number } | undefined)?.maxSamplerAnisotropy;
    if (anisotropy > 1 && typeof limit === 'number' && limit >= 1) {
      anisotropy = Math.min(anisotropy, limit);
    }
    this.maxAnisotropy = anisotropy;
    this.addressModeU = options.addressModeU ?? 'repeat';
    this.addressModeV = options.addressModeV ?? 'repeat';
    this.pixels = pixels;
    this.flipY = flipY;
    if (device) {
      this.texture = device.createTexture({
        label: label ? `${label}:texture` : undefined,
        size: [width, height],
        mipLevelCount: this.mipLevelCount,
        format: this.format,
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.STORAGE_BINDING,
      });
      this.view = this.texture.createView();
      const samplerDescriptor: GPUSamplerDescriptor = {
        label: label ? `${label}:sampler` : undefined,
        magFilter: this.magFilter,
        minFilter: this.minFilter,
        addressModeU: this.addressModeU,
        addressModeV: this.addressModeV,
      };
      if (this.generateMipmaps) samplerDescriptor.mipmapFilter = this.mipmapFilter;
      if (this.maxAnisotropy > 1) samplerDescriptor.maxAnisotropy = this.maxAnisotropy;
      this.sampler = device.createSampler(samplerDescriptor);
    } else {
      this.texture = null;
      this.view = null;
      this.sampler = null;
    }
  }

  /** Uploads tightly packed RGBA8 pixels (`width * height * 4` bytes, top row first). */
  static fromData(
    device: GPUDevice | null,
    data: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number,
    options: TextureOptions = {},
  ): Texture {
    assertSize(width, height);
    const bytesPerRow = width * BYTES_PER_PIXEL;
    const expected = bytesPerRow * height;
    if (data.byteLength < expected) {
      throw new Error(
        `[wgsl-engine] Texture data is too small: expected ${expected} bytes for ${width}x${height} RGBA8, got ${data.byteLength}.`,
      );
    }
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const pixels = bytes.slice(0, expected);
    const texture = new Texture(device, width, height, options, pixels, false, options.label);
    if (device) {
      device.queue.writeTexture(
        { texture: texture.texture! },
        bytes.subarray(0, expected),
        { bytesPerRow, rowsPerImage: height },
        { width, height },
      );
    }
    return texture;
  }

  /** Copies an image source (ImageBitmap, HTMLImageElement, canvas, ImageData, video frame) into a new texture. */
  static fromSource(
    device: GPUDevice | null,
    source: GPUCopyExternalImageSource,
    options: TextureOptions = {},
  ): Texture {
    const { width, height } = resolveSourceSize(source);
    assertSize(width, height);
    const flipY = options.flipY ?? false;
    if (!device) {
      const pixels = readSourcePixels(source, width, height);
      return new Texture(null, width, height, options, pixels, flipY, options.label);
    }
    const texture = new Texture(device, width, height, options, null, flipY, options.label);
    device.queue.copyExternalImageToTexture(
      { source, flipY },
      { texture: texture.texture! },
      { width, height },
    );
    return texture;
  }

  destroy(): void {
    this.texture?.destroy();
  }
}

/** Fetches an image URL and uploads it as a texture. The temporary bitmap is closed after upload. */
export async function loadTexture(
  device: GPUDevice | null,
  url: string,
  options: TextureOptions = {},
): Promise<Texture> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`[wgsl-engine] Failed to load texture "${url}" (HTTP ${response.status}).`);
  }
  const bitmap = await createImageBitmap(await response.blob());
  try {
    return Texture.fromSource(device, bitmap, options);
  } finally {
    bitmap.close();
  }
}

function assertSize(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`[wgsl-engine] Texture size must be positive integers, got ${width}x${height}.`);
  }
}

function resolveSourceSize(source: GPUCopyExternalImageSource): { width: number; height: number } {
  if ('videoWidth' in source && typeof source.videoWidth === 'number' && source.videoWidth > 0) {
    return { width: source.videoWidth, height: source.videoHeight };
  }
  if ('displayWidth' in source) {
    return { width: Number(source.displayWidth), height: Number(source.displayHeight) };
  }
  if ('width' in source && 'height' in source) {
    return { width: Number(source.width), height: Number(source.height) };
  }
  throw new Error('[wgsl-engine] Cannot determine texture dimensions from the given source.');
}

function readSourcePixels(source: GPUCopyExternalImageSource, width: number, height: number): Uint8Array {
  let canvas: OffscreenCanvas | HTMLCanvasElement;
  if (typeof OffscreenCanvas !== 'undefined') {
    canvas = new OffscreenCanvas(width, height);
  } else if (typeof document !== 'undefined') {
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
  } else {
    throw new Error('[wgsl-engine] Cannot read texture pixels without OffscreenCanvas or document in this environment.');
  }
  const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  if (!context) {
    throw new Error('[wgsl-engine] Failed to acquire a 2D canvas context to read texture pixels.');
  }
  context.drawImage(source as unknown as CanvasImageSource, 0, 0, width, height);
  const image = context.getImageData(0, 0, width, height);
  return new Uint8Array(image.data);
}
