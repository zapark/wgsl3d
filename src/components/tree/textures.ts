// Procedural bark / leaf textures for the tree component and their coverage mask.
import { maskOf } from '../../core/nanite/alpha';
import type { NaniteLeafMask } from '../../core/nanite/types';
import { colorHexToRgb, normalizeColorHex } from '../params';
import { TREE_DEFAULT_PARAMS } from './params';

/** Half width of the leaf silhouette at v (0..1 from the top), shared with the alpha coverage mask. */
export function leafHalfWidth(v: number): number {
  if (v <= 0 || v >= 1) return 0;
  return 0.4 * Math.pow(Math.sin(Math.PI * v), 0.72);
}

/** Bark texture layer (RGBA, rows from the top): vertical grain and dark cracks. */
export function barkTexturePixels(size = 64): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const grain = Math.sin(u * Math.PI * 2 * 6 + Math.sin(v * Math.PI * 2 * 2) * 1.4);
      const fine = Math.sin(u * Math.PI * 2 * 19 + v * 9.0);
      const crack = Math.pow(Math.max(0, Math.sin(u * Math.PI * 2 * 4 + 0.7)), 6.0);
      const shade = 0.78 + 0.16 * grain + 0.08 * fine - 0.35 * crack;
      const o = (y * size + x) * 4;
      px[o] = Math.round(Math.min(1, 0.48 * shade) * 255);
      px[o + 1] = Math.round(Math.min(1, 0.34 * shade) * 255);
      px[o + 2] = Math.round(Math.min(1, 0.22 * shade) * 255);
      px[o + 3] = 255;
    }
  }
  return px;
}

/**
 * Leaf card texture (RGBA, rows from the top). The alpha channel is the
 * coverage mask the leaf DAG clusters are merged with, and the leaf shader
 * applies the same 0.5 cutout at runtime.
 */
export function leafTexturePixels(size = 64): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const halfW = leafHalfWidth(v);
      const dx = Math.abs(u - 0.5);
      const alpha =
        Math.max(0, Math.min(1, (halfW - dx) / 0.035 + 0.5)) *
        Math.max(0, Math.min(1, (v - 0.02) / 0.03)) *
        Math.max(0, Math.min(1, (0.98 - v) / 0.03));
      const vein = Math.exp(-Math.pow((u - 0.5) / 0.035, 2));
      const sideVein = Math.exp(-Math.pow((v - 0.5 + (dx - 0.08) * 0.5) / 0.035, 2)) * 0.35;
      const shade = 0.82 + 0.3 * (0.5 - Math.abs(u - 0.5)) + 0.15 * (1 - v);
      const r = Math.min(1, (0.2 + 0.16 * vein + sideVein * 0.2) * shade);
      const g = Math.min(1, (0.44 + 0.25 * vein + sideVein * 0.25) * shade);
      const b = Math.min(1, (0.14 + 0.08 * vein) * shade);
      const o = (y * size + x) * 4;
      px[o] = Math.round(r * 255);
      px[o + 1] = Math.round(g * 255);
      px[o + 2] = Math.round(b * 255);
      px[o + 3] = Math.round(alpha * 255);
    }
  }
  return px;
}

/** Coarse coverage mask of the leaf texture (rows from the top) used by the leaf DAG build. */
export function treeLeafMask(textureSize = 64): NaniteLeafMask {
  const px = leafTexturePixels(textureSize);
  return maskOf(px, textureSize, Math.min(64, textureSize));
}

/**
 * Tints a base texture so `colorHex` maps onto the reference art. Tinting with
 * the reference color returns an unmodified copy, keeping default assets exact.
 */
export function tintTexturePixels(base: Uint8Array, colorHex: string, referenceColorHex: string): Uint8Array {
  const color = normalizeColorHex(colorHex) ?? normalizeColorHex(referenceColorHex) ?? '#ffffff';
  const reference = normalizeColorHex(referenceColorHex) ?? '#ffffff';
  const out = base.slice();
  if (color === reference) return out;
  const target = colorHexToRgb(color);
  const ref = colorHexToRgb(reference);
  const fr = target[0] / Math.max(ref[0], 1e-4);
  const fg = target[1] / Math.max(ref[1], 1e-4);
  const fb = target[2] / Math.max(ref[2], 1e-4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = Math.min(255, Math.round(base[i] * fr));
    out[i + 1] = Math.min(255, Math.round(base[i + 1] * fg));
    out[i + 2] = Math.min(255, Math.round(base[i + 2] * fb));
    // Alpha is coverage and must stay untouched.
    out[i + 3] = base[i + 3];
  }
  return out;
}

/** Default (unmodified) bark texture, reference color matches `TREE_DEFAULT_PARAMS.barkColor`. */
export function defaultBarkTexture(size = 64): Uint8Array {
  return barkTexturePixels(size);
}

/** Default (unmodified) leaf texture, reference color matches `TREE_DEFAULT_PARAMS.leafColor`. */
export function defaultLeafTexture(size = 64): Uint8Array {
  return leafTexturePixels(size);
}

export const TREE_REFERENCE_BARK_COLOR = TREE_DEFAULT_PARAMS.barkColor;
export const TREE_REFERENCE_LEAF_COLOR = TREE_DEFAULT_PARAMS.leafColor;
