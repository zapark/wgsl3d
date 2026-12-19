# 视频影片出片管线方案

> 状态：2026-12-17 制定。阶段一（里程碑 21）、阶段二（里程碑 22）、阶段三（里程碑 23，画质强化）均已完成；里程碑 24 追加 PBR 材质、WebGPU 4× MSAA 与序列导出 ZIP 降级（见 §6.2）；里程碑 25 追加聚光 / 点光阴影与 WebGL 2 内置后处理链（见 §6.3）；里程碑 26 追加 glTF 骨骼动画与蒙皮（见 §6.4）；里程碑 27 追加 OBB / BVH 剔除与拾取、RenderPass 抽象与 uniform 布局单一来源（见 §6.5）；里程碑 28 追加高度图地形（分块 LOD）与距离雾（见 §6.6）；里程碑 29 追加大世界地形复制 / Transport 变换与高度雕刻编辑（见 §6.7）；里程碑 30 追加整场景编辑器与场景 JSON 序列化（见 §6.8）；剩余非目标见 §7。
> 配套文档：`README.md`（用法）、`docs/architecture.md`（架构与现状）。

## 1. 目标

让 `wgsl-engine` 不仅能实时交互演示，还能稳定、可重复地离线渲染出成片素材：

- **确定性**：同一时间点 `t` 无论渲染多少次、在哪台机器上执行，画面语义一致（动画、相机、粒子全部由显式时间驱动，不依赖 `requestAnimationFrame` 的真实 `delta`）。
- **分辨率无关**：预览画布大小与出片分辨率解耦（例如预览 800×450、成片 1920×1080 或 4K）。
- **双后端可用**：WebGPU 与 WebGL 2 回退都能逐帧捕获，且帧内容为顶层在前的 RGBA8 像素。
- **零运行时依赖**：延续库的定位，帧编码使用标准 Web API（`CompressionStream`），不引入第三方包。
- **可组合**：库输出无损 PNG 序列或原始像素回调，编码封装（H.264/HEVC/ProRes 等）交给 ffmpeg / 上层工具，符合影视后期工作流。

## 2. 现状盘点

已具备（可直接复用）：

| 能力 | 位置 | 说明 |
| --- | --- | --- |
| 离屏渲染目标 | `src/core/gpu/RenderTarget.ts` | `rgba8unorm` / `rgba16float` / sRGB 视图、`resize()`；颜色纹理已带 `COPY_SRC` 用途 |
| 固定场景渲染 | `Renderer.render(scene, camera, target)` | WebGPU 可渲染到任意 `RenderTarget`；WebGL 2 渲染到默认帧缓冲 |
| HDR 后处理 | `src/core/post/PostProcessing.ts` | Bloom 提取/模糊 + ACES/Reinhard/none + 曝光 + 可选 gamma（渲染到目标时同样适用） |
| 材质与光照 | `src/core/material/`、`src/core/scene/Light.ts` | Basic / Lambert / Blinn-Phong、贴图、法线贴图、透明排序、阴影、点光源/聚光、自定义混合/模板/深度偏置 |
| 计算与实例化 | `src/core/compute/`、`src/core/scene/InstancedMesh.ts` | GPU 粒子、程序化纹理、大批量实例 |
| glTF 资产与角色动画 | `src/core/loader/`、`src/core/animation/AnimationClip.ts`、`src/core/scene/Skeleton.ts` | GLB/glTF 2.0 网格、PBR 材质、贴图与保留的节点层级；`skins`（`SkinnedMesh` / `Skeleton`）与 `animations`（`AnimationClip` / `AnimationMixer`，`STEP` / `LINEAR` / `CUBICSPLINE`），可按固定时间 `setTime(t)` 确定性驱动离线出片 |
| 地形与大气 | `src/core/terrain/`、`src/core/scene/Fog.ts` | `Terrain`（高度图分块 LOD + 裙边、`getHeightAt` 贴地；`clone` 共享几何复制、`setTransform` Transport 变换、`applyBrush` 高度雕刻）与 `Fog`（线性 / 指数平方距离雾，双后端着色器内建 `applyFog`），离线出片同样生效 |
| 双后端统一初始化 | `src/core/webgl/createFallbackRenderer.ts` | 自动/强制 WebGL 2，设备无关 CPU 资源 |
| 无头浏览器验证 | 验证流程 | 本机 Chrome `--headless=new` + CDP 可跑 WebGPU / WebGL 2 |

## 3. 缺口清单（按出片流程）

| # | 缺口 | 影响 | 阶段 |
| --- | --- | --- | --- |
| 1 | 无固定时间步的离线渲染循环 | 实时 `frame.delta` 抖动，无法逐帧复现 | 一 |
| 2 | 无帧像素回读（WebGPU `copyTextureToBuffer` / WebGL `readPixels` 未封装） | 画面无法离开屏幕 | 一 |
| 3 | 无图像/视频编码输出 | 无法落盘成序列或视频 | 一 |
| 4 | 无时间轴 / 关键帧 / 缓动系统 | 动画、灯光变化全靠手写代码逐帧设置 | 二 |
| 5 | 无相机路径与镜头语言 | 只有 `OrbitController`，缺样条飞行、注视目标、焦段变化 | 二 |
| 6 | 画质：无抗锯齿（离屏单采样）、后处理固定链不可扩展（缺景深/暗角/颗粒/调色）、阴影硬边单级 | 成片观感与影视级差距 | 三 |
| 7 | 色彩管理：材质与贴图为显示参考值，`gamma: true` 会二次编码 | 线性工作流需手动约定 | 三 |
| 8 | 场景 JSON 序列化（里程碑 30 已提供内置材质 / 基础几何体 / 地形往返）、glTF morph / 形态键动画、文字字幕、音频、容器封装（mp4/webm） | 序列化已落地（不含贴图、自定义材质、实例与蒙皮网格）；其余不做进核心库，交给上层编排或 ffmpeg（glTF 骨骼动画已在里程碑 26 补齐） | 部分完成 / 非目标 |

## 4. 阶段一（里程碑 21）：离线帧渲染与导出

### 4.1 新增模块 `src/core/offline/`

```
src/core/offline/
  renderSequence.ts   # renderSequence(options)：固定步长逐帧渲染 + 双后端捕获
  png.ts              # encodePng(image)：零依赖 PNG 编码（CompressionStream('deflate')）
  index 由 src/index.ts 统一导出
```

### 4.2 API 草案

