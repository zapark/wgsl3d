import { describe, expect, it } from 'vitest';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import type { Mat4 } from '../src/core/math/Mat4';
import type { NaniteDag } from '../src/core/nanite/types';
import { Object3D } from '../src/core/scene/Object3D';
import { Scene } from '../src/core/scene/Scene';
import { ComponentLibrary } from '../src/components/library';
import { renderComponentThumbnail } from '../src/components/thumbnail';
import type {
  ComponentBuildResult,
  ComponentInstance,
  ComponentParams,
  ComponentTemplate,
} from '../src/components/types';
import { ComponentEditor } from '../src/editor/ComponentEditor';

(globalThis as unknown as Record<string, unknown>).GPUBufferUsage ??= {
  MAP_READ: 1,
  MAP_WRITE: 2,
  COPY_SRC: 4,
  COPY_DST: 8,
  INDEX: 16,
  VERTEX: 32,
  UNIFORM: 64,
  STORAGE: 128,
};

const SMALL_SPECS: ComponentTemplate<ComponentParams>['params'] = [
  { key: 'size', kind: 'number', label: 'Size', min: 0.5, max: 4, step: 0.1, default: 1 },
  { key: 'count', kind: 'integer', label: 'Count', min: 0, max: 8, default: 2 },
  { key: 'tint', kind: 'color', label: 'Tint', default: '#ffffff' },
  { key: 'seed', kind: 'seed', label: 'Seed', default: 7 },
  { key: 'dense', kind: 'boolean', label: 'Dense', default: false },
];

function emptyDag(): NaniteDag {
  return {
    vtx: new Float32Array(0),
    idx: new Uint32Array(0),
    rec: new Float32Array(0),
    meta: new Uint32Array(0),
    stats: {
      barkTris: 0,
      leafTris: 0,
      barkClusters: 0,
      leafClusters: 0,
      barkLevels: 0,
      leafLevels: 0,
      barkRoots: 0,
      leafRoots: 0,
      leafGrowth: [],
      ms: 0,
    },
  };
}

function makeTemplate(): ComponentTemplate<ComponentParams> {
  const defaults: ComponentParams = { size: 1, count: 2, tint: '#ffffff', seed: 7, dense: false };
  return {
    id: 'bush',
    version: 1,
    name: 'Bush',
    category: '植被',
    description: 'Test bush template',
    params: SMALL_SPECS,
    defaults,
    build(params: ComponentParams, options?: { textureSize?: number }): ComponentBuildResult {
      const textureSize = options?.textureSize ?? 64;
      const layer = new Uint8Array(textureSize * textureSize * 4);
      for (let i = 0; i < layer.length; i += 4) {
        layer[i] = 120;
        layer[i + 1] = 160;
        layer[i + 2] = 90;
        layer[i + 3] = 255;
      }
      const size = Number(params.size ?? 1);
      return {
        dag: emptyDag(),
        barkTexture: layer,
        leafTexture: layer,
        textureSize,
        height: 2 * size,
        bounds: { min: [-0.5, 0, -0.5], max: [0.5, 2 * size, 0.5] },
        stats: { barkTris: 0, leafTris: 0, barkClusters: 0, leafClusters: 0, levels: 0 },
      };
    },
  };
}

function makeLibrary(): ComponentLibrary {
  const library = new ComponentLibrary();
  library.register(makeTemplate());
  return library;
}

function makeCamera(): PerspectiveCamera {
  return new PerspectiveCamera({
    fov: 45,
    aspect: 1,
    near: 0.1,
    far: 200,
    position: [0, 6, 10],
    target: [0, 0, 0],
  });
}

function makeInstance(id: string, position: [number, number, number] = [0, 0, 0]): ComponentInstance {
  return {
    id,
    templateId: 'bush',
    templateVersion: 1,
    name: id,
    position,
    rotationY: 0,
    scale: 1,
  };
}

function projectNdc(camera: PerspectiveCamera, point: readonly [number, number, number]): [number, number] {
  const e = camera.updateViewProjection().elements as Mat4['elements'];
  const [x, y, z] = point;
  const cx = e[0] * x + e[4] * y + e[8] * z + e[12];
  const cy = e[1] * x + e[5] * y + e[9] * z + e[13];
  const cw = e[3] * x + e[7] * y + e[11] * z + e[15];
  return [cx / cw, cy / cw];
}

