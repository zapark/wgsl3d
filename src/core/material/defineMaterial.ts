import type { ColorValue } from '../math/Color';
import type {
  BlendMode,
  BlendState,
  CullMode,
  DepthCompare,
  FrontFace,
  NormalScale,
  StencilState,
} from './Material';

export interface MaterialDefinition {
  name: string;
  /**
   * Pure WGSL (no bindings or globals) containing the ambient/light entry
   * functions and any helper functions they call. The same source is reused
   * by non-engine hosts (three.js via TSL wgslFn).
   */
  wgsl: string;
  /**
   * Ambient/base term with signature
   * `fn (baseColor: vec3<f32>, ambientColor: vec3<f32>, params: vec4<f32>) -> vec3<f32>`.
   * Called once per fragment.
   */
  ambientFunction: string;
  /**
   * Contribution of one directional light with signature
   * `fn (normal: vec3<f32>, viewDir: vec3<f32>, baseColor: vec3<f32>,
   *      lightDir: vec3<f32>, lightColor: vec3<f32>, params: vec4<f32>) -> vec3<f32>`.
   * Called once per light and summed.
   */
  lightFunction: string;
  /**
   * Optional PBR-aware ambient variant with an extra trailing `pbr: vec4<f32>`
   * argument (x = metallic, y = roughness, z = occlusion strength). When set the
   * engine calls it instead of `ambientFunction`.
   */
  pbrAmbientFunction?: string;
  /**
   * Optional PBR-aware light variant: same signature as `lightFunction` plus a
   * trailing `pbr: vec4<f32>` argument (x = metallic, y = roughness, z = occlusion
   * strength, already multiplied by the metallic-roughness texture).
   */
  pbrLightFunction?: string;
  defaults?: {
    color?: ColorValue;
    opacity?: number;
    transparent?: boolean;
    depthWrite?: boolean;
    cullMode?: CullMode;
    frontFace?: FrontFace;
    blendMode?: BlendMode;
    blend?: Partial<BlendState> | null;
    depthCompare?: DepthCompare;
    depthBias?: number;
    depthBiasSlopeScale?: number;
    depthBiasClamp?: number;
    stencil?: Partial<StencilState> | null;
    shininess?: number;
    normalScale?: NormalScale;
    uvScale?: number;
    metallic?: number;
    roughness?: number;
    emissive?: ColorValue;
    occlusionStrength?: number;
    fog?: boolean;
  };
}

export function defineMaterial(definition: MaterialDefinition): MaterialDefinition {
  return definition;
}
