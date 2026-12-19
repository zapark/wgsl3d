// Pure-CPU component thumbnails for asset browsers and variant panels.
import { dagCut } from '../core/nanite/cut';
import type { NaniteMeshPart } from '../core/nanite/types';
import type { ComponentBuildResult } from './types';

export interface ComponentThumbnailOptions {
  /** Square output size in pixels, integer in [16, 256]. Defaults to 96. */
  size?: number;
  /** Uniform DAG cut error. `0` renders the finest clusters. Defaults to 0. */
  error?: number;
  /** Background RGBA in 0..255. Defaults to transparent. */
  background?: readonly [number, number, number, number];
}

export interface ComponentThumbnail {
  size: number;
  /** RGBA pixels, rows top to bottom, `size * size * 4` bytes. */
  pixels: Uint8Array;
}

interface ProjectedMesh {
  sx: Float32Array;
  sy: Float32Array;
  sz: Float32Array;
  nz: Float32Array;
  nx: Float32Array;
  ny: Float32Array;
  uv: Float32Array;
  idx: Uint32Array;
}

const YAW = 0.62;
const PITCH = 0.16;
const LIGHT: [number, number, number] = [-0.42, 0.72, 0.55];
const NORMAL_LENGTH = Math.hypot(LIGHT[0], LIGHT[1], LIGHT[2]);

function averageTextureColor(
  texture: Uint8Array,
  size: number,
  weightedAlpha: boolean,
): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  let weight = 0;
  const pixels = size * size;
  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    const alpha = texture[o + 3] / 255;
    const w = weightedAlpha ? alpha : 1;
    if (w <= 0) continue;
    r += texture[o] * w;
    g += texture[o + 1] * w;
    b += texture[o + 2] * w;
    weight += w;
  }
  if (weight <= 0) return [0.5, 0.5, 0.5];
  return [r / weight / 255, g / weight / 255, b / weight / 255];
}

function rotatePoint(x: number, y: number, z: number): [number, number, number] {
  const cy = Math.cos(YAW);
  const sy = Math.sin(YAW);
  const x1 = x * cy + z * sy;
  const z1 = -x * sy + z * cy;
  const cp = Math.cos(PITCH);
  const sp = Math.sin(PITCH);
  return [x1, y * cp - z1 * sp, y * sp + z1 * cp];
}

function rotateNormal(x: number, y: number, z: number): [number, number, number] {
  const cy = Math.cos(YAW);
  const sy = Math.sin(YAW);
  const x1 = x * cy + z * sy;
  const z1 = -x * sy + z * cy;
  const cp = Math.cos(PITCH);
  const sp = Math.sin(PITCH);
  return [x1, y * cp - z1 * sp, y * sp + z1 * cp];
}

function projectPart(
  part: NaniteMeshPart,
  size: number,
  padding: number,
  fit: { cx: number; cy: number; scale: number },
): ProjectedMesh {
  const vertexCount = part.pos.length / 3;
  const sx = new Float32Array(vertexCount);
  const sy = new Float32Array(vertexCount);
  const sz = new Float32Array(vertexCount);
  const nx = new Float32Array(vertexCount);
  const ny = new Float32Array(vertexCount);
  const nz = new Float32Array(vertexCount);
  const uv = new Float32Array(vertexCount * 2);
  const usable = size - padding * 2;
  for (let i = 0; i < vertexCount; i++) {
    const [rx, ry, rz] = rotatePoint(part.pos[i * 3], part.pos[i * 3 + 1], part.pos[i * 3 + 2]);
    sx[i] = padding + (rx - fit.cx) * fit.scale + usable / 2;
    sy[i] = padding + usable / 2 - (ry - fit.cy) * fit.scale;
    sz[i] = rz;
    const [lnx, lny, lnz] = rotateNormal(part.nrm[i * 3], part.nrm[i * 3 + 1], part.nrm[i * 3 + 2]);
    nx[i] = lnx;
    ny[i] = lny;
    nz[i] = lnz;
    uv[i * 2] = part.uv[i * 2];
    uv[i * 2 + 1] = part.uv[i * 2 + 1];
  }
  return {
    sx,
    sy,
    sz,
    nx,
    ny,
    nz,
    uv,
    idx: part.idx,
  };
}

/**
 * Rasterizes a deterministic orthographic thumbnail of a component build
 * result. Uses the finest Nanite cut by default; purely CPU and DOM-free.
 */
