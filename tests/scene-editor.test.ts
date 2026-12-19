import { describe, expect, it } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { createBoxGeometryData } from '../src/core/buffer/primitives/box';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import { PbrMaterial } from '../src/core/material/materials';
import { Vec3 } from '../src/core/math/Vec3';
import { Group } from '../src/core/scene/Group';
import { AmbientLight, PointLight } from '../src/core/scene/Light';
import { Mesh } from '../src/core/scene/Mesh';
import { Raycaster } from '../src/core/scene/Raycaster';
import { Scene } from '../src/core/scene/Scene';
import { Terrain } from '../src/core/terrain/Terrain';
import { CommandHistory, type EditorCommand } from '../src/editor/CommandHistory';
import { SceneEditor, destroySceneObject, isSceneLight } from '../src/editor/SceneEditor';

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

interface TrackingDevice {
  device: GPUDevice;
  destroyedLabels: string[];
}

function createTrackingDevice(): TrackingDevice {
  const destroyedLabels: string[] = [];
  const device = {
    createBuffer: (descriptor: { size: number; usage: number; label?: string; mappedAtCreation?: boolean }) => ({
      size: descriptor.size,
      usage: descriptor.usage,
      label: descriptor.label,
      getMappedRange: () => new ArrayBuffer(descriptor.size),
      unmap: () => undefined,
      destroy: () => {
        destroyedLabels.push(descriptor.label ?? '');
      },
    }),
    queue: {
      writeBuffer: () => undefined,
    },
  } as unknown as GPUDevice;
  return { device, destroyedLabels };
}

function makeCamera(): PerspectiveCamera {
  return new PerspectiveCamera({
    fov: 45,
    aspect: 1,
    near: 0.1,
    far: 200,
    position: [0, 8, 10],
    target: [0, 0, 0],
  });
}

function makeBox(name = 'box', size = 2, device: GPUDevice | null = null, color = 0xaa5533): Mesh {
  const geometry = new Geometry(device, {
    ...createBoxGeometryData(size, { colored: false }),
    label: name,
  });
  const mesh = new Mesh(geometry, new PbrMaterial({ color }));
  mesh.name = name;
  return mesh;
}

function makeTerrain(withColor = false): Terrain {
  return new Terrain({
    device: null,
    heights: new Float32Array(25),
    columns: 5,
    rows: 5,
    width: 20,
    depth: 20,
    heightScale: 2,
    material: new PbrMaterial({ color: 0x557744 }),
    chunksX: 2,
    chunksZ: 2,
    lodLevels: 2,
    lodDistances: [50],
    colorAt: withColor ? () => [0.3, 0.5, 0.2] : undefined,
  });
}

function rayTo(camera: PerspectiveCamera, point: Vec3): Raycaster {
  return new Raycaster().set(
    camera.position,
    new Vec3(point.x - camera.position.x, point.y - camera.position.y, point.z - camera.position.z),
  );
}

function countingCommand(log: string[], label = 'cmd'): EditorCommand & { disposed: number } {
  const command = {
    label,
    disposed: 0,
    undo: () => log.push(`undo:${label}`),
    redo: () => log.push(`redo:${label}`),
    dispose: () => {
      command.disposed++;
      log.push(`dispose:${label}`);
    },
  };
  return command;
}

