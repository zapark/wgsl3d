# 组件素材库、场景编辑器与应用产出架构方案

> 状态：M36、M37、M38、M39、M40 已实施并验证（2026-12-19）
> 定位：在现有 `wgsl-engine` 之上建立长期演进的三层架构，避免把“树”“森林”“场景”继续写死在单个 Demo 中。
> 关联文档：[architecture.md](architecture.md)、[nanite-replication.md](nanite-replication.md)、[video-pipeline.md](video-pipeline.md)

## 0. 实施进度

- **M36 已完成（2026-12-18）**：`src/components/` 组件素材库基座落地（`types.ts` 类型与 `ParamSpec`、`params.ts` 参数规范化 / 规范排序 FNV-1a 哈希 / 颜色转换、`library.ts` `ComponentLibrary` LRU 变体缓存 / `createComponentTextureArrays` / `buildNaniteScene`、`tree/` 参数化树模板 `TreeParams` / `TREE_DEFAULT_PARAMS` / `TREE_PARAM_SPECS` / `buildTreeComponent` / `buildTreeModel`、`index.ts` 汇总导出并接入 `src/index.ts`）；`scripts/naniteModelBuilder.ts` 改为薄包装复用 `src/components/tree` 同源实现（`tree.wgnm` 107,884 字节，解码数组与旧资产一致）；新增 Demo 38 树组件素材库（单棵 / 林地 / 森林三种模式，按 `ParamSpec` 自动生成参数面板，实时编辑高度 / 树干半径 / 主枝数 / 细枝数 / 叶片密度 / 填充叶片 / 叶片尺寸 / 树冠半径 / 种子 / 树皮与叶片染色，展示变体缓存命中、类型数与 GPU 驱动切面统计）。
- 验收：`npx tsc --noEmit` 通过；`npx vitest run` 51 文件 / 589 用例通过（新增 `tests/components.test.ts` 14 例）；`npm run build` 通过（`dist/index.js` 515.79 kB / gzip 134.52 kB，`dist/three/index.js` 11.40 kB）；无头 Chrome 验证 Demo 38 在 WebGPU / `?backend=webgl` 下 14 个快照全部通过，Demo 37 回归正常，全量 demo 01–38 双后端共 76 次页面加载零失败、零控制台错误与警告。完整说明与限制见 `README.md` 第 36 节。
- **M37 已完成（2026-12-18）**：动态场景与场景文档 v2 落地——Nanite 实例布局扩展为 12 float（`a = (x, y, z, scale)`、`b = (cos yaw, sin yaw, type, user)`、`c = (tint r, g, b, 0)`），新增 `packNaniteInstances` 与 `NaniteRenderer.setInstances(instances)`（复用 DAG / 纹理 / 管线，仅重建实例缓冲、分块与绑定组），WGSL 树皮 / 叶片反照率乘逐实例 `tint`；`ComponentInstance.templateVersion` 记录创建时模板版本并传入 `buildNaniteScene`；`sceneDocument` 升级 v2（`ComponentNodeDocument` 组件节点、`componentInstanceToDocument` / `componentInstanceFromDocument`、v1 兼容、`components` 往返与严格校验）；新增 `src/components/scatter.ts`（`sampleTerrainHeight` / `snapPositionToTerrain` / `snapInstanceToTerrain`、确定性 `scatterPlacements`、`scatterComponentInstances`）与 `src/components/runtime.ts`（`buildRuntimeScene` 统一反序列化、版本警告、组装 `Scene` / 组件场景 / 纹理 / `NaniteRenderer` 与幂等 `destroy()`）；Demo 38 地面改为起伏 `Terrain` 并按高度贴地，新增自定义 / 加载模式、实例选择、添加 / 删除 / 随机散布 12 棵、保存 JSON（文本框 + 下载）与加载 JSON（文本框 / 文件），同变体增删走 `instances` 轻量更新、变体集合变化才 `full` 重建，WebGL 2 同步支持。
- 验收：`npx tsc --noEmit` 通过；`npx vitest run` 52 文件 / 607 用例通过（新增 `tests/components-runtime.test.ts` 13 例，扩展 `nanite-gpu` / `scene-document` / `components` 共 4 文件 53 例）；`npm run build` 通过（`dist/index.js` 529.20 kB / gzip 137.60 kB、`dist/Material-*.js` 17.46 kB、`dist/three/index.js` 11.40 kB）；无头 Chrome 验证 Demo 38 在 WebGPU / `?backend=webgl` 下 179 项检查全部通过（含 9 张截图人工确认），Demo 37 回归 12 项通过，全量 demo 01–38 双后端 76 次页面加载零失败、零控制台错误与警告。完整说明见 `README.md` 第 37 节。
- **M38 已完成（2026-12-18）**：专业场景编辑器 v1 落地——`src/components/thumbnail.ts`（纯 CPU 正交投影三角形光栅化 `renderComponentThumbnail(result, { size?, error?, background? })`：`dagCut` 固定切面、树皮 / 叶片纹理采样 + 面法线明暗 + 深度缓冲 + 叶片 alpha 混合，默认 96×96、尺寸 16..256 校验，返回确定性 `{ size, pixels }` RGBA）；`src/editor/ComponentEditor.ts`（无 DOM / GPU 依赖的组件编辑器控制器：单选 / Ctrl 切换 / Shift 区间 / 全选 / 清空、`pickInstance` 竖直圆柱近似拾取、`placeInstance` 贴地放置、gizmo 悬停 / 拖拽代理与 `setSelectedTransform` / `snapSelectedToTerrain`、`setSelectedParams` 实时预览 + 提交合并为一条命令且仅保存稀疏覆盖、`setSelectedTint` / `setSelectedName`、事务 `beginTransaction` / `previewInstances` / `addInstancesLive` / `commitTransaction` / `rollbackTransaction`、`scatterAt` / `eraseAt` / `duplicateSelected` / `deleteSelected` / `setInstances`、`setTransformMode`、`serialize({ camera? })` 输出 v2 文档并排除 gizmo / helper、`adoptScene(scene, terrain, instances)` 切换加载后场景并重置历史）；`src/index.ts` / `src/components/index.ts` 导出 `ComponentEditor`、`renderComponentThumbnail` 与相关类型；新增独立应用页 `demo/39-component-editor/` 三栏专业编辑器（中文 UI，保留 demo 30 通用编辑器）：顶栏工具（移动 / 旋转 / 缩放 / 刷选、撤销 / 重做 / 删除 / 复制、保存 JSON 下载 / 加载 JSON 文件 / 重置 / 批量压力 600 棵、编辑 / 播放切换、后端选择），左栏资产库（搜索 / 分类、模板卡片含缩略图、点击或拖拽到视口放置）+ 场景树（地形 / 灯光 / 组件组折叠、显隐、锁定门控、模板与变体徽标、Ctrl / Shift 多选）+ 变体缩略图缓存面板，中栏轨道相机 + 性能 HUD（FPS / 帧耗时 / 实例 / 变体 / 类型 / 切面簇与三角形 / 更新路径 / 构建耗时 / 缓存命中）+ 高亮环 / 刷选预览环 / 拖放落点（Shift 自由放置）+ 左键刷选 / 擦除笔画（一次笔画一条撤销命令）+ 右键平移，右栏检查器（位置 / 旋转 / 缩放 / 贴地 / 名称 / 染色、按 `ParamSpec` 自动生成的 16 项参数控件、LOD 阈值与实例阴影开关、Nanite 统计），底栏刷选参数条（散布 / 擦除、密度、半径、最小间距、缩放范围、染色抖动、种子）；保存 / 加载 JSON v2（模板版本不匹配警告、非法文档保留当前场景并报错）；编辑 / 播放切换通过 `buildRuntimeScene` 复用同一装配路径；WebGL 2 CPU 切面回退合并树皮 + 叶片，顶点色烘焙树皮 / 叶片色、实例色仅承载 tint、`cullMode: 'none'` 双面法线翻转。
- 验收：`npx tsc --noEmit` 通过；`npx vitest run` 53 文件 / 621 用例通过（新增 `tests/component-editor.test.ts` 14 例）；`npm run build` 通过（`dist/index.js` 558.19 kB / gzip 144.64 kB、`dist/Material-*.js` 17.46 kB、`dist/three/index.js` 11.40 kB）；无头 Chrome 验证 Demo 39 在 WebGPU / `?backend=webgl` 双后端全流程通过（含 12 张截图人工确认），Demo 37 / 38 回归正常，全量 demo 01–39 双后端 78 次页面加载零失败、零控制台错误与警告。完整说明见 `README.md` 第 38 节。

- **M39 已完成（2026-12-19）**：资产管线与导入转换落地——`src/core/nanite/stream.ts`（`NaniteModelStreamDecoder` 任意分块流式解码：前缀 → JSON 头 → 粗模 `onCoarse` → 完整 `onFull`；`readNaniteModelStream`）与 `src/core/nanite/model.ts` `decodeNaniteModelPart`；`src/core/offline/gzip.ts`（`gzipBytes` / `gunzipBytes`）；`src/components/import/`（`parseObjMesh`、`convertGltfToMesh`、`finalizeImportedMesh`、`createImportedComponentTemplate` / `buildImportedComponent` / `buildImportedModel`、`IMPORTED_COMPONENT_PARAM_SPECS`）；`src/components/procedural.ts` 与 `rock.ts` / `bush.ts` / `grass.ts` 三个内置参数化模板；`src/components/assets.ts`（`COMPONENT_ASSET_MANIFEST_FORMAT` / `VERSION`、`fnv1aHex`、`bakeComponentAssets`、`serializeComponentAssetManifest`、`loadPrebakedTemplates`）；`src/core/nanite/build.ts` `buildCoarseDagFromNanite`；离线脚本 `scripts/assetPipeline.ts` / `build-assets.mjs`（`npm run build:assets`）/ `convert-model.mjs`（`npm run convert:model`）；示例模型 `demo/40-asset-pipeline/crystal.obj` 与资产包 `asset-manifest.json` + `assets/*`（5 模板 / 10 变体 / 40 文件，gzip 后 323,653 B）；新增 Demo 40 资产管线（manifest 变体卡片 / 缩略图 / 预烘焙渲染 / 流式加载 / OBJ 与 glTF / GLB 导入 / 下载 `.wgnm`）。
- 验收：`npx tsc --noEmit` 通过；`npx vitest run` 54 文件 / 651 用例通过（新增 `tests/asset-pipeline.test.ts` 30 例）；`npm run build` 通过（`dist/index.js` 615.35 kB / gzip 159.51 kB、`dist/Material-*.js` 17.46 kB、`dist/three/index.js` 11.40 kB）；`npm run build:assets` 成功生成资产包；无头 Chrome 验证 Demo 40 WebGPU / `?backend=webgl` 共 128 项检查全部通过并修复 HTTP `.gz` 自动解压与状态栏撑宽布局问题；Demo 37 / 38 / 39 回归正常，全量 demo 01–40 默认 + `?backend=webgl` 共 80 次页面加载零失败、零控制台错误与警告。完整说明见 `README.md` 第 39 节。
- **M40 已完成（2026-12-19）**：应用运行时与大场景落地——`src/runtime/`（`quality.ts` `AutoQualityController`、`cpuFallback.ts` `buildCpuCutGeometry` / `averageTextureColor`、`library.ts` `createDefaultComponentLibrary`、`sceneTemplates.ts` `createSceneTemplate`（grove / forest / meadow 确定性 v2 文档）、`viewer.ts` `mountComponentViewer` 独立运行时查看器（WebGPU `NaniteRenderer` + WebGL 2 CPU 切面 `InstancedMesh` 降级、自动画质、渲染缩放、统计回读、`loadDocument` 热替换）、`staticExport.ts` `exportStaticViewerHtml` 单文件静态导出；`src/index.ts` 导出）；修复 `src/core/nanite/model.ts` 将非确定性的 `stats.ms` 在 `.wgnm` 头中归一化为 `0`，保证模型字节可内容寻址；新增 Demo 41 应用运行时与大场景（模板切换、HUD、阈值 / 自动画质 / 目标帧率 / 渲染缩放 / 自动旋转 / 阴影控件、场景文档信息、静态导出下载与 iframe 独立预览）。
- 验收：`npx tsc --noEmit` 通过；`npx vitest run` 55 文件 / 670 用例通过（新增 `tests/runtime-viewer.test.ts` 19 例）；`npm run build` 通过（`dist/index.js` 647.86 kB、`dist/Material-*.js` 17.46 kB、`dist/three/index.js` 11.40 kB）；无头 Chrome 验证 Demo 41 WebGPU 与 `?backend=webgl` 全流程通过（含 9 张截图人工确认）；Demo 37 / 38 / 39 / 40 回归正常；全量 demo 01–41 默认 + `?backend=webgl` 共 82 次页面加载零失败、零控制台错误与警告。完整说明见 `README.md` 第 40 节。

