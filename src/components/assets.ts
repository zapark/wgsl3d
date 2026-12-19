// Offline component asset packs: bake templates' variants (`.wgnm` model, RGBA texture layers, PNG thumbnail)
// into a manifest + file map, then turn a manifest back into ready-to-use component templates in the browser.
import { buildCoarseDagFromNanite } from '../core/nanite/build';
import { decodeNaniteModel, encodeNaniteModel } from '../core/nanite/model';
import type { NaniteBounds } from '../core/nanite/types';
import { gunzipBytes, gzipBytes } from '../core/offline/gzip';
import { encodePng } from '../core/offline/png';
import {
  hashParamValues,
  resolveParamValues,
  validateComponentTextureSize,
} from './params';
import { renderComponentThumbnail } from './thumbnail';
import {
  DEFAULT_COMPONENT_TEXTURE_SIZE,
  type ComponentBuildResult,
  type ComponentBuildStats,
  type ComponentParams,
  type ComponentTemplate,
  type ParamSpec,
  type ParamValue,
} from './types';

export const COMPONENT_ASSET_MANIFEST_FORMAT = 'wgsl-component-assets';
export const COMPONENT_ASSET_MANIFEST_VERSION = 1;

export interface ComponentTemplateEntry {
  id: string;
  version: number;
  name: string;
  category: string;
  description: string;
  params: ParamSpec[];
  defaults: Record<string, ParamValue>;
}

export interface ComponentAssetVariantEntry {
  /** Same key format as `ComponentLibrary.variantKey`: `${templateId}@${version}#${paramsHash}@${textureSize}`. */
  key: string;
  templateId: string;
  templateVersion: number;
  label?: string;
  params: Record<string, ParamValue>;
  paramsHash: string;
  textureSize: number;
  thumbnailSize: number;
  modelFile: string;
  barkFile: string;
  leafFile: string;
  thumbnailFile: string;
  /** Raw (decoded) byte sizes. */
  modelBytes: number;
  barkBytes: number;
  leafBytes: number;
  thumbnailBytes: number;
  /** Stored (possibly gzipped) byte sizes. */
  modelStoredBytes: number;
  barkStoredBytes: number;
  leafStoredBytes: number;
  thumbnailStoredBytes: number;
  /** FNV-1a hashes of the raw bytes. */
  modelHash: string;
  barkHash: string;
  leafHash: string;
  thumbnailHash: string;
  compression: 'gzip' | 'none';
  stats: ComponentBuildStats;
  height: number;
  bounds: NaniteBounds;
}

export interface ComponentAssetManifest {
  format: typeof COMPONENT_ASSET_MANIFEST_FORMAT;
  version: number;
  generator: string;
  generatedAt: string;
  compression: 'gzip' | 'none';
  templates: ComponentTemplateEntry[];
  variants: ComponentAssetVariantEntry[];
}

/** 32-bit FNV-1a hash of bytes as 8 lowercase hex digits. */
export function fnv1aHex(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export interface ComponentBakeRequest {
  template: ComponentTemplate<any>;
  params?: Record<string, unknown>;
  label?: string;
  textureSize?: number;
}

export interface BakeComponentAssetsOptions {
  /** Default texture size for variants that do not set their own. */
  textureSize?: number;
  /** Thumbnail square size (16..256); defaults to 96. */
  thumbnailSize?: number;
  /** Gzip every stored file; defaults to true. */
  compress?: boolean;
  /** Directory prefix for stored file paths; defaults to `assets`. */
  prefix?: string;
  thumbnailBackground?: readonly [number, number, number, number];
  generator?: string;
  generatedAt?: string;
}

export interface BakedComponentAsset {
  manifest: ComponentAssetManifest;
  /** Stored files keyed by manifest path (relative to the pack root). */
  files: Record<string, Uint8Array>;
  manifestFile: Uint8Array;
}

function normalizePrefix(prefix: string): string {
  const trimmed = prefix.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (trimmed === '' || trimmed.split('/').some((part) => part === '..' || part === '.' || part === '')) {
    throw new Error(`[wgsl-engine] Invalid asset file prefix "${prefix}".`);
  }
  return trimmed;
}

function cloneBounds(bounds: NaniteBounds): NaniteBounds {
  return {
    min: [bounds.min[0], bounds.min[1], bounds.min[2]],
    max: [bounds.max[0], bounds.max[1], bounds.max[2]],
  };
}

/** Serializes a manifest as pretty-printed UTF-8 JSON. */
export function serializeComponentAssetManifest(manifest: ComponentAssetManifest): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
}

