import { describe, expect, it } from 'vitest';
import type { Geometry } from '../src/core/buffer/Geometry';
import type { Texture } from '../src/core/gpu/Texture';
import { assembleMaterialShader } from '../src/core/material/assembleMaterial';
import { defineMaterial, type MaterialDefinition } from '../src/core/material/defineMaterial';
import { Material, MATERIAL_UNIFORM_FLOATS } from '../src/core/material/Material';
import {
  BasicMaterial,
  BlinnPhongMaterial,
  LambertMaterial,
  PbrMaterial,
  basicDefinition,
  blinnPhongDefinition,
  lambertDefinition,
  pbrDefinition,
} from '../src/core/material/materials';
import { colorToRgb } from '../src/core/math/Color';
import {
  AmbientLight,
  DirectionalLight,
  PointLight,
  SpotLight,
  MAX_DIRECTIONAL_LIGHTS,
  MAX_POINT_LIGHTS,
  MAX_SPOT_LIGHTS,
} from '../src/core/scene/Light';
import { Mesh } from '../src/core/scene/Mesh';
import { Scene } from '../src/core/scene/Scene';

describe('colorToRgb', () => {
  it('converts 0xRRGGBB integers to 0..1 floats', () => {
    const [r, g, b] = colorToRgb(0x4a9eff);
    expect(r).toBeCloseTo(0x4a / 255, 6);
    expect(g).toBeCloseTo(0x9e / 255, 6);
    expect(b).toBeCloseTo(1, 6);
  });

  it('passes through float triples', () => {
    expect(colorToRgb([0.1, 0.2, 0.3])).toEqual([0.1, 0.2, 0.3]);
  });
});

describe('defineMaterial', () => {
  it('returns the definition unchanged', () => {
    const definition = defineMaterial({
      name: 'custom',
      wgsl: 'fn x() {}',
      ambientFunction: 'x',
      lightFunction: 'x',
    });
    expect(definition.name).toBe('custom');
    expect(definition.ambientFunction).toBe('x');
    expect(definition.lightFunction).toBe('x');
  });
});

