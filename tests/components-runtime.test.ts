import { describe, expect, it } from 'vitest';
import {
  BasicMaterial,
  ComponentLibrary,
  Geometry,
  Mesh,
  Scene,
  buildRuntimeScene,
  clearTreeGeometryCache,
  createBoxGeometryData,
  sampleTerrainHeight,
  scatterComponentInstances,
  scatterPlacements,
  serializeScene,
  snapInstanceToTerrain,
  snapPositionToTerrain,
  treeComponent,
  type ComponentInstance,
  type SceneDocument,
  type TreeParams,
} from '../src/index';

const SMALL_TREE: Partial<TreeParams> = { height: 3.4, branchCount: 4, twigCount: 1, fillerLeaves: 24 };

function libraryWithTree(): ComponentLibrary {
  const library = new ComponentLibrary();
  library.register(treeComponent);
  return library;
}

describe('terrain snapping', () => {
  const surface = {
    getWorldHeightAt(x: number, z: number): number {
      return x * 0.5 + z * 0.25 + 1;
    },
  };

  it('samples heights from callbacks and terrain-like objects', () => {
    expect(sampleTerrainHeight(surface, 2, 4)).toBe(3);
    expect(sampleTerrainHeight((x, z) => x - z, 2, 4)).toBe(-2);
    expect(() => sampleTerrainHeight({} as never, 0, 0)).toThrow(/Terrain height source/);
    expect(() => sampleTerrainHeight(() => Number.NaN, 0, 0)).toThrow(/Terrain height at/);
    expect(() => sampleTerrainHeight(surface, Number.POSITIVE_INFINITY, 0)).toThrow(/Terrain sample x/);
    expect(() => sampleTerrainHeight(surface, 0, Number.NaN)).toThrow(/Terrain sample z/);
  });

  it('snaps positions without mutating inputs and applies yOffset', () => {
    const input: [number, number, number] = [2, 99, 4];
    const snapped = snapPositionToTerrain(input, surface);
    expect(snapped).toEqual([2, 3, 4]);
    expect(snapped).not.toBe(input);
    expect(input).toEqual([2, 99, 4]);
    expect(snapPositionToTerrain(input, surface, 0.5)).toEqual([2, 3.5, 4]);
    expect(() => snapPositionToTerrain([0, 0, 0], surface, Number.NaN)).toThrow(/yOffset/);
  });

  it('snaps instances while preserving every other field', () => {
    const params: Partial<TreeParams> = { height: 4.2 };
    const instance: ComponentInstance<TreeParams> = {
      id: 'tree-9',
      templateId: 'tree',
      templateVersion: 1,
      name: '树',
      position: [2, 50, 4],
      rotationY: 0.7,
      scale: 1.4,
      tint: [0.9, 0.8, 0.7],
      params,
      tags: ['a'],
    };
    const snapped = snapInstanceToTerrain(instance, (x, z) => x + z);
    expect(snapped).not.toBe(instance);
    expect(snapped.position).toEqual([2, 6, 4]);
    expect(instance.position).toEqual([2, 50, 4]);
    expect(snapped).toMatchObject({
      id: 'tree-9',
      templateId: 'tree',
      templateVersion: 1,
      name: '树',
      rotationY: 0.7,
      scale: 1.4,
      tint: [0.9, 0.8, 0.7],
      params,
      tags: ['a'],
    });
    expect(snapped.params).toBe(params);
    expect(snapInstanceToTerrain(instance, surface, -0.5).position).toEqual([2, 2.5, 4]);
  });
});

