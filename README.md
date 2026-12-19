# wgsl-engine

一个用 TypeScript + 原生 WebGPU/WGSL 从零编写的 3D 渲染引擎，核心零运行时依赖，自带可选的 three.js 适配层。

设计主线是 **“一份 WGSL，两个宿主”**：材质写成不含任何绑定的纯 WGSL 函数，同一份源码既能被本引擎自动包装成完整管线，也能通过 three.js TSL 的 `wgslFn` 挂到 three 的 `NodeMaterial` 上；引擎还可以把场景渲染到与 three 共享的 `GPUTexture` 中，由 three 零拷贝采样合成。

> 当前版本 `0.0.1`，首版里程碑（M0–M6）与全部后续演进项（纹理、透明、阴影、实例化、后处理、glTF、计算、WebGL 回退、场景图与视锥剔除、正交相机、逐材质渲染状态、可见性与射线拾取、变换脏标记 / 阴影 Pass 剔除 / 统一资源释放、纹理 mipmap 与各向异性过滤、自定义混合因子与混合方程 / 逐材质深度偏置 / 模板测试、点光源与聚光、离线帧渲染与 PNG 导出、时间轴动画与相机路径、画质强化（FXAA / 调色 / 自定义后处理 Pass / PCF 软阴影 / 线性色彩）、PBR 材质与 MSAA、导出 ZIP 降级与 three 适配补齐（里程碑 24）、点光源 / 聚光阴影与 WebGL 2 内置后处理链（里程碑 25）、glTF 骨骼动画与蒙皮（里程碑 26）、OBB / BVH 剔除与拾取 / 自定义 RenderPass / uniform 布局单一来源（里程碑 27）、高度图地形（分块 LOD + 裙边防裂缝）与距离雾（里程碑 28）、大世界地形复制 / Transport 变换与高度雕刻编辑（里程碑 29）、整场景编辑器（撤销重做、变换 gizmo、场景文档 JSON 序列化与反序列化，里程碑 30）、GPU 逐实例视锥剔除与间接实例化绘制 / GPU 时间戳帧计时与帧统计基准（里程碑 31）、离线 Cluster DAG 管线（Morton 叶簇 + 边界锁定 QEM 简化 + `.wglmesh` 二进制资产 + 运行时视锥 / 屏幕误差 LOD 切面，里程碑 32）、基于 Cluster DAG 的 nanite 风格多示例（实例场分档 LOD、地形组合场景、切面可视化，里程碑 33）、GPU 驱动 Cluster 切面与逐簇间接绘制（Compute 切面 + 逐簇 `drawIndexedIndirect` + 异步统计回读，Milestone 34），以及参照 `threejs-nanites` 的 GPU 驱动 Nanite 渲染管线（`src/core/nanite/`：离线树皮 / 叶片 DAG 与 `.wgnm` 模型、Compute 实例与簇切面、树皮 / 叶片间接列表与阴影变体、异步统计回读，里程碑 35）、树组件模板与组件素材库（`src/components/`：参数化树模板、参数 Schema / 哈希 / LRU 变体缓存、`buildNaniteScene` 多实例打包，里程碑 36）、动态场景与场景文档 v2（`packNaniteInstances` 12 float 实例布局与逐实例 tint、`NaniteRenderer.setInstances` 增量更新、`scatter.ts` 地形贴地 / 确定性散布、`runtime.ts` `buildRuntimeScene` 统一装配、Demo 38 增删 / 散布 / 保存加载，里程碑 37）以及专业场景编辑器 v1（`src/components/thumbnail.ts` 纯 CPU 缩略图、`src/editor/ComponentEditor.ts` 组件场景控制器、Demo 39 三栏编辑器：资产库拖放 / 场景树多选 / 参数检查器自动生成 / 刷选种树 / 变体缩略图 / 撤销重做 / JSON v2 保存加载 / 编辑播放切换 / 双后端，里程碑 38）以及资产管线与导入转换（`src/core/nanite/stream.ts` 分块流式解码、`src/core/offline/gzip.ts`、`src/components/import/` OBJ / glTF / GLB 导入与导入组件模板、`rock` / `bush` / `grass` 参数化内置模板、`src/components/assets.ts` 资产包烘焙与预烘焙加载、离线 CLI `npm run build:assets` / `npm run convert:model` 与 Demo 40 资产管线，里程碑 39），以及应用运行时与大场景（`src/runtime/`：`AutoQualityController` 自动画质（`tau` 与渲染缩放闭环）、`buildCpuCutGeometry` / `averageTextureColor` WebGL 2 CPU 切面回退、`createDefaultComponentLibrary`、`createSceneTemplate` 确定性场景模板（grove / forest / meadow）、`mountComponentViewer` 独立运行时查看器、`exportStaticViewerHtml` 单文件静态导出、`.wgnm` 头 `stats.ms` 归一化确定性修复与 Demo 41，里程碑 40）均已完成，详细架构与缺口见 [docs/architecture.md](docs/architecture.md)，视频出片管线规划见 [docs/video-pipeline.md](docs/video-pipeline.md)。

## 特性

- **WebGPU 渲染核心**：适配器/设备初始化、WGSL 编译错误定位（行号 + 源码上下文 + 光标）、`PipelineCache`、顶点/索引缓冲与深度测试、背面剔除、resize/DPR 适配
- **自研数学**：`Vec3`、`Mat4`（列主序，WebGPU 深度范围 `[0, 1]` 透视投影、正交投影、视图、法线矩阵、通用 4×4 求逆 `invert()`、`compose` / `decompose`）、四元数工具 `slerpQuaternion`（短弧 slerp、目标取反处理、退化回退线性插值）与 `quaternionToEulerXYZ`（含万向锁处理）、`BoundingSphere`（含 `applyMatrix4` 按最大轴缩放更新半径）、`BoundingBox`（AABB：从交错顶点计算、`applyMatrix4` Arvo 变换、合并/包含/球与盒相交、slab 射线求交 `intersectRay`）、`Frustum`（从视图投影矩阵提取 6 个归一化平面并做球体与 AABB p-vertex 相交测试）
- **相机与交互**：`Camera` 抽象基类（共享视图/视图投影矩阵、位置/目标/朝向、`near`/`far`、`getWorldHeight(distance)`）；`PerspectiveCamera` 与 `OrthographicCamera`（`left/right/bottom/top`、`zoom`）；`OrbitController` 同时支持两类相机（透视滚轮缩放轨道半径，正交滚轮调整 `zoom`，平移速度按当前可见世界高度换算）
- **场景图与视锥剔除**：`Object3D` 支持父子层级（`add` / `remove` / `parent` / `children`，拒绝自环与后代环）、`name` 与可见性开关 `visible`（隐藏子树不渲染、不投射阴影、不计入绘制/剔除统计、不参与拾取）、本地矩阵与递归世界矩阵 `updateWorldMatrix()`、`traverse()`；`Group extends Object3D`；`Scene extends Object3D` 并继续承载灯光；`Geometry.computeBoundingBox()` 缓存本地 AABB，`Mesh.frustumCulled`（默认开启）基于 `getWorldBoundingBox()`（本地 AABB 经 `worldMatrix` 变换）做 AABB 视锥剔除，`InstancedMesh.computeBoundingSphere()` 按活跃实例 CPU 数据将本地几何包围球中心与半径经实例世界矩阵变换后求并（未计算则不剔除）；WebGPU `Renderer` 与 `WebGLRenderer` 共用 `collectDrawables`，暴露 `frustumCulling` 开关与 `renderer.stats`（`drawn` / `culled` / `shadowDrawn` / `shadowCulled` / `transformsUpdated` / `transformsSkipped`）；变换脏标记按节点缓存位置/旋转/缩放快照与父世界矩阵，未变化节点跳过矩阵合成，重挂载/摘除/`updateMatrix()` 自动刷新；阴影投射体按光源阴影视锥独立剔除（不受相机剔除影响）；`Scene.destroy()` 统一释放场景持有的几何体、实例缓冲与材质贴图
- **射线拾取**：`Raycaster` 支持 `set(origin, direction)` 与 `setFromCamera(camera, ndcX, ndcY)`（透视与正交相机通用），`intersectObject(object, recursive)` / `intersectObjects(objects, recursive)` 返回按距离升序的命中列表（`object` / `faceIndex` / `instanceId` / `distance` / `point`）；双面 Möller–Trumbore 逐三角形求交，支持层级 `Group` 世界矩阵、`Object3D.visible` 跳过与 `InstancedMesh` 逐实例命中（返回 `instanceId`）
- **材质与光照**：`Basic` / `Lambert` / `Blinn-Phong` / `PbrMaterial`（金属度-粗糙度 PBR：GGX 法线分布、Smith 几何遮蔽、Schlick 菲涅尔、`metallic` / `roughness` / `occlusionStrength`、`emissive` 自发光，支持 `metallicRoughnessMap` / `occlusionMap` / `emissiveMap`，WebGPU 与 WebGL 2 双后端一致），`defineMaterial` 自定义纯 WGSL 材质（新增可选 `pbrAmbientFunction` / `pbrLightFunction` 契约，旧的 3 参 / 6 参定义保持兼容）；环境光 + 最多 4 盏方向光 + 最多 4 盏点光源（`PointLight`，有限范围距离衰减）与 4 盏聚光（`SpotLight`，有限范围 + 光锥平滑衰减）；同一套光照循环同时适用于内置材质与自定义 `lightFunction`
- **MSAA 多重采样**：`new Renderer(engine, { msaa: 4 })`（默认 1）为场景 Pass 启用 4× MSAA——懒创建并缓存与输出同格式的 4× 颜色目标与 `depth24plus-stencil8` 4× 深度目标，主 Pass `storeOp: 'discard'` 并 `resolveTarget` 解析到画布 / `RenderTarget` / 后处理链目标，尺寸变化自动重建、`destroy()` 释放；`createFallbackRenderer` 透传 `msaa`，WebGL 2 仅在显式传入 `msaa`（`4` → `antialias: true`，`1` → `false`，未传保持默认开启）时映射到上下文抗锯齿
- **纹理与 UV**：顶点布局含 `uv`（stride 44：`position / normal / color / uv`），`Texture`（`fromData` / `fromSource` / `loadTexture`，rgba8unorm + 采样器选项），材质 `map` / `normalMap` / `normalScale` / `uvScale`，基于导数的切线空间法线映射（引擎与 three 适配层共用同一份 `normalMap.wgsl`），贴图可在运行时动态切换并自动重绑 bind group；`generateMipmaps` / `mipmapFilter` / `maxAnisotropy`：WebGPU 由 `MipmapGenerator` 用 WGSL 全屏 blit 逐级生成 mip 链，WebGL 2 调 `gl.generateMipmap` 并按需启用 `EXT_texture_filter_anisotropic`，同一场景双后端一致的 mipmap 与各向异性过滤
- **透明混合排序**：材质 `opacity`（写入 `color.a`）与 `transparent` / `depthWrite`（默认随 `opacity < 1` 或非标准混合模式自动推导，可显式覆盖）；渲染器先绘制不透明物体并写深度，再按到相机的距离由远及近绘制透明物体，支持标准 alpha / 加色 / 乘色混合，透明默认不写深度；贴图 alpha 乘入不透明度
- **逐材质渲染状态**：每个材质独立配置 `cullMode`（`none` / `front` / `back`，默认 `back`）、`frontFace`（`ccw` / `cw`，默认 `ccw`）、`blendMode`（`normal` / `additive` / `multiply`，默认 `normal`）、`depthCompare`（`never` / `less` / `equal` / `less-equal` / `greater` / `not-equal` / `greater-equal` / `always`，默认 `less`）、自定义混合 `blend`（逐通道源/目标因子 + 颜色/alpha 混合方程，覆盖预设）、`depthBias` / `depthBiasSlopeScale` / `depthBiasClamp` 深度偏置与 `stencil` 模板状态（比较、参考值、读写掩码、失败/深度失败/通过操作）；双面渲染时背面自动翻转法线参与光照与法线映射；主 Pass 与阴影深度 Pass（仅剔除与绕序）按材质状态生成并缓存管线，WebGL 后端按材质逐项映射 GL 状态（`blendFuncSeparate` / `blendEquationSeparate` / `polygonOffset` / 模板函数与操作）；`createThreeMaterial` 同步映射 `side` / `blending` / `depthFunc`、自定义混合因子/方程 → `CustomBlending`、模板状态 → `*StencilFunc` / `*StencilOp`、深度偏置 → `polygonOffset`
- **后处理链（Bloom / Tonemap / 调色 / FXAA / 自定义 Pass）**：`new Renderer(engine, { postProcessing: {...} })` 启用，场景先渲染到 `rgba16float` HDR 离屏目标，再经全屏三角形 Pass 链完成阈值提取 → 半分辨率高斯模糊（可配置 1–4 次）→ 合成（Bloom 叠加、曝光、ACES / Reinhard / 无 tonemap、精确分段 sRGB 编码、色调 `tint` 乘色、对比度、饱和度、暗角 `vignette`、胶片颗粒 `grain`）→ 自定义 WGSL 全屏 Pass（按加入顺序）→ FXAA，输出到画布或任意 `RenderTarget`；启用 FXAA 或自定义 Pass 时在两张全尺寸 `rgba16float` 链目标间乒乓，参数可在运行时实时改写，不启用时保持原有直出路径
- **自定义后处理 Pass 钩子**：`post.addCustomPass({ name?, wgsl, params? })` / `removeCustomPass(pass)` / `clearCustomPasses()` / `customPasses`——用户只需提供 `@fragment fn fs_post(input: FullscreenOutput) -> @location(0) vec4<f32>`，接口自动注入 `sourceTexture`（上一阶段结果）、`postSampler` 与 `params.values`（最多 16 个标量，每帧重新读取，非有限值按 0 处理）；WGSL 在加入时编译一次，管线按目标格式缓存，`name` 缺省为 `custom-<n>`
- **WebGL 2 内置后处理链**：`new WebGLRenderer(canvas, { postProcessing: {...} })` 在 WebGL 2 上运行与 WebGPU 相同的内置阶段（场景离屏目标 → Bloom 阈值提取 / 半分辨率高斯模糊 → 合成：曝光、ACES / Reinhard / 无 tonemap、精确分段 sRGB 编码、`tint` / 对比度 / 饱和度 / 暗角 / 颗粒 → FXAA），`WebGLPostProcessing` 与控制台 `PostProcessing` 同名字段（`enabled` / `bloom` / `bloomThreshold` / `bloomIntensity` / `bloomIterations` / `exposure` / `tonemap` / `gamma` / `fxaa` / `vignette` / `grain` / `contrast` / `saturation` / `tint` / `time`），`createFallbackRenderer` 透传 `postProcessing`；上下文支持 `EXT_color_buffer_float` / `EXT_color_buffer_half_float` 时内部目标为 `RGBA16F`（`post.hdr === true`），否则回退 `RGBA8`（LDR 下 Bloom 仍可用）；自定义 WGSL Pass 仅 WebGPU 支持
- **画质强化**：`PostProcessing` 新增 `fxaa`（默认开）、`vignette`、`grain`、`contrast`、`saturation`、`tint` 与时间种子 `time`（设为帧时间即可让颗粒逐帧确定性变化）；`DirectionalLight.shadowSoftness` 开启方向光阴影 3×3 PCF 软阴影（半径 0–4 texel，0 为原有单 tap 硬阴影）；`colorSpace: 'display' | 'linear'`（`Renderer` / `WebGLRenderer` / `createFallbackRenderer` 选项并可运行时改写）切换线性色彩工作流——材质颜色、顶点色、贴图、环境光与方向光/点光/聚光颜色按精确 sRGB 分段曲线解码后再光照，输出端再编码（WebGPU 有后处理链时由合成阶段编码）；默认 `'display'` 保持既有显示参考画质完全不变
- **阴影贴图**：`DirectionalLight` 开启 `castShadow`（仅第一盏开启的方向光生效），以其正交光锥渲染 `depth32float` 深度图（默认 1024²）；`SpotLight` 开启 `castShadow`（仅第一盏开启的聚光生效）以其透视光锥（`fov = 2 × angle`）渲染单张阴影图（默认 512²）；`PointLight` 开启 `castShadow`（仅第一盏开启的点光生效）以 90° 立方体六面投影渲染 6 层 `depth32float` 2D 数组纹理（默认每面 512²）；主 Pass 用硬件深度比较采样（`textureSampleCompareLevel` + `less-equal`）将对应光源的贡献乘以阴影因子，聚光 / 点光与方向光一样支持 `shadowMapSize` / `shadowBias` / `shadowNormalBias` / `shadowStrength` / `shadowSoftness`（3×3 PCF 半径），点光参考深度使用立方体面主轴方向深度（与透视投影写入的深度一致）以避免自阴影；`Mesh.castShadow` 可关闭单个网格的投射；透明材质不投射阴影；WebGPU 与 WebGL 2 双后端一致
- **实例化渲染（Instancing）**：`InstancedMesh` 继承 `Mesh`，共享一份几何体与一份材质，单次 `drawIndexed(indexCount, count)` 绘制大量实例；每实例 144 字节（模型矩阵 mat4 + 法线矩阵 mat4 + 颜色 vec4，顶点属性 location 4–12、`stepMode: 'instance'`），提供 `setMatrixAt` / `setTransformAt` / `setColorAt` / `setCount`（0..capacity 动态控制绘制数量），仅在数据变化时上传；材质着色器生成实例化顶点阶段，阴影深度 Pass 同样支持实例化投射（专用 `wgsl-engine:shadow-instanced` 管线，仅需帧绑定组）
- **离线帧渲染与导出**：`renderSequence(options)` 以固定时间步（`time = startTime + frame / fps`、`delta = 1 / fps`）逐帧驱动场景并顺序 `await` 回调，无 `requestAnimationFrame` / 墙钟依赖；WebGPU 渲染到 `RenderTarget`（默认内部 `rgba8unorm` 目标，可复用外部 `target`）后经 `Renderer.readRenderTarget` 回读（256 字节行对齐去填充、BGRA→RGBA），WebGL 2 临时设置画布尺寸渲染后经 `WebGLRenderer.readPixels` 同步读取并 Y 翻转，两后端统一输出顶层在前的 RGBA8 像素；`encodePng` 用标准 `CompressionStream('deflate')` 零依赖编码 8-bit RGBA PNG；`encodeZip` 提供无压缩（store-only）ZIP 写入器（UTF-8 文件名、`ZipEntry[]` → `Uint8Array`），`downloadBlob(blob, filename)` 触发浏览器下载（demo 21/22 的序列导出在 `showDirectoryPicker` 不可用时自动降级为 ZIP 打包下载）；支持总帧数/时长、起始时间、`AbortSignal` 中止、进度回调与逐帧异步背压
- **时间轴动画与相机路径**：`Timeline` 以 setter 驱动标量 / Vec3（位置、旋转、缩放、灯光强度与颜色）属性轨道，关键帧 + 缓动（`linear` / `smoothstep` / `ease-in` / `ease-out` / `ease-in-out` / 自定义函数），`apply(time)` 幂等求值，支持 `clamp` / `loop` / `ping-pong` 循环模式；`CameraPath` 以 Catmull-Rom 位置样条（非均匀有限差分切线 + 三次 Hermite）驱动相机，配合注视目标或方向、`up`、透视 `fov`、正交 `zoom` 轨道，`cut: true` 关键帧开启硬切镜头，`apply(camera, time)` 与 `renderSequence` 组合即可让预览与离线导出共用同一时间轴
- **glTF 2.0 加载**：`loadGLTF(device, urlOrBuffer, options?)` 支持 `.glb` 二进制容器与 `.gltf` JSON（外部文件、data URI、内嵌 bufferView 图片），解析所有 accessor 组件类型/归一化/byteStride，缺失法线自动按面积加权平滑计算，PBR metallic-roughness 映射为 `PbrMaterial`（`baseColorFactor` / `baseColorTexture`、`metallicFactor` / `roughnessFactor`、`metallicRoughnessTexture`、`normalTexture` + `scale`、`occlusionTexture` + `strength`、`emissiveFactor` / `emissiveTexture` 与 `KHR_materials_emissive_strength`；`doubleSided` → `cullMode: 'none'`；`alphaMode: 'BLEND'` → 透明混合、不投射阴影；`KHR_materials_unlit` → `BasicMaterial`），保留 glTF 节点层级（`roots` 为场景图根节点，局部 TRS 原样保留到 `Object3D`），同一 glTF mesh 的多个节点共享几何体缓存；支持 `skins`（节点挂载 `SkinnedMesh` + `Skeleton`，读取 `JOINTS_0` / `WEIGHTS_0` 与 `inverseBindMatrices`）与 `animations`（`translation` / `rotation` / `scale` 通道，`STEP` / `LINEAR` / `CUBICSPLINE` 采样器，输出 `GLTFAsset.animations` 供 `AnimationMixer` 驱动）；返回 `GLTFAsset`（`roots` / `meshes` / `materials` / `textures` / `geometries` / `animations` / `addTo(scene)` / `destroy()`）
- **glTF 动画与蒙皮**：`AnimationClip`（轨道 `target` + `path` + `interpolation` + `times` + glTF 布局 `values`，`evaluate(time)` 写入目标节点局部变换；`rotation` 按四元数 slerp 短弧插值，`CUBICSPLINE` 按 in-tangent / value / out-tangent 做 Hermite 插值）与 `AnimationMixer`（`update(delta)` / `setTime(seconds)`，`loop: 'once' | 'repeat' | 'pingpong'`、`speed` 含负值倒放、`clipTime` 映射）；`Skeleton`（最多 128 关节，`update()` 打包 `jointMatrices[i] = bones[i].worldMatrix × boneInverses[i]`）与 `SkinnedMesh`（`Geometry.skinData` 4 关节索引 + 4 权重，顶点着色器混合关节矩阵变换位置/法线，忽略网格自身模型矩阵；`frustumCulled` 默认关闭；支持投射阴影）；WGSL 与 GLSL 双后端均支持蒙皮材质与蒙皮阴影 Pass（WebGPU 绑定组 group 3 / 阴影 group 1，WebGL `uJointMatrices[128]` 顶点属性 location 4/5）
- **计算着色器**：`createComputeKernel`（`ComputeKernel`：异步编译 WGSL 并走与图形着色器相同的编译诊断，默认 `layout: 'auto'`，可用 `createBindGroup` 按管线自动布局建绑定组）、`ComputePass` / `runCompute`（一次提交内可连续多次 `dispatchWorkgroups`，适合每帧多步计算）、`StorageBuffer`（存储缓冲：数据/尺寸初始化、`write` 偏移写入、`read` 经暂存缓冲异步回读、4 字节对齐校验）；`InstancedMesh` 实例缓冲与 `Texture` 已带 `STORAGE` / `STORAGE_BINDING` 用途，计算着色器可直接写实例矩阵/颜色与 `texture_storage_2d` 存储纹理并被渲染管线消费
- **WebGL 2 回退**：`createFallbackRenderer` 优先初始化 WebGPU，失败或强制指定时自动回退到 `WebGLRenderer`（原生 WebGL 2 / GLSL ES 3.00）；`device: null` 构造的 `Geometry` / `Texture` / `InstancedMesh` / `loadGLTF` 保留 CPU 数据，同一套场景代码可在两个后端复用；WebGL 后端支持 Basic / Lambert / Blinn-Phong / PBR（`metallicRoughnessMap` / `occlusionMap` / `emissiveMap` 贴图单元 3/4/5）、颜色贴图与法线贴图、透明排序混合、实例化、方向光 / 聚光比较阴影与点光立方体六面数组阴影（`sampler2DShadow` / `sampler2DArrayShadow` + 9-tap PCF）、内置后处理链（Bloom / tonemap / 调色 / FXAA，自定义 WGSL Pass 除外）、点光源与聚光、自定义混合/深度偏置/模板测试、显式 `msaa` 映射到上下文 `antialias` 与 DPR resize
- **高度图地形、分块 LOD 与距离雾（`Terrain` / `createTerrainGeometry` / `Fog`）**：`createTerrainGeometry(options)` 由行主序高度图生成带全局 UV、中心差分法线与可选外圈裙边（`skirt`，沿边向下挤出遮挡 LOD 接缝）的网格，支持 `step` 抽稀与 `startX/endX/startZ/endZ` 子区域；`Terrain extends Group` 按 `chunksX × chunksZ` 分块、每块生成 `lodLevels` 级抽稀 `Mesh`（步长 1/2/4…），`update(cameraPosition)` 按块世界 AABB 到相机距离（`lodDistances`）切换可见 LOD 并统计 `lodCounts` / `activeTriangles` / `fullTriangles`，`getHeightAt(x, z)` 对高度图做双线性采样并乘 `heightScale` 供水面/树木/角色贴地，`lodEnabled` 可一键关闭 LOD；`Fog`（`mode: 'linear' | 'exp2'`、`color`、`near` / `far` 或 `density`）挂在 `scene.fog` 按片元到相机距离对光照结果做线性或指数平方雾混合，材质可逐项 `fog: false` 关闭（如天空穹顶）；雾参数追加到帧 uniform（`fogColor` @212、`fogParams` @216，帧 uniform 共 220 floats / 880 字节），WebGPU WGSL 与 WebGL 2 GLSL 材质着色器均内置 `applyFog`；demo 28 中 129×129 程序化高度图烘焙颜色/法线贴图 + PBR + 2048 方向光阴影 + 天空穹顶 + 树木/石柱按 `getHeightAt` 落地（多层 splat 混合着色器未内置，建议离线烘焙贴图）
- **整场景编辑器工具集（`SceneEditor` / `TransformGizmo` / `CommandHistory` / `sceneDocument`）**：`SceneEditor` 封装拾取选中（`pick` / `select` / `selectAt`，可注册不参与拾取的 helper 对象与灯光标记球）、拖动编辑（`hoverGizmo` / `beginGizmoDrag` / `updateGizmoDrag` / `endGizmoDrag`）、变换读写（`getTransform` / `applyTransform`）、添加 / 删除 / 复制对象与灯光（`addObject` / `addLight` / `deleteSelection` / `deleteObject` / `duplicateSelection`，地形复制沿局部 +X 相邻并共享几何）、雕刻高度提交（`commitTerrainHeights`）、场景文档序列化（`serialize`）与撤销 / 重做（`undo` / `redo`）；`TransformGizmo` 为世界空间三轴平移 / 旋转环 / 缩放 gizmo（锁定支持的模式；点光 / 聚光只支持平移），`hitTest` 命中手柄、`beginDrag` / `dragUpdate` / `endDrag` 驱动目标 `Object3D` 变换；`CommandHistory` 维护 `execute` / `push` / `undo` / `redo` / `clear` 与 `limit`（默认 100），栈截断或超限时自动 `dispose()` 回收命令；`sceneDocument.ts` 提供 `serializeScene` / `deserializeScene`（版本号 `1`）及材质 / 几何 / 相机 / 地形（高度数组 base64、分块与 LOD 参数、`colorAt` 调色板 id）互转，输出可 JSON 序列化的纯数据文档并可重建场景树、灯光、雾与相机
- **离线 Cluster DAG 与运行时 LOD 切面（`buildClusterDag` / `encodeWglMesh` / `ClusterMesh`）**：`buildClusterDag(data, options)` 将源网格三角形按质心 Morton 码排序并切成最多 `maxTriangles`（默认 64）三角形的叶簇，自底向上合并空间相邻簇（`branchingFactor` 默认 2，不产生单子节点父簇），父簇用边界锁定 + 链接条件 + 二次误差（QEM）边折叠简化到 `min(maxTriangles, floor(合并三角形数 × targetRatio))`，边界顶点保持原位与原始属性，父簇误差按折叠路径累加；`ClusterDag` 以全局顶点 / 索引数组存储所有簇（每顶点 11 floats，簇记录 `vertexOffset` / `indexOffset` 可直接 `drawIndexed`），`encodeWglMesh` / `decodeWglMesh` 读写带严格校验的 `.wglmesh` v1 二进制；`selectClusterCut(dag, { viewPosition, projectionScale, errorThreshold, frustum?, worldMatrix? })` 从根 DFS 按 `error * projectionScale / distance > errorThreshold` 选择下降或选中，并可剔除视锥外簇；`ClusterMesh extends Mesh` 接入 `ScenePass` / `ShadowPass` 与 WebGL 2，`updateForCamera(camera, viewportHeight, frustum?)` 增量刷新世界矩阵、切面与统计；`scripts/build-wglmesh.mjs` 离线生成环面纽结、凹凸球体与圆环三份 `.wglmesh` 资产并复用到 demo 32–35 的实例场、地形组合场景与切面可视化示例；WebGPU 下 `ClusterMesh.gpuDriven`（默认关闭）启用 Compute 切面 + 逐簇 `drawIndexedIndirect`：`packClusterRecords` 打包 64 字节簇记录，`CLUSTER_CUT_WGSL` 复刻 CPU 选择规则（视锥 + 投影误差 + 祖先链）并原子统计，`Renderer.readClusterCullingStats(mesh)` 异步回读可见簇 / 三角形 / 层级分布，demo 36 演示并与 CPU 切面对照（WebGL 2 回退 CPU 切面）
- **组件素材库（`ComponentTemplate` / `ComponentLibrary` / `treeComponent`）**：`src/components/` 提供参数化组件资产层——`ParamSpec`（`number` / `integer` / `boolean` / `select` / `color` / `seed`）自动驱动 UI 与参数规范化（数值钳制、整数取整、颜色归一化、uint32 种子），规范排序 FNV-1a 参数哈希，`ComponentTemplate` 注册表与 LRU 变体缓存（键 `${id}@${version}#${hash}@${textureSize}`），`ComponentInstance` 与 `buildNaniteScene` 将实例按 `templateId + 参数` 分组为 `NaniteTypeSource` 并打包实例，变体染色烘焙到纹理层、同变体实例共享 GPU 数据，超过 `NANITE_MAX_TYPES`（64）在构建前抛错；内置 `treeComponent` 参数化树模板（`TreeParams` 默认值 / 范围 / `TREE_PARAM_SPECS`，`buildTreeComponent` 输出树皮 + 叶片 DAG、纹理 / 覆盖率掩码、包围体与统计，几何 LRU 缓存使纯染色修改复用 DAG 仅重染纹理）；`scripts/naniteModelBuilder.ts` 退化为复用同一实现的薄包装，离线 `tree.wgnm` 与运行时模板同源
- **应用运行时与大场景（`src/runtime/`）**：`AutoQualityController`（纯逻辑自动画质：按 `sampleFrames` 帧窗口平均耗时对比目标帧预算 `1000 / targetFps`，超预算 `degradeRatio` 倍先乘 `tauStep` 升 `tau` 至 `maxTau` 再乘 `renderScaleStep` 降 `renderScale` 至 `minRenderScale`，低于 `recoverRatio` 倍先升 `renderScale` 再降 `tau`，冷却窗口与迟滞带防抖，支持 `setEnabled` / `setTargetFps` / `setTau` / `setRenderScale` / `reset` / `addSample` 与英文校验）；`buildCpuCutGeometry(device, dag, error, barkColor, leafColor)` / `averageTextureColor` / `cpuErrorForThreshold`（`dagCut` 合并树皮 + 叶片为 11 float 顶点的 CPU 切面，供 WebGL 2 简化降级与测试复用）；`createDefaultComponentLibrary`（`tree / rock / bush / grass` 内置模板，可用自定义模板覆盖）；`createSceneTemplate(id, { seed? })`（`grove` 76 实例 / `forest` 1,650 实例 / `meadow` 502 实例的确定性 v2 场景文档：地形贴地实例、环境光 + 阴影方向光 + 补光、线性雾与相机）；`mountComponentViewer(options)`（浏览器独立运行时查看器：WebGPU 走 `NaniteRenderer` + `setNanite`，WebGL 2 走 CPU 切面 + `InstancedMesh`，每帧 `resizeToDisplaySize(min(2, dpr * renderScale))`、自动画质决策、统计回读、轨道相机 / 自动旋转 / 阴影、`loadDocument` 文档热替换并保留画质状态、`setErrorThreshold` / `setAutoQuality` / `setTargetFps` / `setRenderScale` / `setAutoOrbit` / `setShadow` / `getStats` / `start` / `stop` / `destroy`）；`exportStaticViewerHtml(options)`（单文件静态查看器 HTML：转义内嵌场景 JSON 与查看器选项、动态 `import(libraryUrl)` 调用 `mountComponentViewer`、暴露 `window.__wgslViewer` / `__wgslViewerReady` / `__wgslViewerError`，`#wgsl-viewer-status` dataset 提供 `ready / backend / mode / instances / variants / triangles / fps / qualityState / tau / renderScale`）
- **资产管线与导入转换（`src/components/import/` / `src/components/assets.ts` / `src/core/nanite/stream.ts`）**：模型导入——`parseObjMesh(text | bytes)`（`v` / `vt` / `vn` / `f`、`v/vt` / `v//vn` / `v/vt/vn`、负索引、多边形扇形三角化、`o` / `g` 命名、缺法线按位置焊接平滑、缺 UV 补 0）与 `convertGltfToMesh(source, options?)`（`.gltf` JSON / 对象与 `.glb`、`options.buffers` / data URI / GLB BIN / `resolveBuffer`、节点层级 TRS / matrix 烘焙、非均匀缩放法线逆转置、负行列式翻绕序、`alphaMode: MASK / BLEND` 的 TRIANGLES 图元转为四顶点叶片卡片、`baseColorFactor` 提示色），`createImportedComponentTemplate` / `buildImportedComponent` / `buildImportedModel` 生成可注册组件模板（`color` / `leafColor` 参数，颜色变化只重染纹理）与 `.wgnm`；内置模板 `rockComponent`（二十面体细分 + 噪声位移 + 底面压平，纯树皮）、`bushComponent`（弯曲管状茎干 + 椭球树冠叶片）、`grassComponent`（垫状根部 + 叶片 alpha 卡片簇，双面叶片管线 + 覆盖率掩码）；资产包 `bakeComponentAssets`（完整 DAG + 粗模 `.wgnm` + 树皮 / 叶片 RGBA 纹理 + PNG 缩略图 + 可选 gzip + FNV-1a 模型哈希 + `wgsl-component-assets` v1 manifest）与 `loadPrebakedTemplates`（读取 / 解压 / 哈希校验 / 解码还原为 `ComponentTemplate[]`，`build` 按参数哈希 + 纹理尺寸命中预烘焙变体）；流式加载 `NaniteModelStreamDecoder` / `readNaniteModelStream`（任意分块 `push`：前缀 → JSON 头 → 粗模 `onCoarse` → 完整 `onFull`）与 `decodeNaniteModelPart`；`gzipBytes` / `gunzipBytes`（`CompressionStream` / `DecompressionStream`，零依赖）；离线 CLI `npm run build:assets`（生成 demo 40 资产包）与 `npm run convert:model -- <input> <output.wgnm>`
- **几何 primitive**：立方体、球体、平面（交错顶点布局 `position / normal / color / uv`，含完整 UV）
- **离屏渲染**：`RenderTarget`（可采样颜色纹理 + 深度，支持 resize、`srgb` 存储视图）
- **three.js 双通道适配**（`wgsl-engine/three`）
  - 通道 A · `ThreeTextureBridge`：共享 `GPUDevice`，引擎渲染进 `GPUTexture`，three 通过 `ExternalTexture` 零拷贝采样显示
  - 通道 B · `createThreeMaterial`：把本库材质 WGSL 包装成 three 的 `NodeMaterial`（支持 `PbrMaterial` 的 PBR 定义、`pbrAmbientFunction` / `pbrLightFunction` 优先接线），支持 three `map` / `normalMap` 与 `normalScale` / `uvScale`，`opacity` / `transparent` / `depthWrite`，`cullMode` / `frontFace` / `blendMode` / `depthCompare`，自定义混合因子/方程、模板测试、深度偏置（`polygonOffset`），灯光支持环境光 + 方向光 + `PointLight` / `SpotLight`（TSL 衰减与光锥计算）
- **完整类型声明**：`npm run build` 产出 ESM + `.d.ts`（含 declaration map）

## 环境要求

- 运行时：支持 WebGPU 的桌面浏览器——Chrome / Edge 113+、Firefox 141+、Safari 26+，需在 `https://` 或 `localhost` 下运行
- 开发：Node.js 20+（开发与验证使用 Node 24）

## 快速开始

```bash
npm install
npm run dev        # Vite 开发服务器，访问 /demo/01-triangle/ … /demo/38-tree-components/
npm run build:nanite   # 重新生成 demo 37 的 tree.wgnm 资产（调用 src/components/tree 同源实现）
npm run build      # 产出 dist/index.js、dist/index.d.ts、dist/three/*
npm test           # vitest 单元测试（Node 环境，无需浏览器）
npm run typecheck  # tsc --noEmit
```

## 使用

### 1. 独立使用引擎

```ts
import {
  AmbientLight,
  BlinnPhongMaterial,
  DirectionalLight,
  Engine,
  Mesh,
  OrbitController,
  PerspectiveCamera,
  Renderer,
  Scene,
  createSphereGeometry,
} from 'wgsl-engine';

const canvas = document.querySelector<HTMLCanvasElement>('#canvas')!;

const engine = new Engine({ canvas, clearColor: { r: 0.035, g: 0.04, b: 0.06, a: 1 } });
await engine.init();
const renderer = new Renderer(engine);

const scene = new Scene();
scene.add(new AmbientLight({ color: 0xffffff, intensity: 0.18 }));
scene.add(new DirectionalLight({ direction: [-0.55, -1, -0.45], color: 0xfff0dd, intensity: 1.25 }));

const sphere = new Mesh(
  createSphereGeometry(engine.device, 0.85, 48, 24),
  new BlinnPhongMaterial({ color: 0xf2735c, shininess: 64 }),
);
scene.add(sphere);

const camera = new PerspectiveCamera({ fov: 45, aspect: 1, position: [0.4, 1.7, 4.6], target: [0, 0, 0] });
const controls = new OrbitController(camera, canvas);

renderer.start(({ time }) => {
  engine.resizeToDisplaySize();
  camera.aspect = canvas.width / canvas.height;
  sphere.rotation.y = time * 0.4;
  controls.update();
  renderer.render(scene, camera);
});
```

### 2. three.js 通道 A：引擎渲染到 GPUTexture，three 零拷贝合成

```ts
import * as THREE from 'three/webgpu';
import { texture } from 'three/tsl';
import { Engine, PerspectiveCamera, Renderer, Scene } from 'wgsl-engine';
import { ThreeTextureBridge } from 'wgsl-engine/three';

const threeRenderer = new THREE.WebGPURenderer({ canvas });
await threeRenderer.init();
const backend = threeRenderer.backend as unknown as { isWebGPUBackend?: boolean; device?: GPUDevice };
if (backend.isWebGPUBackend !== true || !backend.device) throw new Error('需要 WebGPU 后端');

// 把 three 的 GPUDevice 交给引擎复用，不重复创建设备
const engine = new Engine({ device: backend.device });
await engine.init();
const engineRenderer = new Renderer(engine);
const bridge = new ThreeTextureBridge(engine, threeRenderer, { width: 800, height: 600 });

// three 场景里的一块“屏幕”实时显示引擎画面
const screenMaterial = new THREE.MeshBasicNodeMaterial();
screenMaterial.colorNode = texture(bridge.texture);
const screen = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 2.4), screenMaterial);
threeScene.add(screen);

threeRenderer.setAnimationLoop(() => {
  engineRenderer.render(engineScene, engineCamera, bridge.target); // 引擎渲染进共享纹理
  bridge.sync();                                                   // 仅 resize 后重绑，平时为空操作
  threeRenderer.render(threeScene, threeCamera);
});

// 尺寸变化：bridge.resize(w, h) → 下一帧 sync() 自动重绑
// 释放：bridge.dispose()
```

`ThreeTextureBridge` 会把目标纹理以 `rgba8unorm-srgb` 存储、用线性视图渲染（引擎仍写入原始显示值），three 采样默认视图时由硬件解码 sRGB，与 three 输出的 sRGB 编码相互抵消，屏幕颜色与引擎直出一致。

### 3. three.js 通道 B：本库 WGSL 材质给 three 使用

```ts
import * as THREE from 'three/webgpu';
import { AmbientLight, DirectionalLight, blinnPhongDefinition } from 'wgsl-engine';
import { createThreeMaterial } from 'wgsl-engine/three';

const material = createThreeMaterial(blinnPhongDefinition, {
  color: 0xffffff,
  shininess: 64,
  map: colorTexture,         // 任意 three 纹理，按 uv * uvScale 采样并与颜色相乘
  normalMap: normalTexture,  // 切线空间法线贴图（与引擎共用 normalMap.wgsl）
  normalScale: 1,            // number 或 [x, y]
  uvScale: 1,
  ambient: new AmbientLight({ intensity: 0.18 }),
  lights: [new DirectionalLight({ direction: [-0.55, -1, -0.45], color: 0xfff0dd, intensity: 1.25 })],
});

const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.85, 64, 32), material);
threeScene.add(mesh);
```

### 4. 纹理与法线贴图

```ts
import { BlinnPhongMaterial, Texture, loadTexture } from 'wgsl-engine';

// 从 URL 加载图片，或由像素数据创建
const colorMap = await loadTexture(engine.device, '/textures/tiles.png', {
  addressModeU: 'repeat',
  addressModeV: 'repeat',
});

// 也可以直接给 RGBA8 数据：Texture.fromData(device, data, width, height, options)
const material = new BlinnPhongMaterial({
  color: 0xffffff,
  map: colorMap,         // 颜色贴图（与 material.color、顶点色相乘）
  normalMap: normalMap,  // 切线空间法线贴图（rgba8unorm，RGB 编码法线）
  normalScale: 1,        // number 或 [x, y]
  uvScale: 4,            // UV 平铺次数（Repeat 采样）
});

material.setNormalMap(null); // 运行时切换，Renderer 自动重建 bind group

// mipmap 与各向异性过滤（构造 Texture 时配置，不可变）
const groundMap = Texture.fromData(device, pixels, 128, 128, {
  generateMipmaps: true,   // 生成完整 mip 链（默认 false，仅 1 级）
  mipmapFilter: 'linear',  // 'linear' | 'nearest'（默认 'linear'）
  maxAnisotropy: 16,       // 正整数值；仅在 mipmap + 三线性过滤下生效
});
```

- 纹理为 `rgba8unorm`，默认 `linear` 过滤、`repeat` 寻址，texel 按原始显示值采样（与引擎直出颜色约定一致，不做 sRGB 解码）
- `mipLevelCount` 由 `generateMipmaps` 决定：`false` 为 1，`true` 按 `max(w, h)` 逐次折半直至 1（如 128×128 → 8 级，5×3 → 3 级，1×1 → 1 级）
- WebGPU 端：`Renderer` 在首次绑定某张贴图（`map` / `normalMap`）时按需用 `MipmapGenerator` 逐级渲染（WGSL 全屏三角形 + `textureSampleLevel(..., 0.0)` 线性采样，每级一次独立 Render Pass，目标/源视图用 `baseMipLevel` 切片），同一 `GPUTexture` 只生成一次（`WeakSet` 记忆）；采样器按需写入 `mipmapFilter` / `maxAnisotropy` 字段
- WebGL 2 端：上传后调用 `gl.generateMipmap`，`TEXTURE_MIN_FILTER` 在四种 `*_MIPMAP_*` 组合与普通 `LINEAR` / `NEAREST` 间映射；各向异性经 `EXT_texture_filter_anisotropic` 设置并钳制到 `MAX_TEXTURE_MAX_ANISOTROPY_EXT`，扩展缺失时静默跳过
- `maxAnisotropy` 校验：非正整数抛错（`Texture maxAnisotropy must be a positive integer`）；仅在 `generateMipmaps` 为真且 `magFilter` / `minFilter` / `mipmapFilter` 均为 `linear` 时生效，有效值按 `device.limits.maxSamplerAnisotropy` 钳制并存入 `texture.maxAnisotropy`（`device: null` 时保留请求值，由 WebGL 端再钳制；不生效时为 1）
- 未设置 `map` / `normalMap` 时自动绑定共享的 1×1 白色纹理 / 平面法线纹理
- 法线映射由纯 WGSL `perturbNormalFromMap` 完成：用世界位置与 UV 的屏幕空间导数构造切线帧（+X 沿 +U，+Y 沿 +V），无需顶点切线

### 5. 透明物体

```ts
const glassMaterial = new BlinnPhongMaterial({
  color: 0x9ad8ff,
  shininess: 128,
  opacity: 0.35, // 0..1，写入 color.a 并乘上贴图 alpha
});

const glass = new Mesh(createSphereGeometry(engine.device, 1.05, 48, 24), glassMaterial);
scene.add(glass);

// 运行时调整：opacity < 1 或 blendMode !== 'normal' 自动进入透明队列（混合、默认不写深度）
glassMaterial.setOpacity(0.6);
glassMaterial.setBlendMode('additive'); // 加色混合同样自动进入透明队列
// 显式覆盖：强制混合 / 保留不透明度但不混合 / 透明物体写深度；传 null 恢复自动规则
glassMaterial.setTransparent(true);
glassMaterial.setDepthWrite(true);
glassMaterial.setDepthWrite(null);
```

- 渲染顺序：每帧先刷新所有 Mesh 矩阵，不透明物体按场景顺序先绘制并写深度，透明物体排在后面、按物体原点到相机距离由远及近排序（距离相同保持场景顺序）
- 混合模式：`normal` 为标准 alpha 混合（颜色 `src-alpha / one-minus-src-alpha`，alpha `one / one-minus-src-alpha`）；`additive` 为加色（颜色 `src-alpha / one`，alpha `one / one`）；`multiply` 为乘色（颜色 `dst / zero`，alpha `zero / one`）。`depthWrite` 默认关闭、深度测试按材质 `depthCompare`（默认 `less`），因此被不透明物体遮挡的部分正确剔除
- 材质的 `transparent` / `depthWrite` / `blendMode` / `cullMode` / `frontFace` / `depthCompare` 参与管线变体缓存，运行时切换只触发一次新管线创建

### 6. 阴影

```ts
const keyLight = new DirectionalLight({
  direction: [-0.55, -1.15, -0.45],
  intensity: 1.35,
  castShadow: true,      // 默认 false；仅第一盏开启的方向光投射阴影
  shadowMapSize: 1024,   // 阴影图分辨率（方形，depth32float）
  shadowExtent: 7,       // 以原点为中心的正交阴影盒半边长（世界单位）
  shadowBias: 0.002,     // 比较深度时减去的常量偏移
  shadowNormalBias: 0.06, // 沿世界法线偏移采样位置，缓解自阴影噪点
  shadowStrength: 1,      // 0..1，0 为完全受光，1 为完全遮蔽
});
scene.add(keyLight);

ground.castShadow = false; // 地面仍接收阴影，但不写入阴影图
```

- 阴影相机：光源方向即光线传播方向，相机放在 `target - direction * (shadowExtent * 2)` 看向原点，正交投影盒为 `±shadowExtent`；所有距离原点较远的物体需要相应增大 `shadowExtent`（或调整 `shadowMapSize` 维持精度）
- 每帧顺序：先刷新 Mesh 矩阵与绘制队列，若存在投影光源则在独立命令编码器/提交中运行深度 Pass（只画不透明且 `castShadow !== false` 的网格，`shadowPipelineLayout` 仅含帧与对象两组绑定），再提交主 Pass；主 Pass 中仅有被选中的方向光乘以阴影因子，其余光照与阴影无关
- 采样：`frame.shadowParams = (bias, normalBias, strength, lightIndex)`，`lightIndex = -1` 表示关闭；阴影图外或深度超出 `[0, 1]` 判定为受光；`textureSampleCompareLevel` + `linear` 比较采样器避免非线性 uniform 控制流
- 未开启阴影的灯光与场景行为、管线、性能路径保持不变（不创建额外 Pass）

### 7. 实例化渲染（Instancing）

```ts
import { InstancedMesh, LambertMaterial, createBoxGeometry } from 'wgsl-engine';

// 容量上限在构造时固定；所有实例共享同一份几何体与同一份材质
const cubes = new InstancedMesh(
  engine.device,
  createBoxGeometry(engine.device, 1),
  new LambertMaterial({ color: 0xffffff }),
  200,
);
scene.add(cubes);

for (let i = 0; i < 200; i++) {
  // 位置 / 旋转（欧拉角，X→Y→Z）/ 缩放；法线矩阵随模型矩阵自动推导（支持非均匀缩放）
  cubes.setTransformAt(i, [x, y, z], [0, rotationY, 0], [sx, sy, sz]);
  // 或直接提供矩阵：cubes.setMatrixAt(i, matrix);
  cubes.setColorAt(i, 0x3fc1b0); // 实例颜色与顶点色、材质色相乘
}
cubes.setCount(120); // 运行时只绘制前 120 个实例（0 时主 Pass 与阴影 Pass 都跳过）
```

- 实例数据布局：每实例 36 个 float / 144 字节：`model` mat4（float 0–15）、`normalMatrix` mat4（16–31）、`color` rgba（32–35），绑定到顶点缓冲槽 1（`InstancedMesh.instanceLayout`，`stepMode: 'instance'`，attributes `@location(4..12)`）；实例化顶点着色器用 `mat4x4` 重建模型/法线矩阵并乘入顶点基色
- 资源上传：实例缓冲通过 `mappedAtCreation` 初始化为单位矩阵与白色，构造后不标脏；`setMatrixAt` / `setTransformAt` / `setColorAt` 标记脏数据，Renderer 绘制前调用 `uploadIfDirty`，每帧每个脏实例网格只 `writeBuffer` 一次（阴影 Pass 先上传，主 Pass 复用）；仅改 `setCount` 不会触发上传
- 管线变体：`assembleMaterialShader(definition, { instanced: true })` 生成实例化顶点阶段；材质管线按 `instanced + 颜色格式 + 透明 / 混合模式 + depthWrite / depthCompare + cullMode / frontFace` 缓存（标签 `wgsl-engine:<材质名>:instanced`，顶点缓冲为 `[Geometry.vertexLayout, InstancedMesh.instanceLayout]`），静态网格与实例化网格可共用同一材质定义并按场景顺序混排
- 阴影：实例化网格默认 `castShadow = true`，深度 Pass 使用独立的 `wgsl-engine:shadow-instanced` 管线（layout 仅含帧绑定组，无需逐实例对象 uniform），一次 `drawIndexed(indexCount, count)` 写入阴影图；透明或 `castShadow = false` 的实例化网格不参与阴影深度 Pass
- 限制：实例容量构造后固定，仅支持逐实例覆盖矩阵/法线矩阵/颜色；网格自身的 `position/rotation/scale` 不作用于实例（请用 `setMatrixAt` / `setTransformAt`）；透明实例化网格作为单个绘制项按网格原点参与透明排序，不按单个实例排序
- 资源释放：`instancedMesh.destroy()` 释放实例缓冲；几何体仍由 `Geometry.destroy()` 管理
- 逐实例视锥剔除（`new InstancedMesh(device, geometry, material, capacity, { gpuCulling: true })`）：WebGPU 下 `Renderer` 在阴影 / 主 Pass 之前用独立 compute 管线（`INSTANCE_CULL_WGSL`）按实例包围球剔除视锥外实例，将可见实例压缩写入独立顶点缓冲并通过 `drawIndexedIndirect` 间接绘制，`renderer.readInstanceCullingStats(mesh)` 异步回读 `{ total, visible, culled }`；WebGL 2 下由 `WebGLRenderer` 用 `cullInstances` 在 CPU 端压缩上传并回退为普通实例化绘制；阴影 Pass 始终绘制全部实例，详见 §31

### 8. 自定义材质

材质只写纯 WGSL 函数（无任何 `@group/@binding` 全局变量），并声明两个入口函数名：

```ts
import { Material, defineMaterial } from 'wgsl-engine';

const rimDefinition = defineMaterial({
  name: 'rim',
  wgsl: /* wgsl */ `
    fn rimAmbient(baseColor: vec3<f32>, ambientColor: vec3<f32>, params: vec4<f32>) -> vec3<f32> {
      return baseColor * ambientColor;
    }
    fn rimLight(
      normal: vec3<f32>, viewDir: vec3<f32>, baseColor: vec3<f32>,
      lightDir: vec3<f32>, lightColor: vec3<f32>, params: vec4<f32>,
    ) -> vec3<f32> {
      let diffuse = max(dot(normal, lightDir), 0.0);
      let rim = pow(1.0 - max(dot(normal, viewDir), 0.0), 3.0);
      return (baseColor * diffuse + vec3<f32>(rim) * params.x) * lightColor;
    }
  `,
  ambientFunction: 'rimAmbient',
  lightFunction: 'rimLight',
  defaults: { color: 0x66ccff, shininess: 0.6 },
});

const material = new Material(rimDefinition);
```

入口函数签名固定：

| 函数 | 签名 |
| --- | --- |
| `ambientFunction` | `(baseColor: vec3<f32>, ambientColor: vec3<f32>, params: vec4<f32>) -> vec3<f32>` |
| `lightFunction` | `(normal: vec3<f32>, viewDir: vec3<f32>, baseColor: vec3<f32>, lightDir: vec3<f32>, lightColor: vec3<f32>, params: vec4<f32>) -> vec3<f32>` |

引擎宿主：`fs_main` 调一次 `ambientFunction`，再对每盏方向光、点光源与聚光累加 `lightFunction`（点光源/聚光先按距离衰减与光锥因子缩放 `lightColor`）。three 宿主：`createThreeMaterial` 用 `splitWgslFunctions` 把多函数 WGSL 拆成单函数后逐个用 `wgslFn` 包装，辅助函数按引用关系作为 includes 挂载，灯光项在节点图中相加。

### 9. 离屏渲染

```ts
import { RenderTarget } from 'wgsl-engine';

const target = new RenderTarget(engine.device, { width: 800, height: 600, srgb: true });
renderer.render(scene, camera, target); // 或 renderer.renderFrame((pass) => { ... }, target)

// target.texture 是可采样的 GPUTexture（尺寸变化后会重建，使用前重新读取）
target.resize(1280, 720);
target.destroy();
```

- `format` 默认 `rgba8unorm`，是渲染附件格式（`Renderer` 的管线目标格式与此一致）
- `srgb: true`：颜色纹理以 `rgba8unorm-srgb` / `bgra8unorm-srgb` 存储，引擎通过对应的线性 unorm 视图渲染（写入原始值），外部采样纹理默认视图时得到硬件 sRGB 解码
- 目标尺寸的材质管线按颜色格式分别缓存，可在不同格式的目标间复用同一个 `Renderer`

### 10. 后处理链（Bloom / Tonemap）

```ts
const renderer = new Renderer(engine, {
  postProcessing: {
    bloom: true,          // 默认 true
    bloomThreshold: 0.8,  // 默认 0.8，max(r,g,b) 超过阈值的部分提取到光晕（0.25 过渡带）
    bloomIntensity: 0.6,  // 默认 0.6
    bloomIterations: 2,   // 默认 2，限制在 1..4（每轮为水平 + 垂直各一次高斯模糊）
    exposure: 1,          // 默认 1，在 tonemap 之前乘到颜色上
    tonemap: 'aces',      // 默认 'aces'，可选 'reinhard' | 'none'
    gamma: true,          // 默认 true：tonemap 后做精确分段 sRGB 编码
  },
});

// 运行时实时调整（每帧生效）
const post = renderer.postProcessing!;
post.bloom = false;
post.bloomThreshold = 0.55;
post.exposure = 1.4;
post.tonemap = 'reinhard';
post.enabled = false; // 临时关闭：退回原有直出路径（场景直接写画布/目标，仅 LDR 截断）
```

- Pass 链：场景（含阴影、实例化、透明排序）先渲染进 `rgba16float` HDR 离屏目标 → 提取 Pass（`wgsl-engine:post-extract`）写入半分辨率 `rgba16float` 缓冲 A → 每轮一次水平（A → B）与一次垂直（B → A）5-tap 线性采样高斯模糊（共用 `wgsl-engine:post-blur` 管线）→ 合成 Pass（`wgsl-engine:post-composite:<输出格式>`）执行 `(scene + bloom * intensity) * exposure` → tonemap → 可选 sRGB 编码 → 调色（`tint` / `contrast` / `saturation` / `vignette` / `grain`，默认中性）→ 自定义 Pass 与 FXAA（默认开启；有激活项时经全尺寸链目标乒乓）写入画布或 `RenderTarget`；完整的画质选项与自定义 Pass 用法见第 23 节
- `post.enabled = false` 时完全绕过 HDR 目标与全屏 Pass，行为与未配置 `postProcessing` 时一致；不传 `postProcessing` 选项则 `renderer.postProcessing` 为 `null`，无任何额外资源与开销
- 全部后处理管线经 `PipelineCache` 复用，合成管线按输出目标格式分桶缓存；场景目标尺寸随输出尺寸自动 resize，尺寸变化时重建 HDR 目标、半分辨率 Bloom 纹理与绑定组
- 输出目标为 `RenderTarget` 时合成结果写入该目标，同样支持 `post.enabled` 切换；`renderer.renderFrame(...)` 与 three 适配层不经过后处理链
- `renderer.destroy()` 会一并释放 HDR 目标、Bloom 纹理、后处理 uniform 缓冲与管线
- 色彩空间提示：引擎内置材质与贴图输出的是显示参考值（不做 sRGB 解码），此时开启默认的 `gamma: true` 会产生二次编码而发灰；demo 10 因此显式设 `gamma: false`。若材质自身在线性空间计算，保留 `gamma: true` 即可得到正确的 gamma 编码输出

### 11. glTF 加载

```ts
import { loadGLTF } from 'wgsl-engine';

// 支持 URL（.glb / .gltf，相对路径按 baseUrl 解析外部 buffer 与图片）或已读入的 ArrayBuffer / Uint8Array
const asset = await loadGLTF(engine.device, '/assets/scene.glb', {
  scene: 0,               // 可选：选择 doc.scenes 的索引，默认 doc.scene ?? 0
  castShadow: true,       // 可选：加载出的 Mesh 是否投射阴影，默认 true
  // 以下选项主要用于非浏览器环境 / 自定义资源管线：
  // baseUrl: 'https://example.com/models/',
  // fetch: customFetch,           // (url: string) => Promise<Response>
  // decodeImage: customDecode,    // (input: GLTFImageInput) => Promise<ImageBitmap | TexImageSource>
  // createMaterial: (source, textures) => Material,
});
asset.addTo(scene); // 将场景根节点（保留层级）加入场景

// 释放：销毁几何体与贴图
asset.destroy();
// asset 还提供 roots / meshes / materials / textures / geometries / animations / sceneName
```

- 容器与资源：GLB 头部/分块校验（magic、version 2、JSON 块与可选 BIN 块、长度越界检查）；外部 buffer 与图片经 `baseUrl` 解析后 `fetch`，`data:` URI 同样走 `fetch`；内嵌图片（GLB bufferView 或 data URI）解码一次并按 glTF `textures` 复用；采样器过滤/寻址（repeat / clamp-to-edge / mirror-repeat，nearest / linear）映射到 `Texture` 选项
- 几何：仅 `TRIANGLES` 模式；`POSITION` 必须存在，`NORMAL` 缺失时按三角面积加权计算平滑法线，`TEXCOORD_0` 缺失填 `(0, 0)`，`COLOR_0`（VEC3 / VEC4）存在时从线性空间转换到引擎的显示空间；无索引时自动生成顺序索引；`JOINTS_0` + `WEIGHTS_0` 存在时写入 `Geometry.skinData` 并校验关节索引与权重归一化；越界索引、非 3 的倍数索引数、属性数量不匹配、sparse accessor 等都会抛出带 `[wgsl-engine]` 前缀的英文错误
- 材质：PBR metallic-roughness 映射为 `PbrMaterial`——`pbrMetallicRoughness.baseColorFactor`（线性 → 显示空间）与 `baseColorTexture`、`metallicFactor` / `roughnessFactor`、`metallicRoughnessTexture`、`normalTexture`（`scale`）、`occlusionTexture`（`strength`）、`emissiveFactor` / `emissiveTexture`（含 `KHR_materials_emissive_strength`，颜色线性 → 显示空间后乘强度）；`alphaMode: 'BLEND'` 使用 `baseColorFactor.a` 作为 `opacity` 并开启透明混合（`transparent: true`）；`doubleSided: true` → `cullMode: 'none'`；`KHR_materials_unlit` 生成 `BasicMaterial`；未引用材质时使用白色默认 `PbrMaterial`
- 节点层级：保留 glTF 节点父子关系——按 `matrix` 或 TRS（含四元数旋转）分解为 `Object3D` 的 `position / rotation / scale` 并挂到对应父节点，`asset.roots` 为场景顶层节点；检测节点环
- 蒙皮：`skins` 为每个被引用皮肤创建一份 `Skeleton`（关节节点须位于实例化场景内，`inverseBindMatrices` 数量须为 `joints × 16`）；带 `skin` 的节点下每个 primitive 生成 `SkinnedMesh`，校验 `JOINTS_0` / `WEIGHTS_0` 存在、关节索引不越界、带蒙皮属性但节点无 `skin` 时报错
- 动画：`animations` 生成 `AnimationClip[]`（轨道目标为实例化的节点对象，跳过不在场景内的节点与 `weights` 通道）；支持 `translation`（VEC3）/ `rotation`（VEC4 四元数）/ `scale`（VEC3）与 `STEP` / `LINEAR` / `CUBICSPLINE`（输出长度为 3 × 关键帧数）；`input` 须为 SCALAR 且时间严格递增；缺失 sampler / accessor、非法插值或输出类型/长度不匹配均抛出英文错误
- 资源生命周期：同一 glTF mesh 被多个节点引用时只创建一份 `Geometry`（缓存键为 mesh 索引）；加载中途失败会回滚已创建的几何体/贴图/ImageBitmap；`asset.destroy()` 释放几何体与贴图
- 限制：不支持 Draco / meshopt 压缩、sparse accessor、morph target / 形态键与 `weights` 动画通道、相机、`KHR_texture_transform` 与 `KHR_materials_unlit` / `KHR_materials_emissive_strength` 之外的扩展；`alphaMode: 'MASK'` 按不透明处理（无 alpha test）；`MATRIX` / 非 TRIANGLES primitive 模式不支持；动画插值仅支持 `STEP` / `LINEAR` / `CUBICSPLINE`

### 12. 计算着色器

```ts
import { ComputePass, StorageBuffer, createComputeKernel, runCompute } from 'wgsl-engine';

const kernel = await createComputeKernel(engine.device, {
  label: 'particles',
  wgsl: /* wgsl */ `
    struct Sim { dt: f32, time: f32, count: u32, swirl: f32 }
    @group(0) @binding(0) var<uniform> sim: Sim;
    @group(0) @binding(1) var<storage, read_write> positions: array<vec4<f32>>;

    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
      if (gid.x >= sim.count) { return; }
      var p = positions[gid.x];
      p = vec4<f32>(p.xyz + p.xyz * sim.swirl * sim.dt, p.w);
      positions[gid.x] = p;
    }
  `,
  // entryPoint: 'main',      // 默认 'main'
  // layout: 'auto',          // 默认 'auto'；也可传自定义 GPUPipelineLayout
  // constants: { WORKGROUP: 64 },
});

const state = new StorageBuffer(engine.device, new Float32Array(4096 * 4), { label: 'state' });
const simUniform = engine.device.createBuffer({
  size: 16,
  usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  label: 'sim-uniform',
});

// 用管线自动布局创建绑定组（group 0 对应 WGSL 的 @group(0)）
const bindGroup = kernel.createBindGroup(0, [
  { binding: 0, resource: { buffer: simUniform } },
  { binding: 1, resource: { buffer: state.buffer } },
]);

// 单次分发
runCompute(engine.device, kernel, { bindGroups: [bindGroup], workgroups: Math.ceil(4096 / 64) });

// 一帧内多步分发（共享一次提交与一次 GPUComputePass）
const pass = new ComputePass(engine.device, 'frame');
pass.setPipeline(kernel.pipeline).setBindGroup(0, bindGroup);
pass.dispatchWorkgroups(64);
pass.dispatchWorkgroups(64);
pass.submit();

// CPU 回读（经暂存缓冲 + mapAsync）
const bytes = await state.read({ byteLength: 16 });
const firstVec4 = new Float32Array(bytes);

// 释放
state.destroy();
```

- 队列顺序：`runCompute` / `ComputePass.submit` 内部 `queue.submit`，在 WebGPU 队列顺序保证下，之后提交的渲染（阴影 Pass、主 Pass）自动看到计算结果；写入 `InstancedMesh.instanceBuffer` 的实例矩阵/颜色与写入 `texture_storage_2d<rgba8unorm, write>` 的贴图可被 Lambert / Blinn-Phong 直接渲染，无需额外同步
- 共用 `InstancedMesh` 缓冲时：计算着色器每帧写回后不要再调用该实例网格的 `setMatrixAt` / `setTransformAt` / `setColorAt`（CPU 侧仍持有旧数据），可用 `setCount` 控制绘制数量；初始数据可用 `setTransformAt` 写入后由 GPU 接管
- `StorageBuffer`：构造只接受 `ArrayBufferView` 或正字节数，大小向上对齐到 4；`write(data, byteOffset)` 要求偏移与数据长度均为 4 的倍数且不越界；`read({ byteOffset, byteLength })` 返回独立 `ArrayBuffer`，内部临时暂存缓冲会立即销毁
- 与图形着色器共用编译诊断：`ComputeKernel.create` 经 `compileShaderModule` 编译，WGSL 错误以 `WgslCompilationError` 抛出（含行列与源码上下文）
- 限制：不支持 indirect dispatch、timestamp query / 性能计时；不支持 `read_write` 存储纹理与 `textureLoad` 之外的读写纹理混合（引擎贴图为 `rgba8unorm`，仅 `read`/`write` 访问）；无自动屏障系统（同一缓冲在相邻 dispatch 间同时读写由 WebGPU 自身保证顺序，跨 Pass 依赖队列顺序）；`StorageBuffer` 不自动跟踪尺寸变化，超大容量需自行评估对齐与上限；three 适配层不参与计算管线

### 13. WebGL 回退

```ts
import {
  AmbientLight,
  BlinnPhongMaterial,
  DirectionalLight,
  InstancedMesh,
  LambertMaterial,
  Mesh,
  OrbitController,
  PerspectiveCamera,
  Scene,
  Texture,
  createBoxGeometry,
  createFallbackRenderer,
  createPlaneGeometry,
} from 'wgsl-engine';

const app = await createFallbackRenderer({
  canvas,
  clearColor: { r: 0.035, g: 0.04, b: 0.06, a: 1 },
  // prefer: 'webgl',   // 可选：跳过 WebGPU 直接使用 WebGL 2
});
// app.backend: 'webgpu' | 'webgl'
// app.device:  GPUDevice | null（WebGL 模式为 null）
// app.fallbackReason: WebGPU 初始化失败原因（非回退时为 null）
// app.render(scene, camera) / app.start(cb) / app.resizeToDisplaySize() / app.setClearColor(...) / app.destroy()

// 设备无关资源：device 传 null 时只在 CPU 侧保留数据，WebGL 后端直接使用
const device = app.device; // WebGPU 时是 GPUDevice，WebGL 时是 null
const checker = Texture.fromData(device, pixels, 128, 128, { label: 'checker' });
const ground = new Mesh(
  createPlaneGeometry(device, 20, 20),
  new LambertMaterial({ color: 0xffffff, map: checker, uvScale: 10 }),
);
const cubes = new InstancedMesh(device, createBoxGeometry(device, 1), new LambertMaterial(), 96);
for (let i = 0; i < 96; i++) cubes.setTransformAt(i, [x, y, z], [0, angle, 0], [sx, sy, sz]);

const scene = new Scene();
scene.add(ground);
scene.add(cubes);
scene.add(new AmbientLight({ intensity: 0.24 }));
scene.add(new DirectionalLight({ direction: [0.55, -1.2, 0.5], intensity: 1.3, castShadow: true }));

const camera = new PerspectiveCamera({ fov: 45, aspect: 1, position: [5.6, 5.6, 8.6], target: [0, -0.1, 0] });
const controls = new OrbitController(camera, canvas);

app.start(() => {
  app.resizeToDisplaySize();
  camera.aspect = canvas.width / canvas.height;
  controls.update();
  app.render(scene, camera);
});
```

- 初始化顺序：`prefer` 非 `'webgl'` 时先尝试 `Engine` + `Renderer`（含后处理选项），任何初始化错误都会记录到 `fallbackReason` 并继续尝试 `WebGLRenderer`；两者都不可用时抛出合并两侧原因的英文错误。也可以单独使用 `new WebGLRenderer(canvas, options)`，`WebGLRenderer.isSupported(canvas?)` 可预先探测
- 设备无关资源：`Geometry` / `createBoxGeometry` 等 primitive / `Texture.fromData` / `Texture.fromSource` / `loadTexture` / `InstancedMesh` / `loadGLTF` 的 `device` 参数均可为 `null`，此时跳过 WebGPU 缓冲与纹理创建，但保留 `Geometry.vertices/indices`、`Texture.pixels`（RGBA8，顶行在前，配合 `flipY` 与采样器选项）和 `InstancedMesh.instanceData`；把带 WebGPU 空缓冲的资源交给 `Renderer` 会抛出明确错误
- WebGL 后端实现（GLSL ES 3.00）：镜像 WGSL 的 Basic / Lambert / Blinn-Phong 光照（含方向光与点光源/聚光的衰减、光锥循环）、颜色贴图 + 法线贴图（`dFdx` / `dFdy` 切线帧）与 UV 缩放、透明队列排序与 alpha 混合、`InstancedMesh` 绘制（实例属性位于 location 4–12，stride 144）、单张方向光阴影图（`DEPTH_COMPONENT24` + `COMPARE_REF_TO_TEXTURE` / `LEQUAL`，片元着色器用 `sampler2DShadow` 采样）；相机与阴影投影矩阵左乘 `z' = 2z - w` 将 WebGPU 的 `[0, 1]` 深度映射到 GL 的 `[-1, 1]`
- 限制：WebGL 模式不支持计算着色器、自定义 WGSL 后处理 Pass、`RenderTarget` 离屏渲染与 three 适配层（内置 Bloom / tonemap / 调色 / FXAA 后处理链已支持）；`defineMaterial` 自定义纯 WGSL 材质会被近似为 Lambert 光照并按定义仅警告一次；`device = null` 创建的 `Texture.fromSource` 需要可用的 2D 画布读回 CPU 像素（`Texture.pixels` 为空时会报错）；实例数据每帧整体上传（无增量更新）；阴影支持第一盏 `castShadow` 方向光单张比较阴影图、第一盏 `castShadow` 聚光单张透视阴影图与第一盏 `castShadow` 点光立方体六面阴影图（多盏同类阴影光仅第一盏生效）；WebGPU 与 WebGL 2 不能在同一 canvas 上混用（`getContext` 只能成功一次）

### 14. 场景图与视锥剔除

```ts
import {
  AmbientLight,
  BlinnPhongMaterial,
  DirectionalLight,
  Engine,
  Group,
  LambertMaterial,
  Mesh,
  OrthographicCamera,
  OrbitController,
  PerspectiveCamera,
  Renderer,
  Scene,
  createBoxGeometry,
  createPlaneGeometry,
  createSphereGeometry,
} from 'wgsl-engine';

const engine = new Engine({ canvas });
await engine.init();
const renderer = new Renderer(engine); // 默认开启视锥剔除；可传 { frustumCulling: false } 或运行时改写 renderer.frustumCulling

const scene = new Scene();
const ground = scene.add(new Mesh(createPlaneGeometry(engine.device, 40, 40), new LambertMaterial({ color: 0x6f7f99 })));
ground.castShadow = false;
// 大量独立物体共享几何体与材质
const boxGeometry = createBoxGeometry(engine.device, 1);
const boxMaterial = new LambertMaterial({ color: 0x4aa3ff });
for (let i = 0; i < 150; i++) {
  const box = scene.add(new Mesh(boxGeometry, boxMaterial));
  box.position.set((i % 15) * 2.4 - 17, 1, Math.floor(i / 15) * 2.4 - 12);
}

// 父子层级：Group → Group → Mesh → Group → Mesh，局部变换沿层级累乘
const system = scene.add(new Group());
const arm = system.add(new Group());
arm.position.set(0, 2, 0);
const planetOrbit = arm.add(new Group());
const planet = planetOrbit.add(
  new Mesh(createSphereGeometry(engine.device, 0.6, 24, 12), new BlinnPhongMaterial({ color: 0x4aa3ff })),
);
planet.position.set(3.4, 0, 0);
const moonOrbit = planet.add(new Group());
const moon = moonOrbit.add(
  new Mesh(createSphereGeometry(engine.device, 0.24, 20, 10), new BlinnPhongMaterial({ color: 0xff8ed4 })),
);
moon.position.set(1.3, 0, 0);

scene.add(new AmbientLight({ intensity: 0.34 }));
scene.add(new DirectionalLight({ direction: [0.6, -1.2, 0.5], intensity: 1.25 }));

const perspective = new PerspectiveCamera({ fov: 45, aspect: 1, position: [16, 13, 20], target: [0, 2, 0] });
const orthographic = new OrthographicCamera({
  left: -10, right: 10, bottom: -7.5, top: 7.5,
  near: 0.1, far: 200, position: [16, 13, 20], target: [0, 2, 0],
});
let camera = perspective;
let controls = new OrbitController(camera, canvas);
// 切换相机时把旧相机的 position/target 同步给新相机，正交滚轮调整 orthographic.zoom

renderer.start(({ delta }) => {
  engine.resizeToDisplaySize();
  const aspect = canvas.width / canvas.height;
  perspective.aspect = aspect;
  const halfWidth = 7.5 * aspect;
  orthographic.left = -halfWidth;
  orthographic.right = halfWidth;
  arm.rotation.y += delta; // 世界矩阵在 render() 时递归刷新
  planetOrbit.rotation.y += delta * 2;
  moonOrbit.rotation.y += delta * 4;
  controls.update();
  renderer.render(scene, camera);
  // renderer.stats: { drawn, culled, shadowDrawn, shadowCulled, transformsUpdated, transformsSkipped }
});
```

- 层级与世界矩阵：`Object3D.add(child)` 会把 `child` 从原父节点摘下并挂到当前节点（自环/后代环抛英文错误），`remove(child)` 返回是否移除成功；`updateWorldMatrix()` 刷新本地 `matrix` 并按 `parent.worldMatrix × matrix` 递归计算所有后代的世界矩阵，`Renderer.render()` 对每个根节点自动调用；网格渲染、法线矩阵、透明排序与阴影 Pass 统一使用 `mesh.worldMatrix`
- 包围体与剔除：`Geometry.computeBoundingBox()` 首次调用时按 stride 11 扫描顶点并缓存本地 AABB；`Mesh.getWorldBoundingBox(target)` 将本地 AABB 经 `worldMatrix` 变换（Arvo 方法）；`Mesh` 默认按世界 AABB 与 `Frustum.intersectsBox`（p-vertex 测试）做剔除，比包围球更贴合长方体；`InstancedMesh` 默认不生成包围球因此永不因剔除而漏画，显式调用 `computeBoundingSphere()` 后按其活跃实例（`count` / `setMatrixAt` 会使其失效）以包围球参与剔除；`Frustum.setFromViewProjection(matrix)` 按 WebGPU 深度 `[0, 1]` 提取 6 个归一化平面（近平面 `z ≥ 0`）；`Mesh.frustumCulled = false` 可关闭单个网格剔除
- 可见性：`Object3D.visible` 默认 `true`，设为 `false` 后整棵子树在主 Pass、阴影 Pass、绘制/剔除统计与射线拾取中都被跳过（变换与世界矩阵仍照常刷新）；`Object3D.name` 便于调试与拾取标注
- 灯光与场景图：`Scene.add(light)` 仍路由到 `scene.lights`，`Scene` 自身作为根节点支持挂载 `Group` / `Mesh`；`scene.add()` 返回传入对象，`scene.remove()` 返回布尔值
- 阴影与剔除：阴影投射体按光源阴影视锥（`shadowViewProjection` 正交盒）独立于相机进行视锥剔除——相机视锥外的 `castShadow` 网格只要在光源视锥内仍会向阴影贴图投射阴影，而光源视锥外的远处物体不再进入阴影 Pass；`stats.shadowDrawn` / `stats.shadowCulled` 记录阴影 Pass 统计
- 双后端一致：WebGPU `Renderer` 与 `WebGLRenderer`（含 `createFallbackRenderer`）共用 `collectDrawables`，WebGL 后端同样支持层级世界矩阵、AABB / 实例包围球剔除、阴影 Pass 视锥剔除、`visible` 与完整的 6 项 `stats`
- 限制：无 OBB / 层次包围体（BVH）；阴影盒固定为围绕原点的单个正交盒

### 15. 逐材质渲染状态（双面 / 混合模式 / 深度与剔除）

```ts
const leafMaterial = new LambertMaterial({
  color: 0xf2735c,
  cullMode: 'none',      // 'none' | 'front' | 'back'（默认 back）
  frontFace: 'ccw',      // 'ccw' | 'cw'（默认 ccw）
});

const glowOverlay = new BasicMaterial({
  map: glowTexture,
  blendMode: 'additive', // 'normal' | 'additive' | 'multiply'（默认 normal，非 normal 自动进入透明队列）
  cullMode: 'none',
  depthCompare: 'always', // 'never' | 'less' | 'equal' | 'less-equal' | 'greater' | 'not-equal' | 'greater-equal' | 'always'
});

// 运行时调整（均返回 this，可链式调用）
leafMaterial.setCullMode('front').setFrontFace('cw');
glowOverlay.setBlendMode('multiply').setDepthCompare('less-equal');
```

- 材质状态默认值可在 `defineMaterial` 的 `defaults` 中声明（`cullMode` / `frontFace` / `blendMode` / `depthCompare`），材质实例构造参数优先于定义默认值
- 双面渲染（`cullMode: 'none'`）时片元着色器读取 `@builtin(front_facing)`，对背面翻转法线后再参与光照、法线贴图扰动与阴影采样，因此薄片/叶片背面不会发黑
- 管线缓存键包含 `透明 / 混合模式 / depthWrite / depthCompare / cullMode / frontFace`，`createThreeMaterial` 相应映射为 three 的 `side` / `blending` / `depthFunc`
- 阴影深度 Pass 跟随材质的 `cullMode` / `frontFace`（`cullMode: 'none'` 的薄片可双面投射阴影），阴影管线按 `instanced + cullMode + frontFace` 缓存
- WebGL 后端按材质逐项设置 `CULL_FACE` / `cullFace` / `frontFace` / `blendFuncSeparate` / `depthFunc` / `depthMask`，主 Pass 与阴影 Pass 均一致；`gl_FrontFacing` 用于背面法线翻转
- 自定义混合因子 / 混合方程、深度偏置与模板测试见 §19；仍有固定三角形剔除

### 16. 射线拾取与可见性（`visible` / AABB 包围盒 / `Raycaster`）

```ts
import {
  BoundingBox,
  Raycaster,
  Vec3,
} from 'wgsl-engine';

// 可见性：隐藏整棵子树（渲染、阴影、统计、拾取全部跳过）
group.visible = false;
mesh.visible = true;

// AABB：缓存本地包围盒并变换到世界空间
const localBox = geometry.computeBoundingBox();          // BoundingBox（缓存）
const worldBox = new BoundingBox();
if (mesh.getWorldBoundingBox(worldBox)) {
  console.log(worldBox.min, worldBox.max, worldBox.getCenter(new Vec3()));
}

// 屏幕坐标拾取（兼容透视与正交相机）
const raycaster = new Raycaster();
const rect = canvas.getBoundingClientRect();
const ndcX = ((event.clientX - rect.left) / rect.width) * 2 - 1;
const ndcY = 1 - ((event.clientY - rect.top) / rect.height) * 2;
raycaster.setFromCamera(camera, ndcX, ndcY);

const hits = raycaster.intersectObjects([gallery, hierarchy, instances], true);
if (hits.length > 0) {
  const { object, faceIndex, instanceId, distance, point } = hits[0];
  console.log(object.name, faceIndex, instanceId, distance, point);
}
```

- `Raycaster.setFromCamera(camera, ndcX, ndcY)` 对 `camera.updateViewProjection()` 求逆（`Mat4.invert()`），反投影 NDC `z = 0 / 1` 得到近远点：透视相机以相机位置为射线原点，正交相机以近点为原点，方向均为指向远点并归一化
- `intersectObject(obj, recursive = true)` / `intersectObjects(objects, recursive = true)` 会先刷新根节点的世界矩阵，跳过 `visible === false` 的子树；普通 `Mesh` 用世界 AABB 做 broadphase 后再以 `worldMatrix` 的逆把射线变换到本地空间做逐三角形双面 Möller–Trumbore 求交（`near` / `far` 可裁剪，返回 `t` 保持世界空间距离）；`InstancedMesh` 逐活跃实例读取 `instanceData` 中的世界矩阵并返回 `instanceId`，忽略网格自身 transform
- 命中结果 `RaycastHit` 包含 `object`、`faceIndex`（三角形序号）、`instanceId`（仅实例化网格）、`distance`（世界空间距离）与 `point`（世界空间命中点），`intersectObjects` 按距离升序排序；同一点只保留最近命中
- 限制：逐三角形 CPU 求交，无 BVH 加速；仅支持 `Mesh` / `InstancedMesh` 的三角网格几何；不区分材质透明度（透明面也会命中）；GPU 计算着色器直接改写 `instanceData` 时，拾取读取的是 CPU 侧缓冲（尚未回写的实例矩阵不反映）

### 17. 变换脏标记、阴影视锥剔除与统一资源释放

```ts
import { Scene, Mesh } from 'wgsl-engine';

// 变换脏标记：未变化的节点不会重新合成矩阵（按位置/旋转/缩放快照 + 父世界矩阵检测）
arm.rotation.y += delta;          // 只刷新 arm 及其子树
renderer.render(scene, camera);
const { transformsUpdated, transformsSkipped } = renderer.stats;

// 阴影 Pass 视锥剔除：投射体按光源正交视锥剔除，与相机视锥无关
scene.add(new DirectionalLight({ castShadow: true, shadowExtent: 14 }));
mesh.frustumCulled = false;       // 同时跳过相机与阴影视锥剔除

// 统一资源释放：销毁共享几何体、实例缓冲与材质贴图并清空场景
scene.destroy();
renderer.destroy();               // 释放渲染器持有的 uniform 缓冲、默认纹理与阴影/深度图
```

- 变换脏标记：`Object3D` 内部保存 `position / rotation / scale` 的上次快照，每次 `updateWorldMatrix()` 递归时只对发生变化的节点调用 `compose()`，父节点未变化且未重挂载的子树直接复用 `worldMatrix`；`add()` / `remove()` / `updateMatrix()` 会标脏对应节点，`updateWorldMatrix(parentMatrix, stats?)` 传入父矩阵时强制刷新；`TransformStats { updated, skipped }` 与 `DrawStats` 的 `transformsUpdated` / `transformsSkipped` 可观察每帧矩阵更新数量
- 阴影 Pass 剔除：`Renderer` 与 `WebGLRenderer` 都在 `prepareShadow()` 中由 `shadowViewProjection` 构造 `shadowFrustum`，`collectDrawables` 用它对 `castShadow` 网格做与主相机相同的 AABB / 实例包围球测试；`frustumCulling = false` 或 `mesh.frustumCulled = false` 同时关闭两类剔除；`DrawStats` 新增 `shadowDrawn` / `shadowCulled` / `transformsUpdated` / `transformsSkipped`（原有 `drawn` / `culled` 保留）
- 统一资源释放：`Scene.destroy()` 遍历场景，去重后销毁每个 `Geometry` 的顶点/索引缓冲、每个 `InstancedMesh` 的实例缓冲与材质 `map` / `normalMap` 贴图（共享资源只销毁一次），清空根子节点与 `lights`，可安全重复调用；`Renderer.destroy()` 额外销毁其创建的材质 uniform 缓冲、物体 uniform 缓冲、帧缓冲与默认/阴影/深度纹理；`WebGLRenderer.destroy()` 删除全部 GL 对象并重置缓存，销毁后同一渲染器实例可继续创建新资源
- 限制：矩阵更新仍需遍历所有节点（仅跳过合成计算，不跳过子树）；材质参数仍每帧写入 uniform 缓冲；`Mesh` 自定义扩展属性、`RenderTarget` / `GLTFAsset` 等独立资源仍由各自持有者 `destroy()`

### 18. 纹理 mipmap 与各向异性过滤

```ts
import { Texture } from 'wgsl-engine';

// 同一份像素生成四个 Texture 变体，运行时切换材质贴图
const makeTexture = (options: TextureOptions) =>
  Texture.fromData(device, pixels, 128, 128, { mipmapFilter: 'linear', ...options });

material.setMap(makeTexture({ generateMipmaps: false }));                    // 仅 1 级，远处摩尔纹
material.setMap(makeTexture({ generateMipmaps: true }));                     // 三线性 mipmap
material.setMap(makeTexture({ generateMipmaps: true, maxAnisotropy: 4 }));   // 4× 各向异性
material.setMap(makeTexture({ generateMipmaps: true, maxAnisotropy: 16 }));  // 16× 各向异性

// 只读字段：mipLevelCount、generateMipmaps、mipmapFilter、maxAnisotropy（有效值，钳制后）
```

- `TextureOptions` 新增：`generateMipmaps?: boolean`（默认 `false`）、`mipmapFilter?: 'linear' | 'nearest'`（默认 `'linear'`）、`maxAnisotropy?: number`（正整数，默认 `1`）；纹理构造时据此创建带 `mipLevelCount` 的 `GPUTexture` 与带 `mipmapFilter` / `maxAnisotropy` 的采样器（默认选项下采样器描述与旧版完全一致）
- WebGPU mipmap 生成：新增 `MipmapGenerator`（`src/core/gpu/MipmapGenerator.ts`），显式绑定组布局 + 管线布局 + 全屏三角形 WGSL（`textureSampleLevel` 从上一级线性采样），`encode(texture, mipLevelCount, encoder)` 为第 1..n-1 级各编码一次 Render Pass；`Renderer` 在构建材质绑定组时对 `map` / `normalMap` 懒生成（`WeakSet` 防重复），使用独立编码器 `wgsl-engine:mipmap` 立即提交，队列顺序保证在采样该贴图的帧提交之前完成
- WebGL 2：`getTextureInfo` 在 `texImage2D` 后按 `texture.generateMipmaps` 调用 `gl.generateMipmap` 并映射对应 `TEXTURE_MIN_FILTER`；`maxAnisotropy > 1` 时懒加载 `EXT_texture_filter_anisotropic`，钳制后设置 `TEXTURE_MAX_ANISOTROPY_EXT`，扩展不存在时跳过
- 限制：`maxAnisotropy` 仅在 mipmap + 双线性/三线性（`magFilter` / `minFilter` / `mipmapFilter` 均为 `linear`）时生效，其余配置有效值回退为 1；mipmap 在 WebGPU 侧按贴图一次性生成，不支持每帧重新生成或逐级手工控制；three 适配层的 `ExternalTexture` 仍不生成 mipmap

### 19. 自定义混合、深度偏置与模板测试

```ts
import { BasicMaterial, LambertMaterial } from 'wgsl-engine';

// 自定义混合：在预设基础上覆盖任意通道的因子与方程（Partial<BlendState>，传 null 恢复纯预设）
const screen = new BasicMaterial({
  opacity: 0.8,
  blend: {
    srcColor: 'one', dstColor: 'one-minus-src-color', // 滤色：src + dst·(1 − src)
    srcAlpha: 'one', dstAlpha: 'zero',
    equationColor: 'add', equationAlpha: 'add',
  },
  cullMode: 'none',
});
screen.setBlend({ equationColor: 'min', equationAlpha: 'min' }); // 变暗：逐通道取最小
screen.setBlend(null); // 回到 blendMode 预设

// 深度偏置：让共面叠加层在深度测试中获得偏移（WebGPU 管线 depthBias* / WebGL polygonOffset）
const decal = new BasicMaterial({ color: 0xffd166 });
decal.setDepthBias(-2, -2);          // (value, slopeScale)，可选第三参数 clamp（仅 WebGPU）
// 等价构造参数：new BasicMaterial({ depthBias: -2, depthBiasSlopeScale: -2, depthBiasClamp: 0 })

// 模板测试：球体写入模板 1，叠加层仅在模板 = 1 处绘制（裁剪到球体轮廓）
const sphere = new LambertMaterial({
  color: 0xcfd9ff,
  stencil: { reference: 1, passOp: 'replace' }, // 其余字段沿用默认（always / keep / 掩码 0xff）
});
const overlay = new BasicMaterial({
  color: 0xff8a5c,
  cullMode: 'none',
  stencil: {
    compare: 'equal', reference: 1, readMask: 0xff, writeMask: 0,
    failOp: 'keep', depthFailOp: 'keep', passOp: 'keep',
  },
});
overlay.setStencil(null); // 关闭模板测试，恢复默认（always / keep）
```

- 混合因子 `BlendFactor`：`zero` / `one` / `src-color` / `one-minus-src-color` / `src-alpha` / `one-minus-src-alpha` / `dst-color` / `one-minus-dst-color` / `dst-alpha` / `one-minus-dst-alpha` / `src-alpha-saturated`；混合方程 `BlendEquation`：`add` / `subtract` / `reverse-subtract` / `min` / `max`。`blend` 覆盖叠加在 `blendMode` 预设（`normal` / `additive` / `multiply`）之上，`material.blend` 返回解析后的完整 `BlendState`，`material.hasCustomBlend` 表示是否存在自定义覆盖；存在自定义混合时 `transparent` 自动规则同样将其视为透明（除非显式 `setTransparent(false)`）
- 深度偏置：`depthBias`（常量偏移）、`depthBiasSlopeScale`（斜率偏移）、`depthBiasClamp`（最大偏移，仅 WebGPU 生效），均须为有限数（NaN/Infinity 抛英文错误 `Material depthBias* must be a finite number`）；三者全为 0 时不向 WebGPU 管线描述写入任何 bias 字段（保持既有描述不变），WebGL 关闭 `POLYGON_OFFSET_FILL`；阴影深度 Pass 的固定偏置不受逐材质 `depthBias` 影响
- 模板状态 `StencilState`：`compare`（与 `depthCompare` 同域）、`reference` / `readMask` / `writeMask`（0..255 整数，越界抛 `Material stencil <name> must be an integer in 0..255`）、`failOp` / `depthFailOp` / `passOp`（`keep` / `zero` / `replace` / `invert` / `increment-clamp` / `decrement-clamp` / `increment-wrap` / `decrement-wrap`）；`stencil` 为 `Partial<StencilState>`，未写字段合并到 `DEFAULT_STENCIL`（`always` / 参考值 0 / 掩码 0xff / 全部 `keep`）；全部字段等于默认值时 `hasCustomStencil` 为 `false`，不产生模板管线状态
- 两个后端的深度附件统一改为 `depth24plus-stencil8`（`Renderer`、`RenderTarget`），主 Pass 以 `stencilClearValue: 0` / `clear` 清空模板并 `store`；WebGPU 自定义模板管线写入 `stencilFront` / `stencilBack`（同一状态的两个独立对象）、`stencilReadMask` / `stencilWriteMask`，参考值不进管线缓存键而是绘制时通过 `pass.setStencilReference(reference)` 动态设置（仅当材质 `hasCustomStencil` 且参考值与当前值不同时调用，默认材质零额外开销）
- WebGL 后端：上下文请求 `stencil: true`，清屏同时清 `COLOR | DEPTH | STENCIL` 并把 `stencilMask` / `clearStencil` / `STENCIL_TEST` / `POLYGON_OFFSET_FILL` 复位；逐材质按状态键增量设置 `blendFuncSeparate` + `blendEquationSeparate`、`POLYGON_OFFSET_FILL` + `polygonOffset(slopeScale, constant)`、`STENCIL_TEST` + `stencilFunc(compare, reference, readMask)` + `stencilOp(fail, depthFail, pass)` + `stencilMask(writeMask)`，帧末恢复 `STENCIL_TEST` / `POLYGON_OFFSET_FILL` 关闭、`stencilMask(0xff)`、`stencilFunc(ALWAYS, 0, 0xff)`、`stencilOp(KEEP, KEEP, KEEP)`；阴影 Pass 禁用模板测试；GL 无法分别设置正面/背面，正背面统一使用同一份模板状态
- 限制：WebGL 忽略 `depthBiasClamp`；WebGL 的模板状态同时作用于正面与背面（不支持 `stencilFront` / `stencilBack` 分离配置）；模型/材质默认深度附件带 8 位模板后不再有纯深度格式选项；three 通道 B 暂不映射自定义 `blend` / `stencil` / `depthBias`；模板在阴影 Pass 中不生效

### 20. 点光源与聚光（`PointLight` / `SpotLight`）

```ts
import { AmbientLight, DirectionalLight, PointLight, SpotLight } from 'wgsl-engine';

// 点光源：世界坐标位置 + 有限范围，衰减 = clamp(1 − d / range, 0, 1) ^ decay
const lamp = new PointLight({
  position: [2, 2.5, 0],
  color: 0xff8a3d,
  intensity: 3,
  range: 8,      // > 0，默认 10
  decay: 2,      // >= 0，默认 2
});

// 聚光：用 target 或 direction 指定照射方向，angle 为半角（度），penumbra 为内外锥之间的柔化比例
const spot = new SpotLight({
  position: [0, 5, 3],
  target: [0, 0, 0], // 也可 direction: [0, -1, -0.6]；target 优先
  color: 0xfff1c9,
  intensity: 3.5,
  range: 16,         // 默认 14
  decay: 1.5,        // 默认 2
  angle: 22,         // (0, 90]，默认 25
  penumbra: 0.5,     // [0, 1]，默认 0.3
});

scene.add(new AmbientLight({ intensity: 0.2 }));
scene.add(new DirectionalLight({ direction: [-0.3, -1, -0.4], intensity: 0.3 }));
scene.add(lamp);
scene.add(spot);

// 位置 / 方向 / 参数均可每帧修改（渲染器每帧重新打包）
lamp.position.set(2, 2.5, Math.sin(time) * 2);
spot.direction.set(Math.sin(time) * 2, -5, -3).normalize();
```

- 每帧光照上限：环境光累加，方向光 / 点光源 / 聚光各最多 4 盏（`MAX_DIRECTIONAL_LIGHTS` / `MAX_POINT_LIGHTS` / `MAX_SPOT_LIGHTS` 均为 4），超出部分忽略并仅警告一次（`[wgsl-engine] Only the first 4 point lights are used.` / `... spot lights ...`）；三类光源独立计数、互不挤占
- 点光源衰减：`ratio = clamp(1 − distance / range, 0, 1)`，`attenuation = ratio ^ decay`，`lightColor = color × intensity × attenuation`，`lightDir` 为片元指向光源的单位向量；`distanceSq <= 1e-8`、`ratio <= 0`（超出范围）或颜色全零的槽位在着色器中直接跳过（避免 `normalize(0)` 与 `pow(0, 0)`）
- 聚光光锥：`cosAngle = dot(-lightDir, travelDir)`（`travelDir` 为光源照射方向单位向量），`cone = smoothstep(cosOuter, cosInner, cosAngle)`，其中 `cosOuter = cos(angle)`、`innerAngle = angle × (1 − penumbra)`、`cosInner = max(cos(innerAngle), cosOuter + 1e-4)`（保证 `smoothstep` 边界严格递增）；总衰减为 `ratio ^ decay × cone`
- 参数校验（构造时抛英文错误）：`PointLight` / `SpotLight` 的 `range` 须为正有限数（`PointLight range must be a positive finite number`）、`decay` 须为非负有限数；`SpotLight` 的 `angle` 须在 `(0, 90]` 度、`penumbra` 须在 `[0, 1]`；`target` 与 `position` 重合或方向为零向量时方向回退为 `(0, -1, 0)`，构造后直接修改字段时渲染器打包阶段会再做归一化/钳制兜底
- 帧 uniform 扩展：`FrameUniforms` 由 80 个浮点扩展到 176 个（`pointLightPositions` / `pointLightColors` / `spotLightPositions` / `spotLightDirections` / `spotLightColors` / `spotLightParams` 六个 `array<vec4<f32>, 4>`），前 80 个浮点布局（含阴影）保持不变；点/聚光循环与方向光循环一样调用材质的 `lightFunction`，因此自定义 `defineMaterial` 材质自动获得点光源与聚光支持
- WebGL 2 后端：GLSL 片元着色器新增 6 组 `uniform vec4 ... [4]` 数组与相同的点/聚光循环（同一份衰减/光锥公式），`WebGLRenderer` 每帧打包上传；内置 Basic / Lambert / Blinn-Phong 与降级为 Lambert 的自定义材质均支持
- 限制：点光源与聚光不投射阴影（阴影仍仅支持第一盏方向光）；无无限远点光源、无 IES/纹理投影（光 cookie）与矩形面光源；光源位置/方向为世界坐标，不随场景图父子层级变换；three 通道 B（`createThreeMaterial`）的 `lights` 仍只接受方向光

### 21. 离线帧渲染与导出（`renderSequence` / `encodePng`）

```ts
import { encodePng, renderSequence } from 'wgsl-engine';

// 场景动画完全由显式时间 t 决定（确定性）
const applyTime = (t: number) => {
  cube.rotation.y = t * 0.9;
  light.position.set(Math.cos(t * 0.85) * 3, 2.3, Math.sin(t * 0.85) * 2);
};

// 逐帧离线渲染 48 帧（24 fps × 2 秒）并写出 PNG 序列
await renderSequence({
  renderer: app.renderer, // Renderer（WebGPU）或 WebGLRenderer 均可
  scene,
  camera,
  width: 640,
  height: 360,
  fps: 24,
  duration: 2,            // 或 frames: 48（显式总帧数优先）
  startTime: 0,           // 默认 0
  onFrame: ({ time }) => { applyTime(time); camera.aspect = 640 / 360; },
  onCapturedFrame: async (frame) => {
    // frame.data：RGBA8、顶层在前、行主序，长度 = width * height * 4
    const png = await encodePng(frame);
    await writeFile(`frame_${String(frame.frame).padStart(5, '0')}.png`, png);
  },
  onProgress: (completed, total) => console.log(`${completed}/${total}`),
});
```

- 帧时序：`FrameTiming` 为 `{ frame, time, delta, progress }`——`frame` 从 0 计数、`time = startTime + frame / fps`、`delta = 1 / fps`、`progress = 总帧数 > 1 ? frame / (total - 1) : 1`；每帧顺序执行 `await onFrame(timing)` → 渲染 → 捕获 → `await onCapturedFrame(captured, timing)` → `onProgress(completed, total, timing)`，上一帧的异步落盘完成后才开始下一帧
- 返回 `RenderSequenceResult { width, height, fps, frames, duration }`：`frames` 为实际完成的帧数（被 `AbortSignal` 中止时保留已捕获帧），`duration = 计划总帧数 / fps`；`signal` 在每帧开始前检查，已开始的那一帧会完整执行
- WebGPU：默认按输出尺寸创建内部 `RenderTarget`（`rgba8unorm`，渲染结束销毁）；传入 `target` 时复用调用方目标（不销毁，尺寸必须与 `width × height` 一致，否则在渲染前报错）；`renderer.readRenderTarget(target)` 支持 `rgba8unorm` / `rgba8unorm-srgb` / `bgra8unorm` / `bgra8unorm-srgb`，自动按 256 字节对齐 `bytesPerRow` 去填充并把 BGRA 交换为 RGBA，其他格式（如 `rgba16float`）抛出英文错误；`renderer.device` 暴露 WebGPU 设备
- WebGL 2：`renderSequence` 在渲染前把 `canvas.width/height` 设为导出尺寸，经 `webglRenderer.render()` + `webglRenderer.readPixels()`（`gl.readPixels` 同步读取并翻转 Y 轴）捕获，结束时（含异常/中止）恢复原画布尺寸；渲染与读取之间不插入 `await`，避免预览循环插入覆盖；导出期间应暂停自己的实时循环
- `encodePng(image)`：输出 8-bit RGBA（color type 6）PNG——签名 + IHDR + IDAT（每行 filter 0，zlib 流由 `CompressionStream('deflate')` 压缩）+ IEND，自实现 CRC32；校验正整数尺寸与像素数据长度（不足 `width * height * 4` 抛英文错误）；无 `CompressionStream` 的环境抛 `encodePng requires CompressionStream("deflate") support.`
- 参数校验（`renderSequence` 抛英文错误）：`width` / `height` 须为正整数，`fps` / `duration` 须为正有限数，`startTime` 须为有限数，必须提供 `frames`（正整数）或 `duration` 之一
- `encodeZip(entries)` / `downloadBlob(blob, filename)`：零依赖 store-only（method 0）ZIP 写入器——`ZipEntry { name, data }` 数组（UTF-8 文件名，通用位标记 `0x0800`，固定 DOS 时间）生成含本地文件头、中央目录与 EOCD 的 `Uint8Array`，空文件名抛英文错误，不支持 Zip64（单文件与总大小限制 4 GB 内）；`downloadBlob` 用临时 `<a download>` 触发下载并在 1 秒后 `revokeObjectURL`。demo 21/22 的序列导出在浏览器不提供 `showDirectoryPicker` 时自动走该降级路径（`wgsl-engine-sequence.zip` / `wgsl-engine-timeline.zip`）
- 视频封装交给外部工具，例如：`ffmpeg -framerate 24 -i frame_%05d.png -c:v libx264 -pix_fmt yuv420p -crf 16 out.mp4`；也可在 `onCapturedFrame` 中把 RGBA 像素直接交给 WebCodecs
- 限制：仅输出 8-bit PNG（每行固定 filter 0，无自适应滤波，文件体积大于优化编码器；无 16-bit / HDR 输出）；`renderSequence` 为单线程顺序渲染，无多 GPU 并行与离线纹理预生成；WebGL 后端导出会临时改变画布分辨率，不支持在导出过程中同时绘制预览；序列落盘由回调实现，库本身不封装文件系统（仅提供 ZIP 降级打包与下载辅助）；ZIP 为无压缩 store-only；无内置视频封装

### 22. 时间轴动画与相机路径（`Timeline` / `CameraPath`）

```ts
import { CameraPath, Timeline, encodePng, renderSequence } from 'wgsl-engine';

const timeline = new Timeline();
timeline.loopMode = 'loop';
timeline
  .addVec3({
    keys: [
      { time: 0, value: [0, 0.85, 0] },
      { time: 1.5, value: [0, 1.35, 0], easing: 'smoothstep' },
      { time: 3, value: [0, 0.85, 0] },
    ],
    defaultEasing: 'ease-in-out',
    set: (x, y, z) => sphere.position.set(x, y, z),
  })
  .addScalar({
    keys: [
      { time: 0, value: 2.4, easing: 'smoothstep' },
      { time: 3, value: 4.2 },
    ],
    set: (v) => (light.intensity = v),
  })
  .addVec3({
    keys: [
      { time: 0, value: [1, 0.54, 0.24] },
      { time: 3, value: [0.31, 0.65, 1] },
    ],
    defaultEasing: 'smoothstep',
    set: (r, g, b) => light.color.set(r, g, b),
  });

const path = new CameraPath([
  { time: 0, position: [2.2, 5.4, 12.6], target: [0, 1, 0], fov: 48, easing: 'smoothstep' },
  { time: 3, position: [5.8, 2.5, 3.6], target: [0, 0.9, 0], fov: 40 },
  { time: 3, cut: true, position: [-7.4, 4.6, 7.8], target: [0, 1, 0], fov: 52, up: [0, 1, 0] },
  { time: 6, position: [3.0, 3.6, 8.4], target: [0, 1, 0], fov: 46, up: [0, 1, 0] },
]);

// 预览与离线导出共用同一时间轴与相机路径
await renderSequence({
  renderer: app.renderer,
  scene,
  camera,
  width: 640,
  height: 360,
  fps: 12,
  duration: 6,
  onFrame: ({ time }) => {
    timeline.apply(time);
    camera.aspect = 640 / 360;
    path.apply(camera, time);
  },
  onCapturedFrame: async (frame) => {
    const png = await encodePng(frame);
    await writeFile(`frame_${String(frame.frame).padStart(5, '0')}.png`, png);
  },
});
```

- `Timeline`：`addScalar({ set, keys, defaultEasing? })` 与 `addVec3({ set, keys, defaultEasing? })`（`set` 接收标量或 `(x, y, z)`，可写位置/旋转/缩放/灯光颜色等任意属性）；关键帧 `{ time, value, easing? }`，时间须严格递增；`easing` 作用于该关键帧到下一关键帧的区间，缺省依次取轨道 `defaultEasing`、`linear`
- 内置缓动曲线：`linear`、`smoothstep`（`3t² − 2t³`）、`ease-in`（`t³`）、`ease-out`（`1 − (1 − t)³`）、`ease-in-out`（三次分段），也可传入自定义函数；另导出 `easings` 与 `evaluateEasing(easing, t)`（输入钳制到 `[0, 1]`）
- `Timeline.apply(time)` 在任意时间点幂等求值（可随意跳转/回放，同一时间重复调用写入相同值）；首关键帧之前与末关键帧之后保持端点值；`loopMode`：`'clamp'`（默认，钳制到 `[0, duration]`）、`'loop'`（按 `duration` 取模，负时间回绕）、`'ping-pong'`（`0 → duration → 0` 往返）；`duration` 为全部轨道最大关键帧时间，另有 `trackCount` 与 `clear()`
- `CameraPath`：关键帧 `{ time, position, target | direction, up?, fov?, zoom?, easing?, cut? }`；镜头分段内位置用 Catmull-Rom 样条（非均匀有限差分切线 + 三次 Hermite 基，两关键帧退化为匀速直线，曲线精确通过每个关键帧）
- 朝向：`target`（世界注视点）或 `direction`（归一化方向，写入 `camera.target = position + direction`）二选一，同一镜头内必须一致；`up` 在镜头内每关键帧都定义或都不定义——未定义时每帧重置为 `[0, 1, 0]`，定义时经样条插值并归一化；`fov` / `zoom` 按区间线性（受缓动）插值，分别写入透视相机的 `fov` 与正交相机的 `zoom`（仅当相机本身具有该数值属性，且该镜头定义了对应键，否则不改动）
- 切镜：`cut: true` 的关键帧在任意时间点开启新镜头（硬切，可与上一关键帧同一时间，也可晚于上一关键帧以保持上一镜头末帧直到切点）；`shotCount` 与 `shotIndexAt(time)` 返回镜头数量与当前镜头索引；时间早于首关键帧保持首帧状态，晚于末关键帧保持末帧状态；`apply(camera, time)` 写入 `position` / `target` / `up`（及可选 `fov` / `zoom`）并返回相机
- 校验（`Timeline` / `CameraPath` 抛英文错误）：空关键帧、时间非严格递增（`CameraPath` 仅允许 `cut` 关键帧重复上一时间）、非有限时间/值、未知缓动、缺 `set`、Vec3 非三元组、`target`/`direction` 缺失或同时提供、镜头内混用 `target` 与 `direction` 或 `up`/`fov`/`zoom` 定义不一致、零方向向量、非正 `fov`/`zoom`
- 限制：`Timeline` 仅支持标量与三元 Vec3（旋转按欧拉分量线性插值，无四元数 slerp / 短弧插值，无路径常量/阶跃插值）；`CameraPath` 切线为均匀有限差分（相邻关键帧时间间隔悬殊时速度可能起伏），无曝光/景深/焦点轨道与镜头间混合过渡，超出时长保持末帧不循环；两者都不持有场景或相机状态（由 setter 与调用方相机驱动），无关键帧事件回调

### 23. 画质强化（FXAA / 调色 / 自定义后处理 Pass / 软阴影 / 线性色彩）

```ts
import { Renderer, createFallbackRenderer, type CustomPostPass } from 'wgsl-engine';

// 1) 后处理：Bloom + ACES + 精确 sRGB + 调色 + FXAA
const renderer = new Renderer(engine, {
  postProcessing: {
    bloom: true,
    bloomThreshold: 0.8,
    bloomIntensity: 0.55,
    tonemap: 'aces',
    gamma: true,
    fxaa: true,              // 默认 true
    vignette: 0.4,           // 0..1
    grain: 0.25,             // 0..1
    contrast: 1.08,          // 1 = 中性
    saturation: 1.12,        // 1 = 中性
    tint: [1, 1, 1],         // RGB 色调乘色
  },
  colorSpace: 'display',     // 默认显示参考；'linear' 为显式线性工作流
});

const post = renderer.postProcessing!;
post.time = 1.25;            // 颗粒噪声种子：每帧设为时间即确定性动画

// 2) 自定义 WGSL 全屏 Pass（锐化示例）
const sharpen: CustomPostPass = {
  name: 'sharpen',
  params: [0.8],             // 最多 16 个标量，每帧重新读取；读取 params.values[n].x
  wgsl: `
    @fragment fn fs_post(input: FullscreenOutput) -> @location(0) vec4<f32> {
      let uv = input.uv;
      let texel = 1.0 / vec2<f32>(textureDimensions(sourceTexture));
      let center = textureSample(sourceTexture, postSampler, uv);
      var blur = vec4<f32>(0.0);
      for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
          blur += textureSample(sourceTexture, postSampler, uv + vec2<f32>(f32(x), f32(y)) * texel);
        }
      }
      blur = blur / 9.0;
      let amount = params.values[0].x;
      let rgb = clamp(center.rgb + (center.rgb - blur.rgb) * amount, vec3<f32>(0.0), vec3<f32>(1.0));
      return vec4<f32>(rgb, center.a);
    }
  `,
};
post.addCustomPass(sharpen);   // 按加入顺序在合成之后、FXAA 之前执行
post.removeCustomPass(sharpen);

// 3) 方向光 PCF 软阴影
keyLight.castShadow = true;
keyLight.shadowSoftness = 2.5; // 0..4 texel（超限钳制；0 = 单 tap 硬阴影）

// 4) 线性色彩工作流（WebGPU / WebGL 2 / createFallbackRenderer 均支持）
renderer.colorSpace = 'linear';
const app = await createFallbackRenderer({ canvas, colorSpace: 'linear', prefer: 'auto' });
```

- 后处理链顺序：场景 → `rgba16float` HDR 目标 → Bloom 阈值提取 / 水平+垂直高斯模糊（半分辨率，`bloomIterations` 1–4）→ 合成（`(scene + bloom × bloomIntensity) × exposure` → tonemap → `gamma` 为 true 时精确分段 sRGB 编码 → `× tint` → 围绕 0.5 的对比度 → 亮度 `(0.2126, 0.7152, 0.0722)` 饱和度 → 暗角 `1 − vignette × smoothstep(0.35, 1.15, |uv − 0.5| × 2)` → 颗粒加性 ±`grain/2` → 钳制 `[0, 1]`）；`fxaa` 或任一自定义 Pass 激活时合成写入全尺寸 `rgba16float` 链目标，随后自定义 Pass 依次执行、最后 FXAA（FXAA 3.11 控制台近似）写入目标；否则合成直接写目标
- 后处理选项默认为中性：`fxaa: true`、`vignette: 0`、`grain: 0`、`contrast: 1`、`saturation: 1`、`tint: [1, 1, 1]`、`time: 0`；运行时改任何标量 / `tint` / `fxaa` 立即生效；每次 `prepare()` 打包 uniform 时钳制 `vignette` / `grain` 到 0..1、`contrast` / `saturation` 不小于 0，非有限的数值回退到默认值（`tint` 通道回退 1、`time` 回退 0）。`PostProcessing.prepare()` 必须在链激活（FXAA 或自定义 Pass）时先于 `render()` 调用，否则抛英文错误
- 自定义 Pass 接口：注入 `struct CustomPostParams { values: array<vec4<f32>, 4> };`，绑定 `sourceTexture`（binding 0，上一阶段输出）、`postSampler`（binding 1）、`params`（binding 2）；入口必须是 `@fragment fn fs_post(input: FullscreenOutput) -> @location(0) vec4<f32>`；WGSL 在 `addCustomPass` 时编译并缓存在 `pipelineCache`，`name` 缺省 `custom-<n>`（用于管线/缓冲/错误标签）；`params` 最多 16 个标量，按 4 个 vec4 行主序打包，每帧重新读取，非有限值按 0 处理；`removeCustomPass` 返回是否移除并销毁对应 uniform 缓冲，`clearCustomPasses()` 清空全部；校验错误：空 WGSL、超过 16 个参数、非有限参数（英文错误）
- FXAA：`fxaa: false` 时链完全关闭（无链目标、无 FXAA Pass），输出直达目标；开关切换时缓存管线与链目标自动复用（按目标格式缓存 `post-fxaa:<format>`）
- PCF 软阴影：`DirectionalLight.shadowSoftness` 单位 texel（默认 0，钳制 0..4，非有限值按 0）；开启后阴影采样遍历 3×3 邻域 9 次 `textureSampleCompareLevel` 取均值，邻域超出阴影图范围的采样按受光 1.0 处理，片元深度在阴影图外直接受光；为 0 时走原单 tap 分支；WebGL 2 用 `sampler2DShadow` 的 `texture(uShadowTexture, vec3(uv, reference))` 完成同样 9 tap，两后端一致
- 线性色彩工作流：`colorSpace` 选项 / 可写属性（默认 `'display'`），只接受 `'display'` 或 `'linear'`，其他值构造或赋值时抛英文错误（`Renderer` / `WebGLRenderer` 各自报错）；`'linear'` 时材质 `color`、顶点色、`map` 贴图采样、环境光颜色、方向光/点光/聚光颜色全部按精确 sRGB 曲线解码（阈值 0.04045 / 12.92 与 1.055·x^(1/2.4) − 0.055），光照在线性空间计算，输出端按 0.0031308 / 12.92 与 1.055·x^(1/2.4) − 0.055 编码（WebGPU 有后处理链时由合成阶段的 sRGB 编码统一完成，场景 Pass 不再重复编码；无后处理或 WebGL 2 时在材质片元末尾编码）；`'display'` 时所有解/编码为恒等，渲染结果与之前逐字节一致
- 限制：FXAA 为质量优先的控制台近似（无 3.11 边缘低质量快速路径），无 TAA / MSAA / 超采样；颗粒为单尺度哈希噪声，仅通过 `time` 种子变化，不与分辨率解耦；自定义 Pass 为单输入单输出顺序链（无多输入/MRT/降采样辅助目标/计算着色器），不参与 Bloom；PCF 仅方向光且固定 3×3 核（无泊松盘 / PCSS），点光与聚光阴影见里程碑 25；线性工作流为显式开关而非全管线色彩管理（`RenderTarget` 仍为 8-bit 格式且 `srgb` 视图未参与自动解码、glTF 加载器保持原有贴图约定、three 适配层不受 `colorSpace` 影响）

### 24. PBR 材质与 MSAA（里程碑 24）

```ts
import { PbrMaterial, Renderer, Texture, createFallbackRenderer, pbrDefinition } from 'wgsl-engine';

// 金属度-粗糙度 PBR 材质：GGX / Smith / Schlick，支持 MR / 法线 / AO / 自发光贴图
const gold = new PbrMaterial({
  color: 0xffc65c,
  metallic: 1,
  roughness: 0.24,
  normalMap: normalTex,
  occlusionMap: aoTex,
  occlusionStrength: 0.8,
  emissive: [0, 0, 0],
});
const painted = new PbrMaterial({
  color: 0x7f9bd6,
  metallic: 0.0,
  roughness: 0.55,
  metallicRoughnessMap: mrTex, // G = roughness，B = metallic（线性乘入因子）
});

gold.setMetallic(0.9).setRoughness(0.18).setEmissive([0.2, 0.05, 0]);

// 4× MSAA（WebGPU）：场景 Pass 解析到画布 / RenderTarget / 后处理链目标
const renderer = new Renderer(engine, { msaa: 4 });
renderer.msaa; // 1 | 4（构造后只读）

// createFallbackRenderer 同时支持 msaa 与 prefer：WebGL 2 仅在显式传 msaa 时映射上下文 antialias
const app = await createFallbackRenderer({ canvas, prefer: 'auto', msaa: 4 });
```

- PBR 材质参数：`metallic`（0..1，默认 0）、`roughness`（默认 1，着色器内下限 0.04）、`occlusionStrength`（默认 1，无 `occlusionMap` 时不生效）、`emissive`（颜色，默认黑；自发光在光照之后加到输出上并乘 `emissiveMap`）；贴图 `metallicRoughnessMap`（G 通道粗糙度、B 通道金属度）、`occlusionMap`（R 通道遮蔽只作用于环境光）、`emissiveMap`；链式 setter `setMetallic` / `setRoughness` / `setOcclusionStrength` / `setEmissive` / `setMetallicRoughnessMap` / `setOcclusionMap` / `setEmissiveMap`
- 材质契约：`MaterialUniforms` 扩至 16 floats——`color`、`params`、`pbrParams = (metallic, roughness, occlusionStrength, 0)`、`emissive`；group 1 绑定 0 uniform、1 baseColorTexture、2 materialSampler、3 normalTexture、4 metallicRoughnessTexture、5 emissiveTexture、6 occlusionTexture（缺失回退 1×1 纹理）；`defineMaterial` 定义可选 `pbrAmbientFunction` / `pbrLightFunction`（签名末尾多一个 `pbr: vec4<f32>` 参数），组装器为旧的 3 参 `ambientFunction` / 6 参 `lightFunction` 自动生成包装，非 PBR 材质的着色器保持逐字节不变；`pbrDefinition`（基于 `src/materials/wgsl/pbr.wgsl`）可从入口导入，three 适配层与 WebGL 后端直接复用同一份定义
- WebGL 2 后端：GLSL 着色器含等价 PBR 函数与 `uMaterialPbr` / `uMaterialEmissive` uniform、贴图单元 3/4/5（`uMetallicRoughnessTexture` / `uEmissiveTexture` / `uOcclusionTexture`），`resolveWebGLMaterialKind(pbrDefinition) === 'pbr'`；glTF 加载器映射为 `PbrMaterial`（含 `KHR_materials_emissive_strength`、`occlusionTexture.strength`、`doubleSided → cullMode: 'none'`），`createGLTFMaterial` 可直接替换自定义映射
- MSAA 细节：`RendererOptions.msaa?: 1 | 4`（默认 1；非法值抛英文错误）；`msaa: 4` 时懒创建 `wgsl-engine:msaa-color`（与输出同格式、4 采样）与 `wgsl-engine:msaa-depth`（`depth24plus-stencil8`、4 采样）纹理，主 Pass 颜色附件 `storeOp: 'discard'` 并以 `resolveTarget` 解析到画布视图 / `RenderTarget.view` / 后处理链场景目标，管线缓存键与 `multisample.count` 跟随采样数；目标尺寸变化时销毁并重建两个 MSAA 纹理，`destroy()` 一并释放；`msaa: 1` 保持原有直写路径
- WebGL 2 的 MSAA：`WebGLRenderer` 只接受 `msaa: 1 | 4`（非法值抛英文错误），但上下文 `antialias` 仅在 `options.msaa !== undefined` 时映射（4 → `true`、1 → `false`，未传保持默认 `true`）；`createFallbackRenderer` 校验并透传 `msaa`，WebGPU 初始化失败回退时沿用同一规则
- 限制：无 TAA / 超采样；MSAA 不改变后处理链内部 HDR 目标（场景以 4× 渲染并解析到后处理输入）；`RenderTarget` 本身仍为单采样；PBR 仅内置 metallic-roughness 工作流，无 clearcoat / sheen / transmission / IOR 等扩展，无环境贴图（IBL）与预滤波辐照度，环境光仍为均匀环境项

### 25. 点光源与聚光阴影、WebGL 2 内置后处理链（里程碑 25）

```ts
import { PointLight, SpotLight, createFallbackRenderer } from 'wgsl-engine';

// 聚光阴影：透视光锥（fov = 2 × angle），单张阴影图
const spot = new SpotLight({
  position: [0, 7.6, 1.4],
  target: [0, 0, -0.2],
  angle: 33,
  penumbra: 0.45,
  castShadow: true,
  shadowMapSize: 1024,
  shadowBias: 0.001,
  shadowNormalBias: 0.03,
  shadowSoftness: 1.5, // 3×3 PCF
});

// 点光阴影：立方体六面投影，6 层深度 2D 数组纹理
const point = new PointLight({
  position: [3.2, 2.4, 2.2],
  range: 10,
  decay: 2,
  castShadow: true,
  shadowMapSize: 512, // 每面
  shadowBias: 0.0015,
  shadowNormalBias: 0.05,
  shadowSoftness: 2,
});

// WebGL 2 与 WebGPU 共用同一份后处理选项（自定义 WGSL Pass 仅 WebGPU）
const app = await createFallbackRenderer({
  canvas,
  prefer: 'auto',
  postProcessing: { bloom: true, bloomIntensity: 0.35, tonemap: 'aces', fxaa: true, vignette: 0.28, grain: 0.08 },
});
app.renderer.postProcessing?.hdr; // WebGL 2：目标为 RGBA16F 时为 true，否则回退 RGBA8
```

- 点光阴影：`PointLight` 新增 `castShadow`（默认 false）、`shadowMapSize`（每面默认 512）、`shadowBias`（默认 0.0015）、`shadowNormalBias`（默认 0.04）、`shadowStrength`（默认 1）、`shadowSoftness`（默认 0，钳制 0..4）；仅第一盏 `castShadow` 的点光生效；近裁面 `near = max(1e-5, min(range × 0.05, 0.05))`、远裁面 `far = max(range, near + 1e-4)`，每面透视投影 90° 视场；WebGPU 渲染到 6 层 `depth32float` 2D 数组纹理（绑定 `texture_depth_2d_array` + `textureSampleCompareLevel` 采样），WebGL 2 渲染到 6 层 `DEPTH_COMPONENT24` `TEXTURE_2D_ARRAY`（`sampler2DArrayShadow`，`COMPARE_REF_TO_TEXTURE` + `LEQUAL`，逐层 `framebufferTextureLayer` 绑定后深度 Pass）
- 点光阴影采样：片元按 `delta = worldPos − lightPos` 的绝对值最大主轴选择立方体面（X 轴主导：`±X` 层 0 / 1；Y 轴主导：`±Y` 层 2 / 3；Z 轴主导：`±Z` 层 4 / 5）并计算面内 NDC / UV；参考深度使用**主轴方向深度**（`axial = max(|dx|, |dy|, |dz|)`，`reference = far / (far − near) × (1 − near / axial) − shadowBias`），与透视投影写入的深度定义一致，避免离轴片元被误判为自阴影；PCF 9 tap 在 2D 数组的对应单层内采样，跨面边界按受光处理；沿法线施加 `shadowNormalBias` 后再计算阴影坐标；光照贡献乘 `mix(1, visibility, shadowStrength)`
- 聚光阴影：`SpotLight` 同名字段（`shadowMapSize` 默认 512）；投影矩阵 `perspective(2 × angle, 1, near = max(1e-5, min(range × 0.05, 0.05)), far = max(range, near + 1e-4))` × `lookAt(position, position + direction, up)`；WebGL 2 对投影矩阵施加 `convertClipZToGL`（WebGPU `[0, 1]` → GL `[-1, 1]`）后再写入 uniform
- 帧 uniform：WebGPU 帧缓冲扩至 212 floats（新增聚光 / 点光阴影矩阵与参数区段），WebGL 2 侧 GLSL 新增 `uSpotShadowViewProjection` / `uSpotShadowParams` / `uPointShadowParams` / `uShadowRenderParams` / `uPointShadowRange`，阴影贴图单元 2、聚光阴影 6、点光阴影 7；面方向与面 up 常量表在 `Renderer` 与 `WebGLRenderer` 中保持一致（`+X / −X / +Y / −Y / +Z / −Z`）
- 阴影 Pass 剔除与资源：点光六面与聚光单面阴影 Pass 复用统一的投射体收集、逐材质剔除 / 绕序与实例化阴影管线；阴影图尺寸变化时销毁并重建对应深度纹理；透明材质不投射阴影
- WebGL 2 内置后处理：`WebGLPostProcessing` 实现与 WebGPU 链相同的阶段与打包参数（提取 `smoothstep(threshold, threshold + 0.25, brightness)`、5 tap 可分离高斯模糊、合成参数 16 floats：曝光 / 强度 / tonemap / gamma / 对比 / 饱和 / 暗角 / 颗粒，ACES 与 Reinhard 公式及精确分段 sRGB 与 WGSL 一致）；`bloomIterations` 钳制 1..4；FXAA 开启时合成经全尺寸链目标再进 FXAA；上下文支持 `EXT_color_buffer_float` 或 `EXT_color_buffer_half_float` 时场景 / Bloom / 链目标均为 `RGBA16F` + `HALF_FLOAT`（`post.hdr === true`），否则 `RGBA8` + `UNSIGNED_BYTE`；场景目标附带 `DEPTH_COMPONENT24` 深度 renderbuffer；`postProcessing.enabled = false` 时直写画布；`WebGLRenderer.destroy()` 一并释放目标与程序；`createFallbackRenderer` 在 WebGPU 初始化失败回退时透传同一 `postProcessing` 选项；`colorSpace: 'linear'` 且后处理激活时由合成阶段统一做 sRGB 编码，材质片元不再重复编码
- 限制：仅第一盏 `castShadow` 聚光与第一盏 `castShadow` 点光生效，无阴影级联 / 阴影图集（不能同时多张点光立方体阴影）；点光每面为固定 90° 透视，无阴影图过滤优化（PCF 仅 3×3）；WebGL 2 后处理不支持自定义 WGSL Pass（仅内置阶段），且浮点颜色附件不可用时退化为 LDR `RGBA8`（Bloom 高光阈值表现与 HDR 不同）；`PostProcessing`（WebGPU）的 `addCustomPass` 在 `WebGLPostProcessing` 上不存在

### 26. glTF 骨骼动画与蒙皮（里程碑 26）

```ts
import { AnimationMixer, Skeleton, SkinnedMesh, loadGLTF } from 'wgsl-engine';

// 加载带 skin 与 animations 的 GLB：节点层级、SkinnedMesh、Skeleton、AnimationClip 一次性就绪
const asset = await loadGLTF(device, '/assets/robot.glb');
asset.addTo(scene);

// 按名称挑选片段并驱动（update 用于预览，setTime 用于离线导出）
const clip = asset.animations.find((c) => c.name === 'wave')!;
const mixer = new AnimationMixer(clip, { loop: 'repeat', speed: 1 });
// 每帧：mixer.update(deltaSeconds);  // 或 mixer.setTime(seconds)

// 手动搭建蒙皮网格
const skeleton = new Skeleton([root, arm, forearm], [invRoot, invArm, invForearm]);
const mesh = new SkinnedMesh(
  new Geometry(device, { vertices, indices, skinData, label: 'robot' }), // skinData: 每顶点 8 float [j0..j3, w0..w3]
  material,
  skeleton,
);
mesh.addTo(scene); // 渲染器每帧在更新世界矩阵后调用 skeleton.update() 并上传 jointMatrices
```

- `AnimationClip`：`name` / `tracks` / `duration`；`AnimationTrack { target: Object3D, path: 'translation' | 'rotation' | 'scale', interpolation: 'STEP' | 'LINEAR' | 'CUBICSPLINE', times, values }`（`values` 为 glTF 采样器布局：STEP / LINEAR 每关键帧一个值，CUBICSPLINE 每关键帧三个值 in-tangent / value / out-tangent）；`evaluate(time)` 对每条轨道采样并写回目标节点局部变换：`STEP` 取前一个关键帧，`LINEAR` 位置/缩放线性、旋转四元数短弧 slerp，`CUBICSPLINE` 用 Hermite 基函数与切线插值（旋转结果归一化）；构造时校验关键帧非空、时间严格递增、values 长度匹配、路径与插值合法，错误为英文 `[wgsl-engine]` 前缀
- `AnimationMixer`：`update(deltaSeconds)` 累加 `delta × speed` 并求值，`setTime(seconds)` 直接设置累计时间，`apply()` 按当前时间写入姿态；`loop: 'once'`（钳制）/ `'repeat'`（取模回绕）/ `'pingpong'`（镜像）通过 `clipTime` 映射到 `[0, duration]`，`speed` 支持负值倒放；空片段安全返回 0
- `Skeleton`：`MAX_SKIN_JOINTS = 128`（超出构造报错），`boneInverses` 数量须与 `bones` 相同；`update()` 将每个关节的 `bones[i].worldMatrix × boneInverses[i]` 打包到 `jointMatrices`（128 × 16 float，未用尾部保持 0），`JOINT_MATRICES_FLOATS` 同时导出
- `SkinnedMesh`：继承 `Mesh`，持有 `skeleton`，`frustumCulled` 默认 `false`（绑定姿态包围盒不随形变更新），`castShadow` 默认开启；`Geometry` 构造选项新增 `skinData`（`Float32Array`，每顶点 8 float：4 关节索引 + 4 权重）并创建独立 `skinBuffer`（`Geometry.skinLayout` stride 32：location 4 joints vec4、location 5 weights vec4），销毁时一并释放；权重由 glTF 加载器归一化（总和为 0 时回退到关节 0 权重 1）
- 着色器与双后端：蒙皮顶点阶段用 `Σ wᵢ × jointMatrices[jᵢ]` 同时变换位置与法线，并按 glTF 约定忽略 `SkinnedMesh` 自身世界矩阵；WebGPU 蒙皮管线布局新增 group 3（关节矩阵 uniform，32 字节对齐），阴影 Pass 走 `wgsl-engine:shadow-skinned` 与 group 1 同内容绑定组；WebGL 2 GLSL 使用 `uniform mat4 uJointMatrices[128]` 与顶点属性 location 4/5（蒙皮优先于实例化），主 Pass 与阴影 Pass 均支持
- 限制：最多 128 关节；不支持 morph target / 形态键与 `weights` 动画通道；`SkinnedMesh` 始终不参与视锥剔除且拾取基于绑定姿态几何；关节矩阵每帧在 CPU 端由 `Skeleton.update()` 计算并整体上传；`AnimationClip` 仅驱动 `translation` / `rotation` / `scale`，不驱动 `visible`、材质或 UV；不混合多条片段（无交叉淡化 / 骨骼遮罩）；WebGL 2 的 `uJointMatrices[128]` 占用 128 个 mat4 uniform 槽位（128 关节上限对 uniform 容量有要求）；WebGL 2 下 glTF 的 PBR 材质会按既有回退策略打印一次“无法运行自定义 WGSL 材质，近似为 Lambert”警告（渲染正常）

### 27. OBB / BVH / 自定义 RenderPass 与 Uniform 单一来源（里程碑 27）

```ts
import { OBB, BVH, Frustum, RenderPass, buildUniformLayout } from 'wgsl-engine';

// 世界 OBB 剔除：Mesh.getWorldOBB / Frustum.intersectsOBB（collectDrawables 已自动使用）
const worldObb = new OBB();
if (mesh.getWorldOBB(worldObb) && !frustum.intersectsOBB(worldObb)) {
  // 视锥外，剔除
}

// BVH 射线加速：按几何体懒构建并缓存到 geometry.bvh
const bvh = geometry.computeBVH();                 // BVH：nodeCount / triangleCount / intersectRay(origin, dir, near?, far?)
const hit = bvh.intersectRay(origin, direction);   // { faceIndex, distance } | null
const rayHits = raycaster.intersectObjects([sphere, ...pillars]); // OBB broadphase + BVH narrowphase

// 自定义 RenderPass（仅 WebGPU）：按序叠加到最终输出颜色/目标视图
class FrameOverlayPass extends RenderPass {
  readonly label = 'frame-overlay';
  encode(context) {
    const pass = context.encoder.beginRenderPass({
      colorAttachments: [{ view: context.colorView, loadOp: 'load', storeOp: 'store' }],
    });
    // pass.setPipeline(...) / setBindGroup(...) / draw(3) / ...
    pass.end();
  }
}

renderer.addPass(new FrameOverlayPass()); // 也可通过 new Renderer(engine, { passes: [...] }) 传入
```

- `OBB`：`center` / `halfSize`（任一分量 < 0 即空）/ `axes: [Vec3, Vec3, Vec3]`；`setFromBoundingBox`、`applyMatrix4`（假设无剪切：归一化轴并按轴长缩放半长，零长轴半长归零）、`isEmpty`、`containsPoint`、`intersectsSphere`、`intersectsBox`、`intersectsOBB`（15 轴 SAT）、`intersectRay`（slab，方向无需归一化，返回 `t >= 0` 或 `null`）、`toBoundingBox`、`getSize`、`copy` / `clone` / `makeEmpty`；`Frustum.intersectsOBB` 以平面半径 `Σ h_i |n·axis_i|` 测试（空 OBB 视为可见），`Mesh.getWorldOBB(target)` 写入世界 OBB；主视锥剔除对普通 `Mesh` 使用世界 OBB，`InstancedMesh` 仍用可选实例包围球
- `BVH`：按顶点中位数递归分割，`options: { stride?, maxLeafTriangles? = 4 }`；`nodeCount` / `triangleCount`；`intersectRay(origin, direction, near = 0, far = Infinity)` 为双面 Möller–Trumbore（命中恰好等于 `far` 忽略，等距取较小 `faceIndex`，空几何 `nodeCount = 0`）；`Geometry.computeBVH()` 首次构建并缓存 `geometry.bvh`；`Raycaster` 改为世界 OBB broadphase + BVH narrowphase（无 BVH 时回退逐三角形）
- `RenderPass`：抽象基类 `label`（默认 `'render-pass'`）、`enabled = true`、`encode(context)`、`destroy()`；`RenderPassContext { device, encoder, scene, camera, viewProjection, colorView, colorFormat, width, height }`。`Renderer` 提供 `passes` getter、`addPass(pass)`（去重、链式）、`removePass(pass)` 与构造项 `passes?: RenderPass[]`；每帧在主场景（或后处理输出）之后创建共享编码器 `wgsl-engine:passes` 按顺序执行已启用 pass（预期 `loadOp: 'load'` 叠加到最终颜色 / `RenderTarget` 视图），无 pass 或全部禁用时不创建编码器，整帧只提交一次；`renderFrame()`、WebGL 2 与 three 适配层不执行自定义 pass；pass 不随 `Renderer.destroy()` 自动销毁
- Pass 编码抽取：`core/pass/ScenePass.ts` 的 `encodeScenePass` 与 `core/pass/ShadowPass.ts` 的 `encodeShadowPass` 承载主场景与阴影 Pass 的编码逻辑（经资源适配器传入缓冲/绑定/管线）
- Uniform 布局单一来源：`src/core/shader/uniformLayout.ts` 的 `buildUniformLayout(name, fields)` 由字段描述生成 `offsets` / `floats` / `bytes` / `glslNames` / `wgslStruct` / `glslDeclarations`（重复字段名、不支持的字段类型抛英文错误）；内置 `FRAME_UNIFORM_LAYOUT`（212 floats / 848 字节）、`MATERIAL_UNIFORM_LAYOUT`（16 floats / 64 字节）、`OBJECT_UNIFORM_LAYOUT`（32 floats / 128 字节）为唯一字段来源，`Renderer`、`Material`、`assembleMaterial`（WGSL struct 与字段注释）、`SHADOW_SHADER_WGSL`（`ObjectUniforms`）与 WebGL `shaders.ts`（GLSL 声明与 uniform 名）均由布局生成
- 限制：`OBB.applyMatrix4` 假设变换不含剪切；BVH 按几何体缓存（无场景级 BVH / 实例 BVH），`SkinnedMesh` 拾取仍基于绑定姿态；`RenderPass` 仅 WebGPU，只提供写入最终颜色/目标的叠加能力（无独立深度附件、无离屏多 pass 链式编排、不自动销毁、`renderFrame` / WebGL 2 / three 适配层不执行）；three 适配层不参与帧 uniform 布局

### 28. 高度图地形、分块 LOD 与距离雾（里程碑 28）

```ts
import {
  Terrain, Fog, PbrMaterial, Mesh, SphereGeometry, BasicMaterial,
  Texture, createTerrainGeometry, assembleMaterialShader,
} from 'wgsl-engine';

// 1) 程序化高度图（行主序 heights[z * columns + x]）→ 分块 LOD 地形
const terrain = new Terrain({
  heights, columns: 129, rows: 129,
  width: 150, depth: 150, heightScale: 26,
  chunksX: 4, chunksZ: 4, lodLevels: 3,
  lodDistances: [58, 128],          // 可选：默认 max(width, depth) * (0.25 + 0.3 * l)
  material: new PbrMaterial({ map: albedoMap, normalMap, normalScale: [1.1, 1.1], roughness: 0.93 }),
  // skirt 可显式指定，或省略由构造器按块尺寸/高差自动推导以防裂缝
});
scene.add(terrain);

// 2) 每帧按相机位置选择各块 LOD（也可改 terrain.lodEnabled = false 固定最高精度）
terrain.update(camera.position);
console.log(terrain.lodCounts, terrain.activeTriangles, terrain.fullTriangles);

// 3) 双线性高度采样贴地（局部坐标，已乘 heightScale，越界钳制到边界）
const y = terrain.getHeightAt(x, z);
tree.position.set(x, y, z);
scene.add(tree);

// 4) 距离雾：线性 near/far 或指数平方 density
scene.fog = new Fog({ mode: 'linear', color: 0xc2d9f0, near: 45, far: 230 });
// scene.fog = new Fog({ mode: 'exp2', color: 0xc2d9f0, density: 0.0107 });

// 5) 天空穹顶等不参与雾的材质：fog: false
const skyDome = new Mesh(new SphereGeometry(1000, 48, 32), new BasicMaterial({
  map: skyGradient, transparent: true, depthWrite: false, cullMode: 'none', fog: false,
}));
scene.add(skyDome);
```

- `createTerrainGeometry(options)`：`{ heights, columns, rows, width, depth, heightScale?, step?, skirt?, startX?, startZ?, endX?, endZ? }` 返回 `GeometryData`（`positions / normals / colors / uvs / indices`）。顶点世界坐标 `x = -width/2 + ix * width / (columns-1)`、`z = -depth/2 + iz * depth / (rows-1)`、`y = height * heightScale`；法线取全分辨率高度场的中心差分（`(-dH/dx, 1, -dH/dz)` 归一化）；UV 为全局归一化坐标；三角形绕序 `[a, c, b, b, c, d]` 从 +Y 看逆时针；`skirt > 0` 时沿四边外圈生成向下挤出 `skirt` 的裙边环（顺序 N→E→S→W，法线/UV 与边顶点一致，用于遮盖相邻块 LOD 不同的 T 形裂缝）；`step` 抽稀采样（要求 `(columns-1) / step` 等整除）；`startX/endX/startZ/endZ` 取子区域；顶点数 ≤ 65536 用 `Uint16Array` 索引，否则 `Uint32Array`；非有限高度、尺寸非法或不可整除抛英文错误
- `Terrain extends Group`：构造项 `{ heights, columns, rows, width, depth, heightScale?, chunksX?, chunksZ?（默认 1）, lodLevels?（默认 1）, lodDistances?, skirt?, material?, name?, castShadow?, lodEnabled?（默认 true）}`；每块按 `lodLevels` 生成步长 `1, 2, 4…` 的抽稀 `Mesh`（块单元数不能被步长整除或小于步长时停止细分），子物体命名 `terrain:chunk-<cx>-<cz>:lod<l>`；`update(cameraPosition)` 计算相机到块世界 AABB 最近角点的距离，选择距离 ≤ `lodDistances[l]` 的最低 LOD（超出末级用最高级），切换可见性并更新 `lodCounts`（各级可见块数）、`activeTriangles`、`fullTriangles`（全 LOD0 三角形数）；`lodEnabled = false` 时全块固定 LOD0；`getHeightAt(x, z)` 双线性采样本地高度图（不随 `terrain.position` 平移自动换算）；`Raycaster` 对可见 LOD 网格求交；`destroy()` 释放各块几何体并移出场景；三角形数含裙边（4×4 单元块 LOD0 = 32 网格 + 32 裙边 = 64，LOD1 = 24，LOD2 = 10）
- `Fog`：`{ mode?: 'linear' | 'exp2'（默认 'linear'）, color?（默认白，支持 `Color | number | [r,g,b]`）, near?（默认 10）, far?（默认 100）, density?（默认 0.02）}`；校验 `near ≥ 0`、`far > near`、`density > 0`、`mode` 合法；`scene.fog = fog | null`；`applyFog` 在线性工作流解码后的颜色上计算 `f = (linear ? clamp((far - d) / (far - near), 0, 1) : exp(-(density * d)^2)) * amount` 并 `mix(fogColor, shaded, f)`（雾色在线性流程中按 sRGB 解码，输出端统一编码）；`material.fog`（默认 `true`）打包到 `pbrParams.w` 作为逐材质开关
- 帧 uniform：`FRAME_UNIFORM_LAYOUT` 追加 `fogColor` @212（rgb + w = 雾强度，0 为关闭）、`fogParams` @216（x = 模式 0 关闭 / 1 线性 / 2 指数平方，y = near 或 density，z = far，w 保留），帧 uniform 共 220 floats / 880 字节，WebGPU `Renderer` 与 `WebGLRenderer` 均按布局打包
- 限制：未内置多层 splat 地形着色器（按高度/坡度/噪声混合多张贴图），demo 28 离线烘焙反照率 + 法线贴图；无地形碰撞体/物理查询（仅 `getHeightAt` 双线性采样）、无 GPU 高度纹理位移、无水/植被系统；LOD 切换为离散跳变（无几何形变过渡/缝合索引）；地形 `update` 为 CPU 端逐块更新；雾为距离雾（无体积雾/高度雾/god rays），不参与后处理链 Bloom 之前的色彩分级，阴影深度 Pass 不受雾影响；three 适配层不读取 `scene.fog`

- **大世界地形复制 / Transport 变换与雕刻编辑（`Geometry.updateVertices` / `Mesh.setGeometry` / `Terrain.clone` / `applyBrush`，里程碑 29）**：`Geometry.updateVertices(vertices)` 在拓扑不变的几何体上原地刷新顶点（WebGPU `queue.writeBuffer`，WebGL 2 `bufferSubData`），`version` 计数器驱动缓存失效与重传；`Mesh.setGeometry()` 可替换几何体；`OrbitController.enabled` 可临时禁用拖拽（滚轮缩放仍生效）以让位给编辑手势；`createTerrainGeometryData(options)` 独立产出可更新网格数据并支持 `colorAt(height, slope, localX, localZ)` 逐顶点配色（高度为世界单位、坡度 `hypot(dh/dx, dh/dz)`）；`Terrain.clone(options)` 默认共享同一组块 `Geometry`（按几何组引用计数，零额外 GPU 缓冲），通过 `setTransform({ position?, rotation?, scale? })` 做位移 / 旋转 / 缩放（Transport），`getWorldBounds()` / `getWorldHeightAt(x, z)` / `raycast(origin, direction)`（解析射线 vs 双线性高度场，返回世界命中点与局部坐标）——编辑时写时复制自动分离几何体；`setHeights()` / `getHeights()` 与 `applyBrush({ mode: 'raise' | 'lower' | 'smooth' | 'flatten', x, z, radius, strength?, targetHeight? })` 以 smoothstep 衰减修改局部高度并仅重建受影响分块的所有 LOD（含自动裙边与全局高度范围刷新），`destroy()` 按引用计数释放共享几何；demo 29 是基于上述能力的地形编辑器（浏览/雕刻双模式、四种笔刷 + 贴地指示环、撤销/重做/重置、复制相邻地块、叠加克隆、地块切换与删除、X/Y/Z/旋转 Y/缩放 Transport 滑杆）
### 29. 大世界地形：复制、Transport 变换与雕刻编辑（里程碑 29）

```ts
import { Terrain, PbrMaterial, Geometry, Raycaster } from 'wgsl-engine';

// 1) 基础地块（行主序高度图；colorAt 可按高度 / 坡度 / 局部坐标写入顶点色）
const base = new Terrain({
  heights, columns: 97, rows: 97, width: 120, depth: 120, heightScale: 16,
  chunksX: 4, chunksZ: 4, lodLevels: 3, lodDistances: [75, 175],
  material: new PbrMaterial({ color: 0xffffff, roughness: 0.93 }),
  colorAt: (height, slope, x, z) => (slope > 1.5 ? [0.6, 0.58, 0.53] : [0.35, 0.52, 0.22]),
});
scene.add(base);

// 2) 复制地块：默认共享 Geometry（引用计数），只新增 Mesh 与高度数组副本
const tile = base.clone({ label: 'terrain-2' });
tile.setTransform({ position: [base.width * base.scale.x, 0, 0] });

// 3) 叠加克隆：复制后位移 / 旋转 / 缩放形成叠层地形
const overlay = base.clone({ label: 'terrain-3' });
overlay.setTransform({ position: [6, 11, 6], rotation: [0, (30 * Math.PI) / 180, 0], scale: [0.6, 0.6, 0.6] });
scene.add(tile, overlay);

// 4) 世界坐标查询与解析射线拾取（世界射线 → 双线性高度场命中点，含 localPoint）
const height = base.getWorldHeightAt(worldX, worldZ);
const raycaster = new Raycaster();
raycaster.setFromCamera(camera, ndcX, ndcY);
const hit = base.raycast(raycaster.origin, raycaster.direction); // { distance, point, localPoint } | null

// 5) 高度雕刻：首次编辑时自动写时复制分离共享几何，只重建受影响分块的全部 LOD
base.applyBrush({ mode: 'raise', x: hit.localPoint.x, z: hit.localPoint.z, radius: 9, strength: 1.2 });
base.applyBrush({ mode: 'flatten', x: 0, z: 0, radius: 6, strength: 0.8, targetHeight: 10 });

// 6) 撤销 / 重置：用 getHeights() 快照与 setHeights() 恢复（原地刷新顶点缓冲）
const snapshot = base.getHeights();
base.setHeights(snapshot);
```

- `Geometry.updateVertices(vertices)`：要求与当前 `vertices` 等长（交错布局 `position / normal / color / uv`，11 floats/顶点），原地拷贝并清空包围球 / 包围盒 / BVH 缓存、`version++`；WebGPU 立即 `queue.writeBuffer` 到顶点缓冲，WebGL 2 在下一次绘制时检测 `version` 变化并 `bufferSubData`；长度不等抛英文错误；`Mesh.setGeometry(geometry)` 可替换网格几何体
- `createTerrainGeometryData(options)` 返回 `{ vertices, indices }`（拓扑仅依赖网格布局，不依赖具体高度值，因此可反复调用后 `updateVertices` 原地刷新）；`TerrainColorFn = (height, slope, x, z) => [r, g, b]`，`height` 为乘过 `heightScale` 的世界高度、`slope = hypot(dh/dx, dh/dz)`、`x/z` 为局部坐标；裙边顶点复制顶部顶点的法线 / 颜色 / UV
- `Terrain.clone(options?)`：`{ shareGeometry?（默认 true）, material?, label?（默认 `${source.name}:clone`）, copyTransform?（默认 true）, copyLodEnabled?（默认 true）, castShadow? }`；`shareGeometry: true` 时克隆与源共享按引用计数的几何组（`geometryRefs` 返回当前引用数），克隆拥有独立高度数组、变换与 `lodEnabled`；布局不同的源或已销毁地形抛错
- Transport 变换与查询：`setTransform({ position?, rotation?, scale? })` 接受 `Vec3` 或 `[x, y, z]`；`getWorldBounds(target?)` 返回含父级变换与当前高度的世界 AABB；`getWorldHeightAt(x, z)` 将世界点经逆世界矩阵映射到局部 XZ（平移 / 绕 Y 旋转 / 缩放精确）后采样高度并返回世界 Y；`raycast(origin, direction)` 对双线性高度场做解析求交（方向归一化、逆矩阵保持参数 t、局部 AABB slab 粗测、半单元步长行进 + 30 次二分），命中返回 `{ distance, point, localPoint }`；`Raycaster` 仍对可见 LOD 网格求交
- 高度编辑：`getHeights()` 返回高度样本副本；`setHeights(heights)` 校验长度与有限值，必要时写时复制分离几何，重建所有分块各 LOD 并保留高度布局与变换；`applyBrush(brush)` 的 `mode` 默认 `'raise'`，`strength` 默认 `0.5`（抬升/下压为中心处世界高度增量，平滑/压平为 0..1 混合系数），平滑取快照 3×3（边界钳制）邻域均值按权重 `s²(3-2s)`（`s = 1 - dist / radius`）插值，压平以 `targetHeight`（默认当前中心高度）为目标；仅重建编辑样本范围 ±1 邻域重叠的分块（法线依赖），并刷新 `minHeight` / `maxHeight`；返回是否发生变化；销毁后的地形或非法参数抛英文错误
- `destroy()` 幂等：从场景树移除全部块网格，按引用计数扣减共享几何组，最后一引用销毁时才释放底层 `Geometry`（`geometryRefs` 随之为 0）；克隆与源各自独立销毁互不影响彼此存活
- 限制：`Terrain` 仍为规则网格高度图（非四叉树 / 流式瓦片），克隆共享的是整组块几何与高度布局（不支持不同分辨率地块混编 LOD 接缝 / 自动拼接吸附），Transport 仅保证平移 / 绕 Y 旋转 / 缩放的 `getWorldHeightAt` 解析换算（其他欧拉轴与斜切不精确），`raycast` 为 CPU 解析求交（无 GPU 拾取），笔刷为 CPU 端逐样本修改并重建受影响分块的所有 LOD（无 GPU 位移贴图 / 笔刷遮罩图层 / 笔刷强度曲线自定义 / Undo 栈内置），编辑器（demo 29）的撤销重做与贴地指示环在演示层实现；未内置多层 splat 着色器、水 / 植被 / 碰撞体系统，`Fog` 仍仅为相机距离雾

### 30. 整场景编辑器（里程碑 30）

```ts
import {
  SceneEditor, CommandHistory, TransformGizmo, Scene,
  serializeScene, deserializeScene,
} from 'wgsl-engine';

// 1) 编辑器：接管场景拾取、gizmo 拖拽、添加/删除/复制与撤销重做
const editor = new SceneEditor({
  scene, camera,
  ignore: [skyDome],                 // 不参与拾取/序列化的辅助对象（如天空穹顶）
  copySuffix: '-copy',
  onChange: () => refreshSceneTree(),
});
editor.addHelper(brushRingMesh, scene); // 注册为 helper：显示但不被拾取/序列化
editor.select(towerMesh);              // 选中目标；pick 会跳过 helper 与不可见节点
editor.setMode('translate');           // 'translate' | 'rotate' | 'scale'

// 2) 指针交互：hover -> beginDrag -> dragUpdate -> endDrag
const gizmoHit = editor.hoverGizmo(ndcX, ndcY);
if (gizmoHit) editor.beginGizmoDrag(ndcX, ndcY);
editor.updateGizmoDrag(ndcX, ndcY);
editor.endGizmoDrag();                 // 结束时自动生成一条可撤销的变换命令

// 3) 添加、复制、删除与雕刻提交（均记录到 CommandHistory）
editor.addObject(new Mesh(sphereGeometry, material));
editor.duplicateSelection();           // 复制选中对象/灯光；地形沿 +X 相邻复制并共享几何
editor.deleteSelection();
editor.commitTerrainHeights(terrain, before, after, '雕刻地形');

// 4) 撤销 / 重做
editor.undo();
editor.redo();

// 5) 场景文档 JSON 保存与恢复
const doc = editor.serialize({
  camera,
  terrainColorAt: (terrain) =>
    terrain.colorAt === terrainColorAtPalette ? 'terrain-palette' : undefined,
});
const json = JSON.stringify(doc, null, 2);
const built = deserializeScene(JSON.parse(json), {
  device: null,                        // WebGPU 设备或 null（仅保留 CPU 数据）
  terrainColorAt: (id) => (id === 'terrain-palette' ? terrainColorAtPalette : undefined),
});
built.applyTo(scene, { camera });      // 替换场景内容并重建地形/网格/灯光/雾
```

- `SceneEditor({ scene, camera, device?, historyLimit?, ignore?, gizmoScreenScale?, copySuffix?, transformLabel?, onChange? })`：维护 `selected`、`gizmo`、`helperObjects`；`update()` 刷新 gizmo（`demo` 在雕刻模式等场景下可再覆盖 `gizmo.visible`）；`pick(ndcX, ndcY)` 返回命中的可选对象（跳过 helper、灯光与不可见子树），`select(object | null)` 更新选中与 gizmo 挂载，`selectAt(ndcX, ndcY)` 拾取并选中；`getTransform(target)` 读取位置 / 欧拉旋转 / 缩放，`applyTransform(target, next, label?)` 更新并压入历史（`PointLight` / `SpotLight` 只接受平移）；`addObject(object, parent?)` / `addLight(light)` / `deleteSelection()` / `deleteObject(object)` / `duplicateSelection()` 生成对应命令并支持撤销重做；`duplicateSelection()` 对 `Terrain` 复制高度与材质、沿自身局部 +X 偏移 `width × |scale.x|` 并共享块几何，其余对象生成 `名称` + `copySuffix` 的克隆（组递归复制子节点）；`isHelper` / `addHelper` / `removeHelper` 管理辅助显示对象；`notifyChange()` 触发 `onChange`；`dispose()` 清理 gizmo 与 helper 状态
- `TransformGizmo extends Group`：`mode: 'translate' | 'rotate' | 'scale'`、`target: Object3D | PointLight | SpotLight | null`、`hoveredHandle`、`dragging`、`worldSize`、`worldCenterPoint`；`attach(target)` / `setMode(mode)` / `clearHover()`；`update(camera)` 按屏幕大致恒定尺寸摆放 gizmo 并隐藏不支持的模式（点光 / 聚光仅 `translate`）；`hitTest(raycaster, camera)` 返回 `TransformGizmoHandle`（`{ kind: 'axis', axis: 'x' | 'y' | 'z' }` 或 `{ kind: 'center' }`）或 `null`；`beginDrag(raycaster, camera, axis)` / `dragUpdate(raycaster, camera)` / `endDrag(camera?)` 执行世界轴平移、绕目标世界旋转的欧拉旋转与轴缩放；`destroy()` 释放 gizmo 资源
- `CommandHistory({ limit = 100 })`：`EditorCommand { label, undo(), redo(), dispose?() }`；`execute(command)` 执行并入栈、`push(command)` 仅记录（用于已生效的操作）、`undo()` / `redo()` 调用对应方法并在失败时回滚栈状态；`undoDepth` / `redoDepth` / `canUndo` / `canRedo` / `undoLabel` / `redoLabel`；执行新命令截断 redo 栈并 `dispose()` 被丢弃命令，超过 `limit` 丢弃最旧命令并 `dispose()`，`clear()` 清空并释放全部命令；`limit` 非正整数抛英文错误
- 场景文档 `serializeScene` / `deserializeScene`：`SCENE_DOCUMENT_VERSION = 1`；文档为纯 JSON 对象 `{ version, camera, fog, lights, nodes }`，节点支持 `group` / `mesh` / `terrain`（`name` / `transform` / `visible` / `castShadow` / `material`；地形额外记录分块与 LOD 配置、`colorAt` 回调对应的字符串 id 与 base64 小端 float32 高度数组）；内置材质 `Basic` / `Lambert` / `Blinn-Phong` / `PBR` 的颜色、不透明度、透明与深度写、金属度 / 粗糙度 / 自发光等标量字段以及各向异性 / 混合 / 深度偏置 / 模板渲染状态可往返；基础几何体按 primitive 类型与尺寸参数重建（支持自定义 `PrimitiveGeometrySource`）；`deserializeScene(doc, { device, terrainColorAt? })` 校验版本与字段并在缺失调色板映射时抛英文错误，返回 `{ children, lights, fog, camera, terrains, meshes, applyTo(scene, { camera? }) }`；不支持 `InstancedMesh` 与 `SkinnedMesh` 序列化（抛英文错误）
- 限制：场景文档仅描述本库内置材质与基础几何体，不支持贴图 / 自定义 `defineMaterial` 材质 / `InstancedMesh` / `SkinnedMesh` 往返；自定义几何体需通过 `PrimitiveGeometrySource` 描述，地形 `colorAt` 回调需由外部提供调色板 id 映射；撤销栈覆盖添加、删除、复制、变换与雕刻高度提交，属性面板的材质 / 灯光 / 雾参数调整不进入撤销栈；`TransformGizmo` 对灯光仅支持平移，旋转 / 缩放使用欧拉角而非四元数；编辑器不提供多选、分组文件夹、对象层级拖拽重排与场景合并；序列化为 JSON（非二进制），高度数组 base64 体积大于二进制格式

### 31. GPU 逐实例剔除、间接绘制与帧计时基准（里程碑 31）

```ts
import {
  FrameMetrics, InstancedMesh, Renderer, LambertMaterial,
  createBoxGeometry, createFallbackRenderer,
} from 'wgsl-engine';

// 1) 开启逐实例 GPU 剔除：WebGPU = compute 压缩 + drawIndexedIndirect；WebGL 2 = CPU 压缩回退
const cubes = new InstancedMesh(
  device, createBoxGeometry(device, 1), new LambertMaterial({ color: 0xffffff }),
  8192, { gpuCulling: true },
);
// ... setTransformAt / setColorAt / setCount

// 2) 帧计时：Engine / createFallbackRenderer 需开启 timestampQuery（或 timing: true 自动请求）
const app = await createFallbackRenderer({ canvas, timing: true, frustumCulling: true });
const renderer = app.renderer instanceof Renderer ? app.renderer : null;
// renderer.supportsGpuTiming / renderer.gpuTimings -> { frameMs, shadowMs, sceneMs, passesMs, hasShadow, hasPasses }

// 3) 每帧后读取剔除统计（WebGPU 异步回读 indirect args；WebGL 同步返回缓存值）
const stats = await app.renderer.readInstanceCullingStats(cubes); // { total, visible, culled } | null

// 4) CPU 帧时间滑动窗口统计
const metrics = new FrameMetrics(120);
metrics.add(deltaMs);
metrics.snapshot(); // { frames, averageMs, minMs, maxMs, fps }
```

- GPU 实例剔除：`InstancedMeshOptions.gpuCulling`（默认 `false`，可运行时改写 `mesh.gpuCulling`）启用后，`Renderer` 在 `frustumCulling` 开启且网格 `count > 0` 时为本帧绘制列表中的实例化网格编码独立 compute Pass（`wgsl-engine:instance-cull`，先于阴影 / 主 Pass 提交）；uniform 128 字节（6 个视锥平面 + 本地包围球中心 / 半径 + 实例数 / 容量），`@workgroup_size(64)` 按 2D 工作组派发，实例包围球以世界模型矩阵变换中心并按列向量最大长度缩放半径，6 平面测试通过后 `atomicAdd` 写入紧凑可见槽位并累加 indirect args；可见实例缓冲大小为 `capacity × 144` 字节，超过 `device.limits.maxStorageBufferBindingSize` 抛英文 `RangeError`；主 Pass 对该网格绑定可见实例缓冲并调用 `drawIndexedIndirect`，阴影 Pass 仍绑定原始实例缓冲绘制全部实例
- 剔除统计：`renderer.readInstanceCullingStats(mesh)` 在本帧已执行 GPU 剔除时经 staging 缓冲异步回读 indirect args 的 `instanceCount`，返回 `{ total, visible, culled }`（否则返回 `null`）；WebGL 2 由 `WebGLRenderer` 在 CPU 端按同一平面 / 半径规则调用 `cullInstances(instanceData, count, localCenter, localRadius, planes, out?)` 压缩可见实例、上传 `subarray` 并直接用可见数量实例化绘制，统计值同步返回
- GPU 时间戳：`EngineOptions.timestampQuery`（`createFallbackRenderer` 用 `timing: true` 自动透传）在设备支持 `timestamp-query` 特性时请求该特性；`RendererOptions.timing` 为 `true` 且设备具备该特性时创建 `GpuFrameTimer`（4 个环形槽位，每帧 `writeTimestamp` 记录帧起始、阴影结束、场景结束、自定义 Pass 结束，`resolveQuerySet` + 缓冲拷贝 + `mapAsync` 解析为纳秒→毫秒）；`renderer.gpuTimings` 返回最近一帧 `{ frameMs, shadowMs, sceneMs, passesMs, hasShadow, hasPasses }`，`renderer.supportsGpuTiming` 指示可用性；设备缺少特性时警告一次并回退为不做 GPU 计时；`Renderer.destroy()` 释放计时查询集与缓冲
- 基准统计：`FrameMetrics(capacity = 120)` 以 `Float64Array` 滑动窗口维护 `count` / `capacity`，`add(frameMs)` 校验有限非负值，`snapshot()` 返回 `{ frames, averageMs, minMs, maxMs, fps }`，`reset()` 清空
- 限制：GPU 剔除以实例局部包围球（由几何体包围球 × 世界矩阵）做保守测试，非逐三角形精确裁剪；阴影 Pass 不剔除；`readInstanceCullingStats` 依赖 `mapAsync` 异步回读且需在本帧渲染后调用；WebGL 2 无 GPU 计时与间接绘制，CPU 压缩每帧上传可见子集

### 32. 离线 Cluster DAG、`.wglmesh` 与运行时 LOD 切面（里程碑 32）

```ts
import {
  ClusterMesh, Frustum, LambertMaterial,
  buildClusterDag, decodeWglMesh, encodeWglMesh,
} from 'wgsl-engine';

// 离线：生成 cluster DAG 并写成 .wglmesh 二进制（scripts/build-wglmesh.mjs 即此流程）
const dag = buildClusterDag(geometryData, {
  name: 'cluster-knot',
  maxTriangles: 64,     // 叶簇与父簇三角形上限
  targetRatio: 0.5,     // 父簇目标三角形数 = 子簇合计 × 0.5
  branchingFactor: 2,   // 每次自底向上合并 2 个相邻簇
});
const bytes = encodeWglMesh(dag);

// 运行时：解码资产并接入场景（WebGPU 与 WebGL 2 通用）
const loaded = decodeWglMesh(new Uint8Array(await (await fetch('./knot.wglmesh')).arrayBuffer()));
const knot = new ClusterMesh(device, loaded, new LambertMaterial({ color: 0xffffff }), {
  errorThreshold: 16, // 屏幕投影误差阈值（像素）
});
scene.add(knot);

// 每帧：按相机位置、视口高度与可选视锥选择 LOD 切面
const frustum = new Frustum();
frustum.setFromViewProjection(camera.updateViewProjection());
knot.updateForCamera(camera, canvas.height, frustum);
// 可选：knot.currentCut -> { clusterIds, triangleCount, levelCounts, totalClusters, maxLevel }
```

- 离线管线：`buildClusterDag(data, options)` 校验 11 floats 交错顶点与三角形索引；叶簇按三角形质心 10-bit Morton 码排序后每 `maxTriangles`（默认 64）个三角形切一簇；后续每层用 `buildGroups` 将相邻簇按 `branchingFactor`（默认 2）分组，单余簇并入前一组以避免单子节点父簇；合并时按 11 个顶点属性完全相等焊接共享顶点，再以边界锁定 QEM 边折叠简化（仅折叠共享边且满足链接条件，边界与边界之间的边不折叠，边界—内部边将内部端点折到固定边界顶点并复制边界属性，内部边求解 3×3 二次误差系统，退化回退中点并钳制位移），误差沿折叠路径累加至父簇；簇包围球 / AABB / 误差按 float32 量化，保证内存 DAG 与 `.wglmesh` 往返逐字段相等
- 存储与格式：`ClusterDag` 的 `vertices`（`Float32Array`，11 floats/顶点）与 `indices`（`Uint32Array`，全局顶点索引）保存所有层级几何，每个 `ClusterNode` 拥有连续顶点片与索引片（`vertexOffset` / `vertexCount` / `indexOffset` / `indexCount`）并记录 `center` / `radius` / `error` / `boundsMin` / `boundsMax` / `parent` / `children`；`encodeWglMesh` 写 `.wglmesh` v1（32 字节头 `WGLM` + 版本 + 各段计数 + flags，UTF-8 JSON 元数据，80 字节簇记录，uint32 子簇引用，float32 顶点，uint32 索引），`decodeWglMesh` 严格校验长度、魔数、版本、截断 / 尾随字节、元数据字段与索引越界
- 运行时切面：`buildClusterCut(dag, ids)` 校验显式簇列表并生成统计；`selectClusterCut` 从根开始 DFS（按深度优先顺序输出 `clusterIds`），若提供 `frustum` + `worldMatrix` 先用包围球（世界矩阵最大轴缩放）剔除视锥外簇，再对带子节点的簇计算投影误差 `error * projectionScale / max(distance, 1e-6)`，超过 `errorThreshold`（默认 2 px）则下降到子簇，否则选中该簇；`assembleClusterCut(dag, ids, { colorForCluster? })` 可将切面合并成单个 `GeometryData` 供测试 / 导出 / 调试着色
- 渲染集成：`ClusterMesh extends Mesh` 从完整 DAG 数组构造一份 `Geometry`（`device: null` 兼容 WebGL 资源占位），维护 `errorThreshold`、`selectedClusters`、`currentCut`，支持 `setClusterIds` / `updateCut` / `updateForCamera`；WebGPU `ScenePass` / `ShadowPass` 与 `WebGLRenderer`（主 Pass 与阴影 Pass）遍历切面并对每个簇在 `indexOffset` 处发起索引绘制，空切面跳过；阴影使用当前相机切面
- 演示与资产：`scripts/build-wglmesh.mjs`（`npm run build:wglmesh`）离线生成 (2,3) 环面纽结（8640 三角形 / 4320 顶点）为 `demo/32-cluster-dag/knot.wglmesh`（1,173,973 字节，8 层、266 簇，叶簇共 8640 三角形，根簇 64 三角形、误差 15.63）；demo 32 运行时可调误差阈值（0.5–256 px，默认 16 px）并实时显示当前切面簇数 / 三角形 / 层级分布 / FPS，默认 16 px 下约 106 簇 / 6820 三角形，阈值 0.5 px 选中全部 135 个叶簇（8640 三角形），64 px 粗化到 36–37 簇 / 约 3300 三角形，滚轮缩远到距离 80 时 24 簇 / 2682 三角形，WebGPU 与 WebGL 2 结果一致
- 限制：层级为树结构（每簇单父，非共享子簇的任意 DAG），叶簇按 Morton 顺序切块而非图分区或网格优化簇；简化仅用几何位置 QEM，颜色 / UV 随折叠端点插值 / 复制，不参与误差度量，细长或非流形输入可能出现局部退化；误差按折叠路径累加偏保守（根误差偏大），屏幕误差仅按透视像素尺度计算（未做正交 / 正交 zoom 的投影缩放封装）；切面在 CPU 逐帧选择且逐簇发起绘制调用（无 GPU 剔除 / 间接绘制 / 虚拟几何 / 软件光栅微三角形）；`.wglmesh` 仅支持内置 11 floats 顶点布局，无压缩、无增量流式加载与材质 / 纹理引用

### 33. 基于 Cluster DAG 的 nanite 风格多示例（里程碑 33）

```ts
import {
  InstancedMesh, Geometry, LambertMaterial,
  assembleClusterCut, decodeWglMesh,
} from 'wgsl-engine';

// demo 33：离线 DAG 每层合并成一份 LOD 几何，每档一个 InstancedMesh 批量绘制全部实例
const dag = decodeWglMesh(bytes);
const tiers = [];
for (let level = 0; level < dag.levels; level++) {
  const nodes = dag.clusters.filter((c) => c.level === level);
  const assembled = assembleClusterCut(dag, nodes.map((c) => c.id));
  const geometry = new Geometry(device, { vertices: assembled.vertices, indices: assembled.indices });
  const mesh = new InstancedMesh(device, geometry, new LambertMaterial({ color: 0xffffff }), 384, {
    gpuCulling: true,
  });
  scene.add(mesh);
  const maxError = Math.max(...nodes.map((c) => c.error));
  tiers.push({ level, mesh, maxError });
}
// 每帧按与 ClusterMesh 相同的投影误差公式逐实例选档并写入实例缓冲：
// projected = maxError * instanceScale * (0.5 * viewportHeight * projection[5]) / distance
```

- 资产生成：`scripts/build-wglmesh.mjs`（`npm run build:wglmesh`）除环面纽结（8640 三角形 / 8 层 266 簇 / 1,173,973 字节，demo 32/34/35 复用）外，新增程序化封闭凹凸球体 `orb.wglmesh`（8736 三角形 / 4370 顶点 / 8 层 271 簇 / 1,233,372 字节，demo 33/34）与圆环 `ring.wglmesh`（8064 三角形 / 4032 顶点 / 7 层 246 簇 / 1,270,661 字节，demo 34），三者均为单极顶点 + 环绕接缝的封闭网格以便 QEM 简化保持水密；各层统计：球体 L0–L7 三角形数 8736 / 4768 / 3194 / 2270 / 1556 / 756 / 438 / 64，环 8064 源三角形，纽结 L0–L7 8640 / 4410 / 3162 / 2188 / 1372 / 870 / 308 / 64
- demo 33（实例场与分档 LOD）：`orb.wglmesh` 的 8 层各经 `assembleClusterCut` 合并为一个 `Geometry` 并建立 `InstancedMesh`（容量 384，`gpuCulling: true`），共 256 个实例按黄金角螺旋排布在半径约 52 的地面上；每帧按 `error * scale * (0.5 × 画布高度 × projection[5]) / distance ≤ 阈值` 选择最粗可用档位（默认 14 px，0 档叶簇常驻），把实例写入对应档位缓冲并用 `setCount` 设置活跃数；WebGPU 用 compute + 间接绘制、WebGL 2 用 CPU 压缩逐实例剔除（`readInstanceCullingStats` 回读可见 / 剔除数），状态栏与 `dataset` 显示 `assetBytes / meshTriangles / meshVertices / levels / totalClusters / tierClusters / instances / activeTiers / tierCounts / selectedTriangles / fullTriangles / cullMode / visibleInstances / culledInstances / threshold / cameraDistance / fps / frameMs / webgpu`
- demo 34（地形组合场景）：97×97 程序化 fBm / ridged 高度图（210×210 世界尺寸、高 24）驱动 4×4 分块 × 3 级 LOD `Terrain` + 顶点色雪顶 / 草地 / 岩石 + 线性距离雾（55–240）+ 2048 方向光阴影，场景中摆放 6 个 `ClusterMesh` 遗物（2 个球体、2 个圆环、2 个纽结，来自三份 `.wglmesh`，源合计 50,880 三角形）；每帧 `updateForCamera(camera, canvas.height, frustum)` 按对象距离独立选切面并逐簇绘制 / 投射阴影，状态栏与 `dataset` 显示 `assetBytes / artifacts / visibleArtifacts / assetTypes / sourceTriangles / selectedTriangles / selectedClusters / cutLevels / maxLevel / threshold / fogEnabled / shadowEnabled / terrainChunks / terrainTriangles / terrainLodCounts / cameraDistance / fps / frameMs / webgpu`
- demo 35（切面可视化）：加载 `knot.wglmesh` 并克隆顶点数组，按簇层级调色板（L0–L7 红 / 橙 / 黄 / 绿 / 青 / 蓝 / 紫 / 粉，并按簇 id 微调明度）写入顶点色后构造第二个共享同一 DAG 结构的 `ClusterMesh`；两个网格各自计算同一自动切面（阈值 0.5–256 px，默认 16 px），通过 `#color-mode` 在“按层级着色”（调试网格）与“光照着色”（原始网格）间切换，`#level-select` 可选“自动（相机阈值）”或强制指定层级 `L0…L7`（`setClusterIds` 选中该层全部簇并禁用阈值滑杆）；`#legend` 显示各层簇数 / 三角形数，状态栏与 `dataset` 显示 `assetBytes / levels / totalClusters / sourceTriangles / sourceVertices / threshold / forcedLevel / colorMode / selectedClusters / selectedTriangles / cutLevels / maxLevel / debugClusters / debugTriangles / cameraDistance / fps / frameMs / webgpu`
- 引擎修复：`InstancedMesh.computeBoundingSphere()` 改为把本地几何包围球中心经每个实例世界矩阵变换后再求世界包围球，并按最大轴缩放本地半径（修正非原点几何如合并切面被错误剔除的问题），`tests/scene-graph.test.ts` 新增偏移本地中心用例
- 限制：示例仍为 CPU 预生成切面 / 档位——实例场把每层合并成一份静态 LOD 几何（实例间不共享逐簇裁剪，仅 8 个档位且阴影 Pass 不剔除），地形组合场景对每个 `ClusterMesh` 逐帧 CPU 选面并逐簇绘制，切面检查器的调试网格复制了一份顶点数组并改写颜色（不修改原 DAG）；三者均未实现虚拟几何微三角形软件光栅

### 34. GPU 驱动 Cluster 切面与逐簇间接绘制（里程碑 34）

```ts
import { ClusterMesh, LambertMaterial, decodeWglMesh } from 'wgsl-engine';

const dag = decodeWglMesh(bytes);
const mesh = new ClusterMesh(device, dag, new LambertMaterial({ color: 0xffffff }), {
  errorThreshold: 16,
  gpuDriven: true, // WebGPU：Compute 选面 + 逐簇 drawIndexedIndirect；WebGL 2 忽略该标记并回退 CPU 切面
});
scene.add(mesh);

// 渲染一帧后（WebGPU）异步回读本帧 GPU 切面统计；未参与 GPU 切面或 WebGL 2 返回 null
const stats = await renderer.readClusterCullingStats(mesh);
// stats: { totalClusters, visibleClusters, visibleTriangles, levelCounts: number[] }
```

- GPU 数据布局（`src/core/cluster/clusterCulling.ts`）：`packClusterRecords(dag)` 把每个簇打成 16 个 u32（64 字节）记录——`bounds`（本地包围球球心 xyz + 半径）、`metrics`（屏幕误差在 x）、`data`（`indexOffset`、`indexCount`、父簇 id 或 `0xffffffff`、`children.length > 0 ? 1 : 0`）、`header`（层级在 x）；`CLUSTER_DRAW_ARGS_BYTES = 20`（`indexCount / instanceCount / firstIndex / baseVertex / firstInstance`，与 `drawIndexedIndirect` 布局一致）；`CLUSTER_CUT_STATS_WORDS = 18`（2 个总量原子计数器 + 最多 16 层计数），`decodeClusterCullingStats(words, totalClusters, levels)` 解码并把 `visibleClusters` 钳制到总簇数
- 切面着色器（`src/core/shader/clusterCutShader.ts`）：uniform 块 52 floats / 208 字节（6 个视锥平面、`worldMatrix`、本地相机位置 + `projectionScale = 0.5 × 视口高度 × projection[5]`、阈值 + 世界缩放、簇数 + `useFrustum`）；每个 invocation 读取自身记录后做与本库 CPU 切面同源的判定：先测自身包围球与视锥（球心经 `worldMatrix` 变换、半径乘最大轴缩放），再沿父链最多上溯 64 层确认所有祖先都在视锥内且都因投影误差超过阈值而下降（`error * projectionScale / max(distance, 1e-6) > threshold`）——任一层被视锥剔除或未下降则当前簇不可见；选中时把间接绘制参数写入 `drawArgs` 并 `atomicAdd` 累计可见簇数 / 三角形数与对应层级计数，未选中则清零全部参数；工作组分发按 `min(needed, 65535)` 与 `ceil(needed / 65535)` 两维展开以突破单维 65535 组上限
- 渲染集成：`ClusterMesh` 新增 `gpuDriven` 选项 / 公开字段（可运行时切换）；`ScenePass` 与 `ShadowPass` 在 `clusterIndirectBuffer` 存在时按每簇 20 字节偏移循环 `drawIndexedIndirect`，否则沿用 CPU 逐簇 `drawIndexed`；`Renderer.encodeClusterCuts` 每帧在阴影 / 场景 Pass 之前单独提交 Compute（关闭 `frustumCulling` 时仍运行但 `useFrustum = 0` 跳过视锥判定），首帧起始时间戳与实例剔除去重；`getWebGPUBuffers` 仅在网格属于本帧 GPU 切面集合时返回间接缓冲（CPU `currentCut` / `selectedClusters` 在 GPU 模式下保持为空）；`Renderer.destroy()` 释放 4 个自有簇缓冲（uniform / 记录 / 间接参数 / 统计）及管线引用
- 统计回读：`Renderer.readClusterCullingStats(mesh)` 校验网格资源存在且 `lastFrame === frameId`，用临时 `MAP_READ` 暂存缓冲复制 72 字节统计后 `mapAsync` 并解码；`WebGLRenderer.readClusterCullingStats` 恒返回 `null`（WebGL 2 无 Compute，始终使用 CPU 切面，可读 `mesh.currentCut`）；GPU 切面开启 `errorThreshold` 非有限或负数抛英文 `RangeError`，簇记录超出 `maxStorageBufferBindingSize` 时抛带所需字节数与设备上限的错误
- 演示 36（`demo/36-gpu-cluster-cut/`）：加载 `knot.wglmesh`（266 簇 / 8 层 / 8640 源三角形 / 1,173,973 字节），带阴影方向光、补光与地面；`#threshold-range`（0.5–128 px，默认 16 px）实时调整阈值，`#mode-select` 在“GPU Compute（逐簇间接绘制）”与“CPU 切面（对照）”间切换（WebGPU 与 CPU 逐簇绘制结果逐项一致：16 px 时 102 簇 / 6580 三角形 / `L0:69 L1:33` / 最高 L1，64 px 时 35 簇 / 3236 三角形 / `L1:7 L2:26 L3:2` / 最高 L3，4 px 时全部 135 个叶簇 / 8640 三角形），`#auto-orbit`、`#backend-select`（或 `?backend=webgl`）；WebGL 2 下模式下拉禁用并固定 CPU 切面；状态栏与 `dataset` 显示后端、`assetBytes / levels / totalClusters / sourceTriangles / sourceVertices / threshold / mode / activeMode / gpuDriven / selectedClusters / selectedTriangles / cutLevels / maxLevel / statsReadbacks / cameraDistance / fps / frameMs / webgpu`
- 限制：GPU 驱动切面仅适用于 WebGPU 上的 `ClusterMesh`（WebGL 2 与其余网格仍走 CPU / 普通绘制）；每个可见簇仍发起一次 `drawIndexedIndirect`（无 multi-draw / 间接压缩 / GPU 端剔除列表回写），阴影 Pass 复用相机切面而非按光源视锥独立选面，尚未实现 HZB / 遮挡剔除；GPU 切面跳过相机视锥外簇，因此 CPU `currentCut` 在 GPU 模式下为空，调试 / 导出请切回 `gpuDriven = false` 或使用 `readClusterCullingStats`；统计回读每次创建临时暂存缓冲（未做异步环形缓冲复用）；仅透视投影尺度，未覆盖正交相机缩放换算

### 35. 参照 threejs-nanites 的 GPU 驱动 Nanite 渲染（里程碑 35）

```ts
import { LambertMaterial, NaniteRenderer, Renderer, decodeNaniteModel } from 'wgsl-engine';

const dag = decodeNaniteModel(bytes); // tree.wgnm：树皮 DAG + 叶片卡片 DAG
const nanite = new NaniteRenderer(device, {
  types: [{ dag, name: 'tree', barkLayer: 0, leafLayer: 0, color: [1, 1, 1] }],
  instances: trees.map((t) => ({ x: t.x, y: 0, z: t.z, scale: t.scale, yaw: t.yaw })),
  textures: { bark: barkTexture, leaf: leafTexture }, // 2d-array，叶片 alpha 为覆盖率
  errorThreshold: 2,
  shadow: { enabled: true },
});
webgpuRenderer.setNanite(nanite); // 组件接入：每帧自动 compute 剔除 + 主通道 / 阴影通道间接绘制

// 异步回读主视图统计（并发调用时返回上一次结果）
const stats = await nanite.readStats();
// { barkClusters, leafClusters, barkTris, leafTris, instances, items, occluded, occludedImpostors }

// 释放：先解绑再销毁自有缓冲（纹理归调用方）
webgpuRenderer.setNanite(null);
nanite.destroy();
```

- 新子系统 `src/core/nanite/`：阶段 1 的离线管线（`types / math / simplify / build / coverage / leaves / alpha / cut / model`，`.wgnm` v1 模型与 `dagCut`）与阶段 2 的 GPU 管线（`gpu/constants / pack / chunks / shaders / NaniteRenderer`），完全独立于既有 `.wglmesh` v1 与 `ClusterMesh`；`src/index.ts` 导出打包函数（`packNaniteData` / `packTypeUniforms`）、实例分块（`NaniteInstanceChunks`）、常量、`NaniteRenderer` 及所有类型
- 合并打包（`gpu/pack.ts`）：多类型 DAG 合并为 `vtx`（8 float `[x y z u nx ny nz v]`）/ `idx` / 簇记录（每簇 20 float：lod / parentLod / cull 包围球 4 个 vec4 + 误差 / 元数据）/ 实例（8 float `a = (x, y, z, scale)`、`b = (cos yaw, sin yaw, type, user)`），各类型簇按父误差降序重排以便实例 Pass 二分前缀；`packTypeUniforms` 生成每类型 12 float 表；非法输入（无类型 / 超过 64 类型 / 记录数量不匹配 / 类型索引越界）抛英文错误
- CPU 实例分块与 GPU 剔除（`gpu/chunks.ts` / `gpu/shaders.ts`）：`NaniteInstanceChunks` 把连续实例切成 ≤2048 一组的块并记录包围球包围盒（最多 1024 块，超限按 1.5× 放大块范围重试），每帧按视锥 / 最大距离筛选可见块打包进视图 uniform；`cs_reset` → `cs_instances`（逐实例视锥 / 距离 / 投影高度测试 + 在父误差降序前缀上 20 步二分对象阈值，写出 `vec2<u32>` 工作项并原子计数）→ `cs_clampDispatch`（写 `dispatchWorkgroupsIndirect` 参数）→ `cs_clusters`（逐工作项遍历簇做视锥 / 投影误差测试，把可见簇追加到树皮 / 叶片两个间接绘制列表）→ `cs_clampDraw`（列表计数钳制到 `1 << 20`）
- 渲染与阴影：渲染管线从只读存储缓冲顶点拉取，主片元着色读取帧 uniform（方向光 + 阴影 PCF），叶片按 `2d-array` 纹理 alpha `< 0.5` 丢弃；阴影视图复用同一流程（阈值 ×5）并用无片元目标的深度专用管线写入方向光阴影图；主视图与阴影视图各自维护 uniform / 分发 / 工作项 / 绘制列表 / 计数器与组 1 数据绑定（9 绑定，列表按视图不同）
- 宿主集成：`Renderer.setNanite(nanite | null)` 绑定 / 解绑；`render()` 在阴影与主 Pass 之前提交 `NaniteRenderer.prepareFrame` Compute，主颜色 Pass 经 `ScenePass.afterDraw` 调用 `encodeMain`，方向光阴影 Pass 调用 `encodeShadow`；`readStats()` 经复用的 `MAP_READ` 暂存缓冲异步回读 16 个计数器（并发调用返回上次结果）
- 离线资产与 Demo 37（`demo/37-gpu-nanite/`）：`scripts/build-nanite-model.mjs`（`npm run build:nanite`）经 Vite `ssrLoadModule` 运行 TypeScript 构建器 `scripts/naniteModelBuilder.ts`，程序化生成树皮 DAG + 叶片卡片 DAG 的 `tree.wgnm`（107,884 字节，141 簇 / 3,278 源三角形 / 5 层）；demo 37 在 90×90 草地上按确定性种子（mulberry32）种植 61 棵树（7×7 抖动网格 + 14 棵幼树，缩放 0.45–1.67、随机朝向与色彩），64×64 树皮 / 叶片 `rgba8unorm` 2d-array 贴图，环境光 + 2048 阴影方向光（extent 30、softness 1.25）+ 补光，自动环绕与轨道控制；`#threshold-range`（0.5–24 px，默认 2 px）实时调整阈值，`#mode-select` 在“GPU 驱动”与“CPU 切面（`dagCut` + 实例化网格，仅树皮）”间切换（WebGPU），`#backend-select` / `?backend=webgl` 切换后端；状态栏与 `dataset` 显示后端、`assetBytes / levels / sourceClusters / sourceTriangles / totalClusters / types / instances / chunks / threshold / tau / mode / activeMode / selectedClusters / selectedBarkClusters / selectedLeafClusters / selectedTriangles / selectedBarkTris / selectedLeafTris / items / contributingInstances / statsReadbacks / cameraDistance / fps / frameMs / webgpu / ready`
- 验证数值：WebGPU 默认 2 px 约 1961 簇 / 46,614 三角形 / 67 工作项，8 px 约 1832 簇 / 26,224 三角形，0.5 px 约 2305 簇 / 142,294 三角形，零控制台警告、60 FPS；CPU 对照模式 0.5 px 为 36 簇 / 2746 三角形；WebGL 2 固定 CPU 切面（2 px 29 簇 / 488 三角形，8 px 364 三角形，0.5 px 36 簇 / 2746 三角形），阈值切换后画面持续正常、零控制台错误与警告
- 引擎修复：`WebGLRenderer` 的逐网格实例 VAO 缓存记录所属 `Geometry`（`InstanceBuffers.geometry`），`InstancedMesh.setGeometry()` 替换几何后按新的顶点 / 索引 GL 缓冲重绑 VAO，修复阈值切换重建切面后 `GL_INVALID_OPERATION: glDrawElementsInstanced: Insufficient buffer size` 与树木消失
- 限制：叶片仅支持单一 alpha 裁切阈值（无覆盖保持 mip / 覆盖 alpha / 抖动 A2C）；无 HZB 两阶段遮挡、软件光栅可见性缓冲、冒名顶替图集与 `NaniteLook` 外观钩子（`occluded / occludedImpostors` 统计暂为 0 占位）；阴影仅方向光；无正交投影尺度换算；WebGL 2 回退仅渲染树皮 CPU 切面（无叶片卡片，库内 WebGL 材质暂无 alpha 裁切）；模型仍为未压缩 `.wgnm` v1，无流式加载

### 36. 树组件模板与组件素材库（里程碑 36）

```ts
import {
  ComponentLibrary, treeComponent, buildNaniteScene,
  createComponentTextureArrays, NaniteRenderer,
} from 'wgsl-engine';

const library = new ComponentLibrary({ maxCacheEntries: 32, textureSize: 64 });
library.register(treeComponent);

// 同一模板 + 参数变体 → 多个实例共享一份 GPU 数据
const scene = library.buildNaniteScene([
  { id: 'tree-1', templateId: 'tree', position: [0, 0, 0], rotationY: 0, scale: 1,
    params: { seed: 20260618, height: 4.4 } },
  { id: 'tree-2', templateId: 'tree', position: [6, 0, -3], rotationY: 1.2, scale: 0.8,
    params: { seed: 20260618, height: 4.4 } },
  { id: 'tree-3', templateId: 'tree', position: [-5, 0, 4], rotationY: 2.4, scale: 1.1,
    params: { seed: 7, height: 5.2, barkColor: '#7a5a3a' } },
], {
  textureSize: 64,
  errorThreshold: 2,
  shadow: { enabled: true },
  device,                      // 可选：自动创建 2d-array GPU 纹理
  // textures: { bark, leaf }, // 或复用外部纹理（校验层数）
});

const nanite = new NaniteRenderer(device, scene.rendererOptions!);
webgpuRenderer.setNanite(nanite);
// scene: { types, instances, variants, stats, rendererOptions? }
```

- 新增 `src/components/`：`types.ts`（`ParamSpec` 联合类型、`ComponentTemplate` / `ComponentInstance` / `ComponentBuildResult` / `ComponentLibraryStats` / `ComponentScene` 等）、`params.ts`（`normalizeParamValue` / `resolveParamValues` / `hashParamValues` / `paramsHash` / `sanitizeParamOverrides` / `colorHexToRgb` / `validateComponentTextureSize`）、`library.ts`（`ComponentLibrary`、`createComponentTextureArrays`、`buildNaniteScene`）、`tree/`（`params.ts` `TreeParams` / `TREE_DEFAULT_PARAMS` / `TREE_PARAM_SPECS` / `TREE_GEOMETRY_PARAM_SPECS` / `TREE_APPEARANCE_KEYS`；`geometry.ts` 程序化树干 / 主枝 / 细枝 / 叶片卡片；`textures.ts` 树皮 / 叶片纹理与覆盖率掩码；`template.ts` `buildTreeComponent` / `buildTreeModel` / `treeComponent` / `resolveTreeParams` / `clearTreeGeometryCache`），`index.ts` 汇总并从 `src/index.ts` 导出
- `ComponentLibrary`：`register`（校验 id / 版本 / 参数 Schema 与默认值，拒绝重复注册）/ `get` / `list` / `createInstance(templateId, placement)` / `build(templateId, params, options?)`；变体缓存键 `${id}@${version}#${hash}@${textureSize}`，LRU 上限可配置，统计 `{ templates, variants, builds, cacheHits, evictions }`；树模板内部几何 LRU 缓存按非颜色几何参数 + 纹理尺寸分键，仅修改 `barkColor` / `leafColor` 时不重建 DAG，只重新染色纹理层并保持叶片覆盖率 alpha 不变
- `buildNaniteScene(instances, options)`：预处理先按 `templateId + 规范化完整参数` 分组，组数超过 64（`NANITE_MAX_TYPES`）在构建任何变体前抛英文 `RangeError`；每个变体生成一个 `NaniteTypeSource`（`barkLayer = leafLayer = 变体序号`、`color: [1, 1, 1]`、`height` 取模板结果），实例按输入顺序打包为 `NaniteInstanceSource`（`user: 0`）；传入 `device` 时经 `createComponentTextureArrays` 创建 2d-array 纹理，传入 `textures` 时校验层数与变体数一致；返回 `{ types, instances, variants, libraryStats, rendererOptions? }`，纹理与变体齐全时给出可直接传入 `NaniteRenderer` 的 `rendererOptions`
- 同源迁移：`scripts/naniteModelBuilder.ts` 仅重导出 `leafTexturePixels` / `treeLeafMask` / `buildTreeModel`，`npm run build:nanite` 仍生成 107,884 字节 `tree.wgnm`（141 簇 / 3,278 源三角形 / 5 层），解码后的数组与旧资产逐项一致；Demo 37 改为从 `src/index` 导入共享纹理函数，行为不变
- Demo 38（`demo/38-tree-components/`）：深色三栏布局，左侧 16:9 画布 + 图例 + 阈值滑杆（`#threshold-range`，0.5–24 px，默认 2 px）+ 模式 / 自动环绕 / 后端控件；右侧参数面板由 `TREE_PARAM_SPECS` 自动生成（`#param-<key>` / `#value-<key>`，覆盖 `seed` / `height` / `trunkRadius` / `trunkSway` / `branchCount` / `branchLength` / `branchUp` / `twigCount` / `twigLength` / `leafDensity` / `fillerLeaves` / `leafSize` / `crownRadius` / `crownHeight` / `barkColor` / `leafColor`，140 ms 防抖）、场景模式 `#scene-mode`（`single` 1 实例 / `grove` 48 实例抖动 7×7 网格中心留空 / `forest` 120 实例 11×11 网格且由基准参数确定性派生 4 变体各 30 实例）、重置与随机种子按钮、变体缓存信息与状态栏；WebGPU 下 `#mode-select` 可在 GPU 驱动与 CPU 切面对照（每变体 `dagCut` + `InstancedMesh`，仅树皮，实例色乘树皮基础色）间切换，WebGL 2 固定 CPU 路径且模式下拉禁用；状态栏与 `dataset` 显示后端、场景模式、变体 / 类型 / 实例数、`builds / cacheHits / evictions / cacheVariants / buildMs / revision / seed / height / branchCount / variantKeys / sourceClusters / sourceTriangles / levels / threshold / tau / selected* / items / contributingInstances / statsReadbacks / cameraDistance / fps / frameMs / webgpu / ready`
- 验证数值：WebGPU 默认林地 48 实例 / 1 变体（`tree@1#7246091d@64`），源 144 簇 / 3,278 三角形 / 5 层，2 px 选中约 1562 簇（树皮 1370 + 叶片 193）/ 43,278 三角形（20,120 + 23,158），items 54、贡献实例 48；高度改 6.2 新变体约 337 ms，树皮改 `#d06030` 命中几何缓存约 3.7 ms 且源三角形不变；阈值 8 px 选中 1507 簇 / 23,468 三角形 / items 48；CPU 切面对照 31 簇 / 420 三角形（仅树皮，前视验证棕色树干）；单棵模式命中缓存（`cacheHits` +1，38 簇 / 850 三角形，相机距离 12.36）；森林 120 实例 / 4 变体（基准变体复用），源 608–614 簇 / 13,086 三角形，选中 3666 簇（3546 + 120）/ 55,934 三角形，items / 贡献实例 120，构建约 982 ms，相机距离 47.73；WebGL 2 林地 29 簇 / 486 三角形、森林 4 变体 122 簇 / 1,908 三角形、单棵 4 构建 / 2 命中，零控制台错误与警告；回归 Demo 37（WebGPU 61 实例 / 1971 簇 / 48,082 三角形 / 203 叶片簇；WebGL 29 簇 / 488 三角形）与全量 demo 01–38 双后端 76 次页面加载全部通过
- 限制（M36 阶段；M37 已补齐每实例 tint、场景文档 v2、地形贴合散布与实例轻量更新，见下文第 37 节）：组件变体缓存仅在内存中（无磁盘 / IndexedDB 持久化与离线预烘焙，M39）；内置模板仅树一种；WebGL 2 回退仅绘制 CPU 树皮切面（无叶片）

### 37. 动态场景与场景文档 v2（里程碑 37）

```ts
import {
  ComponentLibrary, treeComponent,
  packNaniteInstances, scatterComponentInstances, snapInstanceToTerrain,
  serializeScene, buildRuntimeScene, SCENE_DOCUMENT_VERSION,
} from 'wgsl-engine';

// 1) 逐实例 tint 与轻量实例更新（复用 DAG / 纹理 / 管线）
const renderer = new NaniteRenderer(device, componentScene.rendererOptions!);
const repacked = packNaniteInstances(scene.types, nextInstances); // 每实例 12 float
renderer.setInstances(nextInstances); // 只重建实例缓冲 / 分块 / 绑定组

// 2) 地形贴合 + 确定性散布（mulberry32、minSpacing 拒绝采样）
const scattered = scatterComponentInstances(library, {
  templateId: 'tree', count: 12, radius: 27, innerRadius: 5, seed: 7,
  minSpacing: 2.6, terrain, tintJitter: 0.16, params, idPrefix: 'scatter',
});
const snapped = scattered.map((instance) => snapInstanceToTerrain(instance, terrain));

// 3) 场景文档 v2（version 2，保留 v1 读取路径）
const doc = serializeScene(scene, { camera, components: instances }); // components → type:'component' 节点
const runtime = buildRuntimeScene(doc, library, device, { textureSize: 64, shadow: { enabled: true } });
// runtime: { deserialized, scene, components, componentScene, nanite, textures, warnings, destroy() }
```

- 实例布局与着色：`NANITE_INSTANCE_FLOATS = 12`（`a = (x, y, z, scale)`、`b = (cos yaw, sin yaw, type, user)`、`c = (tint r, g, b, 0)`）；新增 `packNaniteInstances(types, instances)` 只重打包实例表（校验类型索引、tint 三个有限数，缺省 `[1, 1, 1]`，返回 `{ data, instanceCount, maxHeight }`）；`packNaniteData` 与构造函数保持兼容；WGSL 顶点拉取将 `tint` 传至片元，树皮 / 叶片反照率计算 `tex.rgb * rp.colors[ty].rgb * in.tint`，阴影深度通道不变
- `NaniteRenderer.setInstances(instances)`：复用已上传的 DAG / 纹理 / 管线，只重建实例缓冲、CPU 分块（`NaniteInstanceChunks`）与实例绑定组，更新 `info.instanceCount / chunks / maxHeight` 并销毁旧实例缓冲；`ComponentInstance` 新增可选 `templateVersion`，`ComponentLibrary.createInstance` 自动记录当前模板版本并传入 `buildNaniteScene`；`ComponentLibrary.buildNaniteScene` 将 `instance.tint` 传入 `NaniteInstanceSource`
- 场景文档 v2：`SCENE_DOCUMENT_VERSION = 2`，`deserializeScene` 接受版本 1 与 2（其他版本报英文错误并列出允许范围）；新增 `ComponentNodeDocument`（`type:'component'`、`id`、`templateId`、`templateVersion`、`name`、`position`、`rotationY`、`scale`、`tint`、`params`、`tags`）与 `componentInstanceToDocument` / `componentInstanceFromDocument`；`serializeScene(scene, { components })` 写入 `components`（默认空数组），`deserializeScene` 返回 `components: ComponentInstance[]`；v1 缺少 `components` 时为空数组；`nodes` 及组子节点中的 `component` 节点会被顺序收集；严格校验组件 id / 模板 id / 位置 / 缩放 / 版本 / tint / 参数 / 标签等字段（英文错误）
- `src/components/scatter.ts`：`sampleTerrainHeight(source, x, z)`（支持 `Terrain` 对象或 `(x, z) => y` 回调，校验有限高度）、`snapPositionToTerrain(position, terrain, yOffset?)`、`snapInstanceToTerrain(instance, terrain, yOffset?)`；`scatterPlacements(options)` 基于 mulberry32 确定性随机、圆环 `sqrt(inner² + (outer² − inner²) * u)` 采样与 `minSpacing` 拒绝采样（默认 64 次尝试），支持缩放 / 朝向范围、固定 `tint` 或乘法 `tintJitter`、地形贴合与 `yOffset`、`variant = i % variantCount`，全部选项做英文校验；`scatterComponentInstances<P>(library, options)` 校验模板、按 `paramsVariants` 轮转并合并 `params` 覆盖、生成 id / 名称 / 标签 / tint 后调用 `createInstance`
- `src/components/runtime.ts`：`buildRuntimeScene(document, library, device, options?)` 反序列化文档，逐组件检查 `templateVersion` 与已注册模板版本并在不一致时记录英文警告（按当前模板重建），通过 `applyTo` 构建全新 `Scene`，调用 `library.buildNaniteScene(components, { textureSize?, errorThreshold?, maxDistance?, shadow?, label?, device? })`，传入设备与 `rendererOptions` 时创建 `NaniteRenderer`；返回 `{ deserialized, scene, components, componentScene, nanite, textures, warnings, destroy() }`，`destroy()` 幂等并回收纹理 / 场景，构造失败时回收已创建资源
- Demo 38 升级（`demo/38-tree-components/`）：地面改为 33×33 网格、100×100 的起伏 `Terrain`（heightScale 3.0、2×2 分块、2 级 LOD、lodDistances [42]、skirt 0.35、Lambert、`colorAt: null` 保证 JSON 可序列化），所有实例按地形高度贴地（状态栏 `terrainAttached / terrainSnapped / terrainHeight`）；新增自定义 / 加载模式、实例选择下拉 `#instance-select`、添加树 `#add-tree`（地形选点）、删除选中 `#delete-tree`、随机散布 12 棵 `#scatter-trees`（最小间距 2.6、半径 5–27、缩放 0.8–1.22、`tintJitter: 0.16`、id 前缀 `custom-scatter-N`）、保存 JSON `#save-json`（写入 `#scene-json` 并下载 `wgsl-component-scene.json`）与加载 JSON `#load-json` / `#scene-file`（文本或文件，`#scene-message` 显示结果 / 警告 / 错误）；同变体增删与散布走 `nanite.setInstances()` 轻量更新（`instanceUpdate: 'instances'`，`builds` 不变），变体集合变化才完整重建（`'full'`），加载走 `'load'`；切换预设或加载后旧资源按序释放（GPU 资源、CPU 网格、加载场景），WebGL 2 CPU 路径同步支持并固定 CPU 切面；新增状态 `dataset`：`instanceUpdate / terrainSnapped / terrainAttached / terrainHeight / selectedIndex / selectedInstanceId / selectedInstanceName / docVersion / saveCount / loadCount / loadWarningCount / loadWarnings / loadError`
- 实测参考数据（无头 Chrome 2026-12-18，共 179 项检查两后端全部通过）：WebGPU 初始林地 48 实例 / 1 变体、地形高度 2.164、2 px 约 1558 簇（1363 + 195）/ 43,448 三角形，阈值 8 px 约 1411 簇 / 20,364 三角形、切回 2 px 约 1564 簇 / 44,172 三角形；添加 49 / 删除 48 / 散布 60 / 同变体删除 59 均 `instances` 且 `builds` 不变；自定义模式高度改 5.5 对既有实例不重建，新加树触发 `full`（61 实例 / 2 变体 / 2 类型，构建 1 → 2），删除唯一新变体实例回到 1 变体 / 60 实例仍 `full` 且不新增构建，第二次散布用高度 5.5 生成第二变体（71 实例 / 2 变体，`full`，构建命中缓存）；保存 JSON v2 含 71 个 `type:'component'` 组件（全部 `templateVersion: 1`，带 tint 与参数覆盖）与地形节点（`colorAt: null`、高度 base64 长度 5808 等），加载恢复 71 实例 / 2 变体 / 地形高度 / 相机距离 32.15，版本不匹配记录 1 条英文警告并按当前模板重建，非法 `scale: 0` 与畸形 JSON 保留原场景并报错，随后有效加载清除错误，文件加载 10 实例正常，切回 grove / single / forest 恢复基础地形与 GPU 统计回读，CPU 切面对照正常；WebGL 2 同流程 48 → 49 → 48 → 60 → 61（2 变体 / 2 构建），仅树皮 CPU 切面（如 61 实例 2 变体 61 簇 / 940 三角形），保存 / 加载 / 版本警告 / 文件加载 8 实例 / 预设切换全部正常；两后端零控制台错误与警告。Demo 37 回归：WebGPU 61 实例 / 1 类型、2 px 1973 簇（1772 + 201）/ 48,156 三角形、8 px 1831 簇 / 26,164 三角形、CPU 29 簇 / 364 三角形；WebGL 61 实例 29 簇 / 488 三角形、8 px 29 簇 / 364 三角形；全量 demo 01–38 双后端 76 次页面加载全部通过且零控制台错误与警告
- 限制：组件变体缓存仍仅在内存（无磁盘 / IndexedDB 持久化与离线预烘焙，M39）；内置模板仅树一种；`NaniteRenderer.setInstances` 复用 DAG / 纹理 / 管线但重写整张实例缓冲与全部分块，不做局部实例增量上传；逐实例外观仅支持 RGB tint（无风动相位 / 每实例自定义属性槽）；场景文档 v2 的组件节点只保存模板版本 / 参数覆盖 / 变换 / tint / 标签，不内嵌生成的几何或 DAG；`buildRuntimeScene` 面向单场景同步组装，不包含流式 / Worker 资产加载；WebGL 2 仍仅渲染 CPU 树皮切面（无叶片卡片）

### 38. 专业场景编辑器 v1（里程碑 38）

```ts
import {
  ComponentLibrary, treeComponent, renderComponentThumbnail, ComponentEditor,
  buildRuntimeScene,
} from 'wgsl-engine';

// 1) 纯 CPU 缩略图（资产库卡片 / 变体面板；无 GPU / DOM 依赖）
const result = library.build('tree', { height: 4.4 }, { textureSize: 64 }); // 命中 LRU 变体缓存
const thumb = renderComponentThumbnail(result, { size: 96, error: 0, background: [14, 17, 24, 255] });
// thumb: { size, pixels }，RGBA 行从上到下；size 为 16..256 整数，error 为 >= 0 有限数

// 2) 组件编辑器控制器（无 DOM / GPU 依赖，组合 CommandHistory / TransformGizmo / Raycaster）
const editor = new ComponentEditor({
  scene, camera, library, device, terrain, instances: initialInstances,
  textureSize: 64,
  onChange: (reason) => { /* 'selection' | 'preview' | 'commit' | 'undo' | 'redo' | 'adopt' | 'mode' | 'helper' */ },
});
editor.selectOne('tree-1');
editor.toggleSelection('tree-2');                 // Ctrl 切换
editor.selectRange('tree-1', 'tree-5');           // Shift 区间
editor.placeInstance('tree', [4, 0, -3]);         // 默认贴地，单条 "Add 树" 撤销命令
editor.setSelectedParams({ height: 5.4 }, { live: true }); // 实时预览（不写历史）
editor.commitTransaction('Edit params');          // 提交合并为一条命令（仅存稀疏覆盖）
editor.setTransformMode('rotate');                // 'translate' | 'rotate' | 'scale'
editor.beginGizmoDrag(ndcX, ndcY); editor.updateGizmoDrag(nx, ny); editor.endGizmoDrag();
editor.beginTransaction();
editor.scatterAt({ templateId: 'tree', center: [x, z], count: 18, radius: 6, seed: 7, variantCount: 2 }, { live: true });
editor.commitTransaction('Brush scatter');        // 一次笔画一条撤销命令
editor.eraseAt([x, z], 2.5, { live: true });      // 半径擦除（可按 tags 过滤）
editor.undo(); editor.redo();
const doc = editor.serialize({ camera });         // 场景文档 v2，排除 gizmo / proxy / helper
const runtime = buildRuntimeScene(doc, library, device, { shadow: { enabled: true } }); // 播放预览
editor.adoptScene(runtime.scene, runtime.deserialized.terrains[0] ?? null, runtime.components);
```

- `src/components/thumbnail.ts`：`renderComponentThumbnail(result, options?)` 基于 `dagCut(result.dag, options.error ?? 0)` 取树皮 + 叶片三角形（默认最细切面），固定偏航 0.62 / 俯仰 0.16 正交投影并按包围盒适配居中（6% 边距）；逐三角形用面法线点积做 0.34..1.0 明暗，逐像素采样 `barkTexture` / `leafTexture`（叶片按纹理 alpha 混合并跳过 `a ≤ 0.01`），深度缓冲仅在 `srcA > 0.5` 时写入；输出确定性 `{ size, pixels }` RGBA（默认 96×96、背景全透明，可传 `background: [r,g,b,a]`）；`size` 非 16..256 整数或 `error` 非有限数 / 负数时抛英文错误；从 `src/components/index.ts` 与 `src/index.ts` 导出。
- `src/editor/ComponentEditor.ts`：无 DOM / GPU 依赖的组件场景控制器，组合 `CommandHistory`、`TransformGizmo`、`ComponentLibrary`、`Scene`、`Camera`、`Raycaster`：
  - 选择：`select` / `selectOne` / `toggleSelection` / `selectRange` / `selectAll` / `clearSelection`，`selectedIds` / `activeId` / `selectedCount`，选中集合同步 gizmo 代理对象与高亮 helper；
  - 拾取：`pickInstance(camera, ndcX, ndcY)` 按变体包围盒构造竖直圆柱近似射线命中；
  - 放置 / 变换：`placeInstance(templateId, position, { snap?, rotationY?, scale?, tint?, params?, select?, id?, name?, label? })` 默认地形贴地并记录单条 `Add <模板名>` 命令；`setTransformMode` 与 `hoverGizmo` / `beginGizmoDrag` / `updateGizmoDrag` / `endGizmoDrag` 拖拽实时预览、结束提交一条多选变换命令；`setSelectedTransform({ position?, rotationY?, scale? }, { live?, label? })` 支持精确数值与多选整体增量；`snapSelectedToTerrain`；
  - 参数与外观：`getSelectedParams()` 返回规范化后的完整参数，`setSelectedParams(overrides, { live?, label?, replace? })` 实时预览 + 提交合并为一条命令并只保存相对模板默认值的稀疏覆盖（`sanitizeParamOverrides`）；`setSelectedTint`（`[r,g,b]` / `#rrggbb` / `null` 清除）、`setSelectedName`；
  - 批量与事务：`beginTransaction` / `previewInstances` / `addInstancesLive` / `commitTransaction` / `rollbackTransaction`，`transactionActive`；`scatterAt({ templateId, center, count, radius, innerRadius?, seed?, minSpacing?, scale?, yaw?, tint?, tintJitter?, variantCount?, paramsVariants?, snapToTerrain?, terrain?, ... }, { live? })` 确定性散布、一次调用一条批量命令（标签 `Scatter N <模板名>`）；`eraseAt(center, radius, { includeTags?, live?, label? })` 半径擦除（标签 `Erase N instance(s)`）；`duplicateSelected({ offset?, label? })` 命名 `${baseName} copy`、命令标签 `Duplicate N instance(s)`；`deleteSelected` / `deleteInstances` / `setInstances`；
  - 文档：`serialize({ camera? })` 输出场景文档 v2 并排除 gizmo / proxy / helper；`adoptScene(scene, terrain, instances)` 把辅助对象迁移到运行时场景、清空历史并同步代理；`variantKeyFor` / `buildInstance` 复用 `ComponentLibrary`；`destroy()` 回收辅助对象；
  - 变更回调 `onChange(reason)`：`'selection' | 'preview' | 'commit' | 'undo' | 'redo' | 'adopt' | 'mode' | 'helper'`。
- Demo 39（`demo/39-component-editor/`）：三栏专业编辑器（中文 UI；保留 `demo/30-scene-editor` 通用编辑器不动）：
  - 顶栏：移动 / 旋转 / 缩放 / 刷选工具，撤销 / 重做 / 删除 / 复制，保存 JSON（下载）/ 加载 JSON（文件）/ 重置 / 批量压力（600 棵），编辑 / 播放切换，后端选择（`#backend-select` 或 `?backend=webgl`）；
  - 左栏：资产库（搜索、分类、模板卡片含缩略图 / 版本 / 参数数，点击或在画布拖放放置，按住 Shift 自由放置不贴地）；场景树（地形 / 灯光 / 组件组，组折叠、显隐、锁定门控，组件行带模板名与变体徽标，Ctrl / Shift 多选）；变体缩略图缓存面板（按变体键缓存 PNG data URL，显示复用次数，点击选中该变体的实例）；
  - 中栏：轨道相机（右键平移）+ 视口性能 HUD（FPS / 帧耗时 / 实例 / 变体 / 类型 / 切面簇与三角形 / 更新路径 / 构建耗时 / 缓存命中）+ 选中实例高亮环 / 刷选预览环 / 拖放落点；左键刷选 / 擦除笔画（一次笔画一条撤销命令）、Escape 取消；
  - 右栏：检查器——位置 / 旋转 / 缩放、贴地、名称、染色；按 `ParamSpec` 自动生成的 16 项参数控件（滑杆 / 数字 / 颜色 / 种子 / 布尔 / 下拉，拖动即时预览、提交合并）；LOD 阈值与实例阴影开关；Nanite 统计（变体 / 类型 / 实例 / 树皮与叶片切面簇 / 三角形）；组件组锁定 / 隐藏时相应控件禁用；
  - 底栏：刷选参数条（散布 / 擦除、形状、密度、半径、最小间距、缩放范围、染色抖动、种子）；
  - 保存 / 加载 JSON v2（模板版本不匹配记录英文警告并显示横幅、按当前模板重建；非法 JSON / 非法文档报错并保留当前场景）；播放预览经 `buildRuntimeScene` 组装全新运行时（只读、禁用编辑，退出后恢复编辑场景）；加载与播放均释放旧 GPU / CPU 资源；
  - 渲染路径：编辑态变体集合不变时 `nanite.setInstances()` 走 `instances` 轻量更新，变体集合变化走 `full` 重建（命中变体缓存）；WebGPU 为 GPU 驱动切面，WebGL 2 固定 CPU 切面——每变体按误差 `max(0.002, threshold × 0.035)` 经 `dagCut` 合并树皮 + 叶片，顶点色烘焙树皮 / 叶片色、实例色只承载 tint、材质 `LambertMaterial({ cullMode: 'none' })` 双面受光，HUD 与统计同步树皮 / 叶片簇与三角形；
  - 状态 `dataset`（`#status`）：`backend / editMode / playMode / tool / transformMode / brushMode / brushShape / instances / variants / types / selectedCount / activeId / selectedIds / selectedTemplate / selectedVariantKey / selectedName / selectedParams / selectedVariants / selectedClusters / selectedTriangles / selectedBarkClusters / selectedLeafClusters / selectedBarkTris / selectedLeafTris / selectedEstimateError / cutClusters / cutTriangles / cutBarkClusters / cutLeafClusters / cutBarkTris / cutLeafTris / cutReady / items / contributingInstances / statsReadbacks / threshold / tau / mode / webgpu / shadow / updatePath / buildMs / revision / undoDepth / redoDepth / undoLabel / redoLabel / cacheVariants / builds / cacheHits / evictions / variantKeys / thumbnails / assetThumbReady / terrainSnapped / terrainAttached / terrainHeight / docVersion / saveCount / loadCount / loadWarningCount / loadWarnings / loadError / placedCount / dragDropCount / bulkCount / brushStrokes / brushErased / treeLocked / groupLocked / terrainVisible / lightsVisible / componentsVisible / playInstances / playNanite / playStatsReadbacks / playBuildMs / sceneMessage / dropTarget / fps / frameMs / ready`，`body.dataset` 含 `backend / editMode`。
- 实测参考数据（无头 Chrome 2026-12-18，共 12 张截图）：WebGPU 初始 48 实例 / 1 变体 / 1 类型，2 px 下 1507 簇（树皮 1289 + 叶片 218）/ 49,608 三角形，items 62、贡献实例 48、构建 4.7–4.8 ms、16 项参数行、1 张变体缩略图；资产点击放置 49 实例（贴地 y 2.59、撤销 `Add 树`、变体 `tree@1#0bee200d@64`），拖放贴合与 Shift 自由放置（deltaY 2.6、`dragDropCount` 2）；场景树 Ctrl / Shift 多选、组折叠 / 显隐 / 锁定门控（锁定后批量 / 复制 / 删除 / 名称 / 参数禁用、资产禁拖、锁定刷选提示“组件已锁定或隐藏，无法刷选。”）；检查器改名“主树 Beta”、X 8.5（Move）、旋转 45°（Rotate）、缩放 1.25（Scale）、染色 `#ffaa33`；参数 height 4.4 → 5.4 实时预览（变体键 `0bee200d` → `a5c65560`、变体 2、不写历史）→ 提交 `Edit params` → 撤销回 1 变体 / 4.4 → 重做回 5.4；复制 `主树 Beta copy` / 删除 / 撤销；gizmo 平移（y 2.59 → 1.53）、旋转（45° → 56.6°）、缩放（1.25 → 1.68）且相机不动；刷选单笔画 +63 棵（51 → 114）为单条撤销 / 重做，擦除 62 棵（`Brush erase 62 instances`）可撤销恢复 114，Escape 取消不产生历史；变体缩略图面板 5 张（0bee 71、a5c6 1、e3c2 14、51d0 14、16f5 14）均为 PNG data URL，点击选中对应变体实例；批量 600 棵后 714 实例 / 5 变体 / 5 类型，2 px 下 13,533 簇（树皮 12,223 + 叶片 1,310）/ 353,078 三角形（树皮 139,552 + 叶片 213,526），items 567、贡献实例 447、构建 5.0 ms、fps 60、cacheHits 178；阈值 2 → 4 px 切面 353,078 → 252,664 三角形；阴影切换重建 8.0 ms；保存 JSON v2（714 组件、1 地形节点、3 灯光、418,060 字节）、重置回 48 实例 / 1 变体 / 撤销深度 0、文本加载 714 / 5 变体、文件加载（`loadCount` 2）、模板版本警告（`grove-1` 模板 v99 → v1 重建并显示警告横幅）、非法 JSON 与非法文档保留 714 实例并报错、恢复加载 714 实例；播放预览经 `buildRuntimeScene` 组装 714 实例 / 5 变体（`playNanite = true`、构建 9.8–12.0 ms、GPU Compute 只读预览），退出恢复正常。WebGL 2 同流程全部通过：初始 CPU 切面 34 簇（树皮 29 + 叶片 5）/ 1020 三角形，批量 714 实例 / 5 变体下 179 簇（树皮 155 + 叶片 24）/ 4992 三角形，阈值 4 px 时 3082 三角形，播放预览 `playNanite = false`（CPU 切面 179 簇 / 4992 三角形，构建 9.2 ms），截图确认树皮与叶片均正常渲染；两后端零控制台错误与警告。
- 限制：缩略图仅在内存按变体键缓存（无磁盘 / IndexedDB 持久化与离线预烘焙，M39）；纯 CPU 光栅化（固定视角、无抗锯齿、无光照阴影，叶片 alpha 采用混合而非裁切）；`ComponentEditor` 仅管理组件实例（不编辑普通网格 / 灯光属性），拾取为竖直圆柱近似且基于 CPU 实例列表，刷选 / 擦除命中判定为 X/Z 平面半径；撤销历史仅覆盖编辑器内通过控制器提交的操作（检查器实时预览需调用方提交事务）；WebGL 2 固定 CPU 切面，叶片为实色顶点色卡片（无纹理与 alpha 裁切），每变体按同一误差合并切面；批量 600 棵时每次变体集合变化仍触发 `full` 重建；`NANITE_MAX_TYPES = 64` 限制同时活跃变体数

### 39. 资产管线与导入转换（里程碑 39）

```ts
import {
  parseObjMesh, convertGltfToMesh, createImportedComponentTemplate, buildImportedModel,
  rockComponent, bushComponent, grassComponent,
  bakeComponentAssets, serializeComponentAssetManifest, loadPrebakedTemplates,
  ComponentLibrary, NaniteModelStreamDecoder, readNaniteModelStream,
  gzipBytes, gunzipBytes,
} from 'wgsl-engine';

// 1) 导入 OBJ / glTF / GLB → ImportedMesh → 组件模板 / .wgnm
const mesh = parseObjMesh(objText);                       // 也接受 Uint8Array
const gltfMesh = convertGltfToMesh(gltfJsonOrGlbBytes, { buffers, resolveBuffer }); // MASK / BLEND 图元归入叶子
const template = createImportedComponentTemplate({ id: 'crystal', name: '水晶', source: mesh });
const model = buildImportedModel(mesh, { textureSize: 64, id: 'crystal' }); // 完整 DAG + 粗模 → encodeNaniteModel

// 2) 资产包烘焙（Node 侧：scripts/assetPipeline.ts / npm run build:assets；浏览器也可调用）
const { manifest, files, manifestFile } = await bakeComponentAssets(
  [
    { templateId: 'rock', params: { color: '#9a8f80' }, label: '岩石 冷灰' },
    { templateId: 'grass', params: { color: '#6fa33a' }, label: '草 常规' },
    { template: template, params: { color: '#7fd4ff' }, label: '水晶 蓝' },
  ],
  { textureSize: 64, compress: 'gzip' },
); // manifest: wgsl-component-assets v1；files: Map<path, Uint8Array>；manifestFile: asset-manifest.json

// 3) 浏览器加载预烘焙模板（readFile 返回存储字节，库内负责解压 / 哈希校验 / 解码）
const templates = await loadPrebakedTemplates(manifest, async (path) => fetchBytes(path));
const library = new ComponentLibrary();
for (const t of templates) library.register(t);
library.build('rock', { color: '#9a8f80' }, { textureSize: 64 }); // 按 hash + textureSize 命中预烘焙变体

// 4) 流式解码 .wgnm（粗模先回调，完整段后回调）
const decoder = new NaniteModelStreamDecoder({
  onHeader: (header) => { /* 元数据 / 区段长度 */ },
  onCoarse: (coarse) => { /* 粗模（根簇）即可先上传展示 */ },
  onFull: (full) => { /* 完整 DAG */ },
});
for await (const chunk of stream) decoder.push(chunk);
decoder.finish();                                          // 校验长度与尾随字节
// 或：await readNaniteModelStream(source, callbacks);

// 5) gzip 工具（浏览器 CompressionStream / DecompressionStream，零依赖）
const gz = await gzipBytes(raw); const back = await gunzipBytes(gz);
```

- `src/components/import/`：
  - `parseObjMesh(text | bytes, options?)`：支持 `v` / `vt` / `vn` / `f`（`v`、`v/vt`、`v//vn`、`v/vt/vn`、负索引）、多边形扇形三角化、`o` / `g` 命名；缺失法线按位置焊接平滑计算、缺失 UV 补 0；非法行 / 越界索引 / 无面等抛带行号英文错误（如 `[wgsl-engine] OBJ line 2: vertex index 2 is out of range (1 defined).`），返回 `ImportedMesh`（`positions` / `normals` / `uvs` / `indices`、树皮 / 叶片区段、`stats`、`name` / `meta`）。
  - `convertGltfToMesh(source, options?)`：接受 `.gltf` JSON 字符串 / 对象与 `.glb` 二进制；buffer 来源 `options.buffers` / data URI / GLB BIN / `resolveBuffer`；节点层级矩阵或 TRS 世界变换烘焙（非均匀缩放法线逆转置、负行列式翻转绕序）；`alphaMode` 为 `MASK` / `BLEND` 且四顶点的 TRIANGLES 图元转为叶片卡片，其余归入树皮；`baseColorFactor` 转为 sRGB 十六进制提示色；畸形输入抛英文错误。
  - `finalizeImportedMesh` / `normalizeNormals` / 类型 `ImportedMesh` / `ImportedMeshStats` / `ImportedMeshMeta`。
  - `createImportedComponentTemplate({ id, name?, category?, description?, version?, source, color?, leafColor? })`：返回 `ComponentTemplate<ImportedComponentParams>`（参数 `IMPORTED_COMPONENT_PARAM_SPECS`，默认 `IMPORTED_DEFAULT_COLOR = '#b3a891'`、`IMPORTED_DEFAULT_LEAF_COLOR = '#6fa33a'`），按 `textureSize` 缓存几何、改色只重染纹理；`buildImportedComponent` 输出 `ComponentBuildResult`；`buildImportedModel` 输出完整 DAG + 根簇粗模（供 `.wgnm` 编码）。
- 内置参数化模板（`src/components/procedural.ts` 提供 `componentRng`、3D 值噪声 / `fbm3`、向量与 `addTube` 管状网格、染色 / 颗粒 / 叶片卡片纹理基底）：
  - `rock.ts`：`RockParams` / `ROCK_DEFAULT_PARAMS` / `ROCK_PARAM_SPECS` / `resolveRockParams` / `buildRockComponent` / `rockComponent` / `clearRockGeometryCache`——二十面体细分 + 种子噪声位移 + 底面压平贴地 + 平滑法线 + 程序化岩石纹理，纯树皮 DAG。
  - `bush.ts`：`BushParams` / `BUSH_DEFAULT_PARAMS` / `BUSH_PARAM_SPECS` / `resolveBushParams` / `buildBushComponent` / `bushComponent` / `clearBushGeometryCache`——短弯曲管状茎干 + 椭球树冠叶片卡片 + 叶片掩码。
  - `grass.ts`：`GrassParams` / `GRASS_DEFAULT_PARAMS` / `GRASS_PARAM_SPECS` / `resolveGrassParams` / `buildGrassComponent` / `grassComponent` / `clearGrassGeometryCache`——垫状根部实体 + 叶片形状 alpha 卡片簇（双面叶片管线 + 覆盖率掩码）。
- `src/components/assets.ts`：`COMPONENT_ASSET_MANIFEST_FORMAT = 'wgsl-component-assets'`、`COMPONENT_ASSET_MANIFEST_VERSION = 1`、`fnv1aHex(bytes)`、`serializeComponentAssetManifest(manifest)`；`bakeComponentAssets(requests, options?)` 对每个请求烘焙 `.wgnm`（完整 DAG + `buildCoarseDagFromNanite` 粗模）、树皮 / 叶片 RGBA 纹理、PNG 缩略图（`renderComponentThumbnail` + `encodePng`），可选 gzip，manifest 记录模板（id / version / name / category / description / params Schema / defaults）与变体（`key = ${templateId}@${version}#${paramsHash}@${textureSize}`、`templateId` / `templateVersion` / `params` / `paramsHash` / `textureSize`、`modelFile` / `barkFile` / `leafFile` / `thumbnailFile`、原始 / 存储字节数、`modelHash`、`compression`、`stats`、`height`、`bounds`）；`loadPrebakedTemplates(manifest, readFile)` 还原 `ComponentTemplate[]`，校验格式 / 版本 / 哈希 / 大小 / 重复键，缺失变体或损坏资产抛英文错误。
- 流式加载与压缩：`src/core/nanite/model.ts` `decodeNaniteModelPart(header, bytes, dataStart, section)`；`NaniteModelStreamDecoder`（`push(chunk)` 任意分块、`finish()` 完整性校验、状态 `prefix → header → coarse → full → done`，粗模段收齐即回调 `onCoarse`，不必等完整段）与 `readNaniteModelStream(source, callbacks)`；`gzipBytes` / `gunzipBytes` 仅依赖 `CompressionStream('gzip')` / `DecompressionStream('gzip')`，校验 gzip 魔数并拒绝空输入。
- 离线 CLI：`scripts/assetPipeline.ts`（`bakeDemoAssets(outDir)`：tree / bush / rock / grass 各 2 个变体 + 由 `demo/40-asset-pipeline/crystal.obj` 导入的 2 个水晶变体；`convertModelFile(inputPath, outputPath, options?)`）；`scripts/build-assets.mjs`（`npm run build:assets` → `demo/40-asset-pipeline/asset-manifest.json` 与 `assets/*`，共 40 文件）；`scripts/convert-model.mjs`（`npm run convert:model -- <input.obj|.gltf|.glb> <output.wgnm>`）；示例模型 `demo/40-asset-pipeline/crystal.obj`。
- Demo 40（`demo/40-asset-pipeline/`）：
  - 顶栏：标题、后端选择（`#backend-select` 或 `?backend=webgl`）、状态说明；
  - 左栏：manifest 变体卡片（PNG 缩略图、参数哈希、簇 / 三角形统计、模型原始 / 压缩字节与压缩率），点击切换当前变体；
  - 中栏：轨道相机视口，预烘焙模板（tree / bush / rock / grass / crystal）经 `loadPrebakedTemplates` → `ComponentLibrary` → `buildNaniteScene` 渲染（WebGPU 为 `NaniteRenderer` GPU 驱动切面，WebGL 2 为 CPU 切面合并树皮 + 叶片 + `InstancedMesh`），阈值滑杆、自动环绕、性能 HUD；
  - 右栏：① 预烘焙变体信息与“流式加载 `.wgnm`”（`fetch` + `readNaniteModelStream`，按块显示字节进度、头解析、粗模与完整段完成时间 / 簇数）；② 导入模型（OBJ 文本框 / 示例 OBJ / `.obj` / `.gltf` / `.glb` 文件）→ `parseObjMesh` / `convertGltfToMesh` → `createImportedComponentTemplate` 注册模板并追加实例重建场景，显示导入统计、缩略图与“下载 `.wgnm`”；
  - 状态 `dataset`（`#status`）：`ready / backend / webgpu / templates / variants / manifestVersion / instances / types / clusters / triangles / barkClusters / leafClusters / selectedTemplate / selectedVariantKey / modelBytes / modelGzipBytes / compression / streamState / streamProgress / streamCoarseMs / streamFullMs / streamCoarseClusters / streamFullClusters / streamBytes / streamError / importSource / importError / importBarkTris / importLeafTris / importClusters / importTriangles / importTemplates / importInstances / importModelBytes / importDownloadCount / buildMs / threshold / tau / mode / statsReadbacks / fps / frameMs`，`body.dataset` 含 `backend`。
  - HTTP `.gz` 自动解压：Vite 开发服务器对 `.gz` 返回 `Content-Encoding: gzip` 时浏览器 `fetch` 已透明解压，Demo 的 `fetchAsset` 统一返回解码后的原始 payload（检测 `content-encoding`，未解压且魔数为 `0x1f 0x8b` 时调用 `gunzipBytes`），再以 `gzipBytes` 交给 `loadPrebakedTemplates`（库仍严格校验 gzip / 大小 / FNV-1a 哈希）；流式加载 `openBakedStream` 嗅探首块 gzip 魔数，仅真正的 gzip 流才 `pipeThrough(DecompressionStream('gzip'))`。
- 实测参考数据（2026-12-19）：`npm run build:assets` 生成 5 模板 / 10 变体 / 40 文件，raw 759,756 B → stored 323,653 B（42.6%），耗时约 1,670 ms；变体键 `tree@1#0bee200d@64`、`tree@1#8e8b4cef@64`、`bush@1#dae6010e@64`、`bush@1#446b3e67@64`、`rock@1#25879fee@64`、`rock@1#e9722c33@64`、`grass@1#7e75e603@64`、`grass@1#294b54a5@64`、`crystal@1#284eb24c@64`、`crystal@1#75e785d5@64`；模型字节如 tree 107,880 → 64,621、rock 27,356 → 19,526、grass 4,728 → 2,507。无头 Chrome 验证 Demo 40 在 WebGPU 与 `?backend=webgl` 共 128 项检查全部通过、零控制台错误与警告：WebGPU 初始 tree 41 簇（36 树皮 + 5 叶片）/ 3,278 三角形，WebGL 34 簇 / 1,020 三角形；切到 rock 变体 WebGPU 10 簇 / 1,280 三角形、WebGL 4 簇 / 160 三角形（`leafClusters = 0`，阈值保持 4 px）；流式加载粗模 1 ms / 1 簇 → 完整 2–3 ms / 28 簇，`streamBytes` 27,356 等于模型字节；OBJ 文本示例导入 14 树皮三角形 / 1 簇 / 模型 1,504 B；文件导入 `sample.obj` 6 树皮三角形、`sample.gltf` 1、`sample.glb` 1（累计 5 实例 / 9 模板）；非法 OBJ 报 `[wgsl-engine] OBJ line 2: vertex index 2 is out of range (1 defined).` 且场景不变；下载 `.wgnm` 计数 1；两后端截图（`demo40-webgpu.png` / `demo40-webgl.png`）确认渲染与右栏布局完整（修复长状态栏文本撑宽页面：`body { grid-template-columns: minmax(0, 1fr) }`、`.statusbar { min-width: 0 }`）。
- 回归：Demo 37 / 38 / 39 回归正常；全量 demo 01–40 默认 + `?backend=webgl` 共 80 次页面加载全部通过且零控制台错误与警告。
- 限制：模型导入仅支持未压缩 OBJ 子集与 glTF 2.0 / GLB 的 TRIANGLES 图元（不支持 Draco / meshopt、sparse、骨骼 / 动画、KHR 贴图扩展；不导入纹理，仅 `baseColorFactor` 提示色与程序化纹理；`MASK` / `BLEND` 图元需为四顶点卡片才会识别为叶片，其余按树皮处理）；运行时导入与 `.wgnm` 烘焙在主线程同步完成（无 Worker），流式解码目前用于进度展示与校验；资产包为静态文件 + manifest（无 IndexedDB 自动缓存、无增量下载或签名校验，除 FNV-1a 完整性外无加密）；`grass` 叶片在 WebGL 2 下为实色顶点色卡片、无 alpha 裁切；`convert:model` 仅输出 `.wgnm`，不生成纹理 / 缩略图 / manifest；`bakeComponentAssets` 预烘焙变体集合固定，运行时请求未烘焙的参数组合会抛英文错误，需回退到对应内置模板或重新烘焙。

### 40. 应用运行时与大场景（里程碑 40）

```ts
import {
  AutoQualityController, buildCpuCutGeometry, averageTextureColor, cpuErrorForThreshold,
  createDefaultComponentLibrary, createSceneTemplate, SCENE_TEMPLATE_IDS, SCENE_TEMPLATE_INFO,
  mountComponentViewer, exportStaticViewerHtml,
  STATIC_VIEWER_CANVAS_ID, STATIC_VIEWER_STATUS_ID,
} from 'wgsl-engine';

// 1) 确定性场景模板 → v2 场景文档（可直接交给 deserializeScene / buildRuntimeScene / mountComponentViewer）
const tpl = createSceneTemplate('forest');       // 'grove' | 'forest' | 'meadow'，可选 { seed }
// tpl: { id, name, description, document, camera: { position, target, fov }, stats: { instances, templates, variants, terrainColumns, terrainWidth } }

// 2) 浏览器端独立运行时查看器（WebGPU NaniteRenderer / WebGL 2 CPU 切面简化降级）
const viewer = mountComponentViewer({
  canvas: document.querySelector<HTMLCanvasElement>('#viewer-canvas')!,
  document: tpl.document,
  prefer: 'auto',                 // 'auto' | 'webgpu' | 'webgl'
  textureSize: 64,
  errorThreshold: 2,
  autoQuality: true,
  targetFps: 60,
  autoOrbit: false,
  shadow: true,
  backgroundColor: [0.76, 0.85, 0.88],
});
viewer.loadDocument(createSceneTemplate('grove').document); // 热替换文档并重建，保留自动画质的 tau / renderScale
viewer.setErrorThreshold(4); viewer.setRenderScale(0.75); viewer.setTargetFps(45);
viewer.setAutoQuality(true); viewer.setAutoOrbit(true); viewer.setShadow(false);
const stats = viewer.getStats();  // 后端 / 模式 / tau / renderScale / 簇 / 三角形 / items / 统计回读 ...
viewer.start();                  // ... viewer.stop(); viewer.destroy();

// 3) 自动画质（纯逻辑，可脱离 DOM / GPU 单测）
const quality = new AutoQualityController({ targetFps: 60, sampleFrames: 30, cooldownWindows: 2 });
const decision = quality.addSample(deltaMs);     // AutoQualityDecision | null（degrade / recover + tau / renderScale）
quality.setTargetFps(30); quality.setTau(2); quality.setRenderScale(1); quality.reset();

// 4) WebGL 2 简化降级：CPU 切面几何（顶点含烘焙树皮 / 叶片色与 UV）
const error = cpuErrorForThreshold(2);           // max(0.002, tau * 0.035)
const leafColor = averageTextureColor(leafTexture, 64, true);
const cut = buildCpuCutGeometry(device, dag, error, barkColor, leafColor);
// cut: { geometry, clusters, triangles, barkClusters, leafClusters, barkTris, leafTris }

// 5) 单文件静态导出 HTML（库地址指向运行时脚本，如 `${origin}/dist/index.js`）
const html = exportStaticViewerHtml({
  document: tpl.document,
  title: 'wgsl-engine 场景查看器',
  libraryUrl: `${location.origin}/dist/index.js`,
  autoOrbit: false, autoQuality: true, errorThreshold: 2, textureSize: 64, shadow: true,
  backgroundColor: [0.76, 0.85, 0.88], targetFps: 60,
}); // 下载或写入 iframe.srcdoc；页面暴露 #wgsl-viewer-canvas / #wgsl-viewer-status 与 window.__wgslViewer*
```

- `src/runtime/quality.ts`：`AutoQualityController` 选项默认值 `enabled: true`、`targetFps: 60`、`initialTau: 2`、`minTau: 1`、`maxTau: 8`、`tauStep: 1.35`、`initialRenderScale: maxRenderScale`、`minRenderScale: 0.5`、`maxRenderScale: 1`、`renderScaleStep: 0.85`、`sampleFrames: 30`、`cooldownWindows: 2`、`degradeRatio: 1.15`、`recoverRatio: 0.75`；每满 `sampleFrames` 帧更新 `averageMs` / `fps`，冷却窗口内不调整，超预算时先升 `tau` 再降 `renderScale`，欠载时先升 `renderScale` 再降 `tau`，迟滞带置 `steady`；`qualityState` 为 `idle / steady / degrade / recover`，`addSample` 返回 `AutoQualityDecision` 或 `null`；非法选项 / 样本抛 `[wgsl-engine]` 英文错误。
- `src/runtime/cpuFallback.ts`：`CPU_FALLBACK_ERROR_PER_PIXEL = 0.035`、`CPU_FALLBACK_MIN_ERROR = 0.002`、`cpuErrorForThreshold(tau)`、`averageTextureColor(texture, size, alphaWeighted)`、`buildCpuCutGeometry(device, dag, error, barkColor, leafColor)`（顶点布局 pos / nrm / color / uv 共 11 floats）。
- `src/runtime/library.ts`：`BUILTIN_COMPONENT_TEMPLATES`（`tree / rock / bush / grass`）、`createDefaultComponentLibrary(options?)`（`options.templates` 中同 id 自定义模板优先覆盖）。
- `src/runtime/sceneTemplates.ts`：`SCENE_TEMPLATE_IDS`、`SCENE_TEMPLATE_INFO`、`createSceneTemplate(id, { seed? })`；模板统计——`grove` 76 实例 / 5 变体 / 4 模板 / 33×33 网格 / 72 m / 高度 ×1.6；`forest` 1,650 实例 / 9 变体 / 4 模板 / 49×49 网格 / 140 m / 高度 ×3；`meadow` 502 实例 / 8 变体 / 4 模板 / 33×33 网格 / 96 m / 高度 ×1.4；每个文档含 `AmbientLight` + 两盏 `DirectionalLight`（主光 `castShadow` / `shadowMapSize: 2048`）+ 线性 `Fog` + `device: null` 的 `Terrain` + `PerspectiveCamera` + 组件实例，实例按双线性地形采样贴地，同参数重复生成一致，未知 id 抛英文错误。
- `src/runtime/viewer.ts`：`mountComponentViewer(options)` 返回 `ComponentViewer`；WebGPU 走 `buildRuntimeScene` + `NaniteRenderer`（每 200 ms 轮询一次 `readStats`），WebGL 2 按变体 `buildCpuCutGeometry` + `InstancedMesh(gpuCulling)` 并在 `tau` 变化时重建切面；默认 `OrbitController`、自动旋转、阴影、`loadDocument` 文档热替换（不重置自动画质的 `tau` / `renderScale` / `adjustments`）。
- `src/runtime/staticExport.ts`：`exportStaticViewerHtml(options)` 生成单文件 HTML（`<` / U+2028 / U+2029 转义，`</script>` 不会提前闭合），`STATIC_VIEWER_CANVAS_ID = 'wgsl-viewer-canvas'`、`STATIC_VIEWER_STATUS_ID = 'wgsl-viewer-status'`；`libraryUrl` 缺省或非法、缺文档等均抛英文错误。
- `.wgnm` 确定性修复（`src/core/nanite/model.ts`）：`encodeDagSection` 写入头 JSON 时把构建耗时 `dag.stats.ms` 归一化为 `0`，同几何模型（仅颜色变体）字节与 `modelHash` 保持完全一致，修复 `tests/asset-pipeline.test.ts` 偶发的模型哈希漂移。
- Demo 41（`demo/41-runtime-large-scene/`）：顶栏模板选择（林地 / 森林 / 草甸）、后端选择（WebGPU 自动回退 / WebGL 2）、单行状态；中栏 `#viewer-canvas` + 性能 HUD + 控件条（阈值 `#threshold-range` 1–8 / 自动画质 `#auto-quality` / 目标帧率 `#target-fps` 30·45·60 / 渲染缩放 `#render-scale` 0.5–1 / 自动旋转 `#auto-orbit` / 阴影 `#shadow-toggle`）；右栏 ① 场景文档信息（描述、模板、版本、字节、实例 / 变体 / 模板、地形、相机）② 自动画质面板（状态、tau、缩放、调整次数、目标帧预算）③ 静态导出（标题 `#export-title`、运行时脚本地址 `#export-library-url` 默认 `${origin}/dist/index.js`、`导出静态 HTML` → `downloadBlob(..., 'wgsl-runtime-<id>.html')`、`在 iframe 中预览导出页` 并读取 iframe 内 `#wgsl-viewer-status` dataset 与 `window.__wgslViewerError`）；`#status` dataset 包含 `ready / backend / webgpu / template / docBytes / docVersion / instances / variants / types / clusters / triangles / barkClusters / leafClusters / barkTris / leafTris / items / contributingInstances / mode / tau / autoQuality / targetFps / qualityState / qualityAdjustments / renderScale / fps / frameMs / statsReadbacks / buildMs / autoOrbit / shadow / exportCount / exportBytes / exportFileName / exportError / previewState / previewInstances / previewBackend / previewReady / cameraDistance / width / height`，`body.dataset.backend`，`?backend=webgl` 与 `?template=` 可保留。
- 实测参考数据（2026-12-19，1600×980 视口，无头 Chrome SwiftShader）：默认 WebGPU 就绪 1,854 ms——`grove` 76 实例 / 5 变体 / 934 簇 / 32,369 三角形 / 77 items / 75 贡献实例 / 3 次统计回读 / 构建 1,414.8 ms / 画布 1194×826；`forest` 1,650 实例 / 9 变体 / 33,121 簇 / 609,836 三角形 / 文档 672,945 B / 构建 683.7 ms / 42.9 FPS（23.3 ms）；`meadow` 502 实例 / 8 变体 / 2,162 簇 / 87,631 三角形 / 文档 189,816 B；`grove` 文档 30,671 B。阈值 `4.5 px` → 820 簇 / 18,130 三角形，`1.5 px` → 978 簇 / 39,739 三角形；手动渲染缩放 `0.60` → 后备 716×496；导出 `wgsl-runtime-grove.html` 34,139 B（标题 `测试静态导出 · grove`、单处 `</script>`、内嵌 v2 文档 76 组件 / 3 灯光、`viewerOptions` 完整）；iframe 预览就绪为独立 WebGPU 运行时（76 实例 / 5 变体 / 15,984 三角形 / 画布 327×216 / 9.8 FPS / `__wgslViewerError = null`）；自动画质森林 `idle → degrade`（`tau` 2.00 → 2.70、调整 1 次、18.89 ms / 52.9 FPS），切目标帧率 30 + `grove` 后 `recover`（`tau` 2.00、缩放 1.00、调整 2 次、20.83 ms / 48.0 FPS）；后端选择切 WebGL 2 后重载为 `?backend=webgl`。`?backend=webgl` 就绪 1,561 ms——`grove` 76 实例 / 91 簇 / 3,152 三角形 / 构建 1,184.8 ms / 回读 0；`forest` 1,650 实例 / 134 簇 / 4,942 三角形 / 构建 584.9 ms / 60.0 FPS；`meadow` 502 实例 / 95 簇 / 3,870 三角形；`tau = 4.5` → 79 簇 / 1,626 三角形，`tau = 1.5` → 92 簇 / 4,064 三角形；缩放 `0.60` → 716×496；导出与 iframe 预览同上（iframe 默认 `auto` 仍选 WebGPU，10.6 FPS）；自动画质森林 `idle → steady（17.49 ms）→ degrade`（`tau` 2.70、调整 1 次、21.11 ms / 47.4 FPS、4,494 三角形），切目标帧率 30 + `grove` 后 `recover`（`tau` 2.00、缩放 1.00、调整 2 次、21.66 ms / 46.2 FPS）；两后端零控制台错误 / 警告 / 异常 / 失败请求（仅 favicon 404 被过滤），9 张截图（`webgpu-grove/forest/preview/recovered.png`、`webgl-grove/forest/preview/recovered.png`、`smoke.png`）人工确认布局与渲染正常。
- 回归：Demo 37 / 38 / 39 / 40 回归正常；全量 demo 01–41 默认 + `?backend=webgl` 共 82 次页面加载全部通过且零控制台错误与警告。
- 已知限制：自动画质默认恢复阈值 `0.75 × 预算`（60 FPS 为 12.5 ms），在 60 Hz 垂直同步环境中帧耗时稳定在 16.6 ms，若降档后不能显著提速就难以自然恢复（Demo 41 通过把目标帧率切到 30 FPS 触发恢复，单元测试用合成帧样本覆盖恢复路径）；渲染缩放仅调整后备分辨率，无动态 FBO 重建 / TAA；大场景未纳入 HZB 两阶段遮挡、软件光栅可见性缓冲、冒名顶替图集与流式分块加载；WebGL 2 固定 CPU `dagCut` 切面（无叶片纹理 alpha）且 `tau` 变化即时重建切面；场景模板仅内置 4 模板（导入模型需自定义 `templates` 注入）；静态导出只内嵌场景文档与引导脚本，运行时脚本仍需可访问的 `libraryUrl`。

## Demo

启动 `npm run dev` 后打开对应路径：

| Demo | 路径 | 内容 |
| --- | --- | --- |
| 01 三角形与矩形 | `/demo/01-triangle/` | M0 + M1：基础渲染、管线缓存、WGSL 编译错误定位演示 |
| 02 3D 立方体 | `/demo/02-cube-orbit/` | M2：相机、深度、索引绘制、轨道控制、resize/DPR |
| 03 材质与光照 | `/demo/03-lighting/` | M3：Basic / Lambert / Blinn-Phong、方向光、环境光 |
| 04 three 材质适配 | `/demo/04-three-material/` | M4：本库 Blinn-Phong WGSL + three 贴图/法线贴图在 three 场景中渲染球体，与 three 原生 PBR 对照 |
| 05 three 渲染桥 | `/demo/05-three-rt/` | M5：three 场景中的屏幕实时显示引擎渲染的 3D，支持分辨率切换与环绕交互 |
| 06 纹理与法线贴图 | `/demo/06-textures/` | 纹理与 UV：棋盘格地面、瓷砖颜色贴图 + 切线空间法线贴图球体（可实时开关法线贴图）、贴图立方体 |
| 07 透明混合排序 | `/demo/07-transparency/` | 透明混合排序：玻璃球壳与玻璃板按深度由远及近混合、不透明度滑杆实时切换（1.0 自动回到不透明队列） |
| 08 阴影贴图 | `/demo/08-shadow/` | 阴影贴图：方向光阴影实时投射到棋盘格地面，可开关阴影、拖动光源方位角观察阴影移动，旋转立方体阴影随之变化 |
| 09 实例化渲染 | `/demo/09-instancing/` | 实例化渲染：`InstancedMesh` 单次绘制最多 192 个不同尺寸/朝向/颜色的立方体实例，滑杆实时调整实例数量，可开关动画与阴影，主 Pass 与阴影 Pass 均一次 `drawIndexed` 完成 |
| 10 后处理链 | `/demo/10-postprocessing/` | 后处理链：HDR 离屏场景 → Bloom 提取/高斯模糊 → ACES / Reinhard / 无 tonemap + 曝光；可开关后处理与 Bloom、切换 tonemap 模式、实时调整曝光 / Bloom 强度 / 阈值，并带方向光阴影 |
| 11 glTF 加载 | `/demo/11-gltf/` | glTF 2.0 加载：同一场景分别提供 `.glb`（内嵌 PNG 贴图）与 `.gltf`（外部 `.bin` + PNG）两种资产，包含棋盘格地面、带粗糙度的球体、`KHR_materials_unlit` 方块、`alphaMode: BLEND` 玻璃板与节点层级变换；可切换资产格式、开关阴影、拖动光源方位角与轨道交互 |
| 12 计算着色器 | `/demo/12-compute/` | 计算着色器：GPU 粒子模拟（256–4096 个实例化方块，每帧 1 次 Dispatch 完成向心+涡旋+湍流积分并直接写入 `InstancedMesh` 实例缓冲，含阴影与能量原子统计回读）+ 1 次 Dispatch 每帧重绘 256×256 程序化贴图（霓虹棋盘等离子地面）；可调整粒子数量、涡旋强度、开关动画/阴影与轨道交互 |
| 13 WebGL 回退 | `/demo/13-webgl-fallback/` | WebGL 2 回退：同一场景（棋盘格地面、贴图 + 法线贴图 Blinn-Phong 球、透明玻璃球、96 个实例化方块与方向光阴影）可切换“自动（优先 WebGPU）/ 强制 WebGL 2 回退”（或 `?backend=webgl`），设备无关资源（`device: null` 构造）双后端复用；可调实例数量、开关动画与阴影、轨道交互 |
| 14 场景图与视锥剔除 | `/demo/14-scene-graph-frustum/` | 场景图与视锥剔除：15×11 柱阵（约 150 个独立 Mesh 共享几何体与材质）围绕中央 `Group → Group → Mesh → Group → Mesh` 行星-卫星层级动画；状态栏实时显示本帧 `drawn / culled / 总网格数`；可切换透视 / 正交相机（视锥高度与 zoom 自动换算）、开关视锥剔除与动画，支持轨道旋转/缩放/平移 |
| 15 逐材质渲染状态 | `/demo/15-material-render-state/` | 逐材质渲染状态：风车叶片（可切换 `cullMode: none / back / front` 与 `frontFace: cw` 观察双面受光与剔除）、三色滤光板（`blendMode: normal / additive / multiply` 实时切换）、加色光晕公告板、乘色地面贴花、背面剔除的玻璃箱与 `depthCompare: always` 的内部核心球；WebGPU / WebGL 2 双后端可切换（或 `?backend=webgl`） |
| 16 射线拾取与可见性 | `/demo/16-picking-visibility/` | 射线拾取与可见性：点击画布用 `Raycaster` 拾取展台方块/球体、层级 `Group`（底座/顶球）与 `InstancedMesh` 逐实例（状态栏显示名称、面索引、距离、命中点、世界 AABB 与可见性），叠加高亮框与命中点标记；可隐藏/恢复选中对象（`visible=false`）观察可见网格数与绘制数变化，切换视锥剔除开关观察 AABB 裁剪差异，切换透视/正交相机拾取；WebGPU / WebGL 2 双后端可切换（或 `?backend=webgl`） |
| 17 变换脏标记、阴影视锥剔除与资源释放 | `/demo/17-dirty-shadow-disposal/` | 变换脏标记：51 个网格中仅 5 个动态子树节点每帧更新（其余全部跳过）的静态柱阵与旋转层级；阴影 Pass 视锥剔除：光源视锥内的四角高塔与视锥外的远处方块分别计入 `shadowDrawn / shadowCulled`；统一资源释放："销毁并重建场景（scene.destroy）" 按钮反复重建整套几何体/贴图/材质；状态栏实时显示变换更新/跳过、主 Pass 绘制/剔除、阴影 Pass 绘制/剔除；可开关动画与视锥剔除；WebGPU / WebGL 2 双后端可切换（或 `?backend=webgl`） |
| 18 纹理 mipmap 与各向异性过滤 | `/demo/18-texture-mipmaps/` | 纹理采样增强：128×128 棋盘细线程序纹理生成四个 `Texture` 变体（无 mipmap / 三线性 mipmap / 4× / 16× 各向异性），运行时下拉切换材质贴图观察远处地面摩尔纹与模糊差异（地面 `uvScale: 56` 强透视缩小，含 34 根立柱与一个旋转方块）；状态栏显示采样模式、mip 级别、有效各向异性与设备上限；WebGPU / WebGL 2 双后端可切换（或 `?backend=webgl`） |
| 19 渲染状态扩展 | `/demo/19-render-state-extended/` | 自定义混合因子/方程、逐材质深度偏置与模板测试三组对照：左 · 滤色/变暗/变亮/相减四种 `blend` 覆盖的叠加面板；中 · 共面叠加层通过 `setDepthBias(-2, -2)` 避免 z-fighting（可开关偏置观察条纹/遮挡）；右 · 球体写模板 1、叠加层 `compare: equal` 仅在球体轮廓内绘制（可开关模板观察裁剪/整片覆盖）；状态栏显示混合模式与 transparent、偏置/模板状态；WebGPU / WebGL 2 双后端可切换（或 `?backend=webgl`） |
| 20 点光源与聚光 | `/demo/20-point-spot-lights/` | 点光源与聚光：两个环绕运动的彩色点光源（暖橙 / 青色，有限范围距离衰减，带同色发光标记球）与一盏在场景上方来回扫动的暖白聚光（`angle: 22`、`penumbra: 0.5`，光斑在地面平滑衰减）；环境光与弱平行光保证关闭动态光源后仍可见；可开关点光源、聚光与动画，状态栏显示光源参数、动画状态与网格数；WebGPU / WebGL 2 双后端可切换（或 `?backend=webgl`） |
| 21 离线视频出片 | `/demo/21-offline-video/` | 离线帧渲染与导出：16:9 预览（800×450，轨道控制），旋转方块、起伏方块、绕行球体与环绕点光源 / 扫动聚光的动画完全由 `applyTime(t)` 驱动；“导出当前帧 PNG”以 1280×720 离屏渲染单帧并下载；“导出 PNG 序列”以 640×360 @ 24 fps × 2 秒导出 48 帧 `frame_00000.png`…`frame_00047.png`：浏览器支持时经 File System Access API 写入所选目录，`showDirectoryPicker` 不可用时自动降级为打包 `wgsl-engine-sequence.zip` 下载（`encodeZip` store-only + `downloadBlob`，状态栏显示进度与用时）；可暂停动画、切换后端（或 `?backend=webgl`） |
| 22 时间轴动画与相机路径 | `/demo/22-timeline-camera-path/` | 时间轴与相机路径：6 秒循环时间轴驱动中心球起伏/自转、绕行立方体、缩放方块、跃起方块与环绕球体，以及点光源位置/强度/颜色（暖橙↔青蓝）与方向光强度关键帧；相机路径分两个镜头——镜头 A（0–3s 右侧高空样条飞行推进）→ 3s 硬切 → 镜头 B（3–6s 左侧低机位掠过，带 `up` 倾斜与 `fov` 变化），状态栏显示 `t / 6s` 与当前镜头；可开关相机路径（关闭后回到自由轨道控制）、暂停动画；“导出当前帧 PNG”（1280×720）与“导出 PNG 序列”（640×360 @ 12 fps × 6 秒 = 72 帧，跨两个镜头；支持目录写入，否则降级为 `wgsl-engine-timeline.zip` 下载）复用同一 `Timeline` / `CameraPath` 离线渲染；WebGPU / WebGL 2 双后端可切换（或 `?backend=webgl`） |
| 23 画质强化 | `/demo/23-quality-pipeline/` | 画质管线：棋盘格地面 + 高光球 / 方块 / 小球 + 两盏自发光球 + 暖色点光源的场景，后处理链 Bloom → ACES → 精确 sRGB → 调色 → 自定义锐化 Pass（WebGPU）→ FXAA；控件可开关 FXAA 与自定义锐化 Pass（`CustomPostPass` 实时增删，仅 WebGPU）、实时调整暗角 / 颗粒 / 对比度 / 饱和度 / 色调（中性 / 暖 / 冷，颗粒以预览时间作种子逐帧确定变化）；主光 `shadowSoftness: 2.5` 可切回 0 对比 PCF 软阴影与硬阴影；可切换 `linear` 线性色彩流程；暂停动画后“导出当前帧 PNG”（1280×720，颗粒按帧时间确定可重复导出）；WebGPU 与 WebGL 2 均运行后处理链（WebGL 2 为内置阶段，自定义锐化勾选框置灰并提示“自定义锐化仅 WebGPU”）；可切换后端（或 `?backend=webgl`） |
| 24 PBR 材质与 MSAA | `/demo/24-pbr-msaa/` | PBR 金属度-粗糙度与 MSAA：三颗电介质球（粗糙度可由滑杆倍率实时调节，状态栏/`dataset.roughness` 同步）+ 金 / 铜 / 铬三颗金属球 + 棋盘纹理 `metallicRoughnessMap` 球 + 自发光球 + 旋转金属方块 + PBR 棋盘地面，一盏环绕点光源（带发光标记）与方向光 + 环境光；`#msaa-select` 切换 1× / 4× MSAA（经 URL `?msaa=4` 重载，WebGPU 4× 解析抗锯齿，WebGL 2 映射上下文 `antialias`）；`#animate-toggle` 暂停动画；WebGPU / WebGL 2 双后端可切换（或 `?backend=webgl`），状态栏显示后端、MSAA、粗糙度与画布尺寸 |
| 25 光影与后处理 | `/demo/25-light-shadows-post/` | 点光 / 聚光阴影与 WebGL 2 内置后处理：地面 + 立柱、旋转木箱、环绕球与两颗小自发光宝石；主聚光（`shadowMapSize: 1024`、`shadowSoftness: 1.5`）投射透视阴影，环绕暖橙点光（`shadowMapSize: 512`、`shadowSoftness: 2`）投射立方体六面阴影，可切换启用的平行光阴影；控件可开关聚光阴影 / 点光阴影 / 平行光阴影 / PCF 软阴影 / 后处理 / FXAA，实时调整 Bloom 强度、暗角、颗粒；`#animate-toggle` 暂停动画；WebGPU 与 WebGL 2 均支持全部阴影与内置后处理链（Bloom / ACES / 调色 / FXAA），状态栏与 `dataset` 同步显示阴影 / 后处理状态；可切换后端（或 `?backend=webgl`） |
| 26 glTF 动画与蒙皮 | `/demo/26-gltf-animation-skinning/` | glTF 骨骼动画与蒙皮：`assets/robot.glb`（内嵌 8 关节层级、8 个网格 / 9 个图元、3 种 PBR 材质与 2 段动画）——刚性部件直接挂在关节节点，天线杆跨头部 / 天线关节按 0.5/0.5 权重混合（含非单位 `inverseBindMatrices`）；`wave`（2.4s，7 轨道，含 CUBICSPLINE 躯干位移与四元数 slerp 关节旋转）与 `spin`（3.0s，8 轨道，root 整圈旋转 + 双臂摆动）；控件 `#play-toggle` 暂停/播放、`#clip-select` 切换动画、`#loop-select` 切换 `repeat / pingpong / once`、`#speed-range`（0.25–2×）调速；WebGPU / WebGL 2 双后端（或 `?backend=webgl`），状态栏与 `dataset` 同步动画名、时间、循环、播放状态、关节数与网格数 |
| 27 OBB / BVH / RenderPass | `/demo/27-obb-bvh-renderpass/` | OBB 剔除、BVH 拾取、自定义 RenderPass 与 uniform 布局：14 根立柱 + 36 根旋转长条组成的展示环（中央带 `computeBVH()` 的 48×32 球体，2047 节点 / 2976 三角形）；状态栏实时显示本帧绘制 / 剔除与 OBB vs AABB 剔除数对比（默认 38 绘制 / 15 剔除，OBB 15 个 / AABB 仅 14 个）；自动居中或跟随指针的 BVH 拾取（命中面索引 / 距离 / 命中高亮标记）；`FrameOverlayPass` 自定义 WGSL 全屏叠加层（脉冲边框 + 四角括号，WebGPU 专属，WebGL 2 置灰禁用）；控件 `#cull-toggle` 开关 OBB 视锥剔除、`#pass-toggle` 开关叠加层、`#auto-pick` 切换自动居中 / 指针拾取、`#backend-select` 切换 WebGPU / WebGL 2；状态栏与 `dataset` 显示 drawn / culled / cullEnabled / obbCulled / aabbCulled / pickMesh / pickFace / pickDistance / bvhNodes / bvhTriangles / frameFloats / materialFloats / objectFloats / passSupported / passActive |
| 28 高度图地形、分块 LOD 与雾 | `/demo/28-terrain-heightmap-lod/` | 高度图地形与距离雾：129×129 确定性 fBm/ridged 程序化高度图 + 烘焙 512 颜色贴图（草地/岩石/雪顶/谷地）与法线贴图 → `Terrain`（4×4 分块 × 3 级 LOD，自动裙边防裂缝，PBR 材质 + 2048 方向光阴影 + 补光 + 天空穹顶 + `Fog` 线性/指数平方雾）；36 棵树与 3 根石柱经 `terrain.getHeightAt(x, z)` 贴地；控件 `#lod-toggle` 开关 LOD（关闭后固定 16 块最高精度）、`#fog-toggle` 开关雾、`#fog-mode`（linear 线性 / exp2 指数平方）、`#fog-far`（80–320，线性为远距 / 指数平方为能见度换算密度）、`#backend-select` 切换 WebGPU / WebGL 2；状态栏与 `dataset` 显示后端、绘制/剔除、块数、LOD 各级块数、活跃/全量三角形、雾模式/近远/密度、中心点高度、帧 uniform 浮点数（220）与标记数；轨道拖拽/滚轮观察近处 LOD0 与远处 LOD2 切换 |
| 29 大世界地形编辑器 | `/demo/29-terrain-editor/` | 地形复制 / Transport 变换 / 高度雕刻编辑器：97×97 fBm 高度图地块（4×4 分块 × 3 级 LOD，PBR 顶点色草地 / 岩石 / 雪顶，2048 方向光阴影 + 距离雾 + 天空穹顶），初始即含 3 块共享同一几何组的地块（基础地块 `terrain-1`、相邻 x=120 的复制地块 `terrain-2`、抬高 / 旋转 30° / 缩放 0.6 的叠加克隆 `terrain-3`，`geometryRefs = 3`）；操作模式 `#mode-select`（browse 浏览旋转 / sculpt 雕刻，雕刻模式禁用轨道拖拽并保留滚轮缩放）、笔刷 `#brush-mode`（raise / lower / smooth / flatten）、`#brush-radius`（2–24）、`#brush-strength`（0.1–3）；雕刻时射线命中双线性高度场并绘制贴地黄色指示环，左键拖拽连续落笔（插值步进），首次编辑写时复制分离选中地块几何（引用数下降），笔画级撤销 / 重做（上限 24 步）与重置高度；地块管理 `#terrain-select`、`#duplicate-button`（沿局部 +X 方向相邻复制并共享几何）、`#overlay-button`（叠加克隆：偏移 +6 / +11 / +6、旋转 +30°、缩放 ×0.6）、`#delete-button`（移除并选中相邻地块，全部删除后进入空状态）；Transport 滑杆 `#pos-x / #pos-y / #pos-z / #rot-y / #scale` 实时改写选中地块变换并更新读数；`#backend-select` 切换 WebGPU / WebGL 2；状态栏与 `dataset` 显示后端、地块数、当前地块、模式、笔刷参数、选中中心高度、选中 / 最大几何引用、共享几何开关、活跃 / 全量三角形、绘制 / 剔除、选中位置 / 旋转 / 缩放、撤销 / 重做深度与指示环可见性 |
| 30 整场景编辑器 | `/demo/30-scene-editor/` | 整场景编辑器（三栏深色界面）：左栏添加对象（立方体 / 球体 / 平面 / 地形）与灯光（方向光 / 点光 / 聚光）并显示可点击的场景树（地形 / 建筑群 / 探索球 / 环境光 / 太阳光 / 暖色点光）；中栏 16:9 画布、模式按钮（移动 / 旋转 / 缩放 / 雕刻）与雕刻笔刷控件（形状 / 半径 / 强度）、状态栏（场景对象数 / 灯光数 / 绘制数等）；右栏属性检查器（名称、位置 / 旋转 / 缩放、材质颜色 / 粗糙度 / 金属度 / 不透明度 / 自发光、灯光强度 / 颜色 / 阴影、地形高度与统计）；`TransformGizmo` 三轴平移 / 旋转环 / 缩放支持画布拖动与 hover 高亮，撤销 / 重做（`CommandHistory`）、复制 / 删除、复制地形沿 +X 相邻共享几何、雕刻笔画提交为可撤销命令；头栏「保存 JSON」（下载 `scene.json`）、「加载 JSON」、「重置场景」与后端选择；键盘 `W` / `E` / `R` 切换 gizmo、`Ctrl+Z` / `Ctrl+Y` 撤销重做、`Ctrl+D` 复制、`Delete` 删除、`Esc` 取消选中；加载非法 JSON 显示英文错误信息且不破坏当前场景；场景文档序列化为带版本号的 JSON 并可在 WebGPU / WebGL 2（或 `?backend=webgl`）之间往返恢复地形雕刻、对象、灯光与相机 |
| 31 GPU 实例剔除与帧计时 | `/demo/31-gpu-instancing/` | GPU 逐实例视锥剔除、间接绘制与帧计时基准：波动的彩色方块网格（默认 8192 实例，最大 131072，单次实例化绘制）配合方向光阴影与地面；WebGPU 用 Compute Shader 视锥剔除并压缩可见实例后 `drawIndexedIndirect`，WebGL 2 由 CPU 压缩回退；状态栏与 `dataset` 显示后端、剔除模式（gpu / cpu / off）、可见 / 剔除 / 总数、FPS / 帧时间、GPU 帧 / 阴影耗时与画布尺寸；控件 `#count-range` 调整实例数量、`#cull-toggle` 开关逐实例剔除、`#auto-orbit` 开关自动环绕、`#bench-button` 运行 120 帧基准（输出 CPU 帧时间 / FPS / GPU 采样数与 GPU 帧 / 阴影耗时）、`#backend-select` 切换 WebGPU / WebGL 2；拖拽旋转 / 滚轮缩放可观察剔除数量变化 |
| 32 离线 Cluster DAG 与 LOD | `/demo/32-cluster-dag/` | 离线 Cluster DAG 与运行时 LOD 切面：离线生成的 (2,3) 环面纽结 `.wglmesh`（8640 三角形 / 8 层 DAG / 266 簇，离线命令 `npm run build:wglmesh` 可重新生成）经 `decodeWglMesh` 加载后由 `ClusterMesh.updateForCamera` 按相机距离、视口高度与视锥选择切面并逐簇索引绘制（WebGPU 与 WebGL 2 通用）；带阴影地面与自动环绕 / 轨道拖拽 / 滚轮缩放；控件 `#threshold-range`（0.5–256 px，默认 16 px）实时调整屏幕误差阈值并显示 `#threshold-value`、`#auto-orbit` 开关自动环绕、`#backend-select` 切换 WebGPU / WebGL 2（或 `?backend=webgl`）；状态栏与 `dataset` 显示后端、资产字节数、DAG 层数 / 总簇数 / 源三角形与顶点、当前切面簇数 / 三角形 / 层级分布（`cutLevels`，如 `L0:77 L1:29`）、阈值、相机距离、FPS / 帧时间、WebGPU 标记与 `ready` |
| 33 Cluster DAG 实例场与分档 LOD | `/demo/33-cluster-instance-field/` | 实例化 Cluster DAG 场：解码 `orb.wglmesh`（8736 三角形 / 8 层 271 簇）后每层经 `assembleClusterCut` 预合并为 8 档 LOD 几何并各建一个 `InstancedMesh`（容量 384，`gpuCulling: true`，默认 256 个实例按黄金角螺旋铺在地面）；每帧按与 `updateForCamera` 同源的投影误差公式逐实例选档写入对应档位实例缓冲，配合 `gpuCulling` 做逐实例视锥剔除（WebGPU compute + 间接绘制 / WebGL 2 CPU 压缩回退）；控件 `#threshold-range`（2–48 px，默认 14 px）、`#count-range`（32–384，默认 256）、`#cull-toggle` 开关逐实例剔除、`#auto-orbit`、`#backend-select`（或 `?backend=webgl`）；状态栏与 `dataset` 显示后端、资产字节 / 源三角形与顶点 / 层数 / 总簇数 / 每层簇数、实例数、活跃档位数、各档实例分布（`tierCounts`）、切面三角形与满模三角形（`selectedTriangles / fullTriangles`）、剔除模式（`gpu / cpu / off`）与可见 / 剔除实例数、FPS / 帧时间、`ready` |
| 34 Cluster DAG 地形组合场景 | `/demo/34-nanite-terrain-scene/` | 地形与多 ClusterMesh 组合场景：97×97 程序化高度图驱动 4×4 分块 × 3 级 LOD `Terrain`（顶点色草地 / 岩石 / 雪顶）+ 天空 + 水面 + 线性距离雾 + 2048 方向光阴影，场景中摆放 6 个 `ClusterMesh` 遗物（球 / 环 / 环面纽结各 2 个，来自 `orb.wglmesh` / `ring.wglmesh` / `knot.wglmesh`，源合计 50,880 三角形）；每帧 `terrain.update` 与每个遗物 `updateForCamera(camera, canvas.height, frustum)` 按对象距离独立选切面，阴影 Pass 逐簇绘制；控件 `#threshold-range`（2–64 px，默认 16 px）、`#shadow-toggle`、`#fog-toggle`、`#auto-orbit`、`#backend-select`（或 `?backend=webgl`）；状态栏与 `dataset` 显示后端、资产字节、遗物总数 / 可见数 / 资产类型数、源三角形与当前切面簇数 / 三角形 / 层级分布 / 最高层级、地形块数 / 地形三角形 / LOD 分布、雾与阴影开关、阈值、相机距离、FPS / 帧时间、`ready` |
| 35 Cluster DAG 切面可视化 | `/demo/35-cluster-cut-inspector/` | 运行时切面检查器：加载 `knot.wglmesh` 后复制顶点数组并按簇层级调色板（L0–L7 彩虹色 + 按簇 id 微调明度）写入顶点色，构造与原 DAG 同构的调试 `ClusterMesh`；两个网格共享同一自动切面（`#threshold-range` 0.5–256 px，默认 16 px），`#color-mode` 切换“按层级着色”与“光照着色”，`#level-select` 选择“自动（相机阈值）”或强制某一层级 `L0…L7`（显示该层全部簇并禁用阈值滑杆），`#legend` 展示各层簇数 / 三角形数，`#auto-orbit`、`#backend-select`（或 `?backend=webgl`）；状态栏与 `dataset` 显示后端、资产字节、层数 / 总簇数 / 源三角形与顶点、阈值、强制层级（`forcedLevel`）、着色模式、当前切面簇数 / 三角形 / 层级分布 / 最高层级、调试网格簇数与三角形、相机距离、FPS / 帧时间、`ready` |
| 36 GPU 驱动 Cluster 切面与逐簇间接绘制 | `/demo/36-gpu-cluster-cut/` | GPU 驱动 Cluster 切面：加载 `knot.wglmesh`（266 簇 / 8 层 / 8640 源三角形），WebGPU 下由 Compute Shader 每帧遍历 DAG 按投影误差与相机视锥选面，直接写入每簇 `drawIndexedIndirect` 参数（主通道与阴影通道逐簇间接绘制）并原子累计可见簇 / 三角形 / 层级统计，`Renderer.readClusterCullingStats` 异步回读；`#mode-select` 在“GPU Compute（逐簇间接绘制）”与“CPU 切面（对照）”间切换（同一阈值下切面结果逐项一致），`#threshold-range`（0.5–128 px，默认 16 px）实时调阈值、`#auto-orbit`、`#backend-select`（或 `?backend=webgl`，WebGL 2 禁用模式下拉并固定 CPU 切面 / 逐簇索引绘制）；状态栏与 `dataset` 显示后端、资产字节 / 层数 / 总簇数 / 源三角形与顶点、阈值、模式与实际模式（`mode / activeMode / gpuDriven`）、当前切面簇数 / 三角形 / 层级分布 / 最高层级、统计回读次数（`statsReadbacks`）、相机距离、FPS / 帧时间、`webgpu`、`ready` |
| 37 GPU 驱动 Nanite 渲染 | `/demo/37-gpu-nanite/` | 参照 `threejs-nanites` 的 GPU 驱动 Nanite 管线：离线 `tree.wgnm`（141 簇 / 3,278 源三角形 / 5 层，树皮 DAG + 叶片卡片 DAG，`npm run build:nanite` 可重新生成），61 棵程序化树林 + 阴影方向光 + 补光 + 地面；WebGPU 下 Compute 依次完成 CPU 分块实例筛选、逐实例父误差二分、簇切面与视锥测试并写入树皮 / 叶片两个间接绘制列表（`dispatchWorkgroupsIndirect` + 顶点拉取 + 叶片 alpha 裁切 + 阴影 Pass 复用流程，异步统计回读），`#threshold-range`（0.5–24 px，默认 2 px）实时调阈值、`#mode-select` 在 GPU 驱动与 CPU 切面对照间切换、`#auto-orbit`、`#backend-select`（或 `?backend=webgl`，WebGL 2 固定 CPU 切面 + 实例化网格，仅树皮）；状态栏与 `dataset` 显示后端、资产字节 / 层数 / 源簇数 / 源三角形 / 总簇数 / 类型数 / 实例数 / 分块数、阈值、模式与实际模式、可见树皮 / 叶片簇数与三角形、工作项与贡献实例数、统计回读次数、相机距离、FPS / 帧时间、`webgpu`、`ready` |
| 38 树组件素材库与动态场景 | `/demo/38-tree-components/` | 组件素材库、参数化树模板与动态场景 v2：`ComponentLibrary` 注册 `treeComponent`，参数面板由 `ParamSpec` 自动生成（16 项参数，140 ms 防抖），场景模式 `#scene-mode` 切换单棵（1 实例）/ 林地（48 实例单变体）/ 森林（120 实例、4 个确定性派生变体）；33×33 网格起伏 `Terrain`（100×100、heightScale 3、2×2 分块、2 级 LOD、Lambert）承载所有实例并贴地放置；自定义模式支持 `#instance-select` 选择、`#add-tree` 添加、`#delete-tree` 删除选中、`#scatter-trees` 确定性随机散布 12 棵（地形贴合 + 最小间距 + tint 抖动），`#save-json` 保存 v2 JSON（写入 `#scene-json` 并下载 `wgsl-component-scene.json`），`#load-json` / `#scene-file` 加载文本或文件（版本不匹配警告、非法文档报错且保留原场景），`#scene-message` 显示结果；同变体增删 / 散布经 `NaniteRenderer.setInstances()` 走 `instances` 轻量更新（仅 `packNaniteInstances` 重打包 12 float 实例表，含逐实例 tint），变体集合变化才 `full` 重建（复用变体缓存），加载走 `load`；WebGPU 下 `#mode-select` 可在 GPU 驱动与 CPU 切面对照（每变体 `dagCut` + `InstancedMesh`，仅树皮，实例色乘 tint）间切换，`#auto-orbit`、`#backend-select`（或 `?backend=webgl`，固定 CPU 切面）；状态栏与 `dataset` 显示后端、场景模式、变体 / 类型 / 实例数、`gpuInstances`、`builds / cacheHits / evictions / cacheVariants / buildMs / revision / seed / height / branchCount / variantKeys / sourceClusters / sourceTriangles / levels / threshold / tau / selected* / items / contributingInstances / statsReadbacks / cameraDistance / fps / frameMs / webgpu`，以及 `instanceUpdate / terrainSnapped / terrainAttached / terrainHeight / selectedIndex / selectedInstanceId / selectedInstanceName / docVersion / saveCount / loadCount / loadWarningCount / loadWarnings / loadError / ready` |
| 39 专业场景编辑器 v1 | `/demo/39-component-editor/` | 专业场景编辑器（三栏中文界面，保留 demo 30）：资产库（搜索 / 分类、模板卡片含纯 CPU 缩略图、点击或拖拽到视口放置、Shift 自由放置）、场景树（地形 / 灯光 / 组件组折叠、显隐、锁定门控、Ctrl / Shift 多选、变体徽标）、变体缩略图缓存面板（PNG data URL 复用计数、点击选中实例）；中栏轨道相机（右键平移）+ 性能 HUD（FPS / 帧耗时 / 实例 / 变体 / 类型 / 切面簇与三角形 / 更新路径 / 构建耗时 / 缓存命中）+ 高亮环 / 刷选预览环 / 拖放落点，左键刷选 / 擦除笔画（一次笔画一条撤销命令，Escape 取消）；右栏检查器（位置 / 旋转 / 缩放、贴地、名称、染色、按 `ParamSpec` 自动生成的 16 项参数控件实时预览 + 提交合并、LOD 阈值、实例阴影、Nanite 统计）；底栏刷选参数（散布 / 擦除、形状、密度、半径、最小间距、缩放范围、染色抖动、种子）；顶栏移动 / 旋转 / 缩放 / 刷选、撤销 / 重做 / 删除 / 复制、保存 JSON / 加载 JSON / 重置 / 批量压力 600 棵、编辑 / 播放切换（`buildRuntimeScene` 只读预览）、后端选择（或 `?backend=webgl`，WebGL 2 固定 CPU 切面并合并树皮 + 叶片）；保存 / 加载 JSON v2（模板版本警告、非法文档保留场景并报错）；状态 `dataset` 含 `backend / editMode / playMode / tool / transformMode / brushMode / brushShape / instances / variants / types / selectedCount / activeId / selectedIds / selectedTemplate / selectedVariantKey / selectedName / selectedParams / selectedVariants / selectedClusters / selectedTriangles / selectedBarkClusters / selectedLeafClusters / selectedBarkTris / selectedLeafTris / selectedEstimateError / cutClusters / cutTriangles / cutBarkClusters / cutLeafClusters / cutBarkTris / cutLeafTris / cutReady / items / contributingInstances / statsReadbacks / threshold / tau / mode / webgpu / shadow / updatePath / buildMs / revision / undoDepth / redoDepth / undoLabel / redoLabel / cacheVariants / builds / cacheHits / evictions / variantKeys / thumbnails / assetThumbReady / terrainSnapped / terrainAttached / terrainHeight / docVersion / saveCount / loadCount / loadWarningCount / loadWarnings / loadError / placedCount / dragDropCount / bulkCount / brushStrokes / brushErased / treeLocked / groupLocked / terrainVisible / lightsVisible / componentsVisible / playInstances / playNanite / playStatsReadbacks / playBuildMs / sceneMessage / dropTarget / fps / frameMs / ready` |
| 40 资产管线与导入转换 | `/demo/40-asset-pipeline/` | 资产管线与导入转换：加载 `asset-manifest.json`（`wgsl-component-assets` v1，5 模板 / 10 变体 / 40 文件，gzip）经 `loadPrebakedTemplates` → `ComponentLibrary` → `buildNaniteScene` 渲染预烘焙模板（tree / bush / rock / grass / crystal）；左栏变体卡片（PNG 缩略图、参数哈希、簇 / 三角形、模型原始 / 压缩字节与压缩率）点击切换当前变体；中栏轨道相机、阈值滑杆、自动环绕、性能 HUD；右栏“流式加载 `.wgnm`”（`fetch` + `readNaniteModelStream` 进度条、头解析、粗模与完整段完成时间 / 簇数）与“导入模型”（OBJ 文本框 / 示例 OBJ / `.obj` / `.gltf` / `.glb` 文件 → `parseObjMesh` / `convertGltfToMesh` → 注册导入模板并追加实例、缩略图、下载 `.wgnm`、非法输入报错且场景不变）；WebGPU 走 `NaniteRenderer` GPU 驱动切面，WebGL 2 走 CPU 切面合并树皮 + 叶片 + `InstancedMesh`；HTTP `.gz` 自动解压与 gzip 嗅探；状态 `dataset` 含 `ready / backend / webgpu / templates / variants / manifestVersion / instances / types / clusters / triangles / barkClusters / leafClusters / selectedTemplate / selectedVariantKey / modelBytes / modelGzipBytes / compression / streamState / streamProgress / streamCoarseMs / streamFullMs / streamCoarseClusters / streamFullClusters / streamBytes / streamError / importSource / importError / importBarkTris / importLeafTris / importClusters / importTriangles / importTemplates / importInstances / importModelBytes / importDownloadCount / buildMs / threshold / tau / mode / statsReadbacks / fps / frameMs` |
| 41 应用运行时与大场景 | `/demo/41-runtime-large-scene/` | 应用运行时与大场景（`src/runtime/` + Demo 41）：顶栏场景模板选择（林地 `grove` 76 实例 / 森林 `forest` 1,650 实例 / 草甸 `meadow` 502 实例，均由 `createSceneTemplate` 确定性生成 v2 文档，含贴地组件实例、地形、三灯 + 2048 阴影、线性雾、相机）、后端选择（WebGPU 自动回退 / WebGL 2，或 `?backend=webgl`）、单行状态；中栏 `#viewer-canvas` 经 `mountComponentViewer` 渲染（WebGPU 走 `NaniteRenderer` GPU Compute，WebGL 2 走 `buildCpuCutGeometry` + `InstancedMesh` 降级）+ 性能 HUD（FPS / 帧耗时 / 后端 / 模式 / 实例·变体·类型 / 切面簇与三角形（树皮 / 叶片）/ items / 贡献实例 / 构建耗时 / 统计回读 / tau / 渲染缩放 / 自动画质状态与调整次数）+ 控件条（阈值滑杆 1–8 px、自动画质开关、目标帧率 30 / 45 / 60、手动渲染缩放 0.5–1、自动旋转、阴影）；右栏 ① 场景文档信息（描述 / 模板 / 版本 / 字节 / 实例·变体·模板 / 地形 / 相机）② 自动画质面板（状态 / tau / 缩放 / 调整次数 / 目标帧预算）③ 静态导出（页面标题、运行时脚本地址、`导出静态 HTML` 经 `downloadBlob` 下载 `wgsl-runtime-<id>.html`、`在 iframe 中预览导出页` 并读取 iframe 独立运行时的 `#wgsl-viewer-status` dataset / `__wgslViewerError`）；模板切换走 `viewer.loadDocument` 热替换文档并保留画质状态；`#status` dataset 含 `ready / backend / webgpu / template / docBytes / docVersion / instances / variants / types / clusters / triangles / barkClusters / leafClusters / barkTris / leafTris / items / contributingInstances / mode / tau / autoQuality / targetFps / qualityState / qualityAdjustments / renderScale / fps / frameMs / statsReadbacks / buildMs / autoOrbit / shadow / exportCount / exportBytes / exportFileName / exportError / previewState / previewInstances / previewBackend / previewReady / cameraDistance / width / height` 与 `body.dataset.backend` |

## 包导出

```jsonc
// package.json
{
  "type": "module",
  "main": "./dist/index.js",
  "module": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": { "types": "./dist/index.d.ts", "import": "./dist/index.js" },
    "./three": { "types": "./dist/three/index.d.ts", "import": "./dist/three/index.js" }
  },
  "peerDependencies": { "three": ">=0.187.0" }, // optional
  "files": ["dist", "README.md", "docs"]
}
```

- 核心入口 `wgsl-engine`（`dist/index.js`）不导入 three，无任何运行时依赖；`wgsl-engine/three`（`dist/three/index.js`）把 `three` 及 `three/*` 作为 external，仅当使用适配层时才需要安装 `three`（peerDependency，可选）。
- 仅提供 ESM 产物；类型声明随 `npm run build` 生成（`tsc -p tsconfig.build.json`）。
- 声明文件直接使用全局 WebGPU 类型：TypeScript 7 的 `lib.dom` 已内置，无需额外配置；若使用较旧的 TypeScript，请在 `tsconfig.json` 的 `types` 中加入 `@webgpu/types`。

## 目录结构

```
src/
├─ core/                  # 引擎核心（零依赖）
│  ├─ gpu/                # Engine、RenderTarget、Texture、MipmapGenerator、GpuFrameTimer（时间戳帧计时）
│  ├─ benchmark/          # FrameMetrics（滑动窗口帧时间与 FPS 统计）
│  ├─ math/               # Vec3、Mat4、Color、BoundingSphere、BoundingBox、OBB、BVH、Frustum、quaternion
│  ├─ buffer/             # Geometry（含缓存包围球、包围盒、BVH 与蒙皮顶点缓冲）、createBuffer、primitives/
│  ├─ shader/             # WGSL 编译诊断、uniform 布局单一来源 uniformLayout.ts、instanceCullShader.ts、clusterCutShader.ts
│  ├─ pipeline/           # PipelineCache、管线描述键
│  ├─ material/           # defineMaterial、组装器、内置材质
│  ├─ camera/             # Camera 基类、PerspectiveCamera、OrthographicCamera、OrbitController
│  ├─ animation/          # Timeline、CameraPath、AnimationClip / AnimationMixer（glTF 动画）
│  ├─ scene/              # Object3D、Group、Mesh、InstancedMesh、instanceCulling（CPU 剔除）、ClusterMesh（DAG 切面绘制）、Skeleton、SkinnedMesh、Scene、Light、Fog（距离雾）、collectDrawables、Raycaster
│  ├─ terrain/            # TerrainGeometry（高度图网格 / 抽稀 / 裙边 / 顶点色）、Terrain（分块 LOD、共享几何克隆、Transform 世界查询、射线求交、高度雕刻笔刷）
│  ├─ cluster/            # 离线 Cluster DAG（Morton 叶簇 + 边界锁定 QEM 简化）、.wglmesh 编解码、切面选择 / 合并（clusterDag / wglmesh / clusterCut）、GPU 切面记录打包与统计解码（clusterCulling）
│  ├─ nanite/             # 参照 threejs-nanites：离线树皮 / 叶片 DAG、.wgnm v1 模型（含 decodeNaniteModelPart）、流式解码 stream（NaniteModelStreamDecoder / readNaniteModelStream）、粗模 buildCoarseDagFromNanite、CPU 切面（types / math / simplify / build / coverage / leaves / alpha / cut / model）；gpu/ 打包、实例分块、WGSL 与 NaniteRenderer
│  ├─ post/               # PostProcessing（Bloom / 调色 / FXAA / 自定义 WGSL 全屏 Pass）、全屏着色器
│  ├─ compute/            # ComputeKernel、ComputePass/runCompute、StorageBuffer
│  ├─ offline/            # 离线帧渲染 renderSequence、PNG 编码 encodePng、ZIP 打包 encodeZip / downloadBlob、gzip（gzipBytes / gunzipBytes）
│  ├─ loader/             # glTF/GLB 加载器（glb、gltf、几何/材质转换、类型）
│  ├─ webgl/              # WebGL 2 回退（WebGLRenderer、GLSL 着色器、WebGLPostProcessing、createFallbackRenderer）
│  ├─ pass/               # RenderPass 抽象、encodeScenePass / encodeShadowPass
│  └─ Renderer.ts         # 帧编码与渲染
├─ editor/                # 场景编辑器工具集
│  ├─ CommandHistory.ts   # 撤销/重做命令栈（limit、dispose 回收）
│  ├─ TransformGizmo.ts   # 平移/旋转/缩放 gizmo（命中测试、拖拽、仅平移灯光）
│  ├─ SceneEditor.ts      # 拾取选中、gizmo 拖拽、增删复制、地形雕刻提交、撤销重做、序列化入口
│  ├─ ComponentEditor.ts  # 组件场景控制器：选择 / 多选、拾取、gizmo 代理、事务、刷选 / 擦除、v2 序列化、adoptScene
│  └─ sceneDocument.ts    # 场景文档 serializeScene / deserializeScene（版本 1 / 2，v2 组件节点）
├─ components/            # 组件素材库层（模板注册、参数 Schema、变体缓存、缩略图、地形贴合散布、场景运行时组装）
│  ├─ types.ts            # ComponentTemplate / ParamSpec / ComponentInstance / ComponentBuildResult / ComponentScene
│  ├─ params.ts           # 参数规范化、规范排序 FNV-1a 哈希、颜色转换
│  ├─ library.ts          # ComponentLibrary、createComponentTextureArrays、buildNaniteScene
│  ├─ thumbnail.ts        # 纯 CPU 正交投影缩略图 renderComponentThumbnail（固定切面 / 面法线明暗 / 叶片 alpha 混合）
│  ├─ scatter.ts          # 地形高度采样 / 实例贴地、确定性种子随机散布 scatterPlacements / scatterComponentInstances
│  ├─ runtime.ts          # buildRuntimeScene：场景文档反序列化 + 版本警告 + 组件场景 / 纹理 / NaniteRenderer + destroy()
│  ├─ procedural.ts       # 确定性随机 componentRng、3D 值噪声 / fbm3、向量与 addTube 管状网格、染色 / 颗粒 / 叶片卡片纹理基底
│  ├─ assets.ts           # 资产包：manifest 格式 / 类型、fnv1aHex、bakeComponentAssets、serializeComponentAssetManifest、loadPrebakedTemplates
│  ├─ rock.ts / bush.ts / grass.ts  # 参数化岩石 / 灌木 / 草模板（params / 默认值 / ParamSpec / 几何 / 纹理 / 缓存）
│  ├─ import/             # 模型导入：mesh（ImportedMesh / finalizeImportedMesh / 平滑法线）、obj（parseObjMesh）、gltf（convertGltfToMesh）、component（createImportedComponentTemplate / buildImportedComponent / buildImportedModel）、index
│  ├─ tree/               # 参数化树模板：params（TreeParams / TREE_PARAM_SPECS）、geometry、textures、template（buildTreeComponent / buildTreeModel / treeComponent）
│  └─ index.ts            # 汇总导出
├─ runtime/               # 应用运行时层（独立运行时查看器、自动画质、场景模板、CPU 切面回退、静态导出）
│  ├─ quality.ts          # AutoQualityController（帧耗时窗口、目标帧预算、tau / renderScale 闭环降档与恢复、冷却与迟滞）
│  ├─ cpuFallback.ts      # CPU_FALLBACK_ERROR_PER_PIXEL / cpuErrorForThreshold / averageTextureColor / buildCpuCutGeometry（WebGL 2 切面回退）
│  ├─ library.ts          # BUILTIN_COMPONENT_TEMPLATES / createDefaultComponentLibrary（tree / rock / bush / grass）
│  ├─ sceneTemplates.ts   # SCENE_TEMPLATE_IDS / SCENE_TEMPLATE_INFO / createSceneTemplate（grove / forest / meadow 确定性 v2 文档）
│  ├─ viewer.ts           # mountComponentViewer（WebGPU NaniteRenderer / WebGL 2 CPU 切面 InstancedMesh、自动画质、渲染缩放、统计回读、loadDocument 热替换）
│  ├─ staticExport.ts     # exportStaticViewerHtml（单文件静态查看器 HTML）、STATIC_VIEWER_CANVAS_ID / STATIC_VIEWER_STATUS_ID
│  └─ index.ts            # 汇总导出并接入 src/index.ts
├─ materials/wgsl/        # 双端复用的纯 WGSL 材质函数（含 normalMap.wgsl、pbr.wgsl）
├─ three/                 # three.js 适配层（通道 A 渲染桥 + 通道 B 材质）
└─ index.ts               # 核心入口
demo/                     # 41 个可交互浏览器演示
tests/                    # vitest 单元测试（含 gpu-instancing / cluster-dag / gpu-cluster-cut / nanite-dag / nanite-model / nanite-gpu / components / components-runtime / component-editor / asset-pipeline / runtime-viewer / scene-document / transform-gizmo / scene-editor）
scripts/                  # 离线工具（build-wglmesh.mjs 生成 demo 32–36 的 knot / orb / ring .wglmesh；build-nanite-model.mjs 经 naniteModelBuilder.ts 调用 src/components/tree 生成 demo 37 的 tree.wgnm；build-assets.mjs（npm run build:assets）经 assetPipeline.ts 烘焙 demo 40 资产包 asset-manifest.json + assets/*；convert-model.mjs（npm run convert:model -- <input> <output.wgnm>）单模型转换）
docs/architecture.md      # 架构方案与现状评估
docs/video-pipeline.md    # 视频影片出片管线方案与阶段状态
docs/component-platform.md # 组件素材库 / 专业场景编辑器 / 应用产出三层架构与 M36–M40 路线
```

## 测试

- `npm test`：vitest 在 Node 环境下运行，覆盖数学库（含 `Mat4.invert`、透视/正交投影、包围球与 AABB 包围盒变换及射线求交、视锥平面提取与球体 / AABB 相交）、几何与缓冲（含 UV、缓存包围球与包围盒）、材质组装与契约（含贴图/法线映射/透明状态/阴影采样/实例化顶点阶段/渲染状态默认值与覆盖/自定义混合 `blend` 覆盖与预设解析/深度偏置与有限数校验/模板状态合并与字节字段校验/背面法线翻转/点光源与聚光声明、目标/方向归一化、距离衰减与光锥公式、`angle`/`penumbra`/`range`/`decay` 校验、`PointLight`/`SpotLight` 路由与移除）、WGSL 诊断、管线缓存、相机/轨道控制（`Camera` 基类视图投影、正交投影与 zoom、正交滚轮缩放/平移/旋转）、场景图（`Object3D`/`Group`/`Scene` 层级、`name` 与 `visible`、重挂载与环检测、世界矩阵递归合成、`traverse`、变换脏标记与 `TransformStats`、重挂载/摘除/显式父矩阵刷新、`Scene.destroy()` 资源释放）、包围体（`Geometry` / `Mesh` / `InstancedMesh` 本地包围球与本地/世界 AABB）、视锥剔除（透视/正交/zoom、AABB 与球体）、射线拾取（`Raycaster` 透视/正交 `setFromCamera`、双面三角形求交、`near` / `far` 裁剪与最近命中排序、`near=0` / `far=Infinity` 边界、嵌套 `Group` 世界矩阵、非递归、`visible` 跳过、`InstancedMesh` 逐实例命中与每实例旋转/`setCount`/隐藏）、`Engine`、`RenderTarget`、`Texture`（含 mipmap 级数推导、`mipmapFilter` / `maxAnisotropy` 生效条件与设备上限钳制、`fromSource` 与设备无关保留请求值）、`MipmapGenerator`（WGSL/绑定组/管线布局、逐级 `baseMipLevel` 视图切片与 Pass 编码）、`Renderer` 目标渲染/格式分桶管线缓存/贴图绑定与动态重绑/贴图 mipmap 懒生成（按需 Pass、独立提交顺序、同贴图只生成一次、`normalMap` 同样生成）/透明排序与混合管线变体（含混合模式、自定义混合因子/方程、剔除、绕序与深度比较管线变体，深度偏置字段仅在非零时写入并按偏置缓存、模板 `stencilFront`/`stencilBack` 与掩码写入管线、模板清空与 `setStencilReference` 仅在参考值变化时调用）/阴影深度 Pass 与阴影图重建（含逐材质剔除与绕序阴影管线）/实例化绘制与阴影 Pass 缓存/视锥剔除统计与运行时开关/`frustumCulled`/隐藏子树跳过主 Pass 与阴影 Pass/AABB 裁剪与球体裁剪差异/嵌套 `Group` 世界矩阵与透明排序/实例化包围球剔除/阴影 Pass 按光源视锥独立剔除（`shadowDrawn`/`shadowCulled` 与 `frustumCulled`/`frustumCulling` 联动）、`Renderer.destroy()` 释放自有 uniform 缓冲与纹理、点光源/聚光帧 uniform 打包（位置/范围、颜色/衰减、聚光方向/cosOuter/cosInner、未用槽位清零、移除光源后清零、可变方向归一化与极值钳制、三类光源独立计数与各自超限警告一次）、`InstancedMesh` 布局/矩阵/颜色/上传、后处理链（默认 HDR 目标与 Pass 顺序、uniform 参数、选项与运行时改写、迭代数钳制、关闭回退、离屏目标尺寸变化与绑定组重建、合成管线按格式缓存、资源释放、全屏着色器源码）、glTF 加载（GLB 解析与错误、accessor 读取/归一化/byteStride 与边界检查、交错顶点布局与法线计算、PBR→`PbrMaterial`/unlit/BLEND 材质映射、节点层级世界变换烘焙与共享几何缓存、`.gltf` 外部资源与自定义 fetch/decodeImage/createMaterial、资源生命周期、`Mat4.decompose` 往返与万向锁）、计算着色器（`ComputeKernel` 编译诊断/自动与显式布局/绑定组、`ComputePass` 多步分发与提交校验、`runCompute` 工作组分发、`StorageBuffer` 初始化/对齐/写入/暂存回读/销毁）、three 材质（含贴图、透明与渲染状态映射）与纹理桥、WebGL 回退（`WebGLRenderer` 着色器源码与材质类型映射、`device: null` 资源、GLSL uniform/状态/裁剪空间 Z 修正、透明排序与混合、逐材质剔除/绕序/混合/深度状态与阴影 Pass 剔除、自定义混合因子与方程映射到 `blendFuncSeparate`/`blendEquationSeparate`、深度偏置映射到 `POLYGON_OFFSET_FILL`/`polygonOffset`、模板状态逐材质映射与清屏/帧末恢复、`stencil: true` 上下文属性、实例化绘制与上传、WebGL 纹理上传与采样参数/`flipY`/`generateMipmap` 与 `*_MIPMAP_*` 最小过滤映射/`EXT_texture_filter_anisotropic` 钳制与缺失降级、比较阴影 Pass 与重建、灯光与自定义材质降级警告、点/聚光 uniform 数组上传与超限警告一次、`resizeToDisplaySize`、资源释放、`createFallbackRenderer` 自动/强制/双重失败路径、WebGL 侧视锥剔除统计/运行时开关/隐藏子树/AABB 裁剪/嵌套层级与正交相机/阴影 Pass 光源视锥剔除与变换脏标记统计）、离线帧渲染与导出（`renderSequence` 固定步长时序 `frame/time/delta/progress`、`duration`/`frames`/`startTime` 组合、`onFrame` 早于渲染与 `onCapturedFrame` 异步背压顺序、`AbortSignal` 提前结束时保留已捕获帧并恢复画布、参数校验、WebGL 侧临时画布尺寸与 `readPixels` Y 翻转、WebGPU 侧内部目标创建/销毁与外部目标复用/尺寸不匹配校验、`Renderer.readRenderTarget` 的 256 字节行对齐、去填充、BGRA 交换、sRGB 不交换、非 8-bit 格式报错与缓冲释放、`encodePng` 的签名/IHDR/CRC/zlib 解压后扫描行逐字节校验与参数校验）、时间轴与相机路径（内置缓动曲线端点/钳制/自定义函数与未知名称报错、`Timeline` 标量与 Vec3 轨道线性/逐关键帧缓动/默认缓动插值、首尾外保持与单关键帧、`clamp`/`loop`/`ping-pong` 及负时间映射、幂等与跳转回放、多轨道 `duration` 与 `clear`、参数校验；`CameraPath` 两关键帧匀速直线、三关键帧 Catmull-Rom 样条精确过点与切线对称、`direction` 归一化写入 `target = position + direction`、`up` 默认重置/样条归一化、`fov` 仅写透视相机与 `zoom` 仅写正交相机、`cut` 硬切含同时间切点与间隔切点、`shotCount`/`shotIndexAt`、逐关键帧缓动、各类非法关键帧与镜头一致性校验）、画质强化（`PostProcessing` 默认 FXAA 链与链目标乒乓、FXAA 运行时开关回退直出、暗角/颗粒/对比度/饱和度/色调打包与钳制、非有限值回退、`time` 颗粒种子、离屏 `RenderTarget` 链与尺寸变化重建、`prepare()` 前置校验；自定义 Pass 校验（空 WGSL / 超 16 参数 / 非有限参数）、按加入顺序链式执行与乒乓、uniform 每帧重读、管线缓存跨帧复用、移除/清空销毁缓冲并恢复直出链路、与离屏目标组合；FXAA 与自定义接口/合成着色器源码断言（精确 sRGB 分段曲线、不含 `1.0 / 2.2` 近似、调色顺序）；WGSL 与 GLSL 材质着色器的线性解码/输出编码、PCF 3×3 九 tap 与硬阴影单 tap 分支、`renderParams` 阴影半径/纹素大小/线性标志打包与 `shadowSoftness` 钳制（0..4、非有限回退 0）；`WebGLRenderer` 运行时 `colorSpace` 切换与非法值报错、`createFallbackRenderer` 透传 `colorSpace` 与非法值报错）、PBR 材质与 MSAA（`PbrMaterial` 16 float 材质 uniforms 与 `pbr.wgsl` 契约、`pbrAmbientFunction` / `pbrLightFunction` 优先与旧签名包装、glTF → `PbrMaterial` 映射与双面/透明/自发光强度、WebGL PBR 着色器函数与贴图单元 3/4/5；`Renderer` msaa 1/4 校验与默认值、4× 颜色/深度目标创建与复用、主 Pass `storeOp: 'discard'` + `resolveTarget`（画布 / `RenderTarget` / 后处理链目标）、管线 `multisample.count`、尺寸变化重建与 `destroy()` 释放、msaa 1 无额外目标与直写路径；`createFallbackRenderer` 仅在显式 `msaa` 时映射 WebGL 上下文 `antialias` 与非法值报错；three 适配层 PBR 定义、点光/聚光 TSL 衰减、自定义混合因子/方程、模板函数/操作与 `polygonOffset` 深度偏置映射）、ZIP 导出降级（`encodeZip` 本地头/中央目录/EOCD 字段与 CRC32 校验向量、空归档与空文件名报错、`downloadBlob` 触发下载与延迟 `revokeObjectURL`）、点光源/聚光阴影与 WebGL 内置后处理（`PointLight` / `SpotLight` 阴影选项默认值与 `castShadow` 仅首盏生效、点光立方体六面矩阵与近远裁面、主轴选面与轴向参考深度公式、聚光透视阴影矩阵与 WebGL `convertClipZToGL`、WGSL 与 GLSL 着色器的 `samplePointShadow` / `sampleSpotShadow` 层选择与 PCF 9-tap、WebGL 6 层深度数组纹理创建与逐层绑定清除、`WebGLPostProcessing` 选项默认值 / 迭代数钳制 / HDR 与 LDR 目标格式 / 合成参数打包 / 关闭回退 / 尺寸变化重建 / 销毁、WebGL 渲染器经链离屏场景 framebuffer 渲染并合成输出、`createFallbackRenderer` 透传 `postProcessing`）、glTF 骨骼动画与蒙皮（四元数 `slerpQuaternion` 短弧/取反/退化与 `quaternionToEulerXYZ` 万向锁、`Skeleton` 128 关节上限校验与 `jointMatrices = world × inverseBind`、`SkinnedMesh` 默认不剔除与投射阴影、`Geometry.skinData` 长度校验/`skinBuffer` 上传/`skinLayout`/销毁、glTF `JOINTS_0` + `WEIGHTS_0` 读取与权重归一化及零权重回退、`AnimationClip` 的 STEP / LINEAR / CUBICSPLINE（Hermite 切线、旋转归一化）采样与轨道校验、`AnimationMixer` 的 once / repeat / pingpong / 负时间 / 速度 / 空片段、glTF `skins` 与 `animations` 加载及 IBM 数量/关节越界/缺失属性/非法插值/输出类型与长度等错误路径、WebGPU 蒙皮主 Pass 与阴影 Pass 管线/绑定组/顶点缓冲/关节 uniform 上传与跨帧复用、WebGL 2 蒙皮 GLSL 源码/属性指针/`uJointMatrices` 上传与阴影绘制）、OBB / BVH 与 RenderPass / uniform 布局（`OBB` 拟合、矩阵变换、空盒、点/球/盒/OBB 相交、射线 slab、`toBoundingBox`、`Frustum.intersectsOBB` 紧致度与 `Mesh.getWorldOBB`、Renderer 旋转盒 OBB 剔除统计；`BVH` 与暴力参考在 250 条随机射线上逐条比对 faceIndex / distance、单三角形 near / far / 非归一化方向 / 背面规则、包围盒背面、空几何与 `Geometry.computeBVH()` 缓存；`buildUniformLayout` 三份内置布局精确偏移与 floats / bytes、槽位打包、自定义布局、重复字段与不支持类型报错、WGSL struct 文本、材质与阴影着色器声明、GLSL 声明与 `Material` 按布局偏移打包；`RenderPass` 基类默认值、构造项 / `addPass` / `removePass` 与去重、空或禁用 pass 不编码、A→B 顺序共享 `wgsl-engine:passes` 编码器并位于场景绘制之后、单次提交计数、共享 context、`RenderTarget` 上下文、`renderFrame` 不触发 pass）、地形与距离雾（`Fog` 默认值与所有校验错误、线性 / 指数平方 / 关闭三种帧 uniform 打包与移除 `scene.fog` 清零、`material.fog` 开关写入 `pbrParams.w`、WGSL 与 GLSL `applyFog` 源码契约；`createTerrainGeometry` 平面网格精确坐标/UV/法线/绕序、斜坡高度场法线方向、裙边顶点/索引/法线、`step` 抽稀与子区域范围、全部参数校验错误；`Terrain` 分块与 LOD 网格构建、三角形数含裙边（64/24/10）、相机位置驱动 `lodCounts` / `activeTriangles` 与可见性（近处 LOD0、远处 LOD2、混合、关闭 LOD 强制最高精度）、平移后世界 AABB 距离、`getHeightAt` 双线性与边界钳制、`Raycaster` 命中可见 LOD 网格、`destroy()` 释放与统计清零、GPU 缓冲上传）、地形复制 / Transport 变换与雕刻编辑（`Geometry.updateVertices` 原地刷新、WebGPU 缓冲写入、WebGL `bufferSubData` 与版本失效、长度不匹配报错；`Terrain.clone` 共享几何引用计数 / 高度副本 / 布局校验 / 写时复制分离 / 引用归零销毁 / 装饰子节点移除；`setTransform`、`getWorldBounds`（含父级变换与笔刷后高度范围）、`getWorldHeightAt`（平移 / 绕 Y 旋转 / 缩放 / 父级）、`raycast`（平面 / 峰顶 / 偏移 / 斜射 / 未命中 / 变换后 / 雕刻后）；`setHeights` 校验与原地重建、`applyBrush` 四种模式的衰减 / 平滑 3×3 均值 / 压平目标高度 / 非法参数 / 仅重建重叠分块（按 `Geometry.version` 判定）/ 共享几何分离 / `destroy()` 幂等；`OrbitController.enabled` 禁用拖拽但保留滚轮缩放与重新启用开关）、整场景编辑器（`CommandHistory` 的回滚 / 截断 / 超限销毁 / 非法 limit 校验与 `clear` 释放；`TransformGizmo` 平移 / 旋转 / 缩放命中测试与拖拽、灯光仅平移、模式支持与可见性更新；`SceneEditor` 拾取选中断言 helper 与不可见节点跳过、变换命令、添加 / 删除 / 复制对象与灯光、地形相邻复制共享几何、雕刻高度提交、撤销重做、helper 管理、序列化与销毁；`sceneDocument` 材质与渲染状态 / primitive 几何 / 灯光 / 雾 / 相机 / 地形高度 base64 与调色板 id 往返、版本与字段校验错误、`InstancedMesh` 与 `SkinnedMesh` 拒绝；`quaternionFromEulerXYZ` 与 `Mat4.compose` 欧拉角一致性）、GPU 实例剔除与帧计时（`Frustum.copyPlanesTo` 与 `intersectsSphere` 一致性、`cullInstances` 压缩与参数校验、`InstancedMeshOptions.gpuCulling` 默认与切换、`FrameMetrics` 滑动窗口与重置、`GpuFrameTimer` 纳秒转毫秒 / 无阴影无 Pass 路径 / 槽位耗尽 / 销毁、`Renderer` GPU 剔除管线与 bind group / 可见缓冲与 indirect args / `readInstanceCullingStats` 模拟回读 / 关闭回退 / 视锥剔除关闭跳过 / 重新开启复用管线、阴影用原始实例缓冲而主 Pass 间接绘制且 compute 先于 render pass、超 `maxStorageBufferBindingSize` 抛错、`Renderer` 时间戳标记与缺少特性警告、`Engine` 请求 `timestamp-query` 特性逻辑、WebGL 2 CPU 压缩上传与统计 / 全量回退 / 全部剔除不绘制）、离线 Cluster DAG（`buildClusterDag` 的叶簇数量、多级层次结构、切片连续与索引越界、包围体与父子关系、父簇三角形数上限与误差非负、确定性构建与 `.wglmesh` 往返逐字段相等、单簇与 `branchingFactor: 3` 无单子节点父簇、非法参数报错；`encodeWglMesh` / `decodeWglMesh` 头字段 / 往返 / 截断 / 尾随字节 / 魔数 / 版本 / 非法元数据；`selectClusterCut` 近距离叶簇与远距离粗簇、`Vec3` 输入与参数校验、视锥剔除与空切面、`buildClusterCut` 校验、`assembleClusterCut` 索引重基与逐簇颜色覆盖；`ClusterMesh` 默认切面 / `setClusterIds` / `updateCut` / `updateForCamera` 变换与视锥 / 空切面 / 参数校验；`ScenePass` / `ShadowPass` 逐簇索引绘制编码与空切面跳过；`InstancedMesh.computeBoundingSphere` 对非原点本地几何中心与缩放实例的包围球偏移）、GPU 驱动 Cluster 切面（`packClusterRecords` 记录 64 字节布局与父子 / 层级编码、`decodeClusterCullingStats` 总量 / 层级计数与钳制、`CLUSTER_CUT_WGSL` 常量与源码契约、`ClusterMesh.gpuDriven` 默认 / 构造 / 运行时切换、`ScenePass` / `ShadowPass` 在 CPU 切面为空时按 20 字节偏移逐簇 `drawIndexedIndirect`、`Renderer` 切面管线与 bind group / 工作组分发与 uniform 载荷（视锥平面、世界矩阵、本地相机、`projectionScale`、阈值、世界缩放、簇数与 `useFrustum`）/ 统计清零 / 逐簇间接绘制 / `readClusterCullingStats` 回读解码 / 世界矩阵更新 / `gpuDriven=false` 回退 CPU / 关闭 `frustumCulling` 仍运行且跳过视锥 / 阴影 Pass 间接绘制顺序 / 超存储上限与非法阈值 `RangeError` / `destroy()` 释放 4 个簇缓冲）、组件素材库（`tests/components.test.ts` 14 例：树参数默认值与范围、`ParamSpec` 规范化 / 取整 / 颜色与种子、覆盖参数清洗、确定性种子、默认与参数变化后的几何统计、纯染色复用同一 DAG 与掩码保持、`.wgnm` 往返、库注册校验 / 缓存命中 / 颜色变体 / LRU 淘汰、`buildNaniteScene` 变体分组去重 / 类型与纹理层映射 / 实例打包 / `rendererOptions` / 纹理层数校验 / 空场景 / 64 类型上限构建前报错）、动态场景与场景文档 v2（`tests/nanite-gpu.test.ts` 12 float 实例布局 / 指定与默认 tint / `packNaniteInstances` 重打包与类型及 tint 校验；`tests/scene-document.test.ts` v2 组件节点往返与深拷贝、v1 兼容、组 / 节点内嵌套组件收集、版本 3 拒绝、组件字段 / 参数 / 标签 / tint / 缩进非法错误；`tests/components-runtime.test.ts` 13 例：地形采样回调与对象、位置与实例贴地、`scatterPlacements` 确定性 / 圆环范围 / 最小间距拒绝采样 / 缩放与朝向 / tint 与抖动 / 地形贴合 / 选项校验、`scatterComponentInstances` 模板校验 / 参数变体轮转 / id 与名称 / 标签与 tint、`buildRuntimeScene` 场景与组件场景组装 / 纹理尺寸 / 版本不匹配警告 / v1 无组件 / 幂等销毁）、专业场景编辑器（`tests/component-editor.test.ts` 14 例：缩略图确定性 RGBA / 背景 / 尺寸选项与 `size` / `error` 校验；放置贴地实例与撤销重做；单选 / Ctrl 切换 / Shift 区间 / 全选与 gizmo 代理挂载；单选与多选检查器变换增量；gizmo 代理平移 / 缩放拖拽提交单条命令并同步代理；选中贴地与失效选择清理；稀疏参数覆盖与实时预览事务；染色 / 改名 / 复制 / 删除与撤销；`scatterAt` 确定性贴地散布与单条批量撤销；`live` 刷选 / 擦除提交为单条撤销命令；沿相机射线按变体包围盒近似拾取；v2 组件序列化排除 helper 与 `adoptScene`；`setInstances` 整体替换为单条可撤销编辑）、资产管线与导入转换（`tests/asset-pipeline.test.ts` 30 例：`gzipBytes` / `gunzipBytes` 往返 / 魔数 / 非法输入；`parseObjMesh` 四边形扇形三角化 / 名称与 UV 法线 / 负索引 / 各类面格式 / bytes 输入 / 缺法线平滑 / 非法错误；`convertGltfToMesh` data-URI 三角与提示色 / 层级 TRS 非均匀缩放法线与 matrix / 负行列式绕序 / MASK 与 BLEND 叶片卡片及 `leafAlphaMode: false` / 非索引与 GLB / `resolveBuffer` / 畸形输入与仅叶片无树皮错误；导入组件模板颜色参数与 DAG 复用 / `.wgnm` 往返 / 叶片 alpha / 非法 id 与颜色 options；rock / bush / grass 参数 Schema、默认值与钳制、确定性、几何缓存与染色复用、叶片掩码与 `ComponentLibrary` 多类型场景；资产包烘焙 manifest / 哈希 / PNG 签名 / 颜色变体模型哈希一致 / 预烘焙命中与缺失 / 异步读取与 gzip / 损坏截断重复键与格式版本错误 / 非法烘焙请求；`NaniteModelStreamDecoder` / `readNaniteModelStream` 逐字节与分块 / 粗模先于完整 / 截断空输入坏魔数坏版本 / 完成后再 push）、应用运行时（`tests/runtime-viewer.test.ts` 19 例：`AutoQualityController` 稳态 / 超预算先升 `tau` 再降 `renderScale` / 欠载先升 `renderScale` 再降 `tau` / 上下限钳制 / 冷却与迟滞 / 禁用与重置 / 非法选项英文错误；`cpuErrorForThreshold`、`averageTextureColor`、`buildCpuCutGeometry` 确定性、统计与 `dagCut` 一致、顶点色烘焙与非法输入；三场景模板结构 / 确定性 / `deserializeScene` 可读 / 种子影响布局 / 未知 id 报错；`exportStaticViewerHtml` 内嵌 JSON 往返、`<` 与 `</script>` 转义、标题 / 脚本地址 / 开关写入、缺文档报错；`createDefaultComponentLibrary` 注册 4 内置模板且不重复、自定义覆盖）（55 个测试文件 / 670 个用例）。
- 浏览器验收：每个 demo 在独立验证后保留，需手动用支持 WebGPU 的浏览器通过 Vite 访问；demo 13 额外验证了强制 WebGL 2 与禁用 `navigator.gpu` 后的自动回退；demo 14 验证了层级动画、剔除开关（关：全部 162 个网格绘制、0 剔除；开：初始 AABB 裁剪后 145 绘制 / 17 剔除，随缩放/环绕/正交 zoom 增加剔除数）、透视/正交相机切换与正交滚轮缩放/平移、resize；demo 15 在 WebGPU 与 WebGL 2 两个后端验证了 `cullMode: none / back / front` 与 `frontFace: cw` 切换、`blendMode: normal / additive / multiply` 切换、`depthCompare: always` 切换、双面受光与轨道交互，控件切换与状态栏一致且无控制台错误；demo 16 在 WebGPU 与 WebGL 2 两个后端通过真实画布点击验证了射线拾取（展台方块/球体、层级组顶球、`InstancedMesh` 逐实例返回 `instanceId` 与各自 AABB，空处取消、状态栏含面索引/距离/命中点/AABB）、隐藏/恢复（`visible=false` 后可见网格 10 / 11、绘制数减少、同位置不再拾取，`show-all` 恢复后重新可拾取）、视锥剔除开关（旋转缩放后剔除 > 0，关闭后剔除 0 且绘制数增加，重新开启恢复）、透视/正交相机切换与正交拾取，控件切换与状态栏一致且无控制台错误；demo 17 在 WebGPU 与 WebGL 2 两个后端验证了变换脏标记（动画运行时仅 5 个动态子树节点更新、48 个静态对象跳过；关闭动画后更新 0 / 全部跳过）、阴影 Pass 视锥剔除（开启剔除时主 Pass 绘制 49 / 剔除 2、阴影 Pass 绘制 42 / 剔除 8；关闭后主 Pass 51 / 0、阴影 Pass 50 / 0，光源视锥外 8 个远处方块被剔除）、"销毁并重建场景" 连续点击后场景正常重建且渲染一致（每次释放 11 项场景资源），两后端截图一致且回归 demo 01–16 全部无错误；demo 18 在 WebGPU 与 WebGL 2 两个后端验证了 `none / trilinear / aniso4 / aniso16` 四种采样模式切换（状态栏 mip 级别 1 / 8、有效各向异性 ×1 / ×4 / ×16、设备上限 ×16，两后端一致），截图确认无 mipmap 时远处地面出现摩尔纹、三线性 mipmap 远处平滑模糊、16× 各向异性下斜视棋盘保持清晰，控件切换无控制台错误且回归 demo 01–17 全部无错误；demo 19 在 WebGPU 与 WebGL 2 两个后端验证了 `screen / darken / lighten / subtract` 四种自定义混合切换（状态栏显示对应混合方程与 transparent 标记，截图确认滤色提亮、变暗取最小、变亮取最大、相减变暗的叠加差异）、深度偏置开关（开启时共面叠加层随底板正确显示，关闭时出现 z-fighting 条纹或被遮挡，两后端表现不同但状态栏一致）、模板裁剪开关（开启时叠加层仅绘制在球体轮廓内，关闭后整片方块覆盖球体）、轨道拖拽交互，控件切换与状态栏一致、两后端截图一致且回归 demo 01–19 全部无错误；demo 20 在 WebGPU 与 WebGL 2 两个后端验证了两个环绕点光源的距离衰减（远处地面光斑平滑收敛到 0，青色/暖橙光池随光源移动）与扫动聚光的光锥平滑衰减（地面暖白光斑边缘柔化、光斑随方向扫动），点光源 / 聚光 / 动画开关（关闭后对应光源与标记移除、网格数 11 → 9 / 10 / 8，动画暂停后光源位置保持不变）、轨道拖拽与滚轮缩放，状态栏光源参数与画布尺寸一致、两后端截图一致且回归 demo 01–20 全部无错误；demo 21 在 WebGPU 与 WebGL 2 两个后端验证了预览动画推进、暂停动画后的单帧导出（1280×720 PNG，文件头/IHDR/CRC/zlib 解压扫描行逐字节校验通过，重复导出 sha256 完全一致，WebGPU 148,774 字节 / WebGL 162,692 字节）与序列导出（经模拟 `showDirectoryPicker` 捕获 48 个文件 `frame_00000.png`…`frame_00047.png`，均为 640×360 PNG，首末帧不同且画面正确、重复两次导出 48 帧哈希完全一致，单次耗时约 1.5–1.8 s），导出结束后预览画布恢复 800×450、按钮恢复可用、动画继续，状态栏进度/字节数/目录/用时正确，两后端导出画面一致且无控制台错误，并回归 demo 01–21（含 13/15/16/17/18/19/20/21 的 `?backend=webgl`）全部通过；demo 22 在 WebGPU 与 WebGL 2 两个后端验证了 6 秒循环预览（时间轴 `t` 推进、3 秒处镜头 1/2 切到 2/2 且状态栏同步）、暂停动画后时间冻结、单帧导出（1280×720 PNG，独立 CRC/zlib 逐字节校验通过，重复导出 sha256 一致，WebGPU 110,142 字节 / WebGL 112,038 字节）与序列导出（经模拟 `showDirectoryPicker` 捕获 72 个文件 `frame_00000.png`…`frame_00071.png`，抽样 0/35/36/71 帧均为 640×360 合法 PNG，72 帧全部互异，第 35 帧（镜头 A 近景）与第 36 帧（切镜后镜头 B 广角）画面明显不同且与预览一致，重复两次导出 72 帧 sha256 完全一致，单次约 1.2–1.4 s），导出后画布恢复 800×450、按钮恢复可用、预览时间不变，关闭相机路径切回自由轨道并拖拽旋转后再开启相机路径恢复镜头驱动，两后端画面一致且无控制台错误，并回归 demo 01–22（含 13/15/16/17/18/19/20/21/22 的 `?backend=webgl`）全部通过；demo 23 在 WebGPU 与 WebGL 2 两个后端验证了状态栏与 `dataset` 标记（`backend` / `post` / `fxaa` / `custom` / `softness` / `linear` / `exportState` / `ready`）、FXAA 与自定义锐化 Pass 开关（`post.customPasses` 实时增删，截图确认锐化后棋盘与物体边缘更锐利）、暗角/颗粒/对比度/饱和度/暖色调实时调节及复位、线性色彩流程切换（截图确认线性流程下整体对比与饱和度明显变化）、`shadowSoftness` 2.5 ↔ 0 切换（截图确认软阴影半影与硬阴影边缘差异）、轨道拖拽；暂停动画后单帧导出（1280×720 PNG，PNG 签名/IHDR 校验通过，重复导出 sha256 完全一致（WebGPU `15ee6d0f6abbaafd`，2,058,183 字节 / WebGL `6f9e99428eaf45d9`，337,888 字节），开启自定义锐化 Pass 后导出画面不同（2,204,565 字节），WebGPU 与 WebGL 导出画面不同）；WebGL 2 下运行内置后处理链（Bloom / ACES / 调色 / FXAA），仅自定义锐化 Pass 勾选框置灰并提示“自定义锐化仅 WebGPU”，线性流程与软阴影开关仍生效；两后端均无控制台错误，并回归 demo 01–23（含 13/15/16/17/18/19/20/21/22/23 的 `?backend=webgl`）全部通过；demo 24 在 `WebGPU 1× / WebGPU 4× / WebGL 2 1× / WebGL 2 4×` 四种组合下验证了 PBR 外观（电介质散射、金银铬金属反射、棋盘 `metallicRoughnessMap`、自发光球与金属方块）、粗糙度滑杆实时调节（`dataset.roughness` 同步为 `0.90`）、MSAA 4× 几何边缘抗锯齿（WebGPU 解析目标生效、WebGL 上下文 `antialias`）、暂停动画与控件切换无控制台错误；demo 21 与 demo 22 额外验证了移除 `showDirectoryPicker` 时的 ZIP 降级导出（WebGPU 与 WebGL 2 双后端：demo 21 生成 `wgsl-engine-sequence.zip` 含 48 个 store-only PNG 条目，WebGPU 2,605,800 字节 / WebGL 2,678,001 字节；demo 22 生成 `wgsl-engine-timeline.zip` 含 72 个唯一 PNG 条目，WebGPU 3,755,057 字节 / WebGL 3,883,547 字节；逐条校验方法为 store、条目名 `frame_00000.png` 连续递增、PNG 签名、中央目录偏移与状态栏帧数一致），并回归 demo 01–24（含 13/15/16/17/18/19/20/21/22/23/24 的 `?backend=webgl`）全部通过；demo 25 在 WebGPU 与 WebGL 2 两个后端验证了聚光透视阴影（立柱、木箱与环绕球在地面的投影）、点光立方体六面阴影（木箱 / 立柱朝点光面正常受光、地面橙色光斑与背光面阴影正确，轴向参考深度修正后无自阴影与斜向接缝）、`#point-shadow-toggle` / `#spot-shadow-toggle` / `#dir-shadow-toggle` 开关（状态栏与 `dataset` 的 `spotShadow` / `pointShadow` / `dirShadow` 同步）、`#soft-shadow-toggle` 切换 PCF 软 / 硬阴影、`#post-toggle` / `#fxaa-toggle` / Bloom / 暗角 / 颗粒控件（WebGL 2 与 WebGPU 均运行内置后处理链，状态栏显示 `后处理：Bloom + FXAA`）、暂停动画与后端切换，两后端截图一致且无控制台错误，并回归 demo 01–25（含 13/15/16/17/18/19/20/21/22/23/24 与 25 的 `?backend=webgl`）全部通过；demo 26 在 WebGPU 与 WebGL 2 两个后端验证了 `robot.glb` 加载（网格 9 / 蒙皮 9 / 三角形 1064 / 关节 8，状态栏与 `dataset` 同步）、`wave` 动画播放（时间推进，手臂挥动、天线摆动、躯干 CUBICSPLINE 起伏，截图确认蒙皮姿态与地面阴影正确）、切换到 `spin`（时间归零后继续推进，root 整圈旋转 + 双峰摆动）、暂停后时间冻结、`pingpong` 循环与 1.5× 速度生效、天线杆跨关节混合权重形变正常；WebGPU 无控制台错误，WebGL 2 仅有一条既有的 glTF PBR 材质近似 Lambert 警告，画面与 WebGPU 基本一致，并回归 demo 01–26（含 13/15/16/17/18/19/20/21/22/23/24/25 与 26 的 `?backend=webgl`）全部通过；demo 27 在 WebGPU 与 WebGL 2 两个后端验证了 OBB 视锥剔除（默认 38 绘制 / 15 剔除，OBB 剔除 15 个 / AABB 仅 14 个；关闭剔除后 53 绘制 / 0 剔除，重新开启恢复 38 / 15）、BVH 球体拾取（2047 节点 / 2976 三角形，自动居中与关闭自动后移动指针拾取均命中 `BVH 球体`，返回面索引与距离，命中标记跟随）、自定义 `FrameOverlayPass` 叠加层（WebGPU 显示脉冲蓝色边框与四角括号，关闭即消失；WebGL 2 下 `passSupported = false`、`#pass-toggle` 禁用且无叠加层）、uniform 布局状态字段（frame 212 / material 16 / object 32 floats），WebGPU / WebGL 2 均无控制台错误与警告，并回归 demo 01–27（含 13/15–27 的 `?backend=webgl`，共 41 次页面加载）全部通过；demo 28 在 WebGPU 与 WebGL 2 两个后端验证了初始分块 LOD 状态（16 块，各级 `2/10/4`，活跃 11,776 / 全量 36,864 三角形，绘制 89 / 剔除 3）、关闭 LOD（`16/0/0`、36,864 三角形）、关闭雾（`fogEnabled=false`、`fogMode='off'`）、指数平方雾（能见度 150 → `fogMode='exp2'`、密度 0.01067）与线性雾（远距 110）、远景相机全部切到 LOD2（`0/0/16`、3,072 三角形）与近景相机 LOD0/LOD1 混合（`10/6/0`、26,880 三角形），两后端计数与状态完全一致、WebGL 2 无 PBR 近似警告、截图确认雪顶/树影/雾与天空无缝衔接，并回归 demo 01–28（含 13/15–28 的 `?backend=webgl`，共 43 次页面加载）全部通过且零控制台错误与警告；demo 29 在 WebGPU 与 WebGL 2 两个后端通过真实画布指针事件验证了初始共享几何地块（3 块，`geometryRefs=3`）、浏览模式拖拽旋转相机不触发雕刻、雕刻模式禁用轨道拖拽并显示贴地笔刷指示环、抬升笔画（引用计数降至 1 写时复制分离、最大引用 2、撤销深度 1）、下压笔画 + 撤销 / 重做、平滑与压平笔画、复制相邻地块（`terrain-4` 位于 `120,0,0` 并共享源几何 refs=2）、叠加克隆（`terrain-5` 位于 `126,11,6` / 旋转 30° / 缩放 0.6 / refs=3）、Transport 五个滑杆与读数、重置高度恢复初始范围并清空历史、删除地块选中相邻项、删除全部地块的空状态，两后端均 35/35 项检查通过、零控制台错误与警告，并回归 demo 01–29（含 13/15–29 的 `?backend=webgl`，共 45 次页面加载）全部通过；demo 30 在 WebGPU 与 WebGL 2 两个后端经真实画布指针事件与控件交互完成 66 项检查（初始场景与场景树 / 选中 / 空处取消 / gizmo 悬停 / 平移拖拽与撤销重做 / 旋转环 / 缩放 / 属性检查器变换与材质及灯光 / 添加立方体、球体、平面与地形 / 地形复制共享几何 / 删除与撤销重做 / 添加点光、聚光、方向光与标记 helper / 删除与组复制 / 雕刻模式指示环、落笔、撤销重做与退出 / 序列化内容与保存下载字节校验 / 加载恢复与非法文档错误 / 重置 / 键盘 Delete 与 Ctrl+Z），两后端全部通过、零控制台错误与警告，并回归 demo 01–30（含 13/15–30 的 `?backend=webgl`，共 47 次页面加载）全部通过且零控制台错误与警告；demo 31 在 WebGPU 与 WebGL 2 两个后端验证了初始 8192 实例中 GPU 剔除（`cullMode = gpu`，5240 可见 / 2952 剔除）与 WebGL CPU 剔除（`cullMode = cpu`，5239 / 2953）结果一致、滚轮缩放后可见实例数变化、120 帧基准（WebGPU：120 个 GPU 采样，`benchGpuMs > 0`、`benchShadowMs > 0`，`gpuTimingSupported = true`，状态栏与 `dataset` 显示帧 / 阴影 / 场景耗时；WebGL：CPU 帧时间正常，GPU 采样为 0）、关闭 / 重新开启逐实例剔除（`off` 时可见统计为 `-`）、实例数量滑杆调至 16384 后总数与可见数更新，两后端画面一致、零控制台错误与警告，并回归 demo 01–31（含 13/15–31 的 `?backend=webgl`，共 49 次页面加载）全部通过且零控制台错误与警告；demo 32 在 WebGPU 与 WebGL 2 两个后端验证了 `knot.wglmesh` 离线资产加载（8 层 / 266 簇 / 8640 源三角形 / 4320 源顶点 / 1,173,973 字节）、默认 16 px 阈值切面（106 簇 / 6820 三角形 / `L0:77 L1:29`）、阈值 0.5 px 选中全部 135 个叶簇（8640 三角形 / `L0:135`）、阈值 64 px 粗化（WebGPU 36 簇 / 3252 三角形 / `L1:7 L2:28 L3:1`，WebGL 37 簇 / 3306 三角形 / `L1:7 L2:30`）、阈值 12 px 中间混合切面（127 簇 / 8132 三角形 / `L0:119 L1:8`）与滑杆读数 `12 px`、滚轮缩远到距离 80 后切面粗化到 24 簇 / 2682 三角形（`L2:15 L3:9`）、轨道拖拽保持合法切面、两后端画面一致且零控制台错误与警告，并回归 demo 01–32（含 13/15–32 的 `?backend=webgl`，共 51 次页面加载）全部通过且零控制台错误与警告；demo 33 在 WebGPU 与 WebGL 2 两个后端验证了 `orb.wglmesh` 加载与 8 档 LOD 实例场（默认 256 实例 / 4 个活跃档位，切面三角形约为满模 36.4%，GPU / CPU 剔除统计 256 / 256 可见），阈值滑杆调至 40 px 后切面降至 331,244 三角形并切换为 L3–L7 档位，实例数调至 64 后重建实例场，关闭逐实例剔除后 `cullMode = off` 且统计回到 `-`，恢复后正常；两后端画面一致、零控制台错误与警告。demo 34 在 WebGPU 与 WebGL 2 两个后端验证了 6 个 `ClusterMesh` 遗物加载（3 份资产 / 50,880 源三角形）与独立 LOD 切面（默认 16 px 下 96 簇 / 13,544 三角形，最高 L4）、16 块地形 LOD `4/8/4` / 8,928 三角形、阈值 40 px 后切面粗化为 30 簇 / 6,114 三角形（L4–L5）、阴影与距离雾开关、两后端画面一致且零控制台错误与警告。demo 35 在 WebGPU 与 WebGL 2 两个后端验证了层级着色（默认自动 16 px 下 100 簇 / 6,454 三角形，`L0:65 L1:35`，调试网格统计一致）、切换光照着色、强制层级 L3（`forcedLevel = 3`，16 簇 / 2,188 三角形 / `L3:16`，阈值滑杆禁用）、强制层级 L7（1 簇 / 64 三角形）、切回自动后阈值滑杆恢复，两后端画面一致且零控制台错误与警告，并回归 demo 01–35（含 13/15–35 的 `?backend=webgl`，共 57 次页面加载）全部通过且零控制台错误与警告；demo 36 在 WebGPU 与 WebGL 2 两个后端验证了 `knot.wglmesh` 加载（266 簇 / 8 层 / 8640 源三角形 / 1,173,973 字节）、WebGPU 默认 GPU Compute 切面（16 px 下 102 簇 / 6580 三角形 / `L0:69 L1:33` / 最高 L1，统计回读持续递增）、阈值 64 px 粗化（35 簇 / 3236 三角形 / `L1:7 L2:26 L3:2` / 最高 L3）与 4 px 细化（135 簇 / 8640 三角形 / `L0:135`）、GPU 与 CPU 模式在 16 px 与 64 px 下切面结果逐项一致、切回 GPU 恢复统计回读、拖拽旋转 + 滚轮缩放更新相机距离与切面、自动环绕持续回读；WebGL 2 强制模式下模式下拉禁用并固定 CPU 切面 / 逐簇索引绘制（16 px 102 / 6580、64 px 35 / 3236，统计回读 0），两后端零控制台错误与警告，并回归 demo 01–36（含 13/15–36 的 `?backend=webgl`，共 59 次页面加载）全部通过且零控制台错误与警告；demo 38 在 WebGPU 与 WebGL 2 两个后端共 14 个快照全部通过——WebGPU 默认林地（48 实例 / 1 变体，2 px 约 1562 簇 / 43,278 三角形，items 54、贡献实例 48，`dataset` 字段与状态栏一致）、高度改 6.2 触发新变体（约 337 ms）、树皮改 `#d06030` 命中几何缓存（约 3.7 ms、源三角形不变）、阈值 8 px（1507 簇 / 23,468 三角形）、CPU 切面对照（31 簇 / 420 三角形，棕色树干）、单棵模式缓存命中（38 簇 / 850 三角形，相机距离 12.36）、森林模式（120 实例 / 4 变体，选中 3666 簇 / 55,934 三角形，构建约 982 ms）与重置参数；WebGL 2 林地 29 簇 / 486 三角形、森林 4 变体 122 簇 / 1,908 三角形、单棵 4 构建 / 2 命中，两后端零控制台错误与警告；Demo 37 回归 WebGPU（61 实例 / 1971 簇 / 48,082 三角形 / 203 叶片簇）与 WebGL（29 簇 / 488 三角形）正常，并回归 demo 01–38 默认与 `?backend=webgl` 共 76 次页面加载全部通过且零控制台错误与警告。M37 阶段：demo 38 在 WebGPU 与 WebGL 2 两个后端共 179 项检查全部通过（初始林地地形高度 2.164 / 48 实例 1 变体 / 2 px 约 1558 簇 43,448 三角形、阈值 8 px 1411 簇 20,364 三角形；添加 / 删除 / 散布 60 / 同变体删除 59 均 `instances` 轻量更新且构建数不变；自定义高度 5.5 新变体 61 实例 2 类型触发 `full` 与构建 +1、删除变体回退 60 实例仍 `full` 且复用构建、第二次散布 71 实例 2 变体 `full` 命中缓存；保存 JSON v2 71 组件 + 地形节点字段完整、加载恢复 71 实例 2 变体地形高度与相机距离 32.15、模板版本不匹配 1 条警告并按 v1 重建、非法 scale 与畸形 JSON 报错且保留场景、文件加载 10 实例、预设切换恢复基础地形与 GPU 统计回读、CPU 对照正常；WebGL 2 同流程 48→49→48→60→61 实例 2 变体 2 构建、加载 / 警告 / 文件 8 实例 / 预设切换正常，两后端零控制台错误与警告，9 张截图确认树叶 / 树皮 tint 与地形贴合渲染正常）；Demo 37 回归 WebGPU（61 实例 / 1 类型、1973 簇 1772+201 / 48,156 三角形、8 px 1831 簇 26,164 三角形、CPU 29 簇 364 三角形）与 WebGL（29 簇 488 三角形、8 px 29 簇 364 三角形）正常；全量 demo 01–38 双后端 76 次页面加载全部通过且零控制台错误与警告。M38 阶段：demo 39 在 WebGPU 与 WebGL 2 两个后端经真实鼠标 / 键盘事件与控件交互全流程通过——WebGPU 初始 48 实例 / 1 变体 / 1 类型（2 px 下 1507 簇，树皮 1289 + 叶片 218，49,608 三角形，items 62、贡献实例 48，构建 4.7–4.8 ms）、资产点击放置 49 实例（贴地 y 2.59、撤销 `Add 树`）与拖放贴合 / Shift 自由放置（deltaY 2.6、`dragDropCount` 2）、场景树 Ctrl / Shift 多选与组折叠 / 显隐 / 锁定门控（锁定后批量 / 复制 / 删除 / 名称 / 参数禁用、资产禁拖、锁定刷选提示“组件已锁定或隐藏，无法刷选。”）、检查器改名“主树 Beta”/ 平移（Move）/ 旋转（Rotate）/ 缩放（Scale）/ 染色与清除撤销、参数 height 4.4 → 5.4 实时预览（变体键 `0bee200d` → `a5c65560`、变体 2、不写历史）并提交 `Edit params` / 撤销 / 重做、复制 `主树 Beta copy` / 删除 / 撤销、gizmo 平移（y 2.59 → 1.53）/ 旋转（45° → 56.6°）/ 缩放（1.25 → 1.68）且相机不动、刷选单笔画 +63 棵（51 → 114）为单条撤销 / 重做、擦除 62 棵（`Brush erase 62 instances`）可撤销恢复、Escape 取消不写历史、变体缩略图面板 5 张 PNG（0bee 71、a5c6 1、e3c2 14、51d0 14、16f5 14）均可点击选中对应变体实例、批量 600 棵后 714 实例 / 5 变体 / 5 类型（13,533 簇，树皮 12,223 + 叶片 1,310，353,078 三角形，items 567、贡献实例 447、构建 5.0 ms、fps 60、cacheHits 178）、阈值 2 → 4 px 切面 353,078 → 252,664 三角形、阴影切换重建、保存 JSON v2（714 组件、1 地形节点、3 灯光、418,060 字节）、重置回 48 实例 / 1 变体 / 撤销深度 0、文本加载 714 实例 / 5 变体、文件加载（`loadCount` 2）、模板版本警告（`grove-1` 模板 v99 → v1 重建并显示横幅）、非法 JSON 与非法文档保留 714 实例并报错、恢复加载、编辑 ↔ 播放切换（`buildRuntimeScene` 组装 714 实例 / 5 变体，构建 9.8–12.0 ms，`playNanite = true` 只读预览后退出恢复）；WebGL 2 同流程全部通过（初始 CPU 切面 34 簇：树皮 29 + 叶片 5 / 1020 三角形，批量 714 实例 179 簇：树皮 155 + 叶片 24 / 4992 三角形，阈值 4 px 3082 三角形，播放预览 CPU 切面 179 簇 / 4992 三角形、构建 9.2 ms），两后端零控制台错误与警告，12 张截图确认树叶 / 树皮、变体缩略图、HUD 与面板渲染正常；Demo 37 / 38 回归正常；全量 demo 01–39 双后端 78 次页面加载全部通过且零控制台错误与警告。M39 阶段：`npm run build:assets` 生成 5 模板 / 10 变体 / 40 文件（raw 759,756 B → stored 323,653 B，42.6%，约 1,670 ms）；demo 40 在 WebGPU 与 WebGL 2 两个后端共 128 项检查全部通过——manifest 加载（5 模板 / 10 变体 / `wgsl-component-assets` v1）、初始 tree 41 簇（36 树皮 + 5 叶片）/ 3,278 三角形（WebGL 34 簇 / 1,020 三角形）、变体卡片点击切换 rock（WebGPU 10 簇 / 1,280 三角形，WebGL 4 簇 / 160 三角形，`leafClusters = 0`）、阈值滑杆、流式加载 `.wgnm`（粗模 1 ms / 1 簇 → 完整 2–3 ms / 28 簇，`streamBytes` 等于模型字节）、OBJ 文本示例导入（14 三角形 / 1 簇 / 模型 1,504 B）、文件导入 `sample.obj`（6 树皮三角形）/ `sample.gltf`（1）/ `sample.glb`（1）累计 5 实例 / 9 模板、缩略图显示、下载 `.wgnm` 计数 1、非法 OBJ 报 `[wgsl-engine] OBJ line 2: vertex index 2 is out of range (1 defined).` 且场景不变；两后端截图确认渲染与右栏布局完整（修复长状态栏撑宽页面），零控制台错误与警告；Demo 37 / 38 / 39 回归正常；全量 demo 01–40 双后端 80 次页面加载全部通过且零控制台错误与警告。M40 阶段：demo 41 在 WebGPU 与 `?backend=webgl` 双后端全流程通过——默认 WebGPU 就绪 1,854 ms（`grove` 76 实例 / 5 变体 / 934 簇 / 32,369 三角形 / 77 items / 75 贡献实例 / 3 次统计回读 / 构建 1,414.8 ms；`forest` 1,650 实例 / 9 变体 / 33,121 簇 / 609,836 三角形 / 文档 672,945 B / 683.7 ms / 42.9 FPS；`meadow` 502 实例 / 8 变体 / 2,162 簇 / 87,631 三角形 / 文档 189,816 B；`grove` 文档 30,671 B）、阈值 `tau = 4.5` → 820 簇 / 18,130 三角形与 `1.5` → 978 簇 / 39,739 三角形、手动渲染缩放 `0.60` → 后备 716×496、静态导出下载 `wgsl-runtime-grove.html` 34,139 B（单处 `</script>`、内嵌 v2 文档 76 组件 / 3 灯光、`viewerOptions` 完整）、iframe 预览独立 WebGPU 运行时就绪（76 实例 / 5 变体 / 15,984 三角形 / 画布 327×216 / 9.8 FPS / `__wgslViewerError = null`）、自动画质观测到森林 `idle → degrade`（`tau` 2.00 → 2.70、调整 1 次、18.89 ms）与切目标帧率 30 + `grove` 后 `recover`（`tau` 2.00、缩放 1.00、调整 2 次）、后端选择重载为 `?backend=webgl`；`?backend=webgl` 就绪 1,561 ms（`grove` 91 簇 / 3,152 三角形 / 构建 1,184.8 ms / 回读 0；`forest` 134 簇 / 4,942 三角形 / 584.9 ms / 60.0 FPS；`meadow` 95 簇 / 3,870 三角形；`tau = 4.5` → 79 簇 / 1,626 三角形，`1.5` → 92 簇 / 4,064 三角形；缩放 `0.60` → 716×496；导出与 iframe 预览同上，iframe 默认 `auto` 仍选 WebGPU；自动画质观测到 `steady → degrade`（`tau` 2.70、调整 1 次、21.11 ms、4,494 三角形）与 `recover`（`tau` 2.00、缩放 1.00、调整 2 次）），两后端零控制台错误 / 警告 / 异常 / 失败请求，9 张截图人工确认布局与渲染正常；Demo 37 / 38 / 39 / 40 回归正常；全量 demo 01–41 默认 + `?backend=webgl` 共 82 次页面加载全部通过且零控制台错误与警告。

## 已知限制

- 主渲染为 forward pass（可加单张阴影深度 Pass 与固定后处理链）；WebGPU 支持 `msaa: 4`（场景 Pass 颜色/深度 4× 并解析到输出，`RenderTarget` 仍为单采样；WebGL 2 仅将显式 `msaa` 映射到上下文 `antialias`），无 TAA / 超采样
- PBR 仅内置 metallic-roughness 工作流（GGX / Smith / Schlick + 自发光 + AO），无 clearcoat / sheen / transmission / IOR 等扩展与 IBL 环境贴图；点光源/聚光/方向光仍只提供直接光照
- 后处理为固定顺序的全屏链（Bloom 提取/模糊 → 合成调色 → 自定义 Pass → FXAA）：FXAA 为质量优先的控制台近似（无 TAA / 超采样），Bloom 仍为单一倍率半分辨率（无 mip 链、无景深 / SSAO / 运动模糊），颗粒为单尺度哈希噪声（仅通过 `time` 种子变化），自定义 Pass 为单输入单输出顺序链（最多 16 个标量参数，无多输入 / MRT / 降采样辅助目标 / 计算着色器，不参与 Bloom）；启用 FXAA 或自定义 Pass 时占用两张全尺寸 `rgba16float` 链目标；`renderFrame` 与 three 适配层不经过后处理链；`prepare()` 必须在链激活时先于 `render()` 调用；WebGL 2 运行同一内置阶段链（无自定义 WGSL Pass，浮点颜色附件不可用时目标回退 `RGBA8`）；点光 / 聚光阴影沿用同一后处理链，无额外差异
- 阴影支持 1 盏投射方向光（单张正交阴影图，阴影盒固定围绕原点）、1 盏投射聚光（单张透视阴影图，`fov = 2 × angle`）与 1 盏投射点光（6 层深度数组纹理立方体阴影，每面 90°）；无级联 / 多阴影图集 / 多盏同类阴影光；PCF 仅 `shadowSoftness` 固定 3×3 核（无泊松盘 / PCSS / 可旋转核），点光立方体面边缘跨面采样按受光处理；全部受光材质统一接收阴影，不支持逐物体 `receiveShadow`；three 适配层不参与引擎阴影
- `InstancedMesh` 容量构造后固定，仅支持逐实例覆盖模型矩阵/法线矩阵/颜色（无逐实例 UV、材质或自定义属性）；网格自身 transform 不作用于实例；透明实例化网格按网格原点整体排序，不按单个实例排序；逐实例剔除（`gpuCulling`）仅按实例包围球做保守测试（非逐三角形）、阴影 Pass 不剔除、统计回读需异步等待 `mapAsync`，且 GPU 路径每网格额外占用 `capacity × 144` 字节可见实例缓冲与 128 字节 uniform
- GPU 计时与基准：GPU 时间戳依赖设备 `timestamp-query` 特性（`EngineOptions.timestampQuery` / `createFallbackRenderer({ timing: true })`），不支持时仅警告一次并回退 CPU `FrameMetrics`；时间戳为每帧 4 个标记（帧起始 / 阴影结束 / 场景结束 / 自定义 Pass 结束），4 槽环形缓冲在帧率过高时可能拿不到空闲槽而跳过该帧计时；WebGL 2 无 GPU 计时；`FrameMetrics` 为纯 CPU 端滑动窗口统计，不含分位数 / 直方图
- 透明物体按物体原点距离排序（不拆分网格，相交/穿插的透明面可能出现排序瑕疵）；渲染状态支持 `normal` / `additive` / `multiply` 预设及 `blend` 自定义因子与方程、逐材质 `depthBias` / `depthBiasSlopeScale` / `depthBiasClamp` 与单份模板状态（`stencilFront` 与 `stencilBack` 同值），不支持正背面分离的模板状态、模板参考值静态写入管线（参考值动态设置）；WebGL 忽略 `depthBiasClamp` 且正背面共用模板状态；three 通道 B 已映射自定义混合因子/方程（`CustomBlending` + `blendSrc/Dst` 等）、模板状态（`*StencilFunc` / `*StencilOp`）与深度偏置（`polygonOffset`），但不支持 `depthBiasClamp` 与正背面分离模板
- 纹理为单采样 8-bit `rgba8unorm`，支持 `generateMipmaps` / `mipmapFilter` / `maxAnisotropy`（WebGPU 由 `MipmapGenerator` 逐级 WGSL blit 生成，WebGL 2 调 `generateMipmap` 并按扩展支持启用各向异性），但无压缩格式、无 3D/数组/cube 纹理、无逐级手工 mip 数据或每帧重新生成；只有一套 UV，无独立切线属性（法线映射用导数切线帧）
- 光照上限：每帧环境光累加 + 最多 4 盏方向光 + 4 盏点光源 + 4 盏聚光（各自独立计数，超出忽略并警告一次）；点光源与聚光为有限范围近似衰减（`clamp(1 − d / range, 0, 1) ^ decay`），无无限远点光源、无光锥纹理投影（光 cookie）与矩形面光源；点光 / 聚光阴影各自仅第一盏 `castShadow` 生效（见上条）；光源位置/方向为世界坐标，不随场景图父子层级变换
- `RenderTarget` 为单采样 8-bit 颜色纹理（`srgb` 仅支持 `rgba8unorm` / `bgra8unorm`）
- three 通道 A 仅支持 WebGPU 后端（`WebGPURenderer` 的 WebGL 降级不支持）；`ExternalTexture` 不创建 mipmap
- `createThreeMaterial` 的灯光在创建材质时为快照，支持环境光 + 方向光 + `PointLight` / `SpotLight`（TSL 衰减与光锥，选项传入后不随引擎场景实时更新）；贴图采样不做 sRGB 解码（与引擎显示空间约定一致）
- glTF 加载仅支持未压缩的 glTF 2.0（GLB / JSON）与 `TRIANGLES` primitive：不支持 Draco / meshopt、sparse accessor、morph target / 形态键、Animations `weights` 通道、相机与 `KHR_materials_unlit` / `KHR_materials_emissive_strength` 之外的扩展；`alphaMode: 'MASK'` 按不透明处理；不支持 `texture.transform`（KHR_texture_transform）
- 骨骼动画与蒙皮：单骨架最多 128 关节（WebGL 2 以 128 个 mat4 uniform 数组上传）；`SkinnedMesh` 默认关闭视锥剔除（绑定姿态包围盒不随形变更新）、CPU 拾取基于绑定姿态几何；关节矩阵每帧由 `Skeleton.update()` 在 CPU 端计算并整体上传；`AnimationClip` / `AnimationMixer` 仅驱动节点 `translation` / `rotation` / `scale`，无 morph target 权重、无多片段交叉淡化 / 混合遮罩、无动画事件回调
- 计算着色器仅提供基础的分发与存储缓冲封装：`ComputeKernel` 无 indirect dispatch 与 timestamp query 封装、无自动屏障系统，`StorageBuffer.read` 为同步式暂存回读（需等待 `mapAsync`），不支持 `read_write` 存储纹理；three 适配层不参与计算管线；GPU 实例剔除与 `GpuFrameTimer` 在 `Renderer` 内部分别直接编码 compute Pass 与时间戳查询
- WebGL 2 回退仅覆盖主渲染路径（Basic / Lambert / Blinn-Phong / PBR、贴图与 PBR 扩展贴图、法线贴图、透明、实例化、蒙皮动画（`SkinnedMesh`，含阴影 Pass，`uJointMatrices[128]`）、方向光 / 聚光比较阴影与点光立方体六面数组阴影含 `shadowSoftness` 9-tap PCF、内置后处理链 Bloom / tonemap / 调色 / FXAA、点光源/聚光、自定义混合/深度偏置/模板测试、`colorSpace: 'linear'` 线性色彩工作流、显式 `msaa` → 上下文 `antialias`），不支持计算着色器、自定义 WGSL 后处理 Pass、离屏 `RenderTarget` 与 three 适配层；自定义 `defineMaterial` 材质近似为 Lambert 并警告一次；`device: null` 的 `Texture.fromSource` 依赖画布读回像素；实例数据每帧整体上传（开启 `gpuCulling` 时 CPU 剔除后仅上传可见子集并回退为普通实例化绘制，无间接绘制与 GPU 计时）；WebGPU 与 WebGL 2 不能在同一 canvas 上混用；WebGL 端各向异性依赖 `EXT_texture_filter_anisotropic`，扩展不可用时静默回退为 1×；WebGL 忽略 `depthBiasClamp`，模板状态同时作用于正背面；WebGL 后处理在缺少 `EXT_color_buffer_float` / `EXT_color_buffer_half_float` 时目标退化为 `RGBA8`
- 场景图为父子层级，视锥剔除对 `Mesh` 使用世界 OBB（`Mesh.getWorldOBB` + `Frustum.intersectsOBB`，`OBB.applyMatrix4` 假设无剪切）、对 `InstancedMesh` 使用可选实例包围球：无场景级层次包围体（BVH 按几何体经 `Geometry.computeBVH()` 懒构建并缓存，未按实例/场景组织）；变换脏标记每帧仍遍历全部节点（仅跳过未变化节点的矩阵合成，无运动/静止子树分离）；`Mesh` 不支持自定义顶点布局（固定 `position / normal / color / uv`）；`Raycaster` 为 CPU 求交（世界 OBB broadphase + 几何体 BVH narrowphase，无 BVH 时回退逐三角形），仅支持三角网格 `Mesh` / `InstancedMesh`，不区分材质透明度，`SkinnedMesh` 拾取基于绑定姿态几何，GPU 计算着色器直接写入 `instanceData` 而未回写 CPU 的实例矩阵不参与拾取
- 自定义 `RenderPass`（`Renderer.passes` / `addPass` / `removePass` / 构造项 `passes`）仅在 WebGPU 主渲染路径生效：`renderFrame()`、WebGL 2 与 three 适配层不执行；pass 共用编码器 `wgsl-engine:passes`，应使用 `loadOp: 'load'` 叠加到最终颜色或 `RenderTarget` 视图（不提供独立深度附件、无离屏多 pass 链式编排与 pass 间资源管理），不随 `Renderer.destroy()` 自动销毁；`encodeScenePass` / `encodeShadowPass` 目前仅作为内部抽取的编码函数；uniform 布局单一来源 `uniformLayout.ts`（帧 220 floats / 材质 16 / 物体 32）覆盖 WebGPU 与 WebGL 着色器声明及 `Material` 打包，three 适配层不参与帧 uniform 布局
- 地形与距离雾：`Terrain` 仅支持规则网格高度图（非四叉树/ROAM/流式瓦片等自适应地形），LOD 为离散抽稀跳变（无几何形变过渡），裙边宽度按块尺寸/高差自动推导或手动设置；`clone` 共享整组块几何与同一高度布局（不支持不同分辨率地块混编），`setTransform` 的 `getWorldHeightAt` 仅对平移 / 绕 Y 旋转 / 缩放精确（其他欧拉轴不保证），`raycast` 为 CPU 解析求交，`applyBrush` / `setHeights` 为 CPU 端改样本并重建受影响分块的全部 LOD（无 GPU 高度纹理位移、无内置撤销栈 / 笔刷图层 / 笔刷曲线，demo 29 的撤销重做在演示层实现）；无物理碰撞体、无裁切图/水/植被系统；未内置多层 splat 混合着色器（按高度/坡度/噪声混合多套贴图，需离线烘焙、顶点色 `colorAt` 或自定义 `defineMaterial`）；`Fog` 仅为相机距离雾（线性或指数平方，无高度雾/体积雾/散射光柱），雾在材质着色器内与光照结果混合，不参与后处理 Bloom 提取前的场景 HDR 调整，three 适配层不读取 `scene.fog`
- 资源释放：`Scene.destroy()` 只覆盖场景持有的几何体、`InstancedMesh` 实例缓冲与材质 `map` / `normalMap` 贴图；`RenderTarget`、`Texture`、`GLTFAsset`、`PostProcessing` 等独立创建的资源仍由各自 `destroy()` 释放；同一资源被多个场景或渲染器共享时需由创建者负责生命周期
- 离线导出：`renderSequence` 顺序单线程渲染（无并行/分布式帧渲染），仅输出 8-bit RGBA（无 16-bit / HDR 帧缓冲导出，WebGPU 回读仅接受 `rgba8unorm` / `rgba8unorm-srgb` / `bgra8unorm` / `bgra8unorm-srgb` 目标格式）；`encodePng` 每行固定 filter 0（无自适应滤波，体积偏大）且依赖 `CompressionStream('deflate')`；`encodeZip` 为无压缩 store-only 写入器（不压缩、无 Zip64，4 GB 内）；WebGL 2 导出会临时改写画布分辨率，不能在导出同时绘制预览；库不封装文件系统落盘（仅提供 `downloadBlob` 触发浏览器下载与 ZIP 降级打包）、视频/音频容器封装；离线导出若需确定性颗粒，应在 `onFrame` 中把 `post.time` 设为帧时间
- 线性色彩工作流为显式开关而非完整色彩管理：仅可选 `'display'`（默认，向后兼容）或 `'linear'`；`'linear'` 时对材质颜色、顶点色、`map` 贴图采样、环境光与方向光/点光/聚光颜色做精确 sRGB 解码并在输出端编码（WebGPU 有后处理链时由合成阶段编码），但 `RenderTarget` 仍为 8-bit 格式且 `srgb` 存储视图不参与自动解码、`normalMap` 等非颜色数据不解码、glTF 加载器保持原有贴图约定（加载时已 `linearToSrgb`）、three 适配层与阴影深度不受 `colorSpace` 影响；线性流程下不带后处理 tonemap 时高光更容易过曝，建议配合后处理链使用
- 整场景编辑器：场景文档仅支持内置材质（Basic / Lambert / Blinn-Phong / PBR）与基础几何体 / 地形，不支持贴图、自定义 `defineMaterial` 材质、`InstancedMesh` 与 `SkinnedMesh` 往返；自定义几何体需实现 `PrimitiveGeometrySource`；地形 `colorAt` 回调通过外部调色板 id 映射还原，缺少映射会抛错；撤销栈覆盖添加、删除、复制、变换与雕刻高度提交，属性检查器中的材质 / 灯光 / 雾参数修改不进入撤销栈；`TransformGizmo` 对点光 / 聚光仅支持平移，旋转 / 缩放采用欧拉角；无多选、文件夹 / 层级拖拽重排、对象锁定与场景合并；序列化为 JSON（高度数组 base64），无二进制压缩格式与跨版本迁移机制
- 时间轴与相机路径：`Timeline` 仅支持标量与 Vec3 属性（无四元数 slerp、无旋转短弧插值、无阶跃/弹簧插值、无轨道权重或事件回调）；`CameraPath` 相机位置样条切线采用均匀有限差分（相邻关键帧时间间隔悬殊时速度可能起伏），无曝光/景深/焦点轨道、无镜头间混合过渡、无循环模式（超出时长保持末帧，硬切仅通过 `cut` 关键帧），且只驱动相机基础属性（`position` / `target` / `up` / `fov` / `zoom`），不管理 `near`/`far`/`aspect`
- 离线 Cluster DAG：层级为树（每簇单父）而非可共享子簇的任意 DAG，叶簇按 Morton 顺序切块而非图分区或网格优化簇；QEM 简化仅以几何位置误差驱动，颜色 / UV 不参与度量，边界锁定与链接条件在开放边界较多（如平面网格）或非流形输入上会保留较多三角形或出现局部退化；父簇误差按折叠路径累加偏保守，屏幕误差按透视像素尺度计算（未封装正交相机缩放换算）；运行时切面默认与 WebGL 2 在 CPU 上 DFS 选择并逐簇发起索引绘制调用，WebGPU 可通过 `ClusterMesh.gpuDriven` 走 Compute 切面与逐簇 `drawIndexedIndirect`（仅透视投影尺度与相机视锥，无 HZB / 遮挡剔除、无 multi-draw 或 GPU 端压缩列表、阴影 Pass 复用相机切面，统计回读每次分配临时暂存缓冲），两者均未实现虚拟几何 / 软件光栅微三角形；`.wglmesh` 仅支持内置 11 floats 顶点布局，无压缩、流式加载与材质 / 纹理引用；场景文档序列化不支持 `ClusterMesh`；基于它的 nanite 风格示例中 demo 33–35 仍为 CPU 预生成切面 / 档位——实例场将每层合并为一份静态 LOD 几何后按档实例化（阴影 Pass 全量绘制，无逐实例逐簇裁剪），地形组合场景对每个 `ClusterMesh` 逐帧 CPU 选面并逐簇绘制，切面检查器复制一份顶点数组用于层级着色；demo 36 演示 WebGPU GPU 驱动切面与逐簇间接绘制
- GPU 驱动 Nanite（`src/core/nanite/`）：仅 WebGPU 主渲染路径可用（WebGL 2 固定走 CPU `dagCut` 树皮切面 + 实例化网格，无叶片卡片与叶片 alpha 裁切）；无 HZB 遮挡剔除、软件光栅可见性缓冲、叶片 / 冒名顶替预通道与覆盖保持 mip，`NaniteStats.occluded / occludedImpostors` 暂为 0 占位；无冒名顶替图集、`NaniteLook` 外观钩子、风动与抖动 A2C；叶片仅做单一 alpha 阈值裁切；阴影仅方向光且阴影视图复用主视图同一套打包数据（阈值 ×5），不支持点光 / 聚光阴影；仅透视投影尺度（未覆盖正交相机）；WebGLRenderer 实例 VAO 缓存会在 `InstancedMesh.setGeometry()` 后重建绑定，但几何释放仍需调用方先替换或销毁网格
- 组件素材库与动态场景（`src/components/`）：内置模板为参数化树 / 岩石 / 灌木 / 草与导入模型模板（M39）；变体缓存、树 / 岩石 / 灌木 / 草几何缓存与缩略图缓存仍主要驻留内存（M39 已补齐离线预烘焙资产包 `bakeComponentAssets` / `loadPrebakedTemplates` 与磁盘资产文件，但无 IndexedDB 自动持久化，需手动运行 `npm run build:assets` 重新烘焙；缩略图由纯 CPU `renderComponentThumbnail` 重算后按变体键缓存，固定视角、无抗锯齿、叶片 alpha 为混合而非裁切）；GPU Nanite 侧已支持逐实例 RGB `tint`（乘入树皮 / 叶片反照率），但仍无风动相位 / 每实例自定义属性槽，纯染色参数修改仍按变体生成纹理层并缓存；`NaniteRenderer.setInstances()` 可复用 DAG / 纹理 / 管线轻量更新实例，但会重写整张实例缓冲与全部分块，不做局部增量上传；场景文档 v2 的 `type:'component'` 节点仅保存模板 id / 版本 / 参数覆盖 / 变换 / tint / 标签，不内嵌生成几何或 DAG，运行时需由 `buildRuntimeScene` 通过组件库重建；`buildRuntimeScene` 为单场景同步组装，无流式 / Worker 资产加载；WebGL 2 回退在 demo 38 仅绘制每变体 CPU 树皮切面，demo 39 合并树皮 + 叶片 CPU 切面（叶片为实色顶点色卡片，无纹理与 alpha 裁切，实例色仅承载 tint）；`buildNaniteScene` 受 `NANITE_MAX_TYPES = 64` 限制，超限在构建前抛错，默认不自动合并参数近似的变体
- 资产管线与导入转换（`src/components/import/`、`src/components/assets.ts`、`demo/40-asset-pipeline`）：模型导入仅支持未压缩 OBJ 子集与 glTF 2.0 / GLB 的 `TRIANGLES` 图元（不支持 Draco / meshopt、sparse、骨骼 / 动画、相机与 `KHR_materials_*` 贴图扩展；不导入贴图，仅 `baseColorFactor` 提示色与程序化纹理；`MASK` / `BLEND` 图元需为四顶点卡片才识别为叶片，其余按树皮处理；OBJ 不支持平滑组 / 材质库 `mtllib` / 行续接）；运行时导入转换在主线程同步完成（无 Worker），`NaniteModelStreamDecoder` 目前主要用于进度展示与资产完整性校验；资产包为静态文件 + JSON manifest（FNV-1a 完整性校验，无加密 / 签名 / 差分下载），预烘焙变体集合固定，`loadPrebakedTemplates` 的 `build` 对未烘焙的参数组合或纹理尺寸抛英文错误（需回退对应内置模板或重新烘焙）；`npm run convert:model` 只输出 `.wgnm`，不生成纹理 / 缩略图 / manifest；HTTP 服务器对 `.gz` 的 `Content-Encoding: gzip` 自动解压行为因主机而异，消费方需像 demo 40 那样统一取得原始 payload 再交给库（库本身严格校验 gzip / 大小 / 哈希）；WebGL 2 下叶片（含草叶与导入叶片卡片）为实色顶点色 CPU 切面、无纹理与 alpha 裁切；`NANITE_MAX_TYPES = 64` 仍限制同时活跃变体数
- 应用运行时与大场景（`src/runtime/`、`demo/41-runtime-large-scene`）：自动画质默认恢复阈值 `recoverRatio = 0.75`（60 FPS 时 12.5 ms），在 60 Hz 垂直同步环境下帧耗时稳定在 16.6 ms，若降档后不能显著提速（例如被 rAF 节拍钳制）就只会触发降档而难以自然恢复，可通过降低 `targetFps` 或调整 `recoverRatio` 让恢复生效；渲染缩放仅改变 `resizeToDisplaySize` 像素比（无动态 FBO 重建 / TAA / 动态分辨率缩放插值）；WebGL 2 简化降级固定使用 CPU `dagCut` 切面（无叶片纹理与 alpha 裁切，`tau` 变化会在主线程同步重建切面，大场景下有创建耗时）；大场景未纳入 HZB 两阶段遮挡与重测、软件光栅可见性缓冲 / 覆盖 mip / splat、冒名顶替图集、TAA 运动向量、`NaniteLook` 外观钩子与百万级 Morton 分块种植；场景模板仅内置 `grove / forest / meadow`（各 4 模板），导入模型或自定义模板需通过 `mountComponentViewer({ templates / library })` 注入；`exportStaticViewerHtml` 仅内嵌场景文档与引导脚本，导出的 HTML 需要能访问 `libraryUrl` 指向的运行时脚本（无内联运行时打包或离线单文件）；`loadDocument` 为同步重建（不释放旧文档中共享模板缓存之外的 GPU 资源细节由 `destroy()` 统一收尾），`ComponentViewer` 需在页面卸载时调用 `destroy()`；`.wgnm` 头内 `stats.ms` 固定写为 `0`（构建耗时不再随资产持久化）
- 专业场景编辑器 v1（`src/editor/ComponentEditor.ts`、`demo/39-component-editor`）：`ComponentEditor` 仅管理组件实例（不编辑普通网格 / 灯光属性，通用场景编辑仍用 `SceneEditor` / demo 30）；`pickInstance` 用竖直圆柱近似射线命中，刷选 / 擦除命中判定为 X/Z 平面半径并基于 CPU 实例列表，未接入 GPU 统计回读做拾取；撤销历史仅覆盖通过控制器提交的操作（检查器实时预览需由调用方 `commitTransaction`）；序列化排除 gizmo / proxy / helper；`demo/39` 的刷选笔画、擦除与批量 600 棵在变体集合变化时仍触发 `full` 重建（命中变体缓存），大规模场景依赖 GPU 实例分块与 WebGL 2 简化切面；加载 / 播放切换释放并重建运行时资源，播放期间只读不可编辑

## 更多文档

- [docs/architecture.md](docs/architecture.md)：架构方案、材质契约、里程碑与当前缺口评估
- [docs/nanite-replication.md](docs/nanite-replication.md)：参照 threejs-nanites 的 Nanite 风格系统复刻方案与阶段状态
- [docs/component-platform.md](docs/component-platform.md)：组件素材库、专业场景编辑器与应用产出三层架构方案（树组件模板、参数化变体、场景文档 v2 与 M36–M40 路线）
