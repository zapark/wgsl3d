import { describe, expect, it } from 'vitest';
import {
  AdditiveBlending,
  AlwaysDepth,
  BackSide,
  CustomBlending,
  DataTexture,
  DoubleSide,
  EqualStencilFunc,
  FrontSide,
  GreaterEqualDepth,
  KeepStencilOp,
  LessDepth,
  LessEqualDepth,
  MeshBasicNodeMaterial,
  MultiplyBlending,
  NormalBlending,
  OneFactor,
  OneMinusSrcColorFactor,
  ReplaceStencilOp,
  ReverseSubtractEquation,
} from 'three/webgpu';
import normalMapWgsl from '../src/materials/wgsl/normalMap.wgsl?raw';
import { defineMaterial, type MaterialDefinition } from '../src/core/material/defineMaterial';
import {
  basicDefinition,
  blinnPhongDefinition,
  lambertDefinition,
  pbrDefinition,
} from '../src/core/material/materials';
import { AmbientLight, DirectionalLight, PointLight, SpotLight } from '../src/core/scene/Light';
import { createThreeMaterial } from '../src/three/ThreeMaterial';
import { splitWgslFunctions } from '../src/three/wgslFunctions';

describe('splitWgslFunctions', () => {
  it('splits the blinn-phong chunk into helpers and entry functions', () => {
    const functions = splitWgslFunctions(blinnPhongDefinition.wgsl);
    expect([...functions.keys()].sort()).toEqual([
      'blinnPhongAmbient',
      'blinnPhongLight',
      'blinnPhongSpecular',
      'lambertDiffuse',
    ]);

    for (const [name, code] of functions) {
      expect(code.startsWith(`fn ${name}(`)).toBe(true);
      expect(code.endsWith('}')).toBe(true);
      expect(countChar(code, '{')).toBe(countChar(code, '}'));
    }
  });

  it('splits lambert and basic chunks', () => {
    expect([...splitWgslFunctions(lambertDefinition.wgsl).keys()].sort()).toEqual([
      'blinnPhongSpecular',
      'lambertAmbient',
      'lambertDiffuse',
      'lambertLight',
    ]);
    expect([...splitWgslFunctions(basicDefinition.wgsl).keys()].sort()).toEqual([
      'basicAmbient',
      'basicLight',
    ]);
    expect([...splitWgslFunctions(normalMapWgsl).keys()]).toEqual(['perturbNormalFromMap']);
  });

  it('ignores comments and keeps nested braces intact', () => {
    const source = `
      // fn fake() { not a function }
      /* fn alsoFake() { } */
      fn helper(value: f32) -> f32 {
        let block = value; // } stray brace in a line comment
        if (block > 0.0) {
          return block;
        } else {
          return 0.0;
        }
      }

      // trailing comment after last function
    `;
    const functions = splitWgslFunctions(source);
    expect([...functions.keys()]).toEqual(['helper']);
    const helper = functions.get('helper')!;
    expect(helper).toContain('if (block > 0.0) {');
    expect(helper).toContain('return 0.0;');
    expect(helper).toContain('// } stray brace in a line comment');
    expect(helper.endsWith('}')).toBe(true);
    expect(helper).not.toContain('trailing comment');
  });
});