describe('scatterPlacements', () => {
  const base = { count: 12, radius: 20, innerRadius: 4, seed: 42 } as const;

  it('is deterministic for a seed and varies with another seed', () => {
    const a = scatterPlacements({ ...base });
    const b = scatterPlacements({ ...base });
    const c = scatterPlacements({ ...base, seed: 43 });
    expect(a).toHaveLength(12);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    expect(a[0].position).toEqual(b[0].position);
  });

  it('places points inside the ring around center with configured scale / yaw / variant ranges', () => {
    const placements = scatterPlacements({
      ...base,
      center: [3, -2],
      scale: [0.5, 1.5],
      yaw: [-1, 1],
      variantCount: 3,
    });
    placements.forEach((placement, i) => {
      const dx = placement.position[0] - 3;
      const dz = placement.position[2] + 2;
      const distance = Math.hypot(dx, dz);
      expect(distance).toBeGreaterThanOrEqual(4 - 1e-6);
      expect(distance).toBeLessThanOrEqual(20 + 1e-6);
      expect(placement.position[1]).toBe(0);
      expect(placement.scale).toBeGreaterThanOrEqual(0.5);
      expect(placement.scale).toBeLessThanOrEqual(1.5);
      expect(placement.rotationY).toBeGreaterThanOrEqual(-1);
      expect(placement.rotationY).toBeLessThanOrEqual(1);
      expect(placement.variant).toBe(i % 3);
      expect(placement.tint).toBeUndefined();
    });
  });

  it('enforces minSpacing via rejection sampling and fails when the ring is too small', () => {
    const placements = scatterPlacements({ count: 8, radius: 12, seed: 7, minSpacing: 5, maxAttempts: 200 });
    expect(placements).toHaveLength(8);
    for (let i = 0; i < placements.length; i++) {
      for (let j = i + 1; j < placements.length; j++) {
        const dx = placements[i].position[0] - placements[j].position[0];
        const dz = placements[i].position[2] - placements[j].position[2];
        expect(dx * dx + dz * dz).toBeGreaterThanOrEqual(25 - 1e-4);
      }
    }
    expect(() =>
      scatterPlacements({ count: 2, radius: 1, seed: 1, minSpacing: 5, maxAttempts: 8 }),
    ).toThrow(/could not place 2 items with minSpacing 5 in radius 1/);
  });

  it('applies terrain height, yOffset and multiplicative tint jitter', () => {
    const terrain = (x: number, z: number): number => x * 0.5 - z * 0.25;
    const placements = scatterPlacements({
      ...base,
      count: 6,
      terrain,
      yOffset: 1.5,
      tint: [0.8, 0.6, 0.4],
      tintJitter: 0.2,
    });
    for (const placement of placements) {
      const [x, y, z] = placement.position;
      expect(y).toBeCloseTo(terrain(x, z) + 1.5, 10);
      expect(placement.tint).toBeDefined();
      const tint = placement.tint!;
      expect(tint[0]).toBeGreaterThanOrEqual(0.8 * 0.8 - 1e-9);
      expect(tint[0]).toBeLessThanOrEqual(0.8 * 1.2 + 1e-9);
      expect(tint[1]).toBeGreaterThanOrEqual(0.6 * 0.8 - 1e-9);
      expect(tint[1]).toBeLessThanOrEqual(0.6 * 1.2 + 1e-9);
      expect(tint[2]).toBeGreaterThanOrEqual(0.4 * 0.8 - 1e-9);
      expect(tint[2]).toBeLessThanOrEqual(0.4 * 1.2 + 1e-9);
    }
    const exact = scatterPlacements({ ...base, count: 3, tint: [0.8, 0.9, 1] });
    expect(exact.map((placement) => placement.tint)).toEqual([
      [0.8, 0.9, 1],
      [0.8, 0.9, 1],
      [0.8, 0.9, 1],
    ]);
    const jitterOnly = scatterPlacements({ ...base, count: 2, tintJitter: 0.1 });
    expect(jitterOnly[0].tint).toBeDefined();
    expect(jitterOnly[0].tint).not.toEqual(jitterOnly[1].tint);
  });

  it('accepts zero placements and validates options', () => {
    expect(scatterPlacements({ ...base, count: 0 })).toEqual([]);
    expect(() => scatterPlacements({ ...base, count: -1 })).toThrow(/count must be a non-negative integer/);
    expect(() => scatterPlacements({ ...base, count: 1.5 })).toThrow(/count must be a non-negative integer/);
    expect(() => scatterPlacements({ ...base, radius: 0 })).toThrow(/radius must be positive/);
    expect(() => scatterPlacements({ ...base, radius: Number.POSITIVE_INFINITY })).toThrow(/radius must be a finite/);
    expect(() => scatterPlacements({ ...base, innerRadius: -1 })).toThrow(/innerRadius must be in 0\.\.radius/);
    expect(() => scatterPlacements({ ...base, innerRadius: 25 })).toThrow(/innerRadius must be in 0\.\.radius/);
    expect(() => scatterPlacements({ ...base, minSpacing: -1 })).toThrow(/minSpacing must be non-negative/);
    expect(() => scatterPlacements({ ...base, scale: 0 })).toThrow(/scale must be positive/);
    expect(() => scatterPlacements({ ...base, scale: [1] as never })).toThrow(/scale must be a \[min, max\] pair/);
    expect(() => scatterPlacements({ ...base, scale: [2, 1] })).toThrow(/scale must satisfy 0 <= min <= max/);
    expect(() => scatterPlacements({ ...base, scale: [-1, 1] })).toThrow(/scale must satisfy 0 <= min <= max/);
    expect(() => scatterPlacements({ ...base, scale: [0, 1] })).toThrow(/scale must be positive/);
    expect(() => scatterPlacements({ ...base, yaw: [1] as never })).toThrow(/yaw must be a \[min, max\] pair/);
    expect(() => scatterPlacements({ ...base, yaw: [2, 1] })).toThrow(/yaw must satisfy/);
    expect(() => scatterPlacements({ ...base, center: [Number.NaN, 0] })).toThrow(/center\[0\] must be a finite/);
    expect(() => scatterPlacements({ ...base, seed: Number.NaN })).toThrow(/seed must be a finite/);
    expect(() => scatterPlacements({ ...base, tintJitter: -0.1 })).toThrow(/tintJitter must be non-negative/);
    expect(() => scatterPlacements({ ...base, tint: [1, Number.NaN, 1] })).toThrow(/tint\[1\] must be a finite/);
    expect(() => scatterPlacements({ ...base, variantCount: 0 })).toThrow(/variantCount must be a positive integer/);
    expect(() => scatterPlacements({ ...base, maxAttempts: 0 })).toThrow(/maxAttempts must be a positive integer/);
    expect(() => scatterPlacements({ ...base, yOffset: Number.NaN })).toThrow(/yOffset must be a finite/);
    expect(() => scatterPlacements({ ...base, terrain: () => Number.NaN })).toThrow(/Terrain height at/);
  });
});

