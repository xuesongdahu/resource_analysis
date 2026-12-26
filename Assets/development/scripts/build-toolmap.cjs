"use strict";
// Project maintenance only. Tools never import this generator or ToolMap.
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.resolve(__dirname, "../../..");
const text = (value, label) => {
  if (typeof value !== "string" || !value.trim() || /[\x00-\x1f]/.test(value)) throw new Error(`${label} 必须为非空单行文本`);
  return value;
};
const list = (value, label) => {
  if (!Array.isArray(value) || !value.length) throw new Error(`${label} 必须为非空数组`);
  value.forEach(item => text(item, label));
};
const contained = (base, target) => {
  const relative = path.relative(base, target);
  return relative !== "" && !relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative);
};
function relativePath(value, label) {
  text(value, label);
  if (/[\\<>:"|?*%#`]/.test(value) || value.split("/").some(part => !part || part === "." || part === "..") || path.isAbsolute(value)) {
    throw new Error(`${label} 必须为不含上级跳转的相对路径，分隔符使用 /`);
  }
  return value;
}
function entryPath(value, label) {
  text(value, label);
  const [file, fragment, extra] = value.split("#");
  relativePath(file, label);
  if (extra !== undefined || (fragment !== undefined && !/^[a-zA-Z][\w-]*$/.test(fragment))) throw new Error(`${label} 页面锚点无效`);
  if (!file.endsWith(".html")) throw new Error(`${label} 必须指向 HTML`);
  return file;
}
function existing(base, value, kind, label) {
  const target = path.resolve(base, value);
  if (!contained(base, target) || !fs.existsSync(target)) throw new Error(`${label} 路径不存在或越界：${value}`);
  const real = fs.realpathSync(target);
  if (!contained(fs.realpathSync(base), real)) throw new Error(`${label} 不得通过链接引用外部路径`);
  const stat = fs.statSync(target);
  if (!(kind === "directory" ? stat.isDirectory() : stat.isFile())) throw new Error(`${label} 类型无效：${value}`);
}
function validateMap(map, root = ROOT) {
  if (!map || map.schemaVersion !== 1 || !Array.isArray(map.tools) || !map.tools.length) throw new Error("ToolMap 版本或工具列表无效");
  text(map.title, "title"); text(map.description, "description");
  const ids = new Set(), dirs = new Set();
  for (const tool of map.tools) {
    if (!tool || typeof tool.id !== "string" || !/^[a-z][a-z0-9-]*$/.test(tool.id)) throw new Error("工具 ID 必须为稳定的小写英文标识");
    if (ids.has(tool.id)) throw new Error(`工具 ID 重复：${tool.id}`);
    ids.add(tool.id);
    for (const key of ["name", "summary", "category"]) text(tool[key], `${tool.id}.${key}`);
    relativePath(tool.directory, "directory");
    const segments = tool.directory.split("/");
    if (segments.length !== 2 || segments[0] !== "Assets" || segments[1].startsWith(".") || ["toolmap", "development", "scripts", "node_modules"].includes(segments[1].toLowerCase())) throw new Error("每个工具必须位于 Assets 下自己的独立工具目录，不能使用维护目录");
    const dirKey = tool.directory.toLowerCase();
    if (dirs.has(dirKey)) throw new Error(`多个工具共用目录：${tool.directory}`);
    dirs.add(dirKey);
    existing(root, tool.directory, "directory", tool.name);
    const base = path.join(root, tool.directory);
    existing(base, entryPath(tool.entry, "entry"), "file", "entry");
    for (const key of ["readme", "launcher"]) existing(base, relativePath(tool[key], key), "file", key);
    if(tool.usage?.mode==="local-service") {
      if(!tool.automation||tool.automation.runtime!=="node")throw new Error("本机服务工具必须登记 Node 自动启动入口");
      if(!/\.(?:cjs|mjs|js)$/.test(relativePath(tool.automation.entry,"automation.entry")))throw new Error("自动启动入口必须是 Node 脚本");
      existing(base,tool.automation.entry,"file","automation.entry");
    }
    for (const key of ["keywords", "inputs", "outputs"]) list(tool[key], key);
    const usage = tool.usage;
    if (!usage || !["offline", "local-service"].includes(usage.mode)) throw new Error("usage.mode 无效");
    list(usage.requirements, "requirements"); list(usage.steps, "steps");
    if (usage.mode === "local-service" && !usage.serviceUrl) throw new Error("本机服务工具必须声明 serviceUrl");
    if (usage.serviceUrl !== undefined) {
      text(usage.serviceUrl, "serviceUrl");
      const url = new URL(usage.serviceUrl);
      if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\//.test(usage.serviceUrl) || url.hostname !== "127.0.0.1" || url.username || url.password || url.search || url.hash || !url.pathname.endsWith(".html")) throw new Error("serviceUrl 只能为明确端口的本机 HTTP 页面");
    }
    if (!Array.isArray(tool.features) || !tool.features.length) throw new Error("工具必须记录功能列表");
    const featureIds = new Set();
    for (const feature of tool.features) {
      if (!feature || typeof feature.id !== "string" || !/^[a-z][a-z0-9-]*$/.test(feature.id) || featureIds.has(feature.id)) throw new Error("功能 ID 无效或重复");
      featureIds.add(feature.id);
      for (const key of ["name", "purpose", "location"]) text(feature[key], `feature.${key}`);
      existing(base, entryPath(feature.entry, "feature.entry"), "file", "feature.entry");
      list(feature.sources, "sources");
      for (const source of feature.sources) existing(base, relativePath(source, "source"), "file", "source");
    }
  }
  return map;
}
const html = value => String(value).replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"})[c]);
const md = value => String(value).replace(/[\\`*_[\]<>#]/g, "\\$&");
const code = value => "`" + value + "`";
const full = (tool, relative) => tool.directory + "/" + relative;
function href(value) {
  const [file, fragment] = value.split("#");
  return "../" + file.split("/").map(encodeURIComponent).join("/") + (fragment ? "#" + encodeURIComponent(fragment) : "");
}
function renderMarkdown(map) {
  const lines = ["<!-- 自动生成：请修改 ToolMap/ToolMap.json 后在项目根目录运行 npm --prefix Assets/development run toolmap:build。 -->", "# ToolMap · 工具索引", "", md(map.description), "", "## 快速入口", "", "- 用户导航：双击根目录 `打开工具导航.cmd` 自动进入本机导航。", "- 本机导航中点击工具即自动启动并打开，不显示启动步骤弹窗；直接双击 `ToolMap/index.html` 仅为离线备用模式。", "- AI 定位：先按下面的名称、作用、页面与实现文件路径查找；机器可读取 `ToolMap/ToolMap.json`。", "- 维护：修改 `ToolMap/ToolMap.json` → `npm --prefix Assets/development run toolmap:build` → `npm --prefix Assets/development run toolmap:check`。", "- 项目归类：`Assets/` 集中放各独立工具与 `Assets/development/` 开发维护目录；根目录的 `ToolMap/` 保留索引与导航。", "- 下列工具文件路径均相对项目根目录，而非本文档目录；每个工具都可单独复制，导航不是工具运行依赖。", "", "## 工具目录", ""];
  for (const tool of map.tools) lines.push(`- [${md(tool.name)}](#${tool.id})：${md(tool.summary)} 目录：${code(tool.directory + "/")}`);
  for (const tool of map.tools) {
    lines.push("", `<a id="${tool.id}"></a>`, `## ${md(tool.name)}`, "", `- 稳定 ID：${code(tool.id)}；类别：${md(tool.category)}。`, `- 作用：${md(tool.summary)}`, `- 目录：${code(tool.directory + "/")}`, `- 网页：${code(full(tool, tool.entry))}`, `- 启动脚本：${code(full(tool, tool.launcher))}`, `- 使用说明：${code(full(tool, tool.readme))}`, `- 输入：${tool.inputs.map(md).join("；")}。`, `- 输出：${tool.outputs.map(md).join("；")}。`, `- 新文件处理：${tool.usage.mode === "offline" ? "浏览器内处理" : "本机服务解析"}。`);
    if (tool.usage.serviceUrl) lines.push(`- 本机网址（须先启动服务）：${code(tool.usage.serviceUrl)}`);
    lines.push("", "### 运行条件", "", ...tool.usage.requirements.map(item => "- " + md(item)), "", "### 使用步骤", "", ...tool.usage.steps.map((item, index) => `${index + 1}. ${md(item)}`), "", "### 功能与实现路径");
    for (const feature of tool.features) lines.push("", `#### ${md(feature.name)}`, "", `- 功能 ID：${code(tool.id + "/" + feature.id)}`, `- 作用：${md(feature.purpose)}`, `- 页面位置：${md(feature.location)}`, `- 页面路径：${code(full(tool, feature.entry))}`, "- 实现文件：", ...feature.sources.map(source => "  - " + code(full(tool, source))));
  }
  return lines.join("\n") + "\n";
}
function renderCard(tool, index) {
  const mode = tool.usage.mode;
  const command = "& '.\\" + full(tool, tool.launcher).replace(/\//g, "\\").replace(/'/g, "''") + "'";
  const searchable = [tool.id, tool.name, tool.category, tool.summary, tool.directory, ...tool.keywords, ...tool.inputs, ...tool.outputs, ...tool.features.flatMap(f => [f.name, f.purpose, f.location, ...f.sources])].join(" ");
  return `<article class="tool-card" id="${tool.id}" data-mode="${mode}" data-category="${html(tool.category)}" data-search="${html(searchable)}" data-features="${tool.features.length}">
    <div class="card-heading"><span class="tool-number">${String(index + 1).padStart(2, "0")}</span><div><div class="badges"><span>${html(tool.category)}</span><span class="mode-badge">${mode === "offline" ? "浏览器内处理" : "新 Bundle 需本机服务"}</span></div><h2>${html(tool.name)}</h2></div></div>
    <p class="summary">${html(tool.summary)}</p>
    <div class="tags">${tool.keywords.slice(0, 6).map(k => `<span>${html(k)}</span>`).join("")}</div>
    <div class="actions"><a class="button primary" data-entry href="${href(full(tool, tool.entry))}" title="在本机导航中直接自动打开工具">打开工具<span aria-hidden="true"> ↗</span></a><button class="button secondary shortcut-button" type="button" data-launcher="${href(full(tool, tool.launcher))}" data-shortcut-name="${tool.id}-启动快捷方式.cmd">下载启动快捷方式</button>${tool.usage.serviceUrl ? `<a class="button secondary" data-service href="${html(tool.usage.serviceUrl)}">打开本机服务</a>` : ""}${mode === "local-service" ? `<a class="doc-link" data-offline href="${href(full(tool, tool.entry))}">仅离线查看</a>` : ""}<a class="doc-link" href="${href(full(tool, tool.readme))}">使用说明 ↗</a></div>
    <p class="service-hint">${mode === "offline" ? "打开工具即可导入 XML；也可下载快捷方式，保存到桌面后双击打开。" : "全自动启动请通过根目录一键入口打开本机导航，点击工具即可；本页是离线导航，仍可选择仅离线查看或使用独立启动脚本。"}浏览器不能直接运行本机脚本；项目移动后需重新下载快捷方式。</p>
    <div class="path-box"><span class="label">工具目录</span><code>${html(tool.directory)}/</code><span class="label">启动脚本</span><code>${html(full(tool, tool.launcher))}</code></div>
    <details class="launch-details"><summary>启动步骤与运行条件</summary><ol>${tool.usage.steps.map(step => `<li>${html(step)}</li>`).join("")}</ol><ul>${tool.usage.requirements.map(r => `<li>${html(r)}</li>`).join("")}</ul><div class="command-row"><code>${html(command)}</code><button class="copy-button" type="button">复制启动命令</button></div><p class="small">在项目根目录打开 PowerShell 后运行；也可在资源管理器中直接双击启动脚本。</p></details>
    <div class="io"><div><h3>输入</h3><ul>${tool.inputs.map(i => `<li>${html(i)}</li>`).join("")}</ul></div><div><h3>输出</h3><ul>${tool.outputs.map(i => `<li>${html(i)}</li>`).join("")}</ul></div></div>
    <section class="feature-list" aria-label="${html(tool.name)}功能索引"><div class="section-label">功能索引 <span>${tool.features.length} 项</span></div>${tool.features.map(f => `<div class="feature"><a class="feature-link" data-feature-id="${f.id}" href="${href(full(tool, f.entry))}">${html(f.name)} <span aria-hidden="true">↗</span></a><p>${html(f.purpose)}</p><span class="feature-location">页面位置：${html(f.location)}</span><details class="source-details"><summary>查看页面与实现路径</summary><code>${html(full(tool, f.entry))}</code>${f.sources.map(source => `<code>${html(full(tool, source))}</code>`).join("")}</details></div>`).join("")}</section>
  </article>`;
}
function renderHTML(map, template) {
  const replacements = {
    TITLE: html(map.title), DESCRIPTION: html(map.description),
    TOOL_COUNT: String(map.tools.length), FEATURE_COUNT: String(map.tools.reduce((sum, t) => sum + t.features.length, 0)),
    CATEGORIES: [...new Set(map.tools.map(t => t.category))].map(c => `<option value="${html(c)}">${html(c)}</option>`).join(""),
    SHORTCUT_HELPER: fs.readFileSync(path.join(__dirname, "launcher-shortcut.js"), "utf8").replace(/<\/script/gi, "<\\/script"),
    CARDS: map.tools.map(renderCard).join("\n")
  };
  const output = template.replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => {
    if (!(key in replacements)) throw new Error(`未知模板字段：${key}`);
    return replacements[key];
  });
  return output;
}
function outputs(root = ROOT) {
  const map = validateMap(JSON.parse(fs.readFileSync(path.join(root, "ToolMap", "ToolMap.json"), "utf8")), root);
  const template = fs.readFileSync(path.join(root, "Assets", "development", "scripts", "toolmap.template.html"), "utf8");
  return new Map([["ToolMap/ToolMap.md", renderMarkdown(map)], ["ToolMap/index.html", renderHTML(map, template)]]);
}
function build({root = ROOT, check = false} = {}) {
  const stale = [];
  for (const [name, contents] of outputs(root)) {
    const target = path.join(root, name);
    if (check) {
      if (!fs.existsSync(target) || fs.readFileSync(target, "utf8") !== contents) stale.push(name);
    } else fs.writeFileSync(target, contents, "utf8");
  }
  if (stale.length) throw new Error(`生成文件不同步：${stale.join("、")}。请在项目根目录运行 npm --prefix Assets/development run toolmap:build`);
}
if (require.main === module) {
  try {
    if (process.argv.slice(2).some(arg => arg !== "--check")) throw new Error("仅支持可选参数 --check");
    const check = process.argv.includes("--check");
    build({check});
    console.log(check ? "ToolMap 路径与生成文件一致性检查通过。" : "已从 ToolMap/ToolMap.json 生成 ToolMap/ToolMap.md 和 ToolMap/index.html。");
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = {validateMap, renderMarkdown, renderHTML, outputs, build};