function setup(instances: ComponentInstance[] = [], terrain: ((x: number, z: number) => number) | null = (x, z) => x * 0.5 + z * 0.25 + 1) {
  const scene = new Scene();
  const camera = makeCamera();
  const library = makeLibrary();
  const editor = new ComponentEditor({
    scene,
    camera,
    library,
    device: null,
    terrain,
    instances,
  });
  return { scene, camera, library, editor };
}

function miniDag(): NaniteDag {
  const vtx = new Float32Array([
    -1, 0, 0, 0, 0, 0, 1, 0,
    1, 0, 0, 1, 0, 0, 1, 0,
    0, 2, 0, 0.5, 0, 0, 1, 1,
  ]);
  const rec = new Float32Array(16);
  rec[12] = 0;
  rec[13] = 1;
  return {
    vtx,
    idx: new Uint32Array([0, 1, 2]),
    rec,
    meta: new Uint32Array([0, 3, 0, 0]),
    stats: {
      barkTris: 1,
      leafTris: 0,
      barkClusters: 1,
      leafClusters: 0,
      barkLevels: 1,
      leafLevels: 0,
      barkRoots: 1,
      leafRoots: 0,
      leafGrowth: [],
      ms: 0,
    },
  };
}

function miniResult(textureSize = 16): ComponentBuildResult {
  const bark = new Uint8Array(textureSize * textureSize * 4);
  for (let i = 0; i < bark.length; i += 4) {
    bark[i] = 190;
    bark[i + 1] = 120;
    bark[i + 2] = 70;
    bark[i + 3] = 255;
  }
  const leaves = new Uint8Array(textureSize * textureSize * 4);
  return {
    dag: miniDag(),
    barkTexture: bark,
    leafTexture: leaves,
    textureSize,
    height: 2,
    bounds: { min: [-1, 0, -1], max: [1, 2, 1] },
    stats: { barkTris: 1, leafTris: 0, barkClusters: 1, leafClusters: 0, levels: 1 },
  };
}

describe('renderComponentThumbnail', () => {
  it('rasterizes deterministic RGBA pixels with background and size options', () => {
    const result = miniResult();
    const a = renderComponentThumbnail(result, { size: 48, background: [20, 24, 32, 255] });
    expect(a.size).toBe(48);
    expect(a.pixels).toHaveLength(48 * 48 * 4);
    const b = renderComponentThumbnail(result, { size: 48, background: [20, 24, 32, 255] });
    expect(Array.from(a.pixels)).toEqual(Array.from(b.pixels));
    // Top-left corner stays background, some center pixels were covered by the triangle.
    expect(Array.from(a.pixels.slice(0, 4))).toEqual([20, 24, 32, 255]);
    let covered = 0;
    for (let i = 3; i < a.pixels.length; i += 4) {
      if (a.pixels[i] > 0 && !(a.pixels[i - 3] === 20 && a.pixels[i - 2] === 24 && a.pixels[i - 1] === 32)) {
        covered++;
      }
    }
    expect(covered).toBeGreaterThan(100);
    const transparent = renderComponentThumbnail(result, { size: 32 });
    let opaque = 0;
    for (let i = 3; i < transparent.pixels.length; i += 4) if (transparent.pixels[i] > 0) opaque++;
    expect(opaque).toBeGreaterThan(20);
  });

  it('validates size and error options', () => {
    const result = miniResult();
    expect(() => renderComponentThumbnail(result, { size: 8 })).toThrow(/thumbnail size/);
    expect(() => renderComponentThumbnail(result, { size: 20.5 })).toThrow(/thumbnail size/);
    expect(() => renderComponentThumbnail(result, { size: 512 })).toThrow(/thumbnail size/);
    expect(() => renderComponentThumbnail(result, { error: -1 })).toThrow(/thumbnail error/);
    expect(() => renderComponentThumbnail(result, { error: Number.NaN })).toThrow(/thumbnail error/);
  });
});