/**
 * Bakes the requested component variants into a manifest and a path -> bytes file map. Every variant stores a
 * `.wgnm` model (coarse + full DAG), raw RGBA bark/leaf texture layers and a PNG thumbnail; files are gzipped
 * unless `compress: false`.
 */
export async function bakeComponentAssets(
  requests: readonly ComponentBakeRequest[],
  options: BakeComponentAssetsOptions = {},
): Promise<BakedComponentAsset> {
  if (requests.length === 0) {
    throw new Error('[wgsl-engine] bakeComponentAssets requires at least one bake request.');
  }
  const compression: 'gzip' | 'none' = options.compress === false ? 'none' : 'gzip';
  const prefix = normalizePrefix(options.prefix ?? 'assets');
  const defaultTextureSize = validateComponentTextureSize(options.textureSize ?? DEFAULT_COMPONENT_TEXTURE_SIZE);
  const thumbnailSize = options.thumbnailSize ?? 96;
  const templates = new Map<string, ComponentTemplateEntry>();
  const variants: ComponentAssetVariantEntry[] = [];
  const files: Record<string, Uint8Array> = {};
  const seenKeys = new Set<string>();

  const store = async (name: string, raw: Uint8Array): Promise<{ file: string; storedBytes: number }> => {
    if (compression === 'gzip') {
      const gz = await gzipBytes(raw);
      const file = `${prefix}/${name}.gz`;
      files[file] = gz;
      return { file, storedBytes: gz.byteLength };
    }
    const file = `${prefix}/${name}`;
    files[file] = raw;
    return { file, storedBytes: raw.byteLength };
  };

  for (const request of requests) {
    const template = request.template;
    if (!template || typeof template.id !== 'string' || template.id.trim() === '') {
      throw new Error('[wgsl-engine] bakeComponentAssets: each request needs a template with a non-empty id.');
    }
    if (!templates.has(template.id)) {
      templates.set(template.id, {
        id: template.id,
        version: template.version,
        name: template.name,
        category: template.category,
        description: template.description,
        params: template.params.map((spec) => ({ ...spec })),
        defaults: { ...(template.defaults as Record<string, ParamValue>) },
      });
    }
    const resolved = resolveParamValues<ComponentParams>(template.params, request.params);
    const paramsHashValue = hashParamValues(template.params, resolved);
    const textureSize = validateComponentTextureSize(request.textureSize ?? defaultTextureSize);
    const key = `${template.id}@${template.version}#${paramsHashValue}@${textureSize}`;
    if (seenKeys.has(key)) {
      throw new Error(`[wgsl-engine] bakeComponentAssets: duplicate variant ${key}.`);
    }
    seenKeys.add(key);

    const result: ComponentBuildResult = template.build(resolved, { textureSize });
    const expectedTextureBytes = textureSize * textureSize * 4;
    if (result.barkTexture.byteLength !== expectedTextureBytes || result.leafTexture.byteLength !== expectedTextureBytes) {
      throw new Error(
        `[wgsl-engine] Template '${template.id}' returned textures that do not match textureSize ${textureSize}.`,
      );
    }
    const coarse = buildCoarseDagFromNanite(result.dag, undefined, `${template.id}:coarse`);
    const modelBytes = encodeNaniteModel(result.dag, coarse, {
      name: request.label ?? template.name,
      bounds: result.bounds,
    });
    const thumbnail = renderComponentThumbnail(result, {
      size: thumbnailSize,
      ...(options.thumbnailBackground ? { background: options.thumbnailBackground } : {}),
    });
    const thumbnailBytes = await encodePng({
      width: thumbnail.size,
      height: thumbnail.size,
      data: thumbnail.pixels,
    });

    const base = `${template.id}-${paramsHashValue}-${textureSize}`;
    const model = await store(`${base}.wgnm`, modelBytes);
    const bark = await store(`${base}.bark.rgba`, result.barkTexture);
    const leaf = await store(`${base}.leaf.rgba`, result.leafTexture);
    const thumb = await store(`${base}.thumb.png`, thumbnailBytes);

    variants.push({
      key,
      templateId: template.id,
      templateVersion: template.version,
      ...(request.label !== undefined ? { label: request.label } : {}),
      params: resolved,
      paramsHash: paramsHashValue,
      textureSize,
      thumbnailSize: thumbnail.size,
      modelFile: model.file,
      barkFile: bark.file,
      leafFile: leaf.file,
      thumbnailFile: thumb.file,
      modelBytes: modelBytes.byteLength,
      barkBytes: result.barkTexture.byteLength,
      leafBytes: result.leafTexture.byteLength,
      thumbnailBytes: thumbnailBytes.byteLength,
      modelStoredBytes: model.storedBytes,
      barkStoredBytes: bark.storedBytes,
      leafStoredBytes: leaf.storedBytes,
      thumbnailStoredBytes: thumb.storedBytes,
      modelHash: fnv1aHex(modelBytes),
      barkHash: fnv1aHex(result.barkTexture),
      leafHash: fnv1aHex(result.leafTexture),
      thumbnailHash: fnv1aHex(thumbnailBytes),
      compression,
      stats: { ...result.stats },
      height: result.height,
      bounds: cloneBounds(result.bounds),
    });
  }

  const manifest: ComponentAssetManifest = {
    format: COMPONENT_ASSET_MANIFEST_FORMAT,
    version: COMPONENT_ASSET_MANIFEST_VERSION,
    generator: options.generator ?? 'wgsl-engine asset pipeline',
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    compression,
    templates: [...templates.values()],
    variants,
  };
  return { manifest, files, manifestFile: serializeComponentAssetManifest(manifest) };
}

