import { beforeAll, describe, expect, it } from 'vitest';
import { AnimationClip, AnimationMixer, type AnimationTrack } from '../src/core/animation/AnimationClip';
import { Geometry } from '../src/core/buffer/Geometry';
import { PerspectiveCamera } from '../src/core/camera/PerspectiveCamera';
import type { Engine } from '../src/core/gpu/Engine';
import { loadGLTF } from '../src/core/loader/gltf';
import { buildGeometryData } from '../src/core/loader/gltfGeometry';
import type { GLTFDocument } from '../src/core/loader/gltfTypes';
import { LambertMaterial } from '../src/core/material/materials';
import { Mat4 } from '../src/core/math/Mat4';
import { quaternionToEulerXYZ, slerpQuaternion } from '../src/core/math/quaternion';
import { Vec3 } from '../src/core/math/Vec3';
import { Renderer } from '../src/core/Renderer';
import { AmbientLight, DirectionalLight } from '../src/core/scene/Light';
import { Object3D } from '../src/core/scene/Object3D';
import { Scene } from '../src/core/scene/Scene';
import { MAX_SKIN_JOINTS, Skeleton } from '../src/core/scene/Skeleton';
import { SkinnedMesh } from '../src/core/scene/SkinnedMesh';
import { createWebGLMaterialShader, createWebGLShadowShader } from '../src/core/webgl/shaders';
import { WebGLRenderer } from '../src/core/webgl/WebGLRenderer';

function ensureGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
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
  g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
}

function expectMatrixClose(actual: Mat4, expected: Mat4, digits = 5): void {
  for (let i = 0; i < 16; i++) {
    expect(actual.elements[i]).toBeCloseTo(expected.elements[i]!, digits);
  }
}

beforeAll(() => ensureGlobals());

describe('quaternion helpers', () => {
  it('slerps along the shortest arc and degenerates to identity', () => {
    const out = new Float32Array(4);
    const b = [0, Math.SQRT1_2, 0, Math.SQRT1_2]; // 90° about Y
    slerpQuaternion([0, 0, 0, 1], 0, b, 0, 0.5, out, 0);
    expect(out[0]).toBeCloseTo(0, 6);
    expect(out[1]).toBeCloseTo(Math.sin(Math.PI / 8), 6);
    expect(out[2]).toBeCloseTo(0, 6);
    expect(out[3]).toBeCloseTo(Math.cos(Math.PI / 8), 6);

    // Negated target quaternion still takes the short arc (same rotation).
    slerpQuaternion([0, 0, 0, 1], 0, b.map((v) => -v), 0, 0.5, out, 0);
    expect(out[1]).toBeCloseTo(Math.sin(Math.PI / 8), 6);
    expect(out[3]).toBeCloseTo(Math.cos(Math.PI / 8), 6);

    // Endpoints, non-normalized inputs and degenerate inputs.
    slerpQuaternion([0, 0, 0, 0], 0, b, 0, 0, out, 0);
    expect(Array.from(out)).toEqual([0, 0, 0, 1]);
    slerpQuaternion([0, 0, 0, 0], 0, [0, 0, 0, 0], 0, 0.5, out, 0);
    expect(Array.from(out)).toEqual([0, 0, 0, 1]);
    slerpQuaternion([0, 0, 2, 2], 0, [0, 0, 0, 1], 0, 0, out, 0);
    expect(out[2]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(out[3]).toBeCloseTo(Math.SQRT1_2, 6);
    slerpQuaternion([0, 0, 2, 2], 0, [0, 0, 0, 1], 0, 1, out, 0);
    expect(Array.from(out)).toEqual([0, 0, 0, 1]);
  });

  it('converts quaternions to Euler XYZ matching Mat4.compose', () => {
    const quaternions = [
      [0, 0, 0, 1],
      [Math.sin(Math.PI / 4), 0, 0, Math.cos(Math.PI / 4)],
      [0, 0, Math.sin(Math.PI / 4), Math.cos(Math.PI / 4)],
      [0, Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)],
      [0.2, -0.3, 0.4, 0.8],
    ];
    for (const q of quaternions) {
      const length = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!);
      const n = q.map((v) => v! / length);
      const euler = { x: 0, y: 0, z: 0 };
      quaternionToEulerXYZ(n[0]!, n[1]!, n[2]!, n[3]!, euler);
      const fromEuler = new Mat4().compose(new Vec3(0, 0, 0), new Vec3(euler.x, euler.y, euler.z), new Vec3(1, 1, 1));
      const direct = new Mat4();
      const [x, y, z, w] = n;
      const e = direct.elements;
      e[0] = 1 - 2 * (y! * y! + z! * z!);
      e[1] = 2 * (x! * y! + z! * w!);
      e[2] = 2 * (x! * z! - y! * w!);
      e[4] = 2 * (x! * y! - z! * w!);
      e[5] = 1 - 2 * (x! * x! + z! * z!);
      e[6] = 2 * (y! * z! + x! * w!);
      e[8] = 2 * (x! * z! + y! * w!);
      e[9] = 2 * (y! * z! - x! * w!);
      e[10] = 1 - 2 * (x! * x! + y! * y!);
      expectMatrixClose(fromEuler, direct);
    }
    // Gimbal lock (y = π/2) does not produce NaN.
    const locked = { x: 0, y: 0, z: 0 };
    const s = Math.SQRT1_2;
    quaternionToEulerXYZ(0, s, 0, s, locked);
    expect(Number.isFinite(locked.x)).toBe(true);
    expect(locked.y).toBeCloseTo(Math.PI / 2, 5);
  });
});