describe('ComponentEditor placement and selection', () => {
  it('places snapped instances and records undo/redo commands', () => {
    const { editor } = setup([], (x, z) => x * 0.5 + z * 0.25 + 1);
    const placed = editor.placeInstance('bush', [2, 99, 4], { params: { size: 2, count: 2 }, rotationY: 0.4, scale: 1.5 });
    expect(placed.position).toEqual([2, 3, 4]);
    expect(placed.templateVersion).toBe(1);
    expect(placed.params).toEqual({ size: 2 });
    expect(editor.instances).toHaveLength(1);
    expect(editor.selectedIds).toEqual([placed.id]);
    expect(editor.activeId).toBe(placed.id);
    expect(editor.history.undoLabel).toBe('Add Bush');
    expect(editor.undo()).toBe(true);
    expect(editor.instances).toHaveLength(0);
    expect(editor.selectedIds).toEqual([]);
    expect(editor.redo()).toBe(true);
    expect(editor.instances).toHaveLength(1);
    expect(editor.instances[0].position).toEqual([2, 3, 4]);

    const free = editor.placeInstance('bush', [5, 7, 6], { snap: false });
    expect(free.position).toEqual([5, 7, 6]);
    expect(editor.instances).toHaveLength(2);
  });

  it('supports single, toggle, range and select-all selection with gizmo attachment', () => {
    const { editor } = setup([makeInstance('a'), makeInstance('b'), makeInstance('c'), makeInstance('d')]);
    editor.selectOne('b');
    expect(editor.selectedIds).toEqual(['b']);
    expect(editor.gizmo.visible).toBe(true);
    editor.toggleSelection('c');
    expect(editor.selectedIds).toEqual(['b', 'c']);
    expect(editor.activeId).toBe('c');
    editor.toggleSelection('b');
    expect(editor.selectedIds).toEqual(['c']);
    expect(editor.activeId).toBe('c');
    editor.selectRange('a', 'c');
    expect(editor.selectedIds).toEqual(['a', 'b', 'c']);
    expect(editor.activeId).toBe('c');
    editor.selectAll();
    expect(editor.selectedCount).toBe(4);
    editor.clearSelection();
    expect(editor.selectedIds).toEqual([]);
    expect(editor.gizmo.visible).toBe(false);
    editor.select(['missing', 'a', 'a']);
    expect(editor.selectedIds).toEqual(['a']);
    expect(editor.selectedInstances().map((instance) => instance.id)).toEqual(['a']);
  });
});

