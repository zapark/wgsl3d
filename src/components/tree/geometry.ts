// Procedural tree geometry: tapered swaying trunk, main branches, twigs and leaf cards.
// All randomness is consumed in a fixed order so every seed / parameter set is deterministic.
import type { TreeParams } from './params';

/** Deterministic PRNG (mulberry32). */
export function treeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function norm3(x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

function cross3(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

interface BarkBuilder {
  pos: number[];
  nrm: number[];
  uv: number[];
  idx: number[];
}

interface PathPoint {
  p: [number, number, number];
  r: number;
  v: number;
}

function addTube(mb: BarkBuilder, path: PathPoint[], radial: number, uTiles: number): void {
  const base = mb.pos.length / 3;
  const n = path.length;
  for (let j = 0; j < n; j++) {
    const prev = path[Math.max(0, j - 1)].p;
    const next = path[Math.min(n - 1, j + 1)].p;
    const t = norm3(next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]);
    const ref: [number, number, number] = Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const side = norm3(...cross3(ref, t));
    const binormal = cross3(t, side);
    const pt = path[j];
    const wobble = 1 + 0.06 * Math.sin(j * 1.7 + pt.v * 3.1);
    for (let a = 0; a < radial; a++) {
      const ang = (a / radial) * Math.PI * 2;
      const cx = Math.cos(ang) * wobble;
      const sy = Math.sin(ang) * wobble;
      const nx = side[0] * cx + binormal[0] * sy;
      const ny = side[1] * cx + binormal[1] * sy;
      const nz = side[2] * cx + binormal[2] * sy;
      const rad = pt.r * wobble;
      mb.pos.push(pt.p[0] + nx * rad, pt.p[1] + ny * rad, pt.p[2] + nz * rad);
      mb.nrm.push(nx, ny, nz);
      mb.uv.push((a / radial) * uTiles, pt.v);
    }
  }
  for (let j = 0; j < n - 1; j++) {
    for (let a = 0; a < radial; a++) {
      const a1 = (a + 1) % radial;
      const A = base + j * radial + a;
      const B = base + (j + 1) * radial + a;
      const C = base + (j + 1) * radial + a1;
      const D = base + j * radial + a1;
      mb.idx.push(A, D, C, A, C, B);
    }
  }
}

export interface TreeBarkSource {
  pos: Float32Array;
  nrm: Float32Array;
  uv: Float32Array;
  idx: Uint32Array;
}

export interface TreeGeometrySource {
  bark: TreeBarkSource;
  leafPos: Float32Array;
  leafNrm: Float32Array;
  leafUv: Float32Array;
}

interface Branch {
  azimuth: number;
  path: PathPoint[];
}

/** Builds the procedural bark and leaf-card geometry for resolved tree parameters. */
export function buildTreeSource(params: TreeParams): TreeGeometrySource {
  const rand = treeRng(params.seed);
  const mb: BarkBuilder = { pos: [], nrm: [], uv: [], idx: [] };

  // Parameter scales keep the default values numerically identical to the original builder.
  const heightScale = params.height / 4.4;
  const trunkCore = 3.9 * heightScale;
  const swayScale = params.trunkSway / 0.1;
  const swayX = 0.1 * swayScale;
  const swayZ = 0.07 * swayScale;
  const radiusScale = params.trunkRadius / 0.29;
  const branchCount = Math.max(1, Math.floor(params.branchCount));
  const branchLengthScale = params.branchLength / 1.55;
  const twigCount = Math.max(0, Math.floor(params.twigCount));
  const twigLengthScale = params.twigLength / 0.72;
  const fillerLeaves = Math.max(0, Math.round(params.fillerLeaves));
  const leafSizeScale = params.leafSize / 0.45;

  // Trunk: tapered, slightly swaying tube with a root flare.
  const trunkPath: PathPoint[] = [];
  const trunkSegs = 34;
  for (let i = 0; i <= trunkSegs; i++) {
    const t = i / trunkSegs;
    const y = t * trunkCore;
    const flare = Math.pow(1 - Math.min(1, t * 4.2), 2.4) * 0.16;
    const r = (0.075 + 0.215 * Math.pow(1 - t, 0.9) + flare) * radiusScale;
    trunkPath.push({
      p: [swayX * Math.sin(y * 0.85 + 0.4), y, swayZ * Math.cos(y * 1.1)],
      r,
      v: t * 3.4,
    });
  }
  // Leader tip.
  for (let i = 1; i <= 4; i++) {
    const t = i / 4;
    const y = trunkCore + t * (params.height - trunkCore);
    trunkPath.push({
      p: [swayX * Math.sin(y * 0.85 + 0.4), y, swayZ * Math.cos(y * 1.1)],
      r: 0.075 * (1 - t * 0.75) * radiusScale,
      v: 3.4 + t * 0.5,
    });
  }
  addTube(mb, trunkPath, 12, 2);

  const branches: Branch[] = [];
  for (let b = 0; b < branchCount; b++) {
    const azimuth = (b / branchCount) * Math.PI * 2 + (rand() - 0.5) * 0.5;
    const startY = (1.35 + (b / Math.max(1, branchCount - 1)) * 2.2 + (rand() - 0.5) * 0.15) * heightScale;
    const length = (1.25 + rand() * 0.65) * branchLengthScale;
    const rawUp = 0.34 + (params.branchUp - 0.46) + rand() * 0.24;
    const up = Math.min(0.95, Math.max(0.02, rawUp));
    const horiz = Math.sqrt(Math.max(0.01, 1 - up * up));
    const dir = norm3(Math.cos(azimuth) * horiz, up, Math.sin(azimuth) * horiz);
    const trunkT = Math.min(1, startY / trunkCore);
    const startSwayX = swayX * Math.sin(startY * 0.85 + 0.4);
    const startSwayZ = swayZ * Math.cos(startY * 1.1);
    const baseR = (0.075 + 0.215 * Math.pow(1 - trunkT, 0.9)) * radiusScale;
    const origin: [number, number, number] = [
      startSwayX + Math.cos(azimuth) * baseR * 0.55,
      startY,
      startSwayZ + Math.sin(azimuth) * baseR * 0.55,
    ];
    const r0 = 0.082 * radiusScale;
    const r1 = 0.02 * radiusScale;
    const path: PathPoint[] = [];
    const segs = 8;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const curl = 0.18 * t * t * branchLengthScale;
      path.push({
        p: [origin[0] + dir[0] * length * t, origin[1] + dir[1] * length * t + curl, origin[2] + dir[2] * length * t],
        r: r0 + (r1 - r0) * Math.pow(t, 0.8),
        v: t * 1.6,
      });
    }
    addTube(mb, path, 7, 1);
    branches.push({ azimuth, path });
  }

  // Twigs off each branch, and collect twig tips for leaf placement.
  const leafCenters: Array<[number, number, number]> = [];
  for (const branch of branches) {
    for (let k = 0; k < twigCount; k++) {
      const at = 0.38 + k * 0.24 + rand() * 0.08;
      const idx = Math.min(branch.path.length - 1, Math.round(at * (branch.path.length - 1)));
      const origin = branch.path[idx].p;
      const side = k % 2 === 0 ? 1 : -1;
      const yaw = branch.azimuth + side * (0.6 + rand() * 0.5);
      const tilt = 0.25 + rand() * 0.4;
      const tdir = norm3(Math.cos(yaw) * Math.cos(tilt), Math.sin(tilt), Math.sin(yaw) * Math.cos(tilt));
      const len = (0.55 + rand() * 0.35) * twigLengthScale;
      const twig: PathPoint[] = [];
      const segs = 5;
      const tr0 = branch.path[idx].r * 0.65;
      const tr1 = 0.012 * radiusScale;
      for (let i = 0; i <= segs; i++) {
        const t = i / segs;
        twig.push({
          p: [origin[0] + tdir[0] * len * t, origin[1] + tdir[1] * len * t + 0.06 * t * t, origin[2] + tdir[2] * len * t],
          r: tr0 + (tr1 - tr0) * t,
          v: t * 1.0,
        });
      }
      addTube(mb, twig, 5, 1);
      leafCenters.push(twig[segs].p);
      leafCenters.push(twig[Math.floor(segs * 0.7)].p);
    }
    const tip = branch.path[branch.path.length - 1].p;
    leafCenters.push(tip);
  }

  // Leaves: cards whose normals point outward from the crown, some clustered at twig tips, the rest filling the crown.
  const leafPos: number[] = [];
  const leafNrm: number[] = [];
  const leafUv: number[] = [];
  const crownCenter: [number, number, number] = [
    0.05,
    3.05 + (params.height - 4.4) - (params.crownHeight - 1.35),
    0.02,
  ];
  const addCard = (center: [number, number, number], size: number, outward: [number, number, number]): void => {
    let n = norm3(outward[0] * 0.65 + 0.2, Math.abs(outward[1]) * 0.4 + 0.35, outward[2] * 0.65 + 0.15);
    // Keep the card from facing straight up/down so cards read from the side.
    if (Math.abs(n[1]) > 0.82) n = norm3(n[0] + 0.25, Math.sign(n[1] || 1) * 0.55, n[2] + 0.25);
    const refUp: [number, number, number] = Math.abs(n[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0];
    const right = norm3(...cross3(refUp, n));
    const up = norm3(...cross3(n, right));
    const roll = rand() * Math.PI * 2;
    const cr = Math.cos(roll);
    const sr = Math.sin(roll);
    const right2: [number, number, number] = [
      right[0] * cr + up[0] * sr,
      right[1] * cr + up[1] * sr,
      right[2] * cr + up[2] * sr,
    ];
    const up2: [number, number, number] = [
      -right[0] * sr + up[0] * cr,
      -right[1] * sr + up[1] * cr,
      -right[2] * sr + up[2] * cr,
    ];
    const h = size * 0.5;
    const corner = (sx: number, sy: number, u: number, v: number): void => {
      leafPos.push(
        center[0] + right2[0] * h * sx + up2[0] * h * sy,
        center[1] + right2[1] * h * sx + up2[1] * h * sy,
        center[2] + right2[2] * h * sx + up2[2] * h * sy,
      );
      leafNrm.push(n[0], n[1], n[2]);
      leafUv.push(u, v);
    };
    // top-left, bottom-left, bottom-right, top-right
    corner(-1, 1, 0, 0);
    corner(-1, -1, 0, 1);
    corner(1, -1, 1, 1);
    corner(1, 1, 1, 0);
  };
  for (const tip of leafCenters) {
    const rawCount = 2 + Math.floor(rand() * 2);
    const count = Math.max(0, Math.round(rawCount * params.leafDensity));
    for (let i = 0; i < count; i++) {
      const off: [number, number, number] = [(rand() - 0.5) * 0.34, (rand() - 0.5) * 0.28 + 0.06, (rand() - 0.5) * 0.34];
      const c: [number, number, number] = [tip[0] + off[0], tip[1] + off[1], tip[2] + off[2]];
      const outward: [number, number, number] = [c[0] - crownCenter[0], c[1] - crownCenter[1], c[2] - crownCenter[2]];
      addCard(c, (0.36 + rand() * 0.22) * leafSizeScale, outward);
    }
  }
  for (let i = 0; i < fillerLeaves; i++) {
    // Uniform-ish point in a crown ellipsoid biased toward the shell.
    const dir = norm3(rand() * 2 - 1, rand() * 1.6 - 0.5, rand() * 2 - 1);
    const shell = 0.55 + 0.45 * Math.cbrt(rand());
    const c: [number, number, number] = [
      crownCenter[0] + dir[0] * params.crownRadius * shell,
      crownCenter[1] + dir[1] * params.crownHeight * shell,
      crownCenter[2] + dir[2] * params.crownRadius * shell,
    ];
    addCard(c, (0.34 + rand() * 0.22) * leafSizeScale, dir);
  }

  return {
    bark: {
      pos: new Float32Array(mb.pos),
      nrm: new Float32Array(mb.nrm),
      uv: new Float32Array(mb.uv),
      idx: new Uint32Array(mb.idx),
    },
    leafPos: new Float32Array(leafPos),
    leafNrm: new Float32Array(leafNrm),
    leafUv: new Float32Array(leafUv),
  };
}
