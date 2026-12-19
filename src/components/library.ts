// Component library: template registry, parameter variant cache and Nanite scene assembly.
import { NANITE_MAX_TYPES } from '../core/nanite/gpu/constants';
import type { NaniteInstanceSource, NaniteTypeSource } from '../core/nanite/gpu/pack';
import type { NaniteRendererOptions, NaniteTextures } from '../core/nanite/gpu/NaniteRenderer';
import {
  hashParamValues,
  normalizeColorHex,
  resolveParamValues,
  sanitizeParamOverrides,
  validateComponentTextureSize,
} from './params';
import {
  DEFAULT_COMPONENT_TEXTURE_SIZE,
  type ComponentBuildOptions,
  type ComponentBuildResult,
  type ComponentInstance,
  type ComponentParams,
  type ComponentPlacement,
  type ComponentTemplate,
  type ParamSpec,
} from './types';

export interface ComponentLibraryOptions {
  /** Maximum cached build variants (LRU eviction). Defaults to 64. */
  maxCacheEntries?: number;
  /** Texture size used when `build` / `buildNaniteScene` omits one. Defaults to 64. */
  textureSize?: number;
}

export interface ComponentLibraryStats {
  templates: number;
  /** Variants currently held in the build cache. */
  variants: number;
  /** Template builds performed (cache misses). */
  builds: number;
  cacheHits: number;
  evictions: number;
}

export interface ComponentVariantRef {
  /** Cache key: `templateId@version#paramsHash@textureSize`. */
  key: string;
  templateId: string;
  templateVersion: number;
  templateName: string;
  params: ComponentParams;
  /** Index in `ComponentScene.types` and in the GPU texture-array layers. */
  typeIndex: number;
  layer: number;
  result: ComponentBuildResult;
}

export interface BuildComponentSceneOptions {
  textureSize?: number;
  errorThreshold?: number;
  maxDistance?: number;
  shadow?: { enabled?: boolean; tauMultiplier?: number };
  label?: string;
  /** When set, creates GPU 2d-array textures for the variant layers and fills `rendererOptions`. */
  device?: GPUDevice;
  /** When set (without `device`), reuses caller-owned textures and fills `rendererOptions`. */
  textures?: NaniteTextures;
}

/** Packed component scene ready for `NaniteRenderer` (plus CPU fallback metadata). */
export interface ComponentScene {
  /** One `NaniteTypeSource` per distinct `templateId + resolved params` variant (capped at 64). */
  types: NaniteTypeSource[];
  /** One `NaniteInstanceSource` per input instance, in input order. */
  instances: NaniteInstanceSource[];
  variants: ComponentVariantRef[];
  /** One RGBA layer per variant (`variants[i]` is layer `i`). */
  barkLayers: Uint8Array[];
  leafLayers: Uint8Array[];
  textureSize: number;
  /** Variant index for every original instance. */
  instanceVariant: number[];
  /** Resolved parameters for every original instance. */
  resolvedParams: ComponentParams[];
  /** Ready `NaniteRendererOptions` when a device or textures were supplied. */
  rendererOptions: NaniteRendererOptions | null;
  /** GPU textures created for this scene when `device` was supplied (owned by the caller). */
  textures: NaniteTextures | null;
}

interface VariantCacheEntry {
  result: ComponentBuildResult;
  params: ComponentParams;
  textureSize: number;
}

function variantKeyOf(
  templateId: string,
  version: number,
  specs: readonly ParamSpec[],
  params: ComponentParams,
  textureSize: number,
): string {
  return `${templateId}@${version}#${hashParamValues(specs, params)}@${textureSize}`;
}

