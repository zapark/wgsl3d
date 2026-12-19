import { describe, expect, it } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { BoundingBox } from '../src/core/math/BoundingBox';
import { Vec3 } from '../src/core/math/Vec3';
import { PbrMaterial } from '../src/core/material/materials';
import { Group } from '../src/core/scene/Group';
import { Mesh } from '../src/core/scene/Mesh';
import type { Object3D } from '../src/core/scene/Object3D';
import { Scene } from '../src/core/scene/Scene';
import { Terrain } from '../src/core/terrain/Terrain';
import { createTerrainGeometry, createTerrainGeometryData } from '../src/core/terrain/TerrainGeometry';

interface FakeDevice {
  device: GPUDevice;
  writeCalls: Array<{ buffer: unknown; offset: number; data: ArrayBufferView }>;
  destroyed: string[];
}

function createFakeDevice(): FakeDevice {
  const writeCalls: Array<{ buffer: unknown; offset: number; data: ArrayBufferView }> = [];
  const destroyed: string[] = [];
  const device = {
    createBuffer: (descriptor: { size: number; usage: number; label?: string }) => ({
      size: descriptor.size,
      usage: descriptor.usage,
      label: descriptor.label,
      destroy: () => {
        destroyed.push(descriptor.label ?? '');
      },
      getMappedRange: () => new ArrayBuffer(descriptor.size),
      unmap: () => undefined,
    }),
    queue: {
      writeBuffer: (buffer: unknown, offset: number, data: ArrayBufferView) => {
        writeCalls.push({ buffer, offset, data });
      },
      writeTexture: () => undefined,
    },
  } as unknown as GPUDevice;
  return { device, writeCalls, destroyed };
}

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

const material = new PbrMaterial();

function makeHeights(
  columns: number,
  rows: number,
  fn: (ix: number, iz: number) => number = (ix, iz) => ix * 0.05 + iz * 0.1,
): Float32Array {
  const heights = new Float32Array(columns * rows);
  for (let iz = 0; iz < rows; iz++) {
    for (let ix = 0; ix < columns; ix++) heights[iz * columns + ix] = fn(ix, iz);
  }
  return heights;
}

function makeTerrain(overrides: Partial<ConstructorParameters<typeof Terrain>[0]> = {}): Terrain {
  const columns = 9;
  const rows = 9;
  return new Terrain({
    device: null,
    heights: makeHeights(columns, rows),
    columns,
    rows,
    width: 16,
    depth: 16,
    heightScale: 2,
    material,
    chunksX: 2,
    chunksZ: 2,
    lodLevels: 3,
    lodDistances: [5, 20],
    ...overrides,
  });
}

function chunkGeometryVersions(terrain: Terrain): number[] {
  return terrain.children.map((child) => (child as Mesh).geometry.version);
}

function transformPoint(terrain: Terrain, x: number, y: number, z: number): Vec3 {
  let root: Object3D = terrain;
  while (root.parent) root = root.parent;
  root.updateWorldMatrix();
  const e = terrain.worldMatrix.elements;
  return new Vec3(
    e[0] * x + e[4] * y + e[8] * z + e[12],
    e[1] * x + e[5] * y + e[9] * z + e[13],
    e[2] * x + e[6] * y + e[10] * z + e[14],
  );
}

