<!-- 自动生成：请修改 ToolMap/ToolMap.json 后在项目根目录运行 npm --prefix Assets/development run toolmap:build。 -->
# ToolMap · 工具索引

点击打开工具即可自动启动并进入工具页面；各工具独立运行，用完关闭页面自动释放端口。

## 快速入口

- 用户导航：双击根目录 `打开工具导航.cmd` 自动进入本机导航。
- 本机导航中点击工具即自动启动并打开，不显示启动步骤弹窗；直接双击 `ToolMap/index.html` 仅为离线备用模式。
- AI 定位：先按下面的名称、作用、页面与实现文件路径查找；机器可读取 `ToolMap/ToolMap.json`。
- 维护：修改 `ToolMap/ToolMap.json` → `npm --prefix Assets/development run toolmap:build` → `npm --prefix Assets/development run toolmap:check`。
- 项目归类：`Assets/` 集中放各独立工具与 `Assets/development/` 开发维护目录；根目录的 `ToolMap/` 保留索引与导航。
- 下列工具文件路径均相对项目根目录，而非本文档目录；每个工具都可单独复制，导航不是工具运行依赖。

## 工具目录

- [GameConfig XML 分析工具](#gameconfig-xml)：筛选打包文件清单，按 Name 查找资源、按 FileSize 排序、按 IsDLC 区分下载资源，并导出结果。 目录：`Assets/GameConfig-XML分析工具/`
- [Unity Bundle 分析工具](#unity-bundle)：拖入普通 UnityFS Bundle，生成类型占比、资源明细、重复纹理与优化建议，支持筛选和报告导出。 目录：`Assets/Unity-Bundle分析工具/`

<a id="gameconfig-xml"></a>
## GameConfig XML 分析工具

- 稳定 ID：`gameconfig-xml`；类别：清单分析。
- 作用：筛选打包文件清单，按 Name 查找资源、按 FileSize 排序、按 IsDLC 区分下载资源，并导出结果。
- 目录：`Assets/GameConfig-XML分析工具/`
- 网页：`Assets/GameConfig-XML分析工具/index.html`
- 启动脚本：`Assets/GameConfig-XML分析工具/启动XML分析工具.cmd`
- 使用说明：`Assets/GameConfig-XML分析工具/README.md`
- 输入：GameConfig.xml；粘贴的 XML 清单。
- 输出：全部筛选结果 CSV。
- 新文件处理：浏览器内处理。
- 本机网址（须先启动服务）：`http://127.0.0.1:8765/index.html`

### 运行条件

- 现代浏览器；离线使用无需安装 Node.js 或 Python。
- 可选本机服务需要 Node.js 18+，在工具目录运行 npm start。

### 使用步骤

1. 通过根目录一键入口打开本机导航，点击打开工具即可自动打开 XML 网页；也可独立双击工具目录的启动脚本或 index.html。
2. 拖入 XML、选择文件或粘贴内容。
3. 组合名称、大小、IsDLC 等条件后查看或导出。

### 功能与实现路径

#### XML 名称与 IsDLC 筛选

- 功能 ID：`gameconfig-xml/filter`
- 作用：按 Name 包含、精确等方式匹配，组合 IsDLC、文件类型和体积范围缩小结果。
- 页面位置：筛选条件
- 页面路径：`Assets/GameConfig-XML分析工具/index.html#filter-title`
- 实现文件：
  - `Assets/GameConfig-XML分析工具/app.js`
  - `Assets/GameConfig-XML分析工具/core.js`

#### XML 资源明细与 FileSize 排序

- 功能 ID：`gameconfig-xml/resources`
- 作用：按实际字节数升降序排列，分页查看资源，点击名称查看详情和已有元数据。
- 页面位置：资源文件列表 → 排序 / 点击名称
- 页面路径：`Assets/GameConfig-XML分析工具/index.html#results-title`
- 实现文件：
  - `Assets/GameConfig-XML分析工具/app.js`
  - `Assets/GameConfig-XML分析工具/core.js`

#### XML 筛选结果导出

- 功能 ID：`gameconfig-xml/export`
- 作用：导出所有匹配记录的 CSV，不限于当前页，保留原始 FileSize 字节数。
- 页面位置：页面顶部 → 导出结果
- 页面路径：`Assets/GameConfig-XML分析工具/index.html#export-button`
- 实现文件：
  - `Assets/GameConfig-XML分析工具/app.js`
  - `Assets/GameConfig-XML分析工具/core.js`

<a id="unity-bundle"></a>
## Unity Bundle 分析工具

- 稳定 ID：`unity-bundle`；类别：资源分析。
- 作用：拖入普通 UnityFS Bundle，生成类型占比、资源明细、重复纹理与优化建议，支持筛选和报告导出。
- 目录：`Assets/Unity-Bundle分析工具/`
- 网页：`Assets/Unity-Bundle分析工具/index.html`
- 启动脚本：`Assets/Unity-Bundle分析工具/启动Bundle分析工具.cmd`
- 使用说明：`Assets/Unity-Bundle分析工具/README.md`
- 输入：普通未加密 UnityFS Bundle（含无后缀文件）；本工具导出的完整历史 JSON。
- 输出：中文 Markdown 报告；完整 JSON 分析数据；全部或筛选后的资源 CSV。
- 新文件处理：本机服务解析。
- 本机网址（须先启动服务）：`http://127.0.0.1:8766/index.html`

### 运行条件

- 离线查看内置报告与历史 JSON 只需现代浏览器。
- 解析新 Bundle 需要 Node.js 18+ 和 uv，或配置 BUNDLE\_PYTHON 并安装 analysis/requirements.txt 中的依赖。
- 首次解析可能下载 Python 与依赖；Bundle 内容仅传给本机服务。
- 最后工具页面关闭约 8 秒后自动释放端口；启动后 2 分钟未打开页面也会退出。

### 使用步骤

1. 通过根目录一键入口打开本机导航，直接点击打开工具；服务自动启动或复用并进入解析页面，无需下载脚本或确认弹窗。
2. 在自动打开的实际本机网址拖入 Bundle；使用时保留服务窗口，地址以窗口显示为准。
3. 需要保留结果先导出完整 JSON；用完点击顶部退出工具，或关闭所有工具页面，服务会自动释放端口。

### 功能与实现路径

#### Bundle 退出与端口释放

- 功能 ID：`unity-bundle/lifecycle`
- 作用：退出本页解析功能，或在最后工具页面关闭约 8 秒后自动结束服务并释放端口；刷新和其他标签页不会被误关闭。
- 页面位置：顶部退出工具 / 关闭全部工具标签页
- 页面路径：`Assets/Unity-Bundle分析工具/index.html#overview`
- 实现文件：
  - `Assets/Unity-Bundle分析工具/session-lifecycle.cjs`
  - `Assets/Unity-Bundle分析工具/bundle-app.js`
  - `Assets/Unity-Bundle分析工具/bundle-api.cjs`
  - `Assets/Unity-Bundle分析工具/server.cjs`
  - `Assets/Unity-Bundle分析工具/startup.cjs`

#### Bundle 拖入解析与报告生成

- 功能 ID：`unity-bundle/analysis`
- 作用：通过本机 Node.js / Python 服务读取普通 UnityFS Bundle，重新生成当前文件报告。
- 页面位置：启动本机服务 → 导入 Bundle / 拖入文件
- 页面路径：`Assets/Unity-Bundle分析工具/index.html#overview`
- 实现文件：
  - `Assets/Unity-Bundle分析工具/server.cjs`
  - `Assets/Unity-Bundle分析工具/startup.cjs`
  - `Assets/Unity-Bundle分析工具/bundle-api.cjs`
  - `Assets/Unity-Bundle分析工具/analysis/analyze_uploaded_bundle.py`
  - `Assets/Unity-Bundle分析工具/analysis/inspect_bundle.py`

#### Bundle 资源占比

- 功能 ID：`unity-bundle/overview`
- 作用：区分磁盘体积与解压体积，按资源类型统计占比并查看最大资源。占比不代表下载占比或运行时内存。
- 页面位置：分析概览
- 页面路径：`Assets/Unity-Bundle分析工具/index.html#overview`
- 实现文件：
  - `Assets/Unity-Bundle分析工具/bundle-app.js`
  - `Assets/Unity-Bundle分析工具/bundle-core.js`

#### Bundle 资源明细

- 功能 ID：`unity-bundle/resources`
- 作用：按名称、路径、对象 ID、类型、格式、大小与重复状态筛选；排序、查看详情并导出匹配 CSV。
- 页面位置：资源明细
- 页面路径：`Assets/Unity-Bundle分析工具/index.html#resources`
- 实现文件：
  - `Assets/Unity-Bundle分析工具/bundle-app.js`
  - `Assets/Unity-Bundle分析工具/bundle-core.js`

#### Bundle 重复纹理

- 功能 ID：`unity-bundle/duplicates`
- 作用：查看编码内容相同的纹理组、源路径与额外负载；替换前仍需核对引用及导入设置。
- 页面位置：重复纹理
- 页面路径：`Assets/Unity-Bundle分析工具/index.html#duplicates`
- 实现文件：
  - `Assets/Unity-Bundle分析工具/bundle-app.js`
  - `Assets/Unity-Bundle分析工具/bundle-core.js`
  - `Assets/Unity-Bundle分析工具/analysis/analyze_uploaded_bundle.py`

#### Bundle 原因与优化建议

- 功能 ID：`unity-bundle/advice`
- 作用：结合当前文件的纹理、音频与其他资源数据给出原因和优先建议，估算预算需重新打包验证。
- 页面位置：优化建议
- 页面路径：`Assets/Unity-Bundle分析工具/index.html#advice`
- 实现文件：
  - `Assets/Unity-Bundle分析工具/bundle-core.js`
  - `Assets/Unity-Bundle分析工具/bundle-app.js`

#### Bundle 报告导出与历史查看

- 功能 ID：`unity-bundle/export`
- 作用：导出 Markdown、JSON、CSV；导入历史 JSON 后离线筛选，无需重新解析 Bundle。
- 页面位置：顶部导出报告 / 拖入区导入历史 JSON
- 页面路径：`Assets/Unity-Bundle分析工具/index.html#overview`
- 实现文件：
  - `Assets/Unity-Bundle分析工具/bundle-app.js`
  - `Assets/Unity-Bundle分析工具/bundle-core.js`