## 1. 总体分层

```
┌──────────────────────────────────────────────────────────────┐
│ 应用层 Applications                                          │
│ 独立运行时查看器 / 导出的静态站点 / 视频出片 / 业务 Demo        │
├──────────────────────────────────────────────────────────────┤
│ 场景编辑器层 Scene Editor                                    │
│ 资产库浏览 / 场景树 / 视口与 gizmo / 参数检查器 / 刷选放置      │
│ / 撤销重做 / 场景文档 / 预览与导出                            │
├──────────────────────────────────────────────────────────────┤
│ 组件素材库层 Component Asset Library                         │
│ 组件模板注册表 / 参数 Schema / 变体缓存 / 组件实例 / 资产包     │
│ 内置：树（Nanite 树皮 + 叶片 DAG）、后续：灌木、岩石、建筑、地形 │
├──────────────────────────────────────────────────────────────┤
│ 底座引擎层 Engine Core（wgsl-engine）                        │
│ WebGPU/WGSL 渲染 / 离线 Nanite DAG / GPU 驱动 NaniteRenderer /│
│ 材质 / 地形 / 阴影 / 后处理 / WebGL 2 回退 / 数学与资源管理     │
└──────────────────────────────────────────────────────────────┘
```

数据流：

1. **组件模板**描述“如何用参数生成一个可渲染资产”（几何、纹理、包围体、Nanite DAG、默认值、参数范围）。
2. **组件实例**只保存 `templateId + params + transform + 名称/标签`，多个实例共享同一模板与同一参数变体的 GPU 数据（对应 `NaniteRenderer` 的 `types` + `instances` 多实例模型）。
3. **场景文档**保存组件实例列表、地形、普通网格、灯光、相机等；编辑器修改实例或参数即生成可撤销命令。
4. **运行时/导出层**按场景文档加载资产缓存，组装 `NaniteRenderer`、普通网格与地形并渲染。

## 2. 底座引擎层：需要补齐的能力

现有能力可直接复用：

- 离线 Nanite 管线与 `.wgnm` v1（树皮 / 叶片 DAG、`dagCut`、`encodeNaniteModel` / `decodeNaniteModel`）。
- `NaniteRenderer` 多类型多实例合并、GPU 实例筛选与切面、树皮 / 叶片间接绘制、阴影与统计回读。
- 地形（`Terrain`、`getHeightAt`、`raycast`）、`InstancedMesh`、材质、`SceneEditor` / `TransformGizmo` / `CommandHistory` / `sceneDocument`、离线出片与后处理链。

为支撑组件化，引擎层后续需要补充：

| 能力 | 说明 | 优先级 |
| --- | --- | --- |
| Nanite 场景实例增量更新（M37 已完成） | `NaniteRenderer.setInstances(instances)` 复用已上传 DAG / 纹理 / 管线，只重建实例缓冲、CPU 分块与相关 bind group | M37 |
| 逐实例着色参数（M37 已完成） | 实例布局扩展为 12 float（`c = tint rgb`），`ComponentInstance.tint` 传入 GPU 并在 WGSL 树皮 / 叶片反照率相乘 | M37 |
| 变体缓存与资产包（M39 已完成） | 以 `templateId + templateVersion + params hash` 缓存生成的 DAG / 纹理 / 缩略图；M36 / M38 已支持内存变体缓存与纯 CPU 缩略图，M39 补齐离线预烘焙（`bakeComponentAssets` / `loadPrebakedTemplates`、`asset-manifest.json`、`.wgnm` + RGBA 纹理 + PNG 缩略图、gzip 压缩与 FNV-1a 哈希校验） | M36 / M38 / M39 |
| 场景文档 v2（M37 已完成） | `SCENE_DOCUMENT_VERSION = 2`，新增 `component` 节点、模板版本、参数覆盖、实例 tint 与标签，兼容 v1 | M37 |
| 外部模型转换（M39 已完成） | `src/components/import/`：OBJ / glTF / GLB → 固体树皮网格 + `MASK` / `BLEND` 叶片卡片；导入模型模板（颜色参数）与 `.wgnm` 离线转换（`npm run convert:model`） | M39 |
| 内置模板扩展（M39 已完成） | `rock` / `bush` / `grass` 参数化模板（`src/components/rock.ts` / `bush.ts` / `grass.ts` + `procedural.ts` 辅助）与导入模型模板共同接入 `ComponentLibrary` | M39 |
| 大规模场景（M38 / M40 已完成） | 地形贴合、实例分块与视锥粗剔除、编辑器侧数百至数千棵实例的多选 / 刷选 / 批量更新（M38）；M40 增加独立运行时查看器、场景模板（含 1,650 实例森林 / 140 m 地形）、自动画质（`tau` 与渲染缩放闭环）、WebGL 2 CPU 切面简化降级与单文件静态导出；HZB / 冒名顶替 / TAA 保留为后续演进 | M38 / M40 |

## 3. 组件素材库层设计

### 3.1 目录结构

```
src/components/
  index.ts            汇总导出（接入 src/index.ts）
  types.ts            ComponentTemplate / ParamSpec / ComponentInstance / ComponentBuildResult / ComponentLibraryStats 等
  params.ts           参数规范化（数值钳制 / 整数取整 / 颜色归一化 / 种子）、规范排序 FNV-1a 哈希、覆盖参数清洗、颜色转 RGB
  library.ts          ComponentLibrary 注册表与 LRU 变体缓存、createComponentTextureArrays、buildNaniteScene
  scatter.ts          地形贴合采样 / 实例贴地、确定性种子随机散布 scatterPlacements、scatterComponentInstances
  runtime.ts          buildRuntimeScene：场景文档反序列化 + 组件场景组装 + 版本警告 + 纹理 / NaniteRenderer + destroy()
  procedural.ts       确定性随机 componentRng、3D 值噪声 / fbm、向量与 addTube 管状网格、染色 / 颗粒 / 叶片卡片纹理基底
  assets.ts           资产包：manifest 格式与类型、fnv1aHex、bakeComponentAssets、serializeComponentAssetManifest、loadPrebakedTemplates
  rock.ts             RockParams / ROCK_DEFAULT_PARAMS / ROCK_PARAM_SPECS / buildRockComponent / rockComponent（二十面体细分 + 噪声位移 + 程序化岩石纹理，纯树皮 DAG）
  bush.ts             BushParams / BUSH_DEFAULT_PARAMS / BUSH_PARAM_SPECS / buildBushComponent / bushComponent（弯曲管状茎干 + 椭球树冠叶片卡片）
  grass.ts            GrassParams / GRASS_DEFAULT_PARAMS / GRASS_PARAM_SPECS / buildGrassComponent / grassComponent（垫状根部 + 叶片 alpha 卡片簇）
  tree/
    params.ts         TreeParams 默认值、范围、TREE_PARAM_SPECS、几何 / 外观参数分组
    geometry.ts       参数化程序化树几何（主干、主枝、细枝、叶片卡片）
    textures.ts       树皮 / 叶片程序化纹理与叶片覆盖率掩码
    template.ts       buildTreeComponent / buildTreeModel / treeComponent 模板：build(params) → DAG + 纹理 + 统计 + bounds（含几何 LRU 缓存，纯染色修改复用 DAG 仅重染纹理）
  import/
    mesh.ts           ImportedMesh / ImportedMeshStats / ImportedMeshMeta、normalizeNormals、finalizeImportedMesh（平滑法线、包围盒、统计）
    obj.ts            parseObjMesh(text | bytes)：v / vt / vn / f（含 v//vn、v/vt、负索引）、多边形扇形三角化、o / g 命名、缺失法线平滑
    gltf.ts           convertGltfToMesh(source, options?)：.gltf JSON / .glb、data URI / 外部 buffer / resolveBuffer、节点层级与 TRS / matrix 烘焙、非均匀缩放法线、负行列式绕序、MASK / BLEND 叶片卡片
    component.ts      ImportedComponentParams / IMPORTED_COMPONENT_PARAM_SPECS / createImportedComponentTemplate / buildImportedComponent / buildImportedModel
    index.ts          导入模块汇总导出

相关引擎 / 离线模块：
  src/core/nanite/model.ts    decodeNaniteModelPart(header, bytes, dataStart, 'coarse' | 'full')
  src/core/nanite/stream.ts   NaniteModelStreamDecoder（任意分块 push → 前缀 / JSON 头 / 粗模 onCoarse / 完整 onFull）与 readNaniteModelStream(source, callbacks)
  src/core/nanite/build.ts    buildCoarseDagFromNanite(full, targetTriangles?, id?)（.wgnm 粗模与资产烘焙复用）
  src/core/offline/gzip.ts    CompressionStream('gzip') / DecompressionStream('gzip') 封装 gzipBytes / gunzipBytes
  scripts/assetPipeline.ts    经 Vite SSR 加载的薄逻辑层：bakeDemoAssets(outDir)、convertModelFile(inputPath, outputPath, options?)
  scripts/build-assets.mjs    npm run build:assets → 生成 demo/40-asset-pipeline/asset-manifest.json 与 assets/*（40 文件）
  scripts/convert-model.mjs   npm run convert:model -- <input.obj|.gltf|.glb> <output.wgnm>
  demo/40-asset-pipeline/     Demo 40：manifest + 预烘焙模板 + 流式加载 + 模型导入（含示例 crystal.obj）
```

`scripts/naniteModelBuilder.ts` 退化为薄包装：调用 `src/components/tree` 的同一套实现，继续生成 demo 37 的 `tree.wgnm`，保证离线资产与运行时模板同源。

### 3.2 核心接口（草案）

```ts
export type ParamSpec =
  | { kind: 'number'; key: string; label: string; min: number; max: number; step: number; default: number; unit?: string }
  | { kind: 'integer'; key: string; label: string; min: number; max: number; step?: number; default: number }
  | { kind: 'boolean'; key: string; label: string; default: boolean }
  | { kind: 'select'; key: string; label: string; options: { value: string; label: string }[]; default: string }
  | { kind: 'color'; key: string; label: string; default: string }
  | { kind: 'seed'; key: string; label: string; default: number };

export interface ComponentTemplate<P extends Record<string, unknown> = Record<string, unknown>> {
  id: string;                 // 例如 'tree'
  version: number;            // 参数或生成算法变化时递增，用于缓存失效
  name: string;               // 中文显示名，例如 '树'
  category: string;           // 例如 '植被'
  description: string;
  params: ParamSpec[];
  defaults: P;
  /** 生成可渲染资产；可同步或异步（后续可放入 Worker）。 */
  build(params: P, options?: { textureSize?: number }): ComponentBuildResult;
}

export interface ComponentBuildResult {
  dag: NaniteDag;             // 树皮 + 叶片完整 DAG
  barkTexture: Uint8Array;    // RGBA 2d-array 层数据（或由资产层管理）
  leafTexture: Uint8Array;
  textureSize: number;
  height: number;
  bounds: { min: [number, number, number]; max: [number, number, number] };
  stats: { barkTris: number; leafTris: number; barkClusters: number; leafClusters: number; levels: number };
}

export interface ComponentInstance<P = Record<string, unknown>> {
  id: string;
  templateId: string;
  name?: string;
  position: [number, number, number];
  rotationY: number;
  scale: number;
  tint?: [number, number, number];
  params?: Partial<P>;        // 覆盖模板默认参数
  tags?: string[];
}
```

`ComponentLibrary`：

- `register(template)` / `get(id)` / `list(category?)`；
- `createInstance(templateId, placement)` 生成带默认参数的实例；
- `build(params)` 结果缓存：键为 `${templateId}@${version}#${paramsHash}@${textureSize}`（规范化后的完整参数按 key 排序做 FNV-1a 哈希；纯颜色变化命中几何缓存后复用同一 DAG 引用，仅重新生成染色纹理层），重复参数只生成一次 DAG 与纹理（树模板默认生成约几百毫秒首次、纯染色变更约 3 ms，实测 107 KB / 3,278 三角形，可同步生成并缓存）；缓存为内存 LRU（默认上限可配置，淘汰时正确回收引用）。
- `buildNaniteScene(instances, options)`：按 `templateId + 规范化参数` 分组为 `NaniteTypeSource`，把每个实例按位置 / 朝向 / 缩放写入 `NaniteInstanceSource`，返回 `NaniteRendererOptions`；同一变体实例共享一份 GPU 数据，实现“一棵树组件模板扩展出非常多棵树”。

注意：`NaniteRenderer` 当前最多 64 个类型（`NANITE_MAX_TYPES`）。因此“组件模板 + 参数变体”必须共享类型：同模板同参数 = 同类型多实例；需要随机差异时优先用每实例的缩放 / 朝向 / 染色（M37），仅在需要不同几何形态时生成少量变体并控制类型数。