describe('CommandHistory', () => {
  it('executes, pushes, undoes and redoes commands', () => {
    const log: string[] = [];
    const history = new CommandHistory();
    expect(history.canUndo).toBe(false);
    expect(history.undo()).toBe(false);
    expect(history.redo()).toBe(false);

    const first = countingCommand(log, 'a');
    history.execute(first);
    expect(log).toEqual(['redo:a']);
    expect(history.undoDepth).toBe(1);
    expect(history.undoLabel).toBe('a');

    const second = countingCommand(log, 'b');
    history.push(second);
    expect(history.undoDepth).toBe(2);

    expect(history.undo()).toBe(true);
    expect(history.undoLabel).toBe('a');
    expect(history.redoLabel).toBe('b');
    expect(history.redo()).toBe(true);
    expect(history.undoDepth).toBe(2);
    expect(history.redoDepth).toBe(0);
    expect(log).toEqual(['redo:a', 'undo:b', 'redo:b']);
  });

  it('disposes commands dropped by redo truncation, limit overflow and clear', () => {
    const log: string[] = [];
    const history = new CommandHistory({ limit: 2 });
    const a = countingCommand(log, 'a');
    const b = countingCommand(log, 'b');
    const c = countingCommand(log, 'c');
    history.push(a);
    history.push(b);
    history.undo();
    // Pushing a new command drops and disposes the redo stack.
    history.push(c);
    expect(log).toEqual(['undo:b', 'dispose:b']);
    expect(history.redoDepth).toBe(0);
    expect(history.undoDepth).toBe(2);
    // Overflow drops the oldest undo entry.
    const d = countingCommand(log, 'd');
    history.push(d);
    expect(a.disposed).toBe(1);
    expect(history.undoDepth).toBe(2);
    expect(history.undoLabel).toBe('d');

    history.undo();
    history.clear();
    expect(c.disposed).toBe(1);
    expect(d.disposed).toBe(1);
    expect(log.filter((entry) => entry === 'dispose:c')).toHaveLength(1);
    expect(history.undoDepth).toBe(0);
    expect(history.redoDepth).toBe(0);
    expect(() => new CommandHistory({ limit: 0 })).toThrow(/limit/);
  });

  it('restores the stack when a command throws', () => {
    const history = new CommandHistory();
    const log: string[] = [];
    history.push({
      label: 'bad',
      undo: () => {
        throw new Error('boom');
      },
      redo: () => undefined,
    });
    expect(() => history.undo()).toThrow('boom');
    expect(history.undoDepth).toBe(1);
    expect(history.redoDepth).toBe(0);
    const push = countingCommand(log, 'c');
    history.push(push);
    expect(history.undo()).toBe(true);
    expect(log).toContain('undo:c');
    expect(() => history.undo()).toThrow('boom');
    expect(history.undoDepth).toBe(1);
    expect(history.redoDepth).toBe(1);
  });
});

describe('SceneEditor picking and selection', () => {
  it('picks meshes before terrain, respects visibility and helpers, and attaches the gizmo', () => {
    const scene = new Scene();
    const camera = makeCamera();
    const editor = new SceneEditor({ scene, camera });
    expect(scene.children).toContain(editor.gizmo);
    expect(editor.gizmo.name).toBe('__transform_gizmo');

    const box = makeBox('box');
    const terrain = makeTerrain();
    terrain.name = 'terrain';
    scene.add(box);
    scene.add(terrain);
    const helper = makeBox('helper', 2);
    editor.addHelper(helper);

    expect(editor.pick(0, 0)).toBe(box);
    box.visible = false;
    expect(editor.pick(0, 0)).toBe(terrain);
    terrain.visible = false;
    expect(editor.pick(0, 0)).toBeNull();

    box.visible = true;
    terrain.visible = true;
    const picked = editor.selectAt(0, 0);
    expect(picked).toBe(box);
    expect(editor.selected).toBe(box);
    expect(editor.gizmo.target).toBe(box);

    const light = new PointLight({ name: 'point', position: [2, 3, 4] });
    editor.select(light);
    expect(editor.selected).toBe(light);
    expect(editor.gizmo.target).toBe(light);
    editor.select(new AmbientLight());
    expect(editor.gizmo.target).toBeNull();
    editor.select(null);
    expect(editor.selected).toBeNull();
    expect(editor.gizmo.target).toBeNull();
    expect(editor.isHelper(helper)).toBe(true);
    expect(editor.isHelper(box)).toBe(false);
  });

  it('serializes without gizmo and helpers', () => {
    const scene = new Scene();
    const editor = new SceneEditor({ scene, camera: makeCamera() });
    const box = makeBox('box');
    editor.addObject(box);
    const helper = makeBox('helper');
    editor.addHelper(helper);
    const doc = editor.serialize();
    expect(doc.nodes.map((node) => node.name)).toEqual(['box']);
    expect(doc.camera).not.toBeNull();
    editor.removeHelper(helper);
    expect(helper.parent).toBeNull();
    expect(editor.serialize().nodes.map((node) => node.name)).toEqual(['box']);
  });
});

