import { beforeAll, describe, expect, it } from 'vitest';
import { Geometry } from '../src/core/buffer/Geometry';
import { assembleMaterialShader } from '../src/core/material/assembleMaterial';
import { LambertMaterial, lambertDefinition } from '../src/core/material/materials';
import { Mat4 } from '../src/core/math/Mat4';
import { Vec3 } from '../src/core/math/Vec3';
import { InstancedMesh } from '../src/core/scene/InstancedMesh';

function ensureGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.GPUBufferUsage ??= {
    MAP_READ: 1,
    MAP_WRITE: 2,
    COPY_SRC: 4,
    COPY_DST: 8,
    INDEX: 16,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
    INDIRECT: 256,
    QUERY_RESOLVE: 512,
  };
}

interface FakeBufferRecord {
  descriptor: GPUBufferDescriptor;
  bytes: Uint8Array;
  unmapped: boolean;
  destroyed: boolean;
}

interface UploadRecord {
  label: string | undefined;
  offset: number;
  data: Float32Array;
}

function createFakeDevice(): {
  device: GPUDevice;
  buffers: FakeBufferRecord[];
  uploads: UploadRecord[];
} {
  const buffers: FakeBufferRecord[] = [];
  const uploads: UploadRecord[] = [];
  const records = new Map<GPUBuffer, FakeBufferRecord>();
  const queue = {
    writeBuffer(buffer: GPUBuffer, offset: number, data: ArrayBufferView) {
      const record = records.get(buffer);
      if (!record) return;
      const floats = new Float32Array(
        data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
      );
      uploads.push({ label: record.descriptor.label, offset, data: floats });
    },
  };
  const device = {
    queue,
    createBuffer(descriptor: GPUBufferDescriptor) {
      const record: FakeBufferRecord = {
        descriptor,
        bytes: new Uint8Array(descriptor.size ?? 0),
        unmapped: false,
        destroyed: false,
      };
      buffers.push(record);
      const handle = {
        getMappedRange: () => record.bytes.buffer,
        unmap: () => {
          record.unmapped = true;
        },
        destroy: () => {
          record.destroyed = true;
        },
      };
      records.set(handle as unknown as GPUBuffer, record);
      return handle as unknown as GPUBuffer;
    },
  };
  return { device: device as unknown as GPUDevice, buffers, uploads };
}

function decode(buffer: FakeBufferRecord): Float32Array {
  return new Float32Array(buffer.bytes.buffer.slice(0));
}

const fakeGeometry = {} as Geometry;

beforeAll(() => ensureGlobals());

