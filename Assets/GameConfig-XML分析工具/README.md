# GameConfig XML 分析工具

独立的浏览器端 XML 清单筛选工具。整个文件夹可以单独复制到其他位置使用，不依赖旁边的 Bundle 工具或父目录文件。

## 全自动打开

从项目根目录双击「打开工具导航.cmd」进入本机导航后，点击本工具即自动在浏览器打开本地 XML 网页；不启动解析服务，不占用工具端口，也不依赖导航持续运行。独立使用仍可双击本目录启动脚本或 index.html。

## 直接使用

双击 `启动XML分析工具.cmd`，或者直接用浏览器打开 `index.html`。无需安装 Node.js、Python 或 npm 依赖。

拖入 `GameConfig.xml`，或点击导入、粘贴 XML。文件在浏览器内处理，不上传。

## 功能

- 按 Name 包含、全部关键词、精确、开头、结尾匹配。
- 按 FileSize 数值升序或降序排序，以及大小范围筛选。
- 按 IsDLC 为 True、False、未知筛选。
- 区分普通资源与 manifest，支持组合筛选、分页、详情。
- 展示 CRC32、MD5 等已有元数据，不计算或破解这些值。
- 导出全部筛选结果 CSV，不限于当前页。
- 支持 UTF-8、UTF-16；默认文件上限 50 MiB。

支持 `<Files>` 根节点下的 `<File Name="example" FileSize="1024" IsDLC="False" />`。无效记录会跳过并提示，不接受 DOCTYPE / ENTITY 声明。

## 可选：通过本机网址使用

安装 Node.js 18+，在本文件夹运行 `npm start`，打开 http://127.0.0.1:8765/index.html 。运行网页无需 `npm install`。

PowerShell 更换端口：`$env:PORT='8775'; npm start`。

## 开发测试

- `npm test`：核心逻辑测试，无需安装依赖。
- `npm install` 后运行 `npm run test:browser`：使用本机 Microsoft Edge 验证导入、筛选、导出、离线和移动端布局。
- 可设置 `GAMECONFIG_XML` 指定实际 XML 测试文件。

## 文件说明

- `index.html`、`styles.css`：页面与样式。
- `app.js`、`core.js`：交互与筛选导出逻辑。
- `启动XML分析工具.cmd`：直接打开离线网页。
- `server.cjs`：可选的本机静态服务，仅监听 127.0.0.1。
- `*.test.cjs`、`package*.json`：开发测试配置。

本工具不会修改原始 XML。刷新前请导出需要保留的筛选结果。
