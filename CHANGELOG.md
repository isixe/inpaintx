# 更新日志

## v0.2.1

### 中文

- 设置页新增「相关工具」页面（位于「关于」上方），收录 bgx、bg2x、ImageDash、PicNook 等浏览器端同类工具，图标自托管，点击卡片新窗口打开
- 站点新增 `_headers` 文件，允许跨域访问资源

### English

- Added a Related tools page in settings (above About) listing browser-based tools such as bgx, bg2x, ImageDash and PicNook with self-hosted icons; cards open in a new tab
- Added a `_headers` file so site resources can be accessed cross-origin

## v0.2.0

### 中文

- 新增「文本选区」模式：浏览器本地 PP-OCR 检测并识别文字，支持点选/拖拽文本框、按精确文本匹配批量选中，选中文本框的整框矩形直接填入蒙版并与已有笔刷叠加
- 文本识别模型库支持 PP-OCRv4 Mobile（默认）与 PP-OCRv5 Mobile 切换并持久化选择；进入文本模式即开始加载模型，初始化期间文本输入框与模型下拉框保持可用，切换模型会取消当前任务并重新加载或下载新模型
- 修复 OCR 识别与匹配：CTC 输出按 [batch, steps, classes] 三维解码、词典保留空白字符、识别输入归一化到 [-1, 1]；精确文本匹配忽略空白差异；文本模式下上传图片自动检测文本框
- 修复模型缓存：小体积资源（如字符词典）按预期大小下限校验 IndexedDB 缓存，不再每次重复下载；命中缓存时不再误报“正在下载模型”
- 编辑模式（笔刷 / 区域 / 文本选区）选择持久化到本地，下次进入界面或上传图片时保持
- 桌面端模式切换器移至图片区域顶部居中，支持收起/展开（收起时仅保留贴顶的箭头标签），移动端不显示收起按钮；移除模式按钮的悬停提示
- 侧边栏「文本选区」标题置于卡片上方作为标签，检测文本按钮使用浅绿色背景
- 区域检测模型库新增 RepViT-SAM 与 EfficientViT-SAM L0，并支持将区域检测模型固定为默认
- 修复设置页模型分类标签选中高亮不明显的问题，调整 SAM 2.1 Tiny 在模型列表中的排序位置

### English

- Added Text selection mode: local PP-OCR detects and recognizes text in the browser, with click/drag text boxes, exact-text batch matching, and full text-box rectangles filled directly into the mask unioned with existing brush strokes
- The text OCR model library offers PP-OCRv4 Mobile (default) and PP-OCRv5 Mobile with a persisted selection; entering text mode starts loading the model, the query input and model selector stay enabled while initializing, and switching models cancels the current task and loads or downloads the new model
- Fixed OCR recognition and matching: CTC output decoded as [batch, steps, classes], dictionary whitespace preserved, recognizer input normalized to [-1, 1]; exact-text matching ignores whitespace; uploading an image in text mode auto-detects text boxes
- Fixed model caching: small assets (e.g. the character dictionary) are validated against an expected-size floor in IndexedDB instead of being re-downloaded every time, and cached loads no longer report a false "downloading model" status
- The selected edit mode (paint / region / text) persists across sessions
- Moved the desktop mode switcher to the top-center of the image area with collapse/expand (collapsed shows only a flush arrow tab); mobile hides the collapse button; removed mode button tooltips
- The Text selection title sits above the side panel card as a label and the detect-text button uses a light green background
- Added RepViT-SAM and EfficientViT-SAM L0 to the region detection model library and allowed pinning a default region model
- Fixed the low-contrast active highlight on settings model category tabs and reordered SAM 2.1 Tiny in the model list

## v0.1.9

### 中文

- 扩展区域检测模型库：新增 EdgeSAM（默认）、SlimSAM、EfficientSAM、SAM2 Tiny 等 SAM 系列模型，按体积排序并分组展示
- 区域识别工具改为准星图标，点击画面即可识别区域；画布移动改由平移工具控制，区域模式下支持用橡皮擦擦除蒙版
- 选择模型后自动预取并显示下载进度；MobileSAM 新增 ModelScope 镜像，修复 SAM2 编码器元数据
- 优化移动端模式切换按钮：移至工具栏下方，选中项以描边高亮，移除白色背景

### English

