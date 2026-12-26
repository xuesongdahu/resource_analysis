# ToolMap 生成与测试脚本

本目录只存项目维护实现。索引数据与生成结果放在项目的 `ToolMap/`，npm 配置与依赖放在本目录上一级 `development/`。

## 数据结构

源文件为 `ToolMap/ToolMap.json`。根字段：`schemaVersion: 1`、`title`、`description`、`tools`。

每个工具记录：

- `id`：稳定小写英文 ID。
- `name`、`category`、`summary`：名称、类别和作用。
- `directory`：`Assets/` 下的独立工具文件夹，使用项目根目录相对路径，例如 `Assets/Unity-Bundle分析工具`；不允许共用目录或使用 development 等维护目录。
- `entry`、`readme`、`launcher`：相对工具目录的网页、说明和启动脚本路径。
- `keywords`、`inputs`、`outputs`：搜索词、输入和输出的字符串数组。
- `usage.mode`：`offline` 表示新文件可在浏览器内处理，`local-service` 表示新文件需本机服务。
- `usage.requirements`、`usage.steps`：运行条件与步骤。
- `usage.serviceUrl`：明确端口的 127.0.0.1 HTTP 网页地址；本机服务模式必填。
- `automation`：本机服务工具必填，runtime 为 `node`，entry 为本工具目录内的启动脚本；该脚本通过 IPC 报告 tool-ready 的实际 URL，发送后断开 IPC。普通 CLI 启动仍不依赖导航。
- `features`：各项包含 `id`、`name`、`purpose`、`location`、`entry` 和 `sources`。
- 功能 `entry` 支持工具自身实现的页面锚点；`sources` 是该工具内的实现文件路径数组。

路径使用 `/`，不含绝对路径、上级跳转、外部 URL 或符号链接越界。Markdown 中工具路径仍相对项目根目录；HTML 工具链接相对 ToolMap 目录，自动加 `../`。

## 实现与验证

- `build-toolmap.cjs`：校验索引并生成导航和文档，不依赖第三方模块。
- `toolmap.template.html`：导航样式和交互模板，调整后需重新生成。
- `toolmap.test.cjs`：索引、路径、目录分类、转义和生成稳定性测试。
- `launcher-shortcut.js`：离线导航的 Windows .cmd 快捷方式生成器，由构建脚本内联进 HTML，不需要额外运行文件。根据 ToolMap 的 launcher 路径与网页本地位置生成目标路径，下载后须手动双击。
- `launcher-shortcut.test.cjs`：路径校验、批处理字符转义与真实 Windows 启动调用测试。
- `toolmap-browser.test.cjs`：离线导航、筛选、功能直达、快捷方式下载、复制命令提示、移动端测试；截图写入 `Assets/development/artifacts/`。

从根目录使用 `npm --prefix Assets/development run toolmap:build` / `toolmap:check` / `test:toolmap`。

路径检查与基础跨目录引用检查不能替代完整代码审查；新增工具仍应验证其文件夹单独复制后可运行。原始 XML 和 Bundle 保持只读。