describe('assembleMaterialShader', () => {
  it('wraps the material WGSL with engine interface and entry points', () => {
    const code = assembleMaterialShader(blinnPhongDefinition);
    expect(code).toContain('struct FrameUniforms');
    expect(code).toContain('struct ObjectUniforms');
    expect(code).toContain('struct MaterialUniforms');
    expect(code).toContain('@group(0) @binding(0)');
    expect(code).toContain('@group(0) @binding(1) var shadowTexture: texture_depth_2d;');
    expect(code).toContain('@group(0) @binding(2) var shadowSampler: sampler_comparison;');
    expect(code).toContain('@group(1) @binding(0)');
    expect(code).toContain('@group(1) @binding(1) var baseColorTexture: texture_2d<f32>');
    expect(code).toContain('@group(1) @binding(2) var materialSampler: sampler');
    expect(code).toContain('@group(1) @binding(3) var normalTexture: texture_2d<f32>');
    expect(code).toContain('@group(1) @binding(4) var metallicRoughnessTexture: texture_2d<f32>');
    expect(code).toContain('@group(1) @binding(5) var emissiveTexture: texture_2d<f32>');
    expect(code).toContain('@group(1) @binding(6) var occlusionTexture: texture_2d<f32>');
    expect(code).toContain('@group(2) @binding(0)');
    expect(code).toContain('@location(3) uv: vec2<f32>');
    expect(code).toContain('out.uv = input.uv;');
    expect(code).toContain('fn perturbNormalFromMap(');
    expect(code).toContain('fn vs_main(');
    expect(code).toContain('fn fs_main(');
    expect(code).toContain('fn blinnPhongAmbient(');
    expect(code).toContain('fn blinnPhongLight(');
    expect(code).toContain('fn lambertDiffuse(');
    expect(code).toContain('fn blinnPhongSpecular(');
    // fs_main samples textures in UV * uvScale space and perturbs the normal.
    expect(code).toContain('let uv = input.uv * material.params.w;');
    expect(code).toContain('textureSample(baseColorTexture, materialSampler, uv)');
    expect(code).toContain('textureSample(normalTexture, materialSampler, uv)');
    expect(code).toContain('perturbNormalFromMap(');
    expect(code).toContain('tangentNormal.x * material.params.y');
    expect(code).toContain('tangentNormal.y * material.params.z');
    // fs_main decodes colors when the linear workflow flag is set and calls the ambient wrapper once.
    expect(code).toMatch(/var shaded = engineAmbient\(baseColor, ambientColor, material\.params, pbr\) \* occlusion;/);
    expect(code).toContain('fn engineAmbient(baseColor: vec3<f32>, ambientColor: vec3<f32>, params: vec4<f32>, pbr: vec4<f32>) -> vec3<f32> {');
    expect(code).toContain('return blinnPhongAmbient(baseColor, ambientColor, params);');
    expect(code).toContain('return blinnPhongLight(normal, viewDir, baseColor, lightDir, lightColor, params);');
    expect(code).toContain('let ambientColor = decodeColor(frame.ambientColor.rgb, linearWorkflow);');
    expect(code).toMatch(/for \(var i = 0; i < 4; i\+\+\)/);
    expect(code).toMatch(/shaded \+= engineLight\(/);
    expect(code).toContain('clamp(material.pbrParams.x * metallicRoughness.b, 0.0, 1.0)');
    expect(code).toContain('clamp(material.pbrParams.y * metallicRoughness.g, 0.0, 1.0)');
    expect(code).toContain('textureSample(metallicRoughnessTexture, materialSampler, uv)');
    expect(code).toContain('textureSample(emissiveTexture, materialSampler, uv)');
    expect(code).toContain('textureSample(occlusionTexture, materialSampler, uv)');
    expect(code).toContain('shaded += emissive;');
    expect(code).toContain('frame.lightDirections[i].xyz');
    expect(code).toContain('let lightColor = decodeColor(frame.lightColors[i].rgb, linearWorkflow);');
    expect(code).toContain('let lightColor = decodeColor(frame.pointLightColors[i].rgb, linearWorkflow);');
    expect(code).toContain('let lightColor = decodeColor(frame.spotLightColors[i].rgb, linearWorkflow);');
    expect(code).toContain('decodeColor(material.color.rgb, linearWorkflow) * decodeColor(input.color, linearWorkflow) * textureColor');
    expect(code).toContain('let textureColor = decodeColor(sampled.rgb, linearWorkflow);');
    expect(code).toContain('let linearWorkflow = frame.renderParams.z > 0.5;');
    expect(code).toContain('if (frame.renderParams.w > 0.5) {\n    shaded = linearToSrgb(shaded);\n  }');
    expect(code).toContain('fn srgbToLinear(');
    expect(code).toContain('fn linearToSrgb(');
    expect(code).toContain('fn decodeColor(');
    expect(code).toContain('c <= 0.04045');
    expect(code).toContain('0.0031308');
    expect(code).toContain('let sampled = textureSample(baseColorTexture, materialSampler, uv);');
    expect(code).toContain('let alpha = material.color.a * sampled.a;');
    expect(code).toContain('return vec4<f32>(shaded, alpha);');
    // fs_main scales the shadow-casting light's contribution by the sampled shadow factor.
    expect(code).toContain('fn sampleShadow(');
    expect(code).toContain('let reference = ndc.z - frame.shadowParams.x;');
    expect(code).toContain('textureSampleCompareLevel(shadowTexture, shadowSampler, uv, reference)');
    // PCF: 3x3 taps and out-of-map taps treated as lit when renderParams.x (radius) > 0.
    expect(code).toContain('let radius = frame.renderParams.x;');
    expect(code).toContain('let texel = frame.renderParams.y * radius;');
    expect(code).toContain('for (var y = -1; y <= 1; y++)');
    expect(code).toContain('for (var x = -1; x <= 1; x++)');
    expect(code).toContain('textureSampleCompareLevel(shadowTexture, shadowSampler, sampleUv, reference)');
    expect(code).toContain('lit = lit / 9.0;');
    expect(code).toContain('let shadowIndex = i32(frame.shadowParams.w);');
    expect(code).toContain('if (i == shadowIndex)');
    expect(code).toContain('shadowFactor = sampleShadow(input.worldPosition, faceNormal);');
    expect(code).toContain(') * shadowFactor;');
    expect(code).toContain('material.params');
    // Back faces are lit with a flipped normal so double-sided materials shade both sides.
    expect(code).toContain('@builtin(front_facing) frontFacing: bool');
    expect(code).toContain('let faceNormal = select(-input.normal, input.normal, frontFacing);');
    expect(code).toContain('let normal = perturbNormalFromMap(\n    faceNormal,');
    // Material chunk is pure: no bindings or entry points of its own.
    expect(blinnPhongDefinition.wgsl).not.toContain('@group');
    expect(blinnPhongDefinition.wgsl).not.toContain('@fragment');
    expect(blinnPhongDefinition.wgsl).not.toContain('@vertex');
  });

  it('labels the material section and calls each built-in material function', () => {
    const basic = assembleMaterialShader(basicDefinition);
    expect(basic).toContain('// ---- material: basic ----');
    expect(basic).toMatch(/var shaded = engineAmbient\(/);
    expect(basic).toContain('return basicAmbient(baseColor, ambientColor, params);');
    expect(basic).toMatch(/shaded \+= engineLight\(/);
    expect(basic).toContain('return basicLight(normal, viewDir, baseColor, lightDir, lightColor, params);');

    const lambert = assembleMaterialShader(lambertDefinition);
    expect(lambert).toContain('return lambertAmbient(baseColor, ambientColor, params);');
    expect(lambert).toContain('return lambertLight(normal, viewDir, baseColor, lightDir, lightColor, params);');
    expect(lambert).toContain('fn lambertDiffuse(');
    expect(lambert).not.toContain('fn blinnPhongLight(');
  });

  it('passes the pbr vector to definitions that declare pbr functions', () => {
    const pbr = assembleMaterialShader(pbrDefinition);
    expect(pbr).toContain('// ---- material: pbr ----');
    expect(pbr).toContain('return pbrAmbient(baseColor, ambientColor, params, pbr);');
    expect(pbr).toContain('return pbrLight(normal, viewDir, baseColor, lightDir, lightColor, params, pbr);');
    expect(pbr).toContain('fn pbrLight(');
    expect(pbr).toContain('pbrParams: vec4<f32>,');
    expect(pbr).toContain('emissive: vec4<f32>,');
  });

  it('lets a custom definition plug its own ambient and light functions', () => {
    const definition: MaterialDefinition = defineMaterial({
      name: 'custom',
      wgsl: [
        'fn customAmbient(baseColor: vec3<f32>, ambientColor: vec3<f32>, params: vec4<f32>) -> vec3<f32> { return baseColor; }',
        'fn customLight(n: vec3<f32>, v: vec3<f32>, b: vec3<f32>, l: vec3<f32>, c: vec3<f32>, p: vec4<f32>) -> vec3<f32> { return n; }',
      ].join('\n'),
      ambientFunction: 'customAmbient',
      lightFunction: 'customLight',
    });
    const code = assembleMaterialShader(definition);
    expect(code).toContain('fn customAmbient(');
    expect(code).toContain('fn customLight(');
    expect(code).toMatch(/var shaded = engineAmbient\(/);
    expect(code).toMatch(/shaded \+= engineLight\(/);
    expect(code).toContain('return customAmbient(baseColor, ambientColor, params);');
    expect(code).toContain('return customLight(normal, viewDir, baseColor, lightDir, lightColor, params);');
  });
});

describe('Material', () => {
  it('packs color into color vec4 and shininess/normalScale/uvScale into params', () => {
    const material = new BlinnPhongMaterial({ color: 0x4a9eff, shininess: 64 });
    expect(material.uniformData.length).toBe(MATERIAL_UNIFORM_FLOATS);
    expect(material.uniformData[0]).toBeCloseTo(0x4a / 255, 6);
    expect(material.uniformData[1]).toBeCloseTo(0x9e / 255, 6);
    expect(material.uniformData[2]).toBeCloseTo(1, 6);
    expect(material.uniformData[3]).toBe(1);
    expect(material.opacity).toBe(1);
    expect(material.transparent).toBe(false);
    expect(material.depthWrite).toBe(true);
    expect(material.uniformData[4]).toBe(64); // params.x
    expect(material.uniformData[5]).toBe(1); // params.y
    expect(material.uniformData[6]).toBe(1); // params.z
    expect(material.uniformData[7]).toBe(1); // params.w
    expect(material.shininess).toBe(64);
    expect(material.normalScale).toEqual([1, 1]);
    expect(material.uvScale).toBe(1);
    expect(material.map).toBeNull();
    expect(material.normalMap).toBeNull();
  });

  it('stores normalScale, uvScale, map and normalMap and allows swapping them at runtime', () => {
    const map = { view: 'map-view', sampler: 'map-sampler' } as unknown as Texture;
    const normalMap = { view: 'normal-view', sampler: 'normal-sampler' } as unknown as Texture;
    const material = new LambertMaterial({ normalScale: [2, -0.5], uvScale: 4, map, normalMap });
    expect(material.normalScale).toEqual([2, -0.5]);
    expect(material.uniformData[5]).toBe(2);
    expect(material.uniformData[6]).toBe(-0.5);
    expect(material.uvScale).toBe(4);
    expect(material.uniformData[7]).toBe(4);
    expect(material.map).toBe(map);
    expect(material.normalMap).toBe(normalMap);

    material.setNormalScale(1.5);
    expect(material.normalScale).toEqual([1.5, 1.5]);
    material.setUvScale(2);
    expect(material.uvScale).toBe(2);
    material.setMap(null);
    material.setNormalMap(null);
    expect(material.map).toBeNull();
    expect(material.normalMap).toBeNull();
  });

  it('stores opacity in color.a and derives transparent/depthWrite defaults from it', () => {
    const opaque = new LambertMaterial();
    expect(opaque.opacity).toBe(1);
    expect(opaque.transparent).toBe(false);
    expect(opaque.depthWrite).toBe(true);

    const glass = new LambertMaterial({ color: 0x4aa3ff, opacity: 0.4 });
    expect(glass.uniformData[3]).toBeCloseTo(0.4, 6);
    expect(glass.opacity).toBeCloseTo(0.4, 6);
    expect(glass.transparent).toBe(true);
    expect(glass.depthWrite).toBe(false);

    // Clamped to 0..1 and toggles transparent automatically unless overridden.
    glass.setOpacity(2);
    expect(glass.opacity).toBe(1);
    expect(glass.transparent).toBe(false);
    expect(glass.depthWrite).toBe(true);
    glass.setOpacity(-1);
    expect(glass.opacity).toBe(0);
    expect(glass.transparent).toBe(true);

    // Runtime color changes keep the current opacity.
    glass.setOpacity(0.5);
    glass.setColor(0xff0000);
    expect(glass.opacity).toBe(0.5);
    expect(glass.uniformData[3]).toBe(0.5);
  });

  it('allows forcing transparent and depthWrite independently', () => {
    const forcedBlend = new LambertMaterial({ opacity: 1, transparent: true });
    expect(forcedBlend.transparent).toBe(true);
    expect(forcedBlend.depthWrite).toBe(false);

    const opaqueWithOpacity = new LambertMaterial({ opacity: 0.5, transparent: false });
    expect(opaqueWithOpacity.transparent).toBe(false);
    expect(opaqueWithOpacity.depthWrite).toBe(true);

    const glassWritingDepth = new LambertMaterial({ opacity: 0.5, depthWrite: true });
    expect(glassWritingDepth.transparent).toBe(true);
    expect(glassWritingDepth.depthWrite).toBe(true);

    // Passing null restores the automatic rules.
    glassWritingDepth.setDepthWrite(null);
    expect(glassWritingDepth.depthWrite).toBe(false);
    forcedBlend.setTransparent(null);
    expect(forcedBlend.transparent).toBe(false);
    forcedBlend.setOpacity(0.3);
    expect(forcedBlend.transparent).toBe(true);
    expect(forcedBlend.depthWrite).toBe(false);
  });

  it('applies per-definition defaults', () => {
    expect(new BasicMaterial().definition).toBe(basicDefinition);
    expect(new LambertMaterial().definition).toBe(lambertDefinition);
    expect(new BlinnPhongMaterial().definition).toBe(blinnPhongDefinition);
    expect(new BlinnPhongMaterial().shininess).toBe(32);
    expect(new BasicMaterial().color).toEqual([1, 1, 1]);

    const custom = defineMaterial({
      name: 'custom',
      wgsl: 'fn customAmbient() -> vec3<f32> { return vec3<f32>(0.0); }',
      ambientFunction: 'customAmbient',
      lightFunction: 'customAmbient',
      defaults: {
        color: [0.25, 0.5, 0.75],
        opacity: 0.6,
        transparent: true,
        depthWrite: true,
        shininess: 8,
        normalScale: [1, 0.5],
        uvScale: 3,
      },
    });
    const material = new Material(custom);
    expect(material.color).toEqual([0.25, 0.5, 0.75]);
    expect(material.opacity).toBeCloseTo(0.6, 6);
    expect(material.transparent).toBe(true);
    expect(material.depthWrite).toBe(true);
    expect(material.shininess).toBe(8);
    expect(material.normalScale).toEqual([1, 0.5]);
    expect(material.uvScale).toBe(3);

    // Explicit params override definition defaults.
    const override = new Material(custom, { opacity: 0.9, transparent: false, depthWrite: false });
    expect(override.opacity).toBeCloseTo(0.9, 6);
    expect(override.transparent).toBe(false);
    expect(override.depthWrite).toBe(false);
  });

  it('defaults render state and stores cull/front-face/blend/depth-compare overrides', () => {
    const material = new LambertMaterial();
    expect(material.cullMode).toBe('back');
    expect(material.frontFace).toBe('ccw');
    expect(material.blendMode).toBe('normal');
    expect(material.depthCompare).toBe('less');
    expect(material.transparent).toBe(false);
    expect(material.depthWrite).toBe(true);

    expect(material.setCullMode('none')).toBe(material);
    expect(material.cullMode).toBe('none');
    expect(material.setFrontFace('cw').frontFace).toBe('cw');
    expect(material.setDepthCompare('less-equal').depthCompare).toBe('less-equal');

    // Non-normal blend modes imply transparency and turn depth writes off automatically.
    material.setBlendMode('additive');
    expect(material.blendMode).toBe('additive');
    expect(material.transparent).toBe(true);
    expect(material.depthWrite).toBe(false);
    material.setBlendMode('multiply');
    expect(material.transparent).toBe(true);
    material.setBlendMode('normal');
    expect(material.transparent).toBe(false);
    expect(material.depthWrite).toBe(true);

    // Explicit transparent/depthWrite still win over the blend-mode rule.
    const opaqueAdditive = new LambertMaterial({ blendMode: 'additive', transparent: false });
    expect(opaqueAdditive.blendMode).toBe('additive');
    expect(opaqueAdditive.transparent).toBe(false);
    expect(opaqueAdditive.depthWrite).toBe(true);
  });

  it('applies render-state defaults from the material definition', () => {
    const custom = defineMaterial({
      name: 'custom-state',
      wgsl: 'fn customAmbient() -> vec3<f32> { return vec3<f32>(0.0); }',
      ambientFunction: 'customAmbient',
      lightFunction: 'customAmbient',
      defaults: { cullMode: 'none', frontFace: 'cw', blendMode: 'additive', depthCompare: 'less-equal' },
    });
    const material = new Material(custom);
    expect(material.cullMode).toBe('none');
    expect(material.frontFace).toBe('cw');
    expect(material.blendMode).toBe('additive');
    expect(material.depthCompare).toBe('less-equal');
    expect(material.transparent).toBe(true);

    const override = new Material(custom, { cullMode: 'front', frontFace: 'ccw', blendMode: 'normal', depthCompare: 'always' });
    expect(override.cullMode).toBe('front');
    expect(override.frontFace).toBe('ccw');
    expect(override.blendMode).toBe('normal');
    expect(override.depthCompare).toBe('always');
    expect(override.transparent).toBe(false);
  });

  it('supports mutating color and shininess after construction', () => {
    const material = new LambertMaterial({ color: [0.2, 0.4, 0.6] });
    material.setColor(0xff0000);
    material.setShininess(12);
    expect(material.color[0]).toBeCloseTo(1, 6);
    expect(material.color[1]).toBe(0);
    expect(material.color[2]).toBe(0);
    expect(material.uniformData[4]).toBe(12);
  });

  it('resolves blend presets with custom factor/equation overrides', () => {
    const material = new LambertMaterial();
    expect(material.hasCustomBlend).toBe(false);
    expect(material.blend).toEqual({
      srcColor: 'src-alpha',
      dstColor: 'one-minus-src-alpha',
      srcAlpha: 'one',
      dstAlpha: 'one-minus-src-alpha',
      equationColor: 'add',
      equationAlpha: 'add',
    });
    expect(material.transparent).toBe(false);

    // Overrides merge on top of the blendMode preset and imply transparency.
    expect(material.setBlend({ srcColor: 'one', dstColor: 'one-minus-src-color', equationColor: 'max' })).toBe(material);
    expect(material.hasCustomBlend).toBe(true);
    expect(material.blend).toEqual({
      srcColor: 'one',
      dstColor: 'one-minus-src-color',
      srcAlpha: 'one',
      dstAlpha: 'one-minus-src-alpha',
      equationColor: 'max',
      equationAlpha: 'add',
    });
    expect(material.transparent).toBe(true);
    expect(material.depthWrite).toBe(false);

    // Switching the preset keeps overrides applied to the new base.
    material.setBlendMode('additive');
    expect(material.blend.dstColor).toBe('one-minus-src-color');
    expect(material.blend.srcAlpha).toBe('one');

    // Empty or null overrides clear custom blending.
    material.setBlend({});
    expect(material.hasCustomBlend).toBe(false);
    expect(material.blend.dstColor).toBe('one');
    material.setBlend({ srcAlpha: 'dst-alpha' });
    expect(material.hasCustomBlend).toBe(true);
    expect(material.setBlend(null).hasCustomBlend).toBe(false);

    // Constructor params and explicit transparency rules.
    const custom = new LambertMaterial({ blendMode: 'normal', blend: { equationColor: 'subtract' } });
    expect(custom.hasCustomBlend).toBe(true);
    expect(custom.blend.equationColor).toBe('subtract');
    expect(custom.transparent).toBe(true);
    const opaque = new LambertMaterial({ blend: { equationColor: 'subtract' }, transparent: false });
    expect(opaque.blend.equationColor).toBe('subtract');
    expect(opaque.transparent).toBe(false);
  });

  it('stores and validates per-material depth bias', () => {
    const material = new LambertMaterial();
    expect([material.depthBias, material.depthBiasSlopeScale, material.depthBiasClamp]).toEqual([0, 0, 0]);
    expect(material.setDepthBias(-2, -1.5, 0.25)).toBe(material);
    expect([material.depthBias, material.depthBiasSlopeScale, material.depthBiasClamp]).toEqual([-2, -1.5, 0.25]);
    expect(material.transparent).toBe(false);

    const fromParams = new LambertMaterial({ depthBias: 1, depthBiasSlopeScale: 2, depthBiasClamp: 3 });
    expect([fromParams.depthBias, fromParams.depthBiasSlopeScale, fromParams.depthBiasClamp]).toEqual([1, 2, 3]);

    expect(() => material.setDepthBias(Number.NaN)).toThrow('[wgsl-engine] Material depthBias must be a finite number, got NaN.');
    expect(() => material.setDepthBias(0, Number.POSITIVE_INFINITY)).toThrow(/depthBiasSlopeScale/);
    expect(() => new LambertMaterial({ depthBiasClamp: Number.NaN })).toThrow(/depthBiasClamp/);
  });

  it('merges stencil state over inert defaults and validates byte fields', () => {
    const material = new LambertMaterial();
    expect(material.hasCustomStencil).toBe(false);
    expect(material.stencil).toEqual({
      compare: 'always',
      reference: 0,
      readMask: 0xff,
      writeMask: 0xff,
      failOp: 'keep',
      depthFailOp: 'keep',
      passOp: 'keep',
    });

    expect(material.setStencil({ compare: 'equal', reference: 1, writeMask: 0 })).toBe(material);
    expect(material.hasCustomStencil).toBe(true);
    expect(material.stencil).toEqual({
      compare: 'equal',
      reference: 1,
      readMask: 0xff,
      writeMask: 0,
      failOp: 'keep',
      depthFailOp: 'keep',
      passOp: 'keep',
    });
    expect(material.transparent).toBe(false);

    // Every field is merged over the inert defaults; a non-zero reference alone counts as custom.
    material.setStencil({ reference: 2 });
    expect(material.stencil.compare).toBe('always');
    expect(material.hasCustomStencil).toBe(true);
    material.setStencil({ passOp: 'replace' });
    expect(material.hasCustomStencil).toBe(true);
    material.setStencil(null);
    expect(material.hasCustomStencil).toBe(false);
    expect(material.stencil.reference).toBe(0);

    expect(() => material.setStencil({ reference: 256 })).toThrow(
      '[wgsl-engine] Material stencil reference must be an integer in 0..255, got 256.',
    );
    expect(() => material.setStencil({ readMask: -1 })).toThrow(/stencil readMask/);
    expect(() => material.setStencil({ writeMask: 1.5 })).toThrow(/stencil writeMask/);

    const fromParams = new LambertMaterial({ stencil: { compare: 'equal', reference: 3, failOp: 'zero' } });
    expect(fromParams.hasCustomStencil).toBe(true);
    expect(fromParams.stencil.reference).toBe(3);
    expect(fromParams.stencil.failOp).toBe('zero');
    expect(fromParams.stencil.writeMask).toBe(0xff);
  });

  it('applies blend, depthBias and stencil defaults from the material definition', () => {
    const custom = defineMaterial({
      name: 'custom-extended-state',
      wgsl: 'fn customAmbient() -> vec3<f32> { return vec3<f32>(0.0); }',
      ambientFunction: 'customAmbient',
      lightFunction: 'customAmbient',
      defaults: {
        blend: { equationColor: 'max' },
        depthBias: -1,
        depthBiasSlopeScale: -2,
        depthBiasClamp: 0.5,
        stencil: { compare: 'equal', reference: 4, readMask: 0x0f, writeMask: 0xf0 },
      },
    });
    const material = new Material(custom);
    expect(material.blend.equationColor).toBe('max');
    expect(material.transparent).toBe(true);
    expect([material.depthBias, material.depthBiasSlopeScale, material.depthBiasClamp]).toEqual([-1, -2, 0.5]);
    expect(material.stencil).toEqual({
      compare: 'equal',
      reference: 4,
      readMask: 0x0f,
      writeMask: 0xf0,
      failOp: 'keep',
      depthFailOp: 'keep',
      passOp: 'keep',
    });

    const override = new Material(custom, {
      blend: null,
      depthBias: 0,
      depthBiasSlopeScale: 0,
      depthBiasClamp: 0,
      stencil: null,
    });
    expect(override.hasCustomBlend).toBe(false);
    expect(override.transparent).toBe(false);
    expect([override.depthBias, override.depthBiasSlopeScale, override.depthBiasClamp]).toEqual([0, 0, 0]);
    expect(override.hasCustomStencil).toBe(false);
  });
});

describe('lights', () => {
  it('normalizes directional light travel direction and defaults to straight down', () => {
    const fallback = new DirectionalLight();
    expect([fallback.direction.x, fallback.direction.y, fallback.direction.z]).toEqual([0, -1, 0]);
    expect(fallback.intensity).toBe(1);
    expect(fallback.color.x).toBe(1);

    const light = new DirectionalLight({ direction: [0, -2, 0], color: 0xff8000, intensity: 2 });
    expect(light.direction.y).toBeCloseTo(-1, 6);
    expect(light.color.x).toBeCloseTo(1, 6);
    expect(light.color.y).toBeCloseTo(0x80 / 255, 6);
    expect(light.intensity).toBe(2);
    expect(light.castShadow).toBe(false);
    expect(light.shadowMapSize).toBe(1024);
    expect(light.shadowExtent).toBe(6);
    expect(light.shadowBias).toBeCloseTo(0.0015, 6);
    expect(light.shadowNormalBias).toBeCloseTo(0.04, 6);
    expect(light.shadowStrength).toBe(1);

    const shadowed = new DirectionalLight({
      direction: [-0.5, -1, -0.5],
      castShadow: true,
      shadowMapSize: 2048,
      shadowExtent: 10,
      shadowBias: 0.003,
      shadowNormalBias: 0.08,
      shadowStrength: 0.75,
    });
    expect(shadowed.castShadow).toBe(true);
    expect(shadowed.shadowMapSize).toBe(2048);
    expect(shadowed.shadowExtent).toBe(10);
    expect(shadowed.shadowBias).toBeCloseTo(0.003, 6);
    expect(shadowed.shadowNormalBias).toBeCloseTo(0.08, 6);
    expect(shadowed.shadowStrength).toBeCloseTo(0.75, 6);
  });

  it('stores ambient color and intensity', () => {
    const ambient = new AmbientLight({ color: [0.1, 0.2, 0.3], intensity: 0.5 });
    expect(ambient.color.x).toBeCloseTo(0.1, 6);
    expect(ambient.color.y).toBeCloseTo(0.2, 6);
    expect(ambient.color.z).toBeCloseTo(0.3, 6);
    expect(ambient.intensity).toBe(0.5);
    expect(MAX_DIRECTIONAL_LIGHTS).toBe(4);
    expect(MAX_POINT_LIGHTS).toBe(4);
    expect(MAX_SPOT_LIGHTS).toBe(4);
  });

  it('creates point lights with defaults and validates range/decay', () => {
    const fallback = new PointLight();
    expect([fallback.position.x, fallback.position.y, fallback.position.z]).toEqual([0, 0, 0]);
    expect(fallback.intensity).toBe(1);
    expect(fallback.color.x).toBe(1);
    expect(fallback.range).toBe(10);
    expect(fallback.decay).toBe(2);

    const light = new PointLight({ position: [1, 2, 3], color: 0xff8000, intensity: 3, range: 7, decay: 1.5 });
    expect([light.position.x, light.position.y, light.position.z]).toEqual([1, 2, 3]);
    expect(light.color.x).toBeCloseTo(1, 6);
    expect(light.color.y).toBeCloseTo(0x80 / 255, 6);
    expect(light.intensity).toBe(3);
    expect(light.range).toBe(7);
    expect(light.decay).toBe(1.5);

    expect(() => new PointLight({ range: 0 })).toThrow('[wgsl-engine] PointLight range must be a positive finite number, got 0.');
    expect(() => new PointLight({ range: Number.NaN })).toThrow('PointLight range');
    expect(() => new PointLight({ decay: -1 })).toThrow('[wgsl-engine] PointLight decay must be a non-negative finite number, got -1.');
    expect(() => new PointLight({ decay: Number.POSITIVE_INFINITY })).toThrow('PointLight decay');
    expect(new PointLight({ decay: 0 }).decay).toBe(0);
  });

  it('aims spot lights via target or direction and validates angle/penumbra', () => {
    const fallback = new SpotLight();
    expect([fallback.position.x, fallback.position.y, fallback.position.z]).toEqual([0, 0, 0]);
    expect([fallback.direction.x, fallback.direction.y, fallback.direction.z]).toEqual([0, -1, 0]);
    expect(fallback.color.x).toBe(1);
    expect(fallback.intensity).toBe(1);
    expect(fallback.range).toBe(14);
    expect(fallback.decay).toBe(2);
    expect(fallback.angle).toBe(25);
    expect(fallback.penumbra).toBeCloseTo(0.3, 6);

    const aimed = new SpotLight({ position: [2, 6, 0], target: [0, 0, 0], angle: 30, penumbra: 0.5 });
    expect(aimed.direction.x).toBeCloseTo(-2 / Math.sqrt(40), 6);
    expect(aimed.direction.y).toBeCloseTo(-6 / Math.sqrt(40), 6);
    expect(aimed.direction.z).toBe(0);
    expect(aimed.angle).toBe(30);
    expect(aimed.penumbra).toBe(0.5);

    const pointed = new SpotLight({ direction: [0, 0, 5] });
    expect([pointed.direction.x, pointed.direction.y, pointed.direction.z]).toEqual([0, 0, 1]);

    const degenerateTarget = new SpotLight({ position: [1, 1, 1], target: [1, 1, 1] });
    expect([degenerateTarget.direction.x, degenerateTarget.direction.y, degenerateTarget.direction.z]).toEqual([0, -1, 0]);

    expect(() => new SpotLight({ range: 0 })).toThrow('SpotLight range');
    expect(() => new SpotLight({ decay: -1 })).toThrow('SpotLight decay');
    expect(() => new SpotLight({ angle: 0 })).toThrow('[wgsl-engine] SpotLight angle must be in (0, 90] degrees, got 0.');
    expect(() => new SpotLight({ angle: 91 })).toThrow('SpotLight angle');
    expect(() => new SpotLight({ angle: Number.NaN })).toThrow('SpotLight angle');
    expect(() => new SpotLight({ penumbra: -0.1 })).toThrow('[wgsl-engine] SpotLight penumbra must be in [0, 1], got -0.1.');
    expect(() => new SpotLight({ penumbra: 1.1 })).toThrow('SpotLight penumbra');
    expect(new SpotLight({ angle: 90, penumbra: 0 }).angle).toBe(90);
    expect(new SpotLight({ penumbra: 1 }).penumbra).toBe(1);
  });
});

describe('PBR material', () => {
  it('packs metallic/roughness/occlusion/emissive into the extended uniform', () => {
    const material = new PbrMaterial();
    expect(material.definition).toBe(pbrDefinition);
    expect(material.uniformData.length).toBe(16);
    expect(material.metallic).toBe(0);
    expect(material.roughness).toBe(0.5);
    expect(material.occlusionStrength).toBe(0);
    expect(material.emissive).toEqual([0, 0, 0]);
    expect(material.uniformData[8]).toBe(0);
    expect(material.uniformData[9]).toBe(0.5);
    expect(material.uniformData[10]).toBe(0);
    // pbrParams.w is the material fog flag (enabled by default).
    expect(material.uniformData[11]).toBe(1);

    // Values are clamped to 0..1.
    expect(material.setMetallic(2)).toBe(material);
    expect(material.metallic).toBe(1);
    material.setMetallic(-0.5);
    expect(material.metallic).toBe(0);
    material.setMetallic(0.8);
    expect(material.uniformData[8]).toBeCloseTo(0.8, 6);
    material.setRoughness(0.25);
    expect(material.uniformData[9]).toBe(0.25);
    material.setRoughness(4);
    expect(material.roughness).toBe(1);
    material.setOcclusionStrength(0.75);
    expect(material.uniformData[10]).toBe(0.75);
    material.setOcclusionStrength(-1);
    expect(material.occlusionStrength).toBe(0);

    material.setEmissive([0.2, 0.4, 0.6]);
    expect(material.emissive[0]).toBeCloseTo(0.2, 6);
    expect(material.emissive[1]).toBeCloseTo(0.4, 6);
    expect(material.emissive[2]).toBeCloseTo(0.6, 6);
    expect(material.uniformData[12]).toBeCloseTo(0.2, 6);
    expect(material.uniformData[13]).toBeCloseTo(0.4, 6);
    expect(material.uniformData[14]).toBeCloseTo(0.6, 6);
    material.setEmissive(0xff8000);
    expect(material.emissive[0]).toBeCloseTo(1, 6);
    expect(material.emissive[1]).toBeCloseTo(0x80 / 255, 6);
    expect(material.emissive[2]).toBe(0);
  });

  it('stores PBR texture maps and swaps them at runtime', () => {
    const metallicRoughnessMap = { view: 'mr-view', sampler: 'mr-sampler' } as unknown as Texture;
    const emissiveMap = { view: 'emissive-view', sampler: 'em-sampler' } as unknown as Texture;
    const occlusionMap = { view: 'occlusion-view', sampler: 'occ-sampler' } as unknown as Texture;
    const material = new PbrMaterial({
      metallic: 0.9,
      roughness: 0.3,
      occlusionStrength: 0.6,
      emissive: [0.1, 0.2, 0.3],
      metallicRoughnessMap,
      emissiveMap,
      occlusionMap,
    });
    expect(material.metallic).toBeCloseTo(0.9, 6);
    expect(material.roughness).toBeCloseTo(0.3, 6);
    expect(material.occlusionStrength).toBeCloseTo(0.6, 6);
    expect(material.emissive[0]).toBeCloseTo(0.1, 6);
    expect(material.emissive[1]).toBeCloseTo(0.2, 6);
    expect(material.emissive[2]).toBeCloseTo(0.3, 6);
    expect(material.metallicRoughnessMap).toBe(metallicRoughnessMap);
    expect(material.emissiveMap).toBe(emissiveMap);
    expect(material.occlusionMap).toBe(occlusionMap);

    material.setMetallicRoughnessMap(null).setEmissiveMap(null).setOcclusionMap(null);
    expect(material.metallicRoughnessMap).toBeNull();
    expect(material.emissiveMap).toBeNull();
    expect(material.occlusionMap).toBeNull();
  });

  it('applies PBR defaults from a material definition', () => {
    const definition = defineMaterial({
      name: 'custom-pbr',
      wgsl: 'fn pbrAmbient() -> vec3<f32> { return vec3<f32>(0.0); }',
      ambientFunction: 'pbrAmbient',
      lightFunction: 'pbrAmbient',
      pbrAmbientFunction: 'pbrAmbient',
      pbrLightFunction: 'pbrAmbient',
      defaults: { metallic: 0.2, roughness: 0.7, occlusionStrength: 0.4, emissive: [0.5, 0, 0] },
    });
    const material = new Material(definition);
    expect(material.metallic).toBeCloseTo(0.2, 6);
    expect(material.roughness).toBeCloseTo(0.7, 6);
    expect(material.occlusionStrength).toBeCloseTo(0.4, 6);
    expect(material.emissive).toEqual([0.5, 0, 0]);

    const override = new Material(definition, { metallic: 1, roughness: 0.1, emissive: 0x00ff00 });
    expect(override.metallic).toBe(1);
    expect(override.roughness).toBeCloseTo(0.1, 6);
    expect(override.emissive).toEqual([0, 1, 0]);
  });
});

describe('assembleMaterialShader point and spot light loops', () => {
  it('declares the extended light uniforms and iterates point and spot slots', () => {
    const code = assembleMaterialShader(lambertDefinition);
    for (const field of [
      'pointLightPositions: array<vec4<f32>, 4>',
      'pointLightColors: array<vec4<f32>, 4>',
      'spotLightPositions: array<vec4<f32>, 4>',
      'spotLightDirections: array<vec4<f32>, 4>',
      'spotLightColors: array<vec4<f32>, 4>',
      'spotLightParams: array<vec4<f32>, 4>',
    ]) {
      expect(code).toContain(field);
    }
    expect(code.match(/for \(var i = 0; i < 4; i\+\+\)/g)).toHaveLength(3);
    expect(code).toContain('frame.pointLightPositions[i].xyz - input.worldPosition');
    expect(code).toContain('frame.pointLightPositions[i].w');
    expect(code).toContain('frame.pointLightColors[i].rgb');
    expect(code).toContain('frame.pointLightColors[i].w');
    expect(code).toContain('frame.spotLightPositions[i].xyz - input.worldPosition');
    expect(code).toContain('smoothstep(frame.spotLightDirections[i].w, frame.spotLightParams[i].x, cosAngle)');
    expect(code).toContain('pow(ratio, frame.spotLightColors[i].w) * cone');
    expect(code.match(/shaded \+= engineLight\(/g)).toHaveLength(3);
  });
});

describe('Scene with lights and materials', () => {
  const fakeGeometry = {} as Geometry;

  it('routes meshes to children and lights to lights, and removes both', () => {
    const scene = new Scene();
    const mesh = new Mesh(fakeGeometry, new BlinnPhongMaterial());
    const light = new DirectionalLight({ direction: [-1, -1, 0] });
    const ambient = new AmbientLight({ intensity: 0.2 });

    expect(scene.add(mesh)).toBe(mesh);
    scene.add(light);
    scene.add(ambient);
    expect(scene.children).toEqual([mesh]);
    expect(scene.lights).toEqual([light, ambient]);
    expect(mesh.material).toBeInstanceOf(BlinnPhongMaterial);

    expect(scene.remove(light)).toBe(true);
    expect(scene.lights).toEqual([ambient]);
    expect(scene.remove(light)).toBe(false);
    expect(scene.remove(mesh)).toBe(true);
    expect(scene.children).toEqual([]);
    expect(scene.remove(mesh)).toBe(false);
  });

  it('gives meshes a basic material by default', () => {
    const mesh = new Mesh(fakeGeometry);
    expect(mesh.material).toBeInstanceOf(BasicMaterial);
    expect(mesh.castShadow).toBe(true);
  });

  it('routes point and spot lights to lights and removes them', () => {
    const scene = new Scene();
    const point = new PointLight({ position: [1, 2, 3] });
    const spot = new SpotLight({ position: [0, 4, 0], target: [0, 0, 0] });
    scene.add(point);
    scene.add(spot);
    expect(scene.lights).toEqual([point, spot]);
    expect(scene.children).toEqual([]);
    expect(scene.remove(point)).toBe(true);
    expect(scene.remove(spot)).toBe(true);
    expect(scene.lights).toEqual([]);
    expect(scene.remove(spot)).toBe(false);
  });
});