describe('ComponentEditor transforms', () => {
  it('applies single and multi-selection inspector transforms as deltas', () => {
    const { editor } = setup([
      makeInstance('a', [0, 0, 0]),
      makeInstance('b', [2, 0, 0]),
      makeInstance('c', [9, 0, 9]),
    ]);
    editor.selectOne('a');
    expect(editor.setSelectedTransform({ position: [1, 2, 3] })).toBe(true);
    expect(editor.instances[0].position).toEqual([1, 2, 3]);
    expect(editor.history.undoLabel).toBe('Move 1 instance');
    editor.undo();
    expect(editor.instances[0].position).toEqual([0, 0, 0]);

    editor.select(['a', 'b'], 'a');
    expect(editor.setSelectedTransform({ position: [0, 5, 0], rotationY: 1, scale: 2 })).toBe(true);
    expect(editor.instances[0]).toMatchObject({ position: [0, 5, 0], rotationY: 1, scale: 2 });
    expect(editor.instances[1]).toMatchObject({ position: [2, 5, 0], rotationY: 1, scale: 2 });
    expect(editor.instances[2]).toMatchObject({ position: [9, 0, 9], rotationY: 0, scale: 1 });
    editor.undo();
    expect(editor.instances[0]).toMatchObject({ position: [0, 0, 0], rotationY: 0, scale: 1 });
    expect(editor.instances[1]).toMatchObject({ position: [2, 0, 0], rotationY: 0, scale: 1 });
    expect(() => editor.setSelectedTransform({ scale: 0 })).toThrow(/positive/);
    expect(editor.setSelectedTransform({})).toBe(false);
  });

  it('drags the gizmo proxy for translate and scale, committing one command and syncing the proxy', () => {
    const { editor, camera } = setup([makeInstance('a', [0, 0, 0])]);
    editor.selectOne('a');
    editor.update();
    const center = projectNdc(camera, [0, 0, 0]);
    expect(editor.beginGizmoDrag(center[0], center[1])).toBe(true);
    const target = projectNdc(camera, [2, 0, 0]);
    editor.updateGizmoDrag(target[0], target[1]);
    expect(editor.instances[0].position[0]).toBeGreaterThan(0.5);
    expect(editor.history.undoDepth).toBe(0);
    editor.endGizmoDrag();
    expect(editor.history.undoDepth).toBe(1);
    expect(editor.history.undoLabel).toBe('Move 1 instance');
    const moved = editor.instances[0].position.slice() as [number, number, number];
    expect(editor.undo()).toBe(true);
    expect(editor.instances[0].position).toEqual([0, 0, 0]);
    expect(editor.redo()).toBe(true);
    expect(editor.instances[0].position).toEqual(moved);

    editor.setTransformMode('scale');
    editor.update();
    const scaleStart = projectNdc(camera, moved);
    expect(editor.beginGizmoDrag(scaleStart[0], scaleStart[1])).toBe(true);
    editor.updateGizmoDrag(scaleStart[0], scaleStart[1] + 0.1);
    expect(editor.instances[0].scale).toBeCloseTo(1.3, 3);
    editor.endGizmoDrag();
    expect(editor.history.undoLabel).toBe('Scale 1 instance');
    editor.undo();
    expect(editor.instances[0].scale).toBe(1);
  });

  it('snaps selected instances to terrain and clears stale selection', () => {
    const { editor, scene } = setup(
      [makeInstance('a', [2, 50, 4]), makeInstance('b', [0, 12, 0])],
      (x, z) => x + z,
    );
    expect(editor.setSelectedTransform({ position: [2, 50, 4] })).toBe(false);
    editor.selectAll();
    expect(editor.snapSelectedToTerrain()).toBe(true);
    expect(editor.instances[0].position).toEqual([2, 6, 4]);
    expect(editor.instances[1].position).toEqual([0, 0, 0]);
    expect(editor.snapSelectedToTerrain()).toBe(false);
    editor.undo();
    expect(editor.instances[0].position).toEqual([2, 50, 4]);
    editor.setTerrain(null);
    expect(editor.snapSelectedToTerrain()).toBe(false);
    expect(scene).toBe(editor.scene);
  });
});

describe('ComponentEditor params, tint and history', () => {
  it('stores sparse parameter overrides and supports live preview transactions', () => {
    const { editor, library } = setup([makeInstance('a')]);
    editor.selectOne('a');
    const defaultKey = library.variantKey('bush', {}, { textureSize: 64 });
    const instanceDefaultKey = editor.variantKeyFor(editor.instances[0]);
    expect(instanceDefaultKey).toBe(defaultKey);
    expect(editor.setSelectedParams({ size: 2.5, tint: '#336699', unknown: 1 })).toBe(true);
    expect(editor.instances[0].params).toEqual({ size: 2.5, tint: '#336699' });
    expect(editor.variantKeyFor(editor.instances[0])).not.toBe(defaultKey);
    expect(editor.setSelectedParams({ size: 1 })).toBe(true);
    expect(editor.instances[0].params).toEqual({ tint: '#336699' });
    editor.undo();
    expect(editor.instances[0].params).toEqual({ size: 2.5, tint: '#336699' });
    editor.undo();
    expect(editor.instances[0].params).toBeUndefined();

    editor.setSelectedParams({ size: 2 }, { live: true, label: 'Edit params' });
    editor.setSelectedParams({ size: 3 }, { live: true });
    expect(editor.instances[0].params).toEqual({ size: 3 });
    expect(editor.history.undoDepth).toBe(0);
    expect(editor.transactionActive).toBe(true);
    expect(editor.commitTransaction('Edit params')).toBe(true);
    expect(editor.transactionActive).toBe(false);
    expect(editor.history.undoDepth).toBe(1);
    expect(editor.history.undoLabel).toBe('Edit params');
    editor.undo();
    expect(editor.instances[0].params).toBeUndefined();
    editor.redo();
    expect(editor.instances[0].params).toEqual({ size: 3 });

    editor.beginTransaction();
    editor.setSelectedParams({ size: 4 }, { live: true });
    expect(editor.rollbackTransaction()).toBe(true);
    expect(editor.instances[0].params).toEqual({ size: 3 });
    expect(editor.history.undoDepth).toBe(1);

    expect(editor.getSelectedParams()).toMatchObject({ size: 3, tint: '#ffffff' });
  });

  it('sets tint, renames, duplicates and deletes with undo support', () => {
    const { editor } = setup([makeInstance('a')]);
    editor.selectOne('a');
    expect(editor.setSelectedTint('#808080')).toBe(true);
    expect(editor.instances[0].tint?.[0]).toBeCloseTo(128 / 255, 5);
    expect(editor.setSelectedTint([0.5, 0.25, 0.75])).toBe(true);
    expect(editor.instances[0].tint).toEqual([0.5, 0.25, 0.75]);
    expect(editor.setSelectedTint(null)).toBe(true);
    expect(editor.instances[0].tint).toBeUndefined();
    expect(() => editor.setSelectedTint('nope')).toThrow(/tint/);
    expect(editor.setSelectedTint(null)).toBe(false);

    expect(editor.setSelectedName('  Oak  ')).toBe(true);
    expect(editor.instances[0].name).toBe('Oak');
    expect(editor.setSelectedName('')).toBe(true);
    expect(editor.instances[0].name).toBeUndefined();
    editor.undo();
    expect(editor.instances[0].name).toBe('Oak');
    editor.undo();
    editor.undo();
    expect(editor.instances[0].tint).toEqual([0.5, 0.25, 0.75]);

    const copies = editor.duplicateSelected();
    expect(copies).toHaveLength(1);
    expect(copies[0].id).not.toBe('a');
    expect(copies[0].position).toEqual([1, 0, 1]);
    expect(editor.selectedIds).toEqual([copies[0].id]);
    expect(editor.instances).toHaveLength(2);
    expect(editor.deleteSelected()).toBe(1);
    expect(editor.instances).toHaveLength(1);
    expect(editor.undo()).toBe(true);
    expect(editor.instances).toHaveLength(2);
    expect(editor.redo()).toBe(true);
    expect(editor.instances).toHaveLength(1);
  });
});