export function renderComponentThumbnail(
  result: ComponentBuildResult,
  options: ComponentThumbnailOptions = {},
): ComponentThumbnail {
  const size = options.size ?? 96;
  if (!Number.isInteger(size) || size < 16 || size > 256) {
    throw new Error(
      `[wgsl-engine] Component thumbnail size must be an integer in [16, 256], got ${String(size)}.`,
    );
  }
  const error = options.error ?? 0;
  if (!Number.isFinite(error) || error < 0) {
    throw new Error(`[wgsl-engine] Component thumbnail error must be a finite number >= 0, got ${String(error)}.`);
  }
  const background = options.background ?? [0, 0, 0, 0];
  const pixels = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    pixels[i * 4] = background[0];
    pixels[i * 4 + 1] = background[1];
    pixels[i * 4 + 2] = background[2];
    pixels[i * 4 + 3] = background[3];
  }

  const cut = dagCut(result.dag, error);
  const parts = [cut.bark, cut.leaves];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const part of parts) {
    const count = part.pos.length / 3;
    for (let i = 0; i < count; i++) {
      const [rx, ry] = rotatePoint(part.pos[i * 3], part.pos[i * 3 + 1], part.pos[i * 3 + 2]);
      if (rx < minX) minX = rx;
      if (rx > maxX) maxX = rx;
      if (ry < minY) minY = ry;
      if (ry > maxY) maxY = ry;
    }
  }
  if (!Number.isFinite(minX)) return { size, pixels };
  const padding = Math.max(1, Math.round(size * 0.06));
  const usable = Math.max(1, size - padding * 2);
  const extentX = Math.max(maxX - minX, 1e-4);
  const extentY = Math.max(maxY - minY, 1e-4);
  const fit = {
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    scale: Math.min(usable / extentX, usable / extentY),
  };

  const barkColor = averageTextureColor(result.barkTexture, result.textureSize, false);
  const leafColor = averageTextureColor(result.leafTexture, result.textureSize, true);
  const texSize = result.textureSize;
  const depth = new Float32Array(size * size).fill(-Infinity);
  const rgb = new Float32Array(size * size * 3);
  const alpha = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    rgb[i * 3] = background[0] / 255;
    rgb[i * 3 + 1] = background[1] / 255;
    rgb[i * 3 + 2] = background[2] / 255;
    alpha[i] = background[3] / 255;
  }

  for (let partIndex = 0; partIndex < parts.length; partIndex++) {
    const mesh = projectPart(parts[partIndex], size, padding, fit);
    const isLeaf = partIndex === 1;
    const baseColor = isLeaf ? leafColor : barkColor;
    const texture = isLeaf ? result.leafTexture : result.barkTexture;
    const idx = mesh.idx;
    for (let t = 0; t < idx.length; t += 3) {
      const ia = idx[t];
      const ib = idx[t + 1];
      const ic = idx[t + 2];
      const ax = mesh.sx[ia];
      const ay = mesh.sy[ia];
      const bx = mesh.sx[ib];
      const by = mesh.sy[ib];
      const cx = mesh.sx[ic];
      const cy = mesh.sy[ic];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (area === 0) continue;
      const minPX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
      const maxPX = Math.min(size - 1, Math.ceil(Math.max(ax, bx, cx)));
      const minPY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
      const maxPY = Math.min(size - 1, Math.ceil(Math.max(ay, by, cy)));
      if (minPX > maxPX || minPY > maxPY) continue;

      const fnx = mesh.nx[ia] + mesh.nx[ib] + mesh.nx[ic];
      const fny = mesh.ny[ia] + mesh.ny[ib] + mesh.ny[ic];
      const fnz = mesh.nz[ia] + mesh.nz[ib] + mesh.nz[ic];
      const fnLength = Math.hypot(fnx, fny, fnz) || 1;
      const diffuse = Math.abs((fnx * LIGHT[0] + fny * LIGHT[1] + fnz * LIGHT[2]) / (fnLength * NORMAL_LENGTH));
      const shade = 0.34 + 0.66 * diffuse;

      const invArea = 1 / area;
      for (let py = minPY; py <= maxPY; py++) {
        const y = py + 0.5;
        for (let px = minPX; px <= maxPX; px++) {
          const x = px + 0.5;
          const w0 = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) * invArea;
          const w1 = ((cx - bx) * (y - by) - (cy - by) * (x - bx)) * invArea;
          const w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const z = mesh.sz[ia] + (mesh.sz[ib] - mesh.sz[ia]) * w1 + (mesh.sz[ic] - mesh.sz[ia]) * w2;
          const pixel = py * size + px;
          if (z < depth[pixel]) continue;
          const u = mesh.uv[ia * 2] + (mesh.uv[ib * 2] - mesh.uv[ia * 2]) * w1 + (mesh.uv[ic * 2] - mesh.uv[ia * 2]) * w2;
          const v = mesh.uv[ia * 2 + 1] + (mesh.uv[ib * 2 + 1] - mesh.uv[ia * 2 + 1]) * w1 + (mesh.uv[ic * 2 + 1] - mesh.uv[ia * 2 + 1]) * w2;
          const tx = Math.min(texSize - 1, Math.max(0, Math.floor(u * texSize)));
          const ty = Math.min(texSize - 1, Math.max(0, Math.floor(v * texSize)));
          const to = (ty * texSize + tx) * 4;
          const texA = texture[to + 3] / 255;
          const srcA = isLeaf ? texA : 1;
          if (srcA <= 0.01) continue;
          const fallback = baseColor[0] + baseColor[1] + baseColor[2] < 0.02;
          const sr = (fallback ? baseColor[0] : texture[to] / 255) * 1.12 * shade;
          const sg = (fallback ? baseColor[1] : texture[to + 1] / 255) * 1.12 * shade;
          const sb = (fallback ? baseColor[2] : texture[to + 2] / 255) * 1.12 * shade;
          const dstA = alpha[pixel];
          const outA = srcA + dstA * (1 - srcA);
          const dstR = rgb[pixel * 3];
          const dstG = rgb[pixel * 3 + 1];
          const dstB = rgb[pixel * 3 + 2];
          rgb[pixel * 3] = Math.min(1, sr * srcA + dstR * (1 - srcA));
          rgb[pixel * 3 + 1] = Math.min(1, sg * srcA + dstG * (1 - srcA));
          rgb[pixel * 3 + 2] = Math.min(1, sb * srcA + dstB * (1 - srcA));
          alpha[pixel] = Math.min(1, outA);
          if (srcA > 0.5) depth[pixel] = z;
        }
      }
    }
  }

  for (let i = 0; i < size * size; i++) {
    pixels[i * 4] = Math.round(Math.min(1, rgb[i * 3]) * 255);
    pixels[i * 4 + 1] = Math.round(Math.min(1, rgb[i * 3 + 1]) * 255);
    pixels[i * 4 + 2] = Math.round(Math.min(1, rgb[i * 3 + 2]) * 255);
    pixels[i * 4 + 3] = Math.round(Math.min(1, alpha[i]) * 255);
  }
  return { size, pixels };
}
