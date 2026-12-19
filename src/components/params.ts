// Parameter normalization, canonicalization and hashing shared by component templates and the library.
import type { ComponentParams, ComponentTemplate, ParamSpec, ParamValue } from './types';

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function toFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Normalizes a `#rgb` / `#rrggbb` color string to lowercase `#rrggbb`; returns null when invalid. */
/** Validates a component texture size (square power-friendly RGBA layer, 8..512). */
export function validateComponentTextureSize(textureSize: number, label = 'textureSize'): number {
  if (!Number.isInteger(textureSize) || textureSize < 8 || textureSize > 512) {
    throw new Error(
      `[wgsl-engine] Component ${label} must be an integer in [8, 512], got ${String(textureSize)}.`,
    );
  }
  return textureSize;
}

export function normalizeColorHex(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  if (/^#[0-9a-f]{3}$/.test(text)) {
    return `#${text[1]}${text[1]}${text[2]}${text[2]}${text[3]}${text[3]}`;
  }
  return null;
}

export function normalizeParamValue(spec: ParamSpec, raw: unknown): ParamValue {
  switch (spec.kind) {
    case 'number': {
      const n = toFiniteNumber(raw);
      return clamp(n === null ? spec.default : n, spec.min, spec.max);
    }
    case 'integer': {
      const n = toFiniteNumber(raw);
      const value = Math.round(clamp(n === null ? spec.default : n, spec.min, spec.max));
      return clamp(value, spec.min, spec.max);
    }
    case 'boolean': {
      if (typeof raw === 'boolean') return raw;
      if (raw === 'true') return true;
      if (raw === 'false') return false;
      return spec.default;
    }
    case 'select': {
      if (typeof raw === 'string' && spec.options.some((option) => option.value === raw)) return raw;
      return spec.default;
    }
    case 'color': {
      return normalizeColorHex(raw) ?? normalizeColorHex(spec.default) ?? '#000000';
    }
    case 'seed': {
      const n = toFiniteNumber(raw);
      return Math.floor(n === null ? spec.default : n) >>> 0;
    }
  }
}

/** Resolves defaults + overrides into a full, clamped and canonical parameter object. */
export function resolveParamValues<P extends object = ComponentParams>(
  specs: readonly ParamSpec[],
  overrides?: Partial<P> | Record<string, unknown>,
): P {
  const source = (overrides ?? {}) as Record<string, unknown>;
  const out: ComponentParams = {};
  for (const spec of specs) {
    out[spec.key] = normalizeParamValue(spec, source[spec.key]);
  }
  return out as P;
}

/** Keeps only known spec keys and normalizes values; used when storing partial instance overrides. */
export function sanitizeParamOverrides<P extends object = ComponentParams>(
  specs: readonly ParamSpec[],
  overrides?: Partial<P> | Record<string, unknown>,
): Partial<P> | undefined {
  if (!overrides) return undefined;
  const source = overrides as Record<string, unknown>;
  const out: Record<string, ParamValue> = {};
  let count = 0;
  for (const spec of specs) {
    if (Object.prototype.hasOwnProperty.call(source, spec.key) && source[spec.key] !== undefined) {
      out[spec.key] = normalizeParamValue(spec, source[spec.key]);
      count++;
    }
  }
  return count > 0 ? (out as Partial<P>) : undefined;
}

function canonicalEntries(specs: readonly ParamSpec[], params: Record<string, unknown>): Array<[string, ParamValue]> {
  const sorted = [...specs].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return sorted.map((spec) => [spec.key, normalizeParamValue(spec, params[spec.key])]);
}

/** Deterministic 32-bit FNV-1a hash over the canonical parameter entries. */
export function hashParamValues(specs: readonly ParamSpec[], params: Record<string, unknown>): string {
  const text = JSON.stringify(canonicalEntries(specs, params));
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Resolves defaults for `template` and applies overrides, returning a canonical parameter object. */
export function resolveComponentParams<P extends object>(
  template: ComponentTemplate<P>,
  overrides?: Partial<P> | Record<string, unknown>,
): P {
  return resolveParamValues<P>(template.params, overrides);
}

/** Hash of a template's resolved parameters (independent of object key order). */
export function paramsHash<P extends object>(
  template: ComponentTemplate<P>,
  params?: Partial<P> | P,
): string {
  const resolved = resolveParamValues<P>(template.params, params);
  return hashParamValues(template.params, resolved as Record<string, unknown>);
}

/** Converts a normalized color hex string to RGB components in 0..1. */
export function colorHexToRgb(hex: string): [number, number, number] {
  const normalized = normalizeColorHex(hex) ?? '#000000';
  return [
    parseInt(normalized.slice(1, 3), 16) / 255,
    parseInt(normalized.slice(3, 5), 16) / 255,
    parseInt(normalized.slice(5, 7), 16) / 255,
  ];
}