### 3.3 树组件参数（TreeParams 草案）

| 参数 | 类型 / 范围 | 默认 | 说明 |
| --- | --- | --- | --- |
| `seed` | seed | 20260618 | 形态随机种子，决定枝干摆动、叶片分布 |
| `height` | 3.0–8.0 m | 4.4 | 树高 |
| `trunkRadius` | 0.15–0.45 m | 0.29 | 树干基部半径（含根部外扩） |
| `trunkSway` | 0–0.4 | 0.1 | 主干弯曲幅度 |
| `branchCount` | 3–12 | 7 | 主枝数量 |
| `branchLength` | 0.8–2.5 m | 1.55 | 主枝基准长度（带种子抖动） |
| `branchUp` | 0.1–0.8 | 0.46 | 主枝向上倾角分量 |
| `twigCount` | 0–4 | 3 | 每根主枝的细枝数 |
| `twigLength` | 0.3–1.0 m | 0.72 | 细枝基准长度 |
| `leafDensity` | 0–1 | 1.0 | 细枝末端叶片卡片的密度倍率 |
| `fillerLeaves` | 0–260 | 140 | 树冠填充叶片数量 |
| `leafSize` | 0.2–0.6 m | 0.45 | 叶片卡片尺寸 |
| `crownRadius` | 0.8–3.0 m | 1.75 | 树冠水平半径 |
| `crownHeight` | 0.6–2.4 m | 1.35 | 树冠垂直半径 |
| `leafColor` | color | `#6fa33a` | 叶片染色（实例/模板层） |
| `barkColor` | color | `#6b4a2f` | 树皮染色 |

参数变化会改变生成几何时，使用新的缓存变体；参数只影响颜色 / 缩放时，应走实例属性或运行时 uniform，不重新生成 DAG。

## 4. 场景编辑器层演进

现有 `src/editor/SceneEditor.ts`、`TransformGizmo.ts`、`CommandHistory.ts`、`sceneDocument.ts` 与 demo 30 是可复用的底座，但专业编辑器需要从“单页演示”升级为“组件 + 资产库 + 检查器”的工作流。

### 4.1 编辑器界面分区

- **左栏 · 资产库**：分类（植被 / 岩石 / 建筑 / 地形 / 灯光…）、模板卡片与缩略图、搜索、拖拽到视口放置；显示模板版本与参数数量。
- **左栏 · 场景树**：分组、可见性、锁定、重命名、多选、组件实例（显示模板名 + 参数变体标记）、地形与灯光。
- **中栏 · 视口**：相机轨道 / 飞行、网格与吸附、gizmo（平移 / 旋转 / 缩放）、地形贴合放置、框选 / 刷选（scatter brush）、组件实例选中高亮、性能 HUD（簇 / 三角形 / GPU 耗时）。
- **右栏 · 属性检查器**：
  - 变换：位置 / 旋转 / 缩放 / 地形贴合开关；
  - 组件参数：由模板 `ParamSpec` 自动生成滑杆 / 数字 / 颜色 / 种子控件，修改触发重建变体并写入撤销命令；
  - 材质与散布：颜色染色、随机旋转 / 缩放范围、LOD 阈值（`tau`）、阴影开关；
  - Nanite 统计：变体数、类型数、实例数、当前切面簇 / 三角形。
- **顶栏**：编辑 / 播放切换、保存 / 加载场景 JSON（v2）、重置、导入资产、导出应用 / 截图 / 序列、后端选择。
- **底部**：时间轴或刷选参数条（密度、半径、随机种子、笔刷形状）。

### 4.2 编辑操作与命令

- 放置组件：点击或拖拽资产卡片到视口 → 射线命中地形 `Terrain.raycast` / `getHeightAt` 贴地（或按住 Shift 自由放置）→ 生成 `AddComponentCommand`。
- 批量散布：刷选笔刷在半径内按密度和种子生成实例（显示预览环），一次笔画提交一条批量命令，可整体撤销；支持擦除笔刷。
- 参数编辑：检查器控件按 `ParamSpec` 生成，滑杆即时预览（拖动中重建缓存变体），提交时合并为一条 `UpdateComponentParamsCommand`。
- 变换与多选：复用 `TransformGizmo`，多选时对整体施加变换；地形贴合开关与吸附步进。
- 撤销 / 重做：复用 `CommandHistory`，确保批量放置、参数重建、删除、可见性、地形雕刻全部可撤销；命令需正确处理缓存变体的引用计数。
- 场景文档 v2：在 `sceneDocument.ts` 增加 `ComponentNodeDocument { templateId, templateVersion, params, position, rotationY, scale, tint, ... }`，v1 文档仍可加载；加载时若模板版本不匹配，按当前模板重建参数变体并提示。

### 4.3 与引擎渲染的衔接

编辑器渲染层通过 `EditorStage` 聚合：

- 普通网格 / 地形 / 灯光：复用现有 `Scene` 与 `Renderer`。
- 组件实例：由一个 `NaniteComponentLayer` 管理，维护实例列表与变体缓存；每帧（或实例 dirty 时）将分组的 `types / instances` 交给 `NaniteRenderer`，与地形、阴影、后处理共用同一个 `Renderer`。
- 预览与播放共用同一场景组装函数 `buildRuntimeScene(document, library, device)`，保证编辑器所见即所得。

## 5. 应用产出层

- **运行时组装器**：`createComponentApp(container, sceneDocument, assetBundle)`，作为独立入口替代在业务代码中手写场景。
- **静态导出**：导出 `scene.json` + 资产包（预烘焙 `.wgnm` / 纹理 / 缩略图）+ 最小运行时（库 ESM 构建），可直接部署为静态站点；后续提供 Vite 插件或 CLI。
- **视频出片**：复用 `renderSequence` / `Timeline` / `CameraPath`，场景文档驱动离线渲染。
- **模板市场 / 资产包格式**：`asset-manifest.json` 描述模板 id / 版本 / 参数 Schema / 资产文件哈希，支持内置资产与后续导入资产混用（M39 已落地：`ComponentAssetManifest` + `bakeComponentAssets` / `loadPrebakedTemplates`，demo 40 使用）。

## 6. 分阶段实施路线与验收

### M36 · 树组件模板与组件素材库基座（已完成，2026-12-18）

- [x] 将 `scripts/naniteModelBuilder.ts` 的树生成逻辑迁入 `src/components/tree/`，导出 `TreeParams`、默认参数、`ParamSpec` 列表、`buildTreeComponent(params)`（含纹理 / 掩码 / 包围体 / 统计）；`scripts/build-nanite-model.mjs` 改为调用同一实现，保持 `tree.wgnm` 产物兼容（解码后的顶点 / 索引 / 元数据数组与旧版完全一致，仅 JSON 头的生成耗时字段不同）。
- [x] 新增 `src/components/types.ts`、`params.ts`、`library.ts`：`ComponentTemplate`、`ComponentInstance`、`ComponentLibrary`、参数哈希与变体缓存、`buildNaniteScene`。
- [x] 新增 Demo 38（树组件素材库）：实时调整树参数（高度、主干半径、主枝数、细枝数、叶片数量 / 尺寸、树冠半径、种子、染色）预览单棵与多实例，展示“同一模板 + 参数变体 → 大量实例”的 GPU 驱动渲染与统计。
- [x] 单测覆盖：参数默认值 / 范围、确定性种子、参数变化导致几何统计变化、缓存命中与变体去重、`buildNaniteScene` 类型 / 实例打包与 64 类型上限校验（`tests/components.test.ts` 14 例，全套 51 文件 / 589 例）。
- [x] 验收：`tsc` / `vitest` / `build` + 无头 Chrome WebGPU / `?backend=webgl` 验证（Demo 38 14 个快照 + Demo 37 回归 + 全量 76 次页面加载）。

实现要点：
- `ComponentLibrary.buildNaniteScene(instances, options)` 先按 `templateId + 完整参数` 分组，超过 `NANITE_MAX_TYPES`（64）在构建任何变体前抛英文错误；每个变体对应一个 `NaniteTypeSource`（`barkLayer = leafLayer = 变体序号`、`color: [1, 1, 1]`，染色烘焙进变体纹理层，`height` 取模板结果）；实例按输入顺序打包并写入 `user: 0`；传入 `device` 时创建 2d-array GPU 纹理，传入 `textures` 时校验层数匹配；有变体与纹理时返回 `rendererOptions`。
- Demo 38 场景模式：`single`（1 实例）、`grove`（48 实例，抖动 7×7 网格，中心留空）、`forest`（120 实例，由基准参数确定性派生 4 个变体各 30 实例）；参数面板由 `TREE_PARAM_SPECS` 自动生成（`#param-<key>` / `#value-<key>`，140 ms 防抖），重复参数命中缓存、切换模式复用已有变体；WebGPU 下可切换 CPU 切面对照（每变体 `dagCut` + `InstancedMesh`，仅树皮，实例色乘树皮基础色）；WebGL 2 固定 CPU 路径。
- 实测参考数据：WebGPU 林地默认 48 实例 / 1 变体，源 144 簇 / 3,278 三角形，阈值 2 px 选中约 1562 簇（树皮 1370 / 叶片 193）/ 43,278 三角形，切面块 54，贡献实例 48；高度改 6.2 触发新变体（约 337 ms），仅改树皮颜色复用几何缓存（约 3.7 ms、源三角形不变）；阈值 8 px 选中 1507 簇 / 23,468 三角形；单棵模式命中缓存（`cacheHits` +1，相机距离 12.36）；森林 120 实例 / 4 变体（基准变体复用）选中 3666 簇 / 55,934 三角形，构建约 982 ms；WebGL 2 林地 29 簇 / 486 三角形、森林 4 变体 122 簇 / 1,908 三角形（仅树皮），零控制台错误与警告。

### M37 · 动态场景与场景文档 v2（已完成，2026-12-18）

- [x] `packNaniteData` 实例布局扩展为每实例 3 个 vec4（`a = (x, y, z, scale)`、`b = (cos yaw, sin yaw, type, user)`、`c = tint rgb`），新增 `packNaniteInstances(types, instances)` 只重打包实例表；`NaniteInstanceSource` 增加 `tint?: [r, g, b]`（默认白），`ComponentLibrary.buildNaniteScene` 将 `ComponentInstance.tint` 传入 GPU 实例，WGSL 渲染阶段把 `tint` 乘入树皮 / 叶片反照率，阴影与可见性逻辑不变。
- [x] `NaniteRenderer` 增加 `setInstances(instances)`：复用已上传的 DAG / 纹理 / 管线，只重建实例缓冲、CPU 分块与相关 bind group（增量实例更新）；`packNaniteData` / 构造函数保持兼容。`ComponentInstance` 增加可选 `templateVersion` 记录创建时模板版本。
- [x] `sceneDocument` v2：`SCENE_DOCUMENT_VERSION = 2`，新增 `ComponentNodeDocument`（`templateId`、`templateVersion`、`position`、`rotationY`、`scale`、`tint`、`params`、`id` / `name` / `tags`）与 `componentInstanceToDocument` / `componentInstanceFromDocument`；`serializeScene` 支持 `options.components`，`deserializeScene` 兼容 v1 与 v2 并返回 `components`；保留 v1 普通节点 / 地形 / 灯光 / 相机读取路径。
- [x] 新增 `src/components/scatter.ts`：`sampleTerrainHeight` / `snapPositionToTerrain` / `snapInstanceToTerrain`（支持 `Terrain.getWorldHeightAt` 或 `(x, z) => y` 回调）、确定性种子随机散布 `scatterPlacements`（圆环范围、最小间距拒绝采样、缩放 / 朝向范围、染色抖动、地形贴合）与 `scatterComponentInstances`（按 `paramsVariants` 轮转分配变体并创建实例）。
- [x] 新增 `src/components/runtime.ts` 的 `buildRuntimeScene(document, library, device, options?)`：统一反序列化场景节点 + 组件实例，调用 `buildNaniteScene` 创建纹理数组与 `NaniteRenderer`（WebGPU）或返回 CPU 组装数据（WebGL），模板版本不匹配时记录英文警告并按当前模板重建；返回 `scene` / `components` / `componentScene` / `nanite` / `textures` / `warnings` / `destroy()`。
- [x] Demo 38 升级：地面改为平缓起伏 `Terrain` 并按地形高度贴地放置；新增自定义 / 加载模式、实例选择、添加树、删除选中树、随机散布 12 棵、保存场景 JSON（写入文本框并下载）与加载 JSON（文本框 / 文件）；同变体增删走 `nanite.setInstances()` 轻量更新（状态显示 `instances`），变体集合变化才完整重建（`full`）；WebGL 2 CPU 路径同步支持。
- [x] 单测：扩展 `tests/nanite-gpu.test.ts`（12 float 实例布局、默认 / 指定 tint、`packNaniteInstances` 校验）、`tests/scene-document.test.ts`（v2 组件节点往返、v1 兼容、错误版本 / 非法组件字段）、新增 `tests/components-runtime.test.ts`（确定性散布、最小间距、地形贴合、变体分配、`buildRuntimeScene` 组装 / 版本警告 / 销毁）；同步更新既有测试断言。
- [x] 验收：`tsc` / `vitest` / `build` + 无头 Chrome 验证 Demo 38 WebGPU 与 `?backend=webgl`（增删 / 散布 / 保存加载 / 地形贴合 / 实例轻量更新），Demo 37 回归与全量 demo 双后端回归。