describe('Terrain geometry data and vertex colors', () => {
  it('builds identical topology for different heights and fills vertex colors via colorAt', () => {
    const columns = 3;
    const rows = 2;
    const base = {
      columns,
      rows,
      width: 4,
      depth: 2,
      heightScale: 2,
      skirt: 0.5,
    };
    const heightsA = new Float32Array([0, 1, 2, 0, 1, 2]);
    const heightsB = new Float32Array([5, 0, 3, 1, 0, 4]);
    const calls: Array<[number, number, number, number]> = [];
    const colorAt = (height: number, slope: number, x: number, z: number): readonly [number, number, number] => {
      calls.push([height, slope, x, z]);
      return [height / 10, slope, x];
    };
    const dataA = createTerrainGeometryData({ ...base, heights: heightsA, colorAt });
    const dataB = createTerrainGeometryData({ ...base, heights: heightsB });
    expect(dataA.indices).toEqual(dataB.indices);
    expect(dataA.vertices.length).toBe(dataB.vertices.length);
    expect(dataA.indices).toBeInstanceOf(Uint16Array);

    // First grid vertex: (ix 0, iz 0) at x = -2, z = -1, height 0; vertex count = 6 + perimeter ring 6 = 12.
    const gridCount = 6;
    expect(calls.length).toBe(gridCount);
    expect(calls[0][0]).toBeCloseTo(0, 6);
    expect(calls[0][2]).toBeCloseTo(-2, 6);
    expect(calls[0][3]).toBeCloseTo(-1, 6);
    expect(calls[0][1]).toBeGreaterThan(0);
    // Vertex colors are stored at floats 6..8 and copied to the skirt.
    expect(dataA.vertices[6]).toBeCloseTo(calls[0][0] / 10, 6);
    expect(dataA.vertices[7]).toBeCloseTo(calls[0][1], 6);
    expect(dataA.vertices[8]).toBeCloseTo(calls[0][2], 6);
    const skirtOffset = (gridCount + 0) * 11;
    expect(dataA.vertices[skirtOffset + 6]).toBeCloseTo(dataA.vertices[6], 6);
    expect(dataA.vertices[skirtOffset + 7]).toBeCloseTo(dataA.vertices[7], 6);
    expect(dataA.vertices[skirtOffset + 8]).toBeCloseTo(dataA.vertices[8], 6);
    // Heights drive positions.
    expect(dataA.vertices[1]).toBeCloseTo(0, 6);
    expect(dataA.vertices[11 + 1]).toBeCloseTo(2, 6);
    expect(dataB.vertices[1]).toBeCloseTo(10, 6);

    // Default colors are white.
    expect(dataB.vertices[6]).toBe(1);
    expect(dataB.vertices[7]).toBe(1);
    expect(dataB.vertices[8]).toBe(1);

    const geometry = createTerrainGeometry(null, { ...base, heights: heightsA, colorAt });
    expect(geometry.vertexCount).toBe(dataA.vertices.length / 11);
    expect(geometry.indexCount).toBe(dataA.indices.length);
    expect(Array.from(geometry.vertices)).toEqual(Array.from(dataA.vertices));
  });
});

describe('Geometry.updateVertices', () => {
  it('updates CPU data, invalidates caches and writes through the device queue', () => {
    const { device, writeCalls } = createFakeDevice();
    const geometry = createTerrainGeometry(device, {
      heights: new Float32Array(4),
      columns: 2,
      rows: 2,
      width: 2,
      depth: 2,
    });
    expect(geometry.version).toBe(0);
    expect(geometry.computeBoundingBox().max.y).toBe(0);
    expect(geometry.computeBoundingSphere().radius).toBeLessThan(2);

    const vertices = geometry.vertices.slice();
    for (let i = 0; i < vertices.length; i += 11) vertices[i + 1] = 5;
    geometry.updateVertices(vertices);
    expect(geometry.version).toBe(1);
    expect(geometry.vertices[1]).toBe(5);
    expect(geometry.boundingBox).toBeNull();
    expect(geometry.boundingSphere).toBeNull();
    expect(geometry.bvh).toBeNull();
    expect(writeCalls).toHaveLength(1);
    expect(writeCalls[0].buffer).toBe(geometry.vertexBuffer);
    expect(writeCalls[0].offset).toBe(0);
    expect(writeCalls[0].data).toBe(geometry.vertices);
    expect(geometry.computeBoundingBox().max.y).toBe(5);

    // In-place mutation of the exposed array works too.
    for (let i = 0; i < geometry.vertices.length; i += 11) geometry.vertices[i + 1] = 2;
    geometry.updateVertices(geometry.vertices);
    expect(geometry.version).toBe(2);
    expect(writeCalls).toHaveLength(2);
    expect(geometry.computeBoundingBox().max.y).toBe(2);

    expect(() => geometry.updateVertices(new Float32Array(3))).toThrow(
      'Geometry.updateVertices expects',
    );

    // Device-neutral geometries still update CPU data and bump the version.
    const cpuGeometry = createTerrainGeometry(null, {
      heights: new Float32Array(4),
      columns: 2,
      rows: 2,
      width: 2,
      depth: 2,
    });
    const cpuVertices = cpuGeometry.vertices.slice();
    cpuVertices[1] = 3;
    cpuGeometry.updateVertices(cpuVertices);
    expect(cpuGeometry.version).toBe(1);
    expect(cpuGeometry.vertices[1]).toBe(3);
  });
});