describe('scatterComponentInstances', () => {
  it('creates instances matching scatterPlacements and cycles parameter variants', () => {
    clearTreeGeometryCache();
    const library = libraryWithTree();
    const options = {
      templateId: 'tree',
      count: 6,
      radius: 15,
      innerRadius: 3,
      center: [1, 2] as const,
      seed: 99,
      minSpacing: 3,
      scale: [0.7, 1.3] as const,
      yaw: [0, 6.283185307179586] as const,
      tint: [0.9, 0.85, 0.8] as const,
      tintJitter: 0.1,
      terrain: (x: number, z: number): number => x * 0.2 + z * 0.1,
      yOffset: 0.05,
      params: SMALL_TREE,
      paramsVariants: [{ height: 3.6 }, { height: 3.9 }],
      idPrefix: 'grove',
      namePrefix: '树',
      tags: ['scattered'],
    };
    const instances = scatterComponentInstances(library, options);
    const placements = scatterPlacements({
      count: options.count,
      radius: options.radius,
      innerRadius: options.innerRadius,
      center: options.center,
      seed: options.seed,
      minSpacing: options.minSpacing,
      scale: options.scale,
      yaw: options.yaw,
      tint: options.tint,
      tintJitter: options.tintJitter,
      terrain: options.terrain,
      yOffset: options.yOffset,
      variantCount: 2,
    });
    expect(instances).toHaveLength(6);
    instances.forEach((instance, i) => {
      const placement = placements[i];
      expect(instance.id).toBe(`grove-${i + 1}`);
      expect(instance.name).toBe(`树 ${i + 1}`);
      expect(instance.templateId).toBe('tree');
      expect(instance.templateVersion).toBe(1);
      expect(instance.position).toEqual(placement.position);
      expect(instance.rotationY).toBe(placement.rotationY);
      expect(instance.scale).toBe(placement.scale);
      expect(instance.tint).toEqual(placement.tint);
      expect(instance.tags).toEqual(['scattered']);
      expect(instance.params).toEqual({ ...SMALL_TREE, height: i % 2 === 0 ? 3.6 : 3.9 });
    });
  });

  it('uses default ids / names, keeps template defaults and validates the template', () => {
    const library = libraryWithTree();
    const instances = scatterComponentInstances(library, { templateId: 'tree', count: 2, radius: 5, seed: 5 });
    expect(instances.map((instance) => instance.id)).toEqual(['tree-scatter-1', 'tree-scatter-2']);
    expect(instances.map((instance) => instance.name)).toEqual(['树 1', '树 2']);
    expect(instances[0].params).toBeUndefined();
    expect(instances[0].tint).toBeUndefined();
    expect(instances[0].tags).toBeUndefined();
    expect(() => scatterComponentInstances(library, { templateId: 'missing', count: 1, radius: 5 })).toThrow(
      /Unknown component template/,
    );
  });
});