```ts
// 帧时序（秒）
interface FrameTiming {
  frame: number;      // 0 起的帧号
  time: number;       // startTime + frame / fps
  delta: number;      // 固定 1 / fps
  progress: number;   // 0..1（按总帧数线性）
}

interface CapturedFrame {
  width: number;
  height: number;
  /** RGBA8，顶层在前、行主序，长度 = width * height * 4 */
  data: Uint8Array;
  frame: number;
  time: number;
}

interface RenderSequenceOptions {
  renderer: Renderer | WebGLRenderer;
  scene: Scene;
  camera: Camera;
  width: number;
  height: number;
  fps?: number;            // 默认 30
  duration?: number;       // 秒；与 frames 二选一
  frames?: number;         // 显式总帧数，优先于 duration
  startTime?: number;      // 默认 0
  target?: RenderTarget;   // 仅 WebGPU；省略时内部按 width/height 创建
  signal?: AbortSignal;    // 下一帧前中止，已捕获帧保留
  onFrame?: (timing: FrameTiming) => void | Promise<void>;
  onCapturedFrame: (frame: CapturedFrame, timing: FrameTiming) => void | Promise<void>;
  onProgress?: (completed: number, total: number, timing: FrameTiming) => void;
}

interface RenderSequenceResult {
  width: number;
  height: number;
  fps: number;
  frames: number;     // 实际完成帧数
  duration: number;   // 计划总时长（frames * fps）
}

async function renderSequence(options: RenderSequenceOptions): Promise<RenderSequenceResult>;

// PNG 编码（RGBA8 顶层在前）
async function encodePng(image: { width: number; height: number; data: Uint8Array }): Promise<Uint8Array>;
```

渲染器新增两个捕获方法：

```ts
// WebGPU：异步回读 RenderTarget 颜色纹理（内部处理 256 字节行对齐、BGRA→RGBA、缓冲清理）
renderer.readRenderTarget(target: RenderTarget): Promise<Uint8Array>;

// WebGL 2：同步读取当前默认帧缓冲（Y 翻转，统一为顶层在前）
renderer.readPixels(): { width: number; height: number; data: Uint8Array };
```

### 4.3 执行流程

1. 校验参数（正整数尺寸、正数 `fps`、`frames` 或 `duration` 必填）。
2. 计算总帧数：`frames ?? max(1, round(duration * fps))`。
3. WebGPU：使用传入 `target` 或按 `width × height` 创建内部 `RenderTarget`（`rgba8unorm`，带 `COPY_SRC`）。
   WebGL：暂存并设置 `canvas.width/height` 为导出尺寸，结束时恢复。
4. 逐帧顺序执行：`onFrame(timing)` → `renderer.render(scene, camera[, target])` → 捕获 → `await onCapturedFrame(captured, timing)` → `onProgress`。
5. WebGPU 回读：`copyTextureToBuffer`（`bytesPerRow` 向上对齐 256）→ `mapAsync(READ)` → 去填充并转 RGBA → 解映射/销毁缓冲。
6. 结束时若内部创建了 `target` 则销毁；WebGL 恢复画布尺寸。

### 4.4 编码与封装

- `encodePng`：PNG 签名 + IHDR + `IDAT`（每行前置 filter 0，经 `CompressionStream('deflate')` 压缩 zlib 流）+ IEND，自实现 CRC32；无第三方依赖。
- 成片封装推荐在外部执行（示例）：
  ```bash
  ffmpeg -framerate 30 -i frame_%05d.png -c:v libx264 -pix_fmt yuv420p -crf 16 out.mp4
  ```
- 上层也可把 `onCapturedFrame` 的 RGBA 像素直接交给 WebCodecs `VideoEncoder` 自行封装。

### 4.5 Demo 21（`demo/21-offline-video/`）

- 16:9 预览画布（800×450）+ 轨道控制，动画完全由 `applyTime(t)` 驱动（旋转方块、起伏球体、绕行光源）。
- "导出当前帧 PNG"：以 1280×720 离屏渲染单帧并下载。
- "导出 PNG 序列"：640×360 @ 24 fps × 2 秒 = 48 帧；通过 File System Access API 写入所选目录，状态栏显示进度；`?backend=webgl` 支持 WebGL 2。
- 状态栏带 `dataset.ready` / 导出进度，供无头 Chrome 验证。

### 4.6 验收标准

- 单测：时序（`frame/time/delta/progress`）、`duration`/`frames`/`startTime` 组合、`onFrame` 在渲染前生效、`onCapturedFrame` 顺序与异步背压、`AbortSignal` 提前结束、WebGL 画布尺寸恢复、参数校验报错。
- 单测：`Renderer.readRenderTarget` 的行对齐、去填充、BGRA 交换、不支持格式报错、缓冲释放；`WebGLRenderer.readPixels` 的 Y 翻转；`encodePng` 的签名/IHDR/CRC/zlib 内容。
- 浏览器：无头 Chrome 在 WebGPU 与 `?backend=webgl` 下验证 demo 21 预览、单帧下载（PNG 头与尺寸正确）、序列导出（48 个文件名与 PNG 头正确、确定性重复渲染像素一致），并回归 demo 01–21。

### 4.7 实施记录（2026-12-17，已完成）

落地文件：

| 文件 | 内容 |
| --- | --- |
| `src/core/offline/renderSequence.ts` | `renderSequence`、`FrameTiming`、`CapturedFrame`、`RenderSequenceOptions`、`RenderSequenceResult` |
| `src/core/offline/png.ts` | `encodePng`、`PngImage`、本地 CRC32 |
| `src/core/Renderer.ts` | 新增 `device` getter 与 `async readRenderTarget(target)` |
| `src/core/webgl/WebGLRenderer.ts` | 新增 `readPixels()` |
| `src/index.ts` | 导出 `renderSequence`、`encodePng` 及相关类型 |
| `tests/offline.test.ts` | 13 个用例（假 GPU / 假 GL / 真实 `node:zlib` 解压校验） |
| `demo/21-offline-video/` | 16:9 预览 + 单帧 PNG 下载 + 48 帧 PNG 序列导出演示 |

与草案的差异与实现要点：