describe('Skeleton and SkinnedMesh', () => {
  it('validates joint and inverse counts', () => {
    const bones = Array.from({ length: MAX_SKIN_JOINTS + 1 }, () => new Object3D());
    expect(() => new Skeleton(bones, bones.map(() => new Mat4()))).toThrow(
      /Skeleton has 129 joints; at most 128 are supported/,
    );
    expect(() => new Skeleton([new Object3D()], [])).toThrow(
      /Skeleton boneInverses count \(0\) does not match bones count \(1\)/,
    );
  });

  it('packs bone.worldMatrix * boneInverse into jointMatrices', () => {
    const root = new Object3D();
    root.position.set(1, 0, 0);
    const jointA = new Object3D();
    jointA.name = 'jointA';
    jointA.position.set(0, 2, 0);
    root.add(jointA);
    const jointB = new Object3D();
    jointB.name = 'jointB';
    jointB.position.set(0, 0, 3);
    jointA.add(jointB);
    root.updateWorldMatrix();

    const inverseB = new Mat4().compose(new Vec3(0, 0, -3), new Vec3(0, 0, 0), new Vec3(1, 1, 1));
    const skeleton = new Skeleton([jointA, jointB], [new Mat4(), inverseB]);
    expect(skeleton.boneCount).toBe(2);
    skeleton.update();
    // jointA world = T(1,2,0); jointB world * inverse = T(1,2,3) * T(0,0,-3) = T(1,2,0)
    expect(skeleton.jointMatrices[12]).toBeCloseTo(1, 6);
    expect(skeleton.jointMatrices[13]).toBeCloseTo(2, 6);
    expect(skeleton.jointMatrices[14]).toBeCloseTo(0, 6);
    expect(skeleton.jointMatrices[16 + 12]).toBeCloseTo(1, 6);
    expect(skeleton.jointMatrices[16 + 13]).toBeCloseTo(2, 6);
    expect(skeleton.jointMatrices[16 + 14]).toBeCloseTo(0, 6);
    expect(skeleton.jointMatrices.length).toBe(MAX_SKIN_JOINTS * 16);
  });

  it('SkinnedMesh stores its skeleton and disables frustum culling by default', () => {
    const geometry = new Geometry(null, {
      vertices: new Float32Array(11 * 3),
      indices: new Uint16Array([0, 1, 2]),
      skinData: new Float32Array(8 * 3),
    });
    const mesh = new SkinnedMesh(geometry, new LambertMaterial(), new Skeleton([new Object3D()]));
    expect(mesh.frustumCulled).toBe(false);
    expect(mesh.castShadow).toBe(true);
    expect(mesh.skeleton.boneCount).toBe(1);
  });
});

describe('Geometry skin data', () => {
  it('validates skinData length and creates/destroys the skin vertex buffer', () => {
    expect(
      () =>
        new Geometry(null, {
          vertices: new Float32Array(11 * 2),
          indices: new Uint16Array([0, 1]),
          skinData: new Float32Array(8),
        }),
    ).toThrow(/Geometry skinData must have 8 floats per vertex \(16\), got 8/);

    const buffers: Array<{ descriptor: GPUBufferDescriptor; destroyed: boolean }> = [];
    const device = {
      createBuffer: (descriptor: GPUBufferDescriptor) => {
        const record = { descriptor, destroyed: false };
        buffers.push(record);
        const handle = {
          label: descriptor.label,
          getMappedRange: () => new ArrayBuffer(descriptor.size ?? 0),
          unmap: () => undefined,
          destroy: () => (record.destroyed = true),
        };
        return handle as unknown as GPUBuffer;
      },
    } as unknown as GPUDevice;
    const geometry = new Geometry(device, {
      vertices: new Float32Array(11 * 2),
      indices: new Uint16Array([0, 1, 0]),
      skinData: new Float32Array(8 * 2),
      label: 'skinned',
    });
    expect(geometry.skinData).toHaveLength(16);
    const skinBuffer = buffers.find((b) => b.descriptor.label === 'skinned:skin')!;
    expect(skinBuffer).toBeDefined();
    expect(skinBuffer.descriptor.usage! & GPUBufferUsage.VERTEX).toBe(GPUBufferUsage.VERTEX);
    expect(Geometry.skinLayout.arrayStride).toBe(32);
    expect(Geometry.skinLayout.attributes).toEqual([
      { shaderLocation: 4, offset: 0, format: 'float32x4' },
      { shaderLocation: 5, offset: 16, format: 'float32x4' },
    ]);
    expect(buffers.find((b) => b.descriptor.label === 'skinned:vertices')!.descriptor.size).toBe(11 * 2 * 4);
    geometry.destroy();
    expect(skinBuffer.destroyed).toBe(true);

    const plain = new Geometry(null, {
      vertices: new Float32Array(11),
      indices: new Uint16Array([0, 0, 0]),
    });
    expect(plain.skinData).toBeNull();
    expect(plain.skinBuffer).toBeNull();
  });

  it('builds skinData from JOINTS_0 / WEIGHTS_0 with normalization and errors', () => {
    const bin = new Uint8Array(96);
    const view = new DataView(bin.buffer);
    [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => view.setFloat32(i * 4, v, true));
    // joints: v0 [0,1,0,0], v1 [1,0,0,0], v2 [0,0,0,0] as UNSIGNED_BYTE VEC4
    [0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0].forEach((v, i) => view.setUint8(36 + i, v));
    // weights: v0 [0.25,0.75,0,0], v1 [2,0,0,0], v2 [0,0,0,0]
    [0.25, 0.75, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0].forEach((v, i) => view.setFloat32(48 + i * 4, v, true));
    const doc = {
      buffers: [{ byteLength: bin.byteLength }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36 },
        { buffer: 0, byteOffset: 36, byteLength: 12 },
        { buffer: 0, byteOffset: 48, byteLength: 48 },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
        { bufferView: 1, componentType: 5121, count: 3, type: 'VEC4' },
        { bufferView: 2, componentType: 5126, count: 3, type: 'VEC4' },
      ],
    } satisfies GLTFDocument;
    const data = buildGeometryData(
      { attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } },
      doc,
      [bin],
    );
    expect(data.skinData).toBeDefined();
    const skin = data.skinData!;
    expect(skin).toHaveLength(24);
    expect(Array.from(skin.subarray(0, 8))).toEqual([0, 1, 0, 0, 0.25, 0.75, 0, 0]);
    expect(Array.from(skin.subarray(8, 16))).toEqual([1, 0, 0, 0, 1, 0, 0, 0]);
    expect(Array.from(skin.subarray(16, 24))).toEqual([0, 0, 0, 0, 1, 0, 0, 0]);

    expect(() => buildGeometryData({ attributes: { POSITION: 0, JOINTS_0: 1 } }, doc, [bin])).toThrow(
      /skinned primitive must provide both JOINTS_0 and WEIGHTS_0/,
    );
    expect(() => buildGeometryData({ attributes: { POSITION: 0, WEIGHTS_0: 2 } }, doc, [bin])).toThrow(
      /skinned primitive must provide both JOINTS_0 and WEIGHTS_0/,
    );
    const wrongType = {
      ...doc,
      accessors: [doc.accessors[0]!, { ...doc.accessors[1]!, type: 'VEC3' }, doc.accessors[2]!],
    } satisfies GLTFDocument;
    expect(() => buildGeometryData({ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } }, wrongType, [bin])).toThrow(
      /JOINTS_0 attribute must be VEC4 \(3 vertices\)/,
    );
    const badJoints = new Uint8Array(bin);
    badJoints[36] = 200;
    expect(() => buildGeometryData({ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } }, doc, [badJoints])).toThrow(
      /JOINTS_0 value 200 at vertex 0 is out of range \(0\.\.127\)/,
    );

    const plain = buildGeometryData({ attributes: { POSITION: 0 } }, doc, [bin]);
    expect(plain.skinData).toBeUndefined();
    expect('skinData' in plain).toBe(false);
  });
});

