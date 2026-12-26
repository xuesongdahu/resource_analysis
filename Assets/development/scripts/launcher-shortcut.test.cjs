"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises"), os = require("node:os"), path = require("node:path");
const {pathToFileURL} = require("node:url");
const {spawnSync} = require("node:child_process");
const {launcherPath, createShortcut} = require("./launcher-shortcut.js");

test("shortcut decodes a Chinese Windows launcher path and stays independent of the download folder", () => {
  const url="file:///C:/Users/Test/Desktop/"+encodeURIComponent("包体分析工具")+"/Assets/"+encodeURIComponent("Unity-Bundle分析工具")+"/"+encodeURIComponent("启动Bundle分析工具.cmd");
  assert.equal(launcherPath(url),"C:\\Users\\Test\\Desktop\\包体分析工具\\Assets\\Unity-Bundle分析工具\\启动Bundle分析工具.cmd");
  const script=createShortcut(url);
  assert.ok(script.startsWith("@echo off\r\nchcp 65001 >nul\r\n"));
  assert.ok(script.includes('"C:\\Users\\Test\\Desktop\\包体分析工具\\Assets\\Unity-Bundle分析工具\\启动Bundle分析工具.cmd"'));
  assert.ok(!script.includes("%~dp0"));
  assert.ok(!script.includes("call "));
  assert.ok(script.includes("if not exist"));
});
test("shortcut rejects non-local URLs, alternate streams, injected lines and wrong extensions", () => {
  for(const url of ["https://example.test/start.cmd","file://server/share/start.cmd","file:///tmp/start.cmd","file:///C:/tool/start.exe","file:///C:/tool/start.cmd?x=1","file:///C:/tool/start.cmd#x","file:///C:/tool/a%0D%0Aevil.cmd","file:///C:/tool/a%22%26echo%20BAD.cmd","file:///C:/tool/start.cmd:stream","file:///C:/tool/%00.cmd"]) assert.throws(()=>createShortcut(url),undefined,url);
});
test("batch paths neutralize percent expansion and disable delayed expansion", () => {
  const source=createShortcut("file:///C:/Test/%25USERNAME%25/hello!%20%26%20(123)/start.cmd");
  assert.ok(source.includes("%%USERNAME%%"));
  assert.ok(source.includes("setlocal DisableDelayedExpansion"));
  assert.ok(source.includes('"C:\\Test\\%%USERNAME%%\\hello! & (123)\\start.cmd"'));
});
test("downloaded CMD actually invokes only the original launcher on Windows",{skip:process.platform!=="win32"},async t=>{
  const base=await fs.mkdtemp(path.join(os.tmpdir(),"tool-shortcut-"));
  t.after(()=>fs.rm(base,{recursive:true,force:true}));
  const directory=path.join(base,"中文 空格 & (图集) ! %PATH%");
  await fs.mkdir(directory);
  const launcher=path.join(directory,"启动工具.cmd"), downloaded=path.join(base,"downloaded.cmd");
  await fs.writeFile(launcher,"@echo off\r\necho ORIGINAL_LAUNCHER_OK\r\nexit /b 0\r\n","utf8");
  await fs.writeFile(downloaded,createShortcut(pathToFileURL(launcher).href),"utf8");
  const result=spawnSync(process.env.ComSpec||"cmd.exe",["/d","/c",downloaded],{cwd:os.tmpdir(),encoding:"utf8",timeout:10000,windowsHide:true,env:{...process.env}});
  assert.equal(result.error,undefined);
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert.match(result.stdout,/ORIGINAL_LAUNCHER_OK/);
});
