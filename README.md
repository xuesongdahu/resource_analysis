# 包体分析工具

## 全自动使用

1. 双击根目录 **`打开工具导航.cmd`**。
2. 浏览器自动进入本机导航，默认 http://127.0.0.1:8764/index.html 。
3. 点击任意工具的 **「打开工具」**，自动打开对应工具，不再显示启动步骤弹窗，也不需要下载或手动运行另一个脚本。

XML 工具直接由系统浏览器打开本地网页，不占用解析服务端口；Bundle 工具由导航后台启动自己的独立服务，准备就绪后自动进入实际 HTTP 地址。端口占用时自动避让。

全自动导航需要 Node.js 18+。Bundle 解析还需要其自身 README 声明的 Python/uv 环境，当前机器已具备；网页与文件内容均在本机处理。

## 退出与端口释放

- 关闭最后一个导航页面约 8 秒后，导航服务退出并释放端口；启动后 2 分钟未打开页面也会退出。
- 导航关闭不会终止已经打开的工具。Bundle 服务由自己的页面生命周期独立管理，最后工具页面关闭约 8 秒后退出；也可点击工具内「退出工具」。
- XML 默认使用本地网页，没有服务端口需要释放。
- 不会自动终止其他程序的占用进程。

## 离线备用入口

直接打开 `ToolMap/index.html` 仍可离线查看索引、使用 XML 或查看 Bundle 历史报告，但浏览器本身不能执行本机程序。需要一键启动时，使用根目录 `.cmd` 入口进入本机导航。

工具仍可完全独立使用：`Assets/GameConfig-XML分析工具/启动XML分析工具.cmd`、`Assets/Unity-Bundle分析工具/启动Bundle分析工具.cmd`。导航不是工具业务运行依赖。

## 目录

- `Assets/GameConfig-XML分析工具/`：XML 清单筛选、排序、详情与导出。
- `Assets/Unity-Bundle分析工具/`：Bundle 解析、占比、筛选、重复纹理与报告导出；analysis 存工具自己的分析脚本和结果。
- `Assets/development/`：本机导航启动器、生成器、开发依赖与统一测试。
- `ToolMap/`：唯一索引源、生成的索引文档与网页。
- `.cursor/`、`AGENTS.md`：项目工作规则。

## 索引维护与安全边界

修改 `ToolMap/ToolMap.json` 后执行 `npm --prefix Assets/development run toolmap:build`，禁止直接编辑生成的 Markdown/HTML。本机服务工具需登记 automation 的 Node 入口；启动器只接受登记工具 ID 与功能 ID，不接受用户传入程序路径或命令。

本机导航仅绑定 127.0.0.1；启动接口检查 Host、同源 Origin、专用随机凭据和 JSON 大小，不允许第三方网站任意启动程序。HTTP 只公开导航、索引和登记的 README，不公开业务源代码、用户文件或分析数据。

## 开发命令

- `npm --prefix Assets/development run toolmap:build` / `toolmap:check`：生成 / 检查索引与导航。
- `npm --prefix Assets/development test`：索引、安全接口、启动与各工具核心测试。
- `npm --prefix Assets/development run test:browser`：离线、本机一键启动、真实分析与端口释放验证。
- `npm --prefix Assets/development start`：启动本机导航。
- `npm --prefix Assets/development run start:bundle` / `start:xml`：独立启动对应工具服务。

首次浏览器测试先执行 `npm --prefix Assets/development ci` 与 `npm --prefix Assets/development run setup:browser`，需本机 Edge，建议 Node.js 20+。各工具仍有自己的独立测试命令。

原始 XML、Bundle 保持只读。
