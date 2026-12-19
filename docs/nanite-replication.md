# 参照 threejs-nanites 的 Nanite 风格系统复刻方案

> 状态：阶段 1（离线 Nanite 管线）与阶段 2（GPU 驱动 Nanite 管线 + Demo 37）已完成（2026-12-18）；阶段 3–5 待实施
> 参考项目：<https://github.com/VictorZakharov/threejs-nanites>（MIT，TypeScript + TSL/three.js WebGPU）
> 约束：保持 `wgsl-engine` 零运行时依赖、纯 TypeScript + WGSL + WebGPU；不修改旧版 `.wglmesh` v1 与已有 M34 管线，新能力放入独立的 `src/core/nanite/` 子系统。

## 1. 目标

在我们自己的库中复刻参考项目的完整技术链路，而不是做一个近似 Demo：

1. **离线聚类 DAG 构建**：128 三角形 meshlet 聚类、按邻接关系 ~8 簇合并、带属性权重与边界锁定的 QEM 简化、层级误差与包围球记录。
2. **叶片卡片 DAG**：不连通 alpha 裁切卡片按覆盖率保留一半、绕卡片中心放大到与整组覆盖率一致，独立误差模型。
3. **紧凑 Nanite 模型格式**：位置量化、八面体法线、半精度 UV、索引分块、粗模副本优先、离线 DAG、加载端重建/流式读取。
4. **GPU 驱动渲染器**：多类型多实例合并缓冲、CPU 分块实例数据、GPU 实例筛选（二分排序前缀 + 64 簇工作组）、逐簇切面/视锥/层级 Z 遮挡、间接簇绘制（顶点拉取、树皮/叶片双列表）、列表保护、自适应深度预通道、阴影剔除。
5. **高级光栅阶段**：HZB 两阶段遮挡、软件光栅可见性缓冲（alpha 裁切叶片 + 覆盖保持 mip）、微小冒名顶替 splat 写入同一可见性缓冲、共享着色解析。
6. **冒名顶替图集**：启动时烘焙多视角/4 仰角反照率与法线、覆盖率保持 mip、billboard 仰角混合、抖动交叉淡入、阴影投射翻转。
7. **着色辅助与外观钩子**：抖动/A2C、覆盖 alpha、mip 偏置/足迹、扫描线展开、切换像素扩散，以及 `NaniteLook` 钩子（曲线、风动、染色、卡片/实体/冒名顶替着色、树皮/叶片调色）。
8. **场景与呈现**：TAA/运动向量/分辨率缩放与上采样、自动画质（tau 与分辨率联动）、森林/灌木/雕像/地形/草地/云/体积光等大规模场景，WebGL2 降级模式，HUD/基准/模型转换工具。

## 2. 现状缺口对照

| 能力 | 我们当前（M34） | 参考项目 | 处理方式 |
| --- | --- | --- | --- |
| 离线 DAG 聚类 | Morton 三角形分块，固定每块 `maxTriangles`，2 叉合并 | meshlet 聚类 ≤128 三角形/顶点，~8 簇邻接分组 | 新增 `nanite` 独立构建器（自带贪心 meshlet 聚类与位置重映射），保留旧 `buildClusterDag` |
| 简化 | 边界锁定的位置 QEM，属性取平均、无权重 | 带法线/UV 属性权重、跨组共享顶点锁定、失败重试 | 新增属性 QEM 简化器与边界/锁定约束 |
| 误差 | 每层累加或节点误差，根 DFS | 组误差 `max(childMax, err, 1e-5)`，每簇记录 own/parent 误差与包围球 | 新 DAG 记录 `rec` 16 float（lod/parentLod/cull 球、err、parentErr、level、kind） |
| 叶片 | 无 | 半保留 + 覆盖网格二分红线搜索放大 | 移植 `coverage.ts` / `leaves.ts`，覆盖率遮罩由 `maskOf` 生成 |
| 顶点/记录布局 | 11 float 顶点；80 字节 `.wglmesh` 记录 | 8 float `[x y z u nx ny nz v]`；`rec`/`meta` 连续数组 | 新布局，单独打包，不影响 `.wglmesh` |
| 模型格式 | `.wglmesh` 未压缩（header+JSON+80B 记录+原始 float） | `.nm`：14-bit 量化位置、块压缩、粗模优先、离线 DAG、加载期重建法线/UV | 新增 `.wgnm` v1（量化位置 + 八面体法线 + half UV + 粗模 DAG + 完整 DAG 分块，后续加压缩/流式） |
| CPU 切面 | 根 DFS 投影误差切面 | 统一误差 `dagCut`，供烘焙/WebGL 降级使用 | 新增 `dagCut` 与视图切面函数 |
| 实例与切面 GPU 管线 | 单网格 `ClusterMesh`，根链遍历 + 逐簇 `drawIndexedIndirect` | 合并多实例/多类型缓冲、GPU 实例筛选、排序前缀二分、64 簇工作组、间接绘制列表 | 阶段 2 新增独立 `NaniteRenderer` 子系统与 WGSL |
| 遮挡与可见性 | 无视锥层级遮挡、无软件光栅 | HZB 两阶段遮挡 + 软件光栅可见性缓冲 + splat | 阶段 3 |
| 冒名顶替 | 无 | 启动烘焙图集、4 仰角、覆盖 mip、阴影 | 阶段 3 |
| 外观/着色 | 常规材质 | `NaniteLook` 钩子、风动、覆盖 alpha、抖动 | 阶段 3 |
| TAA/画质/降级 | 有后处理/WebGL 材质降级 | TAA + 运动向量 + 分辨率缩放 + 自动画质 + WebGL2 简化版 | 阶段 4 |
| 大场景内容 | 程序化地形/实例场 Demo | 百万树森林、Lucy 雕像、地形/草/云/体积光 | 阶段 4/5 按规模逐步补齐 |