- `RenderSequenceResult.duration = 计划总帧数 / fps`（中止时仍为计划时长，`frames` 为实际完成帧数）；`progress = 总帧数 > 1 ? frame / (total − 1) : 1`。
- `readRenderTarget` 仅接受 8-bit unorm 格式（`rgba8unorm` / `rgba8unorm-srgb` / `bgra8unorm` / `bgra8unorm-srgb`），其他格式在创建回读缓冲前抛英文错误；回读缓冲在 `finally` 中 `unmap` + `destroy`。
- 外部传入的 `target` 不销毁；尺寸不匹配在渲染第一帧之前报错。
- WebGL 路径在 `render()` 之后立即同步 `readPixels()`，中间没有 `await`，避免实时循环在帧间插入；`renderSequence` 在 `finally` 中恢复画布尺寸（含异常与中止）。
- `encodePng` 通过手工 `ReadableStream` 源 + `CompressionStream('deflate')` 产出 zlib 流；`encodePng` 校验尺寸与数据长度，不检查 `CompressionStream` 内部错误分支以外的环境细节。
- 浏览器验收（无头 Chrome，WebGPU 与 `?backend=webgl`）：单帧 1280×720 PNG（WebGPU 148,774 字节 / WebGL 162,692 字节），PNG 签名、IHDR、CRC 与 zlib 解压后的扫描行逐字节校验通过，暂停动画后重复导出 sha256 一致；序列导出 48 帧 `frame_00000.png`…`frame_00047.png`（640×360，首末帧不同），重复两次导出的 48 帧哈希完全一致，单次约 1.5–1.8 s；导出期间预览循环暂停、结束后画布恢复 800×450、按钮恢复可用；状态栏进度/字节数/目录/用时正确，无控制台错误；回归 demo 01–21（含 13/15/16/17/18/19/20/21 `?backend=webgl`）全部通过。
- 单测/构建：`npx tsc --noEmit` 通过；`npx vitest run` 32 个测试文件 / 341 个用例全部通过；`npm run build` 产出 `dist/index.js` 171.49 kB（gzip 44.67 kB）、`dist/Material-*.js` 9.70 kB、`dist/three/index.js` 6.85 kB。
- 已知限制：PNG 每行固定 filter 0（无自适应滤波）；仅 8-bit PNG（无 HDR / 16-bit）；WebGL 导出会临时改变画布分辨率，导出期间调用方需暂停实时循环；序列落盘由调用方通过 `onCapturedFrame` 实现（库不做 zip / 目录封装）。

## 5. 阶段二（里程碑 22）：时间轴动画与相机路径

> 计划在阶段一完成后实施，接口以落地时的设计为准。

- `src/core/animation/Timeline.ts`：通用属性轨道（getter/setter 适配 Vec3 分量、标量、颜色），关键帧 + 缓动（`linear` / `smoothstep` / `ease-in` / `ease-out` / `ease-in-out`），`apply(time)` 在任意时间点幂等求值；支持循环/钳制。
- `src/core/animation/CameraPath.ts`：Catmull-Rom 位置样条 + 注视目标/up/fov/zoom 轨道，`apply(camera, time)`；支持切镜（分段）。
- 与 `renderSequence` 组合：`onFrame: ({ time }) => { timeline.apply(time); path.apply(camera, time); }`。
- Demo 22：场景物体关键帧运动 + 灯光强度/颜色变化 + 相机沿样条飞行，预览与离线导出共用同一时间轴。

### 5.1 实施记录（2026-12-17，已完成）

落地文件：

| 文件 | 内容 |
| --- | --- |
| `src/core/animation/Timeline.ts` | `Timeline`、`easings`、`evaluateEasing`、`resolveEasing`（内部）、`Keyframe` / `ScalarKeyframe` / `Vec3Keyframe` / `Easing` / `EasingFunction` / `EasingName` / `LoopMode` / `ScalarTrackOptions` / `Vec3TrackOptions` 类型 |
| `src/core/animation/CameraPath.ts` | `CameraPath`、`CameraPathKey`、`CameraPathVector` |
| `src/index.ts` | 导出 `Timeline`、`easings`、`evaluateEasing`、`CameraPath` 及相关类型 |
| `tests/animation.test.ts` | 16 个用例（缓动、标量 / Vec3 轨道、循环模式、幂等、校验、CameraPath 插值与切镜） |
| `demo/22-timeline-camera-path/` | 6 秒循环时间轴（12 条轨道）+ 两镜头相机路径（t=3 s 硬切），预览 + 单帧 1280×720 PNG + 72 帧 640×360 @ 12 fps PNG 序列导出，可切换自由轨道相机 |

与草案的差异与实现要点：

