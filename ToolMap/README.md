# ToolMap · 索引与自动导航

- `ToolMap.json`：唯一人工维护源。directory 相对项目根目录，entry、sources、automation.entry 相对工具目录。
- `ToolMap.md`：生成的人工/AI 工具用途与路径索引。
- `index.html`：生成的离线网页，也由本机导航服务提供，自动模式下点击工具直接启动。

日常使用请双击根目录 `打开工具导航.cmd`。本机导航默认为 http://127.0.0.1:8764/index.html ，无需下载脚本或确认启动弹窗。

直接双击本目录 HTML 只进入离线备用模式，不会执行程序。下载快捷方式仍作为离线备用选项保留。

修改 JSON 或 `Assets/development/scripts/toolmap.template.html` 后执行 `npm --prefix Assets/development run toolmap:build` 和 `toolmap:check`。不要直接改生成文件。

自动启动只使用已登记的工具/功能。Bundle 的 automation 声明 Node 入口，Node 子进程在 IPC 中报告就绪 URL 后与导航断开连接，保持独立运行。XML 直接打开自己的本地 HTML，不依赖其他工具或服务。

导航关闭与工具关闭分别释放各自端口，不会把导航变成工具业务实现的依赖。