## 3. 新子系统结构

```
src/core/nanite/
  types.ts          离线请求/结果/模型 DAG 数据类型
  math.ts           球合并、Morton 排序、位置重映射、贪心 meshlet 聚类
  simplify.ts       属性权重 + 锁定 QEM 简化
  build.ts          树皮/通用网格 DAG 构建与打包
  coverage.ts       卡片投影覆盖率网格计数
  leaves.ts         叶片卡片 DAG（半保留 + 覆盖保持放大）
  alpha.ts          覆盖保持 alpha 缩放 / 覆盖率遮罩
  cut.ts            CPU 误差切面 / 视图切面
  model.ts          .wgnm 模型编码/解码（量化、八面体法线、half UV、粗模）
  gpu/
    constants.ts    簇 / 实例 / 列表 / 类型上限、计数器与绘制参数布局常量
    pack.ts         多类型多实例合并打包（vtx / idx / 簇记录 / 实例 / 类型表）
    chunks.ts       实例 CPU 分块（每块 ≤2048 实例，包围盒视锥 / 距离粗剔除）
    shaders.ts      WGSL：重置、实例筛选、间接分发钳制、簇切面与绘制列表、树皮 / 叶片顶点拉取渲染与阴影变体
    NaniteRenderer.ts  缓冲 / 管线 / 主视图与阴影视图资源、compute 提交、主通道与阴影通道间接绘制、异步统计回读
tests/
  nanite-dag.test.ts
  nanite-model.test.ts
  nanite-gpu.test.ts
scripts/
  build-nanite-model.mjs   # 经 Vite ssrLoadModule 调用 TypeScript 离线构建器生成 demo 37 的 tree.wgnm（npm run build:nanite）
  naniteModelBuilder.ts    # 程序化树：树皮 DAG + 叶片卡片 DAG + 覆盖保持 alpha 贴图
```

## 4. 分阶段路线与验收

### 阶段 1：离线 Nanite 管线（本次实施）

- 实现 `types.ts`、`math.ts`、`simplify.ts`、`build.ts`、`coverage.ts`、`leaves.ts`、`alpha.ts`、`cut.ts`、`model.ts`。
- `src/index.ts` 导出新 API；新增 Vitest 覆盖：
  - 128 三角形/顶点上限、层级误差单调、根与父指针有效；
  - 边界不裂缝（相邻组共享顶点锁定）、简化后误差有效；
  - 叶片层数、半保留、放大比例随覆盖率目标生效且 `growth` 合理；
  - `alpha.ts`：`coverageScales` 随 mip 保持覆盖率、`maskOf` 行方向正确；
  - `dagCut` 切面三角形数随误差增长、最终覆盖所有叶簇；
  - `.wgnm` 编解码往返误差在量化范围内、粗模三角形约 1/32。