describe('createThreeMaterial', () => {
  const ambient = new AmbientLight({ color: 0xffffff, intensity: 0.25 });
  const keyLight = new DirectionalLight({ direction: [-0.55, -1, -0.45], color: 0xfff0dd, intensity: 1.25 });
  const rimLight = new DirectionalLight({ direction: [0.9, -0.35, 0.55], color: 0x6f8cff, intensity: 0.5 });

  it('builds a three node material driven by the definition WGSL', () => {
    for (const definition of [basicDefinition, lambertDefinition, blinnPhongDefinition]) {
      const material = createThreeMaterial(definition, {
        color: 0xf2735c,
        shininess: 64,
        ambient,
        lights: [keyLight, rimLight],
      });
      expect(material).toBeInstanceOf(MeshBasicNodeMaterial);
      expect(material.name).toBe(`wgsl-engine:${definition.name}`);
      expect(material.colorNode).toBeDefined();
    }
  });

  it('works without lights or ambient', () => {
    const material = createThreeMaterial(lambertDefinition);
    expect(material.colorNode).toBeDefined();
  });

  it('throws a clear error when the declared functions are missing from WGSL', () => {
    const definition: MaterialDefinition = defineMaterial({
      name: 'broken',
      wgsl: 'fn other() -> vec3<f32> { return vec3<f32>(0.0); }',
      ambientFunction: 'missingAmbient',
      lightFunction: 'missingLight',
    });
    expect(() => createThreeMaterial(definition)).toThrow(/missingAmbient/);
  });

  it('throws when only the light function is missing', () => {
    const definition: MaterialDefinition = defineMaterial({
      name: 'partial',
      wgsl: 'fn customAmbient(baseColor: vec3<f32>, ambientColor: vec3<f32>, params: vec4<f32>) -> vec3<f32> { return baseColor; }',
      ambientFunction: 'customAmbient',
      lightFunction: 'missingLight',
    });
    expect(() => createThreeMaterial(definition)).toThrow(/missingLight/);
  });

  it('accepts three textures as map and normalMap with scale options', () => {
    const pixels = new Uint8Array([255, 255, 255, 255]);
    const map = new DataTexture(pixels, 1, 1);
    const normalMap = new DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);

    const material = createThreeMaterial(blinnPhongDefinition, {
      color: 0xf2735c,
      map,
      normalMap,
      normalScale: [1.5, -0.5],
      uvScale: 3,
      ambient,
      lights: [keyLight],
    });
    expect(material).toBeInstanceOf(MeshBasicNodeMaterial);
    expect(material.colorNode).toBeDefined();

    const mapOnly = createThreeMaterial(lambertDefinition, { map, lights: [keyLight], ambient });
    expect(mapOnly.colorNode).toBeDefined();
  });

  it('accepts a normal map with a scalar normalScale and default uvScale', () => {
    const normalMap = new DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
    const material = createThreeMaterial(lambertDefinition, {
      normalMap,
      normalScale: 2,
      ambient,
      lights: [keyLight],
    });
    expect(material.colorNode).toBeDefined();
  });

  it('maps opacity, transparent and depthWrite onto the three material', () => {
    const opaque = createThreeMaterial(lambertDefinition, { color: 0x4aa3ff });
    expect(opaque.transparent).toBe(false);
    expect(opaque.depthWrite).toBe(true);
    expect(opaque.opacityNode).toBeNull();

    const glass = createThreeMaterial(lambertDefinition, { color: 0x4aa3ff, opacity: 0.4 });
    expect(glass.transparent).toBe(true);
    expect(glass.depthWrite).toBe(false);
    expect(glass.opacityNode).toBeDefined();

    const forced = createThreeMaterial(lambertDefinition, { opacity: 1, transparent: true, depthWrite: true });
    expect(forced.transparent).toBe(true);
    expect(forced.depthWrite).toBe(true);

    const map = new DataTexture(new Uint8Array([255, 255, 255, 128]), 1, 1);
    const textured = createThreeMaterial(lambertDefinition, { map });
    expect(textured.transparent).toBe(false);
    expect(textured.opacityNode).toBeDefined();
  });

  it('maps render state onto the three material', () => {
    const defaults = createThreeMaterial(lambertDefinition);
    expect(defaults.side).toBe(FrontSide);
    expect(defaults.blending).toBe(NormalBlending);
    expect(defaults.depthFunc).toBe(LessDepth);

    const doubleSided = createThreeMaterial(lambertDefinition, { cullMode: 'none', depthCompare: 'less-equal' });
    expect(doubleSided.side).toBe(DoubleSide);
    expect(doubleSided.depthFunc).toBe(LessEqualDepth);

    // Reversed winding flips which geometric faces survive back/front culling.
    expect(createThreeMaterial(lambertDefinition, { cullMode: 'back', frontFace: 'cw' }).side).toBe(BackSide);
    expect(createThreeMaterial(lambertDefinition, { cullMode: 'front', frontFace: 'cw' }).side).toBe(FrontSide);
    expect(createThreeMaterial(lambertDefinition, { cullMode: 'front', frontFace: 'ccw' }).side).toBe(BackSide);

    const additive = createThreeMaterial(lambertDefinition, { blendMode: 'additive' });
    expect(additive.transparent).toBe(true);
    expect(additive.depthWrite).toBe(false);
    expect(additive.blending).toBe(AdditiveBlending);

    const multiply = createThreeMaterial(lambertDefinition, { blendMode: 'multiply', depthCompare: 'always' });
    expect(multiply.transparent).toBe(true);
    expect(multiply.blending).toBe(MultiplyBlending);
    expect(multiply.depthFunc).toBe(AlwaysDepth);

    const forcedOpaque = createThreeMaterial(lambertDefinition, { blendMode: 'additive', transparent: false });
    expect(forcedOpaque.transparent).toBe(false);
    expect(forcedOpaque.depthWrite).toBe(true);
    expect(forcedOpaque.blending).toBe(AdditiveBlending);
    expect(createThreeMaterial(lambertDefinition, { depthCompare: 'greater-equal' }).depthFunc).toBe(GreaterEqualDepth);
  });

  it('accepts a custom definition with helper functions', () => {
    const definition = defineMaterial({
      name: 'custom',
      wgsl: `
        fn half(x: f32) -> f32 { return x * 0.5; }
        fn customAmbient(baseColor: vec3<f32>, ambientColor: vec3<f32>, params: vec4<f32>) -> vec3<f32> {
          return baseColor * half(ambientColor.r);
        }
        fn customLight(normal: vec3<f32>, viewDir: vec3<f32>, baseColor: vec3<f32>, lightDir: vec3<f32>, lightColor: vec3<f32>, params: vec4<f32>) -> vec3<f32> {
          return lightColor * half(baseColor);
        }
      `,
      ambientFunction: 'customAmbient',
      lightFunction: 'customLight',
    });
    const material = createThreeMaterial(definition, { ambient, lights: [keyLight] });
    expect(material.colorNode).toBeDefined();
  });

  it('builds a PBR node material with PBR maps, emissive and point/spot lights', () => {
    const pixels = new Uint8Array([255, 255, 255, 255]);
    const material = createThreeMaterial(pbrDefinition, {
      color: 0xc0c0c0,
      metallic: 0.8,
      roughness: 0.3,
      occlusionStrength: 0.5,
      emissive: [0.2, 0.1, 0.05],
      map: new DataTexture(pixels, 1, 1),
      normalMap: new DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1),
      metallicRoughnessMap: new DataTexture(pixels, 1, 1),
      emissiveMap: new DataTexture(pixels, 1, 1),
      occlusionMap: new DataTexture(pixels, 1, 1),
      ambient,
      lights: [keyLight],
      pointLights: [new PointLight({ position: [1, 2, 3], range: 5, decay: 2 })],
      spotLights: [
        new SpotLight({ position: [0, 3, 0], direction: [0, -1, 0], angle: 30, penumbra: 0.4, range: 8 }),
      ],
    });
    expect(material).toBeInstanceOf(MeshBasicNodeMaterial);
    expect(material.name).toBe('wgsl-engine:pbr');
    expect(material.colorNode).toBeDefined();
  });

  it('prefers pbrAmbientFunction/pbrLightFunction when declared', () => {
    const definition = defineMaterial({
      name: 'pbr-only',
      wgsl: `
        fn pbrAmbient(baseColor: vec3<f32>, ambientColor: vec3<f32>, params: vec4<f32>, pbr: vec4<f32>) -> vec3<f32> {
          return baseColor * ambientColor * pbr.y;
        }
        fn pbrLight(normal: vec3<f32>, viewDir: vec3<f32>, baseColor: vec3<f32>, lightDir: vec3<f32>, lightColor: vec3<f32>, params: vec4<f32>, pbr: vec4<f32>) -> vec3<f32> {
          return lightColor * baseColor * pbr.x;
        }
      `,
      ambientFunction: 'missingAmbient',
      lightFunction: 'missingLight',
      pbrAmbientFunction: 'pbrAmbient',
      pbrLightFunction: 'pbrLight',
    });
    const material = createThreeMaterial(definition, { ambient, lights: [keyLight] });
    expect(material.colorNode).toBeDefined();
  });

  it('maps custom blend state, depth bias and stencil onto the three material', () => {
    const customBlend = createThreeMaterial(lambertDefinition, {
      blend: {
        srcColor: 'one',
        dstColor: 'one-minus-src-color',
        equationColor: 'reverse-subtract',
      },
    });
    expect(customBlend.blending).toBe(CustomBlending);
    expect(customBlend.transparent).toBe(true);
    expect(customBlend.blendSrc).toBe(OneFactor);
    expect(customBlend.blendDst).toBe(OneMinusSrcColorFactor);
    expect(customBlend.blendEquation).toBe(ReverseSubtractEquation);

    const biased = createThreeMaterial(blinnPhongDefinition, { depthBias: 2, depthBiasSlopeScale: 1.5 });
    expect(biased.polygonOffset).toBe(true);
    expect(biased.polygonOffsetUnits).toBe(2);
    expect(biased.polygonOffsetFactor).toBe(1.5);
    expect(createThreeMaterial(lambertDefinition).polygonOffset).toBe(false);

    const stencilled = createThreeMaterial(lambertDefinition, {
      stencil: {
        compare: 'equal',
        reference: 2,
        readMask: 0x0f,
        writeMask: 0xf0,
        failOp: 'keep',
        depthFailOp: 'replace',
        passOp: 'keep',
      },
    });
    expect(stencilled.stencilWrite).toBe(true);
    expect(stencilled.stencilFunc).toBe(EqualStencilFunc);
    expect(stencilled.stencilRef).toBe(2);
    expect(stencilled.stencilFuncMask).toBe(0x0f);
    expect(stencilled.stencilWriteMask).toBe(0xf0);
    expect(stencilled.stencilFail).toBe(KeepStencilOp);
    expect(stencilled.stencilZFail).toBe(ReplaceStencilOp);
    expect(stencilled.stencilZPass).toBe(KeepStencilOp);
    expect(createThreeMaterial(lambertDefinition).stencilWrite).toBe(false);
  });
});

function countChar(text: string, char: string): number {
  let count = 0;
  for (const ch of text) if (ch === char) count++;
  return count;
}
