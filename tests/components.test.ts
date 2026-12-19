import { describe, expect, it } from 'vitest';
import {
  ComponentLibrary,
  DEFAULT_COMPONENT_TEXTURE_SIZE,
  NANITE_MAX_TYPES,
  TREE_DEFAULT_PARAMS,
  TREE_PARAM_SPECS,
  barkTexturePixels,
  buildTreeComponent,
  buildTreeModel,
  buildTreeSource,
  clearTreeGeometryCache,
  createComponentTextureArrays,
  decodeNaniteModel,
  leafTexturePixels,
  normalizeParamValue,
  paramsHash,
  resolveParamValues,
  resolveTreeParams,
  sanitizeParamOverrides,
  tintTexturePixels,
  treeComponent,
  treeLeafMask,
  type ComponentInstance,
  type ComponentTemplate,
  type NaniteTextures,
  type ParamSpec,
  type TreeParams,
} from '../src/index';

function smallTree(overrides: Partial<TreeParams> = {}): Partial<TreeParams> {
  return { height: 3.4, branchCount: 4, twigCount: 1, fillerLeaves: 24, ...overrides };
}

describe('component parameter schema and normalization', () => {
  it('keeps tree defaults inside the declared spec ranges', () => {
    expect(TREE_PARAM_SPECS.length).toBe(16);
    const keys = TREE_PARAM_SPECS.map((spec) => spec.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(Object.keys(TREE_DEFAULT_PARAMS).sort()).toEqual([...keys].sort());
    for (const spec of TREE_PARAM_SPECS) {
      expect(TREE_DEFAULT_PARAMS[spec.key as keyof TreeParams]).toEqual(spec.default);
      if (spec.kind === 'number' || spec.kind === 'integer') {
        expect(spec.min).toBeLessThanOrEqual(spec.max);
        expect(spec.default).toBeGreaterThanOrEqual(spec.min);
        expect(spec.default).toBeLessThanOrEqual(spec.max);
      }
    }
    expect(resolveTreeParams()).toEqual(TREE_DEFAULT_PARAMS);
  });

  it('clamps numbers, rounds integers, normalizes colors and seeds', () => {
    const resolved = resolveTreeParams({
      height: 100,
      trunkRadius: -5,
      branchCount: 99.7,
      twigCount: -2,
      leafDensity: 2,
      seed: -1,
      leafColor: '#ABC',
      barkColor: 'not-a-color',
    });
    expect(resolved.height).toBe(8);
    expect(resolved.trunkRadius).toBe(0.15);
    expect(resolved.branchCount).toBe(12);
    expect(resolved.twigCount).toBe(0);
    expect(resolved.leafDensity).toBe(1);
    expect(resolved.seed).toBe(4294967295);
    expect(resolved.leafColor).toBe('#aabbcc');
    expect(resolved.barkColor).toBe(TREE_DEFAULT_PARAMS.barkColor);
  });

  it('normalizes every ParamSpec kind generically', () => {
    const specs: ParamSpec[] = [
      { kind: 'boolean', key: 'flag', label: 'Flag', default: false },
      { kind: 'select', key: 'mode', label: 'Mode', default: 'b', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
      { kind: 'integer', key: 'count', label: 'Count', min: 1, max: 5, default: 2 },
      { kind: 'color', key: 'tint', label: 'Tint', default: '#112233' },
      { kind: 'seed', key: 'seed', label: 'Seed', default: 7 },
    ];
    const resolved = resolveParamValues<Record<string, number | string | boolean>>(specs, {
      flag: 'true',
      mode: 'missing',
      count: '9',
      tint: '#F0A',
      seed: 3.9,
    });
    expect(resolved).toEqual({ flag: true, mode: 'b', count: 5, tint: '#ff00aa', seed: 3 });
    expect(normalizeParamValue(specs[0], 1)).toBe(false);
    const clean = sanitizeParamOverrides<Record<string, number | string | boolean>>(specs, {
      count: 99,
      unknown: 'drop',
      tint: '#fff',
    });
    expect(clean).toEqual({ count: 5, tint: '#ffffff' });
    expect(sanitizeParamOverrides<TreeParams>(TREE_PARAM_SPECS, {})).toBeUndefined();
  });
});

describe('tree component template and textures', () => {
  it('builds deterministic geometry for the same seed and changes it for another seed', () => {
    const a = buildTreeSource(resolveTreeParams());
    const b = buildTreeSource(resolveTreeParams());
    expect(a.bark.pos.length).toBeGreaterThan(0);
    expect(Array.from(a.bark.pos)).toEqual(Array.from(b.bark.pos));
    expect(Array.from(a.bark.idx)).toEqual(Array.from(b.bark.idx));
    expect(Array.from(a.leafPos)).toEqual(Array.from(b.leafPos));
    const c = buildTreeSource(resolveTreeParams({ seed: 12345 }));
    expect(Array.from(c.bark.pos)).not.toEqual(Array.from(a.bark.pos));
    expect(Array.from(c.leafPos)).not.toEqual(Array.from(a.leafPos));
  });

  it('matches the reference default DAG stats and textures', () => {
    clearTreeGeometryCache();
    const result = buildTreeComponent();
    expect(result.textureSize).toBe(DEFAULT_COMPONENT_TEXTURE_SIZE);
    expect(result.stats.barkTris).toBe(2746);
    expect(result.stats.leafTris).toBe(532);
    expect(result.stats.barkClusters).toBe(131);
    expect(result.stats.leafClusters).toBe(10);
    expect(result.stats.levels).toBe(5);
    expect(result.height).toBeCloseTo(4.9274, 3);
    expect(result.bounds.max[1]).toBeCloseTo(result.height, 6);
    expect(result.bounds.min[1]).toBeLessThan(0);
    expect(Array.from(result.barkTexture)).toEqual(Array.from(barkTexturePixels(64)));
    expect(Array.from(result.leafTexture)).toEqual(Array.from(leafTexturePixels(64)));
  });

  it('changes DAG statistics when geometry parameters change and reuses DAG for tint-only changes', () => {
    const base = buildTreeComponent(smallTree());
    const denser = buildTreeComponent(smallTree({ fillerLeaves: 90 }));
    expect(denser.stats.leafTris).toBeGreaterThan(base.stats.leafTris);

    const bushier = buildTreeComponent(smallTree({ branchCount: 8, twigCount: 3 }));
    expect(bushier.stats.barkTris).toBeGreaterThan(base.stats.barkTris);
    expect(bushier.stats.leafTris).toBeGreaterThan(base.stats.leafTris);

    const taller = buildTreeComponent(smallTree({ height: 6.5 }));
    expect(taller.height).toBeGreaterThan(base.height + 2);
    expect(taller.bounds.max[1]).toBeGreaterThan(base.bounds.max[1] + 2);

    const recolored = buildTreeComponent(smallTree({ leafColor: '#ff5522', barkColor: '#332211' }));
    expect(recolored.dag).toBe(base.dag);
    expect(recolored.leafTexture).not.toEqual(base.leafTexture);
    expect(recolored.barkTexture).not.toEqual(base.barkTexture);
    // Tint must never change the alpha coverage mask.
    for (let i = 3; i < recolored.leafTexture.length; i += 4) {
      expect(recolored.leafTexture[i]).toBe(base.leafTexture[i]);
    }
  }, 30000);

  it('produces a .wgnm model consistent with the template', () => {
    const model = buildTreeModel(smallTree());
    expect(model.stats.barkTris).toBeGreaterThan(0);
    expect(model.stats.leafTris).toBeGreaterThan(0);
    const decoded = decodeNaniteModel(model.bytes);
    expect(decoded.header.format).toBe('wgnm');
    expect(decoded.header.version).toBe(1);
    expect(decoded.full.stats.barkTris).toBe(model.stats.barkTris);
    expect(decoded.full.stats.leafTris).toBe(model.stats.leafTris);
    const template = buildTreeComponent(smallTree());
    expect(decoded.full.stats.barkClusters).toBe(template.stats.barkClusters);
    expect(decoded.full.stats.leafClusters).toBe(template.stats.leafClusters);
    expect((model.bytes.byteLength % 4)).toBe(0);
  }, 30000);

  it('tints base textures relative to the reference colors and keeps the leaf mask stable', () => {
    const leaf = leafTexturePixels(64);
    expect(tintTexturePixels(leaf, TREE_DEFAULT_PARAMS.leafColor, TREE_DEFAULT_PARAMS.leafColor)).toEqual(leaf);
    const hot = tintTexturePixels(leaf, '#ff2200', TREE_DEFAULT_PARAMS.leafColor);
    let rgbChanged = 0;
    for (let i = 0; i < leaf.length; i += 4) {
      expect(hot[i + 3]).toBe(leaf[i + 3]);
      if (hot[i] !== leaf[i] || hot[i + 1] !== leaf[i + 1] || hot[i + 2] !== leaf[i + 2]) rgbChanged++;
    }
    expect(rgbChanged).toBeGreaterThan(0);
    const mask = treeLeafMask(64);
    expect(mask.size).toBe(64);
    expect(mask.bits.some((bit) => bit === 1)).toBe(true);
    expect(mask.bits.some((bit) => bit === 0)).toBe(true);
    expect(Array.from(treeLeafMask(64).bits)).toEqual(Array.from(mask.bits));
  });
});

describe('ComponentLibrary registry, variant cache and instances', () => {
  it('registers templates, validates duplicates / invalid schemas and creates clean instances', () => {
    const library = new ComponentLibrary();
    expect(library.register(treeComponent)).toBe(library);
    expect(library.has('tree')).toBe(true);
    expect(library.get('tree')?.id).toBe('tree');
    expect(library.list('植被').map((template) => template.id)).toEqual(['tree']);
    expect(library.list('岩石')).toEqual([]);
    expect(() => library.register(treeComponent)).toThrow(/already registered/);

    const invalid = {
      id: 'broken',
      version: 1,
      name: 'Broken',
      category: 'Test',
      description: '',
      params: [{ kind: 'number', key: 'size', label: 'Size', min: 0, max: 1, step: 0.1, default: 2 }],
      defaults: { size: 2 },
      build: () => {
        throw new Error('unused');
      },
    } as unknown as ComponentTemplate<{ size: number }>;
    expect(() => library.register(invalid)).toThrow(/default is outside/);

    const first = library.createInstance('tree');
    const second = library.createInstance('tree', {
      position: [1, 2, 3],
      rotationY: 0.5,
      scale: 2,
      name: 'Oak',
      tint: [0.5, 0.6, 0.7],
      tags: ['forest'],
      params: { height: 99, bogus: 1 } as Partial<TreeParams>,
    });
    expect(first.id).toBe('tree-1');
    expect(first.templateVersion).toBe(1);
    expect(first.position).toEqual([0, 0, 0]);
    expect(first.rotationY).toBe(0);
    expect(first.scale).toBe(1);
    expect(first.params).toBeUndefined();
    expect(second.id).toBe('tree-2');
    expect(second.templateVersion).toBe(1);
    expect(second.position).toEqual([1, 2, 3]);
    expect(second.params).toEqual({ height: 8 });
    expect(second.tags).toEqual(['forest']);
    expect(second.tint).toEqual([0.5, 0.6, 0.7]);
    expect(() => library.createInstance('missing')).toThrow(/Unknown component template/);
  });

  it('caches variants by canonical params, keys colors separately and evicts LRU entries', () => {
    clearTreeGeometryCache();
    const library = new ComponentLibrary({ maxCacheEntries: 2 });
    library.register(treeComponent);
    const p = smallTree({ height: 3.3 });
    const key = library.variantKey('tree', p);
    expect(key).toBe(`tree@1#${paramsHash(treeComponent, p)}@64`);

    const first = library.build('tree', p);
    expect(library.stats).toMatchObject({ templates: 1, variants: 1, builds: 1, cacheHits: 0, evictions: 0 });

    const reordered = library.build('tree', {
      fillerLeaves: p.fillerLeaves,
      twigCount: p.twigCount,
      branchCount: p.branchCount,
      height: p.height,
    });
    expect(reordered).toBe(first);
    expect(library.stats).toMatchObject({ variants: 1, builds: 1, cacheHits: 1, evictions: 0 });

    const tinted = library.build('tree', { ...p, leafColor: '#ff5522' });
    expect(library.stats).toMatchObject({ variants: 2, builds: 2, cacheHits: 1 });
    expect(tinted.dag).toBe(first.dag);
    expect(tinted.leafTexture).not.toEqual(first.leafTexture);

    const small = library.build('tree', p, { textureSize: 32 });
    expect(small.textureSize).toBe(32);
    expect(small.leafTexture.byteLength).toBe(32 * 32 * 4);
    expect(library.stats).toMatchObject({ variants: 2, builds: 3, evictions: 1 });

    // The most recent entry (32px) survived; the evicted 64px default variant rebuilds.
    const rebuilt = library.build('tree', p);
    expect(rebuilt).not.toBe(first);
    expect(library.stats.builds).toBe(4);
    library.clearCache();
    expect(library.stats.variants).toBe(0);
  }, 30000);
});

describe('ComponentLibrary.buildNaniteScene', () => {
  it('groups canonical variants into shared types, packs instances and reuses the cache', () => {
    clearTreeGeometryCache();
    const library = new ComponentLibrary();
    library.register(treeComponent);
    const variantA = smallTree();
    const variantB = smallTree({ fillerLeaves: 70 });
    const instances: ComponentInstance[] = [
      { id: 'a', templateId: 'tree', position: [1, 0, 2], rotationY: 0.3, scale: 1.2, params: variantA },
      {
        id: 'b',
        templateId: 'tree',
        position: [-3, 0, 4],
        rotationY: 1.1,
        scale: 0.8,
        params: {
          fillerLeaves: variantA.fillerLeaves,
          twigCount: variantA.twigCount,
          branchCount: variantA.branchCount,
          height: variantA.height,
        },
      },
      { id: 'c', templateId: 'tree', position: [0, 0, 0], rotationY: 0, scale: 1, params: variantB },
      { id: 'd', templateId: 'tree', position: [5, 0, -2], rotationY: 2.2, scale: 1.4, tint: [0.8, 0.7, 0.6] },
    ];
    const scene = library.buildNaniteScene(instances);
    expect(scene.variants.length).toBe(3);
    expect(scene.types.length).toBe(3);
    expect(scene.instances.length).toBe(4);
    expect(scene.instanceVariant).toEqual([0, 0, 1, 2]);
    expect(scene.textureSize).toBe(64);
    expect(scene.barkLayers.length).toBe(3);
    expect(scene.leafLayers.length).toBe(3);
    expect(scene.rendererOptions).toBeNull();
    expect(scene.textures).toBeNull();

    expect(scene.types[0].barkLayer).toBe(0);
    expect(scene.types[0].leafLayer).toBe(0);
    expect(scene.types[1].barkLayer).toBe(1);
    expect(scene.types[2].leafLayer).toBe(2);
    expect(scene.types[0].dag).toBe(scene.variants[0].result.dag);
    expect(scene.types[0].dag).not.toBe(scene.types[1].dag);
    expect(scene.types[1].dag).not.toBe(scene.types[2].dag);
    expect(scene.variants[0].params.branchCount).toBe(4);
    expect(scene.variants[2].params.branchCount).toBe(TREE_DEFAULT_PARAMS.branchCount);
    expect(scene.resolvedParams.length).toBe(4);
    expect(scene.resolvedParams[0]).toEqual(scene.variants[0].params);
    expect(scene.barkLayers[0]).toBe(scene.variants[0].result.barkTexture);

    expect(scene.instances[0]).toMatchObject({ x: 1, y: 0, z: 2, scale: 1.2, yaw: 0.3, type: 0, user: 0 });
    expect(scene.instances[0].tint).toBeUndefined();
    expect(scene.instances[1]).toMatchObject({ x: -3, y: 0, z: 4, scale: 0.8, yaw: 1.1, type: 0 });
    expect(scene.instances[2]).toMatchObject({ type: 1 });
    expect(scene.instances[3]).toMatchObject({ x: 5, y: 0, z: -2, scale: 1.4, yaw: 2.2, type: 2 });
    expect(scene.instances[3]).toMatchObject({ tint: [0.8, 0.7, 0.6] });

    const statsAfterFirst = library.stats;
    expect(statsAfterFirst.builds).toBe(3);
    expect(statsAfterFirst.cacheHits).toBe(0);
    const second = library.buildNaniteScene(instances);
    expect(second.variants.length).toBe(3);
    expect(library.stats.builds).toBe(3);
    expect(library.stats.cacheHits).toBe(3);
    expect(second.types[0].dag).toBe(scene.types[0].dag);
  }, 30000);

  it('attaches supplied textures, validates layer counts and handles empty scenes', () => {
    clearTreeGeometryCache();
    const library = new ComponentLibrary();
    library.register(treeComponent);
    const params = smallTree();
    const instances: ComponentInstance[] = [
      { id: 'a', templateId: 'tree', position: [0, 0, 0], rotationY: 0, scale: 1, params },
      { id: 'b', templateId: 'tree', position: [4, 0, 0], rotationY: 1, scale: 1, params: smallTree({ leafColor: '#aa3344' }) },
    ];
    const fakeTextures = {
      bark: { depthOrArrayLayers: 2 },
      leaf: { depthOrArrayLayers: 2 },
    } as unknown as NaniteTextures;
    const scene = library.buildNaniteScene(instances, {
      textures: fakeTextures,
      errorThreshold: 3.5,
      maxDistance: 150,
      shadow: { enabled: true },
      label: 'test-scene',
    });
    expect(scene.variants.length).toBe(2);
    expect(scene.textures).toBe(fakeTextures);
    expect(scene.rendererOptions).not.toBeNull();
    expect(scene.rendererOptions?.textures).toBe(fakeTextures);
    expect(scene.rendererOptions?.types.length).toBe(2);
    expect(scene.rendererOptions?.instances.length).toBe(2);
    expect(scene.rendererOptions?.errorThreshold).toBe(3.5);
    expect(scene.rendererOptions?.maxDistance).toBe(150);
    expect(scene.rendererOptions?.label).toBe('test-scene');

    const tooFew = {
      bark: { depthOrArrayLayers: 1 },
      leaf: { depthOrArrayLayers: 2 },
    } as unknown as NaniteTextures;
    expect(() => library.buildNaniteScene(instances, { textures: tooFew })).toThrow(/needs 2 texture layers/);

    const empty = library.buildNaniteScene([], { textures: fakeTextures });
    expect(empty.variants).toEqual([]);
    expect(empty.types).toEqual([]);
    expect(empty.instances).toEqual([]);
    expect(empty.rendererOptions).toBeNull();
    expect(empty.barkLayers).toEqual([]);
    expect(empty.instanceVariant).toEqual([]);
  }, 30000);

  it('rejects more than NANITE_MAX_TYPES distinct variants before building them', () => {
    const library = new ComponentLibrary();
    library.register(treeComponent);
    const instances: ComponentInstance[] = Array.from({ length: NANITE_MAX_TYPES + 1 }, (_, i) => ({
      id: `t${i}`,
      templateId: 'tree',
      position: [i, 0, 0],
      rotationY: 0,
      scale: 1,
      params: { seed: 1000 + i },
    }));
    const before = library.stats.builds;
    expect(() => library.buildNaniteScene(instances)).toThrow(/exceeding NANITE_MAX_TYPES/);
    expect(library.stats.builds).toBe(before);
  });
});

describe('component texture arrays', () => {
  it('validates layer inputs before touching the GPU device', () => {
    const device = {} as GPUDevice;
    const empty: Uint8Array[] = [];
    expect(() => createComponentTextureArrays(device, empty, empty, 64)).toThrow(/at least one layer/);
    expect(() => createComponentTextureArrays(device, [new Uint8Array(64 * 64 * 4)], [], 64)).toThrow(/layer counts must match/);
    expect(() => createComponentTextureArrays(device, [new Uint8Array(64 * 64 * 4)], [new Uint8Array(64 * 64 * 4)], 0)).toThrow(/textureSize/);
  });
});