实现要点：
- 实例表每实例 12 float；`packNaniteInstances(types, instances)` 校验类型索引与 tint（三个有限数，缺省 `[1, 1, 1]`），返回 `{ data, instanceCount, maxHeight }`；WGSL 顶点拉取把 `c.xyz` 作为 `tint` 插值到片元，树皮 / 叶片片元做 `tex.rgb * rp.colors[ty].rgb * in.tint`，阴影视图不变。`NaniteRenderer.setInstances` 重新打包实例缓冲、CPU 分块与实例绑定组，更新 `info.instanceCount / chunks / maxHeight`，销毁旧实例缓冲，DAG / 纹理 / 管线 / 计数器均复用。
- 场景文档 v2 校验英文错误（如 `component "<id>" scale must be a positive number`、`templateVersion must be an integer >= 1`、`params.<k> must be a number, string or boolean`、`tags must be an array of strings`、`tint must be an array of three finite numbers`）；v1 文档缺少 `components` 时按空数组处理；`nodes` 或组内嵌套的 `component` 节点按顺序收集到 `components`。
- `scatterPlacements` 使用 mulberry32 确定性随机、圆环 `sqrt(inner² + (outer² − inner²) * u)` 采样与 `minSpacing` 拒绝采样（默认 64 次尝试），支持缩放 / 朝向范围、固定 tint 或乘法 `tintJitter`、地形贴合与 `yOffset`；`scatterComponentInstances` 支持 `paramsVariants` 轮转并合并 `params` 覆盖。`buildRuntimeScene` 返回 `{ deserialized, scene, components, componentScene, nanite, textures, warnings, destroy() }`，`destroy()` 幂等，构造失败时回收纹理与场景；模板版本不匹配警告形如 `Component instance "grove-1" references template "tree" v2, but v1 is registered; rebuilt with the current template.`。
- 实测参考数据（无头 Chrome，2026-12-18）：Demo 38 WebGPU 初始林地 48 实例 / 1 变体，地形高度 2.164，阈值 2 px 选中约 1558 簇（树皮 1363 + 叶片 195）/ 43,448 三角形，8 px 约 1411 簇 / 20,364 三角形；添加（49）/ 删除（48）/ 首次散布（60，单变体）与同变体删除（59）均走 `instances` 轻量更新且 `builds` 不变；参数高度改 5.5 后仅对新增 / 新散布实例生效，新变体触发 `full` 重建（60 → 61 实例 / 2 变体 / 2 类型，构建 1 → 2 次），删除唯一新变体实例回到 1 变体 / 60 实例仍 `full`（复用既有构建，不新增 `builds`）；第二次散布因当前高度 5.5 生成第二变体（71 实例 / 2 变体 / 2 类型，`full`，构建命中缓存仍为 2 次）。保存 JSON v2 含 71 个组件（全部 `type:'component'`、`templateVersion: 1`、带 tint 与参数覆盖）与地形节点（33×33、100×100、heightScale 3、2×2 分块、2 级 LOD、lodDistances [42]、skirt 0.35、`colorAt: null`、Lambert、高度 base64 长度 5808），加载恢复 71 实例 / 2 变体 / 地形高度与相机距离 32.15；模板版本不匹配记录 1 条警告且按 v1 重建；非法 `scale: 0` 与畸形 JSON 保留当前场景并显示错误，随后有效加载清除错误；文件加载 10 实例正常；切回 grove / single / forest 预设恢复基础地形与相机并重新 GPU 统计回读；CPU 切面对照与切回 GPU 正常。WebGL 2 路径 48 → 49 → 48 → 60 → 61（2 变体、2 次构建），仅树皮 CPU 切面（如 61 实例 / 2 变体 61 簇 / 940 三角形），保存加载 / 版本警告 / 文件加载 8 实例 / 预设切换全部正常；两后端零控制台错误与警告。
- 回归：Demo 37 WebGPU 61 实例 / 1 类型、2 px 约 1973 簇（1772 + 201）/ 48,156 三角形、8 px 1831 簇 / 26,164 三角形、CPU 对照 29 簇 / 364 三角形；WebGL 61 实例 29 簇 / 488 三角形、8 px 29 簇 / 364 三角形；全量 demo 01–38 默认 + `?backend=webgl` 共 76 次页面加载全部通过且零控制台错误与警告。

### M38 · 专业场景编辑器 v1（已完成，2026-12-18）

- 在三层架构上构建专业编辑器（保留 demo 30 通用编辑器，新增独立应用页 `demo/39-component-editor`）：资产库拖放、场景树多选、参数检查器自动生成、刷选种树、gizmo、撤销重做、保存加载、性能 HUD。
- 组件变体缓存与缩略图；目标：一个场景内数百至数千棵树流畅编辑与预览。

计划与清单：

- [x] `src/components/thumbnail.ts`：纯 CPU 缩略图渲染 `renderComponentThumbnail(result, options?)`——基于 `dagCut` 固定误差切面（或低成本粗切）、读取树皮 / 叶片平均颜色、正交投影 + 面法线明暗 + 深度排序三角形光栅化，输出确定性 RGBA 像素（默认 96×96，尺寸校验 16..256）；从 `components/index.ts` 导出。
- [x] `src/editor/ComponentEditor.ts`：无 DOM / GPU 依赖的组件编辑器控制器（可 Node 单测），组合 `CommandHistory`、`TransformGizmo`、`ComponentLibrary`、`Scene`、`Camera`、`Raycaster`：
  - 选择：单选 / Ctrl 切换 / Shift 区间多选 / 全选 / 清空，选中集合同步 gizmo 代理对象；
  - 拾取：`pickInstance(camera, ndcX, ndcY)` 以变体 `bounds` 构造竖直圆柱近似射线命中；
  - 放置：`placeInstance(templateId, position, { snap, ... })` 贴地并记录单条添加命令；
  - 变换：`setTransformMode` / gizmo 悬停与拖拽，拖拽实时预览、结束提交一条多选变换命令；`setSelectedTransform` 支持精确数值与多选整体位移 / 旋转 / 缩放；`snapSelectedToTerrain`；
  - 参数：`setSelectedParams` 实时预览 + 提交合并为一条命令，只保存相对模板默认值的稀疏覆盖；`setSelectedTint`；
  - 批量：`beginTransaction` / `previewInstances` / `commitTransaction` / `rollbackTransaction`；`scatterAt`（确定性、支持参数变体轮转、一次调用一条批量命令）、`eraseAt`（半径擦除、可撤销）、`duplicateSelected`、`deleteSelected`、`setSelectedName`；
  - 文档：`serialize(options?)` 输出 v2 文档（排除 gizmo / 辅助对象），`adoptScene(scene, terrain, instances)` 切换加载后的运行时场景并重置历史。
- [x] 新增 `src/index.ts` 导出 `ComponentEditor` 与相关类型；`components/index.ts` 导出缩略图模块。
- [x] 新增 `demo/39-component-editor`：三栏专业编辑器（中文 UI），复用 M37 的 `buildNaniteScene` / `setInstances` 轻量更新与 WebGL 2 CPU 切面回退：
  - 顶栏：移动 / 旋转 / 缩放 / 刷选，撤销 / 重做 / 删除 / 复制，保存 JSON（下载）/ 加载 JSON（文件）/ 重置 / 批量压力（600 棵），编辑 / 播放切换，后端选择；
  - 左栏：资产库（搜索、模板卡片含缩略图 / 版本 / 参数数、点击或拖拽到视口放置）；场景树（地形 / 灯光信息 + 组件实例行，模板名与变体徽标，Ctrl / Shift 多选）；变体缩略图缓存面板；
  - 中栏：轨道相机、视口叠加性能 HUD（FPS、帧耗时、实例 / 变体 / 类型、选中切面簇与三角形、更新路径与构建耗时、缓存命中）、选中实例高亮环、刷选预览环、拖放落点（Shift 自由放置）、左键刷选 / 擦除笔画（一次笔画一条撤销命令）、右键平移；
  - 右栏：检查器——位置 / 旋转 / 缩放、贴地、名称、染色；按 `ParamSpec` 自动生成的参数控件（滑杆 / 数字 / 颜色 / 种子 / 布尔 / 下拉，拖动即时预览提交合并）；LOD 阈值与实例阴影开关；Nanite 统计（变体 / 类型 / 实例 / 切面簇 / 三角形）；
  - 底栏：刷选参数条（散布 / 擦除、密度、半径、最小间距、缩放范围、染色抖动、种子）；
  - 保存 / 加载 JSON v2、模板版本不匹配警告、非法文档保留当前场景并报错。
- [x] `tests/component-editor.test.ts`：缩略图确定性 / 尺寸 / 内容非空；放置贴地与撤销重做；多选与 gizmo 变换；散布确定性 / 唯一 id / 单条命令撤销；擦除；参数稀疏覆盖与变体键变化、实时预览事务提交 / 回滚；染色、复制、删除、序列化 v2（排除辅助对象）、拾取、`adoptScene`。
- [x] 验收：`npx tsc --noEmit`、`npx vitest run`、`npm run build`；无头 Chrome 验证 Demo 39 WebGPU 与 `?backend=webgl`（资产放置、拖放、场景树多选、gizmo 拖拽、刷选笔画单命令撤销、擦除、参数滑杆实时预览与撤销、变体缩略图、批量 600 棵与切面统计、保存 / 加载 / 警告 / 非法输入、编辑 / 播放切换、截图）；Demo 37 / 38 回归；全量 demo 01–39 双后端回归；更新 README / architecture / memory 并清理临时文件与进程。

实现要点：

