/**
 * Single source of truth for uniform buffer layouts. Field descriptions drive
 * the WGSL struct text, float offsets used by CPU packing in `Renderer` /
 * `Material`, and (for fields the WebGL fallback reads) the GLSL uniform
 * declarations in `webgl/shaders.ts` and names in `WebGLRenderer`.
 */

/** WGSL field types supported by the layout builder (16-byte aligned units). */
export type UniformFieldType = 'mat4x4<f32>' | 'vec4<f32>' | `array<vec4<f32>, ${number}>`;

/** GLSL uniform emitted for a field read by the WebGL fallback. */
export interface UniformFieldGlsl {
  /** GLSL uniform name, e.g. `'uCameraPosition'`. */
  name: string;
  /** GLSL declaration type; `'vec3'` reads the xyz components of the stored vec4. */
  type: 'mat4' | 'vec3' | 'vec4';
  /** GLSL array length (omitted for non-array uniforms). */
  arrayLength?: number;
}

export interface UniformFieldSpec {
  name: string;
  wgslType: UniformFieldType;
  /** WGSL comment emitted above the field; newlines produce separate `//` lines. */
  comment?: string;
  /** GLSL uniform mapping, present when the WebGL fallback consumes the field. */
  glsl?: UniformFieldGlsl;
}

export type UniformOffsets<T extends readonly UniformFieldSpec[]> = {
  readonly [K in T[number]['name']]: number;
};

export interface UniformLayout<T extends readonly UniformFieldSpec[] = readonly UniformFieldSpec[]> {
  /** Struct name, e.g. `'FrameUniforms'`. */
  readonly name: string;
  readonly fields: T;
  /** Field name → float (32-bit) offset within the uniform buffer. */
  readonly offsets: UniformOffsets<T>;
  /** Total buffer size in floats. */
  readonly floats: number;
  /** Total buffer size in bytes. */
  readonly bytes: number;
  /** Field name → GLSL uniform name for fields with a GLSL mapping. */
  readonly glslNames: Readonly<Record<string, string>>;
  /** Generated WGSL struct declaration (fields in declaration order). */
  readonly wgslStruct: string;
  /** Generated GLSL `uniform` declarations for all mapped fields, one per line. */
  readonly glslDeclarations: string;
}

/** Floats occupied by a supported WGSL field type. */
export function uniformFieldFloats(type: UniformFieldType): number {
  if (type === 'mat4x4<f32>') return 16;
  if (type === 'vec4<f32>') return 4;
  const match = /^array<vec4<f32>, (\d+)>$/.exec(type);
  if (!match) {
    throw new Error(`[wgsl-engine] Unsupported uniform field type "${type}".`);
  }
  return 4 * Number(match[1]);
}

/**
 * Builds a uniform layout from field descriptions. Every supported field is a
 * whole number of 16-byte vec4 slots, so fields are laid out back-to-back with
 * no padding.
 */
export function buildUniformLayout<const T extends readonly UniformFieldSpec[]>(
  name: string,
  fields: T,
): UniformLayout<T> {
  const offsets: Record<string, number> = {};
  const glslNames: Record<string, string> = {};
  const wgslLines: string[] = [];
  const glslLines: string[] = [];
  let offset = 0;

  for (const field of fields) {
    if (field.name in offsets) {
      throw new Error(`[wgsl-engine] Duplicate uniform field "${field.name}" in ${name}.`);
    }
    offsets[field.name] = offset;
    offset += uniformFieldFloats(field.wgslType);
    if (field.comment) {
      for (const line of field.comment.split('\n')) {
        wgslLines.push(`  // ${line}`);
      }
    }
    wgslLines.push(`  ${field.name}: ${field.wgslType},`);
    if (field.glsl) {
      const glsl = field.glsl;
      if (Object.values(glslNames).includes(glsl.name)) {
        throw new Error(`[wgsl-engine] Duplicate GLSL uniform "${glsl.name}" in ${name}.`);
      }
      glslNames[field.name] = glsl.name;
      const suffix = glsl.arrayLength && glsl.arrayLength > 1 ? `[${glsl.arrayLength}]` : '';
      glslLines.push(`uniform ${glsl.type} ${glsl.name}${suffix};`);
    }
  }

  return {
    name,
    fields,
    offsets: offsets as UniformOffsets<T>,
    floats: offset,
    bytes: offset * 4,
    glslNames: Object.freeze(glslNames),
    wgslStruct: `struct ${name} {\n${wgslLines.join('\n')}\n};`,
    glslDeclarations: glslLines.join('\n'),
  };
}