- **轨道只写不读**：`Timeline` 不持有也不读取目标对象，通过 `addScalar({ set, keys, defaultEasing? })` / `addVec3({ set, keys, defaultEasing? })` 的 setter 闭包写入属性（Vec3 回调收到 `(x, y, z)` 三个参数）；因此可驱动任意对象字段、uniform 或灯光参数，代价是调用方需自行提供初始状态。
- **缓动归属区间**：关键帧上的 `easing` 作用于“该关键帧 → 下一关键帧”的区间，缺省回退 `defaultEasing`，再回退 `'linear'`；内置五种曲线（`linear` / `smoothstep` / `ease-in` / `ease-out` / `ease-in-out`），也接受自定义 `(t) => number`，输入输出均钳制到 `[0, 1]`；未知名称抛英文错误。
- **循环与端点**：`loopMode` 默认 `'clamp'`，`apply(time)` 先把时间折叠进 `[0, duration]` 再求值（`'loop'` 正模，`'ping-pong'` 周期 `2 × duration`），单关键帧或首尾之外保持端点值；`duration` 为所有轨道末关键帧时间的最大值；`apply(time)` 对非有限时间抛错，对同一时间重复调用结果一致。
- **Catmull-Rom 插值**：`CameraPath` 用的是非均匀有限差分切线（端点 `(p1 − p0) / dt`，内点 `(p[i+1] − p[i−1]) / (t[i+1] − t[i−1])`）+ 三次 Hermite 形式，而非均匀参数 Catmull-Rom；2 个关键帧时退化为精确线性。位置、注视目标、方向、up 走同一条样条；`direction` 与 `up` 在构造时归一化（零向量报错）并在插值后重新归一化，`up` 缺失的镜头把 `camera.up` 重置为 `[0, 1, 0]`。
- **切镜与镜头一致性**：`cut: true` 的关键帧开启新镜头（允许与前一关键帧同时间，早于前一关键帧报错）；每个镜头内 target/direction 选择必须一致，`up` / `fov` / `zoom` 必须全有或全无（错误信息带 `shot starting at t=...s`）；`fov` / `zoom` 随缓动参数线性插值，`apply(camera, time)` 仅在相机本身有数值 `fov` / `zoom` 属性时才写入，不会凭空创建属性。时间早于首关键帧或晚于末关键帧保持端点；返回传入的相机便于链式调用。
- **与 `renderSequence` 组合**：`onFrame: ({ time }) => { timeline.apply(time); path.apply(camera, time); }`，预览与离线导出走同一 `applyState(time, aspect)`，无墙钟 / rAF `delta` 依赖。
- 浏览器验收（无头 Chrome，WebGPU 与 `?backend=webgl`）：demo 22 预览沿时间轴推进并在 t≈3 s 由镜头 1/2 切至镜头 2/2（状态栏 `dataset.time` / `dataset.shot` 正确）、暂停画面冻结；单帧导出 1280×720 PNG（WebGPU 110,142 字节 / WebGL 112,038 字节，PNG 签名/IHDR/CRC/zlib 扫描行逐字节校验通过，重复导出 sha256 一致）；序列导出 72 帧 `frame_00000.png`…`frame_00071.png`（640×360 @ 12 fps × 6 s，单次约 1.20–1.38 s，72 帧哈希全部互异、切镜帧 35 与帧 36 画面不同、重复两次导出哈希完全一致）；导出结束后预览画布与按钮恢复、预览时间不变；关闭相机路径切回自由轨道相机可拖拽并重新开启路径；两后端画面一致，无控制台错误；回归 demo 01–22（含 13/15/16/17/18/19/20/21/22 `?backend=webgl`）全部通过。
- 单测/构建：`npx tsc --noEmit` 通过；`npx vitest run` 33 个测试文件 / 357 个用例全部通过；`npm run build` 产出 `dist/index.js` 181.42 kB（gzip 47.46 kB）、`dist/Material-*.js` 9.70 kB、`dist/three/index.js` 6.85 kB。
- 已知限制：`Timeline` 仅标量与 Vec3 轨道（无颜色/四元数专用轨道与叠加层）；`CameraPath` 无匀速弧长参数化、无自动对焦/景深、无镜头过渡（切镜为硬切）；不提供时间轴编辑器（场景 JSON 序列化与整场景编辑器已在里程碑 30 提供，见 §6.8）。

## 6. 阶段三（里程碑 23）：画质强化

> 已完成（2026-12-17），实施记录见 §6.1。

1. **后处理可扩展**：FXAA 抗锯齿（离屏单采样成片必需）、暗角（vignette）、胶片颗粒（grain）、基础调色（曝光/对比度/饱和度/色调）；`PostProcessing` 选项开放且对 `RenderTarget` 输出路径生效。
2. **自定义后处理 Pass 钩子**：允许用户以 WGSL 全屏 Pass 接入自己的景深/模糊/调色。
3. **软阴影**：方向光阴影图 PCF 多 tap 采样；后续可扩展点光/聚光阴影。
4. **线性色彩工作流**：贴图/顶点色 sRGB 解码与材质线性光照、输出端统一 tonemap + 编码；以显式选项保持现有显示参考材质向后兼容。

### 6.1 实施记录（2026-12-17，已完成）

落地文件：

| 文件 | 内容 |
| --- | --- |
| `src/core/post/shaders.ts` | 合成片元着色器扩展（`CompositeParams { frame, grade, tint, viewport }`：精确分段 sRGB 编码、色调乘色、对比度、饱和度、暗角、哈希颗粒）、`FXAA_FRAGMENT_WGSL`（FXAA 3.11 控制台近似）、`CUSTOM_POST_INTERFACE_WGSL` 与 `assembleCustomPostShader`（自定义 Pass 接口注入与拼接） |
| `src/core/post/PostProcessing.ts` | 新选项与可写字段 `fxaa` / `vignette` / `grain` / `contrast` / `saturation` / `tint` / `time`；`addCustomPass` / `removeCustomPass` / `clearCustomPasses` / `customPasses`；链目标（两张全尺寸 `rgba16float` 乒乓）、合成/FXAA/自定义管线按目标格式缓存、`prepare()` 校验前置到 `render()` 顶部 |
| `src/core/material/assembleMaterial.ts` | WGSL 着色器：`srgbToLinear` / `linearToSrgb` / `decodeColor`；线性标志下解码材质色、顶点色、贴图、环境光与三类光源颜色，输出端按条件编码；阴影采样增加 `shadowSoftness` 3×3 九 tap PCF 分支 |
| `src/core/Renderer.ts` | `ColorSpace`（`'display'` / `'linear'`）、`colorSpace` 选项/可写字段与校验；`FrameUniforms` 扩至 180 float（`renderParams = vec4(shadowSoftness, 1/shadowMapSize, linearWorkflow, outputEncode)`）；有后处理链时不重复做输出 sRGB 编码 |
| `src/core/scene/Light.ts` | `DirectionalLight.shadowSoftness`（默认 0，texel） |
| `src/core/webgl/shaders.ts` / `WebGLRenderer.ts` / `createFallbackRenderer.ts` | GLSL ES 3.00 着色器同步线性解码/编码与 9-tap 比较采样 PCF；`uRenderParams` 打包软阴影半径、纹素大小与线性标志；`colorSpace` 选项/可写字段与校验；fallback 透传并校验 |
| `src/index.ts` | 导出 `ColorSpace`、`CustomPostPass`、`PostProcessingOptions`、`TonemapMode` |
| `tests/postprocessing.test.ts`、`tests/material.test.ts`、`tests/webgl.test.ts`、`tests/renderer-lights.test.ts`、`tests/renderer-shadow.test.ts` | 扩展后处理（FXAA / 调色 / 自定义 Pass / 离屏链）、材质着色器（线性解码编码 / PCF）、WebGL（`uRenderParams` / 线性 / 软阴影）、帧 uniform 打包用例，总计 33 个测试文件 / 372 个用例 |
| `demo/23-quality-pipeline/` | 画质管线演示：后处理控件（FXAA / 自定义锐化 Pass / 暗角 / 颗粒 / 对比 / 饱和 / 色调）、软阴影与线性色彩开关、单帧 1280×720 PNG 导出、后端切换 |

实现要点与取舍：