- `renderComponentThumbnail(result, options?)`：`size` 默认 96（整数 16..256）、`error` 为有限数 ≥ 0（默认 0 即最细切面），非法值抛英文错误；`dagCut(result.dag, error)` 取树皮 + 叶片三角形，固定偏航 0.62 / 俯仰 0.16 正交投影并按包围盒适配居中（留 6% 边距）；光照用面法线点积（0.34..1.0 明暗），逐像素采样树皮 / 叶片纹理（叶片按 alpha 混合并跳过 `a ≤ 0.01`），深度缓冲仅在 `srcA > 0.5` 时写入，背景默认全透明；输出 `{ size, pixels }` RGBA（行从上到下），确定性可重复。
- `ComponentEditor`：变更回调 `onChange(reason)`（`selection / preview / commit / undo / redo / adopt / mode / helper`）；实例深拷贝克隆；参数默认以模板 `ParamSpec` 规范化并通过 `sanitizeParamOverrides` 仅保存与默认值不同的稀疏覆盖；`variantKeyFor` / `buildInstance` 复用 `ComponentLibrary.variantKey` / `build`（键 `${templateId}@${version}#${hash}@${textureSize}`）；`placeInstance` 默认 `snap: true`（有地形源时贴地）、命令标签 `Add <模板名>`；`duplicateSelected` 命名 `${baseName} copy`、命令标签 `Duplicate N instance(s)`；`scatterAt` 命令标签 `Scatter N <模板名>`、`eraseAt` 命令标签 `Erase N instance(s)`（均支持 `live` 预览）；`serialize` 排除 gizmo / proxy / helper；`adoptScene` 将 gizmo / proxy / helper 迁移到新场景、清空历史并重新同步选择与代理。
- Demo 39：保留 `demo/30-scene-editor` 不动，新增独立页面；编辑态变体集合不变时调用 `nanite.setInstances()` 走 `instances` 轻量更新，变体集合变化走 `full` 重建（命中变体缓存）；加载 JSON 与进入播放预览均经 `buildRuntimeScene` 组装（`load` / 播放 runtime），播放为只读预览；变体缩略图由 `renderComponentThumbnail`（背景 `[14, 17, 24, 255]`）转 canvas 缓存为 PNG data URL，资产库与变体面板共用；WebGL 2 固定 CPU 切面，按误差 `max(0.002, threshold × 0.035)` 每变体 `dagCut` 合并树皮 + 叶片，把树皮 / 叶片色烘焙进顶点色、实例色只承载 tint，材质 `LambertMaterial({ cullMode: 'none' })` 支持双面法线翻转；状态 `dataset`（`#status`）包含 `backend / editMode / playMode / tool / transformMode / brushMode / brushShape / instances / variants / types / selectedCount / activeId / selectedIds / selectedTemplate / selectedVariantKey / selectedName / selectedParams / selectedVariants / selectedClusters / selectedTriangles / selectedBarkClusters / selectedLeafClusters / selectedBarkTris / selectedLeafTris / selectedEstimateError / cutClusters / cutTriangles / cutBarkClusters / cutLeafClusters / cutBarkTris / cutLeafTris / cutReady / items / contributingInstances / statsReadbacks / threshold / tau / mode / webgpu / shadow / updatePath / buildMs / revision / undoDepth / redoDepth / undoLabel / redoLabel / cacheVariants / builds / cacheHits / evictions / variantKeys / thumbnails / assetThumbReady / terrainSnapped / terrainAttached / terrainHeight / docVersion / saveCount / loadCount / loadWarningCount / loadWarnings / loadError / placedCount / dragDropCount / bulkCount / brushStrokes / brushErased / treeLocked / groupLocked / terrainVisible / lightsVisible / componentsVisible / playInstances / playNanite / playStatsReadbacks / playBuildMs / sceneMessage / dropTarget / fps / frameMs / ready`，`body.dataset` 含 `backend / editMode`。
- `tests/component-editor.test.ts` 14 例：缩略图确定性 RGBA / 背景 / 尺寸选项与 `size` / `error` 校验；放置贴地实例并记录撤销 / 重做命令；单选 / Ctrl 切换 / Shift 区间 / 全选与 gizmo 代理挂载；单选与多选检查器变换按增量应用；gizmo 代理平移 / 缩放拖拽提交单条命令并同步代理；选中实例贴地并清理失效选择；稀疏参数覆盖与实时预览事务；染色 / 改名 / 复制 / 删除与撤销；`scatterAt` 确定性贴地散布与单条批量撤销命令；`live` 刷选笔画与 `live` 擦除提交为单条撤销命令；沿相机射线按变体包围盒近似拾取；序列化 v2 组件并排除 helper、`adoptScene` 接管运行时场景；`setInstances` 整体替换为单条可撤销编辑。
- 实测参考数据（无头 Chrome，2026-12-18）：Demo 39 WebGPU 初始 48 实例 / 1 变体 / 1 类型，2 px 下 1507 簇（树皮 1289 + 叶片 218）/ 49,608 三角形，items 62、贡献实例 48、构建 4.7–4.8 ms、16 项参数行、1 张变体缩略图（PNG）；资产点击放置 49 实例（贴地 y 2.59、撤销 `Add 树`、变体 `tree@1#0bee200d@64`），拖放贴合与 Shift 自由放置（deltaY 2.6、`dragDropCount` 2）；场景树 Ctrl / Shift 多选、组折叠 / 显隐 / 锁定门控（锁定后批量 / 复制 / 删除 / 名称 / 参数禁用、资产禁拖、锁定刷选提示“组件已锁定或隐藏，无法刷选。”）；检查器改名“主树 Beta”、X 8.5（Move）、旋转 45°（Rotate）、缩放 1.25（Scale）、染色 `#ffaa33`；参数 height 4.4 → 5.4 实时预览（变体键 `0bee200d` → `a5c65560`、变体 2、不写历史）→ 提交 `Edit params` → 撤销回 1 变体 / 4.4 → 重做回 5.4；复制 `主树 Beta copy` / 删除 / 撤销；gizmo 平移（y 2.59 → 1.53）、旋转（45° → 56.6°）、缩放（1.25 → 1.68）且相机不动；刷选单笔画 +63 棵（51 → 114）为单条撤销 / 重做，擦除 62 棵（`Brush erase 62 instances`）可撤销恢复 114，Escape 取消不产生历史；变体缩略图面板 5 张（0bee 71、a5c6 1、e3c2 14、51d0 14、16f5 14）均为 PNG data URL，点击选中对应变体实例；批量 600 棵后 714 实例 / 5 变体 / 5 类型，2 px 下 13,533 簇（树皮 12,223 + 叶片 1,310）/ 353,078 三角形（树皮 139,552 + 叶片 213,526），items 567、贡献实例 447、构建 5.0 ms、fps 60、cacheHits 178；阈值 2 → 4 px 切面 353,078 → 252,664 三角形；阴影切换重建 8.0 ms；保存 JSON v2（714 组件、1 地形节点、3 灯光、418,060 字节）、重置回 48 实例 / 1 变体 / 撤销深度 0、文本加载 714 / 5 变体、文件加载（`loadCount` 2）、模板版本警告（`grove-1` 模板 v99 → v1 重建并显示警告横幅）、非法 JSON 与非法文档保留 714 实例并报错、恢复加载 714 实例；播放预览经 `buildRuntimeScene` 组装 714 实例 / 5 变体（`playNanite = true`、构建 9.8–12.0 ms、GPU Compute 只读预览），退出恢复正常。WebGL 2 同流程全部通过：初始 CPU 切面 34 簇（树皮 29 + 叶片 5）/ 1020 三角形，批量 714 实例 / 5 变体下 179 簇（树皮 155 + 叶片 24）/ 4992 三角形，阈值 4 px 时 3082 三角形，播放预览 `playNanite = false`（CPU 切面 179 簇 / 4992 三角形，构建 9.2 ms），截图确认树皮与叶片均正常渲染；两后端零控制台错误与警告。
- 回归：Demo 37 WebGPU / WebGL 2 与 Demo 38 WebGPU / WebGL 2 均正常；全量 demo 01–39 默认 + `?backend=webgl` 共 78 次页面加载全部通过且零控制台错误与警告。

### M39 · 资产管线与导入转换（已完成，2026-12-19）

计划与清单：

- [x] 流式加载与压缩：`src/core/nanite/model.ts` 导出 `decodeNaniteModelPart(header, bytes, dataStart, 'coarse' | 'full')`；新增 `src/core/nanite/stream.ts`——`NaniteModelStreamDecoder`（任意分块 `push`：前缀 → JSON 头 → 粗模段即回调 `onCoarse` → 完整段回调 `onFull`；`finish()` 校验完整，不足抛英文错误）与 `readNaniteModelStream(source, callbacks)`；新增 `src/core/offline/gzip.ts`——基于 `CompressionStream('gzip')` / `DecompressionStream('gzip')` 的 `gzipBytes` / `gunzipBytes`；均由 `src/index.ts` 导出。
- [x] 模型导入 `src/components/import/`：
  - `mesh.ts`：`ImportedMesh` / `ImportedMeshStats`、平滑法线、包围盒与统计、卡片 / 索引校验、`finalizeImportedMesh`；
  - `obj.ts`：`parseObjMesh(text | bytes)` 子集（`v` / `vt` / `vn` / `f`，支持 `v`、`v/vt`、`v//vn`、`v/vt/vn`、负索引、多边形扇形三角化、`o` / `g` 命名；缺失法线按位置焊接平滑计算、缺失 UV 补 0，严格英文错误）；
  - `gltf.ts`：`convertGltfToMesh(source, options?)` 支持 `.gltf` JSON 字符串 / 对象与 `.glb` 二进制（复用 `isGLB` / `parseGLB`）、`options.buffers` / data URI base64 / GLB 二进制段 / `resolveBuffer`、访问器复用 `readAccessorFloats` / `readAccessorIndices`、节点层级矩阵或 TRS 世界变换烘焙（非均匀缩放法线逆转置、负行列式翻转绕序）；`alphaMode` 为 `MASK` / `BLEND` 的 TRIANGLES 图元按四顶点叶片卡片（`vpl = 4`）转为叶子，其余为固体树皮网格；`baseColorFactor` 转为 sRGB 十六进制提示色；
  - `component.ts`：`ImportedComponentParams { color, leafColor }`、`IMPORTED_COMPONENT_PARAM_SPECS`、`createImportedComponentTemplate({ id, name?, category?, description?, version?, source, color?, leafColor? })`（按 `textureSize` 缓存几何，颜色变化只重染纹理）、`buildImportedComponent`、`buildImportedModel`（完整 DAG + 根簇粗模 → `.wgnm`）；`core/nanite/build.ts` 增加 `buildCoarseDagFromNanite(full, targetTriangles?, id?)` 供 `.wgnm` 粗模与资产烘焙复用。
- [x] 内置模板扩展：`src/components/procedural.ts`（确定性随机、3D 值噪声 / fbm、向量与管状网格辅助）与
  - `src/components/rock.ts`：`RockParams` / `ROCK_DEFAULT_PARAMS` / `ROCK_PARAM_SPECS` / `buildRockComponent` / `rockComponent`（二十面体细分 + 种子噪声位移 + 底面压平贴地 + 平滑法线 + 程序化岩石纹理，纯树皮 DAG）；
  - `src/components/bush.ts`：`BushParams` / `BUSH_DEFAULT_PARAMS` / `BUSH_PARAM_SPECS` / `buildBushComponent` / `bushComponent`（短弯曲管状茎干 + 椭球树冠叶片卡片 + 叶片掩码）；
  - `src/components/grass.ts`：`GrassParams` / `GRASS_DEFAULT_PARAMS` / `GRASS_PARAM_SPECS` / `buildGrassComponent` / `grassComponent`（垫状根部实体 + 叶片形状 alpha 卡片簇，双面叶片管线 + 覆盖率掩码）；模板对颜色参数分别做几何缓存，接入 `src/components/index.ts` / `src/index.ts`。
- [x] 资产包与预烘焙 `src/components/assets.ts`：`COMPONENT_ASSET_MANIFEST_FORMAT` / `COMPONENT_ASSET_MANIFEST_VERSION`、`ComponentAssetManifest` / `ComponentTemplateEntry` / `ComponentAssetVariantEntry`（`key`、`templateId`、`templateVersion`、`params`、`paramsHash`、`textureSize`、`modelFile` / `barkFile` / `leafFile` / `thumbnailFile`、原始 / 存储字节数、`modelHash`（FNV-1a）、`compression`、`stats`、`height`、`bounds`）、`fnv1aHex`、`bakeComponentAssets(requests, { textureSize?, thumbnailSize?, compress?, prefix?, thumbnailBackground?, generator?, generatedAt? })`（完整 DAG + `buildCoarseDagFromNanite` 粗模编码 `.wgnm`、RGBA 纹理层、`renderComponentThumbnail` + `encodePng` 缩略图、可选 gzip 压缩、生成 manifest，全部返回 `{ manifest, files, manifestFile }`）、`serializeComponentAssetManifest`、`loadPrebakedTemplates(manifest, readFile)`（读取 / 解压 / 哈希校验 / 解码 `.wgnm` 与纹理，还原为 `ComponentTemplate[]`，`build` 按参数哈希 + 纹理尺寸命中预烘焙变体，缺失抛英文错误）。
- [x] 离线 CLI：`scripts/assetPipeline.ts`（经 Vite SSR 加载的薄逻辑层：`bakeDemoAssets(outDir)` 批量烘焙 tree / bush / rock / grass 多变体与由 OBJ 导入的 crystal，含 gzip 压缩、缩略图与 manifest；`convertModelFile(inputPath, outputPath, options?)` 单模型转换）＋ `scripts/build-assets.mjs`（`npm run build:assets`，写入 `demo/40-asset-pipeline/assets/`）＋ `scripts/convert-model.mjs`（`npm run convert:model -- <input.obj|.gltf|.glb> <output.wgnm>`）＋ 示例模型 `demo/40-asset-pipeline/crystal.obj`。
- [x] 新增 Demo 40 `demo/40-asset-pipeline`（中文 UI，双后端）：
  - 顶栏：标题、后端选择、状态说明；
  - 左栏：manifest 模板 / 变体卡片（PNG 缩略图、参数哈希、簇 / 三角形统计、模型原始 / 压缩字节与压缩率），点击切换当前变体；
  - 中栏：轨道相机视口，预烘焙模板（树 / 灌木 / 岩石 / 草 / 导入水晶）经 `loadPrebakedTemplates` → `ComponentLibrary` → `buildNaniteScene` 渲染（WebGPU 走 `NaniteRenderer`，WebGL 2 走 CPU 切面合并树皮 + 叶片 + `InstancedMesh`），阈值滑杆、自动旋转、性能 HUD；
  - 右栏：① 预烘焙变体信息与“流式加载 .wgnm”（`fetch` + `readNaniteModelStream` 按块显示字节进度、头解析、粗模与完整段完成时间 / 簇数）；② 导入模型（OBJ 文本框 / `.obj` / `.gltf` / `.glb` 文件、示例 OBJ）→ `parseObjMesh` / `convertGltfToMesh` → `createImportedComponentTemplate` 注册并追加实例重建场景，显示导入统计、缩略图与“下载 .wgnm”；
  - 状态 dataset（`#status`）：`ready / backend / webgpu / templates / variants / manifestVersion / instances / types / clusters / triangles / barkClusters / leafClusters / selectedTemplate / selectedVariantKey / modelBytes / modelGzipBytes / compression / streamState / streamProgress / streamCoarseMs / streamFullMs / streamCoarseClusters / streamFullClusters / streamBytes / streamError / importSource / importError / importBarkTris / importLeafTris / importClusters / importTriangles / importTemplates / importInstances / importModelBytes / buildMs / threshold / tau / mode / statsReadbacks / fps / frameMs`。