/** Group-0 frame uniform fields (220 floats / 880 bytes). */
export const FRAME_UNIFORM_FIELDS = [
  { name: 'viewProjection', wgslType: 'mat4x4<f32>' },
  {
    name: 'cameraPosition',
    wgslType: 'vec4<f32>',
    glsl: { name: 'uCameraPosition', type: 'vec3' },
  },
  { name: 'time', wgslType: 'vec4<f32>' },
  {
    name: 'ambientColor',
    wgslType: 'vec4<f32>',
    glsl: { name: 'uAmbientColor', type: 'vec3' },
  },
  {
    name: 'lightDirections',
    wgslType: 'array<vec4<f32>, 4>',
    glsl: { name: 'uLightDirections', type: 'vec3', arrayLength: 4 },
  },
  {
    name: 'lightColors',
    wgslType: 'array<vec4<f32>, 4>',
    glsl: { name: 'uLightColors', type: 'vec3', arrayLength: 4 },
  },
  {
    name: 'shadowViewProjection',
    wgslType: 'mat4x4<f32>',
    glsl: { name: 'uShadowViewProjection', type: 'mat4' },
  },
  {
    name: 'shadowParams',
    wgslType: 'vec4<f32>',
    comment: 'x = depth bias, y = normal bias, z = strength, w = light index (-1 = disabled)',
    glsl: { name: 'uShadowParams', type: 'vec4' },
  },
  {
    name: 'pointLightPositions',
    wgslType: 'array<vec4<f32>, 4>',
    comment: 'xyz = world position, w = range',
    glsl: { name: 'uPointLightPositions', type: 'vec4', arrayLength: 4 },
  },
  {
    name: 'pointLightColors',
    wgslType: 'array<vec4<f32>, 4>',
    comment: 'rgb = color * intensity, a = decay',
    glsl: { name: 'uPointLightColors', type: 'vec4', arrayLength: 4 },
  },
  {
    name: 'spotLightPositions',
    wgslType: 'array<vec4<f32>, 4>',
    comment: 'xyz = world position, w = range',
    glsl: { name: 'uSpotLightPositions', type: 'vec4', arrayLength: 4 },
  },
  {
    name: 'spotLightDirections',
    wgslType: 'array<vec4<f32>, 4>',
    comment: 'xyz = travel direction, w = cos(outer half-angle)',
    glsl: { name: 'uSpotLightDirections', type: 'vec4', arrayLength: 4 },
  },
  {
    name: 'spotLightColors',
    wgslType: 'array<vec4<f32>, 4>',
    comment: 'rgb = color * intensity, a = decay',
    glsl: { name: 'uSpotLightColors', type: 'vec4', arrayLength: 4 },
  },
  {
    name: 'spotLightParams',
    wgslType: 'array<vec4<f32>, 4>',
    comment: 'x = cos(inner half-angle), yzw unused',
    glsl: { name: 'uSpotLightParams', type: 'vec4', arrayLength: 4 },
  },
  {
    name: 'renderParams',
    wgslType: 'vec4<f32>',
    comment:
      'x = shadow PCF radius in texels (0 = hard), y = shadow map texel size (1 / size),\n' +
      'z = linear color workflow (1) or display-referred (0), w = output sRGB encode (1) or raw (0)',
    glsl: { name: 'uRenderParams', type: 'vec4' },
  },
  {
    name: 'spotShadowViewProjection',
    wgslType: 'mat4x4<f32>',
    glsl: { name: 'uSpotShadowViewProjection', type: 'mat4' },
  },
  {
    name: 'spotShadowParams',
    wgslType: 'vec4<f32>',
    comment: 'x = depth bias, y = normal bias, z = strength, w = light index (-1 = disabled)',
    glsl: { name: 'uSpotShadowParams', type: 'vec4' },
  },
  {
    name: 'pointShadowParams',
    wgslType: 'vec4<f32>',
    comment: 'x = depth bias, y = normal bias, z = strength, w = light index (-1 = disabled)',
    glsl: { name: 'uPointShadowParams', type: 'vec4' },
  },
  {
    name: 'shadowRenderParams',
    wgslType: 'vec4<f32>',
    comment: 'x = spot softness in texels, y = spot texel size, z = point softness in texels, w = point texel size',
    glsl: { name: 'uShadowRenderParams', type: 'vec4' },
  },
  {
    name: 'pointShadowRange',
    wgslType: 'vec4<f32>',
    comment: 'x = near plane, y = far plane, zw unused',
    glsl: { name: 'uPointShadowRange', type: 'vec4' },
  },
  {
    name: 'fogColor',
    wgslType: 'vec4<f32>',
    comment: 'rgb = fog color, a = maximum fog amount (0..1)',
    glsl: { name: 'uFogColor', type: 'vec4' },
  },
  {
    name: 'fogParams',
    wgslType: 'vec4<f32>',
    comment: 'x = mode (0 off, 1 linear, 2 exp2), y = near (linear) or density (exp2), z = far (linear), w unused',
    glsl: { name: 'uFogParams', type: 'vec4' },
  },
] as const;