describe('Terrain cloning and shared geometry', () => {
  it('shares chunk geometry with clones and copies heights, transform and LOD state', () => {
    const terrain = makeTerrain();
    terrain.setTransform({ position: [4, 1, -2], rotation: [0, 0.5, 0], scale: [1.5, 1, 1.5] });
    terrain.lodEnabled = false;
    const clone = terrain.clone();

    expect(terrain.geometryRefs).toBe(2);
    expect(clone.geometryRefs).toBe(2);
    const sourceGeometries = terrain.children.map((child) => (child as Mesh).geometry);
    const cloneGeometries = clone.children.map((child) => (child as Mesh).geometry);
    expect(cloneGeometries).toEqual(sourceGeometries);
    for (const geometry of cloneGeometries) expect(geometry).toBeInstanceOf(Geometry);

    expect(clone.name).toBe('terrain:clone');
    expect(clone.children[0].name).toBe('terrain:clone:chunk-0-0:lod0');
    expect(clone.columns).toBe(terrain.columns);
    expect(clone.width).toBe(terrain.width);
    expect(clone.heightScale).toBe(terrain.heightScale);
    expect(clone.chunkCount).toBe(terrain.chunkCount);
    expect(clone.lodLevels).toBe(terrain.lodLevels);
    expect(clone.lodEnabled).toBe(false);
    expect([clone.position.x, clone.position.y, clone.position.z]).toEqual([4, 1, -2]);
    expect(clone.rotation.y).toBeCloseTo(0.5);
    expect(clone.scale.x).toBe(1.5);
    expect(clone.getHeightAt(1, 0)).toBeCloseTo(terrain.getHeightAt(1, 0), 6);

    // The clone owns its height copy.
    const heights = clone.getHeights();
    heights[0] = 99;
    expect(clone.getHeights()[0]).toBe(0);

    // Clones can opt out of sharing.
    const independent = terrain.clone({ shareGeometry: false, copyTransform: false, label: 'tile' });
    expect(independent.geometryRefs).toBe(1);
    expect(terrain.geometryRefs).toBe(2);
    expect(independent.children[0].name).toBe('tile:chunk-0-0:lod0');
    expect(independent.position.x).toBe(0);
    expect(independent.children.map((child) => (child as Mesh).geometry)).not.toContain(sourceGeometries[0]);
    const independentGeometry = (independent.children[0] as Mesh).geometry;
    expect(Array.from(independentGeometry.vertices)).toEqual(Array.from(sourceGeometries[0].vertices));
  });

  it('detaches the edited terrain before modifying geometry and leaves sharing terrains untouched', () => {
    const terrain = makeTerrain();
    const clone = terrain.clone();
    const sharedGeometries = terrain.children.map((child) => (child as Mesh).geometry);

    expect(clone.applyBrush({ mode: 'raise', x: 0, z: 0, radius: 4, strength: 4 })).toBe(true);
    expect(clone.geometryRefs).toBe(1);
    expect(terrain.geometryRefs).toBe(1);
    const cloneGeometries = clone.children.map((child) => (child as Mesh).geometry);
    const sourceGeometries = terrain.children.map((child) => (child as Mesh).geometry);
    expect(sourceGeometries).toEqual(sharedGeometries);
    for (const geometry of cloneGeometries) expect(sharedGeometries).not.toContain(geometry);

    // Clone center raised by 4 world units (heightScale 2); terrain keeps its old heights and geometry.
    expect(terrain.maxHeight).toBeCloseTo(2.4, 5);
    expect(clone.getHeightAt(0, 0)).toBeCloseTo(terrain.getHeightAt(0, 0) + 4, 5);
    expect(clone.maxHeight).toBeCloseTo(5.2, 5);
    const centerVertexIndex = (4 * 5 + 4) * 11;
    expect(cloneGeometries[0].vertices[centerVertexIndex + 1]).toBeCloseTo(
      terrain.getHeightAt(0, 0) + 4,
      5,
    );
    expect(sourceGeometries[0].vertices[centerVertexIndex + 1]).toBeCloseTo(terrain.getHeightAt(0, 0), 5);
    expect(terrain.getHeights()).toEqual(makeHeights(9, 9));

    // After the clone detached, the original is the sole owner and edits it in place.
    terrain.setHeights(new Float32Array(81).fill(1));
    expect(terrain.geometryRefs).toBe(1);
    const sourceAfter = terrain.children.map((child) => (child as Mesh).geometry);
    expect(sourceAfter).toEqual(sharedGeometries);
    for (const geometry of sharedGeometries) expect(geometry.version).toBe(1);
    expect(terrain.minHeight).toBe(2);
    expect(terrain.maxHeight).toBe(2);
    // The clone kept its sculpted heights and its detached geometry.
    expect(clone.getHeightAt(0, 0)).toBeCloseTo(5.2, 5);
    expect(clone.minHeight).toBeCloseTo(0, 6);
    for (const geometry of cloneGeometries) expect(sharedGeometries).not.toContain(geometry);
  });

  it('keeps shared buffers alive until the last referencing terrain is destroyed', () => {
    const { device, destroyed } = createFakeDevice();
    const terrain = makeTerrain({ device });
    const clone = terrain.clone();
    const geometryCount = terrain.children.length;
    expect(geometryCount).toBe(12);
    expect(terrain.geometryRefs).toBe(2);

    terrain.destroy();
    expect(terrain.geometryRefs).toBe(0);
    expect(clone.geometryRefs).toBe(1);
    expect(destroyed).toHaveLength(0);
    expect(clone.children).toHaveLength(geometryCount);
    expect(() => terrain.clone()).toThrow('Cannot clone a destroyed Terrain');
    expect(() => terrain.applyBrush({ x: 0, z: 0, radius: 1 })).toThrow('Terrain has been destroyed');

    // The surviving clone works independently (unique geometry updated in place).
    const versionBefore = chunkGeometryVersions(clone);
    expect(clone.applyBrush({ mode: 'raise', x: 0, z: 0, radius: 2, strength: 1 })).toBe(true);
    expect(clone.geometryRefs).toBe(1);
    expect(chunkGeometryVersions(clone).some((version, index) => version !== versionBefore[index])).toBe(true);

    clone.destroy();
    // Each terrain geometry owns a vertex and an index buffer.
    expect(destroyed.length).toBe(geometryCount * 2);
    expect(clone.geometryRefs).toBe(0);
    clone.destroy();
    expect(destroyed.length).toBe(geometryCount * 2);
  });

  it('validates clone materials and destroys independent geometry groups normally', () => {
    const otherMaterial = new PbrMaterial({ color: 0x336699 });
    const terrain = makeTerrain();
    const clone = terrain.clone({ shareGeometry: false, material: otherMaterial });
    const firstCloneMesh = clone.children[0] as Mesh;
    expect(firstCloneMesh.material).toBe(otherMaterial);
    expect((terrain.children[0] as Mesh).material).toBe(material);
    expect(clone.geometryRefs).toBe(1);
    expect(terrain.geometryRefs).toBe(1);
    clone.destroy();
    expect(clone.geometryRefs).toBe(0);
    expect(terrain.children).toHaveLength(12);

    // Destroy removes decoration children as well and is idempotent.
    const decoration = new Mesh(new Geometry(null, createTerrainGeometryData({
      heights: new Float32Array(4), columns: 2, rows: 2, width: 1, depth: 1,
    })), material);
    terrain.add(decoration);
    terrain.destroy();
    expect(terrain.children).toHaveLength(0);
    expect(decoration.parent).toBeNull();
    terrain.destroy();
  });

  it('shares geometry only when the layout matches', () => {
    const terrain = makeTerrain();
    expect(
      () => new Terrain({
        device: null,
        heights: makeHeights(9, 9),
        columns: 9,
        rows: 9,
        width: 16,
        depth: 16,
        heightScale: 2,
        material,
        chunksX: 1,
        chunksZ: 2,
        lodLevels: 3,
      }, terrain),
    ).toThrow('geometrySource must share the same dimensions');
    terrain.destroy();
  });
});