describe('InstancedMesh layout', () => {
  it('defines a per-instance vertex layout for model, normal matrix and color', () => {
    const layout = InstancedMesh.instanceLayout;
    expect(layout.arrayStride).toBe(144);
    expect(layout.stepMode).toBe('instance');
    expect(layout.attributes).toHaveLength(9);
    expect(layout.attributes.map((a) => a.shaderLocation)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(layout.attributes.map((a) => a.offset)).toEqual([0, 16, 32, 48, 64, 80, 96, 112, 128]);
    expect(layout.attributes.every((a) => a.format === 'float32x4')).toBe(true);
    // Vertex attributes stay on locations 0..3.
    expect(Geometry.vertexLayout.arrayStride).toBe(44);
    expect(Geometry.vertexLayout.stepMode).toBeUndefined();
    expect(Geometry.vertexLayout.attributes.map((a) => a.shaderLocation)).toEqual([0, 1, 2, 3]);
  });
});

describe('InstancedMesh', () => {
  it('rejects non-positive or non-integer capacities', () => {
    const { device, buffers } = createFakeDevice();
    const material = new LambertMaterial();
    expect(() => new InstancedMesh(device, fakeGeometry, material, 0)).toThrow(RangeError);
    expect(() => new InstancedMesh(device, fakeGeometry, material, -3)).toThrow(RangeError);
    expect(() => new InstancedMesh(device, fakeGeometry, material, 2.5)).toThrow(
      /InstancedMesh capacity must be an integer >= 1/,
    );
    expect(buffers).toHaveLength(0);
  });

  it('exposes capacity, count, material and default castShadow', () => {
    const { device } = createFakeDevice();
    const instanced = new InstancedMesh(device, fakeGeometry, new LambertMaterial(), 4);
    expect(instanced.capacity).toBe(4);
    expect(instanced.count).toBe(4);
    expect(instanced.material).toBeInstanceOf(LambertMaterial);
    expect(instanced.castShadow).toBe(true);
  });

  it('initializes every instance to identity matrices and white color via mappedAtCreation', () => {
    const { device, buffers } = createFakeDevice();
    new InstancedMesh(device, fakeGeometry, new LambertMaterial(), 3);
    expect(buffers).toHaveLength(1);
    const record = buffers[0];
    expect(record.descriptor.label).toBe('wgsl-engine:instances');
    expect(record.descriptor.size).toBe(3 * 144);
    expect(record.descriptor.usage).toBe(GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    expect(record.unmapped).toBe(true);

    const data = decode(record);
    expect(data).toHaveLength(3 * 36);
    for (let i = 0; i < 3; i++) {
      const base = i * 36;
      for (const identityIndex of [0, 5, 10, 15]) {
        expect(data[base + identityIndex]).toBe(1);
        expect(data[base + 16 + identityIndex]).toBe(1);
      }
      // Zero off-diagonals.
      expect(data[base + 1]).toBe(0);
      expect(data[base + 4]).toBe(0);
      expect(data[base + 17]).toBe(0);
      expect(Array.from(data.subarray(base + 32, base + 36))).toEqual([1, 1, 1, 1]);
    }
  });

  it('validates setCount and updates the active count', () => {
    const { device } = createFakeDevice();
    const instanced = new InstancedMesh(device, fakeGeometry, new LambertMaterial(), 5);
    instanced.setCount(2);
    expect(instanced.count).toBe(2);
    instanced.setCount(0);
    expect(instanced.count).toBe(0);
    instanced.setCount(5);
    expect(instanced.count).toBe(5);
    expect(() => instanced.setCount(6)).toThrow(/Instance count must be an integer between 0 and 5/);
    expect(() => instanced.setCount(-1)).toThrow(RangeError);
    expect(() => instanced.setCount(1.5)).toThrow(RangeError);
  });

  it('writes model and derived normal matrices with setMatrixAt', () => {
    const { device, buffers, uploads } = createFakeDevice();
    const instanced = new InstancedMesh(device, fakeGeometry, new LambertMaterial(), 2);
    const matrix = new Mat4().compose(
      new Vec3(1, 2, 3),
      new Vec3(0.2, -0.5, 1.1),
      new Vec3(2, 0.5, 4),
    );
    const expectedNormal = new Mat4().normalMatrixFrom(matrix);

    expect(instanced.setMatrixAt(1, matrix)).toBe(instanced);
    const data = instanced.instanceData;
    const base = 36;
    expect(Array.from(data.subarray(base, base + 16))).toEqual(Array.from(matrix.elements));
    expect(Array.from(data.subarray(base + 16, base + 32))).toEqual(
      Array.from(expectedNormal.elements),
    );
    // Neighbor instance stays identity.
    expect(data[0]).toBe(1);
    expect(data[16]).toBe(1);

    expect(() => instanced.setMatrixAt(-1, matrix)).toThrow(RangeError);
    expect(() => instanced.setMatrixAt(2, matrix)).toThrow(/Instance index must be an integer between 0 and 1/);
    expect(() => instanced.setMatrixAt(0.5, matrix)).toThrow(RangeError);

    expect(uploads).toHaveLength(0);
    instanced.uploadIfDirty(device.queue);
    expect(uploads).toHaveLength(1);
    expect(uploads[0].label).toBe('wgsl-engine:instances');
    expect(uploads[0].offset).toBe(0);
    expect(uploads[0].data).toEqual(data);
    // The GPU buffer still holds the initial data (instance 1 untouched identity).
    const initial = decode(buffers[0]);
    expect(initial[36]).toBe(1);
    expect(initial[36 + 1]).toBe(0);
  });

  it('composes transforms with setTransformAt from Vec3 or tuples', () => {
    const { device } = createFakeDevice();
    const instanced = new InstancedMesh(device, fakeGeometry, new LambertMaterial(), 3);

    const position = new Vec3(2, -1, 0.5);
    const rotation = new Vec3(0, Math.PI / 2, 0);
    const scale = new Vec3(1.5, 2, 0.75);
    const expected = new Mat4().compose(position, rotation, scale);
    instanced.setTransformAt(0, position, rotation, scale);
    expect(Array.from(instanced.instanceData.subarray(0, 16))).toEqual(Array.from(expected.elements));
    expect(Array.from(instanced.instanceData.subarray(16, 32))).toEqual(
      Array.from(new Mat4().normalMatrixFrom(expected).elements),
    );

    // Tuples, with default rotation/scale.
    const expectedDefault = new Mat4().compose(new Vec3(3, 4, 5), new Vec3(0, 0, 0), new Vec3(1, 1, 1));
    instanced.setTransformAt(1, [3, 4, 5]);
    expect(Array.from(instanced.instanceData.subarray(36, 52))).toEqual(
      Array.from(expectedDefault.elements),
    );

    // Tuple rotation + scale.
    const expectedRot = new Mat4().compose(
      new Vec3(-2, 0, 1),
      new Vec3(0.3, 0.6, -0.2),
      new Vec3(0.5, 0.5, 0.5),
    );
    instanced.setTransformAt(2, [-2, 0, 1], [0.3, 0.6, -0.2], [0.5, 0.5, 0.5]);
    expect(Array.from(instanced.instanceData.subarray(72, 88))).toEqual(
      Array.from(expectedRot.elements),
    );
    expect(() => instanced.setTransformAt(3, [0, 0, 0])).toThrow(RangeError);
  });

  it('writes per-instance colors with setColorAt', () => {
    const { device } = createFakeDevice();
    const instanced = new InstancedMesh(device, fakeGeometry, new LambertMaterial(), 2);
    instanced.setColorAt(0, 0xff8000);
    let base = 32;
    expect(instanced.instanceData[base]).toBeCloseTo(1, 6);
    expect(instanced.instanceData[base + 1]).toBeCloseTo(0x80 / 255, 6);
    expect(instanced.instanceData[base + 2]).toBe(0);
    expect(instanced.instanceData[base + 3]).toBe(1);

    instanced.setColorAt(1, [0.25, 0.5, 0.75]);
    base = 36 + 32;
    expect(Array.from(instanced.instanceData.subarray(base, base + 4))).toEqual([0.25, 0.5, 0.75, 1]);
    expect(() => instanced.setColorAt(2, 0xffffff)).toThrow(RangeError);
  });

  it('uploads only when changed since the previous upload', () => {
    const { device, uploads } = createFakeDevice();
    const instanced = new InstancedMesh(device, fakeGeometry, new LambertMaterial(), 2);
    // Initial data came from mappedAtCreation, so nothing is dirty yet.
    instanced.uploadIfDirty(device.queue);
    expect(uploads).toHaveLength(0);

    instanced.setColorAt(0, 0x00ff00);
    instanced.uploadIfDirty(device.queue);
    instanced.uploadIfDirty(device.queue);
    expect(uploads).toHaveLength(1);

    instanced.setCount(1);
    instanced.uploadIfDirty(device.queue);
    expect(uploads).toHaveLength(1);

    instanced.setMatrixAt(1, new Mat4().compose(new Vec3(1, 0, 0), new Vec3(), new Vec3(1, 1, 1)));
    instanced.uploadIfDirty(device.queue);
    expect(uploads).toHaveLength(2);
  });

  it('destroys the instance buffer', () => {
    const { device, buffers } = createFakeDevice();
    const instanced = new InstancedMesh(device, fakeGeometry, new LambertMaterial(), 2);
    instanced.destroy();
    expect(buffers[0].destroyed).toBe(true);
  });
});

describe('assembleMaterialShader instanced', () => {
  it('defaults to the static vertex stage bound to object uniforms', () => {
    const code = assembleMaterialShader(lambertDefinition);
    expect(code).toContain('let worldPosition = object.model * vec4<f32>(input.position, 1.0);');
    expect(code).toContain('out.color = input.color;');
    expect(code).not.toContain('instanceModel0');
    expect(code).not.toContain('instanceColor');
  });

  it('reads model, normal matrix and color from per-instance attributes when instanced', () => {
    const code = assembleMaterialShader(lambertDefinition, { instanced: true });
    expect(code).toContain('@location(4) instanceModel0: vec4<f32>');
    expect(code).toContain('@location(7) instanceModel3: vec4<f32>');
    expect(code).toContain('@location(8) instanceNormal0: vec4<f32>');
    expect(code).toContain('@location(11) instanceNormal3: vec4<f32>');
    expect(code).toContain('@location(12) instanceColor: vec4<f32>');
    expect(code).toContain('mat4x4<f32>(input.instanceModel0, input.instanceModel1, input.instanceModel2, input.instanceModel3)');
    expect(code).toContain('mat4x4<f32>(input.instanceNormal0, input.instanceNormal1, input.instanceNormal2, input.instanceNormal3)');
    expect(code).toContain('let worldPosition = model * vec4<f32>(input.position, 1.0);');
    expect(code).toContain('out.normal = (normalMatrix * vec4<f32>(input.normal, 0.0)).xyz;');
    expect(code).toContain('out.color = input.color * input.instanceColor.rgb;');
    expect(code).toContain('out.uv = input.uv;');
    expect(code).not.toContain('object.model * vec4<f32>(input.position, 1.0)');
    expect(code).not.toContain('out.color = input.color;');
    // Fragment stage and material chunk are shared with the static variant.
    expect(code).toContain('fn fs_main(');
    expect(code).toContain('fn lambertAmbient(');
    expect(code).toContain('fn sampleShadow(');
  });
});
