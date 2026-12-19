// WGSL shaders of the GPU-driven Nanite pipeline (threejs-nanites gpu/culling.ts,
// gpu/draw.ts). Compute passes: reset, instance cull + work-item emit,
// dispatch clamp, cluster cut + list append, draw clamp. Render passes: vertex
// pulling for bark / leaf cards from the indirect lists, depth-only shadow
// variants.
import { FRAME_UNIFORM_LAYOUT } from '../../shader/uniformLayout';
import {
  NANITE_ARGS_BARK,
  NANITE_ARGS_LEAF,
  NANITE_GPU_MAX_TRIS,
  NANITE_GPU_WORKGROUP,
  NANITE_ITEM_COUNT,
  NANITE_LIST_CAP,
  NANITE_MAX_DISPATCH_DIM,
  NANITE_MAX_ITEMS,
  NANITE_MAX_TYPES,
  NANITE_SHADOW_TAU_MUL,
  NANITE_STATS_BASE,
  NANITE_CHUNK_SHIFT,
  NANITE_MAX_CHUNKS,
} from './constants';

const U = (n: number): string => `${n >>> 0}u`;
const MAX_TRIS_VERTS = NANITE_GPU_MAX_TRIS * 3;

const VIEW_UNIFORM_WGSL = /* wgsl */ `
struct ViewUniforms {
  // xyz = camera position, w = projection scale (viewport height / (2 tan(fov / 2)))
  camPos: vec4<f32>,
  // x = error threshold (pixels), y = max distance, zw = unused
  params: vec4<f32>,
  // six inward frustum planes (xyz = normal, w = distance)
  planes: array<vec4<f32>, 6>,
  // per type: (firstCluster, clusterCount, radius, height)
  types: array<vec4<f32>, ${NANITE_MAX_TYPES}>,
  // CPU-visible chunks, two (start, size) pairs per vec4
  chunks: array<vec4<f32>, ${NANITE_MAX_CHUNKS / 2}>,
};

@group(0) @binding(0) var<uniform> view: ViewUniforms;
`;

const SPHERE_VISIBLE_WGSL = /* wgsl */ `
fn sphereVisible(center: vec3<f32>, radius: f32) -> bool {
  for (var p = 0u; p < 6u; p = p + 1u) {
    let plane = view.planes[p];
    if (dot(plane.xyz, center) + plane.w < -radius) {
      return false;
    }
  }
  return true;
}
`;

/** Reset per-view counters and initial draw arguments (bark / leaf vertex counts = MAX_TRIS * 3). */
export const NANITE_RESET_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read_write> dispatch: array<atomic<u32>>;
@group(0) @binding(1) var<storage, read_write> ctr: array<atomic<u32>>;

@compute @workgroup_size(1)
fn cs_reset() {
  atomicStore(&dispatch[0], 0u);
  atomicStore(&ctr[${U(NANITE_ARGS_BARK)}], ${U(MAX_TRIS_VERTS)});
  atomicStore(&ctr[${U(NANITE_ARGS_BARK + 1)}], 0u);
  atomicStore(&ctr[${U(NANITE_ARGS_BARK + 2)}], 0u);
  atomicStore(&ctr[${U(NANITE_ARGS_BARK + 3)}], 0u);
  atomicStore(&ctr[${U(NANITE_ARGS_BARK + 4)}], 0u);
  atomicStore(&ctr[${U(NANITE_ARGS_LEAF)}], ${U(MAX_TRIS_VERTS)});
  atomicStore(&ctr[${U(NANITE_ARGS_LEAF + 1)}], 0u);
  atomicStore(&ctr[${U(NANITE_ARGS_LEAF + 2)}], 0u);
  atomicStore(&ctr[${U(NANITE_ARGS_LEAF + 3)}], 0u);
  atomicStore(&ctr[${U(NANITE_ARGS_LEAF + 4)}], 0u);
  for (var i = ${U(NANITE_STATS_BASE)}; i <= ${U(NANITE_ITEM_COUNT)}; i = i + 1u) {
    atomicStore(&ctr[i], 0u);
  }
}
`;

/** Instance pass: per visible chunk instance, binary-search the visible cluster prefix and emit work items. */
export const NANITE_INSTANCES_WGSL = /* wgsl */ `
${VIEW_UNIFORM_WGSL}
@group(0) @binding(1) var<storage, read> cData: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> instData: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> ctr: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> dispatch: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read_write> items: array<vec2<u32>>;