describe('Terrain transform and world queries', () => {
  it('applies setTransform tuples/vectors and computes world bounds through parents', () => {
    const terrain = makeTerrain();
    terrain.setTransform({
      position: [10, 2, -5],
      rotation: [0, Math.PI / 2, 0],
      scale: new Vec3(2, 1, 2),
    });
    const bounds = terrain.getWorldBounds();
    expect(bounds.min.x).toBeCloseTo(-6, 5);
    expect(bounds.max.x).toBeCloseTo(26, 5);
    expect(bounds.min.z).toBeCloseTo(-21, 5);
    expect(bounds.max.z).toBeCloseTo(11, 5);
    expect(bounds.min.y).toBeCloseTo(2, 5);
    expect(bounds.max.y).toBeCloseTo(2 + 2.4, 5);
    expect(terrain.getWorldBounds()).toBeInstanceOf(BoundingBox);

    const target = new BoundingBox();
    const parent = new Group();
    parent.position.set(5, 1, 0);
    parent.add(terrain);
    terrain.setTransform({ position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    const parentBounds = terrain.getWorldBounds(target);
    expect(parentBounds).toBe(target);
    expect(parentBounds.min.x).toBeCloseTo(-8 + 5, 5);
    expect(parentBounds.max.x).toBeCloseTo(8 + 5, 5);
    expect(parentBounds.min.y).toBeCloseTo(1, 5);
    expect(parentBounds.max.y).toBeCloseTo(1 + 2.4, 5);

    // getWorldBounds follows height edits.
    terrain.applyBrush({ mode: 'raise', x: 0, z: 0, radius: 4, strength: 6 });
    expect(terrain.getWorldBounds().max.y).toBeCloseTo(1 + 7.2, 5);
  });

  it('samples world heights under arbitrary yaw rotation, scale, translation and parents', () => {
    const terrain = makeTerrain();
    const parent = new Group();
    parent.position.set(3, 1, -4);
    parent.add(terrain);
    terrain.setTransform({ position: [2, 1.5, 5], rotation: [0, 0.7, 0], scale: [1.5, 1.2, 1.5] });

    for (const [x, z] of [[0, 0], [1.5, -2], [-3, 4], [5, -5]]) {
      const localHeight = terrain.getHeightAt(x, z);
      const world = transformPoint(terrain, x, localHeight, z);
      expect(terrain.getWorldHeightAt(world.x, world.z)).toBeCloseTo(world.y, 4);
    }
    const identity = makeTerrain();
    expect(identity.getWorldHeightAt(1, 0)).toBeCloseTo(identity.getHeightAt(1, 0), 6);
  });

  it('casts analytic rays against local and transformed heightfields', () => {
    const flat = makeTerrain({ heights: new Float32Array(81), heightScale: 1 });
    const down = new Vec3(0, -1, 0);
    const hit = flat.raycast(new Vec3(2, 10, 2), down);
    expect(hit).not.toBeNull();
    expect(hit!.distance).toBeCloseTo(10, 5);
    expect(hit!.point.x).toBeCloseTo(2, 5);
    expect(hit!.point.y).toBeCloseTo(0, 5);
    expect(hit!.localPoint.z).toBeCloseTo(2, 5);

    expect(flat.raycast(new Vec3(2, 10, 2), new Vec3(0, 1, 0))).toBeNull();
    expect(flat.raycast(new Vec3(2, 10, 2), new Vec3(0, 0, 0))).toBeNull();
    expect(flat.raycast(new Vec3(100, 10, 2), down)).toBeNull();
    expect(flat.raycast(new Vec3(2, 10, 2), new Vec3(1, -0.001, 0))).toBeNull();

    // Single peak at the center sample (0, 0) with height 4.
    const heights = new Float32Array(25);
    heights[12] = 4;
    const peak = new Terrain({
      device: null,
      heights,
      columns: 5,
      rows: 5,
      width: 8,
      depth: 8,
      material,
      chunksX: 1,
      chunksZ: 1,
      lodLevels: 1,
    });
    const centerHit = peak.raycast(new Vec3(0, 10, 0), down);
    expect(centerHit!.distance).toBeCloseTo(6, 5);
    expect(centerHit!.point.y).toBeCloseTo(4, 5);
    expect(centerHit!.localPoint.y).toBeCloseTo(4, 5);
    // Half a cell off center: bilinear height = 4 * 0.75 * 0.75 = 2.25.
    const offsetHit = peak.raycast(new Vec3(0.5, 10, 0.5), down);
    expect(offsetHit!.point.y).toBeCloseTo(2.25, 5);
    expect(offsetHit!.distance).toBeCloseTo(7.75, 5);
    const oblique = peak.raycast(new Vec3(-6, 10, 0), new Vec3(1, -1, 0));
    expect(oblique).not.toBeNull();
    expect(oblique!.point.y).toBeCloseTo(peak.getHeightAt(oblique!.localPoint.x, 0), 4);
    const invSqrt2 = 1 / Math.SQRT2;
    expect(oblique!.point.x).toBeCloseTo(-6 + oblique!.distance * invSqrt2, 5);
    expect(oblique!.point.y).toBeCloseTo(10 - oblique!.distance * invSqrt2, 5);

    // Transformed terrain: vertical ray must land on the transformed surface point.
    const terrain = makeTerrain();
    const parent = new Group();
    parent.position.set(1, 0, 2);
    parent.add(terrain);
    terrain.setTransform({ position: [5, 1, -2], rotation: [0, 1.1, 0], scale: [1.5, 1, 1.5] });
    const localHeight = terrain.getHeightAt(1.2, -0.7);
    const world = transformPoint(terrain, 1.2, localHeight, -0.7);
    const transformedHit = terrain.raycast(new Vec3(world.x, world.y + 20, world.z), down);
    expect(transformedHit).not.toBeNull();
    expect(transformedHit!.distance).toBeCloseTo(20, 4);
    expect(transformedHit!.point.x).toBeCloseTo(world.x, 4);
    expect(transformedHit!.point.y).toBeCloseTo(world.y, 4);
    expect(transformedHit!.point.z).toBeCloseTo(world.z, 4);
    expect(transformedHit!.localPoint.x).toBeCloseTo(1.2, 3);
    expect(transformedHit!.localPoint.y).toBeCloseTo(localHeight, 3);
    expect(transformedHit!.localPoint.z).toBeCloseTo(-0.7, 3);

    // Transformed ray direction (not axis aligned): compare point against surface.
    const dir = new Vec3(0.3, -1, 0.2);
    const obliqueWorld = terrain.raycast(new Vec3(world.x - 3, world.y + 30, world.z - 2), dir);
    expect(obliqueWorld).not.toBeNull();
    const p = obliqueWorld!.point;
    const l = obliqueWorld!.localPoint;
    expect(l.y).toBeCloseTo(terrain.getHeightAt(l.x, l.z), 5);
    expect(p.x).toBeCloseTo(world.x - 3 + (dir.x / dir.length()) * obliqueWorld!.distance, 3);
    expect(p.y).toBeCloseTo(world.y + 30 + (dir.y / dir.length()) * obliqueWorld!.distance, 3);

    // Sculpted peaks are picked up by raycasting.
    terrain.applyBrush({ mode: 'raise', x: 0, z: 0, radius: 3, strength: 5 });
    const raisedWorld = transformPoint(terrain, 0, terrain.getHeightAt(0, 0), 0);
    const raisedHit = terrain.raycast(new Vec3(raisedWorld.x, raisedWorld.y + 20, raisedWorld.z), down);
    expect(raisedHit).not.toBeNull();
    expect(raisedHit!.distance).toBeCloseTo(20, 3);
  });
});

describe('Terrain editing and sculpt brushes', () => {
  it('replaces heights via setHeights and rebuilds all chunk geometries in place', () => {
    const terrain = makeTerrain();
    const geometries = terrain.children.map((child) => (child as Mesh).geometry);
    const versionsBefore = chunkGeometryVersions(terrain);
    expect(() => terrain.setHeights(new Float32Array(3))).toThrow('setHeights expects 81 samples');
    const bad = new Float32Array(81);
    bad[7] = NaN;
    expect(() => terrain.setHeights(bad)).toThrow('non-finite height at index 7');

    const next = makeHeights(9, 9, (ix) => ix);
    terrain.setHeights(next);
    expect(terrain.children.map((child) => (child as Mesh).geometry)).toEqual(geometries);
    expect(chunkGeometryVersions(terrain)).toEqual(versionsBefore.map((version) => version + 1));
    expect(terrain.getHeights()).toEqual(next);
    expect(terrain.minHeight).toBe(0);
    expect(terrain.maxHeight).toBe(16);
    expect(terrain.getHeightAt(8, 0)).toBeCloseTo(16, 6);
    // Center sample of chunk 0-0 (ix 4, iz 4) has height 4 * 2 = 8.
    const centerVertexIndex = (4 * 5 + 4) * 11;
    expect(geometries[0].vertices[centerVertexIndex + 1]).toBeCloseTo(8, 6);
    expect(geometries[0].computeBoundingBox().max.y).toBeGreaterThanOrEqual(8);
  });

  it('raises and lowers with smoothstep falloff in local space', () => {
    const terrain = makeTerrain({ heights: new Float32Array(81), heightScale: 2 });
    expect(terrain.applyBrush({ mode: 'raise', x: 0, z: 0, radius: 4, strength: 2 })).toBe(true);
    const heights = terrain.getHeights();
    // heightScale 2: strength 2 world units = +1 sample at the center.
    expect(heights[4 * 9 + 4]).toBeCloseTo(1, 6);
    // One cell (2 units) from the center: s = 0.5, weight = 0.5 -> +0.5 sample.
    expect(heights[4 * 9 + 5]).toBeCloseTo(0.5, 6);
    expect(heights[3 * 9 + 4]).toBeCloseTo(0.5, 6);
    // Two cells away (distance 4 = radius): untouched.
    expect(heights[4 * 9 + 6]).toBe(0);
    expect(heights[0]).toBe(0);
    expect(terrain.getHeightAt(0, 0)).toBeCloseTo(2, 6);
    expect(terrain.maxHeight).toBeCloseTo(2, 6);

    // Only chunks overlapping the brushed area are rebuilt.
    const versionsAfterRaise = chunkGeometryVersions(terrain);
    expect(terrain.applyBrush({ mode: 'lower', x: -8, z: -8, radius: 1.5, strength: 2 })).toBe(true);
    const versionsAfterCorner = chunkGeometryVersions(terrain);
    // Corner brush touches only chunk 0-0 (meshes 0..2: LOD 0, 1, 2).
    for (let i = 0; i < 3; i++) {
      expect(versionsAfterCorner[i]).toBe(versionsAfterRaise[i] + 1);
    }
    for (let i = 3; i < 12; i++) {
      expect(versionsAfterCorner[i]).toBe(versionsAfterRaise[i]);
    }
    expect(terrain.getHeightAt(-8, -8)).toBeCloseTo(-2, 5);

    // Center brush spans all four chunks.
    expect(terrain.applyBrush({ mode: 'raise', x: 0, z: 0, radius: 1, strength: 2 })).toBe(true);
    const versionsAfterCenter = chunkGeometryVersions(terrain);
    for (let i = 0; i < 12; i++) {
      expect(versionsAfterCenter[i]).toBe(versionsAfterCorner[i] + 1);
    }
    expect(terrain.getHeightAt(0, 0)).toBeCloseTo(4, 5);

    // No-op brushes return false when nothing is inside the radius.
    expect(terrain.applyBrush({ mode: 'raise', x: 50, z: 50, radius: 2, strength: 2 })).toBe(false);
    expect(terrain.applyBrush({ mode: 'raise', x: 0, z: 0, radius: 2, strength: 0 })).toBe(false);
    expect(chunkGeometryVersions(terrain)).toEqual(versionsAfterCenter);
  });

  it('flattens toward a target height and defaults to the center height', () => {
    const terrain = makeTerrain({ heights: makeHeights(9, 9, (ix, iz) => ix * 0.1 + iz * 0.1), heightScale: 2 });
    // Center sample (ix 4, iz 4) = 0.8 -> world 1.6.
    expect(terrain.getHeightAt(0, 0)).toBeCloseTo(1.6, 6);
    expect(
      terrain.applyBrush({ mode: 'flatten', x: 0, z: 0, radius: 4, strength: 1, targetHeight: 1 }),
    ).toBe(true);
    expect(terrain.getHeightAt(0, 0)).toBeCloseTo(1, 6);
    const heights = terrain.getHeights();
    // Sample at x = 2 (ix 5, dist 2, weight 0.5) moves halfway toward target 0.5.
    const before = 0.9;
    expect(heights[4 * 9 + 5]).toBeCloseTo(before + (0.5 - before) * 0.5, 6);
    // Outside the radius stays untouched (ix 6 at x = 4 is on the brush edge).
    expect(heights[4 * 9 + 6]).toBeCloseTo(1.0, 6);
    expect(heights[4 * 9 + 7]).toBeCloseTo(1.1, 6);

    // Default target uses the current center height; blending is controlled by strength.
    const centered = makeTerrain({ heights: makeHeights(9, 9, (ix, iz) => (ix === 4 && iz === 4 ? 2 : 0)), heightScale: 1 });
    centered.applyBrush({ mode: 'flatten', x: 0, z: 0, radius: 4, strength: 1 });
    expect(centered.getHeights()[4 * 9 + 4]).toBe(2);
    expect(centered.getHeights()[4 * 9 + 5]).toBeCloseTo(1, 6);
    expect(centered.getHeights()[4 * 9 + 6]).toBe(0);
  });

  it('smooths toward the 3x3 neighbor average within the brush', () => {
    const terrain = makeTerrain({
      heights: makeHeights(9, 9, (ix, iz) => ((ix + iz) % 2 === 0 ? 2 : 0)),
      heightScale: 1,
    });
    const before = terrain.getHeights();
    const beforeCenter = terrain.getHeightAt(0, 0);
    const beforeSpread = Math.abs(before[3 * 9 + 4] - before[4 * 9 + 4]);
    expect(terrain.applyBrush({ mode: 'smooth', x: 0, z: 0, radius: 3, strength: 1 })).toBe(true);
    const heights = terrain.getHeights();
    // Center (ix 4, iz 4) has 5 neighbors of 2 and 4 of 0 -> average 10/9; weight 1 at the center.
    expect(heights[4 * 9 + 4]).toBeCloseTo(10 / 9, 6);
    // Neighbor (ix 5, iz 4) has 4 of 2 and 5 of 0 -> average 8/9; at distance 2 with radius 3
    // s = 1/3, weight = s*s*(3 - 2s) = 7/27.
    expect(heights[4 * 9 + 5]).toBeCloseTo((8 / 9) * (7 / 27), 6);
    expect(Math.abs(heights[3 * 9 + 4] - heights[4 * 9 + 4])).toBeLessThan(beforeSpread);
    expect(Math.abs(terrain.getHeightAt(0, 0) - beforeCenter)).toBeGreaterThan(0);
    // Outside the radius unchanged (x = 4 -> ix 6).
    expect(heights[4 * 9 + 6]).toBe(2);

    // Half-strength smooth moves halfway to the average.
    const half = makeTerrain({ heights: makeHeights(9, 9, (ix, iz) => ((ix + iz) % 2 === 0 ? 2 : 0)), heightScale: 1 });
    half.applyBrush({ mode: 'smooth', x: 0, z: 0, radius: 1.5, strength: 0.5 });
    expect(half.getHeights()[4 * 9 + 4]).toBeCloseTo(2 + (10 / 9 - 2) * 0.5, 6);
  });

  it('validates brush arguments', () => {
    const terrain = makeTerrain();
    expect(() => terrain.applyBrush({ mode: 'carve' as never, x: 0, z: 0, radius: 1 })).toThrow(
      'Terrain brush mode must be',
    );
    expect(() => terrain.applyBrush({ x: NaN, z: 0, radius: 1 })).toThrow('x and z must be finite');
    expect(() => terrain.applyBrush({ x: 0, z: Infinity, radius: 1 })).toThrow('x and z must be finite');
    expect(() => terrain.applyBrush({ x: 0, z: 0, radius: 0 })).toThrow('radius must be a positive finite number');
    expect(() => terrain.applyBrush({ x: 0, z: 0, radius: -2 })).toThrow('radius must be a positive finite number');
    expect(() => terrain.applyBrush({ x: 0, z: 0, radius: 2, strength: -1 })).toThrow(
      'strength must be a non-negative finite number',
    );
    expect(() => terrain.applyBrush({ x: 0, z: 0, radius: 2, strength: NaN })).toThrow(
      'strength must be a non-negative finite number',
    );
    expect(() => terrain.applyBrush({ mode: 'flatten', x: 0, z: 0, radius: 2, targetHeight: NaN })).toThrow(
      'targetHeight must be a finite number',
    );
  });

  it('rebuilds vertex colors from colorAt after edits', () => {
    const terrain = makeTerrain({
      heights: new Float32Array(81),
      heightScale: 10,
      colorAt: (height) => [Math.min(height / 10, 1), 0.5, 0.25],
    });
    const lod0 = (terrain.children[0] as Mesh).geometry;
    const centerVertexIndex = (4 * 5 + 4) * 11;
    expect(lod0.vertices[centerVertexIndex + 6]).toBe(0);
    expect(lod0.vertices[centerVertexIndex + 7]).toBe(0.5);
    expect(lod0.vertices[centerVertexIndex + 8]).toBe(0.25);

    terrain.applyBrush({ mode: 'raise', x: 0, z: 0, radius: 1, strength: 5 });
    expect(lod0.vertices[centerVertexIndex + 1]).toBeCloseTo(5, 5);
    expect(lod0.vertices[centerVertexIndex + 6]).toBeCloseTo(0.5, 5);
  });

  it('detaches a shared terrain on setHeights and brush edits', () => {
    const terrain = makeTerrain();
    const clone = terrain.clone();
    clone.setHeights(new Float32Array(81).fill(1));
    expect(clone.geometryRefs).toBe(1);
    expect(terrain.geometryRefs).toBe(1);
    expect(clone.getHeights()[0]).toBe(1);
    expect(terrain.getHeights()[0]).toBe(0);
    expect(clone.children.map((child) => (child as Mesh).geometry)).not.toContain(
      (terrain.children[0] as Mesh).geometry,
    );
  });

  it('keeps scene disposal working with shared terrain geometry', () => {
    const scene = new Scene();
    const terrain = makeTerrain();
    const clone = terrain.clone();
    scene.add(terrain);
    scene.add(clone);
    scene.destroy();
    expect(scene.children).toHaveLength(0);
    expect(terrain.children).toHaveLength(12);
    terrain.destroy();
    clone.destroy();
    expect(terrain.geometryRefs).toBe(0);
    expect(clone.geometryRefs).toBe(0);
  });
});