- Expanded the region detection model library with SAM-family models: EdgeSAM (new default), SlimSAM, EfficientSAM, and SAM2 Tiny, grouped and sorted by size
- The region detection tool now uses a crosshair icon and a single click selects a region; panning requires the pan tool, and the eraser can remove masks in region mode
- Selected models are prefetched with download progress shown; added a ModelScope mirror for MobileSAM and fixed SAM2 encoder metadata
- Refined the mobile mode toggle: moved below the tool rail, with the selected item highlighted by an outline and no white background

## v0.1.8

### 中文

- 新增区域识别模式：基于 MobileSAM 点击图片即可选中目标区域，设置页支持按类别选择填充模型与区域检测模型
- 区域识别选区自动按当前笔刷圆角重涂蒙版，并与手动涂抹共用同一套蒙版归一化、孔洞填充、选区裁剪与羽化合成流程，相同蒙版结果一致
- 修复过大的选区在打包版 LaMa 模型中产生黑色涂抹的问题，改为给出提示并保留原图
- 默认启动为涂抹模式，移除错误日志弹窗（出错时仅显示提示消息）
- 修复撤销/重做修复结果时重置当前缩放和平移的问题
- 优化区域模式下的模型选择器布局与显示，区域模型命中缓存时不再弹出下载提示

### English

- Added region detection mode: click an image to select a target region with MobileSAM; settings now group inpainting and region detection models by category
- Region selections are automatically repainted into the mask with the current round brush and share the same normalization, hole filling, ROI cropping, and feathered compositing pipeline as manual brush strokes, so identical masks produce identical results
- Fixed oversized selections producing black smears with packed LaMa models; the app now shows a hint and keeps the original image
- The editor now defaults to paint mode, and the error log popup has been removed in favor of toast messages
- Fixed undo/redo of inpainted results resetting the current zoom and pan
- Improved the model picker layout and visibility in region mode, and cached region models no longer show the download notice

## v0.1.7

### 中文

- 移除 DeepFill v2 模型
- 简化侧边栏：移除处理中提示与后端状态显示
- 最近一次推理耗时移至页脚展示
- 桌面端设置页新增应用内更新下载入口并隐藏桌面版下载；优化更新检查流程并显示最新版本号
- 下载页更新日志改为从本地文件渲染本地化内容，移除重复的版本名副标题

### English

- Removed the DeepFill v2 model
- Simplified the side panel: removed the processing hint and backend status display
- Moved the last inference time to the footer
- Desktop builds now show the in-app update download and hide the desktop download entry; refined the update check flow and surfaced the latest version
- The download page now renders localized changelog from a local file and drops the duplicate release name subtitle

## v0.1.6

### 中文

- 修复切换模型后拖拽绘制蒙版有时断触、只画出一个点的问题
- 优化模型缓存检查：切换模型时只读取缓存元数据，不再反序列化完整模型文件，避免主线程长时间卡顿
- 设置页“重新加载”仅刷新本地模型缓存信息，不再自动下载未缓存模型或访问在线下载源
- 缓存管理卡片移除“已缓存 N 个”标记
- 缩小列表视图批量操作按钮文字
- 网页版新增访问统计，桌面端不加载统计脚本
- 更新日志新增英文内容，GitHub Release 自动生成中英双语发布说明

### English

- Fixed mask strokes sometimes breaking into a single dot while dragging after switching models
- Optimized model cache inspection: switching models now reads lightweight cache metadata only instead of deserializing full model files, preventing long main-thread stalls
- The Settings “Reload” action now only refreshes local model cache info and no longer downloads uncached models or contacts online sources
- Removed the “cached N” badge from the cache management card
- Reduced text size of batch action buttons in list view
- Added analytics to the web app only; desktop builds do not load the tracker
- Added English changelog entries and bilingual GitHub Release notes generation

## v0.1.5

### 中文

- 首页全新改版：新增背景图与装饰元素，优化移动端和桌面端标题、上传框及特性说明布局
- 模型库扩展：新增 MI-GAN 512（默认模型）、LaMa Dynamic 与 DeepFill v2，移除 Hayai Inpaint Nano
- 模型按系列分组展示，支持折叠；设置页视觉间距与滚动条优化
- 模型选择下拉面板支持固定宽度与分组折叠
- 统一页头按钮样式：移动端圆形图标、桌面端胶囊按钮，返回按钮移至图标组最左侧
- 调整设置页导航标签与全站按钮字号

### English