describe('AnimationClip and AnimationMixer', () => {
  function makeTargets() {
    return { target: new Object3D() };
  }

  it('samples STEP, LINEAR and CUBICSPLINE tracks and clamps outside the range', () => {
    const { target } = makeTargets();
    const translation: AnimationTrack = {
      target,
      path: 'translation',
      interpolation: 'LINEAR',
      times: new Float32Array([0, 1, 2]),
      values: new Float32Array([0, 0, 0, 2, 0, 0, 2, 4, 0]),
    };
    const scale: AnimationTrack = {
      target,
      path: 'scale',
      interpolation: 'STEP',
      times: new Float32Array([0, 1]),
      values: new Float32Array([1, 1, 1, 3, 3, 3]),
    };
    const clip = new AnimationClip('basic', [translation, scale]);
    expect(clip.duration).toBe(2);
    expect(clip.tracks).toHaveLength(2);

    clip.evaluate(-1);
    expect(target.position.x).toBeCloseTo(0, 6);
    expect(target.scale.x).toBeCloseTo(1, 6);

    clip.evaluate(0.5);
    expect(target.position.x).toBeCloseTo(1, 6);
    expect(target.scale.x).toBeCloseTo(1, 6);

    clip.evaluate(1.5);
    expect(target.position.x).toBeCloseTo(2, 6);
    expect(target.position.y).toBeCloseTo(2, 6);
    expect(target.scale.x).toBeCloseTo(3, 6);

    clip.evaluate(5);
    expect(target.position.x).toBeCloseTo(2, 6);
    expect(target.position.y).toBeCloseTo(4, 6);
    expect(target.scale.x).toBeCloseTo(3, 6);
  });

  it('slerps rotation tracks and writes Euler angles matching the rotation', () => {
    const { target } = makeTargets();
    const s = Math.SQRT1_2;
    const rotation: AnimationTrack = {
      target,
      path: 'rotation',
      interpolation: 'LINEAR',
      times: new Float32Array([0, 1]),
      values: new Float32Array([0, 0, 0, 1, 0, 0, s, s]),
    };
    const clip = new AnimationClip('spin', [rotation]);
    clip.evaluate(0.5);
    expect(target.rotation.x).toBeCloseTo(0, 6);
    expect(target.rotation.y).toBeCloseTo(0, 6);
    expect(target.rotation.z).toBeCloseTo(Math.PI / 4, 6);
    clip.evaluate(0);
    expect(target.rotation.z).toBeCloseTo(0, 6);
    clip.evaluate(1);
    expect(target.rotation.z).toBeCloseTo(Math.PI / 2, 6);
  });

  it('evaluates CUBICSPLINE Hermite tangents and normalizes quaternion output', () => {
    const { target } = makeTargets();
    const translation: AnimationTrack = {
      target,
      path: 'translation',
      interpolation: 'CUBICSPLINE',
      times: new Float32Array([0, 1]),
      // key0: in(0,0,0) value(0,0,0) out(2,0,0); key1: in(-2,0,0) value(4,0,0) out(0,0,0)
      values: new Float32Array([
        0, 0, 0, 0, 0, 0, 2, 0, 0,
        -2, 0, 0, 4, 0, 0, 0, 0, 0,
      ]),
    };
    const scale: AnimationTrack = {
      target,
      path: 'scale',
      interpolation: 'CUBICSPLINE',
      times: new Float32Array([0, 2]),
      values: new Float32Array([
        0, 0, 0, 1, 1, 1, 0, 0, 0,
        0, 0, 0, 2, 2, 2, 0, 0, 0,
      ]),
    };
    const rotation: AnimationTrack = {
      target,
      path: 'rotation',
      interpolation: 'CUBICSPLINE',
      times: new Float32Array([0, 1]),
      values: new Float32Array([
        0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0.0001, 0, 0, 1, 0, 0,
      ]),
    };
    const clip = new AnimationClip('cubic', [translation, scale, rotation]);
    clip.evaluate(0.5);
    // Hermite at s=0.5 with p0=0, p1=4, m0=2, m1=-2, dt=1: 0.5*0 + 0.25*0.5*2 + 0.5*4 + (-0.125)*(-2) = 2 + 0.25 + 0.25... compute: h00=0.5, h10=0.125, h01=0.5, h11=-0.125
    const expectedX = 0.5 * 0 + 0.125 * 2 + 0.5 * 4 + -0.125 * -2;
    expect(target.position.x).toBeCloseTo(expectedX, 5);
    // zero tangents => smoothstep: 1 + (2-1) * (3*0.25^2 - 2*0.25^3)
    const s = 0.25;
    expect(target.scale.x).toBeCloseTo(1 + (3 * s * s - 2 * s * s * s), 5);
    expect(target.rotation.z).toBeCloseTo(0, 3);
    // Clamping outside the range uses the value (not tangent) component.
    clip.evaluate(-1);
    expect(target.position.x).toBeCloseTo(0, 6);
    expect(target.scale.x).toBeCloseTo(1, 6);
    clip.evaluate(9);
    expect(target.position.x).toBeCloseTo(4, 6);
    expect(target.scale.x).toBeCloseTo(2, 6);
    const length = Math.hypot(
      Math.cos(target.rotation.z),
      Math.sin(target.rotation.z),
    );
    expect(length).toBeCloseTo(1, 6);
  });

  it('validates tracks and interpolation', () => {
    const target = new Object3D();
    expect(
      () =>
        new AnimationClip('bad', [
          { target, path: 'translation', interpolation: 'LINEAR', times: new Float32Array([]), values: new Float32Array([]) },
        ]),
    ).toThrow(/has no keyframes/);
    expect(
      () =>
        new AnimationClip('bad', [
          {
            target,
            path: 'translation',
            interpolation: 'LINEAR',
            times: new Float32Array([0, 0]),
            values: new Float32Array([0, 0, 0, 1, 1, 1]),
          },
        ]),
    ).toThrow(/keyframe times must be strictly increasing/);
    expect(
      () =>
        new AnimationClip('bad', [
          {
            target,
            path: 'translation',
            interpolation: 'LINEAR',
            times: new Float32Array([0, 1]),
            values: new Float32Array([0, 0, 0]),
          },
        ]),
    ).toThrow(/values length 3 does not match 2 keys \(expected 6\)/);
    expect(
      () =>
        new AnimationClip('bad', [
          {
            target,
            path: 'rotation',
            interpolation: 'CUBICSPLINE',
            times: new Float32Array([0]),
            values: new Float32Array(12),
          },
        ]),
    ).not.toThrow();
    expect(
      () =>
        new AnimationClip('bad', [
          {
            target,
            path: 'weights' as unknown as 'translation',
            interpolation: 'LINEAR',
            times: new Float32Array([0]),
            values: new Float32Array(3),
          },
        ]),
    ).toThrow(/unsupported track path "weights"/);
    expect(
      () =>
        new AnimationClip('bad', [
          {
            target,
            path: 'scale',
            interpolation: 'BEZIER' as unknown as 'LINEAR',
            times: new Float32Array([0]),
            values: new Float32Array(3),
          },
        ]),
    ).toThrow(/unsupported interpolation "BEZIER"/);
  });

  it('AnimationMixer maps time by loop mode, speed and negative time', () => {
    const target = new Object3D();
    const clip = new AnimationClip('slide', [
      {
        target,
        path: 'translation',
        interpolation: 'LINEAR',
        times: new Float32Array([0, 1]),
        values: new Float32Array([0, 0, 0, 10, 0, 0]),
      },
    ]);
    const once = new AnimationMixer(clip, { loop: 'once' });
    expect(once.duration).toBe(1);
    expect(once.clipTime).toBe(0);
    once.setTime(-2);
    expect(once.clipTime).toBe(0);
    expect(target.position.x).toBe(0);
    once.setTime(3);
    expect(once.clipTime).toBe(1);
    expect(target.position.x).toBe(10);

    const repeat = new AnimationMixer(clip, { loop: 'repeat', speed: 2 });
    repeat.update(0.25);
    expect(repeat.time).toBeCloseTo(0.5, 6);
    expect(repeat.clipTime).toBeCloseTo(0.5, 6);
    expect(target.position.x).toBeCloseTo(5, 5);
    repeat.update(0.5);
    expect(repeat.time).toBeCloseTo(1.5, 6);
    expect(repeat.clipTime).toBeCloseTo(0.5, 6);
    const negative = new AnimationMixer(clip, { loop: 'repeat', time: -0.25 });
    expect(negative.clipTime).toBeCloseTo(0.75, 6);

    const pingpong = new AnimationMixer(clip, { loop: 'pingpong' });
    for (const [time, expected] of [
      [0, 0],
      [0.5, 0.5],
      [1, 1],
      [1.5, 0.5],
      [2, 0],
      [2.5, 0.5],
      [-0.25, 0.25],
    ] as const) {
      pingpong.time = time;
      expect(pingpong.clipTime).toBeCloseTo(expected, 6);
    }
    expect(new AnimationMixer(new AnimationClip('empty', [])).clipTime).toBe(0);
    expect(
      () => new AnimationMixer(clip, { loop: 'bounce' as unknown as 'once' }),
    ).toThrow(/AnimationMixer loop must be "once", "repeat" or "pingpong"/);
  });
});

