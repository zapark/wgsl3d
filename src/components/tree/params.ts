// Parameters of the procedural tree component template.
import type { ParamSpec } from '../types';

export interface TreeParams {
  /** Morphology seed controlling branch sway and leaf placement. */
  seed: number;
  /** Tree height in metres. */
  height: number;
  /** Trunk base radius in metres (before the root flare). */
  trunkRadius: number;
  /** Lateral trunk sway amplitude. */
  trunkSway: number;
  /** Number of main branches. */
  branchCount: number;
  /** Base length of a main branch in metres. */
  branchLength: number;
  /** Upward component of the main branch direction. */
  branchUp: number;
  /** Number of twigs per main branch. */
  twigCount: number;
  /** Base length of a twig in metres. */
  twigLength: number;
  /** Density multiplier for leaf cards at twig tips. */
  leafDensity: number;
  /** Number of filler leaf cards distributed through the crown. */
  fillerLeaves: number;
  /** Leaf card size in metres. */
  leafSize: number;
  /** Horizontal crown radius in metres. */
  crownRadius: number;
  /** Vertical crown radius in metres. */
  crownHeight: number;
  /** Leaf tint (#rrggbb). */
  leafColor: string;
  /** Bark tint (#rrggbb). */
  barkColor: string;
}

export const TREE_DEFAULT_PARAMS: Readonly<TreeParams> = {
  seed: 20260618,
  height: 4.4,
  trunkRadius: 0.29,
  trunkSway: 0.1,
  branchCount: 7,
  branchLength: 1.55,
  branchUp: 0.46,
  twigCount: 3,
  twigLength: 0.72,
  leafDensity: 1,
  fillerLeaves: 140,
  leafSize: 0.45,
  crownRadius: 1.75,
  crownHeight: 1.35,
  leafColor: '#6fa33a',
  barkColor: '#6b4a2f',
};

export const TREE_PARAM_SPECS: readonly ParamSpec[] = [
  { kind: 'seed', key: 'seed', label: '随机种子', default: TREE_DEFAULT_PARAMS.seed },
  { kind: 'number', key: 'height', label: '树高', min: 3, max: 8, step: 0.1, default: TREE_DEFAULT_PARAMS.height, unit: 'm' },
  {
    kind: 'number',
    key: 'trunkRadius',
    label: '树干半径',
    min: 0.15,
    max: 0.45,
    step: 0.01,
    default: TREE_DEFAULT_PARAMS.trunkRadius,
    unit: 'm',
  },
  {
    kind: 'number',
    key: 'trunkSway',
    label: '主干弯曲',
    min: 0,
    max: 0.4,
    step: 0.01,
    default: TREE_DEFAULT_PARAMS.trunkSway,
  },
  {
    kind: 'integer',
    key: 'branchCount',
    label: '主枝数量',
    min: 3,
    max: 12,
    step: 1,
    default: TREE_DEFAULT_PARAMS.branchCount,
    unit: '根',
  },
  {
    kind: 'number',
    key: 'branchLength',
    label: '主枝长度',
    min: 0.8,
    max: 2.5,
    step: 0.05,
    default: TREE_DEFAULT_PARAMS.branchLength,
    unit: 'm',
  },
  {
    kind: 'number',
    key: 'branchUp',
    label: '主枝上扬',
    min: 0.1,
    max: 0.8,
    step: 0.01,
    default: TREE_DEFAULT_PARAMS.branchUp,
  },
  {
    kind: 'integer',
    key: 'twigCount',
    label: '每枝细枝数',
    min: 0,
    max: 4,
    step: 1,
    default: TREE_DEFAULT_PARAMS.twigCount,
    unit: '根',
  },
  {
    kind: 'number',
    key: 'twigLength',
    label: '细枝长度',
    min: 0.3,
    max: 1,
    step: 0.05,
    default: TREE_DEFAULT_PARAMS.twigLength,
    unit: 'm',
  },
  {
    kind: 'number',
    key: 'leafDensity',
    label: '叶簇密度',
    min: 0,
    max: 1,
    step: 0.05,
    default: TREE_DEFAULT_PARAMS.leafDensity,
  },
  {
    kind: 'integer',
    key: 'fillerLeaves',
    label: '树冠填充叶片',
    min: 0,
    max: 260,
    step: 5,
    default: TREE_DEFAULT_PARAMS.fillerLeaves,
    unit: '片',
  },
  {
    kind: 'number',
    key: 'leafSize',
    label: '叶片尺寸',
    min: 0.2,
    max: 0.6,
    step: 0.01,
    default: TREE_DEFAULT_PARAMS.leafSize,
    unit: 'm',
  },
  {
    kind: 'number',
    key: 'crownRadius',
    label: '树冠半径',
    min: 0.8,
    max: 3,
    step: 0.05,
    default: TREE_DEFAULT_PARAMS.crownRadius,
    unit: 'm',
  },
  {
    kind: 'number',
    key: 'crownHeight',
    label: '树冠高度',
    min: 0.6,
    max: 2.4,
    step: 0.05,
    default: TREE_DEFAULT_PARAMS.crownHeight,
    unit: 'm',
  },
  { kind: 'color', key: 'leafColor', label: '叶片染色', default: TREE_DEFAULT_PARAMS.leafColor },
  { kind: 'color', key: 'barkColor', label: '树皮染色', default: TREE_DEFAULT_PARAMS.barkColor },
];

/** Parameter keys that only affect textures and never invalidate geometry. */
export const TREE_APPEARANCE_KEYS: ReadonlySet<string> = new Set(['leafColor', 'barkColor']);

/** Specs that drive geometry / DAG generation. */
export const TREE_GEOMETRY_PARAM_SPECS: readonly ParamSpec[] = TREE_PARAM_SPECS.filter(
  (spec) => !TREE_APPEARANCE_KEYS.has(spec.key),
);
