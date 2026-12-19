import { describe, expect, it } from 'vitest';
import type { ComponentInstance } from '../src/index';
import { Geometry } from '../src/core/buffer/Geometry';
import { createBoxGeometryData } from '../src/core/buffer/primitives/box';
import { createSphereGeometry } from '../src/core/buffer/primitives/sphere';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import { Material } from '../src/core/material/Material';
import {
  BasicMaterial,
  BlinnPhongMaterial,
  LambertMaterial,
  PbrMaterial,
  basicDefinition,
} from '../src/core/material/materials';
import { defineMaterial } from '../src/core/material/defineMaterial';
import { Fog } from '../src/core/scene/Fog';
import { Group } from '../src/core/scene/Group';
import { AmbientLight, DirectionalLight, PointLight, SpotLight } from '../src/core/scene/Light';
import { Mesh } from '../src/core/scene/Mesh';
import { Object3D } from '../src/core/scene/Object3D';
import { Scene } from '../src/core/scene/Scene';
import { Terrain } from '../src/core/terrain/Terrain';
import {
  SCENE_DOCUMENT_VERSION,
  cloneMaterial,
  colorTupleToHex,
  deserializeScene,
  geometryFromDocument,
  hexToColorTuple,
  materialFromDocument,
  materialToDocument,
  serializeScene,
  type SceneDocument,
} from '../src/editor/sceneDocument';

function makeHeights(columns: number, rows: number): Float32Array {
  const heights = new Float32Array(columns * rows);
  for (let i = 0; i < heights.length; i++) heights[i] = Math.sin(i * 0.37) * 0.5;
  return heights;
}

function makeTerrain(colorAt?: (x: number, z: number, height: number) => readonly [number, number, number]): Terrain {
  return new Terrain({
    device: null,
    heights: makeHeights(5, 5),
    columns: 5,
    rows: 5,
    width: 20,
    depth: 18,
    heightScale: 4,
    material: new PbrMaterial({ color: 0x557744, roughness: 0.9 }),
    chunksX: 2,
    chunksZ: 2,
    lodLevels: 2,
    lodDistances: [30],
    skirt: 0.5,
    castShadow: false,
    colorAt,
  });
}

function makeRichScene(): {
  scene: Scene;
  camera: PerspectiveCamera;
  helper: Mesh;
  terrain: Terrain;
  box: Mesh;
  group: Group;
} {
  const scene = new Scene();
  scene.fog = new Fog({ color: [0.7, 0.8, 0.9], mode: 'exp2', density: 0.015 });
  const camera = new PerspectiveCamera({
    fov: 50,
    aspect: 16 / 9,
    near: 0.5,
    far: 500,
    position: [10, 20, 30],
    target: [1, 2, 3],
  });

  const group = new Group();
  group.name = '建筑群';
  group.position.set(1, 2, 3);
  group.rotation.set(0.1, 0.2, 0.3);
  group.scale.set(1, 1.5, 0.8);

  const boxMaterial = new PbrMaterial({
    color: 0xb8735a,
    metallic: 0.4,
    roughness: 0.3,
    emissive: 0x102030,
    occlusionStrength: 0.5,
    opacity: 0.6,
    transparent: true,
    depthWrite: false,
    cullMode: 'none',
    frontFace: 'cw',
    blendMode: 'additive',
    blend: { dstAlpha: 'zero' },
    depthCompare: 'less-equal',
    depthBias: 2,
    depthBiasSlopeScale: 0.5,
    depthBiasClamp: 0.25,
    stencil: {
      compare: 'equal',
      reference: 3,
      readMask: 0xfe,
      writeMask: 0x0f,
      failOp: 'keep',
      depthFailOp: 'decrement-clamp',
      passOp: 'replace',
    },
    normalScale: [1.5, 0.5],
    uvScale: 2,
    shininess: 12,
    fog: false,
  });
  const box = new Mesh(new Geometry(null, createBoxGeometryData(2, { colored: false })), boxMaterial);
  box.name = '塔';
  box.castShadow = false;
  box.position.set(0.5, -1, 2);
  group.add(box);
  scene.add(group);

  const sphere = new Mesh(createSphereGeometry(null, 1.5, 12, 8), new LambertMaterial({ color: 0x336699 }));
  sphere.name = '球';
  scene.add(sphere);

  const terrain = makeTerrain();
  terrain.name = '地形';
  terrain.position.set(-4, 0, 2);
  terrain.rotation.y = 0.25;
  terrain.lodEnabled = false;
  scene.add(terrain);

  scene.add(new AmbientLight({ name: '环境光', color: 0x8899aa, intensity: 0.4 }));
  scene.add(
    new DirectionalLight({
      name: '太阳光',
      direction: [-0.4, -0.8, 0.2],
      color: 0xffeedd,
      intensity: 2.5,
      castShadow: true,
      shadowMapSize: 2048,
      shadowExtent: 40,
      shadowBias: 0.0008,
      shadowNormalBias: 0.12,
      shadowStrength: 0.9,
      shadowSoftness: 1.5,
    }),
  );
  scene.add(
    new PointLight({
      name: '暖光',
      position: [1, 5, 2],
      color: 0xffaa66,
      intensity: 6,
      range: 25,
      decay: 1.5,
      castShadow: true,
      shadowMapSize: 512,
      shadowBias: 0.002,
      shadowNormalBias: 0.05,
      shadowStrength: 0.8,
      shadowSoftness: 0.5,
    }),
  );
  scene.add(
    new SpotLight({
      name: '聚光',
      position: [2, 8, 1],
      direction: [-0.2, -1, 0.3],
      color: 0x99ccff,
      intensity: 4,
      range: 30,
      decay: 2,
      angle: 35,
      penumbra: 0.4,
      castShadow: true,
      shadowMapSize: 1024,
      shadowBias: 0.001,
      shadowNormalBias: 0.03,
      shadowStrength: 0.7,
      shadowSoftness: 1,
    }),
  );

  const helper = new Mesh(new Geometry(null, createBoxGeometryData(0.5)), new BasicMaterial({ color: 0xff0000 }));
  helper.name = 'helper';
  scene.add(helper);

  return { scene, camera, helper, terrain, box, group };
}