${SPHERE_VISIBLE_WGSL}

const CHUNK_SHIFT: u32 = ${U(NANITE_CHUNK_SHIFT)};
const CHUNK_MASK: u32 = ${U((1 << NANITE_CHUNK_SHIFT) - 1)};
const WG: u32 = ${U(NANITE_GPU_WORKGROUP)};
const MAX_ITEMS: u32 = ${U(NANITE_MAX_ITEMS)};
const STATS: u32 = ${U(NANITE_STATS_BASE)};

@compute @workgroup_size(${NANITE_GPU_WORKGROUP})
fn cs_instances(@builtin(global_invocation_id) gid: vec3<u32>) {
  let k = gid.x;
  let chunkIdx = k >> CHUNK_SHIFT;
  let pair = view.chunks[chunkIdx >> 1u];
  let odd = (chunkIdx & 1u) != 0u;
  let first = select(u32(pair.x), u32(pair.z), odd);
  let count = select(u32(pair.y), u32(pair.w), odd);
  let slot = k & CHUNK_MASK;
  if (slot >= count) {
    return;
  }
  let inst = first + slot;
  let a = instData[inst * 3u];
  let b = instData[inst * 3u + 1u];
  let ty = u32(b.z);
  let ti = view.types[ty];
  let firstCluster = u32(ti.x);
  let clusterCount = u32(ti.y);
  let radius = ti.z;
  let height = ti.w;
  let s = a.w;
  if (s <= 0.0) {
    return;
  }
  let center = vec3<f32>(a.x, a.y + height * 0.5 * s, a.z);
  let dCam = length(center - view.camPos.xyz);
  if (dCam - radius * s > view.params.y) {
    return;
  }
  if (!sphereVisible(center, radius * s)) {
    return;
  }
  // Object-space threshold equivalent to the cluster pass's projected error test.
  let thr = view.params.x * max(dCam - radius * s, 0.05) / (view.camPos.w * s);
  var lo = 0u;
  var hi = clusterCount;
  for (var it = 0u; it < 20u; it = it + 1u) {
    if (lo < hi) {
      let mid = (lo + hi) >> 1u;
      let parentErr = bitcast<vec4<f32>>(cData[(firstCluster + mid) * 5u + 3u]).y;
      if (parentErr > thr) {
        lo = mid + 1u;
      } else {
        hi = mid;
      }
    }
  }
  let n = lo;
  if (n == 0u) {
    return;
  }
  let nItems = (n + WG - 1u) / WG;
  let firstItem = atomicAdd(&dispatch[0], nItems);
  atomicAdd(&ctr[STATS + 2u], 1u);
  for (var wi = 0u; wi < nItems; wi = wi + 1u) {
    let idx = firstItem + wi;
    if (idx < MAX_ITEMS) {
      items[idx] = vec2<u32>(inst, (wi * WG) | (n << 16u));
    }
  }
}
`;

/** Clamps the work-item dispatch size into a valid indirect compute dispatch. */
export const NANITE_CLAMP_DISPATCH_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read_write> dispatch: array<atomic<u32>>;
@group(0) @binding(1) var<storage, read_write> ctr: array<atomic<u32>>;

const MAX_ITEMS: u32 = ${U(NANITE_MAX_ITEMS)};
const MAX_DIM: u32 = ${U(NANITE_MAX_DISPATCH_DIM)};
const ITEM_COUNT: u32 = ${U(NANITE_ITEM_COUNT)};

@compute @workgroup_size(1)
fn cs_clampDispatch() {
  let total = min(atomicLoad(&dispatch[0]), MAX_ITEMS);
  atomicStore(&ctr[ITEM_COUNT], total);
  atomicStore(&dispatch[0], min(total, MAX_DIM));
  atomicStore(&dispatch[1], (total + MAX_DIM - 1u) / MAX_DIM);
  atomicStore(&dispatch[2], 1u);
  atomicStore(&dispatch[3], 0u);
}
`;