- **后处理链激活条件**：`fxaa` 或至少一个自定义 Pass 存在时，合成写入全尺寸 `rgba16float` 链目标 A，随后自定义 Pass 按加入顺序乒乓执行，FXAA 若开启则作为最后一级写入目标；否则合成直接写目标（与 M10 行为一致，仅多一层中性调色与精确 sRGB 编码）。合成与 FXAA 管线按目标格式分桶缓存（`post-composite:<format>` / `post-fxaa:<format>`），自定义 Pass 管线按 `post-custom:<name>:<format>` 缓存；链目标随输出尺寸变化重建。
- **精确 sRGB**：`gamma` 由原 `pow(1/2.2)` 替换为分段公式（编码阈值 0.0031308 / 12.92 / 1.055·x^(1/2.4) − 0.055，解码阈值 0.04045），线性工作流与后处理共用同一常量，GLSL 端同步。
- **调色顺序**：`tint` 乘色在对比度之前、对比度围绕 0.5、饱和度按递归亮度系数 `(0.2126, 0.7152, 0.0722)` 混色、暗角在饱和度之后、颗粒最后加性叠加并钳制 `[0, 1]`；默认值除最终钳制外完全中性；数值写入 uniform 前钳制（`vignette`/`grain` 0..1、`contrast`/`saturation` ≥ 0），非有限值回退默认。
- **颗粒确定性**：`post.time` 作为噪声种子，逐帧设为帧时间即得确定性胶片颗粒；demo 23 在预览使用 `previewTime`、导出在 `onFrame` 中设为 `timing.time`，导出后恢复 `previewTime`，使暂停后的重复导出逐字节一致。
- **自定义 Pass 契约**：注入 `struct CustomPostParams { values: array<vec4<f32>, 4> }` 与绑定 `sourceTexture`(0) / `postSampler`(1) / `params`(2)，用户只写 `@fragment fn fs_post(input: FullscreenOutput) -> @location(0) vec4<f32>`；WGSL 在 `addCustomPass` 时编译一次，`params`（≤ 16 个有限标量）每帧重读并在 `prepare()` 中写 uniform；`removeCustomPass` / `clearCustomPasses` 销毁对应缓冲，空 WGSL、超 16 参数或非有限参数在加入时抛英文错误。
- **PCF**：`DirectionalLight.shadowSoftness` 为 3×3 核半径（texel），在 `Renderer` / `WebGLRenderer` 准备阶段钳制到 0..4（非有限 → 0）并写入帧 uniform `renderParams.x`、`renderParams.y = 1/shadowMapSize`；WGSL 用 9 次 `textureSampleCompareLevel` 取均值、GLSL 用 9 次 `texture(uShadowTexture, vec3(uv, reference))`，邻域越出阴影图按受光处理；softness 为 0 时走原单 tap 分支，既有行为不变。
- **线性工作流**：`colorSpace` 默认 `'display'`（逐字节向后兼容），`'linear'` 时在着色器入口按标志解码材质/顶点/贴图/环境光/灯光颜色，光照在线性空间完成；WebGPU 有后处理链时输出编码由合成阶段负责，无链或 WebGL 2 时在片元末尾编码。`glTF` 加载器保持原贴图约定未改。
- **浏览器验收**（无头 Chrome，WebGPU 与 `?backend=webgl`）：见 README「浏览器验收」demo 23 记录（状态与截图确认 FXAA/锐化/调色/软阴影/线性流程均实际生效，单帧导出 1280×720 PNG 校验通过且重复导出 sha256 一致，WebGL 2 后处理控件置灰、线性流程与软阴影仍生效，回归 demo 01–23 全部通过、无控制台错误）。
- 单测/构建：`npx tsc --noEmit` 通过；`npx vitest run` 33 个测试文件 / 372 个用例全部通过；`npm run build` 产出 `dist/index.js` 197.78 kB（gzip 51.46 kB）、`dist/Material-*.js` 9.70 kB、`dist/three/index.js` 6.85 kB。
- 已知限制：FXAA 为质量优先的控制台近似，无 TAA / MSAA / 超采样；Bloom 仍为单一倍率半分辨率；颗粒为单尺度哈希噪声；自定义 Pass 为单输入单输出顺序链（无多输入 / MRT / 降采样辅助目标 / 计算着色器，不参与 Bloom）；PCF 仅方向光固定 3×3 核（无泊松盘 / PCSS，点光与聚光仍不投射阴影）；线性工作流为显式开关而非全管线色彩管理（`RenderTarget` 仍 8-bit、`srgb` 视图不自动解码、`normalMap` 不解码、glTF 保持原约定、three 适配层不受影响）；WebGL 2 回退不支持后处理链；序列导出仍由回调落盘、无内置视频封装。

### 6.2 里程碑 24 交付补充（PBR 材质 / MSAA / 导出降级，2026-12-17）

在出片管线之上补齐成片画质与交付便利项：

- **PBR 金属度-粗糙度材质**：`PbrMaterial` + `pbrDefinition` + `src/materials/wgsl/pbr.wgsl`（GGX / Smith / Schlick，metalness / roughness / occlusionStrength / emissive，`metallicRoughnessMap` G=粗糙度 B=金属度，`occlusionMap`、`emissiveMap`）；`MaterialUniforms` 16 floats，group 1 绑定 0..6；WebGPU、WebGL 2、three 通道 B 与 glTF 加载器（含 `KHR_materials_emissive_strength`、`doubleSided`、`BLEND`、`unlit`）统一使用同一 PBR 定义；自定义 `defineMaterial` 可通过可选 `pbrAmbientFunction` / `pbrLightFunction` 契约接入 PBR（旧签名自动包装）。离线出片中的金属/自发光镜头可直接使用该材质，仍建议配合 `colorSpace: 'linear'` 与后处理链。
- **4× MSAA**：`RendererOptions.msaa?: 1 | 4`（WebGPU 场景 Pass 4× 颜色 + `depth24plus-stencil8` 深度并解析到画布 / `RenderTarget` / 后处理链 HDR 目标）；对几何边缘抗锯齿有效，`encodePng` / `readRenderTarget` 读取的解析结果与 `msaa: 1` 路径一致；WebGL 2 仅在显式传入 `msaa` 时映射上下文 `antialias`（离线导出时 `readPixels` 仍受上下文抗锯齿设置影响）。
- **ZIP 导出降级**：`encodeZip(entries)`（store-only、UTF-8 文件名、无 Zip64）+ `downloadBlob(blob, filename)`；demo 21 / 22 在浏览器不支持 `showDirectoryPicker` 时自动生成 `wgsl-engine-sequence.zip`（48 帧）/ `wgsl-engine-timeline.zip`（72 帧）并触发下载，替代逐帧写入目录，离线出片流程在任意浏览器均可完整走通（成片仍由外部工具转视频）。
- 验证（无头 Chrome，WebGPU 与 `?backend=webgl`）：demo 21 ZIP 降级导出 48 个 store-only PNG 条目（WebGPU 2,605,800 字节 / WebGL 2,678,001 字节），demo 22 ZIP 降级导出 72 个互异 PNG 条目（WebGPU 3,755,057 字节 / WebGL 3,883,547 字节），条目名连续、PNG 签名、中央目录偏移与状态栏帧数一致；demo 24 在 WebGPU 1×/4× 与 WebGL 2 1×/4× 四种组合验证 PBR 外观、粗糙度滑杆与 4× MSAA；回归 demo 01–24 全部通过，无控制台错误。
- 单测/构建：`npx tsc --noEmit` 通过；`npx vitest run` 35 个测试文件 / 390 个用例全部通过；`npm run build` 产出 `dist/index.js` 212.31 kB（gzip 55.50 kB）、`dist/Material-*.js` 11.25 kB、`dist/three/index.js` 11.40 kB。

