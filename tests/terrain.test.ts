import { describe, expect, it } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { assembleMaterialShader } from '../src/core/material/assembleMaterial';
import { BasicMaterial, PbrMaterial, lambertDefinition } from '../src/core/material/materials';
import { createTerrainGeometry } from '../src/core/terrain/TerrainGeometry';
import { Terrain } from '../src/core/terrain/Terrain';
import { Fog } from '../src/core/scene/Fog';
import { Mesh } from '../src/core/scene/Mesh';
import { Scene } from '../src/core/scene/Scene';
import { Vec3 } from '../src/core/math/Vec3';
import { Raycaster } from '../src/core/scene/Raycaster';
import { createWebGLMaterialShader } from '../src/core/webgl/shaders';

function makeFlatGrid(columns: number, rows: number, height = 0): Float32Array {
  return new Float32Array(columns * rows).fill(height);
}

describe('Fog', () => {
  it('uses sensible defaults and accepts linear/exp2 options', () => {
    const defaults = new Fog();
    expect(defaults.mode).toBe('linear');
    expect(defaults.near).toBe(10);
    expect(defaults.far).toBe(100);
    expect(defaults.density).toBe(0.02);
    expect([defaults.color.x, defaults.color.y, defaults.color.z]).toEqual([1, 1, 1]);

    const linear = new Fog({ color: 0x336699, mode: 'linear', near: 4, far: 40 });
    expect(linear.mode).toBe('linear');
    expect(linear.near).toBe(4);
    expect(linear.far).toBe(40);
    expect(linear.color.x).toBeCloseTo(0x33 / 255, 6);
    expect(linear.color.z).toBeCloseTo(0x99 / 255, 6);

    const exp = new Fog({ mode: 'exp2', density: 0.05 });
    expect(exp.mode).toBe('exp2');
    expect(exp.density).toBe(0.05);
  });

  it('validates mode, near, far and density', () => {
    expect(() => new Fog({ near: -1 })).toThrow('Fog near must be a non-negative finite number');
    expect(() => new Fog({ near: 10, far: 10 })).toThrow('Fog far must be a finite number greater than near');
    expect(() => new Fog({ near: 10, far: 5 })).toThrow('Fog far must be a finite number greater than near');
    expect(() => new Fog({ mode: 'exp2', density: 0 })).toThrow('Fog density must be a positive finite number');
    expect(() => new Fog({ mode: 'exp2', density: -1 })).toThrow('Fog density must be a positive finite number');
    expect(() => new Fog({ mode: 'cubic' as never })).toThrow('Fog mode must be "linear" or "exp2"');
  });

  it('attaches to Scene.fog and reaches the material uniforms and shaders', () => {
    const scene = new Scene();
    expect(scene.fog).toBeNull();
    scene.fog = new Fog({ color: [0.5, 0.6, 0.7], near: 2, far: 30 });
    expect(scene.fog).not.toBeNull();

    const pbr = new PbrMaterial();
    expect(pbr.fog).toBe(true);
    const sky = new BasicMaterial({ fog: false });
    expect(sky.fog).toBe(false);
    expect(sky.uniformData[11]).toBe(0);
    expect(pbr.uniformData[11]).toBe(1);

    const wgsl = assembleMaterialShader(lambertDefinition);
    expect(wgsl).toContain('fn applyFog(');
    expect(wgsl).toContain('frame.fogParams');
    expect(wgsl).toContain('frame.fogColor');
    expect(wgsl).toContain('if (material.pbrParams.w > 0.5) {\n    shaded = applyFog(shaded, input.worldPosition, linearWorkflow);\n  }');
    expect(wgsl).toContain('let scaled = frame.fogParams.y * distance;');

    const glsl = createWebGLMaterialShader('pbr', false).fragment;
    expect(glsl).toContain('vec3 applyFog(vec3 color, vec3 worldPosition, bool linearWorkflow)');
    expect(glsl).toContain('uniform vec4 uFogColor;');
    expect(glsl).toContain('uniform vec4 uFogParams;');
    expect(glsl).toContain('if (uMaterialPbr.w > 0.5) {\n    shaded = applyFog(shaded, vWorldPosition, linearWorkflow);\n  }');
  });
});

