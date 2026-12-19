import { describe, expect, it } from 'vitest';
import { assembleMaterialShader } from '../src/core/material/assembleMaterial';
import { Material, MATERIAL_UNIFORM_FLOATS } from '../src/core/material/Material';
import { lambertDefinition } from '../src/core/material/materials';
import {
  FRAME_UNIFORM_FIELDS,
  FRAME_UNIFORM_LAYOUT,
  MATERIAL_UNIFORM_FIELDS,
  MATERIAL_UNIFORM_LAYOUT,
  OBJECT_UNIFORM_FIELDS,
  OBJECT_UNIFORM_LAYOUT,
  buildUniformLayout,
  uniformFieldFloats,
} from '../src/core/shader/uniformLayout';
import { SHADOW_SHADER_WGSL } from '../src/core/shader/shadowShader';
import { createWebGLMaterialShader } from '../src/core/webgl/shaders';

describe('Uniform layouts', () => {
  it('lays out frame, material and object layouts with exact offsets and sizes', () => {
    expect(FRAME_UNIFORM_LAYOUT.name).toBe('FrameUniforms');
    expect(FRAME_UNIFORM_LAYOUT.floats).toBe(220);
    expect(FRAME_UNIFORM_LAYOUT.bytes).toBe(880);
    expect(FRAME_UNIFORM_LAYOUT.offsets).toEqual({
      viewProjection: 0,
      cameraPosition: 16,
      time: 20,
      ambientColor: 24,
      lightDirections: 28,
      lightColors: 44,
      shadowViewProjection: 60,
      shadowParams: 76,
      pointLightPositions: 80,
      pointLightColors: 96,
      spotLightPositions: 112,
      spotLightDirections: 128,
      spotLightColors: 144,
      spotLightParams: 160,
      renderParams: 176,
      spotShadowViewProjection: 180,
      spotShadowParams: 196,
      pointShadowParams: 200,
      shadowRenderParams: 204,
      pointShadowRange: 208,
      fogColor: 212,
      fogParams: 216,
    });
    expect(FRAME_UNIFORM_FIELDS).toHaveLength(22);

    expect(MATERIAL_UNIFORM_LAYOUT.name).toBe('MaterialUniforms');
    expect(MATERIAL_UNIFORM_LAYOUT.floats).toBe(16);
    expect(MATERIAL_UNIFORM_LAYOUT.bytes).toBe(64);
    expect(MATERIAL_UNIFORM_LAYOUT.offsets).toEqual({
      color: 0,
      params: 4,
      pbrParams: 8,
      emissive: 12,
    });
    expect(MATERIAL_UNIFORM_FIELDS).toHaveLength(4);

    expect(OBJECT_UNIFORM_LAYOUT.name).toBe('ObjectUniforms');
    expect(OBJECT_UNIFORM_LAYOUT.floats).toBe(32);
    expect(OBJECT_UNIFORM_LAYOUT.bytes).toBe(128);
    expect(OBJECT_UNIFORM_LAYOUT.offsets).toEqual({ model: 0, normalMatrix: 16 });
    expect(OBJECT_UNIFORM_FIELDS).toHaveLength(2);

    // Every layout packs whole vec4 slots back-to-back.
    for (const layout of [FRAME_UNIFORM_LAYOUT, MATERIAL_UNIFORM_LAYOUT, OBJECT_UNIFORM_LAYOUT] as const) {
      const offsets = layout.offsets as Record<string, number>;
      let next = 0;
      for (const field of layout.fields) {
        expect(offsets[field.name]).toBe(next);
        expect(offsets[field.name] % 4).toBe(0);
        next += uniformFieldFloats(field.wgslType);
      }
      expect(next).toBe(layout.floats);
    }
  });

  it('builds custom layouts and rejects duplicate or unsupported fields', () => {
    const layout = buildUniformLayout('CustomUniforms', [
      { name: 'a', wgslType: 'vec4<f32>', comment: 'first\nsecond' },
      { name: 'b', wgslType: 'mat4x4<f32>' },
      { name: 'c', wgslType: 'array<vec4<f32>, 2>', glsl: { name: 'uC', type: 'vec4', arrayLength: 2 } },
      { name: 'd', wgslType: 'vec4<f32>', glsl: { name: 'uD', type: 'vec3' } },
    ] as const);
    expect(layout.offsets).toEqual({ a: 0, b: 4, c: 20, d: 28 });
    expect(layout.floats).toBe(32);
    expect(layout.bytes).toBe(128);
    expect(layout.wgslStruct).toBe(
      'struct CustomUniforms {\n' +
        '  // first\n' +
        '  // second\n' +
        '  a: vec4<f32>,\n' +
        '  b: mat4x4<f32>,\n' +
        '  c: array<vec4<f32>, 2>,\n' +
        '  d: vec4<f32>,\n' +
        '};',
    );
    expect(layout.glslNames).toEqual({ c: 'uC', d: 'uD' });
    expect(layout.glslDeclarations).toBe('uniform vec4 uC[2];\nuniform vec3 uD;');
    expect(uniformFieldFloats('mat4x4<f32>')).toBe(16);
    expect(uniformFieldFloats('vec4<f32>')).toBe(4);
    expect(uniformFieldFloats('array<vec4<f32>, 4>')).toBe(16);

    expect(() =>
      buildUniformLayout('Bad', [
        { name: 'x', wgslType: 'vec4<f32>' },
        { name: 'x', wgslType: 'vec4<f32>' },
      ]),
    ).toThrow('[wgsl-engine] Duplicate uniform field "x" in Bad.');
    expect(() =>
      buildUniformLayout('Bad', [
        { name: 'x', wgslType: 'vec4<f32>', glsl: { name: 'uX', type: 'vec4' } },
        { name: 'y', wgslType: 'vec4<f32>', glsl: { name: 'uX', type: 'vec4' } },
      ]),
    ).toThrow('[wgsl-engine] Duplicate GLSL uniform "uX" in Bad.');
    expect(() => uniformFieldFloats('f32' as never)).toThrow(
      '[wgsl-engine] Unsupported uniform field type "f32".',
    );
  });

  it('generates WGSL structs with fields and comments for material and shadow shaders', () => {
    const { wgslStruct } = FRAME_UNIFORM_LAYOUT;
    expect(wgslStruct.startsWith('struct FrameUniforms {\n')).toBe(true);
    expect(wgslStruct).toContain('  viewProjection: mat4x4<f32>,\n');
    expect(wgslStruct).toContain('  lightDirections: array<vec4<f32>, 4>,\n');
    expect(wgslStruct).toContain('  // xyz = world position, w = range\n  pointLightPositions: array<vec4<f32>, 4>,\n');
    expect(wgslStruct).toContain(
      '  // x = shadow PCF radius in texels (0 = hard), y = shadow map texel size (1 / size),\n' +
        '  // z = linear color workflow (1) or display-referred (0), w = output sRGB encode (1) or raw (0)\n' +
        '  renderParams: vec4<f32>,\n',
    );
    expect(wgslStruct.endsWith('\n};')).toBe(true);

    const materialShader = assembleMaterialShader(lambertDefinition);
    expect(materialShader).toContain(FRAME_UNIFORM_LAYOUT.wgslStruct);
    expect(materialShader).toContain(OBJECT_UNIFORM_LAYOUT.wgslStruct);
    expect(materialShader).toContain(MATERIAL_UNIFORM_LAYOUT.wgslStruct);

    expect(SHADOW_SHADER_WGSL).toContain(OBJECT_UNIFORM_LAYOUT.wgslStruct);
  });

  it('derives GLSL declarations and names for the WebGL fallback', () => {
    expect(FRAME_UNIFORM_LAYOUT.glslNames).toEqual({
      cameraPosition: 'uCameraPosition',
      ambientColor: 'uAmbientColor',
      lightDirections: 'uLightDirections',
      lightColors: 'uLightColors',
      shadowViewProjection: 'uShadowViewProjection',
      shadowParams: 'uShadowParams',
      pointLightPositions: 'uPointLightPositions',
      pointLightColors: 'uPointLightColors',
      spotLightPositions: 'uSpotLightPositions',
      spotLightDirections: 'uSpotLightDirections',
      spotLightColors: 'uSpotLightColors',
      spotLightParams: 'uSpotLightParams',
      renderParams: 'uRenderParams',
      spotShadowViewProjection: 'uSpotShadowViewProjection',
      spotShadowParams: 'uSpotShadowParams',
      pointShadowParams: 'uPointShadowParams',
      shadowRenderParams: 'uShadowRenderParams',
      pointShadowRange: 'uPointShadowRange',
      fogColor: 'uFogColor',
      fogParams: 'uFogParams',
    });
    expect(MATERIAL_UNIFORM_LAYOUT.glslNames).toEqual({
      color: 'uMaterialColor',
      params: 'uMaterialParams',
      pbrParams: 'uMaterialPbr',
      emissive: 'uMaterialEmissive',
    });
    expect(OBJECT_UNIFORM_LAYOUT.glslNames).toEqual({});

    const frameLines = FRAME_UNIFORM_LAYOUT.glslDeclarations.split('\n');
    expect(frameLines).toHaveLength(20);
    expect(frameLines).toContain('uniform vec3 uCameraPosition;');
    expect(frameLines).toContain('uniform vec3 uAmbientColor;');
    expect(frameLines).toContain('uniform vec3 uLightDirections[4];');
    expect(frameLines).toContain('uniform vec3 uLightColors[4];');
    expect(frameLines).toContain('uniform mat4 uShadowViewProjection;');
    expect(frameLines).toContain('uniform vec4 uPointLightPositions[4];');
    expect(frameLines).toContain('uniform vec4 uRenderParams;');
    expect(frameLines).toContain('uniform vec4 uFogColor;');
    expect(frameLines).toContain('uniform vec4 uFogParams;');
    const materialLines = MATERIAL_UNIFORM_LAYOUT.glslDeclarations.split('\n');
    expect(materialLines).toEqual([
      'uniform vec4 uMaterialColor;',
      'uniform vec4 uMaterialParams;',
      'uniform vec4 uMaterialPbr;',
      'uniform vec4 uMaterialEmissive;',
    ]);

    const shader = createWebGLMaterialShader('pbr', false);
    expect(shader.fragment).toContain(FRAME_UNIFORM_LAYOUT.glslDeclarations);
    expect(shader.fragment).toContain(MATERIAL_UNIFORM_LAYOUT.glslDeclarations);
  });

  it('packs Material fields at the offsets declared by the layout', () => {
    expect(MATERIAL_UNIFORM_FLOATS).toBe(MATERIAL_UNIFORM_LAYOUT.floats);
    const material = new Material(lambertDefinition, {
      color: [0.25, 0.5, 0.75],
      opacity: 0.5,
      shininess: 7,
      normalScale: [2, 3],
      uvScale: 4,
      metallic: 0.3,
      roughness: 0.8,
      occlusionStrength: 0.25,
      emissive: [0.1, 0.2, 0.3],
    });
    const data = material.uniformData;
    const o = MATERIAL_UNIFORM_LAYOUT.offsets;
    expect(data).toHaveLength(MATERIAL_UNIFORM_LAYOUT.floats);
    expect(Array.from(data.slice(o.color, o.color + 4))).toEqual([0.25, 0.5, 0.75, 0.5]);
    expect(Array.from(data.slice(o.params, o.params + 4))).toEqual([7, 2, 3, 4]);
    expect(data[o.pbrParams]).toBeCloseTo(0.3, 6);
    expect(data[o.pbrParams + 1]).toBeCloseTo(0.8, 6);
    expect(data[o.pbrParams + 2]).toBeCloseTo(0.25, 6);
    // Default fog flag: enabled (1); pass `fog: false` to opt a material out.
    expect(data[o.pbrParams + 3]).toBe(1);
    expect(material.fog).toBe(true);
    material.setFog(false);
    expect(data[o.pbrParams + 3]).toBe(0);
    expect(data[o.emissive]).toBeCloseTo(0.1, 6);
    expect(data[o.emissive + 1]).toBeCloseTo(0.2, 6);
    expect(data[o.emissive + 2]).toBeCloseTo(0.3, 6);
    expect(data[o.emissive + 3]).toBe(0);
  });
});