/** Cluster pass: cut test (lod <= tau < parent), frustum test, append to the bark / leaf list. */
export const NANITE_CLUSTERS_WGSL = /* wgsl */ `
${VIEW_UNIFORM_WGSL}
@group(0) @binding(1) var<storage, read> cData: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> instData: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> ctr: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read_write> list: array<vec2<u32>>;
@group(0) @binding(6) var<storage, read> items: array<vec2<u32>>;

${SPHERE_VISIBLE_WGSL}

const MAX_ITEMS: u32 = ${U(NANITE_MAX_ITEMS)};
const LIST_CAP: u32 = ${U(NANITE_LIST_CAP)};
const ARGS_BARK: u32 = ${U(NANITE_ARGS_BARK)};
const ARGS_LEAF: u32 = ${U(NANITE_ARGS_LEAF)};
const STATS: u32 = ${U(NANITE_STATS_BASE)};
const ITEM_COUNT: u32 = ${U(NANITE_ITEM_COUNT)};

fn rotY(v: vec3<f32>, c: f32, s: f32) -> vec3<f32> {
  return vec3<f32>(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}

@compute @workgroup_size(${NANITE_GPU_WORKGROUP})
fn cs_clusters(
  @builtin(workgroup_id) wid: vec3<u32>,
  @builtin(num_workgroups) groups: vec3<u32>,
  @builtin(local_invocation_id) lid: vec3<u32>,
) {
  let itemIdx = wid.x + wid.y * groups.x;
  if (itemIdx >= atomicLoad(&ctr[ITEM_COUNT])) {
    return;
  }
  let item = items[min(itemIdx, MAX_ITEMS - 1u)];
  let inst = item.x;
  let local = (item.y & 0xffffu) + lid.x;
  let n = item.y >> 16u;
  if (local >= n) {
    return;
  }
  let a = instData[inst * 3u];
  let b = instData[inst * 3u + 1u];
  let ty = u32(b.z);
  let ti = view.types[ty];
  let c = u32(ti.x) + local;
  let base = c * 5u;
  let lodS = cData[base];
  let parS = cData[base + 1u];
  let cullS = cData[base + 2u];
  let e = cData[base + 3u];
  let s = a.w;
  let origin = a.xyz;
  let cs = b.x;
  let sn = b.y;
  let projScale = view.camPos.w;
  let cam = view.camPos.xyz;
  let lodW = origin + rotY(lodS.xyz, cs, sn) * s;
  let lodDist = max(length(lodW - cam) - lodS.w * s, 0.05);
  let errPx = e.x * s * projScale / lodDist;
  let parW = origin + rotY(parS.xyz, cs, sn) * s;
  let parDist = max(length(parW - cam) - parS.w * s, 0.05);
  let parPx = e.y * s * projScale / parDist;
  let tau = view.params.x;
  if (!(errPx <= tau && parPx > tau)) {
    return;
  }
  let cullW = origin + rotY(cullS.xyz, cs, sn) * s;
  if (!sphereVisible(cullW, cullS.w * s)) {
    return;
  }
  let tris = bitcast<vec4<u32>>(cData[base + 4u]).y;
  let kind = e.w < 0.5;
  let off = select(ARGS_LEAF, ARGS_BARK, kind);
  let slot = atomicAdd(&ctr[off + 1u], 1u);
  if (kind) {
    atomicAdd(&ctr[STATS + 1u], tris);
  } else {
    atomicAdd(&ctr[STATS], tris);
  }
  if (slot < LIST_CAP) {
    let pos = select(LIST_CAP + slot, slot, kind);
    list[pos] = vec2<u32>(inst, c);
  }
}
`;