function padTo4(bytes: Uint8Array, pad = 0): Uint8Array {
  const length = Math.ceil(bytes.byteLength / 4) * 4;
  const out = new Uint8Array(length).fill(pad);
  out.set(bytes);
  return out;
}

function buildGLB(json: unknown, bin: Uint8Array): Uint8Array {
  const jsonBytes = padTo4(new TextEncoder().encode(JSON.stringify(json)), 0x20);
  const binBytes = padTo4(bin, 0);
  const total = 12 + 8 + jsonBytes.byteLength + 8 + binBytes.byteLength;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.byteLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  const offset = 20 + jsonBytes.byteLength;
  view.setUint32(offset, binBytes.byteLength, true);
  view.setUint32(offset + 4, 0x004e4942, true);
  out.set(binBytes, offset + 8);
  return out;
}

interface SkinnedDocJson {
  asset: { version: string };
  scene: number;
  scenes: Array<{ name: string; nodes: number[] }>;
  nodes: Array<{ name?: string; children?: number[]; translation?: number[]; mesh?: number; skin?: number }>;
  meshes: Array<{ name?: string; primitives: Array<{ attributes: Record<string, number> }> }>;
  skins: Array<{ name?: string; joints: number[]; inverseBindMatrices?: number }>;
  animations: Array<{
    name?: string;
    channels: Array<{ sampler: number; target: { node?: number; path?: string } }>;
    samplers: Array<{ input: number; output: number; interpolation?: string }>;
  }>;
  accessors: Array<{ bufferView?: number; componentType: number; count: number; type: string }>;
  bufferViews: Array<{ buffer: number; byteOffset: number; byteLength: number }>;
  buffers: Array<{ byteLength: number }>;
}