- Fully redesigned homepage: added background artwork and decorative elements, with improved titles, upload box, and feature layout on mobile and desktop
- Expanded model library: added MI-GAN 512 (new default), LaMa Dynamic, and DeepFill v2; removed Hayai Inpaint Nano
- Models are now grouped by family with collapsible groups; refined settings page spacing and scrollbars
- The model picker dropdown now keeps a fixed width and supports collapsing groups
- Unified header button styles: circular icons on mobile, pill buttons on desktop, with the back button placed leftmost
- Adjusted settings navigation tabs and button typography across the app

## v0.1.4

### 中文

- 图片切换器新增列表视图，支持批量选择图片并批量下载、删除
- 设置页布局调整，常规设置移至页面顶部
- 模型下载前先并发探测全部下载源可达性，自动跳过不可达的源，避免在无法访问的源上长时间等待
- 模型镜像源由 hf-mirror.com 切换为 ModelScope

### English

- The image switcher gains a list view with multi-select for batch download and deletion
- Settings page layout refresh: general settings moved to the top
- All model download sources are probed in parallel before downloading; unreachable mirrors are skipped automatically to avoid long waits
- Switched the model mirror from hf-mirror.com to ModelScope

## v0.1.3

### 中文

- 新增桌面版下载页，并提供 Windows NSIS 安装包下载目标
- 桌面端新增启动时检查更新，发现新版本时在右下角展示更新提示
- 设置页关于区域当前版本右侧新增“检查更新”按钮（仅桌面端显示），点击后显示检查中状态，并通过提示反馈检查结果
- 应用图标更换为 favicon，并统一页头组件与排版

### English

- Added a desktop download page with a Windows NSIS installer target
- Desktop builds now check for updates on startup and show a notice in the bottom-right corner when a new version is available
- Added a “Check for updates” button next to the current version in Settings → About (desktop only), with an in-progress state and toast feedback
- Replaced the app icon with the favicon and unified header components and typography

## v0.1.2

### 中文

- 支持批量上传、切换和管理多张图片，并在图片切换器中展示处理状态
- 新增批量修复：一键处理全部仅处理已涂抹蒙版的图片，并支持将蒙版应用到全部图片
- 新增批量并发设置，默认 3 并发，最高为 CPU 核心数减 1（预留 1 核用于界面渲染）
- 新增桌面端图片切换按钮，优化图片切换器在桌面端与移动端的布局和层级
- 撤销/重做支持回退与恢复修复后的图片结果
- 修复后的图片在重新涂抹蒙版时隐藏已完成标记
- 侧边栏支持清空全部图片，操作区域不再固定在顶部，随面板一起滚动

### English

- Batch upload, switching, and management for multiple images, with per-image processing status in the switcher
- New batch repair: “process all” only runs images with painted masks, and masks can be applied to all images
- Configurable batch concurrency, default 3, capped at CPU cores minus 1 (one core reserved for UI rendering)
- Added desktop prev/next buttons and refined the switcher layout and layering on desktop and mobile
- Undo/redo now covers inpainted image results
- The “done” badge is hidden when repainting the mask on a completed image
- The sidebar supports clearing all images, and its action area scrolls with the panel instead of staying pinned

## v0.1.0

### 中文

首个公开版本。

- 浏览器本地水印擦除与蒙版修复：涂抹或框选蒙版，LaMa 模型通过 onnxruntime-web 在本机 WASM 中补全画面，图片不会上传
- 蒙版绘制支持画笔与矩形工具，可平移缩放画布，多级撤销重做（Ctrl+Z / Ctrl+Y）
- 模型缓存于浏览器 IndexedDB，下载一次后续秒开；Hugging Face 下载失败自动回落镜像源
- 设置页支持模型管理（下载、重新下载、删除、设为默认模型）、缓存管理与界面外观（明暗主题、语言切换）
- 主页与设置页之间客户端路由切换，无需整页刷新；页头新增 GitHub 仓库入口
- Electron 桌面端支持：Windows 便携版、Linux AppImage、Linux deb 安装包、macOS DMG（Intel / Apple Silicon）

### English

First public release.

- In-browser watermark removal with mask inpainting: brush or rectangle masks; LaMa runs fully in local WASM via onnxruntime-web — images never leave your device
- Brush and rectangle mask tools with pan/zoom canvas and multi-step undo/redo (Ctrl+Z / Ctrl+Y)
- Models cache in IndexedDB for instant reloads; downloads automatically fall back to mirrors when Hugging Face fails
- Settings include model management (download, re-download, delete, set default), cache management, and appearance (theme and language)
- Client-side routing between home and settings without full page reloads; GitHub repo link in the header
- Electron desktop builds: Windows portable, Linux AppImage/deb, macOS DMG (Intel / Apple Silicon)