/** Clamps draw instance counts to the list capacity. */
export const NANITE_CLAMP_DRAW_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read_write> ctr: array<atomic<u32>>;

const LIST_CAP: u32 = ${U(NANITE_LIST_CAP)};
const ARGS_BARK: u32 = ${U(NANITE_ARGS_BARK)};
const ARGS_LEAF: u32 = ${U(NANITE_ARGS_LEAF)};

@compute @workgroup_size(1)
fn cs_clampDraw() {
  let b = min(atomicLoad(&ctr[ARGS_BARK + 1u]), LIST_CAP);
  atomicStore(&ctr[ARGS_BARK + 1u], b);
  let l = min(atomicLoad(&ctr[ARGS_LEAF + 1u]), LIST_CAP);
  atomicStore(&ctr[ARGS_LEAF + 1u], l);
}
`;

const NANITE_DATA_BINDINGS_WGSL = /* wgsl */ `
struct NaniteRenderParams {
  typeInfo: array<vec4<f32>, ${NANITE_MAX_TYPES}>,
  layers: array<vec4<f32>, ${NANITE_MAX_TYPES}>,
  colors: array<vec4<f32>, ${NANITE_MAX_TYPES}>,
};

@group(1) @binding(0) var<uniform> rp: NaniteRenderParams;
@group(1) @binding(1) var<storage, read> vtx: array<vec4<f32>>;
@group(1) @binding(2) var<storage, read> idx: array<u32>;
@group(1) @binding(3) var<storage, read> cData: array<vec4<f32>>;
@group(1) @binding(4) var<storage, read> instData: array<vec4<f32>>;
@group(1) @binding(5) var<storage, read> list: array<vec2<u32>>;
@group(1) @binding(6) var barkTexture: texture_2d_array<f32>;
@group(1) @binding(7) var leafTexture: texture_2d_array<f32>;
@group(1) @binding(8) var texSampler: sampler;

fn rotY(v: vec3<f32>, c: f32, s: f32) -> vec3<f32> {
  return vec3<f32>(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}

struct Pulled {
  world: vec3<f32>,
  normal: vec3<f32>,
  tint: vec3<f32>,
  uv: vec2<f32>,
  ty: u32,
};

fn pullVertex(inst: u32, vi: u32) -> Pulled {
  let a = instData[inst * 3u];
  let b = instData[inst * 3u + 1u];
  let tint = instData[inst * 3u + 2u].xyz;
  let va = vtx[vi * 2u];
  let vb = vtx[vi * 2u + 1u];
  var out: Pulled;
  out.world = rotY(va.xyz, b.x, b.y) * a.w + a.xyz;
  out.normal = rotY(vb.xyz, b.x, b.y);
  out.tint = tint;
  out.uv = vec2<f32>(va.w, vb.w);
  out.ty = u32(b.z);
  return out;
}
`;

const LIST_CAP_LITERAL = U(NANITE_LIST_CAP);

/** Main color pass shader: vertex pulling, bark texture, leaf alpha cutout, directional light + shadow. */
export const NANITE_RENDER_WGSL = /* wgsl */ `
${FRAME_UNIFORM_LAYOUT.wgslStruct}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var shadowTexture: texture_depth_2d;
@group(0) @binding(2) var shadowSampler: sampler_comparison;
@group(0) @binding(3) var spotShadowTexture: texture_depth_2d;
@group(0) @binding(4) var pointShadowTexture: texture_depth_2d_array;

${NANITE_DATA_BINDINGS_WGSL}

const LIST_CAP: u32 = ${LIST_CAP_LITERAL};
const OFFSCREEN: vec4<f32> = vec4<f32>(2.0, 2.0, 2.0, 1.0);

struct VSOut {
  @builtin(position) position: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) @interpolate(flat) ty: u32,
  @location(4) tint: vec3<f32>,
};