describe('sceneDocument roundtrip', () => {
  it('serializes the scene graph, lights, fog, camera and ignores helpers', () => {
    const { scene, camera, helper } = makeRichScene();
    const doc = serializeScene(scene, { camera, ignore: [helper] });
    expect(doc.version).toBe(SCENE_DOCUMENT_VERSION);
    expect(doc.nodes.map((node) => node.type)).toEqual(['group', 'mesh', 'terrain']);
    expect(doc.lights.map((light) => light.type)).toEqual(['ambient', 'directional', 'point', 'spot']);
    expect(doc.fog).toMatchObject({ mode: 'exp2', density: 0.015 });
    expect(doc.camera).toEqual({
      position: [10, 20, 30],
      target: [1, 2, 3],
      up: [0, 1, 0],
      near: 0.5,
      far: 500,
      fov: 50,
    });

    const json = JSON.parse(JSON.stringify(doc)) as SceneDocument;
    const result = deserializeScene(json, { device: null });
    expect(result.children.map((child) => child.name)).toEqual(['建筑群', '球', '地形']);
    expect(result.lights.map((light) => light.name)).toEqual(['环境光', '太阳光', '暖光', '聚光']);
    expect(result.meshes.map((mesh) => mesh.name)).toEqual(['塔', '球']);
    expect(result.terrains.map((terrain) => terrain.name)).toEqual(['地形']);

    const targetScene = new Scene();
    const targetCamera = new PerspectiveCamera();
    result.applyTo(targetScene, { camera: targetCamera });
    expect(targetScene.children.map((child) => child.name)).toEqual(['建筑群', '球', '地形']);
    expect(targetScene.lights).toHaveLength(4);
    expect(targetScene.fog?.mode).toBe('exp2');
    expect(targetCamera.fov).toBe(50);
    expect(targetCamera.position.x).toBe(10);
    expect(targetCamera.position.y).toBe(20);
    expect(targetCamera.position.z).toBe(30);
    expect(targetCamera.target.x).toBe(1);
    expect(targetCamera.target.z).toBe(3);
  });

  it('round-trips transforms, primitive sources and all material parameters', () => {
    const { scene, helper } = makeRichScene();
    const doc = serializeScene(scene, { ignore: [helper] });
    const result = deserializeScene(JSON.parse(JSON.stringify(doc)) as SceneDocument, { device: null });

    const group = result.children[0] as Group;
    expect(group.position.x).toBe(1);
    expect(group.rotation.y).toBeCloseTo(0.2);
    expect(group.scale.y).toBeCloseTo(1.5);

    const box = group.children[0] as Mesh;
    expect(box.name).toBe('塔');
    expect(box.position.z).toBe(2);
    expect(box.castShadow).toBe(false);
    expect(box.geometry.source).toEqual({ kind: 'box', size: 2, colored: false });
    expect(box.geometry.vertexCount).toBe(24);
    expect(box.material).toBeInstanceOf(PbrMaterial);
    expect(box.material.color[0]).toBeCloseTo(hexToColorTuple('#b8735a')[0]);
    expect(box.material.opacity).toBeCloseTo(0.6, 5);
    expect(box.material.transparent).toBe(true);
    expect(box.material.depthWrite).toBe(false);
    expect(box.material.cullMode).toBe('none');
    expect(box.material.frontFace).toBe('cw');
    expect(box.material.blendMode).toBe('additive');
    expect(box.material.hasCustomBlend).toBe(true);
    expect(box.material.blend.dstAlpha).toBe('zero');
    expect(box.material.depthCompare).toBe('less-equal');
    expect(box.material.depthBias).toBe(2);
    expect(box.material.depthBiasSlopeScale).toBe(0.5);
    expect(box.material.depthBiasClamp).toBe(0.25);
    expect(box.material.hasCustomStencil).toBe(true);
    expect(box.material.stencil.reference).toBe(3);
    expect(box.material.stencil.failOp).toBe('keep');
    expect(box.material.stencil.depthFailOp).toBe('decrement-clamp');
    expect(box.material.stencil.passOp).toBe('replace');
    expect(box.material.normalScale).toEqual([1.5, 0.5]);
    expect(box.material.uvScale).toBeCloseTo(2);
    expect(box.material.metallic).toBeCloseTo(0.4);
    expect(box.material.roughness).toBeCloseTo(0.3, 5);
    expect(box.material.occlusionStrength).toBeCloseTo(0.5, 5);
    expect(box.material.fog).toBe(false);
    expect(box.material.emissive[0]).toBeCloseTo(hexToColorTuple('#102030')[0]);

    const sphere = result.meshes[1];
    expect(sphere.geometry.source).toEqual({ kind: 'sphere', radius: 1.5, widthSegments: 12, heightSegments: 8 });
    expect(sphere.material).toBeInstanceOf(LambertMaterial);
  });

  it('round-trips terrain shape, LOD options and raw heights', () => {
    const { scene, helper, terrain } = makeRichScene();
    const doc = serializeScene(scene, { ignore: [helper] });
    const terrainDoc = doc.nodes[2];
    expect(terrainDoc.type).toBe('terrain');
    if (terrainDoc.type !== 'terrain') return;
    expect(terrainDoc.terrain).toMatchObject({
      columns: 5,
      rows: 5,
      width: 20,
      depth: 18,
      heightScale: 4,
      chunksX: 2,
      chunksZ: 2,
      lodLevels: 2,
      lodDistances: [30],
      skirt: 0.5,
      lodEnabled: false,
      colorAt: null,
    });
    expect(terrainDoc.castShadow).toBe(false);

    const result = deserializeScene(JSON.parse(JSON.stringify(doc)) as SceneDocument, { device: null });
    const restored = result.terrains[0];
    expect(restored.name).toBe('地形');
    expect(restored.position.x).toBe(-4);
    expect(restored.rotation.y).toBeCloseTo(0.25);
    expect(restored.columns).toBe(5);
    expect(restored.width).toBe(20);
    expect(restored.depth).toBe(18);
    expect(restored.heightScale).toBe(4);
    expect(restored.skirt).toBe(0.5);
    expect(restored.lodEnabled).toBe(false);
    expect(restored.lodDistances).toEqual([30]);
    expect(restored.castShadow).toBe(false);
    expect(restored.material).toBeInstanceOf(PbrMaterial);
    const heights = restored.getHeights();
    const original = terrain.getHeights();
    for (let i = 0; i < original.length; i++) expect(heights[i]).toBeCloseTo(original[i], 5);
  });

  it('round-trips all light parameters', () => {
    const { scene, helper } = makeRichScene();
    const doc = serializeScene(scene, { ignore: [helper] });
    const result = deserializeScene(JSON.parse(JSON.stringify(doc)) as SceneDocument, { device: null });

    const [ambient, directional, point, spot] = result.lights;
    expect(ambient).toBeInstanceOf(AmbientLight);
    expect((ambient as AmbientLight).intensity).toBeCloseTo(0.4);
    expect((ambient as AmbientLight).color.x).toBeCloseTo(hexToColorTuple('#8899aa')[0]);

    expect(directional).toBeInstanceOf(DirectionalLight);
    const dir = directional as DirectionalLight;
    expect(dir.direction.x).toBeCloseTo(-0.4 / Math.hypot(0.4, 0.8, 0.2), 5);
    expect(dir.intensity).toBe(2.5);
    expect(dir.castShadow).toBe(true);
    expect(dir.shadowMapSize).toBe(2048);
    expect(dir.shadowExtent).toBe(40);
    expect(dir.shadowBias).toBeCloseTo(0.0008);
    expect(dir.shadowNormalBias).toBeCloseTo(0.12);
    expect(dir.shadowStrength).toBeCloseTo(0.9);
    expect(dir.shadowSoftness).toBeCloseTo(1.5);

    expect(point).toBeInstanceOf(PointLight);
    const p = point as PointLight;
    expect(p.name).toBe('暖光');
    expect(p.position.x).toBe(1);
    expect(p.position.y).toBe(5);
    expect(p.position.z).toBe(2);
    expect(p.range).toBe(25);
    expect(p.decay).toBe(1.5);
    expect(p.castShadow).toBe(true);
    expect(p.shadowMapSize).toBe(512);
    expect(p.shadowSoftness).toBeCloseTo(0.5);

    expect(spot).toBeInstanceOf(SpotLight);
    const s = spot as SpotLight;
    expect(s.position.y).toBe(8);
    expect(s.direction.x).toBeCloseTo(-0.2 / Math.hypot(0.2, 1, 0.3), 5);
    expect(s.intensity).toBe(4);
    expect(s.range).toBe(30);
    expect(s.angle).toBe(35);
    expect(s.penumbra).toBeCloseTo(0.4);
    expect(s.shadowMapSize).toBe(1024);
  });
});