- 验收：`npx tsc --noEmit`、`npx vitest run`、`npm run build` 通过。

### 阶段 2：GPU 驱动 Nanite 管线（已完成）

- `constants.ts`：`NANITE_GPU_MAX_TRIS = 128`、`NANITE_GPU_WORKGROUP = 64`、`NANITE_CHUNK = 2048`、`NANITE_MAX_CHUNKS = 1024`、`NANITE_LIST_CAP = 1 << 20`、`NANITE_MAX_ITEMS = 1 << 20`、`NANITE_MAX_TYPES = 64`、计数器 16 个 u32（树皮参数 0–3、叶片参数 4–7、统计基址 9、工作项计数 14）、`NANITE_SHADOW_TAU_MUL = 5`。
- `pack.ts`：`packNaniteData(types, instances)` 合并多类型 DAG（顶点 `[x y z u nx ny nz v]`、索引、簇记录按父误差降序重排、每簇 20 float 记录 = 4 个记录 vec4 + 元数据 vec4、实例 8 float = `(x, y, z, scale)` + `(cos yaw, sin yaw, type, user)`），`packTypeUniforms` 生成每类型 12 float 表（`firstCluster / clusterCount / radius / height / barkLayer / leafLayer / color / impostorPx`）；输入为空、类型超限、DAG 记录 / 元数据数量不匹配抛英文错误。
- `chunks.ts`：`NaniteInstanceChunks` 把连续实例切成 ≤2048 个一组的块并记录包围球包围盒、最大高度；每帧按视锥 / 距离筛选可见块，以 vec4 对打包进视图 uniform（块数超过 1024 时按 1.5× 放大粗块范围重试）。
- `shaders.ts`：`cs_reset` 清零计数器 → `cs_instances` 解包可见块配对，逐实例做包围球视锥 / 最大距离 / 类型半径 / 投影高度测试，在父误差降序前缀上 20 步二分得到对象阈值，把工作项 `vec2<u32>(inst, (wi * 64) | (n << 16))` 写入工作项列表并原子累加数量 → `cs_clampDispatch` 写出簇计算 Pass 的间接分发参数并把总数写入计数器 14 → `cs_clusters`（`dispatchWorkgroupsIndirect`）逐工作项遍历簇、做视锥 / 投影误差测试并把可见簇追加到树皮 / 叶片两个绘制列表 → `cs_clampDraw` 把列表计数钳制到 `NANITE_LIST_CAP`。渲染着色器从只读存储缓冲顶点拉取（树皮 8 float 顶点、叶片四边形按 `leafIndexBuffer` 索引），片元着色读取帧 uniform（方向光 + 阴影 PCF），叶片按纹理 alpha `< 0.5` 丢弃；阴影深度管线无片元目标并复用同一套顶点拉取。
- `NaniteRenderer.ts`：持有合并缓冲、类型表 uniform、共享叶片索引、2d-array 树皮 / 叶片纹理与采样器、5 条 compute 管线、渲染 / 阴影像素管线缓存；主视图与阴影视图各自维护 uniform / 间接分发 / 工作项 / 绘制列表 / 计数器与 bind group（组 1 共 9 个绑定：render params、vtx、idx、clusterData、instData、list、bark 纹理、leaf 纹理、采样器，其中绑定 5 列表按视图不同，故主 / 阴影各建一份 data bind group）；`prepareFrame` 用独立 compute 提交运行两视图剔除与切面（阴影阈值 ×5），`encodeMain` / `encodeShadow` 分别追加间接绘制。`readStats()` 经复用的 `MAP_READ` 暂存缓冲异步回读主视图计数（并发调用返回上一次结果），`destroy()` 释放自有缓冲（纹理仍归调用方）。
- 宿主接入：`Renderer.setNanite(nanite | null)` 绑定 / 解绑宿主布局；`render()` 在阴影与主 Pass 之前调用 `prepareFrame`，主颜色 Pass 通过 `ScenePass.afterDraw` 调用 `encodeMain`，方向光阴影深度 Pass 调用 `encodeShadow`。
- 新增 `tests/nanite-gpu.test.ts`（9 例）：簇按父误差降序打包与元数据目标索引偏移、顶点偏移与索引重映射、由 lod / parentLod / cull 球推导包围球与高度覆盖、实例 `a/b` 打包与最大高度、非法输入报错、类型表 uniform 偏移、实例分块（2048 拆分、包围盒、最大高度、可见配对与零配对）、视图 uniform 常量（2336 floats / 9344 字节）。
- 新增 Demo 37（`demo/37-gpu-nanite/`）与 `scripts/build-nanite-model.mjs`（`npm run build:nanite`）：程序化生成 `tree.wgnm`（107,884 字节，141 簇 / 3,278 源三角形 / 5 层，含树皮 DAG 与叶片卡片 DAG），场景 61 棵树（7×7 抖动网格 + 14 棵幼树，确定性种子），64×64 树皮 / 叶片 `rgba8unorm` 2d-array 贴图，地面 + 环境光 + 2048 阴影方向光 + 补光，`#threshold-range`（0.5–24 px，默认 2 px）、`#mode-select` 在 GPU 驱动与 CPU 切面对照间切换。WebGPU 下默认 2 px 约 1961 簇 / 46,614 三角形 / 67 工作项，8 px 约 1832 簇 / 26,224 三角形，0.5 px 约 2305 簇 / 142,294 三角形，零控制台警告、60 FPS；CPU 模式 0.5 px 为 36 簇 / 2746 三角形（仅树皮）。
- WebGL 2 回退：无 Compute，固定使用 CPU `dagCut()` 选树皮切面并合并为紧凑 `Geometry` 交给带 `gpuCulling` 的 `InstancedMesh` 实例化绘制（仅树皮，不含叶片卡片；库内 WebGL 材质暂无 alpha 裁切）。修复 `WebGLRenderer` 的逐网格实例 VAO 缓存：`InstancedMesh.setGeometry()` 替换几何后按新的顶点 / 索引 GL 缓冲重绑 VAO（`InstanceBuffers.geometry` 记录当前几何），避免阈值切换重建切面后出现 `GL_INVALID_OPERATION: Insufficient buffer size`。
- 验收：`npx tsc --noEmit`、`npx vitest run`（50 文件 575 用例）、`npm run build` 通过；无头 Chrome 验证 `?backend=webgl` 下阈值 2 → 8 → 0.5 px 切换切面（29 簇 / 488 → 364 → 36 簇 / 2746 三角形）画面正常且零控制台错误与警告，WebGPU CPU 对照模式与 GPU 模式均可正常渲染，全量 demo 回归见下。

