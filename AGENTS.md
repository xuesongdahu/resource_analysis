# 项目工作约定

1. 先读 `ToolMap/ToolMap.md`；`ToolMap/ToolMap.json` 是唯一索引源。
2. 各工具在 Assets 下独立、自包含，业务运行不依赖兄弟工具、父目录代码或父目录 node_modules。
3. 根目录一键脚本启动本机导航；点击工具即自动打开，不再显示下载/启动步骤弹窗。直接双击 HTML 是离线备用方式。
4. 导航仅通过 ToolMap 的公开 HTML 或 automation Node 入口启动工具，不能导入业务模块；Node 子进程用 IPC 报告就绪并独立运行。导航关闭不得结束仍在使用的工具。
5. 启动接口必须本机绑定、同源检查和随机凭据保护，只接受登记 ID，不接受任意程序路径或命令。离线 HTML 不发起启动接口或外网请求。
6. 文件归类：Assets 放工具；Assets/development 放本机导航、npm 配置、开发依赖和测试；ToolMap 放索引与生成导航；其余根目录只留规则、README、忽略配置和启动入口。
7. 修改索引后运行 `npm --prefix Assets/development run toolmap:build`；交付前运行 toolmap:check、test，界面/入口变更再运行 test:browser。
8. 各工具仍有独立 CLI、README、依赖声明和测试；原始 XML、Bundle 只读。

完整规则见 `.cursor/rules/tool-isolation-and-map.mdc`。