### 6.3 里程碑 25 交付补充（点/聚光阴影与 WebGL 2 内置后处理，2026-12-17）

在出片管线之上补齐影视布光常用的局部光源阴影与 WebGL 2 端的成片后处理：

- **聚光 / 点光阴影**：`SpotLight` / `PointLight` 新增 `castShadow` / `shadowMapSize`（默认 512）/ `shadowBias` / `shadowNormalBias` / `shadowStrength` / `shadowSoftness`（0..4 texel，3×3 PCF）；各取第一盏 `castShadow` 光源生效。聚光为单张透视阴影图（`fov = 2 × angle`，近裁面 `max(1e-5, min(range × 0.05, 0.05))`、远裁面 `max(range, near + 1e-4)`）；点光为 6 层深度 2D 数组纹理（`+X, −X, +Y, −Y, +Z, −Z`，每面 90° 透视）。WebGPU 与 WebGL 2 双后端支持，离线 `renderSequence` 逐帧捕获同样包含局部光源阴影（相机、阴影 Pass、后处理随每帧 `onFrame` 状态一起生效）；`FrameUniforms` 212 floats，阴影深度 Pass uniform 槽位 8 个（方向光 / 聚光 / 点光六面）。
- **点光参考深度修正（出片相关）**：立方体面透视投影写入的深度是沿面主轴方向（`|delta|` 最大分量）的深度而非欧氏距离，片元采样时参考深度必须用 `axial = max(|dx|, |dy|, |dz|)` 计算 `(far / (far − near)) × (1 − near / axial) − bias`，否则离轴片元会被误判为自阴影并出现斜向接缝；WGSL 与 GLSL 已统一该公式。
- **WebGL 2 内置后处理链**：`WebGLPostProcessing` 在 WebGL 2 上运行与 WebGPU 相同的内置阶段（HDR 场景目标 → Bloom 提取 / 半分辨率高斯模糊 → 合成 tonemap / 精确 sRGB / 调色 → FXAA），`WebGLRendererOptions.postProcessing` 与 `createFallbackRenderer` 透传同一份 `PostProcessingOptions`；上下文支持浮点颜色附件时内部目标为 `RGBA16F`（`post.hdr === true`），否则回退 `RGBA8`；离线导出在 WebGL 2 端经 `readPixels()` 读取合成后的最终画布帧，因此预览与出片在 WebGL 2 端同样带有 Bloom / tonemap / 调色 / FXAA。自定义 WGSL 后处理 Pass（如 demo 23 的锐化）仍仅 WebGPU 支持。
- 验证（无头 Chrome，WebGPU 与 `?backend=webgl`）：demo 25 验证聚光透视阴影、点光立方体六面阴影（木箱 / 立柱受光面正常、无自阴影与斜向接缝）、平行光阴影开关、PCF 软 / 硬阴影切换、后处理 / FXAA / Bloom / 暗角 / 颗粒控件与动画暂停，两后端截图一致、无控制台错误；demo 23 WebGL 2 端内置后处理链生效（仅自定义锐化置灰）；回归 demo 01–25（含 13/15/16/17/18/19/20/21/22/23/24/25 的 `?backend=webgl`）全部通过。
- 单测/构建：`npx tsc --noEmit` 通过；`npx vitest run` 35 个测试文件 / 401 个用例全部通过；`npm run build` 产出 `dist/index.js` 255.20 kB（gzip 64.00 kB）、`dist/Material-*.js` 11.25 kB、`dist/three/index.js` 11.40 kB。
- 已知限制：点光 / 聚光 / 方向光阴影各仅第一盏 `castShadow` 生效（无多阴影图集 / 级联）；点光立方体面边缘的 PCF 邻域越界按受光处理；WebGL 2 后处理无自定义 WGSL Pass，且浮点附件不可用时退化为 LDR `RGBA8`。

### 6.4 里程碑 26 交付补充（glTF 骨骼动画与蒙皮，2026-12-18）

为出片补充角色 / 机械动画的确定性驱动与蒙皮渲染：

- **动画**：`AnimationClip` / `AnimationMixer` 支持 glTF `translation` / `rotation` / `scale` 轨道与 `STEP` / `LINEAR` / `CUBICSPLINE`（四元数 slerp 短弧、Hermite 切线）；`AnimationMixer.setTime(seconds)` 可按固定时间轴逐帧求值，与 `renderSequence` / `Timeline` / `CameraPath` 组合即可把骨骼动画纳入离线出片，无 `requestAnimationFrame` 依赖。
- **蒙皮**：`Skeleton`（≤128 关节，`jointMatrices = world × inverseBind`）与 `SkinnedMesh`（`Geometry.skinData` 4 关节索引 + 4 权重），WebGPU 与 WebGL 2 双后端主 Pass 与阴影 Pass 均支持蒙皮绘制；glTF 加载器自动读取 `skins`、`inverseBindMatrices`、`JOINTS_0` / `WEIGHTS_0` 并生成 `GLTFAsset.animations`。
- 验证（无头 Chrome，WebGPU 与 `?backend=webgl`）：demo 26 验证 `robot.glb`（8 关节、8 网格 / 9 图元、2 段动画）的 `wave` / `spin` 播放、暂停、`pingpong` 循环与 1.5× 速度、跨关节 0.5/0.5 权重混合（含非单位 IBM）与蒙皮阴影；WebGPU 无控制台错误，WebGL 2 仅有一条既有的 glTF PBR 材质近似 Lambert 警告；回归 demo 01–26（含 13/15–26 的 `?backend=webgl`）全部通过。
- 单测/构建：`npx tsc --noEmit` 通过；`npx vitest run` 36 个测试文件 / 419 个用例全部通过；`npm run build` 产出 `dist/index.js` 273.58 kB（gzip 68.59 kB）、`dist/Material-*.js` 11.25 kB、`dist/three/index.js` 11.40 kB。
- 已知限制：不支持 morph target / 形态键与 `weights` 动画通道、多片段混合；`SkinnedMesh` 始终不参与视锥剔除且拾取基于绑定姿态几何；关节矩阵每帧在 CPU 端更新并整体上传。