@vertex
fn vs_bark(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VSOut {
  let entry = list[ii];
  let inst = entry.x;
  let c = entry.y;
  let cm = bitcast<vec4<u32>>(cData[c * 5u + 4u]);
  let tris = cm.y;
  let valid = (vi / 3u) < tris;
  let slot = min(vi, tris * 3u - 1u);
  let pv = pullVertex(inst, idx[cm.x + slot]);
  var out: VSOut;
  out.worldPos = pv.world;
  out.normal = pv.normal;
  out.uv = pv.uv;
  out.ty = pv.ty;
  out.tint = pv.tint;
  out.position = select(OFFSCREEN, frame.viewProjection * vec4<f32>(pv.world, 1.0), valid);
  return out;
}

@vertex
fn vs_leaf(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VSOut {
  let entry = list[LIST_CAP + ii];
  let inst = entry.x;
  let c = entry.y;
  let cm = bitcast<vec4<u32>>(cData[c * 5u + 4u]);
  let tris = cm.y;
  let valid = (vi / 2u) < tris;
  let slot = min(vi, tris * 2u - 1u);
  let pv = pullVertex(inst, idx[cm.x + slot]);
  var out: VSOut;
  out.worldPos = pv.world;
  out.normal = pv.normal;
  out.uv = pv.uv;
  out.ty = pv.ty;
  out.tint = pv.tint;
  out.position = select(OFFSCREEN, frame.viewProjection * vec4<f32>(pv.world, 1.0), valid);
  return out;
}

fn sampleShadowN(worldPosition: vec3<f32>, worldNormal: vec3<f32>) -> f32 {
  let normal = select(vec3<f32>(0.0, 1.0, 0.0), normalize(worldNormal), dot(worldNormal, worldNormal) > 0.0);
  let offsetPosition = worldPosition + normal * frame.shadowParams.y;
  let clip = frame.shadowViewProjection * vec4<f32>(offsetPosition, 1.0);
  let ndc = clip.xyz / clip.w;
  if (ndc.z < 0.0 || ndc.z > 1.0) {
    return 1.0;
  }
  let uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let reference = ndc.z - frame.shadowParams.x;
  let radius = frame.renderParams.x;
  let texel = frame.renderParams.y * radius;
  var lit = 0.0;
  if (radius > 0.0 && frame.renderParams.y > 0.0) {
    for (var y = -1; y <= 1; y = y + 1) {
      for (var x = -1; x <= 1; x = x + 1) {
        let sampleUv = uv + vec2<f32>(f32(x), f32(y)) * texel;
        if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) {
          lit += 1.0;
        } else {
          lit += textureSampleCompareLevel(shadowTexture, shadowSampler, sampleUv, reference);
        }
      }
    }
    lit = lit / 9.0;
  } else if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    lit = 1.0;
  } else {
    lit = textureSampleCompareLevel(shadowTexture, shadowSampler, uv, reference);
  }
  return mix(1.0, lit, frame.shadowParams.z);
}

fn shade(worldPosition: vec3<f32>, normal: vec3<f32>, albedo: vec3<f32>) -> vec3<f32> {
  let n = normalize(normal);
  var light = frame.ambientColor.rgb;
  let shadowIndex = i32(frame.shadowParams.w);
  for (var i = 0; i < 4; i = i + 1) {
    let dir = frame.lightDirections[i].xyz;
    let ndl = max(dot(n, dir), 0.0);
    if (ndl > 0.0) {
      var shadow = 1.0;
      if (i == shadowIndex) {
        shadow = sampleShadowN(worldPosition, n);
      }
      light += frame.lightColors[i].rgb * ndl * shadow;
    }
  }
  return albedo * light;
}