function validateTemplate<P extends object>(template: ComponentTemplate<P>): void {
  if (typeof template.id !== 'string' || template.id.trim() === '') {
    throw new Error('[wgsl-engine] Component template requires a non-empty string id.');
  }
  if (!Number.isInteger(template.version) || template.version < 1) {
    throw new Error(`[wgsl-engine] Component template '${template.id}' version must be a positive integer.`);
  }
  if (!Array.isArray(template.params)) {
    throw new Error(`[wgsl-engine] Component template '${template.id}' requires a params array.`);
  }
  const seen = new Set<string>();
  for (const spec of template.params) {
    if (typeof spec.key !== 'string' || spec.key.trim() === '') {
      throw new Error(`[wgsl-engine] Component template '${template.id}' has a parameter without a key.`);
    }
    if (seen.has(spec.key)) {
      throw new Error(`[wgsl-engine] Component template '${template.id}' declares parameter '${spec.key}' twice.`);
    }
    seen.add(spec.key);
    if (spec.kind === 'number' || spec.kind === 'integer') {
      if (!(spec.min <= spec.max)) {
        throw new Error(`[wgsl-engine] Component template '${template.id}' parameter '${spec.key}' has min > max.`);
      }
      if (!Number.isFinite(spec.min) || !Number.isFinite(spec.max) || !Number.isFinite(spec.default)) {
        throw new Error(`[wgsl-engine] Component template '${template.id}' parameter '${spec.key}' has a non-finite bound.`);
      }
      if (spec.default < spec.min || spec.default > spec.max) {
        throw new Error(`[wgsl-engine] Component template '${template.id}' parameter '${spec.key}' default is outside [min, max].`);
      }
    } else if (spec.kind === 'select') {
      if (!spec.options.some((option: { value: string; label: string }) => option.value === spec.default)) {
        throw new Error(`[wgsl-engine] Component template '${template.id}' select '${spec.key}' default is not an option.`);
      }
    } else if (spec.kind === 'color') {
      if (normalizeColorHex(spec.default) === null) {
        throw new Error(`[wgsl-engine] Component template '${template.id}' color '${spec.key}' default is not a hex color.`);
      }
    }
  }
  const defaults = template.defaults as unknown as Record<string, unknown>;
  for (const spec of template.params) {
    if (!Object.prototype.hasOwnProperty.call(defaults, spec.key)) {
      throw new Error(`[wgsl-engine] Component template '${template.id}' defaults are missing parameter '${spec.key}'.`);
    }
  }
}