- [x] 测试 `tests/asset-pipeline.test.ts`：OBJ 解析（各面格式、负索引、多边形、缺法线 / UV、非法输入）；glTF 转换（内联 JSON + base64 buffer、TRS / 矩阵与层级、非均匀缩放法线、负行列式绕序、`alphaMode` 叶片卡片、GLB、缺 buffer 错误）；导入组件模板（颜色变体复用 DAG、统计、`.wgnm` 往返）；岩石 / 灌木 / 草模板参数规范化、确定性、DAG 与缓存；资产包烘焙（manifest、哈希、缩略图 PNG、gzip 往返、预烘焙模板命中与缺失报错）；`.wgnm` 流式解码（随机分块 / 逐字节、粗模先于完整、截断报错）；`gzipBytes` / `gunzipBytes`。
- [x] 验收：`npx tsc --noEmit`、`npx vitest run`、`npm run build`；`npm run build:assets` 成功生成资产包；无头 Chrome 验证 Demo 40 WebGPU 与 `?backend=webgl`（manifest 加载、模板 / 变体选择、缩略图、流式加载进度与粗 / 全事件、OBJ / glTF 导入加入场景、下载 `.wgnm`、双后端截图）；Demo 37 / 38 / 39 回归；全量 demo 01–40 双后端 80 次加载回归；更新 README / architecture / component-platform / memory 并清理临时文件与进程。

实现要点：

- **流式解码与 gzip**：`decodeNaniteModelPart(header, bytes, dataStart, section)` 从已解析头切出 `'coarse'` / `'full'` 区段并校验区段字节数；`NaniteModelStreamDecoder.push(chunk)` 可接收任意分块（包括空分块与跨边界的头 / 粗模 / 完整段），状态依次为 `prefix → header → coarse → full → done`，在头部解析完成时即可回调 `onHeader(header)`，粗模段收齐立即回调 `onCoarse(coarse)`（不必等完整段），完整段收齐回调 `onFull(full)`；`finish()` 在数据不足或尾随多余字节时抛英文错误；`readNaniteModelStream(source, callbacks)` 支持异步可迭代 / `ReadableStream<Uint8Array>`。`gzipBytes` / `gunzipBytes` 仅依赖浏览器 `CompressionStream('gzip')` / `DecompressionStream('gzip')`（不支持时抛英文错误），校验 gzip 魔数 `0x1f 0x8b`，拒绝空输入。
- **导入管线**：`parseObjMesh` 返回 `ImportedMesh`（`positions` / `normals` / `uvs` / `indices` / `bark` / `leaf` 分离 + `stats` + `name` / `meta`），缺失法线按位置焊接平滑、缺失 UV 补 0，非法索引 / 无面 / 非有限数等均抛带行号的英文错误（如 `OBJ line 2: vertex index 2 is out of range (1 defined).`）；`convertGltfToMesh` 复用 `loadGLTF` 的 GLB 解析与 accessor 读取工具，节点层级按世界矩阵烘焙（非均匀缩放用逆转置法线、负行列式翻转绕序），`alphaMode` 为 `MASK` / `BLEND` 且为 4 顶点叶片卡片的 TRIANGLES 图元归入叶子，其余归入树皮；`finalizeImportedMesh` 统一计算包围盒、平滑法线与统计。
- **导入组件模板**：`createImportedComponentTemplate({ id, name?, category?, description?, version?, source, color?, leafColor? })` 生成 `ComponentTemplate<ImportedComponentParams>`，几何按 `textureSize` 缓存、纯改色只重染纹理；`buildImportedComponent` 生成 `ComponentBuildResult`（树皮 / 叶片 DAG、纹理、覆盖率掩码、统计、bounds），`buildImportedModel` 另经 `buildCoarseDagFromNanite` 生成根簇粗模供 `.wgnm` 编码。参数 `color` / `leafColor` 经 `IMPORTED_COMPONENT_PARAM_SPECS` 校验（默认 `IMPORTED_DEFAULT_COLOR = '#b3a891'`、`IMPORTED_DEFAULT_LEAF_COLOR = '#6fa33a'`）。
- **内置模板扩展**：`rockComponent` 二十面体细分 + 3D 噪声位移 + 底面压平贴地 + 平滑法线 + 颗粒纹理（纯树皮 DAG）；`bushComponent` 短弯曲管状茎干（`addTube`）+ 椭球树冠叶片卡片 + 覆盖率掩码；`grassComponent` 垫状根部实体 + 叶片形状 alpha 卡片簇（双面叶片管线 + 覆盖率掩码）；三者均为参数 Schema 驱动、确定性种子、按颜色参数分别缓存几何（`clearRockGeometryCache` / `clearBushGeometryCache` / `clearGrassGeometryCache` 可显式清空）。
- **资产包与预烘焙**：`bakeComponentAssets(requests, { textureSize?, thumbnailSize?, compress?, prefix?, thumbnailBackground?, generator?, generatedAt? })` 对每个请求构建完整 DAG + `buildCoarseDagFromNanite` 粗模 → `.wgnm` 编码；写入树皮 / 叶片 RGBA 纹理原始字节；`renderComponentThumbnail` + `encodePng` 生成缩略图；可选 gzip 压缩；计算 `fnv1aHex` 模型哈希与模板 / 变体键（`${templateId}@${version}#${paramsHash}@${textureSize}`），返回 `{ manifest, files, manifestFile }`（`COMPONENT_ASSET_MANIFEST_FORMAT = 'wgsl-component-assets'`、`COMPONENT_ASSET_MANIFEST_VERSION = 1`）；`serializeComponentAssetManifest` 输出缩进 JSON；`loadPrebakedTemplates(manifest, readFile)` 按 manifest 读取 / 校验 / 解码（gzip / 大小 / FNV-1a 哈希须匹配，损坏、截断、重复键、格式或版本不符均抛英文错误），还原为 `ComponentTemplate[]`，其 `build` 按参数哈希 + 纹理尺寸命中预烘焙变体，缺失变体抛英文错误。
- **离线 CLI**：`scripts/assetPipeline.ts` 为纯逻辑层（`bakeDemoAssets(outDir)` 烘焙 tree / bush / rock / grass 各 2 个变体 + 由 `demo/40-asset-pipeline/crystal.obj` 导入的 2 个水晶变体；`convertModelFile(inputPath, outputPath, options?)` 单模型转换，输出 `.wgnm`）；`scripts/build-assets.mjs`（`npm run build:assets`）经 Vite `ssrLoadModule` 调用并写出 `demo/40-asset-pipeline/asset-manifest.json` + `assets/*`；`scripts/convert-model.mjs`（`npm run convert:model -- <input.obj|.gltf|.glb> <output.wgnm>`）为单模型命令行入口。
- **Demo 40（`demo/40-asset-pipeline/`）**：顶栏（后端选择 / 状态）；左栏 manifest 变体卡片（PNG 缩略图、参数哈希、簇 / 三角形统计、模型原始 / 压缩字节与压缩率），点击切换当前变体；中栏轨道相机视口——`loadPrebakedTemplates` → `ComponentLibrary` → `buildNaniteScene` 渲染预烘焙模板（WebGPU 走 `NaniteRenderer`，WebGL 2 走 CPU 切面合并树皮 + 叶片 + `InstancedMesh`），阈值滑杆、自动环绕、性能 HUD；右栏 ① 预烘焙变体信息与“流式加载 `.wgnm`”（`fetch` + `readNaniteModelStream` 按块显示字节进度、头解析、粗模与完整段完成时间 / 簇数）；② 导入模型（OBJ 文本框 / `.obj` / `.gltf` / `.glb` 文件、示例 OBJ）→ `parseObjMesh` / `convertGltfToMesh` → `createImportedComponentTemplate` 注册为模板并追加实例重建场景，显示导入统计、缩略图与“下载 `.wgnm`”。
- **HTTP `.gz` 自动解压**：Vite 开发服务器（sirv）对 `.gz` 静态文件返回 `Content-Encoding: gzip`，浏览器 `fetch` 已透明解压；Demo 40 的 `fetchAsset` 统一返回解码后的原始 payload 字节（`response.headers.get('content-encoding')` 判断；未被 HTTP 解压且路径为 `.gz` 且魔数为 `0x1f 0x8b` 时调用 `gunzipBytes`），`loadPrebakedTemplates` 的 reader 在 `manifest.compression === 'gzip'` 时再 `gzipBytes(payload)` 交给库（库仍严格校验 gzip / 大小 / FNV-1a 哈希）；流式加载 `openBakedStream` 嗅探首块 gzip 魔数，仅真正的 gzip 流才 `pipeThrough(DecompressionStream('gzip'))`（否则原样重放首块），缩略图同样经 `fetchAsset` 得到 PNG 字节。
- **布局修复**：`#status` 单行文本曾将 `body` 隐式网格列撑宽并把右栏挤出视口；`body` 改为 `grid-template-columns: minmax(0, 1fr)`、`.statusbar` 增加 `min-width: 0`，长状态文本不再改变页面宽度（`html.scrollWidth` 恒定）。
- **测试**：`tests/asset-pipeline.test.ts` 30 例——`gzipBytes` / `gunzipBytes` 往返 / 魔数 / 非法输入；`parseObjMesh` 多边形 / UV / 法线 / 负索引 / 各类面格式 / 错误；`convertGltfToMesh` data-URI / 层级 TRS 与 matrix / 非均匀缩放法线 / 负行列式绕序 / MASK 与 BLEND 叶片卡片 / 非索引 / GLB / 各类畸形输入；导入组件模板颜色参数与 DAG 复用 / `.wgnm` 往返 / 叶片 alpha / 选项校验；rock / bush / grass 参数 Schema、默认值、确定性、几何缓存、叶片掩码与 `ComponentLibrary` 多类型场景；资产包烘焙 manifest / 哈希 / PNG / 颜色变体 / 预烘焙命中与缺失 / gzip 读取 / 损坏与重复键校验；`NaniteModelStreamDecoder` / `readNaniteModelStream` 逐字节与分块 / 粗模先于完整 / 截断与坏头错误。
- 实测参考数据（2026-12-19）：`npm run build:assets` 生成 5 模板 / 10 变体 / 40 文件，raw 759,756 B → stored 323,653 B（42.6%），耗时约 1,670 ms；变体键 `tree@1#0bee200d@64`、`tree@1#8e8b4cef@64`、`bush@1#dae6010e@64`、`bush@1#446b3e67@64`、`rock@1#25879fee@64`、`rock@1#e9722c33@64`、`grass@1#7e75e603@64`、`grass@1#294b54a5@64`、`crystal@1#284eb24c@64`、`crystal@1#75e785d5@64`；模型字节如 tree 107,880 → 64,621、rock 27,356 → 19,526、grass 4,728 → 2,507。无头 Chrome 验证 Demo 40 WebGPU 与 `?backend=webgl` 共 128 项检查全部通过、零控制台错误与警告：WebGPU 初始 tree 41 簇（36 树皮 + 5 叶片）/ 3,278 三角形，WebGL 34 簇 / 1,020 三角形；切到 rock 变体 WebGPU 10 簇 / 1,280 三角形、WebGL 4 簇 / 160 三角形（`leafClusters = 0`）；流式加载粗模 1 ms / 1 簇 → 完整 2–3 ms / 28 簇（`streamBytes` 27,356 等于模型字节）；OBJ 文本示例导入 14 树皮三角形 / 1 簇 / 模型 1,504 B；文件导入 `sample.obj` 6 树皮三角形、`sample.gltf` 1、`sample.glb` 1（累计 5 实例 / 9 模板）；非法 OBJ 报 `[wgsl-engine] OBJ line 2: vertex index 2 is out of range (1 defined).` 且场景不变；下载 `.wgnm` 计数 1；两后端截图（`demo40-webgpu.png` / `demo40-webgl.png`）确认渲染与右栏布局完整。
- 回归：Demo 37 / 38 / 39 回归正常；全量 demo 01–40 默认 + `?backend=webgl` 共 80 次页面加载全部通过且零控制台错误与警告。完整说明见 `README.md` 第 39 节。