### 阶段 3：遮挡、软件光栅、冒名顶替与外观

- HZB 最大深度金字塔（两阶段遮挡、重测列表、球形矩形覆盖）。
- 自适应叶片深度预通道 / 冒名顶替预通道、列表保护。
- 软件光栅可见性缓冲（深度原子最小、id 原子最大、alpha 裁切 + 覆盖 mip），splat 写入同一缓冲，全屏解析共享光照/阴影/雾。
- 冒名顶替图集烘焙（多视角、4 仰角、反照率+法线、覆盖率 mip 缩放）、billboard 混合/交叉淡入、阴影四边形。
- `NaniteLook` 钩子与抖动/覆盖 alpha/mip 工具。
- 阴影贴图复用剔除（较粗 tau、扫掠剔除）。

### 阶段 4：呈现管线与降级

- TAA（运动向量、抖动、历史剪裁）、分辨率缩放/上采样、mip 偏置、自动画质（tau 与分辨率联动、预算控制）。
- WebGL2 简化 Nanite 降级（固定切面 / 实例化合并网格）。
- Demo 38/39 展示森林/雕像场景与性能面板。

### 阶段 5：大规模场景与工具

- 百万级实例种植（Morton 分块）、地形/草地/云/体积光、风动与季节染色。
- 离线 `.wgnm` 模型转换 CLI、工作线程流式加载、基准/剖析面板。
- 文档与 README 更新，全量回归。

## 5. 与参考项目的刻意差异

- 参考项目依赖 `meshoptimizer` 与 three.js/TSL；本库以零运行时依赖为原则，自研贪心 meshlet 聚类与属性 QEM（离线/Worker 运行），WGSL 管线全部手写。
- 保留现有 `.wglmesh` v1 与 `ClusterMesh` 不动，新 Nanite 系统独立演进，避免破坏现有 Demo 与测试。
- 模型格式先保证量化与粗模结构正确，块压缩与流式在阶段 2/4 补齐。
