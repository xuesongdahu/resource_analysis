/* Embedded into the generated offline navigation; no external runtime dependency. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ToolMapShortcuts = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  function launcherPath(value) {
    const url = new URL(value);
    if (url.protocol !== "file:" || url.hostname || url.search || url.hash) throw new Error("请从本地磁盘打开 ToolMap/index.html 后下载启动快捷方式。");
    const decoded = decodeURIComponent(url.pathname);
    if (!/^\/[a-zA-Z]:\//.test(decoded)) throw new Error("Windows 启动快捷方式需要本地磁盘路径。");
    const target = decoded.slice(1).replace(/\//g, "\\");
    if (/[\x00-\x1f\x7f"<>|?*]/.test(target) || target.slice(2).includes(":") || !/\.cmd$/i.test(target) || target.length > 7000) throw new Error("启动脚本路径无效，无法生成快捷方式。");
    if (target.split("\\").slice(1).some(part => !part || part === "." || part === "..")) throw new Error("启动脚本必须使用完整的规范路径。");
    return target;
  }
  function createShortcut(value) {
    // Percent is doubled for literal batch paths; delayed expansion is disabled for '!'.
    // The final batch is invoked without CALL to avoid a second expansion of the path.
    const target = launcherPath(value).replace(/%/g, "%%");
    return [
      "@echo off", "chcp 65001 >nul", "setlocal DisableDelayedExpansion",
      `if not exist "${target}" (`,
      "  echo The tool was moved or removed. Download a new shortcut from ToolMap.",
      "  pause", "  exit /b 1", ")",
      `"${target}"`, ""
    ].join("\r\n");
  }
  return {launcherPath, createShortcut};
});