export type ComponentAssetFileReader = (path: string) => Promise<Uint8Array> | Uint8Array;

interface PreloadedVariant {
  result: ComponentBuildResult;
}

async function readVerifiedAsset(
  readFile: ComponentAssetFileReader,
  file: string,
  compression: 'gzip' | 'none',
  expectedBytes: number,
  expectedHash: string,
): Promise<Uint8Array> {
  const stored = await readFile(file);
  if (!(stored instanceof Uint8Array)) {
    throw new Error(`[wgsl-engine] Asset file "${file}" could not be read.`);
  }
  let raw: Uint8Array;
  if (compression === 'gzip') {
    try {
      raw = await gunzipBytes(stored);
    } catch (error) {
      throw new Error(`[wgsl-engine] Asset file "${file}" could not be decompressed (${(error as Error).message}).`);
    }
  } else {
    raw = stored;
  }
  if (raw.byteLength !== expectedBytes) {
    throw new Error(`[wgsl-engine] Asset file "${file}" has ${raw.byteLength} bytes; expected ${expectedBytes}.`);
  }
  if (fnv1aHex(raw) !== expectedHash) {
    throw new Error(`[wgsl-engine] Asset file "${file}" failed the FNV-1a integrity check.`);
  }
  return raw;
}

/**
 * Turns an asset manifest into synchronous component templates by reading, decompressing and verifying every
 * variant's `.wgnm` model and RGBA texture layers up front. Each template's `build` resolves parameters to the
 * same canonical hash the bake used and returns the stored variant; unknown variants throw.
 */