/** Creates filterable `2d-array` RGBA8 textures with one layer per variant. */
export function createComponentTextureArrays(
  device: GPUDevice,
  barkLayers: readonly Uint8Array[],
  leafLayers: readonly Uint8Array[],
  textureSize: number,
  label = 'wgsl-engine:components',
): NaniteTextures {
  const size = validateComponentTextureSize(textureSize);
  if (barkLayers.length === 0) {
    throw new Error('[wgsl-engine] createComponentTextureArrays requires at least one layer.');
  }
  if (barkLayers.length !== leafLayers.length) {
    throw new Error(
      `[wgsl-engine] Bark (${barkLayers.length}) and leaf (${leafLayers.length}) layer counts must match.`,
    );
  }
  const expectedBytes = size * size * 4;
  const checkLayers = (name: string, layers: readonly Uint8Array[]): void => {
    for (let i = 0; i < layers.length; i++) {
      if (layers[i].byteLength !== expectedBytes) {
        throw new Error(
          `[wgsl-engine] ${name} layer ${i} has ${layers[i].byteLength} bytes, expected ${expectedBytes} for ${size}x${size} RGBA.`,
        );
      }
    }
  };
  checkLayers('bark', barkLayers);
  checkLayers('leaf', leafLayers);

  const createLayerTexture = (name: string, layers: readonly Uint8Array[]): GPUTexture => {
    const texture = device.createTexture({
      label: `${label}:${name}`,
      size: { width: size, height: size, depthOrArrayLayers: layers.length },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    for (let layer = 0; layer < layers.length; layer++) {
      device.queue.writeTexture(
        { texture, origin: { x: 0, y: 0, z: layer } },
        layers[layer],
        { offset: 0, bytesPerRow: size * 4, rowsPerImage: size },
        { width: size, height: size, depthOrArrayLayers: 1 },
      );
    }
    return texture;
  };

  const bark = createLayerTexture('bark', barkLayers);
  try {
    const leaf = createLayerTexture('leaf', leafLayers);
    return { bark, leaf };
  } catch (error) {
    bark.destroy();
    throw error;
  }
}

/**
 * Registry of component templates with a bounded LRU build cache. Variants are
 * keyed by `templateId@version`, canonical parameter hash and texture size, so
 * repeated parameters (and the same template in many instances) share one DAG.
 */
export class ComponentLibrary {
  private readonly templates = new Map<string, ComponentTemplate<object>>();
  private readonly cache = new Map<string, VariantCacheEntry>();
  private readonly instanceCounters = new Map<string, number>();
  private readonly maxCacheEntries: number;
  private readonly defaultTextureSize: number;
  private buildCount = 0;
  private cacheHitCount = 0;
  private evictionCount = 0;

  constructor(options: ComponentLibraryOptions = {}) {
    const maxCacheEntries = options.maxCacheEntries ?? 64;
    if (!Number.isInteger(maxCacheEntries) || maxCacheEntries < 1) {
      throw new Error(`[wgsl-engine] ComponentLibrary maxCacheEntries must be a positive integer, got ${String(maxCacheEntries)}.`);
    }
    this.maxCacheEntries = maxCacheEntries;
    this.defaultTextureSize = validateComponentTextureSize(
      options.textureSize ?? DEFAULT_COMPONENT_TEXTURE_SIZE,
      'library textureSize',
    );
  }

  /** Registers a template; duplicate ids throw. Returns `this` for chaining. */
  register<P extends object>(template: ComponentTemplate<P>): this {
    validateTemplate(template);
    if (this.templates.has(template.id)) {
      throw new Error(`[wgsl-engine] Component template '${template.id}' is already registered.`);
    }
    this.templates.set(template.id, template as unknown as ComponentTemplate<object>);
    return this;
  }

  /** Returns a registered template typed by the caller, or undefined. */
  get<P extends object = ComponentParams>(templateId: string): ComponentTemplate<P> | undefined {
    return this.templates.get(templateId) as unknown as ComponentTemplate<P> | undefined;
  }

  has(templateId: string): boolean {
    return this.templates.has(templateId);
  }

  /** Lists registered templates, optionally filtered by category. */
  list(category?: string): ComponentTemplate<object>[] {
    const all = Array.from(this.templates.values());
    return category === undefined ? all : all.filter((template) => template.category === category);
  }

  get stats(): ComponentLibraryStats {
    return {
      templates: this.templates.size,
      variants: this.cache.size,
      builds: this.buildCount,
      cacheHits: this.cacheHitCount,
      evictions: this.evictionCount,
    };
  }

  clearCache(): void {
    this.cache.clear();
  }

  /** Resolves template defaults + overrides into a full canonical parameter object. */
  resolveParams<P extends object = ComponentParams>(templateId: string, params?: Partial<P> | P): P {
    const template = this.requireTemplate(templateId);
    return resolveParamValues<P>(template.params, params as Record<string, unknown> | undefined);
  }

  /** Cache key for a variant without building it. */
  variantKey<P extends object = ComponentParams>(
    templateId: string,
    params?: Partial<P> | P,
    options?: ComponentBuildOptions,
  ): string {
    const template = this.requireTemplate(templateId);
    const resolved = resolveParamValues<ComponentParams>(
      template.params,
      params as Record<string, unknown> | undefined,
    );
    const textureSize = validateComponentTextureSize(
      options?.textureSize ?? this.defaultTextureSize,
      'textureSize',
    );
    return variantKeyOf(template.id, template.version, template.params, resolved, textureSize);
  }

  /** Creates an instance with cloned placement fields and sanitized partial parameter overrides. */
  createInstance<P extends object = ComponentParams>(
    templateId: string,
    placement: ComponentPlacement<P> = {},
  ): ComponentInstance<P> {
    const template = this.requireTemplate(templateId);
    const next = (this.instanceCounters.get(templateId) ?? 0) + 1;
    this.instanceCounters.set(templateId, next);
    const instance: ComponentInstance<P> = {
      id: placement.id ?? `${templateId}-${next}`,
      templateId,
      templateVersion: template.version,
      position: placement.position
        ? [placement.position[0], placement.position[1], placement.position[2]]
        : [0, 0, 0],
      rotationY: placement.rotationY ?? 0,
      scale: placement.scale ?? 1,
    };
    if (placement.name !== undefined) instance.name = placement.name;
    if (placement.tint !== undefined) {
      instance.tint = [placement.tint[0], placement.tint[1], placement.tint[2]];
    }
    const params = sanitizeParamOverrides<P>(
      template.params,
      placement.params as Record<string, unknown> | undefined,
    );
    if (params !== undefined) instance.params = params;
    if (placement.tags !== undefined) instance.tags = [...placement.tags];
    return instance;
  }

  /**
   * Builds (or returns a cached) component variant. Cache key includes the
   * template id, version, canonical parameter hash and texture size.
   */
  build<P extends object = ComponentParams>(
    templateId: string,
    params?: Partial<P> | P,
    options?: ComponentBuildOptions,
  ): ComponentBuildResult {
    const template = this.requireTemplate(templateId);
    const resolved = resolveParamValues<ComponentParams>(
      template.params,
      params as Record<string, unknown> | undefined,
    );
    const textureSize = validateComponentTextureSize(
      options?.textureSize ?? this.defaultTextureSize,
      'textureSize',
    );
    const key = variantKeyOf(template.id, template.version, template.params, resolved, textureSize);
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      this.cacheHitCount++;
      return cached.result;
    }
    const result = template.build(resolved as object, { ...options, textureSize });
    if (result.textureSize !== textureSize) {
      throw new Error(
        `[wgsl-engine] Component template '${template.id}' returned textureSize ${String(result.textureSize)}, expected ${textureSize}.`,
      );
    }
    if (result.barkTexture.byteLength !== textureSize * textureSize * 4 || result.leafTexture.byteLength !== textureSize * textureSize * 4) {
      throw new Error(
        `[wgsl-engine] Component template '${template.id}' returned texture layers that do not match textureSize ${textureSize}.`,
      );
    }
    this.cache.set(key, { result, params: resolved, textureSize });
    this.buildCount++;
    if (this.cache.size > this.maxCacheEntries) {
      const keys = Array.from(this.cache.keys());
      const remove = this.cache.size - this.maxCacheEntries;
      for (let i = 0; i < remove; i++) {
        this.cache.delete(keys[i]);
        this.evictionCount++;
      }
    }
    return result;
  }

  /**
   * Groups instances by template id + resolved parameters into shared Nanite
   * types, packs one GPU instance per input instance and optionally creates
   * the per-variant texture-array layers. Throws when variants exceed
   * `NANITE_MAX_TYPES` (64).
   */
  buildNaniteScene(
    instances: readonly ComponentInstance[],
    options: BuildComponentSceneOptions = {},
  ): ComponentScene {
    const textureSize = validateComponentTextureSize(
      options.textureSize ?? this.defaultTextureSize,
      'textureSize',
    );
    const resolvedParams: ComponentParams[] = [];
    const instanceVariant: number[] = [];
    const groupByKey = new Map<string, number>();
    const groupTemplateIds: string[] = [];
    const groupParams: ComponentParams[] = [];
    const groupKeys: string[] = [];

    for (let i = 0; i < instances.length; i++) {
      const instance = instances[i];
      const template = this.requireTemplate(instance.templateId);
      const params = resolveParamValues<ComponentParams>(
        template.params,
        instance.params as Record<string, unknown> | undefined,
      );
      const hash = hashParamValues(template.params, params);
      const groupKey = `${template.id}@${template.version}#${hash}`;
      resolvedParams.push(params);
      let variantIndex = groupByKey.get(groupKey);
      if (variantIndex === undefined) {
        variantIndex = groupTemplateIds.length;
        groupByKey.set(groupKey, variantIndex);
        groupTemplateIds.push(template.id);
        groupParams.push(params);
        groupKeys.push(groupKey);
      }
      instanceVariant.push(variantIndex);
    }

    if (groupTemplateIds.length > NANITE_MAX_TYPES) {
      throw new Error(
        `[wgsl-engine] buildNaniteScene produced ${groupTemplateIds.length} component variants, ` +
          `exceeding NANITE_MAX_TYPES (${NANITE_MAX_TYPES}). Share parameters across instances or split the scene.`,
      );
    }

    const types: NaniteTypeSource[] = [];
    const variants: ComponentVariantRef[] = [];
    const barkLayers: Uint8Array[] = [];
    const leafLayers: Uint8Array[] = [];
    for (let i = 0; i < groupTemplateIds.length; i++) {
      const templateId = groupTemplateIds[i];
      const template = this.requireTemplate(templateId);
      const result = this.build(templateId, groupParams[i], { textureSize });
      types.push({
        dag: result.dag,
        name: `${template.name}#${i + 1}`,
        height: result.height,
        barkLayer: i,
        leafLayer: i,
        color: [1, 1, 1],
      });
      variants.push({
        key: `${groupKeys[i]}@${textureSize}`,
        templateId,
        templateVersion: template.version,
        templateName: template.name,
        params: { ...groupParams[i] },
        typeIndex: i,
        layer: i,
        result,
      });
      barkLayers.push(result.barkTexture);
      leafLayers.push(result.leafTexture);
    }

    const packedInstances: NaniteInstanceSource[] = instances.map((instance, i) => {
      const source: NaniteInstanceSource = {
        x: instance.position[0],
        y: instance.position[1],
        z: instance.position[2],
        scale: instance.scale,
        yaw: instance.rotationY,
        type: instanceVariant[i],
        user: 0,
      };
      if (instance.tint !== undefined) source.tint = instance.tint;
      return source;
    });

    if (options.textures && !options.device && variants.length > 0) {
      const barkLayersGpu = options.textures.bark.depthOrArrayLayers;
      const leafLayersGpu = options.textures.leaf.depthOrArrayLayers;
      if (barkLayersGpu < variants.length || leafLayersGpu < variants.length) {
        throw new Error(
          `[wgsl-engine] Component scene needs ${variants.length} texture layers, ` +
            `but textures have bark=${barkLayersGpu}, leaf=${leafLayersGpu}.`,
        );
      }
    }

    let textures: NaniteTextures | null = options.textures ?? null;
    if (options.device && variants.length > 0) {
      textures = createComponentTextureArrays(
        options.device,
        barkLayers,
        leafLayers,
        textureSize,
        options.label ?? 'wgsl-engine:components',
      );
    }

    const rendererOptions: NaniteRendererOptions | null =
      textures && variants.length > 0
        ? {
            types,
            instances: packedInstances,
            textures,
            ...(options.errorThreshold !== undefined ? { errorThreshold: options.errorThreshold } : {}),
            ...(options.maxDistance !== undefined ? { maxDistance: options.maxDistance } : {}),
            ...(options.shadow !== undefined ? { shadow: options.shadow } : {}),
            ...(options.label !== undefined ? { label: options.label } : {}),
          }
        : null;

    return {
      types,
      instances: packedInstances,
      variants,
      barkLayers,
      leafLayers,
      textureSize,
      instanceVariant,
      resolvedParams,
      rendererOptions,
      textures,
    };
  }

  private requireTemplate(templateId: string): ComponentTemplate<object> {
    const template = this.templates.get(templateId);
    if (!template) {
      const known = Array.from(this.templates.keys()).join(', ') || '(none)';
      throw new Error(
        `[wgsl-engine] Unknown component template '${templateId}'. Registered templates: ${known}.`,
      );
    }
    return template;
  }
}