### M40 · 应用运行时与大场景

范围：M40 落地“应用产出层”的独立运行时查看器、场景模板、单文件静态导出与大规模森林场景基础设施（自动画质、渲染缩放、WebGL 2 简化降级、运行时统计）；`docs/nanite-replication.md` 阶段 3–5 中依赖完整 GPU 可见性管线的高级光栅能力（HZB 两阶段遮挡、软件光栅可见性缓冲、冒名顶替图集、TAA 运动向量）不纳入本次实施，保留为后续演进（见本节末尾“未纳入 M40 的能力”）。

计划与清单：

- [x] 应用运行时 `src/runtime/`（由 `src/index.ts` 导出）：
  - `quality.ts`：`AutoQualityController`（纯逻辑、无 DOM / GPU 依赖）——按帧耗时样本统计窗口平均，超出目标帧预算（`1000 / targetFps`）时逐级降档：先增大 `tau`（更粗切面），`tau` 达到上限后降低 `renderScale`；低于恢复阈值且冷却结束后反向逐级恢复：先恢复 `renderScale`，再降低 `tau`；提供 `enabled`、`tau`、`renderScale`、`qualityState`（`idle / steady / degrade / recover`）、`adjustments`、`addSample(deltaMs)`（返回决策或 `null`）、`reset()` 与英文参数校验；
  - `cpuFallback.ts`：`buildCpuCutGeometry(device, dag, error, barkColor, leafColor)` 与 `averageTextureColor(texture, size, alphaWeighted)`（从 Demo 39 / 40 提取到库，供 WebGL 2 运行时降级与单元测试复用）；
  - `sceneTemplates.ts`：`SCENE_TEMPLATE_IDS`（`grove / forest / meadow`）、`SCENE_TEMPLATE_INFO`、`SceneTemplateResult`、`createSceneTemplate(id, options?)`——确定性生成 v2 场景文档（地形节点 + 环境光 / 阴影方向光 / 补光 + 线性雾 + 相机 + 树 / 灌木 / 岩石 / 草组件实例），返回 `{ id, name, description, document, camera, stats }`；同参数重复生成结果一致，文档可直接交给 `deserializeScene` / `buildRuntimeScene`；未知模板 id 抛英文错误；
  - `viewer.ts`：`mountComponentViewer(options)`——浏览器端独立运行时查看器：`createFallbackRenderer`（WebGPU / WebGL 2）、默认注册内置模板（可传 `templates` / `library` 覆盖）、`buildRuntimeScene` 装配、WebGPU 走 `NaniteRenderer` 并绑定宿主 `renderer.setNanite()`、WebGL 2 走 `buildCpuCutGeometry` + `InstancedMesh(gpuCulling)` 简化降级、`OrbitController`、自动旋转、自动画质（`tau` → `nanite.setErrorThreshold`，WebGL 重建 CPU 切面；`renderScale` → `resizeToDisplaySize` 像素比）、GPU 统计轮询（`readStats`）、`loadDocument` 热替换文档并重建、`setErrorThreshold` / `setAutoQuality` / `setAutoOrbit` / `setRenderScale` / `getStats()` / `start()` / `stop()` / `destroy()`；`createDefaultComponentLibrary()` 注册 `tree / rock / bush / grass`；
  - `staticExport.ts`：`exportStaticViewerHtml(options)` 生成单文件静态查看器 HTML（内嵌场景 JSON，`<` 转义为 `\u003c` 防止脚本标签闭合；可配置 `title`、运行时脚本地址 `libraryUrl`、`autoOrbit`、`autoQuality`、`errorThreshold`、`textureSize`、`shadow`、`backgroundColor`、`targetFps`；页面内联 `mountComponentViewer` 引导脚本、`#wgsl-viewer-canvas` 与 `#wgsl-viewer-status`，并在 `window.__wgslViewer` / `window.__wgslViewerReady` 暴露实例与就绪标志）；导出 `STATIC_VIEWER_CANVAS_ID` / `STATIC_VIEWER_STATUS_ID` 常量。
- [x] 场景模板（确定性、按种子生成）：
  - `grove`（林地）：中小地形 + 约 76 实例（树 ×2 变体 / 灌木 / 岩石 / 草，共 5 类型），相机可俯瞰全林；
  - `forest`（森林，大场景）：约 1,650 实例（树 ×3 变体 / 灌木 ×2 / 岩石 ×2 / 草 ×2，共 9 类型），地形 140 m 级，线性雾 + 2048 阴影；
  - `meadow`（草甸）：约 500 实例（草 ×2 / 灌木 ×2 / 岩石 ×2 / 树 ×2，共 8 类型），突出草丛与岩石；
  - 所有实例按地形高度贴地，`camera` / `fog` / 三盏灯（环境光、带阴影方向光、补光）随文档序列化。
- [x] 新增 Demo 41 `demo/41-runtime-large-scene`（中文 UI，双后端，保留 demo 37–40）：
  - 顶栏：标题、后端选择、场景模板选择（林地 / 森林 / 草甸）、状态；
  - 中栏：查看器画布 + HUD（FPS、帧耗时、后端、模式 GPU Compute / CPU 切面、实例 / 变体 / 类型、切面簇与三角形、items、贡献实例、构建耗时、统计回读、tau、渲染缩放、自动画质状态与调整次数）；阈值滑杆、自动画质开关、目标帧率选择（30 / 45 / 60）、手动渲染缩放滑杆、自动旋转开关、阴影开关；
  - 右栏：① 场景文档信息（模板描述、文档字节与版本、实例 / 变体 / 类型、地形尺寸、相机与参数）；② 自动画质面板（质量状态、tau、渲染缩放、调整次数、目标帧预算）；③ 静态导出面板（标题输入、运行时脚本地址、`导出静态 HTML` 下载、`在 iframe 中预览导出页` 并读取其独立运行时状态）；
  - `#status` dataset：`ready / backend / webgpu / template / docBytes / docVersion / instances / variants / types / clusters / triangles / barkClusters / leafClusters / barkTris / leafTris / items / contributingInstances / mode / tau / autoQuality / targetFps / qualityState / qualityAdjustments / renderScale / fps / frameMs / statsReadbacks / buildMs / autoOrbit / shadow / exportCount / exportBytes / exportFileName / exportError / previewState / previewInstances / previewBackend / previewReady / cameraDistance / width / height`；`body.dataset.backend`。
- [x] 测试 `tests/runtime-viewer.test.ts`：
  - `AutoQualityController`：稳态、超预算先升 `tau` 再降 `renderScale`、上下限钳制、欠载恢复顺序、冷却与迟滞、禁用 / 重置、非法选项英文报错；
  - `buildCpuCutGeometry` / `averageTextureColor`：确定性、簇 / 三角形统计与 `dagCut` 一致、顶点色烘焙、非法输入；
  - 场景模板：三模板结构（v2 文档、地形 / 灯光 / 雾 / 相机 / 组件）、确定性、`deserializeScene` 可读、组件模板与参数合法、种子影响布局、未知 id 报错；
  - 静态导出 HTML：内嵌 JSON 往返、`<` / `</script>` 转义、标题 / 脚本地址 / 开关写入、缺文档报错；
  - `createDefaultComponentLibrary`：注册 4 个内置模板且不重复注册。
- [x] 验收：`npx tsc --noEmit`、`npx vitest run`、`npm run build`；无头 Chrome 验证 Demo 41 WebGPU 与 `?backend=webgl`（模板切换、阈值调整、自动画质降档与恢复、渲染缩放、auto orbit、阴影开关、场景统计与回读、静态 HTML 导出下载与 iframe 独立预览、双后端截图）；Demo 37 / 38 / 39 / 40 回归；全量 demo 01–41 默认 + `?backend=webgl` 共 82 次页面加载回归；更新 README / architecture / component-platform / memory 并清理临时文件与进程。

实现要点：