describe('ComponentEditor scatter and erase', () => {
  it('scatters deterministically with terrain snapping and one batch undo command', () => {
    const { editor } = setup([], (x, z) => x * 0.2 - z * 0.1);
    const a = editor.scatterAt({
      templateId: 'bush',
      center: [2, -1],
      count: 6,
      radius: 8,
      innerRadius: 2,
      seed: 11,
      minSpacing: 0.5,
      scale: [0.7, 1.3],
      tintJitter: 0.1,
      paramsVariants: [{ size: 1.5 }, { size: 2.5 }],
      namePrefix: 'Bush',
    });
    expect(a).toHaveLength(6);
    expect(editor.instances).toHaveLength(6);
    expect(new Set(editor.instances.map((instance) => instance.id)).size).toBe(6);
    expect(editor.history.undoDepth).toBe(1);
    expect(editor.history.undoLabel).toBe('Scatter 6 Bush');
    expect(editor.selectedIds).toEqual([a[5].id]);
    for (const instance of editor.instances) {
      const dx = instance.position[0] - 2;
      const dz = instance.position[2] + 1;
      const distance = Math.hypot(dx, dz);
      expect(distance).toBeGreaterThanOrEqual(2 - 1e-6);
      expect(distance).toBeLessThanOrEqual(8 + 1e-6);
      expect(instance.position[1]).toBeCloseTo(instance.position[0] * 0.2 - instance.position[2] * 0.1, 5);
    }
    expect(editor.instances.map((instance) => instance.params?.size)).toEqual([1.5, 2.5, 1.5, 2.5, 1.5, 2.5]);
    const positions = editor.instances.map((instance) => instance.position.slice());
    editor.undo();
    expect(editor.instances).toHaveLength(0);
    editor.redo();
    expect(editor.instances.map((instance) => instance.position)).toEqual(positions);

    const b = editor.scatterAt({ templateId: 'bush', center: [0, 0], count: 3, radius: 4, seed: 11 });
    expect(b).toHaveLength(3);
    expect(new Set(editor.instances.map((instance) => instance.id)).size).toBe(9);
  });

  it('commits a live scatter stroke and live erase as single undo commands', () => {
    const { editor } = setup([], null);
    editor.beginTransaction();
    const first = editor.scatterAt({ templateId: 'bush', center: [0, 0], count: 2, radius: 3, seed: 1 }, { live: true });
    const second = editor.scatterAt({ templateId: 'bush', center: [4, 0], count: 2, radius: 3, seed: 2 }, { live: true });
    expect(editor.instances).toHaveLength(4);
    expect(editor.history.undoDepth).toBe(0);
    editor.select([...first, ...second].map((instance) => instance.id));
    expect(editor.commitTransaction('Scatter stroke')).toBe(true);
    expect(editor.history.undoDepth).toBe(1);
    expect(editor.history.undoLabel).toBe('Scatter stroke');
    editor.undo();
    expect(editor.instances).toHaveLength(0);
    editor.redo();
    expect(editor.instances).toHaveLength(4);

    const removed = editor.eraseAt([0, 0], 2.5);
    expect(removed.length).toBeGreaterThan(0);
    const remaining = 4 - removed.length;
    expect(editor.instances).toHaveLength(remaining);
    expect(editor.history.undoLabel).toBe(`Erase ${removed.length} instance${removed.length === 1 ? '' : 's'}`);
    editor.undo();
    expect(editor.instances).toHaveLength(4);

    editor.beginTransaction();
    editor.eraseAt([0, 0], 100, { live: true });
    expect(editor.instances).toHaveLength(0);
    expect(editor.history.undoDepth).toBe(1);
    expect(editor.commitTransaction('Erase stroke')).toBe(true);
    expect(editor.history.undoDepth).toBe(2);
    editor.undo();
    expect(editor.instances).toHaveLength(4);
    expect(() => editor.eraseAt([0, 0], 0)).toThrow(/radius/);
  });
});