describe('terrain colorAt palettes', () => {
  const palette = (): readonly [number, number, number] => [0.3, 0.6, 0.2];

  it('requires a palette id and rejects unknown ids', () => {
    const scene = new Scene();
    scene.add(makeTerrain(palette));
    expect(() => serializeScene(scene)).toThrow(/colorAt callback/);

    const doc = serializeScene(scene, { terrainColorAt: () => 'terrain-palette' });
    const node = doc.nodes[0];
    expect(node.type).toBe('terrain');
    if (node.type === 'terrain') expect(node.terrain.colorAt).toBe('terrain-palette');

    const restored = deserializeScene(doc, {
      device: null,
      terrainColorAt: (id) => (id === 'terrain-palette' ? palette : undefined),
    });
    expect(restored.terrains[0].colorAt).toBe(palette);

    expect(() => deserializeScene(doc, { device: null })).toThrow(/unknown colorAt palette/);
    expect(() =>
      deserializeScene(doc, { device: null, terrainColorAt: () => undefined }),
    ).toThrow(/unknown colorAt palette/);
  });
});

describe('materials and geometry helpers', () => {
  it('converts between materials and documents and clones independently', () => {
    const material = new BlinnPhongMaterial({
      color: 0x123456,
      shininess: 64,
      opacity: 0.75,
      emissive: 0x010203,
      cullMode: 'front',
    });
    const doc = materialToDocument(material);
    expect(doc.type).toBe('blinn-phong');
    const restored = materialFromDocument(JSON.parse(JSON.stringify(doc)));
    expect(restored.definition).toBe(material.definition);
    expect(restored.shininess).toBe(64);
    expect(restored.opacity).toBeCloseTo(0.75, 5);
    expect(restored.cullMode).toBe('front');
    expect(restored.emissive[2]).toBeCloseTo(material.emissive[2]);

    const copy = cloneMaterial(material) as BlinnPhongMaterial;
    copy.setColor(0xffffff);
    expect(material.color[0]).not.toBe(1);
    expect(copy.color[0]).toBe(1);
  });

  it('rejects textured and custom materials', () => {
    const textured = new BasicMaterial();
    textured.setMap({} as never);
    expect(() => materialToDocument(textured)).toThrow(/textures/);

    const custom = defineMaterial({
      name: 'custom-mat',
      wgsl: '',
      ambientFunction: '',
      lightFunction: '',
    });
    const material = new Material(custom);
    expect(() => materialToDocument(material)).toThrow(/custom material definition/);
    expect(materialToDocument(new BasicMaterial()).type).toBe('basic');
    expect(basicDefinition.name).toBe('basic');
  });

  it('validates material and geometry documents', () => {
    expect(() => materialFromDocument({ type: 'toon' } as never)).toThrow(/material type/);
    expect(() => materialFromDocument(null as never)).toThrow(/material must be an object/);
    expect(() => geometryFromDocument(null, { kind: 'cone' } as never)).toThrow(/geometry kind/);
    expect(() => geometryFromDocument(null, { kind: 'box', size: 0 })).toThrow(/box.size/);
    expect(() => geometryFromDocument(null, { kind: 'sphere', radius: 1, widthSegments: 2, heightSegments: 4 })).toThrow(
      /widthSegments/,
    );
    expect(() => geometryFromDocument(null, { kind: 'plane', width: 1, height: -1 })).toThrow(/plane.height/);

    const box = geometryFromDocument(null, { kind: 'box', size: 3, colored: false });
    expect(box.vertexCount).toBe(24);
    expect(box.source).toEqual({ kind: 'box', size: 3, colored: false });
    const plane = geometryFromDocument(null, { kind: 'plane', width: 4, height: 2 });
    expect(plane.source).toEqual({ kind: 'plane', width: 4, height: 2 });
  });

  it('converts hex colors and tuples', () => {
    expect(colorTupleToHex(hexToColorTuple('#336699'))).toBe('#336699');
    expect(colorTupleToHex(0xff8000)).toBe('#ff8000');
    expect(() => hexToColorTuple('red')).toThrow(/#rrggbb/);
  });
});

describe('sceneDocument validation', () => {
  it('rejects wrong versions, malformed nodes, lights and geometry', () => {
    const empty = serializeScene(new Scene());
    expect(empty.nodes).toEqual([]);
    expect(empty.lights).toEqual([]);
    expect(empty.fog).toBeNull();
    expect(empty.camera).toBeNull();

    expect(() => deserializeScene({ ...empty, version: 3 } as never, { device: null })).toThrow(/version 3/);
    expect(() => deserializeScene({ ...empty, nodes: 'nope' } as never, { device: null })).toThrow(/"nodes"/);
    expect(() => deserializeScene({ ...empty, lights: {} } as never, { device: null })).toThrow(/"lights"/);
    expect(() =>
      deserializeScene({ ...empty, nodes: [{ type: 'sprite', name: 'x' }] } as never, { device: null }),
    ).toThrow(/Unknown scene document node type/);
    expect(() =>
      deserializeScene({ ...empty, lights: [{ type: 'laser' }] } as never, { device: null }),
    ).toThrow(/Unknown scene document light type/);
    expect(() =>
      deserializeScene({ ...empty, nodes: [{ type: 'mesh', name: 'm', geometry: { kind: 'box', size: 1 } }] } as never, {
        device: null,
      }),
    ).toThrow(/material/);
  });

  it('rejects malformed terrain heights and options', () => {
    const terrain = makeTerrain();
    const scene = new Scene();
    scene.add(terrain);
    const doc = serializeScene(scene);
    const node = doc.nodes[0];
    if (node.type !== 'terrain') throw new Error('expected terrain node');

    expect(() =>
      deserializeScene(
        { ...doc, nodes: [{ ...node, terrain: { ...node.terrain, heights: '%%%' } }] } as never,
        { device: null },
      ),
    ).toThrow(/base64/);

    expect(() =>
      deserializeScene(
        { ...doc, nodes: [{ ...node, terrain: { ...node.terrain, heights: btoa('\0\0') } }] } as never,
        { device: null },
      ),
    ).toThrow(/byte length/);

    const tooFew = btoa(String.fromCharCode(0, 0, 0, 0));
    expect(() =>
      deserializeScene(
        { ...doc, nodes: [{ ...node, terrain: { ...node.terrain, heights: tooFew } }] } as never,
        { device: null },
      ),
    ).toThrow(/expected columns \* rows/);

    expect(() =>
      deserializeScene(
        { ...doc, nodes: [{ ...node, terrain: { ...node.terrain, columns: 1 } }] } as never,
        { device: null },
      ),
    ).toThrow(/columns/);
    expect(() =>
      deserializeScene(
        { ...doc, nodes: [{ ...node, terrain: { ...node.terrain, skirt: -1 } }] } as never,
        { device: null },
      ),
    ).toThrow(/skirt/);
  });

  it('reports meshes without primitive sources and unsupported scene objects', () => {
    const scene = new Scene();
    const geometry = new Geometry(null, {
      vertices: new Float32Array(11),
      indices: new Uint16Array([0, 0, 0]),
    });
    const mesh = new Mesh(geometry, new BasicMaterial());
    mesh.name = 'raw';
    scene.add(mesh);
    expect(() => serializeScene(scene)).toThrow(/no primitive source/);

    const scene2 = new Scene();
    const plain = new Object3D();
    plain.name = 'plain';
    scene2.add(plain);
    expect(() => serializeScene(scene2)).toThrow(/does not support object "plain"/);
  });
});

describe('sceneDocument v2 components', () => {
  const sampleComponents = (): ComponentInstance[] => [
    {
      id: 'tree-a',
      templateId: 'tree',
      templateVersion: 2,
      name: '橡树',
      position: [1, 0.5, 2],
      rotationY: 0.4,
      scale: 1.3,
      tint: [0.8, 0.9, 0.7],
      params: { height: 5, branchCount: 6, leafColor: '#ff0000', dense: true },
      tags: ['forest', 'main'],
    },
    {
      id: 'tree-b',
      templateId: 'tree',
      position: [-2, 0, 1],
      rotationY: 0,
      scale: 1,
    },
  ];

  it('round-trips top-level components with version, overrides, tint and tags', () => {
    const scene = new Scene();
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData(1)), new BasicMaterial()));
    const components = sampleComponents();
    const doc = serializeScene(scene, { components });
    expect(doc.version).toBe(2);
    expect(SCENE_DOCUMENT_VERSION).toBe(2);
    expect(doc.components).toEqual([
      {
        type: 'component',
        id: 'tree-a',
        templateId: 'tree',
        templateVersion: 2,
        name: '橡树',
        position: [1, 0.5, 2],
        rotationY: 0.4,
        scale: 1.3,
        tint: [0.8, 0.9, 0.7],
        params: { height: 5, branchCount: 6, leafColor: '#ff0000', dense: true },
        tags: ['forest', 'main'],
      },
      {
        type: 'component',
        id: 'tree-b',
        templateId: 'tree',
        position: [-2, 0, 1],
        rotationY: 0,
        scale: 1,
      },
    ]);
    expect(doc.components?.[0].position).not.toBe(components[0].position);
    expect(doc.components?.[0].tags).not.toBe(components[0].tags);

    const result = deserializeScene(JSON.parse(JSON.stringify(doc)) as SceneDocument, { device: null });
    expect(result.components).toEqual(components);
    expect(result.children).toHaveLength(1);

    const target = new Scene();
    result.applyTo(target);
    expect(target.children).toHaveLength(1);
    expect(target.children[0]).toBeInstanceOf(Mesh);
  });

  it('collects component nodes nested in nodes and groups without adding scene objects', () => {
    const node = (id: string, x: number) => ({
      type: 'component' as const,
      id,
      templateId: 'tree',
      position: [x, 0, 0] as [number, number, number],
      rotationY: 0,
      scale: 1,
    });
    const doc = {
      version: 2,
      camera: null,
      fog: null,
      lights: [],
      nodes: [
        { type: 'group', name: 'g', children: [node('nested', 1), node('nested-2', 2)] },
        node('top', 3),
      ],
      components: [node('flat', 4)],
    };
    const result = deserializeScene(doc as never, { device: null });
    expect(result.components.map((component) => component.id)).toEqual(['nested', 'nested-2', 'top', 'flat']);
    expect(result.children.map((child) => child.name)).toEqual(['g']);
    expect((result.children[0] as Group).children).toHaveLength(0);
  });

  it('loads v1 documents without a components array', () => {
    const scene = new Scene();
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData(1)), new BasicMaterial()));
    const v2 = serializeScene(scene, { components: sampleComponents() });
    const v1 = { version: 1, camera: v2.camera, fog: v2.fog, lights: v2.lights, nodes: v2.nodes };
    const result = deserializeScene(JSON.parse(JSON.stringify(v1)) as SceneDocument, { device: null });
    expect(result.components).toEqual([]);
    expect(result.children).toHaveLength(1);
    expect(result.meshes).toHaveLength(1);
  });

  it('rejects malformed component arrays and fields', () => {
    const base: SceneDocument = {
      version: 2,
      camera: null,
      fog: null,
      lights: [],
      nodes: [],
      components: [],
    };
    const withComponent = (component: unknown): SceneDocument =>
      ({ ...base, components: [component] }) as SceneDocument;
    const valid = serializeScene(new Scene(), { components: [sampleComponents()[0]] }).components![0];

    expect(() => deserializeScene({ ...base, components: {} } as never, { device: null })).toThrow(/"components"/);
    expect(() => deserializeScene(withComponent(null), { device: null })).toThrow(/component node must be an object/);
    expect(() => deserializeScene(withComponent({ ...valid, type: 'mesh' }), { device: null })).toThrow(
      /type "component"/,
    );
    expect(() => deserializeScene(withComponent({ ...valid, id: 7 }), { device: null })).toThrow(
      /component id must be a string/,
    );
    expect(() => deserializeScene(withComponent({ ...valid, id: '  ' }), { device: null })).toThrow(
      /component id must be a non-empty string/,
    );
    expect(() => deserializeScene(withComponent({ ...valid, templateId: '' }), { device: null })).toThrow(
      /templateId must be a non-empty string/,
    );
    expect(() => deserializeScene(withComponent({ ...valid, position: [0, 0] }), { device: null })).toThrow(
      /position must be an array of three finite numbers/,
    );
    expect(() => deserializeScene(withComponent({ ...valid, rotationY: 'x' }), { device: null })).toThrow(
      /rotationY must be a finite number/,
    );
    expect(() => deserializeScene(withComponent({ ...valid, scale: 0 }), { device: null })).toThrow(
      /scale must be a positive number/,
    );
    expect(() => deserializeScene(withComponent({ ...valid, templateVersion: 0 }), { device: null })).toThrow(
      /templateVersion must be an integer >= 1/,
    );
    expect(() => deserializeScene(withComponent({ ...valid, templateVersion: 1.5 }), { device: null })).toThrow(
      /templateVersion must be an integer >= 1/,
    );
    expect(() => deserializeScene(withComponent({ ...valid, tint: [1, 2] }), { device: null })).toThrow(
      /tint must be an array of three finite numbers/,
    );
    expect(() => deserializeScene(withComponent({ ...valid, params: 'nope' }), { device: null })).toThrow(
      /params must be an object/,
    );
    expect(() => deserializeScene(withComponent({ ...valid, params: { nested: {} } }), { device: null })).toThrow(
      /params\.nested must be a number, string or boolean/,
    );
    expect(() => deserializeScene(withComponent({ ...valid, params: { n: Infinity } }), { device: null })).toThrow(
      /params\.n must be finite/,
    );
    expect(() => deserializeScene(withComponent({ ...valid, tags: 'forest' }), { device: null })).toThrow(
      /tags must be an array of strings/,
    );
    expect(() => deserializeScene(withComponent({ ...valid, tags: ['ok', 2] }), { device: null })).toThrow(
      /tags\[1\] must be a string/,
    );
    expect(() => deserializeScene(withComponent({ ...valid, name: 3 }), { device: null })).toThrow(
      /name must be a string/,
    );

    expect(() =>
      deserializeScene({ ...base, nodes: [{ ...valid, id: 'nested', scale: -1 }] } as never, { device: null }),
    ).toThrow(/scale must be a positive number/);
  });
});