- **自动画质 `AutoQualityController`（`src/runtime/quality.ts`）**：纯逻辑、无 DOM / GPU 依赖。选项默认值：`enabled: true`、`targetFps: 60`、`initialTau: 2`、`minTau: 1`、`maxTau: 8`、`tauStep: 1.35`、`initialRenderScale: maxRenderScale`、`minRenderScale: 0.5`、`maxRenderScale: 1`、`renderScaleStep: 0.85`、`sampleFrames: 30`、`cooldownWindows: 2`、`degradeRatio: 1.15`、`recoverRatio: 0.75`；全部选项做有限正数 / 区间 / 整数校验并抛英文错误。每满 `sampleFrames` 帧计算窗口平均耗时并更新 `averageMs` / `fps`；冷却窗口内仅更新统计并返回 `null`（保持原 state）。超预算（`> budget * degradeRatio`）时先乘 `tauStep` 升 `tau` 至 `maxTau`，到顶后再乘 `renderScaleStep` 降 `renderScale` 至 `minRenderScale`；欠载（`< budget * recoverRatio`）时先除 `renderScaleStep` 升 `renderScale` 至 `maxRenderScale`，到顶后再除 `tauStep` 降 `tau` 至 `minTau`；迟滞带置 `steady` 且不调整；`setEnabled(false)` 后样本被忽略且状态回到 `idle`；`setTargetFps` / `setTau` / `setRenderScale` 重置采样窗口与冷却，`reset()` 恢复初始 `tau` / 渲染缩放并清空统计与调整计数。
- **CPU 切面回退（`src/runtime/cpuFallback.ts`）**：`CPU_FALLBACK_ERROR_PER_PIXEL = 0.035`、`CPU_FALLBACK_MIN_ERROR = 0.002`、`cpuErrorForThreshold(tau)` 将像素阈值换算为 `max(minError, tau * errorPerPixel)`；`averageTextureColor(texture, size, alphaWeighted)` 求纹理平均色（叶片按 alpha 加权）；`buildCpuCutGeometry(device, dag, error, barkColor, leafColor)` 用 `dagCut` 切出树皮 / 叶片网格，合并为 11 float 顶点（位置 / 法线 / 烘焙颜色 / UV），返回 `CpuCutGeometry`（`geometry`、`clusters`、`triangles`、`barkClusters`、`leafClusters`、`barkTris`、`leafTris`），不依赖 GPU 管线。
- **内置模板与场景模板（`src/runtime/library.ts`、`sceneTemplates.ts`）**：`BUILTIN_COMPONENT_TEMPLATES` 为 `tree / rock / bush / grass`，`createDefaultComponentLibrary(options)` 注册内置模板，`options.templates` 中同 id 自定义模板优先覆盖；`createSceneTemplate(id, { seed? })` 生成确定性 v2 文档（`AmbientLight` + 两盏 `DirectionalLight`，主光 `castShadow` / `shadowMapSize: 2048` + 线性 `Fog` + `device: null` 的 `Terrain` 节点 + `PerspectiveCamera` + 组件实例），实例位置通过自实现地形双线性采样贴地，颜色均以十六进制数字写入，同参数（同种子）重复生成字节与内容一致；未知模板 id 抛英文错误。模板统计：`grove` 76 实例 / 5 变体 / 4 模板 / 33×33 地形网格（72 m、高度 ×1.6）；`forest` 1650 实例 / 9 变体 / 4 模板 / 49×49 网格（140 m、高度 ×3）；`meadow` 502 实例 / 8 变体 / 4 模板 / 33×33 网格（96 m、高度 ×1.4）。
- **运行时查看器（`src/runtime/viewer.ts`）**：`mountComponentViewer(options)` 返回 `ComponentViewer`（`backend` / `mode` / `canvas` / `camera` / `library` getter，`start` / `stop` / `destroy` / `loadDocument` / `setErrorThreshold` / `setAutoQuality` / `setTargetFps` / `setAutoOrbit` / `setRenderScale` / `setShadow` / `getStats`）。默认 `createFallbackRenderer` 自动选择 WebGPU 或 WebGL 2；WebGPU 路径使用 `buildRuntimeScene` + `NaniteRenderer` 并绑定宿主 `renderer.setNanite()`，WebGL 2 路径按变体用 `buildCpuCutGeometry` + `InstancedMesh`（`gpuCulling`）构建简化实例场，`tau` 变化时重建 CPU 切面并换入；每帧执行 `resizeToDisplaySize(min(2, dpr * renderScale))`、地形 LOD 更新、`FrameMetrics` 统计与 `quality.addSample(deltaMs)`；自动画质决策同步 `tau`（`nanite.setErrorThreshold` 或 CPU 切面重建）与 `renderScale`；WebGPU 每 200 ms 轮询一次 `readStats`；`loadDocument` 热替换文档并重建场景，但保留自动画质的 `tau` / `renderScale` / 调整计数，仅重置统计与回读状态。
- **单文件静态导出（`src/runtime/staticExport.ts`）**：`exportStaticViewerHtml(options)` 输出自包含 HTML（内联 `const sceneDocument = ...; const viewerOptions = ...;`，对 `<`、U+2028、U+2029 转义），可配置 `title`、`libraryUrl`、`autoOrbit`、`autoQuality`、`errorThreshold`、`textureSize`、`shadow`、`backgroundColor`、`targetFps`；引导脚本动态 `import(libraryUrl)` 后调用 `mountComponentViewer`，暴露 `window.__wgslViewer` / `window.__wgslViewerReady` / `window.__wgslViewerError`，并在 `#wgsl-viewer-status` 的 dataset 中写入 `ready / backend / mode / instances / variants / triangles / fps / qualityState / tau / renderScale`（失败时 `ready = 'error'` 并附错误文本）；常量 `STATIC_VIEWER_CANVAS_ID = 'wgsl-viewer-canvas'`、`STATIC_VIEWER_STATUS_ID = 'wgsl-viewer-status'`。
- **`.wgnm` 确定性修复（`src/core/nanite/model.ts`）**：`encodeDagSection` 曾把构建耗时 `dag.stats.ms`（`Math.round(performance.now() - t0)`）写入 `.wgnm` 头 JSON，导致同几何模型字节与 `modelHash` 随机漂移（`tests/asset-pipeline.test.ts` 的 `color-only variants share identical geometry bytes` 偶发失败）。现序列化头时复制 `dag.stats` 并将 `ms` 归一化为 `0`，模型字节恢复内容寻址；`tests/asset-pipeline.test.ts` 三处解码统计断言相应写为 `{ ...rockResult.dag.stats, ms: 0 }`。
- **Demo 41（`demo/41-runtime-large-scene/`）**：顶栏含模板选择（林地 / 森林 / 草甸）、后端选择（WebGPU 自动回退 / WebGL 2）与单行状态；中栏 `#viewer-canvas` + 性能 HUD（FPS、帧耗时、后端、模式、实例 / 变体 / 类型、切面簇与三角形（树皮 / 叶片）、items、贡献实例、构建耗时、统计回读、tau、渲染缩放、自动画质状态与调整次数）+ 控件条（阈值滑杆 1–8、自动画质、目标帧率 30 / 45 / 60、渲染缩放 0.5–1、自动旋转、阴影）；右栏三面板：① 场景文档信息（描述、模板、版本、字节、实例 / 变体 / 模板、地形、相机、参数），② 自动画质面板（状态、tau、缩放、调整次数、目标帧预算），③ 静态导出（页面标题、运行时脚本地址默认 `${origin}/dist/index.js`、`导出静态 HTML` 经 `downloadBlob` 下载 `wgsl-runtime-<id>.html`、`在 iframe 中预览导出页` 并轮询 iframe 内 `#wgsl-viewer-status` 与 `__wgslViewerError`）。`switchTemplate` 重新生成模板并调 `viewer.loadDocument` 热替换（不销毁重建查看器）；`?backend=webgl` 与模板选择通过 URL 查询参数保留；`#status` dataset 写入全部计划字段（含 `previewState / previewInstances / previewBackend / previewReady / cameraDistance / width / height`）及 `body.dataset.backend`。
- **测试（`tests/runtime-viewer.test.ts`，19 例）**：`AutoQualityController` 稳态 / 降档顺序（先 `tau` 后 `renderScale`）/ 恢复顺序（先 `renderScale` 后 `tau`）/ 上下限钳制 / 冷却与迟滞 / 禁用与重置 / 非法选项英文错误；`cpuErrorForThreshold`、`averageTextureColor`、`buildCpuCutGeometry` 确定性、统计与 `dagCut` 一致、顶点色烘焙与非法输入；三模板结构 / 确定性 / `deserializeScene` 可读 / 种子影响布局 / 未知 id 报错；`exportStaticViewerHtml` 内嵌 JSON 往返、`<` 与 `</script>` 转义、选项写入、缺文档报错；`createDefaultComponentLibrary` 注册 4 内置模板且不重复注册、自定义模板覆盖。
- 实测参考数据（2026-12-19，1600×980 视口，无头 Chrome SwiftShader）：默认 WebGPU 就绪 1,854 ms——`grove` 76 实例 / 5 变体 / 934 簇 / 32,369 三角形 / 77 items / 75 贡献实例 / 3 次统计回读 / 构建 1,414.8 ms / 画布 1194×826；`forest` 1,650 实例 / 9 变体 / 33,121 簇 / 609,836 三角形 / 1,635 items / 贡献 1,635 / 文档 672,945 B / 构建 683.7 ms / 42.9 FPS（23.3 ms）；`meadow` 502 实例 / 8 变体 / 2,162 簇 / 87,631 三角形 / 文档 189,816 B；`grove` 文档 30,671 B。阈值滑杆 `tau = 4.5` → 820 簇 / 18,130 三角形，`tau = 1.5` → 978 簇 / 39,739 三角形；手动渲染缩放 `0.60` → 画布后备 716×496（CSS 保持 1194×826.25）；导出 `wgsl-runtime-grove.html` 34,139 B（文本 33,712 字符、仅 1 处 `</script>`、`viewerOptions` 完整、内嵌 v2 文档 76 组件 / 3 灯光）；iframe 预览就绪为独立 WebGPU 运行时：76 实例 / 5 变体 / 15,984 三角形 / 画布 327×216 / 状态文本「运行时查看器 · WebGPU · GPU Compute · 76 实例 · 5 变体 · 15984 三角形 · 9.8 FPS · tau 2.00 · 缩放 1.00」/ `__wgslViewerError = null`；自动画质：森林 `idle → degrade`（`tau` 2.00 → 2.70、调整 1 次、18.89 ms / 52.9 FPS），切目标帧率 30 + `grove` 后 `recover`（`tau` 2.00、缩放 1.00、调整 2 次、20.83 ms / 48.0 FPS）；顶栏后端切到 WebGL 2 后重载为 `?backend=webgl`（`backend = webgl` / `mode = cpu` / 76 实例 / 自动画质保持开启）。`?backend=webgl` 就绪 1,561 ms——`grove` 76 实例 / 91 簇 / 3,152 三角形 / 构建 1,184.8 ms / 回读 0；`forest` 1,650 实例 / 134 簇 / 4,942 三角形 / 构建 584.9 ms / 60.0 FPS（16.66 ms）；`meadow` 502 实例 / 95 簇 / 3,870 三角形；`tau = 4.5` → 79 簇 / 1,626 三角形，`tau = 1.5` → 92 簇 / 4,064 三角形；缩放 `0.60` → 716×496；导出与 iframe 预览同上（预览 iframe 默认 `auto` 仍选 WebGPU，76 实例 / 15,984 三角形 / 10.6 FPS）；自动画质：森林 `idle → steady（17.49 ms）→ degrade`（`tau` 2.70、调整 1 次、21.11 ms / 47.4 FPS、4,494 三角形），切目标帧率 30 + `grove` 后 `recover`（`tau` 2.00、缩放 1.00、调整 2 次、21.66 ms / 46.2 FPS）；两后端控制台错误 / 警告 / 异常 / 失败请求均为空（仅 favicon 404 被过滤），截图确认布局与渲染完整。
- 已知限制：自动画质默认恢复阈值为 `0.75 × 预算`（60 FPS 时 12.5 ms），在 60 Hz 垂直同步环境中帧耗时稳定在 16.6 ms，实际设备若不能从降档中显著提速（例如被 rAF 节拍钳制）就只会触发降档而难以自然恢复；Demo 41 验证通过把目标帧率切到 30 FPS（预算 33.3 ms）触发恢复，单元测试用合成帧样本覆盖恢复路径。
- 回归：Demo 37 / 38 / 39 / 40 回归正常；全量 demo 01–41 默认 + `?backend=webgl` 共 82 次页面加载全部通过且零控制台错误与警告。完整说明见 `README.md` 第 40 节。

未纳入 M40 的能力（后续演进）：HZB 两阶段遮挡与重测列表、软件光栅可见性缓冲 / 覆盖 mip / splat、冒名顶替图集烘焙与 billboard、TAA 运动向量与历史剪裁、`NaniteLook` 外观钩子、百万级 Morton 分块种植与云 / 体积光。

## 7. 风险与约束

- **类型预算**：`NANITE_MAX_TYPES = 64`；组件参数若产生大量不同 DAG 变体会耗尽类型槽。策略：默认按模板 + 关键几何参数分组，限制同时活跃变体数；视觉差异优先逐实例染色 / 缩放 / 朝向。
- **重建成本**：参数滑杆拖动时避免每个 `input` 事件都完整重建 DAG，采用防抖 + 变体缓存；后续把生成移到 Worker 或离线预烘焙。
- **序列化兼容**：场景文档升级必须保留 v1 读取路径；模板版本与生成算法变化需显式版本号与迁移策略。
- **编辑器复杂度**：先把组件素材库与树模板做扎实（M36），再逐步叠加编辑器功能，避免一次性重写现有 demo 30。
- **零依赖约束**：组件素材库和编辑器全部使用库内自研代码与现有零依赖工具链，不引入模型加载/编辑器框架运行时依赖。

## 8. 与现有代码的关系

| 现有模块 | 演进方式 |
| --- | --- |
| `scripts/naniteModelBuilder.ts` | 迁移进 `src/components/tree/`，脚本仅保留薄包装 |
| `src/core/nanite/gpu/NaniteRenderer.ts` | 保持多类型多实例接口；M37 已增加 `setInstances(instances)` 实例轻量更新 |
| `src/editor/SceneEditor.ts`、`TransformGizmo.ts`、`CommandHistory.ts` | 复用命令、拾取、gizmo；M38 新增 `src/editor/ComponentEditor.ts`（组件多选、gizmo 代理、事务、刷选 / 擦除、v2 序列化与 `adoptScene`），`SceneEditor` 保持不变 |
| `src/components/thumbnail.ts` | M38 新增纯 CPU 缩略图渲染 `renderComponentThumbnail`，资产库与变体面板共用（无 GPU / DOM 依赖） |
| `src/editor/sceneDocument.ts` | M37 已扩展 v2 组件节点，保持 v1 兼容 |
| `demo/30-scene-editor` | 保留为现有通用场景编辑器演示；M38 已新增独立专业编辑器页面 `demo/39-component-editor` |
| `demo/37-gpu-nanite` | 保留为 Nanite GPU 管线演示；树资产改由组件模板同源生成 |
| `src/components/assets.ts`、`src/components/import/` | M39 新增资产包烘焙 / 预烘焙模板加载与 OBJ / glTF / GLB 导入（`bakeComponentAssets` / `loadPrebakedTemplates` / `createImportedComponentTemplate`），`crystal.obj` 示例经 `scripts/build-assets.mjs` 烘焙为 `crystal` 变体 |
| `src/core/nanite/model.ts`、`stream.ts`、`build.ts` | M39 新增 `decodeNaniteModelPart`、`NaniteModelStreamDecoder` / `readNaniteModelStream`（分块流式解码，粗模先于完整段回调）与 `buildCoarseDagFromNanite`（粗模 / 资产烘焙复用），`.wgnm` v1 格式保持不变 |
| `src/core/offline/gzip.ts`、`scripts/assetPipeline.ts`、`scripts/build-assets.mjs`、`scripts/convert-model.mjs` | M39 新增基于 `CompressionStream` / `DecompressionStream` 的 `gzipBytes` / `gunzipBytes` 与离线资产包 / 单模型转换 CLI（`npm run build:assets`、`npm run convert:model`）；不引入运行时依赖（不使用 meshoptimizer） |
| `demo/40-asset-pipeline` | M39 新增资产管线演示（manifest 变体卡片 / 缩略图 / 预烘焙渲染 / `.wgnm` 流式加载 / OBJ 与 glTF / GLB 导入 / 下载 `.wgnm`），保留 demo 38 / 39 |
| `src/runtime/`、`src/index.ts` | M40 新增应用运行时（`AutoQualityController`、`buildCpuCutGeometry` / `averageTextureColor`、`createDefaultComponentLibrary`、`createSceneTemplate`、`mountComponentViewer`、`exportStaticViewerHtml`），由 `src/index.ts` 统一导出；依赖浏览器时仅需 DOM / Canvas / WebGPU / WebGL 2，无新增运行时依赖 |
| `demo/41-runtime-large-scene` | M40 新增应用运行时与大场景演示（模板切换、HUD、自动画质 / 渲染缩放 / 目标帧率、场景文档信息、静态 HTML 导出下载与 iframe 独立预览），保留 demo 37–40 |
| `docs/nanite-replication.md` | 阶段 3–5 与本文 M40 大场景能力对齐，不冲突 |