function buildSkinnedDoc() {
  const bin = new Uint8Array(360);
  const view = new DataView(bin.buffer);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => view.setFloat32(i * 4, v, true));
  [0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0].forEach((v, i) => view.setUint8(36 + i, v));
  [0.25, 0.75, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0].forEach((v, i) => view.setFloat32(48 + i * 4, v, true));
  // inverse bind matrices: T(0,-1,0), T(0,-2,0)
  const ibm = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -2, 0, 1];
  ibm.forEach((v, i) => view.setFloat32(96 + i * 4, v, true));
  [0, 1].forEach((v, i) => view.setFloat32(224 + i * 4, v, true));
  [0, 0, 0, 0, 2, 0].forEach((v, i) => view.setFloat32(232 + i * 4, v, true));
  [0, 0, 0, 1, 0, 0, Math.SQRT1_2, Math.SQRT1_2].forEach((v, i) => view.setFloat32(256 + i * 4, v, true));
  const s = Math.SQRT1_2;
  const scaleKeys = [
    0, 0, 0, 1, 1, 1, 0, 0, 0,
    0, 0, 0, 2, 2, 2, 0, 0, 0,
  ];
  scaleKeys.forEach((v, i) => view.setFloat32(288 + i * 4, v, true));

  const json: SkinnedDocJson = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ name: 'Rig', nodes: [0, 3] }],
    nodes: [
      { name: 'root', children: [1, 2] },
      { name: 'jointA', translation: [0, 1, 0] },
      { name: 'jointB', translation: [0, 2, 0] },
      { name: 'skinned', mesh: 0, skin: 0 },
    ],
    meshes: [{ name: 'tri', primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 } }] }],
    skins: [{ name: 'rig', joints: [1, 2], inverseBindMatrices: 3 }],
    animations: [
      {
        name: 'move',
        channels: [
          { sampler: 0, target: { node: 1, path: 'translation' } },
          { sampler: 1, target: { node: 1, path: 'rotation' } },
          { sampler: 2, target: { node: 2, path: 'scale' } },
          { sampler: 3, target: { node: 0, path: 'weights' } },
          { sampler: 0, target: { node: 99, path: 'translation' } },
        ],
        samplers: [
          { input: 4, output: 5, interpolation: 'LINEAR' },
          { input: 4, output: 6, interpolation: 'LINEAR' },
          { input: 4, output: 7, interpolation: 'CUBICSPLINE' },
          { input: 4, output: 5 },
        ],
      },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5121, count: 3, type: 'VEC4' },
      { bufferView: 2, componentType: 5126, count: 3, type: 'VEC4' },
      { bufferView: 3, componentType: 5126, count: 2, type: 'MAT4' },
      { bufferView: 4, componentType: 5126, count: 2, type: 'SCALAR' },
      { bufferView: 5, componentType: 5126, count: 2, type: 'VEC3' },
      { bufferView: 6, componentType: 5126, count: 2, type: 'VEC4' },
      { bufferView: 7, componentType: 5126, count: 6, type: 'VEC3' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 12 },
      { buffer: 0, byteOffset: 48, byteLength: 48 },
      { buffer: 0, byteOffset: 96, byteLength: 128 },
      { buffer: 0, byteOffset: 224, byteLength: 8 },
      { buffer: 0, byteOffset: 232, byteLength: 24 },
      { buffer: 0, byteOffset: 256, byteLength: 32 },
      { buffer: 0, byteOffset: 288, byteLength: 72 },
    ],
    buffers: [{ byteLength: bin.byteLength }],
  };
  void s;
  return { doc: json, bin };
}

