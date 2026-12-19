import basicWgsl from '../../materials/wgsl/basic.wgsl?raw';
import blinnPhongWgsl from '../../materials/wgsl/blinnPhong.wgsl?raw';
import lambertWgsl from '../../materials/wgsl/lambert.wgsl?raw';
import lightingWgsl from '../../materials/wgsl/lighting.wgsl?raw';
import pbrWgsl from '../../materials/wgsl/pbr.wgsl?raw';
import { defineMaterial, type MaterialDefinition } from './defineMaterial';
import { Material, type MaterialParams } from './Material';

export const basicDefinition: MaterialDefinition = defineMaterial({
  name: 'basic',
  wgsl: basicWgsl,
  ambientFunction: 'basicAmbient',
  lightFunction: 'basicLight',
});

export const lambertDefinition: MaterialDefinition = defineMaterial({
  name: 'lambert',
  wgsl: `${lightingWgsl}\n${lambertWgsl}`,
  ambientFunction: 'lambertAmbient',
  lightFunction: 'lambertLight',
});

export const blinnPhongDefinition: MaterialDefinition = defineMaterial({
  name: 'blinn-phong',
  wgsl: `${lightingWgsl}\n${blinnPhongWgsl}`,
  ambientFunction: 'blinnPhongAmbient',
  lightFunction: 'blinnPhongLight',
  defaults: { shininess: 32 },
});

/** Unlit material: base color only, ignores lights. */
export class BasicMaterial extends Material {
  constructor(params: MaterialParams = {}) {
    super(basicDefinition, params);
  }
}

/** Lambert diffuse: ambient + diffuse from directional lights. */
export class LambertMaterial extends Material {
  constructor(params: MaterialParams = {}) {
    super(lambertDefinition, params);
  }
}

/** Blinn-Phong: ambient + diffuse + specular highlight from directional lights. */
export class BlinnPhongMaterial extends Material {
  constructor(params: MaterialParams = {}) {
    super(blinnPhongDefinition, params);
  }
}

export const pbrDefinition: MaterialDefinition = defineMaterial({
  name: 'pbr',
  wgsl: `${lightingWgsl}\n${pbrWgsl}`,
  ambientFunction: 'pbrAmbient',
  lightFunction: 'pbrLight',
  pbrAmbientFunction: 'pbrAmbient',
  pbrLightFunction: 'pbrLight',
  defaults: { metallic: 0, roughness: 0.5 },
});

/** Metallic-roughness PBR: Cook-Torrance GGX with emissive and occlusion maps. */
export class PbrMaterial extends Material {
  constructor(params: MaterialParams = {}) {
    super(pbrDefinition, params);
  }
}