### 6.5 里程碑 27 交付补充（OBB / BVH / RenderPass / Uniform 单一来源，2026-12-18）

为出片场景提供更紧致的裁剪、更快的拾取与可扩展的帧尾叠加能力（不改变离线导出流程）：

- **剔除与拾取**：`OBB`（`Mesh.getWorldOBB` + `Frustum.intersectsOBB`）替代世界 AABB 做普通网格主视锥剔除；`Geometry.computeBVH()` 懒构建逐几何体 BVH，`Raycaster` 改用世界 OBB broadphase + BVH narrowphase，离线预览或交互式分镜定位网格更快。
- **RenderPass 抽象**：`core/pass/` 抽出 `RenderPass` 基类与 `encodeScenePass` / `encodeShadowPass`；`Renderer.passes` / `addPass` / `removePass` 允许注册自定义帧尾 pass（共享编码器 `wgsl-engine:passes`，`loadOp: 'load'` 叠加到最终颜色 / `RenderTarget` 视图）。仅 WebGPU 主路径执行（`renderFrame()`、WebGL 2 与 three 适配层不执行），pass 不随 `Renderer.destroy()` 自动销毁。
- **Uniform 单一来源**：`uniformLayout.ts` 生成帧（212 floats）/ 材质（16）/ 物体（32）布局的 TS 偏移、WGSL struct 与 GLSL 声明，WebGPU / WebGL 着色器与 `Material` 打包均由它生成，避免帧布局多处手写漂移。
- 验证（无头 Chrome，WebGPU 与 `?backend=webgl`）：demo 27 验证 OBB 剔除统计（38 绘制 / 15 剔除，OBB 15 vs AABB 14）、BVH 球体拾取与自定义叠加层（WebGPU 显示、关闭消失；WebGL 2 置灰）；回归 demo 01–27（41 次页面加载）全部通过；单测 39 文件 / 440 用例；构建 `dist/index.js` 285.68 kB（gzip 71.67 kB）。
- 已知限制：`OBB.applyMatrix4` 假设无剪切；BVH 按几何体缓存（无场景级 BVH）；自定义 `RenderPass` 仅 WebGPU 且无独立深度附件 / 离屏多 pass 链式编排；three 适配层不参与帧 uniform 布局。

### 6.6 里程碑 28 交付补充（高度图地形 / 分块 LOD / 距离雾，2026-12-18）

为出片场景补齐自然环境底板（不改变离线导出流程，`renderSequence` 逐帧捕获自动包含地形与雾）：

- **地形**：`createTerrainGeometry` 由行主序高度图生成带全局 UV、中心差分法线与外圈裙边的网格（`step` 抽稀与子区域可选）；`Terrain extends Group` 按 `chunksX × chunksZ` 分块、每块生成 `lodLevels` 级抽稀 `Mesh`（步长 1/2/4…），`update(cameraPosition)` 按块世界 AABB 到相机的距离切换 LOD（`lodDistances` 可配），`lodCounts` / `activeTriangles` / `fullTriangles` 提供统计，`getHeightAt(x, z)` 双线性采样贴地，适合离线镜头中静态山川与贴地植被/建筑。可配 PBR 材质（烘焙颜色 + 法线贴图）与阴影；多层 splat 混合需离线烘焙或自定义 `defineMaterial`。
- **距离雾**：`Fog`（`mode: 'linear'` 用 `near/far`，`'exp2'` 用 `density`）挂到 `scene.fog`，在 WGSL 与 GLSL 材质着色器内完成距离雾混合（线性流程下雾色解码、输出端编码），天空穹顶等可 `fog: false`；帧 uniform 追加 `fogColor` @212 / `fogParams` @216（共 220 floats / 880 字节）。雾随每帧状态打包，离线导出与预览一致。
- 验证（无头 Chrome，WebGPU 与 `?backend=webgl`）：demo 28 验证 LOD 状态（初始 `2/10/4`、11,776 / 36,864 三角形；关闭 LOD `16/0/0`）、雾开关与线性 / 指数平方（能见度 150 → 密度 0.01067）切换、远/近相机 LOD 切换（`0/0/16` 与 `10/6/0`），两后端状态一致且零警告；回归 demo 01–28（43 次页面加载）全部通过且零控制台错误与警告；单测 40 文件 / 457 用例；构建 `dist/index.js` 298.59 kB（gzip 75.30 kB）。
- 已知限制：无地形多层 splat 着色器、无高度雾 / 体积雾、LOD 为离散跳变（无形变过渡）、无 GPU 高度位移与物理碰撞；`Fog` 不被 three 适配层读取。

### 6.7 里程碑 29 交付补充（大世界地形复制 / Transport 变换 / 高度雕刻编辑，2026-12-18）

为大世界与自然环境场景补齐地形拼装、变换与手工雕琢能力（不改变离线导出流程，`renderSequence` 逐帧捕获自动包含编辑后的地形；离线出片请在开始渲染前把最终高度通过 `setHeights()` / `applyBrush()` 写入，渲染循环中不要持续修改高度）：