describe('createTerrainGeometry', () => {
  it('builds an upward-facing grid with full-terrain UVs and central-difference normals', () => {
    const flat = createTerrainGeometry(null, {
      heights: makeFlatGrid(2, 2),
      columns: 2,
      rows: 2,
      width: 10,
      depth: 20,
    });
    expect(flat.vertexCount).toBe(4);
    expect(Array.from(flat.indices)).toEqual([0, 2, 1, 1, 2, 3]);
    const v = flat.vertices;
    expect(Array.from(v.slice(0, 11))).toEqual([-5, 0, -10, 0, 1, 0, 1, 1, 1, 0, 0]);
    expect(Array.from(v.slice(11, 22))).toEqual([5, 0, -10, 0, 1, 0, 1, 1, 1, 1, 0]);
    expect(Array.from(v.slice(33, 44))).toEqual([5, 0, 10, 0, 1, 0, 1, 1, 1, 1, 1]);
    // First triangle winds counter-clockwise when seen from +Y.
    const p0 = [v[0], v[1], v[2]];
    const p1 = [v[22], v[23], v[24]];
    const p2 = [v[11], v[12], v[13]];
    const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
    expect(e1[2] * e2[0] - e1[0] * e2[2]).toBeGreaterThan(0); // +Y component of e1 x e2

    // Linear ramp along +X: heights [0,1,2] per row, scaled by 2, width 10 (cell 5).
    const rampHeights = new Float32Array([0, 1, 2, 0, 1, 2]);
    const ramp = createTerrainGeometry(null, {
      heights: rampHeights,
      columns: 3,
      rows: 2,
      width: 10,
      depth: 4,
      heightScale: 2,
    });
    expect(ramp.vertexCount).toBe(6);
    // Middle vertex (ix = 1, iz = 0): slope = (4 - 0) / 10 = 0.4 -> normal proportional to (-0.4, 1, 0).
    const mid = 11; // (iz 0, ix 1)
    expect(ramp.vertices[mid + 1]).toBeCloseTo(2, 6);
    expect(ramp.vertices[mid + 3]).toBeLessThan(0);
    expect(ramp.vertices[mid + 4]).toBeGreaterThan(0);
    expect(ramp.vertices[mid + 5]).toBeCloseTo(0, 6);
    expect(ramp.vertices[mid + 2]).toBeCloseTo(-2, 6);
    expect(ramp.vertices[mid + 9]).toBeCloseTo(0.5, 6);
  });

  it('extrudes border skirts downward with outward-facing triangles', () => {
    const geometry = createTerrainGeometry(null, {
      heights: makeFlatGrid(3, 3),
      columns: 3,
      rows: 3,
      width: 10,
      depth: 10,
      skirt: 2,
    });
    // 9 grid vertices + 8 perimeter bottom vertices.
    expect(geometry.vertexCount).toBe(17);
    // 4 cells * 2 + 8 skirt quads * 2 = 24 triangles.
    expect(geometry.indexCount).toBe(72);
    const v = geometry.vertices;
    for (let r = 0; r < 8; r++) {
      expect(v[(9 + r) * 11 + 1]).toBeCloseTo(-2, 6);
    }
    // First skirt triangle (north edge) faces -Z.
    const indices = geometry.indices;
    const t0 = indices[24] * 11;
    const t1 = indices[25] * 11;
    const t2 = indices[26] * 11;
    const a = [v[t1] - v[t0], v[t1 + 1] - v[t0 + 1], v[t1 + 2] - v[t0 + 2]];
    const b = [v[t2] - v[t0], v[t2 + 1] - v[t0 + 1], v[t2 + 2] - v[t0 + 2]];
    const normalZ = a[0] * b[1] - a[1] * b[0];
    expect(normalZ).toBeLessThan(0);
  });

  it('supports sub-ranges with LOD steps and rejects invalid inputs', () => {
    const heights = new Float32Array(5 * 5).fill(0);
    const chunk = createTerrainGeometry(null, {
      heights,
      columns: 5,
      rows: 5,
      width: 8,
      depth: 8,
      startX: 0,
      startZ: 0,
      endX: 4,
      endZ: 4,
      step: 2,
    });
    expect(chunk.vertexCount).toBe(9);
    expect(chunk.indexCount).toBe(8 * 3);
    // UVs stay anchored to the full terrain (0..1 across columns - 1 cells).
    const last = (8) * 11;
    expect(chunk.vertices[last + 9]).toBe(1);
    expect(chunk.vertices[last + 10]).toBe(1);

    const base = { heights, columns: 5, rows: 5, width: 8, depth: 8 };
    expect(() => createTerrainGeometry(null, { ...base, columns: 1 })).toThrow('columns must be an integer >= 2');
    expect(() => createTerrainGeometry(null, { ...base, rows: 2.5 })).toThrow('rows must be an integer >= 2');
    expect(() => createTerrainGeometry(null, { ...base, heights: new Float32Array(10) })).toThrow(
      'heights length must be columns * rows (25), got 10',
    );
    expect(() => createTerrainGeometry(null, { ...base, heights: new Float32Array(25).fill(NaN) })).toThrow(
      'heights[0] must be a finite number',
    );
    expect(() => createTerrainGeometry(null, { ...base, width: 0 })).toThrow('width must be a positive finite number');
    expect(() => createTerrainGeometry(null, { ...base, depth: Infinity })).toThrow('depth must be a positive finite number');
    expect(() => createTerrainGeometry(null, { ...base, heightScale: NaN })).toThrow('heightScale must be a finite number');
    expect(() => createTerrainGeometry(null, { ...base, step: 0 })).toThrow('step must be a positive integer');
    expect(() => createTerrainGeometry(null, { ...base, startX: 0, endX: 3, step: 2 })).toThrow(
      'endX - startX (3) must be divisible by step (2)',
    );
    expect(() => createTerrainGeometry(null, { ...base, startZ: 0, endZ: 3, step: 2 })).toThrow(
      'endZ - startZ (3) must be divisible by step (2)',
    );
    expect(() => createTerrainGeometry(null, { ...base, skirt: -1 })).toThrow('skirt must be a non-negative finite number');
    expect(() => createTerrainGeometry(null, { ...base, startX: -1 })).toThrow('startX must be an integer in 0..3');
    expect(() => createTerrainGeometry(null, { ...base, endX: 9 })).toThrow('endX must be an integer in 1..4');
  });
});