/** Group-1 material uniform fields (16 floats / 64 bytes). */
export const MATERIAL_UNIFORM_FIELDS = [
  {
    name: 'color',
    wgslType: 'vec4<f32>',
    comment: 'rgb = base color, a = opacity',
    glsl: { name: 'uMaterialColor', type: 'vec4' },
  },
  {
    name: 'params',
    wgslType: 'vec4<f32>',
    comment: 'x = shininess, yz = normal scale, w = uv scale',
    glsl: { name: 'uMaterialParams', type: 'vec4' },
  },
  {
    name: 'pbrParams',
    wgslType: 'vec4<f32>',
    comment: 'x = metallic factor, y = roughness factor, z = occlusion strength, w = fog enabled (1) or disabled (0)',
    glsl: { name: 'uMaterialPbr', type: 'vec4' },
  },
  {
    name: 'emissive',
    wgslType: 'vec4<f32>',
    comment: 'rgb = emissive color',
    glsl: { name: 'uMaterialEmissive', type: 'vec4' },
  },
] as const;

/** Group-2 object uniform fields (32 floats / 128 bytes). */
export const OBJECT_UNIFORM_FIELDS = [
  { name: 'model', wgslType: 'mat4x4<f32>' },
  { name: 'normalMatrix', wgslType: 'mat4x4<f32>' },
] as const;

/** Group-0 frame uniform layout used by `Renderer`, material WGSL and WebGL GLSL. */
export const FRAME_UNIFORM_LAYOUT = buildUniformLayout('FrameUniforms', FRAME_UNIFORM_FIELDS);
/** Group-1 material uniform layout shared by `Material`, material WGSL and WebGL GLSL. */
export const MATERIAL_UNIFORM_LAYOUT = buildUniformLayout('MaterialUniforms', MATERIAL_UNIFORM_FIELDS);
/** Group-2 object uniform layout shared by `Renderer`, material WGSL and the shadow shader. */
export const OBJECT_UNIFORM_LAYOUT = buildUniformLayout('ObjectUniforms', OBJECT_UNIFORM_FIELDS);