describe('ComponentEditor picking and document integration', () => {
  it('picks instances along the camera ray using variant bounds', () => {
    const { editor, camera } = setup([
      makeInstance('near', [0, 0, 0]),
      makeInstance('far', [8, 0, -8]),
    ]);
    editor.update();
    const ndc = projectNdc(camera, [0, 1, 0]);
    expect(editor.pickInstance(camera, ndc[0], ndc[1])?.id).toBe('near');
    expect(editor.pickInstance(camera, 0.99, 0.99)).toBeNull();
  });

  it('serializes v2 components while excluding helpers and adopts runtime scenes', () => {
    const { editor, scene } = setup([makeInstance('a', [1, 2, 3])]);
    const helper = new Object3D();
    helper.name = 'editor-helper-ring';
    editor.addHelper(helper);
    expect(helper.parent).toBe(scene);
    const doc = editor.serialize();
    expect(doc.version).toBe(2);
    expect(doc.components).toHaveLength(1);
    expect(doc.components?.[0]).toMatchObject({ id: 'a', templateId: 'bush', position: [1, 2, 3] });
    const text = JSON.stringify(doc);
    expect(text).not.toContain('__component_gizmo_proxy');
    expect(text).not.toContain('editor-helper-ring');
    expect(text).not.toContain('__transform_gizmo');

    editor.selectOne('a');
    editor.setSelectedName('Renamed');
    expect(editor.history.undoDepth).toBe(1);
    const nextScene = new Scene();
    editor.adoptScene(nextScene, (x, z) => x - z, [makeInstance('b', [3, 0, 1])]);
    expect(editor.scene).toBe(nextScene);
    expect(editor.gizmo.parent).toBe(nextScene);
    expect(helper.parent).toBe(nextScene);
    expect(editor.selectedIds).toEqual([]);
    expect(editor.history.undoDepth).toBe(0);
    expect(editor.instances).toHaveLength(1);
    const placed = editor.placeInstance('bush', [3, 99, 1]);
    expect(placed.position[1]).toBe(2);
    expect(editor.history.undoDepth).toBe(1);
    editor.destroy();
    expect(editor.gizmo.parent).toBeNull();
    expect(helper.parent).toBeNull();
  });

  it('replaces instance lists as a single undoable edit', () => {
    const { editor } = setup([makeInstance('a')]);
    expect(editor.setInstances([makeInstance('x'), makeInstance('y')], 'Load preset')).toBe(true);
    expect(editor.instances.map((instance) => instance.id)).toEqual(['x', 'y']);
    expect(editor.history.undoLabel).toBe('Load preset');
    editor.undo();
    expect(editor.instances.map((instance) => instance.id)).toEqual(['a']);
  });
});
