# 开发维护与本机导航

本目录不是业务工具的代码依赖。工具在自己的文件夹内仍可独立运行。

## 本机导航

- 根目录 `打开工具导航.cmd` 或 `npm --prefix Assets/development start`：启动自动导航，默认 8764，冲突时自动避让。
- `scripts/navigation-server.cjs`：只公开导航、索引与登记的 README；同源随机凭据保护的 POST /api/launch 按工具 ID 启动，拒绝任意路径/命令。
- `scripts/native-launcher.cjs`：XML 使用系统打开公开 HTML；Bundle 通过已登记的 automation Node 入口启动。Node 用 IPC 回报就绪，前端自动进入实际 URL。
- 导航最后页面关闭约 8 秒后退出，启动后 2 分钟无页面也退出；等待进行中的启动完成后释放。已启动的工具独立管理自己的生命周期。

## 文件分类

package.json / package-lock.json 管理开发命令；node_modules 是本目录自己的开发依赖；scripts 放实现、模板与测试；artifacts 放项目截图。

ToolMap/ToolMap.json、ToolMap.md 和 index.html 均保留在项目根目录的 ToolMap 文件夹。构建将模板与离线备用快捷方式代码内联进 HTML。本机服务器只在提供页面时注入随机启动凭据，不将凭据写入生成文件。

## 命令（项目根目录）

- `npm --prefix Assets/development run toolmap:build` / `toolmap:check`：生成 / 检查索引。
- `npm --prefix Assets/development test`：索引、启动接口安全、IPC 与各工具逻辑验证。
- `npm --prefix Assets/development run test:browser`：离线及全自动一键启动、真实 Bundle 解析和端口释放。
- 首次浏览器测试先 `npm --prefix Assets/development ci`，再 `npm --prefix Assets/development run setup:browser`，需本机 Edge、建议 Node.js 20+。

运行导航与生成器仅依赖 Node.js 内置模块；业务工具各自的运行环境见各自 README。

## IPC 启动约定

ToolMap 中本机服务工具声明 automation.runtime=node 与 automation.entry。进程在自身目录执行，PORT 来自登记的首选服务地址，OPEN_BROWSER=0，由导航打开就绪页。

就绪消息为 type=tool-ready、url=实际 127.0.0.1 HTTP 地址；错误消息为 type=tool-error、error=说明。发送完成后断开 IPC，工具不再依赖导航进程。普通 CLI 没有 IPC 时行为保持不变。

此处仅是公开的启动协议，导航不能导入工具内部 API、解析器或样式。
