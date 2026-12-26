"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {validateMap, renderMarkdown, renderHTML, outputs, build} = require("./build-toolmap.cjs");
const root = path.resolve(__dirname, "../../..");
const map = JSON.parse(fs.readFileSync(path.join(root, "ToolMap", "ToolMap.json"), "utf8"));
const template = fs.readFileSync(path.join(__dirname, "toolmap.template.html"), "utf8");
const clone = () => JSON.parse(JSON.stringify(map));

test("ToolMap declares valid independent tools and complete feature entries", () => {
  assert.equal(validateMap(map), map);
  assert.ok(map.tools.length > 0);
  assert.ok(map.tools.every(tool => tool.features.length > 0));
  assert.equal(new Set(map.tools.map(tool => tool.id)).size, map.tools.length);
});
test("tools require stable unique IDs and distinct directories directly under Assets", () => {
  let x = clone(); x.tools[1].id = x.tools[0].id; assert.throws(() => validateMap(x), /ID 重复/);
  x = clone(); x.tools[1].directory = x.tools[0].directory; assert.throws(() => validateMap(x), /共用目录/);
  for (const directory of ["GameConfig-XML分析工具", "nested/tool", "Assets/nested/tool", "Assets/development", "Assets/scripts", "Assets/node_modules", "Assets/ToolMap"]) {
    x = clone(); x.tools[0].directory = directory; assert.throws(() => validateMap(x), /Assets/);
  }
});
test("relative paths reject traversal, absolute paths, URLs and encoded escapes", () => {
  for (const bad of ["../index.html", "C:/index.html", "/index.html", "index\\a.html", "https://evil.test/index.html", "%2e%2e/index.html"]) {
    const x = clone(); x.tools[0].entry = bad; assert.throws(() => validateMap(x));
  }
  const x = clone(); x.tools[1].features[0].sources = ["../GameConfig-XML分析工具/core.js"];
  assert.throws(() => validateMap(x), /相对路径/);
});
test("missing entry, documentation, launcher or implementation paths are rejected", () => {
  for (const key of ["entry", "readme", "launcher"]) {
    const x = clone(); x.tools[0][key] = "missing" + (key === "entry" ? ".html" : ".txt");
    assert.throws(() => validateMap(x), /不存在/);
  }
  const x = clone(); x.tools[0].features[0].sources = ["missing.js"]; assert.throws(() => validateMap(x), /不存在/);
});
test("functional metadata and runtime instructions are mandatory", () => {
  for (const mutate of [x => x.tools[0].summary = "", x => x.tools[0].usage.steps = [], x => x.tools[0].inputs = [], x => x.tools[0].features = [], x => x.tools[0].features[0].purpose = "", x => x.tools[0].features[1].id = x.tools[0].features[0].id]) {
    const x = clone(); mutate(x); assert.throws(() => validateMap(x));
  }
});
test("service URLs only point to explicitly declared loopback HTTP pages", () => {
  for (const bad of ["https://evil.test/index.html", "javascript:alert(1)", "http://127.0.0.1.evil.test:8766/index.html", "http://user@127.0.0.1:8766/index.html", "http://127.0.0.1:8766/index.html?x=1"]) {
    const x = clone(); x.tools[1].usage.serviceUrl = bad; assert.throws(() => validateMap(x));
  }
  const x = clone(); delete x.tools[1].usage.serviceUrl; assert.throws(() => validateMap(x), /必须声明/);
});
test("feature fragments must be valid HTML entry fragments", () => {
  const x = clone(); x.tools[1].features[0].entry = "index.html#resources#other"; assert.throws(() => validateMap(x), /锚点/);
});
test("Markdown index includes purposes, UI locations and root-relative source paths", () => {
  const markdown = renderMarkdown(map);
  assert.match(markdown, /Bundle 资源明细/);
  assert.match(markdown, /Assets\/Unity-Bundle分析工具\/index.html#resources/);
  assert.match(markdown, /Unity-Bundle分析工具\/bundle-core.js/);
  assert.match(markdown, /页面位置：资源明细/);
  assert.match(markdown, /自动生成/);
});
test("HTML escapes metadata and embeds no fetch or external asset dependencies", () => {
  const x = clone(); x.title = '<img src=x onerror="window.BAD=1">'; x.tools[0].summary = '</script><script>window.BAD=1</script>';
  const html = renderHTML(x, template);
  assert.ok(html.includes("&lt;img src=x onerror=&quot;window.BAD=1&quot;&gt;"));
  assert.ok(!html.includes("</script><script>window.BAD=1"));
  assert.ok(html.includes("if(nativeToken)"));
  assert.ok(!/<(?:script|link)[^>]+(?:src|href)=["']https?:/.test(html));
  assert.ok(html.includes(encodeURIComponent("Unity-Bundle分析工具") + "/index.html#resources"));
  assert.throws(() => renderHTML(map, "{{UNKNOWN_TOKEN}}"), /未知模板/);
});
test("generation is deterministic and committed outputs match the single source", () => {
  assert.deepEqual(outputs(), outputs());
  assert.doesNotThrow(() => build({check: true}));
});
test("project maintenance and navigation files stay grouped outside the root", () => {
  for (const name of ["ToolMap.json", "ToolMap.md", "index.html", "package.json", "package-lock.json", "node_modules", "scripts", "toolmap-preview.png", "development", "GameConfig-XML分析工具", "Unity-Bundle分析工具"]) {
    assert.equal(fs.existsSync(path.join(root, name)), false, `${name} should not be scattered in the root`);
  }
  for (const name of ["ToolMap/ToolMap.json", "ToolMap/ToolMap.md", "ToolMap/index.html", "Assets/development/package.json", "Assets/development/package-lock.json", "Assets/development/scripts/build-toolmap.cjs", "Assets/development/artifacts/README.md", "Assets/GameConfig-XML分析工具/index.html", "Assets/Unity-Bundle分析工具/index.html"]) {
    assert.equal(fs.existsSync(path.join(root, name)), true, name);
  }
  assert.deepEqual([...outputs().keys()], ["ToolMap/ToolMap.md", "ToolMap/index.html"]);
  assert.match(fs.readFileSync(path.join(root, "打开工具导航.cmd"), "utf8"), /%~dp0ToolMap\\index\.html/);
});
test("runtime page and service assets do not import siblings or the root navigation", () => {
  for (const tool of map.tools) {
    const base = path.join(root, tool.directory);
    for (const name of fs.readdirSync(base)) {
      if (!/\.(js|cjs|html|css)$/.test(name) || name.includes(".test.") || name === "bundle-example.js") continue;
      const source = fs.readFileSync(path.join(base, name), "utf8");
      assert.ok(!/(?:require\s*\(\s*|from\s*|(?:src|href)\s*=\s*|url\(\s*)["']?\.\.\//.test(source), `${tool.id}/${name} has a parent import`);
      assert.ok(!/ToolMap\.(?:json|md)|toolmap\.template/.test(source), `${tool.id}/${name} depends on the navigation`);
    }
  }
});