describe('Terrain', () => {
  const material = new PbrMaterial();

  function makeTerrain(overrides: Partial<ConstructorParameters<typeof Terrain>[0]> = {}): Terrain {
    const columns = 9;
    const rows = 9;
    const heights = new Float32Array(columns * rows);
    for (let iz = 0; iz < rows; iz++) {
      for (let ix = 0; ix < columns; ix++) heights[iz * columns + ix] = ix * 0.05 + iz * 0.1;
    }
    return new Terrain({
      device: null,
      heights,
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

  it('builds chunk meshes for every available LOD level', () => {
    const terrain = makeTerrain();
    expect(terrain.chunkCount).toBe(4);
    expect(terrain.children).toHaveLength(12);
    expect(terrain.lodLevels).toBe(3);
    // Per chunk: LOD0 grid 4x4 cells -> 32 triangles + 16 skirt triangles = 64.
    expect(terrain.fullTriangles).toBe(4 * 64);
    const names = terrain.children.map((child) => child.name);
    expect(names).toContain('terrain:chunk-0-0:lod0');
    expect(names).toContain('terrain:chunk-1-1:lod2');
    for (const child of terrain.children) {
      expect(child).toBeInstanceOf(Mesh);
      expect((child as Mesh).material).toBe(material);
      expect((child as Mesh).castShadow).toBe(true);
      expect((child as Mesh).geometry.indexCount / 3).toBeGreaterThan(0);
    }
  });

  it('selects chunk LODs by camera distance and updates statistics', () => {
    const terrain = makeTerrain();
    terrain.update([0, 0, 0]);
    expect(terrain.lodCounts).toEqual([4, 0, 0]);
    expect(terrain.activeTriangles).toBe(terrain.fullTriangles);
    for (const child of terrain.children) {
      expect(child.visible).toBe(child.name.endsWith(':lod0'));
    }

    // Far away: LOD2 per chunk = 2 grid triangles + 8 skirt triangles.
    terrain.update([100, 50, 100]);
    expect(terrain.lodCounts).toEqual([0, 0, 4]);
    expect(terrain.activeTriangles).toBe(4 * 10);
    expect(terrain.activeTriangles).toBeLessThan(terrain.fullTriangles);
    for (const child of terrain.children) {
      expect(child.visible).toBe(child.name.endsWith(':lod2'));
    }

    terrain.update([10, 0, 10]);
    // Three chunks are 10.2..14.1 away (level 1), the near chunk is 2.8 away (level 0).
    expect(terrain.lodCounts).toEqual([1, 3, 0]);
    // LOD1 per chunk = 8 grid triangles + 16 skirt triangles = 24.
    expect(terrain.activeTriangles).toBe(1 * 64 + 3 * 24);
    const visibleNames = terrain.children.filter((child) => child.visible).map((child) => child.name);
    expect(visibleNames).toHaveLength(4);
    expect(visibleNames).toContain('terrain:chunk-1-1:lod0');
    expect(visibleNames).toContain('terrain:chunk-0-0:lod1');
  });

  it('forces LOD 0 when lodEnabled is false', () => {
    const terrain = makeTerrain();
    terrain.lodEnabled = false;
    terrain.update([100, 50, 100]);
    expect(terrain.lodCounts).toEqual([4, 0, 0]);
    expect(terrain.activeTriangles).toBe(terrain.fullTriangles);
    for (const child of terrain.children) {
      expect(child.visible).toBe(child.name.endsWith(':lod0'));
    }
    terrain.lodEnabled = true;
    terrain.update([100, 50, 100]);
    expect(terrain.lodCounts).toEqual([0, 0, 4]);
  });

  it('uses custom chunk transforms when measuring camera distance', () => {
    const terrain = makeTerrain();
    terrain.position.set(1000, 0, 0);
    terrain.update([1000, 0, 0]);
    expect(terrain.lodCounts).toEqual([4, 0, 0]);
  });

  it('samples heights bilinearly in local space and clamps outside the terrain', () => {
    const terrain = makeTerrain();
    // heights[iz * 9 + ix] = ix * 0.05 + iz * 0.1, scaled by 2; center (ix 4, iz 4) = 0.6 * 2.
    expect(terrain.getHeightAt(0, 0)).toBeCloseTo(1.2, 6);
    expect(terrain.getHeightAt(-8, -8)).toBeCloseTo(0, 6);
    expect(terrain.getHeightAt(8, 8)).toBeCloseTo(2.4, 6);
    expect(terrain.getHeightAt(-100, -100)).toBeCloseTo(0, 6);
    expect(terrain.getHeightAt(100, 100)).toBeCloseTo(2.4, 6);
    // Half a cell toward +X from the center: ix = 4.5, iz = 4 -> (0.225 + 0.4) * 2.
    expect(terrain.getHeightAt(1, 0)).toBeCloseTo(1.25, 6);
  });

  it('falls back to fewer LOD levels when a chunk grid cannot be halved evenly', () => {
    const columns = 6;
    const rows = 6;
    const terrain = new Terrain({
      device: null,
      heights: makeFlatGrid(columns, rows),
      columns,
      rows,
      width: 10,
      depth: 10,
      material,
      chunksX: 1,
      chunksZ: 1,
      lodLevels: 3,
      lodDistances: [1, 2],
    });
    // 5 cells per axis: step 2 is not divisible, so only LOD 0 exists.
    expect(terrain.children).toHaveLength(1);
    terrain.update([100, 0, 100]);
    expect(terrain.lodCounts).toEqual([1, 0, 0]);
    // 50 grid triangles + 20 perimeter skirt quads * 2.
    expect(terrain.activeTriangles).toBe(50 + 40);
    expect(terrain.fullTriangles).toBe(90);
  });

  it('is pickable with Raycaster against the visible LOD meshes', () => {
    const terrain = new Terrain({
      device: null,
      heights: makeFlatGrid(9, 9),
      columns: 9,
      rows: 9,
      width: 16,
      depth: 16,
      material,
      chunksX: 2,
      chunksZ: 2,
      lodLevels: 2,
      lodDistances: [0.001],
    });
    terrain.update([0, 100, 0]);
    const raycaster = new Raycaster();
    raycaster.set(new Vec3(2, 10, 2), new Vec3(0, -1, 0));
    const hits = raycaster.intersectObject(terrain, true);
    expect(hits.length).toBe(1);
    expect(hits[0].object.name).toBe('terrain:chunk-1-1:lod1');
    expect(hits[0].distance).toBeCloseTo(10, 5);
    expect(hits[0].point.y).toBeCloseTo(0, 5);

    terrain.lodEnabled = false;
    terrain.update([0, 100, 0]);
    const lod0Hits = raycaster.intersectObject(terrain, true);
    expect(lod0Hits.length).toBe(1);
    expect(lod0Hits[0].object.name).toBe('terrain:chunk-1-1:lod0');
  });

  it('validates options and destroys chunk geometries', () => {
    const base = {
      device: null,
      heights: makeFlatGrid(9, 9),
      columns: 9,
      rows: 9,
      width: 16,
      depth: 16,
      material,
    };
    expect(() => new Terrain({ ...base, lodLevels: 0 })).toThrow('lodLevels must be a positive integer');
    expect(() => new Terrain({ ...base, chunksX: 0 })).toThrow('chunksX must be an integer in 1..8');
    expect(() => new Terrain({ ...base, chunksX: 9 })).toThrow('chunksX must be an integer in 1..8');
    expect(() => new Terrain({ ...base, chunksZ: 1.5 })).toThrow('chunksZ must be an integer in 1..8');
    expect(() => new Terrain({ ...base, lodLevels: 3, lodDistances: [5] })).toThrow(
      'lodDistances must have at least lodLevels - 1 (2) entries, got 1',
    );
    expect(() => new Terrain({ ...base, lodLevels: 2, lodDistances: [-1] })).toThrow(
      'lodDistances[0] must be a non-negative finite number',
    );
    expect(() => new Terrain({ ...base, skirt: NaN })).toThrow('skirt must be a non-negative finite number');
    expect(() => new Terrain({ ...base, heights: new Float32Array(3) })).toThrow(
      'heights length must be columns * rows (81), got 3',
    );

    const terrain = new Terrain({ ...base, chunksX: 2, chunksZ: 2, lodLevels: 1 });
    expect(terrain.children).toHaveLength(4);
    terrain.update([0, 0, 0]);
    terrain.destroy();
    expect(terrain.children).toHaveLength(0);
    expect(terrain.chunkCount).toBe(4);
    expect(terrain.lodCounts).toEqual([0]);
    expect(terrain.activeTriangles).toBe(0);
    expect(terrain.fullTriangles).toBe(0);
  });
});

describe('Terrain geometry device uploads', () => {
  it('creates vertex and index buffers when a device is provided', () => {
    const created: Array<{ size: number; usage: number }> = [];
    const fakeDevice = {
      createBuffer: (descriptor: { size: number; usage: number }) => {
        created.push(descriptor);
        return {
          destroy: () => undefined,
          getMappedRange: () => new ArrayBuffer(descriptor.size),
          unmap: () => undefined,
        };
      },
      queue: { writeBuffer: () => undefined, writeTexture: () => undefined },
    } as unknown as GPUDevice;
    (globalThis as unknown as Record<string, unknown>).GPUBufferUsage ??= {
      MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128,
    };
    const geometry = createTerrainGeometry(fakeDevice, {
      heights: makeFlatGrid(2, 2),
      columns: 2,
      rows: 2,
      width: 4,
      depth: 4,
    });
    expect(geometry).toBeInstanceOf(Geometry);
    expect(geometry.vertexBuffer).not.toBeNull();
    expect(geometry.indexBuffer).not.toBeNull();
    expect(created).toHaveLength(2);
  });
});