@fragment
fn fs_bark(in: VSOut) -> @location(0) vec4<f32> {
  let ty = min(in.ty, ${U(NANITE_MAX_TYPES - 1)});
  let layer = i32(rp.layers[ty].x);
  let tex = textureSample(barkTexture, texSampler, in.uv, layer);
  let albedo = tex.rgb * rp.colors[ty].rgb * in.tint;
  return vec4<f32>(shade(in.worldPos, in.normal, albedo), 1.0);
}

@fragment
fn fs_leaf(in: VSOut) -> @location(0) vec4<f32> {
  let ty = min(in.ty, ${U(NANITE_MAX_TYPES - 1)});
  let layer = i32(rp.layers[ty].y);
  let tex = textureSample(leafTexture, texSampler, in.uv, layer);
  if (tex.a < 0.5) {
    discard;
  }
  let albedo = tex.rgb * rp.colors[ty].rgb * in.tint;
  // Leaf cards keep their outward normal on both faces (double-sided).
  var color = shade(in.worldPos, in.normal, albedo);
  // Thin-leaf translucency.
  color += albedo * frame.ambientColor.rgb * 0.15;
  return vec4<f32>(color, 1.0);
}
`;

/** Shadow depth pass shader: vertex pulling with the light view-projection; leaf alpha cutout. */
export const NANITE_SHADOW_WGSL = /* wgsl */ `
struct ShadowFrame {
  viewProjection: mat4x4<f32>,
};

@group(0) @binding(0) var<uniform> shadowFrame: ShadowFrame;

${NANITE_DATA_BINDINGS_WGSL}

const LIST_CAP: u32 = ${LIST_CAP_LITERAL};
const OFFSCREEN: vec4<f32> = vec4<f32>(2.0, 2.0, 2.0, 1.0);

struct ShadowOut {
  @builtin(position) position: vec4<f32>,
};

@vertex
fn vs_bark_shadow(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> ShadowOut {
  let entry = list[ii];
  let inst = entry.x;
  let c = entry.y;
  let cm = bitcast<vec4<u32>>(cData[c * 5u + 4u]);
  let tris = cm.y;
  let valid = (vi / 3u) < tris;
  let slot = min(vi, tris * 3u - 1u);
  let pv = pullVertex(inst, idx[cm.x + slot]);
  var out: ShadowOut;
  out.position = select(OFFSCREEN, shadowFrame.viewProjection * vec4<f32>(pv.world, 1.0), valid);
  return out;
}

struct ShadowLeafOut {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) ty: u32,
};

@vertex
fn vs_leaf_shadow(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> ShadowLeafOut {
  let entry = list[LIST_CAP + ii];
  let inst = entry.x;
  let c = entry.y;
  let cm = bitcast<vec4<u32>>(cData[c * 5u + 4u]);
  let tris = cm.y;
  let valid = (vi / 2u) < tris;
  let slot = min(vi, tris * 2u - 1u);
  let pv = pullVertex(inst, idx[cm.x + slot]);
  var out: ShadowLeafOut;
  out.position = select(OFFSCREEN, shadowFrame.viewProjection * vec4<f32>(pv.world, 1.0), valid);
  out.uv = pv.uv;
  out.ty = pv.ty;
  return out;
}

@fragment
fn fs_leaf_shadow(in: ShadowLeafOut) {
  let ty = min(in.ty, ${U(NANITE_MAX_TYPES - 1)});
  let layer = i32(rp.layers[ty].y);
  let tex = textureSample(leafTexture, texSampler, in.uv, layer);
  if (tex.a < 0.5) {
    discard;
  }
}
`;

/** Multiplier documented alongside the shaders; the CPU folds it into the shadow view tau. */
export const NANITE_SHADOW_TAU = NANITE_SHADOW_TAU_MUL;
