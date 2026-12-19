import type { Texture } from '../gpu/Texture';
import { Material, type MaterialParams } from '../material/Material';
import { BasicMaterial, PbrMaterial } from '../material/materials';
import type { GLTFMaterial, GLTFTextureInfo } from './gltfTypes';

/** Converts a linear-space color channel (0..1) to the engine's display-referred sRGB value. */
export function linearToSrgb(value: number): number {
  const c = Math.min(1, Math.max(0, value));
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

function resolveTexture(textures: readonly (Texture | null)[], info: GLTFTextureInfo | undefined): Texture | null {
  if (!info) return null;
  return textures[info.index] ?? null;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function emissiveStrength(source: GLTFMaterial | undefined): number {
  const extension = source?.extensions?.KHR_materials_emissive_strength as { emissiveStrength?: unknown } | undefined;
  const strength = extension?.emissiveStrength;
  return typeof strength === 'number' && Number.isFinite(strength) && strength >= 0 ? strength : 1;
}

/**
 * Maps a glTF 2.0 metallic-roughness material onto the built-in PBR material
 * (or Basic for `KHR_materials_unlit`). Base color, metallic-roughness,
 * normal, occlusion and emissive textures/factors are mapped; alphaMode BLEND
 * enables transparency and doubleSided disables back-face culling.
 */
export function createGLTFMaterial(
  source: GLTFMaterial | undefined,
  textures: readonly (Texture | null)[] = [],
): Material {
  const pbr = source?.pbrMetallicRoughness ?? {};
  const factor = pbr.baseColorFactor ?? [1, 1, 1, 1];
  const color: [number, number, number] = [
    linearToSrgb(factor[0] ?? 1),
    linearToSrgb(factor[1] ?? 1),
    linearToSrgb(factor[2] ?? 1),
  ];
  const alphaMode = source?.alphaMode ?? 'OPAQUE';
  const blend = alphaMode === 'BLEND';
  const opacity = blend ? clamp01(factor[3] ?? 1) : 1;
  const map = resolveTexture(textures, pbr.baseColorTexture);
  const unlit = source?.extensions?.KHR_materials_unlit !== undefined;

  if (unlit) {
    return new BasicMaterial({
      color,
      opacity,
      transparent: blend,
      cullMode: source?.doubleSided ? 'none' : 'back',
      map,
    });
  }

  const normalTexture = source?.normalTexture;
  const occlusionTexture = source?.occlusionTexture;
  const emissiveFactor = source?.emissiveFactor ?? [0, 0, 0];
  const strength = emissiveStrength(source);
  const emissive: [number, number, number] = [
    linearToSrgb(emissiveFactor[0] ?? 0) * strength,
    linearToSrgb(emissiveFactor[1] ?? 0) * strength,
    linearToSrgb(emissiveFactor[2] ?? 0) * strength,
  ];
  const params: MaterialParams = {
    color,
    opacity,
    transparent: blend,
    cullMode: source?.doubleSided ? 'none' : 'back',
    metallic: clamp01(pbr.metallicFactor ?? 1),
    roughness: clamp01(pbr.roughnessFactor ?? 1),
    map,
    metallicRoughnessMap: resolveTexture(textures, pbr.metallicRoughnessTexture),
    normalMap: resolveTexture(textures, normalTexture),
    normalScale: normalTexture?.scale ?? 1,
    occlusionMap: resolveTexture(textures, occlusionTexture),
    occlusionStrength: occlusionTexture ? clamp01(occlusionTexture.strength ?? 1) : 0,
    emissive,
    emissiveMap: resolveTexture(textures, source?.emissiveTexture),
  };
  return new PbrMaterial(params);
}