describe('SceneEditor editing commands', () => {
  it('adds, deletes and re-adds nodes with selection restoration and ordering', () => {
    const scene = new Scene();
    const editor = new SceneEditor({ scene, camera: makeCamera() });
    const first = makeBox('first');
    scene.add(first);

    const box = makeBox('box');
    editor.addObject(box, scene, { label: '添加 box' });
    expect(scene.children).toContain(box);
    expect(editor.selected).toBe(box);
    expect(editor.history.undoLabel).toBe('添加 box');
    const indexBefore = scene.children.indexOf(box);

    expect(editor.deleteSelection('删除 box')).toBe(true);
    expect(box.parent).toBeNull();
    expect(editor.selected).toBeNull();
    expect(editor.deleteSelection()).toBe(false);

    expect(editor.undo()).toBe(true); // undelete
    expect(scene.children.indexOf(box)).toBe(indexBefore);
    expect(editor.selected).toBe(box);

    expect(editor.undo()).toBe(true); // un-add
    expect(box.parent).toBeNull();
    expect(editor.selected).toBeNull();

    expect(editor.redo()).toBe(true);
    expect(scene.children).toContain(box);
    expect(editor.selected).toBe(box);

    // Adding without selecting keeps the current selection.
    const silent = makeBox('silent');
    editor.addObject(silent, scene, { select: false });
    expect(editor.selected).toBe(box);
  });

  it('adds, deletes and duplicates lights with undo/redo', () => {
    const scene = new Scene();
    const editor = new SceneEditor({ scene, camera: makeCamera(), copySuffix: ' 副本' });
    const point = new PointLight({ name: '灯', position: [1, 2, 3], intensity: 3, range: 12 });
    editor.addLight(point, { label: '添加 灯' });
    expect(scene.lights).toEqual([point]);
    expect(editor.selected).toBe(point);
    expect(editor.gizmo.target).toBe(point);

    const copy = editor.duplicateSelection('复制 灯');
    expect(copy).not.toBe(point);
    expect(isSceneLight(copy)).toBe(true);
    const copied = copy as PointLight;
    expect(copied.name).toBe('灯 副本');
    expect(copied.position.x).toBe(1);
    expect(copied.position.y).toBe(2);
    expect(copied.position.z).toBe(3);
    expect(copied.intensity).toBe(3);
    expect(copied.range).toBe(12);
    expect(scene.lights).toEqual([point, copied]);
    expect(editor.selected).toBe(copied);

    expect(editor.undo()).toBe(true);
    expect(scene.lights).toEqual([point]);
    expect(editor.selected).toBe(point);
    expect(editor.redo()).toBe(true);
    expect(scene.lights).toEqual([point, copied]);
    expect(editor.selected).toBe(copied);

    editor.deleteObject(copied, '删除 灯');
    expect(scene.lights).toEqual([point]);
    expect(editor.selected).toBeNull();
    expect(editor.undo()).toBe(true);
    expect(scene.lights).toEqual([point, copied]);
    expect(editor.selected).toBe(copied);

    editor.select(point);
    editor.deleteSelection();
    expect(scene.lights).toEqual([copied]);
    editor.undo();
    expect(scene.lights).toEqual([point, copied]);
    expect(editor.undo()).toBe(true); // undo duplicate
    expect(scene.lights).toEqual([point]);
    expect(editor.selected).toBe(point);
    expect(editor.undo()).toBe(true); // undo addLight
    expect(scene.lights).toEqual([]);
    expect(editor.selected).toBeNull();
  });

  it('duplicates meshes, groups and terrains independently', () => {
    const scene = new Scene();
    const editor = new SceneEditor({
      scene,
      camera: makeCamera(),
      copySuffix: ' 副本',
      transformLabel: (target) => `变换 ${target.name}`,
    });
    const box = makeBox('塔');
    editor.addObject(box);
    const copy = editor.duplicateSelection('复制 塔') as Mesh;
    expect(copy).not.toBe(box);
    expect(copy.name).toBe('塔 副本');
    expect(copy.geometry).not.toBe(box.geometry);
    expect(copy.geometry.source).toEqual(box.geometry.source);
    expect(copy.material).not.toBe(box.material);
    expect(copy.material.color[0]).toBeCloseTo(box.material.color[0]);
    expect(editor.selected).toBe(copy);
    expect(scene.children).toContain(copy);
    editor.undo();
    expect(copy.parent).toBeNull();
    expect(editor.selected).toBe(box);
    editor.redo();
    expect(scene.children).toContain(copy);

    // Group duplicate clones children with unique names.
    const group = new Group();
    group.name = '群组';
    const child = makeBox('子');
    child.position.x = 3;
    group.add(child);
    editor.addObject(group);
    const groupCopy = editor.duplicateSelection() as Group;
    expect(groupCopy.name).toBe('群组 副本');
    expect(groupCopy.children).toHaveLength(1);
    expect(groupCopy.children[0]).not.toBe(child);
    expect(groupCopy.children[0].name).toBe('子 副本');
    expect(groupCopy.children[0].position.x).toBe(3);

    // Terrain duplicate offsets along local +X and shares geometry until detached.
    const terrain = makeTerrain();
    terrain.name = '地形';
    terrain.position.set(1, 0, 2);
    editor.addObject(terrain);
    expect(terrain.geometryRefs).toBe(1);
    const terrainCopy = editor.duplicateSelection('复制 地形') as Terrain;
    expect(terrainCopy).toBeInstanceOf(Terrain);
    expect(terrainCopy.name).toBe('地形 副本');
    expect(terrainCopy.position.x).toBeCloseTo(1 + terrain.width * terrain.scale.x);
    expect(terrainCopy.position.z).toBeCloseTo(2);
    expect(terrain.geometryRefs).toBe(2);

    // Undo restores the original selection; pushing a new edit drops the redo
    // entry and disposes the detached terrain (releasing its geometry reference).
    editor.undo();
    expect(terrainCopy.parent).toBeNull();
    expect(editor.selected).toBe(terrain);
    editor.addObject(makeBox('新对象'));
    expect(terrain.geometryRefs).toBe(1);
  });

  it('applies transforms with undo and rejects unsupported light/scale input', () => {
    const scene = new Scene();
    const editor = new SceneEditor({ scene, camera: makeCamera() });
    const box = makeBox('box');
    editor.addObject(box);

    expect(editor.applyTransform(box, { position: [1, 2, 3] }, '移动')).toBe(true);
    expect(box.position.x).toBe(1);
    expect(box.position.y).toBe(2);
    expect(editor.history.undoLabel).toBe('移动');
    expect(editor.applyTransform(box, { position: [1, 2, 3] })).toBe(false);
    expect(editor.history.undoDepth).toBe(2); // add + move

    expect(editor.applyTransform(box, { rotation: [0.2, 0.4, 0.1], scale: [2, 2, 2] })).toBe(true);
    expect(editor.getTransform(box).scale).toEqual([2, 2, 2]);
    expect(editor.undo()).toBe(true); // undo rotation/scale
    expect(box.scale.x).toBe(1);
    expect(box.rotation.y).toBe(0);
    expect(editor.undo()).toBe(true); // undo position
    expect(box.position.x).toBe(0);
    expect(editor.redo()).toBe(true);
    expect(box.position.x).toBe(1);

    const light = new PointLight({ name: 'l', position: [0, 0, 0] });
    editor.addLight(light);
    expect(editor.applyTransform(light, { position: [4, 5, 6] }, '移动灯')).toBe(true);
    expect(light.position.z).toBe(6);
    expect(() => editor.applyTransform(light, { rotation: [1, 0, 0] })).toThrow(/Lights only support position/);
    expect(() => editor.applyTransform(box, { position: [Number.NaN, 0, 0] })).toThrow(/finite numbers/);
    expect(() => editor.applyTransform(light, { scale: [2, 2, 2] })).toThrow(/Lights only support position/);

    editor.undo();
    expect(light.position.x).toBe(0);
  });

  it('commits terrain sculpt strokes as undoable height commands', () => {
    const scene = new Scene();
    const editor = new SceneEditor({ scene, camera: makeCamera() });
    const terrain = makeTerrain();
    editor.addObject(terrain);

    const before = terrain.getHeights();
    const after = terrain.getHeights();
    for (let i = 0; i < after.length; i++) after[i] = Math.sin(i) * 0.25;
    terrain.setHeights(after);

    expect(editor.commitTerrainHeights(terrain, before, terrain.getHeights(), '雕刻')).toBe(true);
    expect(editor.history.undoLabel).toBe('雕刻');
    expect(editor.commitTerrainHeights(terrain, after, after, 'noop')).toBe(false);

    const sculpted = terrain.getHeights();
    expect(sculpted[1]).toBeCloseTo(after[1], 5);
    expect(editor.undo()).toBe(true);
    expect(terrain.getHeights()[1]).toBeCloseTo(before[1], 5);
    expect(editor.redo()).toBe(true);
    expect(terrain.getHeights()[1]).toBeCloseTo(after[1], 5);

    expect(() => editor.commitTerrainHeights(terrain, new Float32Array(2), after)).toThrow(/height samples/);
  });

  it('records gizmo drags as transform commands', () => {
    const scene = new Scene();
    const camera = new PerspectiveCamera({
      fov: 45,
      aspect: 1,
      near: 0.1,
      far: 100,
      position: [0, 6, 10],
      target: [0, 0, 0],
    });
    const editor = new SceneEditor({
      scene,
      camera,
      transformLabel: (target) => `变换 ${target.name}`,
    });
    const box = makeBox('box');
    editor.addObject(box);
    editor.setMode('translate');
    editor.update();
    expect(editor.gizmo.target).toBe(box);

    const center = editor.gizmo.worldCenterPoint.clone();
    const size = editor.gizmo.worldSize;
    const startPoint = new Vec3(center.x + size * 0.6, center.y, center.z);
    const movePoint = new Vec3(center.x + size * 0.6 + 2, center.y, center.z);
    expect(editor.gizmo.beginDrag(rayTo(camera, startPoint), camera, 0, 0)).toBe(true);
    editor.gizmo.dragUpdate(rayTo(camera, movePoint), camera, 0, 0);
    expect(editor.endGizmoDrag()).toBe(true);
    expect(box.position.x).toBeCloseTo(2, 4);
    expect(editor.history.undoLabel).toBe('变换 box');
    expect(editor.history.undoDepth).toBe(2); // add + drag

    expect(editor.undo()).toBe(true);
    expect(box.position.x).toBeCloseTo(0, 5);
    expect(editor.redo()).toBe(true);
    expect(box.position.x).toBeCloseTo(2, 4);

    // A click without movement records nothing.
    editor.update();
    const centerNow = editor.gizmo.worldCenterPoint.clone();
    const p = new Vec3(centerNow.x + size * 0.6, centerNow.y, centerNow.z);
    expect(editor.gizmo.beginDrag(rayTo(camera, p), camera, 0, 0)).toBe(true);
    editor.gizmo.dragUpdate(rayTo(camera, p), camera, 0, 0);
    expect(editor.endGizmoDrag()).toBe(false);
    expect(editor.history.undoDepth).toBe(2);
  });

  it('releases deleted resources when the command is dropped, not while restorable', () => {
    const gpu = createTrackingDevice();
    const scene = new Scene();
    const editor = new SceneEditor({ scene, camera: makeCamera(), device: gpu.device });
    const box = makeBox('tracked', 2, gpu.device);
    editor.addObject(box);
    editor.deleteSelection();
    expect(gpu.destroyedLabels.filter((label) => label === 'tracked:vertices')).toHaveLength(0);

    // Undo reattaches the node; dropping the delete command must not destroy it.
    editor.undo();
    expect(box.parent).toBe(scene);
    editor.addObject(makeBox('other', 1, gpu.device));
    expect(gpu.destroyedLabels.filter((label) => label === 'tracked:vertices')).toHaveLength(0);
    expect(box.parent).toBe(scene);

    // Delete again and dispose the editor: history.clear drops the detached command.
    editor.select(box);
    editor.deleteSelection();
    expect(box.parent).toBeNull();
    editor.dispose();
    expect(gpu.destroyedLabels.filter((label) => label === 'tracked:vertices')).toHaveLength(1);
    expect(gpu.destroyedLabels.filter((label) => label === 'tracked:indices')).toHaveLength(1);
    expect(scene.children).not.toContain(editor.gizmo);
    expect(box.parent).toBeNull();
    expect(editor.selected).toBeNull();
  });

  it('destroySceneObject releases meshes and shared terrain geometry', () => {
    const scene = new Scene();
    const terrain = makeTerrain();
    const copy = terrain.clone({ label: 'copy' });
    scene.add(terrain);
    expect(terrain.geometryRefs).toBe(2);
    destroySceneObject(copy);
    expect(terrain.geometryRefs).toBe(1);
    expect(copy.parent).toBeNull();

    const mesh = makeBox('m');
    scene.add(mesh);
    destroySceneObject(mesh);
    expect(mesh.parent).toBeNull();
    const group = new Group();
    const child = makeBox('child');
    group.add(child);
    scene.add(group);
    destroySceneObject(group);
    expect(group.parent).toBeNull();
    expect((group.children[0] as Mesh).parent).toBe(group);
  });
});