describe('loadGLTF skinning and animations', () => {
  it('builds a SkinnedMesh, Skeleton with inverse bind matrices and animation tracks', async () => {
    const { doc, bin } = buildSkinnedDoc();
    const asset = await loadGLTF(null, buildGLB(doc, bin));
    expect(asset.meshes).toHaveLength(1);
    const mesh = asset.meshes[0]!;
    expect(mesh).toBeInstanceOf(SkinnedMesh);
    const skinned = mesh as SkinnedMesh;
    expect(skinned.frustumCulled).toBe(false);
    expect(skinned.geometry.skinData).toHaveLength(24);
    expect(Array.from(skinned.geometry.skinData!.subarray(0, 8))).toEqual([0, 1, 0, 0, 0.25, 0.75, 0, 0]);
    expect(Array.from(skinned.geometry.skinData!.subarray(8, 16))).toEqual([1, 0, 0, 0, 1, 0, 0, 0]);
    expect(Array.from(skinned.geometry.skinData!.subarray(16, 24))).toEqual([0, 0, 0, 0, 1, 0, 0, 0]);

    const root = asset.roots[0]!;
    expect(root.name).toBe('root');
    expect(asset.roots).toHaveLength(2);
    const jointA = root.children[0]!;
    const jointB = root.children[1]!;
    expect(jointA.name).toBe('jointA');
    expect(jointB.name).toBe('jointB');
    expect(skinned.parent).toBe(asset.roots[1]);

    const skeleton = skinned.skeleton;
    expect(skeleton.bones).toEqual([jointA, jointB]);
    expect(skeleton.boneInverses).toHaveLength(2);
    expect(skeleton.boneInverses[0]!.elements[13]).toBeCloseTo(-1, 6);
    expect(skeleton.boneInverses[1]!.elements[13]).toBeCloseTo(-2, 6);

    expect(asset.animations).toHaveLength(1);
    const clip = asset.animations[0]!;
    expect(clip.name).toBe('move');
    expect(clip.duration).toBe(1);
    expect(clip.tracks).toHaveLength(3);
    expect(clip.tracks.map((t) => [t.path, t.interpolation])).toEqual([
      ['translation', 'LINEAR'],
      ['rotation', 'LINEAR'],
      ['scale', 'CUBICSPLINE'],
    ]);
    expect(clip.tracks[0]!.target).toBe(jointA);
    expect(clip.tracks[2]!.target).toBe(jointB);

    clip.evaluate(0.5);
    expect(jointA.position.x).toBeCloseTo(0, 6);
    expect(jointA.position.y).toBeCloseTo(1, 6);
    expect(jointA.rotation.z).toBeCloseTo(Math.PI / 4, 6);
    expect(jointB.scale.x).toBeCloseTo(1.5, 5);
    expect(jointB.scale.y).toBeCloseTo(1.5, 5);
    clip.evaluate(2);
    expect(jointA.position.y).toBeCloseTo(2, 6);
    expect(jointA.rotation.z).toBeCloseTo(Math.PI / 2, 6);
    expect(jointB.scale.x).toBeCloseTo(2, 6);
    clip.evaluate(-1);
    expect(jointA.position.y).toBeCloseTo(0, 6);
    expect(jointA.rotation.z).toBeCloseTo(0, 6);
    expect(jointB.scale.x).toBeCloseTo(1, 6);

    // Manual skeleton update after pose: joint matrices include the skinning transform.
    root.updateWorldMatrix();
    skeleton.update();
    // jointA world = root(I) * T(0,0,0) * T(0,0,0) (pose at -1 sets translation 0) * IBM T(0,-1,0)
    expect(skeleton.jointMatrices[13]).toBeCloseTo(-1, 5);
    root.updateWorldMatrix();

    asset.destroy();
  });

  async function expectLoadError(mutate: (doc: SkinnedDocJson) => void, pattern: RegExp): Promise<void> {
    const { doc, bin } = buildSkinnedDoc();
    mutate(doc);
    const error = await loadGLTF(null, buildGLB(doc, bin)).then(
      () => null,
      (e: Error) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error!.message).toMatch(pattern);
  }

  it('reports skinning and animation validation errors', async () => {
    await expectLoadError(
      (doc) => {
        delete doc.meshes[0]!.primitives[0]!.attributes.JOINTS_0;
        delete doc.meshes[0]!.primitives[0]!.attributes.WEIGHTS_0;
      },
      /node 3 has skin 0 but mesh 0 primitive 0 has no JOINTS_0\/WEIGHTS_0 attributes/,
    );
    await expectLoadError(
      (doc) => {
        delete doc.nodes[3]!.skin;
      },
      /mesh 0 primitive 0 has skinning attributes but node 3 has no skin/,
    );
    await expectLoadError(
      (doc) => {
        doc.skins[0]!.joints = [1];
      },
      /skin 0 inverseBindMatrices count \(32\) does not match 1 joints × 16/,
    );
    await expectLoadError(
      (doc) => {
        doc.skins[0]!.joints = [9];
      },
      /skin 0 references joint node 9 outside the instantiated scene/,
    );
  });

  it('rejects out-of-range joint references, missing skins and malformed channels', async () => {
    await expectLoadError((doc) => {
      // Drop jointB from the skin and IBM accessor; vertex 0 still references joint index 1.
      doc.skins[0]!.joints = [1];
      doc.accessors[3]!.count = 1;
    }, /mesh 0 primitive 0 references joint index 1 but skin 0 only has 1 joints/);
    await expectLoadError((doc) => {
      doc.nodes[3]!.skin = 5;
    }, /glTF skin 5 is missing/);
    await expectLoadError((doc) => {
      doc.animations[0]!.channels[0]!.sampler = 9;
    }, /animation "move" channel 0 references missing sampler 9/);
    await expectLoadError((doc) => {
      doc.animations[0]!.samplers[0]!.interpolation = 'BEZIER';
    }, /animation "move" uses unsupported interpolation "BEZIER"/);
    await expectLoadError((doc) => {
      doc.animations[0]!.samplers[0]!.output = 6; // VEC4 used for translation
    }, /output accessor 6 must be VEC3 for translation, got VEC4/);
    await expectLoadError((doc) => {
      doc.animations[0]!.samplers[0]!.output = 4; // SCALAR output for translation
    }, /output accessor 4 must be VEC3 for translation, got SCALAR/);
    await expectLoadError((doc) => {
      doc.animations[0]!.samplers[1]!.output = 5; // VEC3 output for rotation
    }, /output accessor 5 must be VEC4 for rotation, got VEC3/);
    await expectLoadError((doc) => {
      doc.animations[0]!.samplers[2]!.output = 5; // CUBICSPLINE scale with LINEAR-sized output
    }, /channel 2 output length 6 does not match 2 keys of VEC3 \(CUBICSPLINE\)/);
    await expectLoadError((doc) => {
      doc.animations[0]!.channels[0]!.sampler = 0;
      doc.animations[0]!.samplers[0]!.input = 5; // VEC3 used as time input
    }, /input accessor 5 must be SCALAR, got VEC3/);
  });
});

interface RenderDraw {
  pipeline: GPURenderPipelineDescriptor | null;
  vertexBuffers: Map<number, GPUBuffer>;
}

interface RenderPass {
  draws: RenderDraw[];
  bindGroups: Map<number, GPUBindGroupDescriptor>;
}

function createFakeRenderDevice() {
  const pipelines: GPURenderPipelineDescriptor[] = [];
  const shaderModules: Array<{ descriptor: { label?: string; code?: string } }> = [];
  const passes: RenderPass[] = [];
  const uploads: Array<{ label: string | undefined; data: Float32Array }> = [];
  const pipelineRecords = new Map<GPURenderPipeline, GPURenderPipelineDescriptor>();
  const bufferRecords = new Map<GPUBuffer, { descriptor: GPUBufferDescriptor }>();

  const device = {
    queue: {
      writeBuffer: (buffer: GPUBuffer, _offset: number, data: ArrayBufferView) => {
        const record = bufferRecords.get(buffer);
        if (record?.descriptor.label === 'wgsl-engine:skin:uniforms') {
          uploads.push({
            label: record.descriptor.label,
            data: new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)),
          });
        }
      },
      writeTexture: () => undefined,
      submit: () => undefined,
    },
    createBindGroupLayout: (descriptor: unknown) => ({ descriptor }),
    createPipelineLayout: (descriptor: { label?: string }) => ({ descriptor }),
    createSampler: (descriptor: unknown) => ({ descriptor }),
    createBuffer: (descriptor: GPUBufferDescriptor) => {
      const record = { descriptor };
      const handle = {
        label: descriptor.label,
        getMappedRange: () => new ArrayBuffer(descriptor.size ?? 0),
        unmap: () => undefined,
        destroy: () => undefined,
      };
      bufferRecords.set(handle as unknown as GPUBuffer, record);
      return handle as unknown as GPUBuffer;
    },
    createBindGroup: (descriptor: GPUBindGroupDescriptor) => ({ descriptor }),
    createShaderModule: (descriptor: { label?: string; code?: string }) => {
      const module = { descriptor };
      shaderModules.push(module);
      return module;
    },
    createTexture: (descriptor: GPUTextureDescriptor) => ({
      descriptor,
      createView: () => ({}) as GPUTextureView,
      destroy: () => undefined,
    }),
    pushErrorScope: () => undefined,
    popErrorScope: () => Promise.resolve(null),
    createRenderPipeline: (descriptor: GPURenderPipelineDescriptor) => {
      pipelines.push(descriptor);
      const pipeline = { label: descriptor.label } as unknown as GPURenderPipeline;
      pipelineRecords.set(pipeline, descriptor);
      return pipeline;
    },
    createCommandEncoder: () => ({
      beginRenderPass: () => {
        const record: RenderPass = { draws: [], bindGroups: new Map() };
        passes.push(record);
        let currentPipeline: GPURenderPipelineDescriptor | null = null;
        const currentVertexBuffers = new Map<number, GPUBuffer>();
        return {
          setBindGroup: (slot: number, group: { descriptor: GPUBindGroupDescriptor }) => {
            record.bindGroups.set(slot, group.descriptor);
          },
          setPipeline: (pipeline: GPURenderPipeline) => {
            currentPipeline = pipelineRecords.get(pipeline) ?? null;
          },
          setVertexBuffer: (slot: number, buffer: GPUBuffer) => {
            currentVertexBuffers.set(slot, buffer);
          },
          setIndexBuffer: () => undefined,
          drawIndexed: () => {
            record.draws.push({ pipeline: currentPipeline, vertexBuffers: new Map(currentVertexBuffers) });
          },
          end: () => undefined,
        };
      },
      finish: () => ({}) as GPUCommandBuffer,
    }),
  };

  return {
    device: device as unknown as GPUDevice,
    pipelines,
    shaderModules,
    passes,
    uploads,
    lastPass: () => passes[passes.length - 1]!,
  };
}