export async function loadPrebakedTemplates(
  manifest: ComponentAssetManifest,
  readFile: ComponentAssetFileReader,
): Promise<ComponentTemplate<ComponentParams>[]> {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('[wgsl-engine] Invalid component asset manifest: expected an object.');
  }
  if (manifest.format !== COMPONENT_ASSET_MANIFEST_FORMAT) {
    throw new Error(`[wgsl-engine] Unsupported component asset manifest format "${String(manifest.format)}".`);
  }
  if (manifest.version !== COMPONENT_ASSET_MANIFEST_VERSION) {
    throw new Error(
      `[wgsl-engine] Unsupported component asset manifest version ${String(manifest.version)}; expected ${COMPONENT_ASSET_MANIFEST_VERSION}.`,
    );
  }
  if (!Array.isArray(manifest.templates) || !Array.isArray(manifest.variants)) {
    throw new Error('[wgsl-engine] Invalid component asset manifest: templates and variants must be arrays.');
  }

  const seenVariantKeys = new Set<string>();
  for (const variant of manifest.variants) {
    if (typeof variant.key !== 'string' || variant.key === '') {
      throw new Error('[wgsl-engine] Invalid component asset manifest: a variant is missing its key.');
    }
    if (seenVariantKeys.has(variant.key)) {
      throw new Error(`[wgsl-engine] Component asset manifest lists variant ${variant.key} more than once.`);
    }
    seenVariantKeys.add(variant.key);
  }

  const preloaded = new Map<string, PreloadedVariant>();
  for (const variant of manifest.variants) {
    const compression: 'gzip' | 'none' = variant.compression === 'gzip' ? 'gzip' : 'none';
    const modelRaw = await readVerifiedAsset(
      readFile,
      variant.modelFile,
      compression,
      variant.modelBytes,
      variant.modelHash,
    );
    const expectedTexture = variant.textureSize * variant.textureSize * 4;
    if (variant.barkBytes !== expectedTexture || variant.leafBytes !== expectedTexture) {
      throw new Error(
        `[wgsl-engine] Variant ${variant.key} lists texture sizes that do not match textureSize ${variant.textureSize}.`,
      );
    }
    const barkTexture = await readVerifiedAsset(
      readFile,
      variant.barkFile,
      compression,
      variant.barkBytes,
      variant.barkHash,
    );
    const leafTexture = await readVerifiedAsset(
      readFile,
      variant.leafFile,
      compression,
      variant.leafBytes,
      variant.leafHash,
    );
    const decoded = decodeNaniteModel(modelRaw);
    const full = decoded.full;
    const result: ComponentBuildResult = {
      dag: full,
      barkTexture,
      leafTexture,
      textureSize: variant.textureSize,
      height: variant.height,
      bounds: cloneBounds(variant.bounds),
      stats: {
        barkTris: full.stats.barkTris,
        leafTris: full.stats.leafTris,
        barkClusters: full.stats.barkClusters,
        leafClusters: full.stats.leafClusters,
        levels: Math.max(full.stats.barkLevels, full.stats.leafLevels),
      },
    };
    preloaded.set(variant.key, { result });
  }

  const templates: ComponentTemplate<ComponentParams>[] = [];
  for (const entry of manifest.templates) {
    if (typeof entry.id !== 'string' || entry.id.trim() === '') {
      throw new Error('[wgsl-engine] Invalid component asset manifest: a template is missing its id.');
    }
    const specs: ParamSpec[] = entry.params.map((spec) => ({ ...spec }));
    const defaults: Record<string, ParamValue> = { ...entry.defaults };
    const template: ComponentTemplate<ComponentParams> = {
      id: entry.id,
      version: entry.version,
      name: entry.name,
      category: entry.category,
      description: entry.description,
      params: specs,
      defaults,
      build: (params, buildOptions) => {
        const resolved = resolveParamValues<ComponentParams>(specs, params);
        const paramsHashValue = hashParamValues(specs, resolved);
        const textureSize = validateComponentTextureSize(buildOptions?.textureSize ?? DEFAULT_COMPONENT_TEXTURE_SIZE);
        const key = `${entry.id}@${entry.version}#${paramsHashValue}@${textureSize}`;
        const variant = preloaded.get(key);
        if (!variant) {
          throw new Error(`[wgsl-engine] Prebaked component variant ${key} is missing from the asset manifest.`);
        }
        const stored = variant.result;
        return {
          dag: stored.dag,
          barkTexture: stored.barkTexture.slice(),
          leafTexture: stored.leafTexture.slice(),
          textureSize: stored.textureSize,
          height: stored.height,
          bounds: cloneBounds(stored.bounds),
          stats: { ...stored.stats },
        };
      },
    };
    templates.push(template);
  }
  return templates;
}