- **几何原地刷新**：`Geometry.updateVertices(vertices)` 在拓扑不变时原地更新顶点数据（WebGPU `queue.writeBuffer` / WebGL 2 `bufferSubData`，`version` 计数器驱动 WebGL 侧按需重传），`Mesh.setGeometry()` 可替换几何体；`OrbitController.enabled` 可临时禁用拖拽让位给编辑手势（滚轮缩放保留）。
- **共享几何复制与 Transport**：`Terrain.clone({ shareGeometry = true, material?, label?, copyTransform?, copyLodEnabled?, castShadow? })` 默认共享同一组块几何（`geometryRefs` 引用计数，零额外 GPU 缓冲），`setTransform({ position?, rotation?, scale? })` 调整位移 / 旋转 / 缩放，`getWorldBounds()` / `getWorldHeightAt(x, z)` / 解析 `raycast(origin, direction)` 支持任意变换下的查询与拾取；写时复制保证编辑某块不影响其他共享地块，`destroy()` 按引用计数幂等释放。
- **高度雕刻**：`createTerrainGeometryData(options)` + `colorAt(height, slope, x, z)` 支持逐顶点配色（可按高度 / 坡度调色板）；`getHeights()` / `setHeights()` 与 `applyBrush({ mode: 'raise' | 'lower' | 'smooth' | 'flatten', x, z, radius, strength?, targetHeight? })` 只重建受影响分块的所有 LOD（含 ±1 邻块）并刷新 `minHeight` / `maxHeight`；可先在地形编辑器（demo 29）里堆叠 / 削平山脊、叠加克隆成复合地形，再用于离线镜头。
- 验证（无头 Chrome，WebGPU 与 `?backend=webgl`）：demo 29 验证共享几何三地块（`geometryRefs = 3`）、雕刻模式禁用轨道拖拽与贴地笔刷指示环、抬升 / 下压 / 平滑 / 压平笔画、写时复制分离（`geometryRefs` 1 / 最大 2）、撤销 / 重做 / 重置、复制相邻地块与叠加克隆、Transport 五个滑杆、删除地块与空状态，两后端 35/35 项检查通过且零控制台错误与警告；回归 demo 01–29（45 次页面加载）全部通过；单测 41 文件 / 478 用例；构建 `dist/index.js` 310.59 kB（gzip 78.66 kB）。
- 已知限制：克隆共享要求网格布局一致；`setTransform` / `getWorldHeightAt` 仅在位移 + 绕 Y 旋转 + 轴缩放（无剪切）下精确；`raycast` 为解析双线性高度场（不依赖 LOD 网格）；编辑为 CPU 逐分块重建，无笔刷层 / 内置撤销栈 / 地形持久化格式；无多层 splat 着色器与跨地块接缝法线融合。

### 6.8 里程碑 30 交付补充（整场景编辑器与场景 JSON 序列化，2026-12-18）

为出片与交互场景补齐人工编辑能力（不改变离线导出流程；编辑完成后仍由 `renderSequence` + `Timeline` / `CameraPath` 按确定性时间轴捕获）：

- **编辑器工具集（`src/editor/`）**：`CommandHistory`（`execute` / `push` / `undo` / `redo` / `clear`，`limit` 默认 100，截断 redo 栈与超限丢弃均调用命令 `dispose()`）；`TransformGizmo`（世界轴平移、旋转环、轴缩放；`hitTest` / `beginDrag` / `dragUpdate` / `endDrag`；点光 / 聚光仅平移；`update(camera)` 屏幕恒定尺寸并自动隐藏不支持的模式）；`SceneEditor`（拾取与选中跳过 helper / 不可见节点，`addHelper` / `removeHelper`，变换读写，`addObject` / `addLight` / `deleteSelection` / `deleteObject` / `duplicateSelection`，`commitTerrainHeights`，`serialize`，`undo` / `redo`，`onChange`）；`quaternionFromEulerXYZ` 修正并导出。
- **场景文档 JSON**：`serializeScene` / `deserializeScene`（`SCENE_DOCUMENT_VERSION = 1`）输出纯 JSON `{ version, camera, fog, lights, nodes }`，节点支持 `group` / `mesh` / `terrain`，内置材质（Basic / Lambert / Blinn-Phong / PBR）标量与渲染状态、primitive 几何 / `PrimitiveGeometrySource`、灯光（环境光 / 方向光 / 点光 / 聚光，含阴影参数）、雾与相机可往返；地形记录分块 / LOD 配置、`colorAt` 调色板 id 与 base64 小端 float32 高度数组；校验失败与缺失调色板映射抛英文错误；`InstancedMesh` / `SkinnedMesh` 不支持序列化。
- **与出片流程的关系**：可用 demo 30 搭好场景（对象、灯光、地形雕刻）→「保存 JSON」→ 在出片脚本或页面中 `fetch` 文档后 `deserializeScene` + `applyTo(scene, { camera })` 重建（`device` 传 `null` 保留 CPU 数据，或传 WebGPU 设备直接上传）→ 再接入 `Timeline` / `CameraPath` 与 `renderSequence` 导出帧或序列。场景文档只描述静态场景，动画与镜头仍由代码 / `Timeline` / `CameraPath` 定义。
- **验证（无头 Chrome，WebGPU 与 `?backend=webgl`）**：demo 30 两后端各 66 项交互检查通过（场景 / 场景树 / 拾取 / gizmo 平移旋转缩放 / 属性检查器 / 添加对象与灯光 / 地形复制共享几何 / 撤销重做 / 雕刻提交 / 场景 JSON 保存与下载字节校验 / 加载恢复与非法文档错误 / 重置 / 快捷键），零控制台错误与警告；回归 demo 01–30（47 次页面加载）全部通过；单测 44 文件 / 515 用例；构建 `dist/index.js` 360.02 kB（gzip 90.43 kB）。
- **已知限制**：序列化不含贴图、自定义 `defineMaterial` 材质、`InstancedMesh` 与 `SkinnedMesh`；地形 `colorAt` 需外部调色板映射；撤销栈仅覆盖添加 / 删除 / 复制 / 变换 / 雕刻高度提交，属性面板修改不入栈；gizmo 对灯光仅平移、旋转 / 缩放用欧拉角；无多选、层级拖拽重排、场景合并与文档版本迁移；JSON + base64 无二进制压缩。

## 7. 非目标（明确不放进核心库）

- 视频容器封装（MP4/WebM muxer）、音频轨与音画同步、字幕/片头片尾：交给 ffmpeg 或上层编排（里程碑 24 仅提供无压缩 ZIP 打包下载降级，不含视频封装）。
- glTF 动画仅支持节点 TRS 轨道（`STEP` / `LINEAR` / `CUBICSPLINE`）与单片段播放，morph target / 形态键与多片段混合不在核心库内，后续按需评估。
- 时间轴编辑器：场景静态搭建与 JSON 序列化已由里程碑 30 的 `SceneEditor` / `sceneDocument` 提供（见 §6.8），但动画与镜头仍以代码定义（`Timeline` / `CameraPath`）为准。
- 文字渲染与 2D 叠加：由后期合成处理。