function createFakeEngine(device: GPUDevice): Engine {
  return {
    device,
    format: 'bgra8unorm',
    canvas: { width: 320, height: 240 },
    getCurrentTextureView: () => ({ id: 'canvas-view' }) as unknown as GPUTextureView,
    getClearColor: () => ({ r: 0, g: 0, b: 0, a: 1 }),
  } as unknown as Engine;
}

describe('WebGPU skinned rendering', () => {
  it('draws skinned meshes with the skinned pipeline, skin bind group and shadow variant', () => {
    const gpu = createFakeRenderDevice();
    const renderer = new Renderer(createFakeEngine(gpu.device));
    const scene = new Scene();
    scene.add(new AmbientLight());
    const light = new DirectionalLight();
    light.castShadow = true;
    scene.add(light);

    const root = new Object3D();
    root.position.set(1, 0, 0);
    const boneA = new Object3D();
    boneA.position.set(0, 2, 0);
    root.add(boneA);
    const boneB = new Object3D();
    boneB.position.set(0, 0, 3);
    boneA.add(boneB);
    scene.add(root);

    const geometry = new Geometry(gpu.device, {
      vertices: new Float32Array(11 * 3),
      indices: new Uint16Array([0, 1, 2]),
      skinData: new Float32Array(8 * 3),
      label: 'skinned',
    });
    const skeleton = new Skeleton([boneA, boneB], [new Mat4(), new Mat4()]);
    const mesh = new SkinnedMesh(geometry, new LambertMaterial(), skeleton);
    scene.add(mesh);

    renderer.render(scene, new PerspectiveCamera());

    // Shadow pass uses the skinned shadow pipeline with the skin vertex buffer.
    expect(gpu.passes).toHaveLength(2);
    const shadowPass = gpu.passes[0]!;
    const shadowDraw = shadowPass.draws[0]!;
    expect(shadowDraw.pipeline!.label).toBe('wgsl-engine:shadow-skinned');
    expect(shadowDraw.pipeline!.vertex!.buffers).toEqual([Geometry.vertexLayout, Geometry.skinLayout]);
    expect(shadowDraw.vertexBuffers.get(1)).toBe(geometry.skinBuffer);
    expect(shadowPass.bindGroups.get(1)).toBeDefined();

    // Main pass binds the skinned pipeline layout (frame, material, object, skin).
    const mainPass = gpu.lastPass();
    expect(mainPass.draws).toHaveLength(1);
    const draw = mainPass.draws[0]!;
    expect(draw.pipeline!.label).toBe('wgsl-engine:lambert:skinned');
    expect(draw.pipeline!.vertex!.buffers).toEqual([Geometry.vertexLayout, Geometry.skinLayout]);
    expect(draw.vertexBuffers.get(0)).toBe(geometry.vertexBuffer);
    expect(draw.vertexBuffers.get(1)).toBe(geometry.skinBuffer);
    expect(mainPass.bindGroups.get(3)).toBe(shadowPass.bindGroups.get(1));
    const layout = draw.pipeline!.layout as unknown as { descriptor: { label?: string; bindGroupLayouts: unknown[] } };
    expect(layout.descriptor.label).toBe('wgsl-engine:skinned-pipeline-layout');
    expect(layout.descriptor.bindGroupLayouts).toHaveLength(4);

    // Shader modules: skinned vertex stage declares the skin uniform (group 3) and skin inputs.
    const skinnedModule = gpu.shaderModules.find((m) => m.descriptor.label === 'wgsl-engine:lambert:skinned')!;
    expect(skinnedModule.descriptor.code).toContain('@group(3) @binding(0)');
    expect(skinnedModule.descriptor.code).toContain('@location(4) joints: vec4<f32>');
    expect(skinnedModule.descriptor.code).toContain('@location(5) weights: vec4<f32>');
    const shadowModule = gpu.shaderModules.find((m) => m.descriptor.label === 'wgsl-engine:shadow-skinned')!;
    expect(shadowModule.descriptor.code).toContain('@group(1) @binding(0)');
    expect(shadowModule.descriptor.code).toContain('jointMatrices');

    // Skeleton joint matrices uploaded once per frame: boneWorld * identity.
    expect(gpu.uploads).toHaveLength(1);
    const uploaded = gpu.uploads[0]!.data;
    expect(uploaded).toHaveLength(32);
    expect(uploaded[12]).toBeCloseTo(1, 6);
    expect(uploaded[13]).toBeCloseTo(2, 6);
    expect(uploaded[14]).toBeCloseTo(0, 6);
    expect(uploaded[16 + 12]).toBeCloseTo(1, 6);
    expect(uploaded[16 + 13]).toBeCloseTo(2, 6);
    expect(uploaded[16 + 14]).toBeCloseTo(3, 6);

    // Second frame reuses the pipeline and still uploads one skin buffer per frame.
    renderer.render(scene, new PerspectiveCamera());
    expect(gpu.pipelines.filter((p) => p.label === 'wgsl-engine:lambert:skinned')).toHaveLength(1);
    expect(gpu.pipelines.filter((p) => p.label === 'wgsl-engine:shadow-skinned')).toHaveLength(1);
    expect(gpu.uploads).toHaveLength(2);
    renderer.destroy();
  });
});