describe('buildRuntimeScene', () => {
  function makeDocument(version: number | undefined): SceneDocument {
    const scene = new Scene();
    scene.add(new Mesh(new Geometry(null, createBoxGeometryData(1)), new BasicMaterial()));
    const components: ComponentInstance[] = [
      {
        id: 'tree-a',
        templateId: 'tree',
        ...(version !== undefined ? { templateVersion: version } : {}),
        position: [1, 0.2, 2],
        rotationY: 0.5,
        scale: 1.2,
        tint: [0.9, 0.8, 0.7],
        params: SMALL_TREE,
        tags: ['main'],
      },
      {
        id: 'tree-b',
        templateId: 'tree',
        templateVersion: 1,
        position: [-2, 0.4, 1],
        rotationY: 0,
        scale: 0.8,
        params: { ...SMALL_TREE, height: 3.8 },
      },
    ];
    return serializeScene(scene, { components });
  }

  it('assembles scene nodes, packed components and CPU fallback data without a device', () => {
    clearTreeGeometryCache();
    const library = libraryWithTree();
    const doc = makeDocument(1);
    const runtime = buildRuntimeScene(JSON.parse(JSON.stringify(doc)) as SceneDocument, library, null, {
      textureSize: 32,
    });
    expect(runtime.warnings).toEqual([]);
    expect(runtime.scene.children).toHaveLength(1);
    expect(runtime.scene.children[0]).toBeInstanceOf(Mesh);
    expect(runtime.components).toHaveLength(2);
    expect(runtime.components[0]).toEqual({
      id: 'tree-a',
      templateId: 'tree',
      templateVersion: 1,
      position: [1, 0.2, 2],
      rotationY: 0.5,
      scale: 1.2,
      tint: [0.9, 0.8, 0.7],
      params: SMALL_TREE,
      tags: ['main'],
    });
    expect(runtime.components[1]).toMatchObject({
      id: 'tree-b',
      templateId: 'tree',
      templateVersion: 1,
      position: [-2, 0.4, 1],
      rotationY: 0,
      scale: 0.8,
      params: { ...SMALL_TREE, height: 3.8 },
    });
    expect(runtime.componentScene.textureSize).toBe(32);
    expect(runtime.componentScene.variants).toHaveLength(2);
    expect(runtime.componentScene.types).toHaveLength(2);
    expect(runtime.componentScene.instances).toHaveLength(2);
    expect(runtime.componentScene.barkLayers).toHaveLength(2);
    expect(runtime.componentScene.barkLayers[0].byteLength).toBe(32 * 32 * 4);
    expect(runtime.componentScene.instances[0]).toMatchObject({ x: 1, y: 0.2, z: 2, tint: [0.9, 0.8, 0.7] });
    expect(runtime.componentScene.instances[0].tint).toEqual([0.9, 0.8, 0.7]);
    expect(runtime.componentScene.instances[1].tint).toBeUndefined();
    expect(runtime.componentScene.resolvedParams[1].height).toBe(3.8);
    expect(runtime.nanite).toBeNull();
    expect(runtime.textures).toBeNull();
    expect(runtime.componentScene.rendererOptions).toBeNull();
    expect(() => {
      runtime.destroy();
      runtime.destroy();
    }).not.toThrow();
  }, 30000);

  it('warns when saved template versions differ from the registered template', () => {
    clearTreeGeometryCache();
    const library = libraryWithTree();
    const doc = JSON.parse(JSON.stringify(makeDocument(2))) as SceneDocument;
    const runtime = buildRuntimeScene(doc, library, null, { textureSize: 32 });
    expect(runtime.warnings).toHaveLength(1);
    expect(runtime.warnings[0]).toMatch(/tree-a/);
    expect(runtime.warnings[0]).toMatch(/v2/);
    expect(runtime.warnings[0]).toMatch(/v1 is registered/);
    // The instance still renders using the current template.
    expect(runtime.components).toHaveLength(2);
    expect(runtime.componentScene.instances).toHaveLength(2);
    runtime.destroy();
  }, 30000);

  it('handles legacy v1 docs without components and warns for unversioned instances only when mismatched', () => {
    clearTreeGeometryCache();
    const library = libraryWithTree();
    const v1 = {
      version: 1,
      camera: null,
      fog: null,
      lights: [],
      nodes: [],
    } as unknown as SceneDocument;
    const legacy = buildRuntimeScene(v1, library, null);
    expect(legacy.components).toEqual([]);
    expect(legacy.componentScene.variants).toEqual([]);
    expect(legacy.componentScene.instances).toEqual([]);
    expect(legacy.warnings).toEqual([]);
    expect(legacy.nanite).toBeNull();
    expect(legacy.textures).toBeNull();
    legacy.destroy();

    const unversioned = JSON.parse(JSON.stringify(makeDocument(undefined))) as SceneDocument;
    delete unversioned.components?.[0].templateVersion;
    const runtime = buildRuntimeScene(unversioned, library, null, { textureSize: 32 });
    expect(runtime.warnings).toEqual([]);
    expect(runtime.components[0].templateVersion).toBeUndefined();
    runtime.destroy();
  }, 30000);
});