interface GLRecord {
  name: string;
  args: unknown[];
}

function createFakeGL() {
  const calls: GLRecord[] = [];
  const constants = new Map<string, number>();
  let nextConstant = 0x1000;
  const constantOf = (name: string): number => {
    if (!constants.has(name)) constants.set(name, nextConstant++);
    return constants.get(name)!;
  };
  const specials: Record<string, (...args: any[]) => unknown> = {
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getShaderInfoLog: () => '',
    getProgramInfoLog: () => '',
    getExtension: () => null,
    getParameter: () => 0,
    isContextLost: () => false,
    getUniformLocation: (_program: unknown, name: string) => ({ name }),
    checkFramebufferStatus: () => constantOf('FRAMEBUFFER_COMPLETE'),
  };
  const base: Record<string, unknown> = { drawingBufferWidth: 320, drawingBufferHeight: 240 };
  const gl = new Proxy(base, {
    get(target, prop) {
      if (typeof prop !== 'string') return undefined;
      if (prop in target) return target[prop];
      if (prop in specials) {
        return (...args: unknown[]) => {
          const result = specials[prop](...args);
          calls.push({ name: prop, args });
          return result;
        };
      }
      if (/^[A-Z][A-Z0-9_]*$/.test(prop)) return constantOf(prop);
      return (...args: unknown[]) => {
        const result = prop.startsWith('create') ? { kind: prop } : undefined;
        calls.push({ name: prop, args });
        return result;
      };
    },
  }) as unknown as WebGL2RenderingContext;
  return { gl, calls };
}

describe('WebGL skinned rendering', () => {
  it('generates skinned GLSL for materials and shadows', () => {
    const material = createWebGLMaterialShader('lambert', false, true);
    expect(material.vertex).toContain('layout(location = 4) in vec4 aJoints');
    expect(material.vertex).toContain('layout(location = 5) in vec4 aWeights');
    expect(material.vertex).toContain('uniform mat4 uJointMatrices[128]');
    expect(material.vertex).toContain('skinMatrix * vec4(aPosition, 1.0)');
    expect(material.vertex).not.toContain('uModel');
    const shadow = createWebGLShadowShader(false, true);
    expect(shadow.vertex).toContain('uniform mat4 uJointMatrices[128]');
    expect(shadow.vertex).toContain('uShadowViewProjection * skinMatrix');
    // Skinned takes precedence over instanced when both flags are set.
    expect(createWebGLMaterialShader('lambert', true, true).vertex).toContain('aJoints');
    expect(createWebGLShadowShader(true, true).vertex).toContain('aJoints');
  });

  it('uploads joint matrices, binds skin attributes and updates the skeleton', () => {
    const { gl, calls } = createFakeGL();
    const canvas = {
      width: 320,
      height: 240,
      clientWidth: 320,
      clientHeight: 240,
      getContext: (type: string) => (type === 'webgl2' ? gl : null),
    } as unknown as HTMLCanvasElement;
    const renderer = new WebGLRenderer(canvas);
    const scene = new Scene();
    scene.add(new AmbientLight());
    const light = new DirectionalLight();
    light.castShadow = true;
    scene.add(light);

    const root = new Object3D();
    root.position.set(1, 0, 0);
    const boneA = new Object3D();
    boneA.position.set(0, 2, 0);
    root.add(boneA);
    const boneB = new Object3D();
    boneB.position.set(0, 0, 3);
    boneA.add(boneB);
    scene.add(root);

    const geometry = new Geometry(null, {
      vertices: new Float32Array(11 * 3),
      indices: new Uint16Array([0, 1, 2]),
      skinData: new Float32Array(8 * 3),
    });
    const skeleton = new Skeleton([boneA, boneB], [new Mat4(), new Mat4()]);
    scene.add(new SkinnedMesh(geometry, new LambertMaterial(), skeleton));

    renderer.render(scene, new PerspectiveCamera());

    const shaderSources = calls.filter((c) => c.name === 'shaderSource').map((c) => String(c.args[1]));
    expect(shaderSources.some((s) => s.includes('uniform mat4 uJointMatrices[128]') && s.includes('aJoints'))).toBe(true);
    expect(shaderSources.some((s) => s.includes('uShadowViewProjection * skinMatrix'))).toBe(true);

    // Skin attributes bound: location 4 / 5, stride 32, float x4.
    const attribPointers = calls.filter((c) => c.name === 'vertexAttribPointer');
    expect(
      attribPointers.some((c) => c.args[0] === 4 && c.args[1] === 4 && c.args[4] === 32 && c.args[5] === 0),
    ).toBe(true);
    expect(
      attribPointers.some((c) => c.args[0] === 5 && c.args[1] === 4 && c.args[4] === 32 && c.args[5] === 16),
    ).toBe(true);

    // Joint matrices uploaded (length 2048) for main and shadow passes.
    const uploads = calls.filter(
      (c) =>
        c.name === 'uniformMatrix4fv' &&
        (c.args[0] as { name?: string } | undefined)?.name === 'uJointMatrices[0]',
    );
    expect(uploads.length).toBeGreaterThanOrEqual(2);
    const matrix = uploads[0]!.args[2] as Float32Array;
    expect(matrix).toHaveLength(MAX_SKIN_JOINTS * 16);
    expect(matrix[12]).toBeCloseTo(1, 6);
    expect(matrix[13]).toBeCloseTo(2, 6);
    expect(matrix[14]).toBeCloseTo(0, 6);
    expect(matrix[16 + 12]).toBeCloseTo(1, 6);
    expect(matrix[16 + 13]).toBeCloseTo(2, 6);
    expect(matrix[16 + 14]).toBeCloseTo(3, 6);
    // Skinned draws never upload uModel.
    expect(
      calls.some((c) => c.name === 'uniformMatrix4fv' && (c.args[0] as { name?: string } | undefined)?.name === 'uModel'),
    ).toBe(false);
    expect(calls.filter((c) => c.name === 'drawElements').length).toBeGreaterThanOrEqual(2);

    expect(skeleton.jointMatrices[12]).toBeCloseTo(1, 6);
    expect(skeleton.jointMatrices[13]).toBeCloseTo(2, 6);
    renderer.destroy();
  });
});
