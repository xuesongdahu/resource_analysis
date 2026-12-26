"use strict";
const {test, before, after} = require("node:test");
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const fs = require("node:fs"), path = require("node:path");
const {pathToFileURL, fileURLToPath} = require("node:url");
const {createShortcut} = require("./launcher-shortcut.js");
const root = path.resolve(__dirname, "../../..");
const map = JSON.parse(fs.readFileSync(path.join(root, "ToolMap", "ToolMap.json"), "utf8"));
const index = pathToFileURL(path.join(root, "ToolMap", "index.html")).href;
let browser;
before(async () => { browser = await chromium.launch({channel: "msedge", headless: true}); });
after(async () => { if (browser) await browser.close(); });
async function withPage(fn, options = {}, init) {
  const context = await browser.newContext({viewport: {width: 1440, height: 1000}, ...options});
  if (init) await context.addInitScript(init);
  const page = await context.newPage(), errors = [], external = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => { if (/^https?:/.test(request.url())) external.push(request.url()); });
  try { await page.goto(index); await fn(page); assert.deepEqual(errors, []); assert.deepEqual(external, []); }
  finally { await context.close(); }
}
test("offline navigation lists all indexed tools and feature links without network requests", async () => {
  await withPage(async page => {
    assert.equal(await page.locator(".tool-card").count(), map.tools.length);
    assert.equal(await page.locator(".feature-link").count(), map.tools.reduce((sum, t) => sum + t.features.length, 0));
    for (const href of await page.locator("a[href]").evaluateAll(elements => elements.map(a => a.href))) {
      const url = new URL(href);
      if (url.protocol === "file:") assert.ok(fs.existsSync(fileURLToPath(url)), href);
      else assert.equal(url.hostname, "127.0.0.1");
    }
    assert.match(await page.locator(".notes").innerText(), /不能自动执行/);
    await page.screenshot({path: path.join(root, "Assets", "development", "artifacts", "toolmap-preview.png"), fullPage: true});
  });
});
test("every tool has a visible open action and downloads a runnable Windows launcher", async () => {
  await withPage(async page => {
    assert.equal(await page.getByRole("link", {name: "打开工具", exact: false}).count(), map.tools.length);
    for (const tool of map.tools) {
      const button=page.locator(`#${tool.id} .shortcut-button`);
      assert.equal(await button.isVisible(),true);
      const waiting=page.waitForEvent("download"); await button.click();
      const download=await waiting;
      assert.equal(download.suggestedFilename(),tool.id+"-启动快捷方式.cmd");
      const chunks=[]; for await(const chunk of await download.createReadStream()) chunks.push(chunk);
      const source=Buffer.concat(chunks).toString("utf8");
      assert.equal(source,createShortcut(pathToFileURL(path.join(root,tool.directory,tool.launcher)).href));
      assert.ok(source.includes("chcp 65001"));
      assert.match(await page.locator("#nav-toast").textContent(),/已下载.*双击/);
      assert.equal(page.url(),index,"downloading must not pretend to execute the tool");
    }
  });
});
test("shortcut generation errors are explained without executing or navigating", async () => {
  await withPage(async page => {
    await page.evaluate(()=>{window.ToolMapShortcuts.createShortcut=()=>{throw new Error("请从本地磁盘打开导航");};});
    await page.locator("#unity-bundle .shortcut-button").click();
    assert.match(await page.locator("#nav-toast").textContent(),/无法生成快捷方式.*本地磁盘/);
    assert.equal(page.url(),index);
  });
});
test("offline Bundle open gives an inline native-entry hint without a modal", async () => {
  await withPage(async page => {
    await page.locator('#unity-bundle [data-entry]').click();
    assert.equal(page.url(),index);
    assert.equal(await page.locator("dialog").count(),0);
    assert.match(await page.locator("#nav-toast").textContent(),/打开工具导航.cmd.*全自动/);
    await page.locator('#unity-bundle [data-offline]').click();
    await page.waitForFunction(()=>document.getElementById("metric-count").textContent==="23,865");
    assert.equal(await page.locator("#service-status").textContent(),"离线查看模式");
  });
});
test("search combines functional names, implementation paths, category and mode", async () => {
  await withPage(async page => {
    await page.locator("#tool-query").fill("Bundle 资源明细"); assert.equal(await page.locator(".tool-card:visible").count(), 1);
    assert.equal(await page.locator("#unity-bundle").isVisible(), true);
    await page.locator("#tool-query").fill("BUNDLE-CORE.JS"); assert.equal(await page.locator(".tool-card:visible").count(), 1);
    await page.locator("#tool-query").fill("IsDLC"); assert.equal(await page.locator("#gameconfig-xml").isVisible(), true); assert.equal(await page.locator("#unity-bundle").isVisible(), false);
    await page.locator("#tool-category").selectOption("资源分析"); assert.equal(await page.locator("#no-results").isVisible(), true);
    await page.locator("#empty-reset").click(); assert.equal(await page.locator(".tool-card:visible").count(), map.tools.length);
    await page.locator("#tool-mode").selectOption("local-service"); assert.equal(await page.locator("#unity-bundle").isVisible(), true); assert.equal(await page.locator("#gameconfig-xml").isVisible(), false);
    await page.locator("#clear-filters").click(); await page.keyboard.press("/"); assert.equal(await page.locator("#tool-query").evaluate(el => document.activeElement === el), true);
    await page.locator("#tool-query").fill('<img src=x onerror="window.BAD=1">'); assert.equal(await page.locator("#no-results").isVisible(), true); assert.equal(await page.evaluate(() => window.BAD), undefined);
  });
});
test("XML entry opens the standalone tool and works without the navigation", async () => {
  await withPage(async page => {
    await page.locator("#gameconfig-xml [data-entry]").click();
    assert.ok(decodeURI(page.url()).includes("GameConfig-XML分析工具/index.html"));
    await page.locator("#sample-button").click(); assert.equal(await page.locator("#stat-count").textContent(), "12");
    await page.locator("#name-query").fill("game2"); await page.waitForFunction(() => document.getElementById("result-count").textContent === "2");
  });
});
test("Bundle resource link opens the right standalone view and hash history works", async () => {
  await withPage(async page => {
    await page.getByRole("link", {name: "Bundle 资源明细", exact: false}).click();
    await page.waitForFunction(() => document.getElementById("metric-count").textContent === "23,865");
    assert.equal(new URL(page.url()).hash, "#resources"); assert.equal(await page.locator("#view-resources").isVisible(), true);
    assert.equal(await page.locator("#service-status").textContent(), "离线查看模式");
    await page.locator('.sidebar nav [data-view="advice"]').click(); await page.waitForFunction(() => location.hash === "#advice");
    assert.equal(await page.locator("#view-advice").isVisible(), true);
    await page.goBack(); await page.waitForFunction(() => !document.getElementById("view-resources").hidden);
    assert.equal(new URL(page.url()).hash, "#resources");
    await page.goto(pathToFileURL(path.join(root, "Assets", "Unity-Bundle分析工具", "index.html")).href + "#duplicates");
    await page.waitForFunction(() => !document.getElementById("view-duplicates").hidden);
    assert.equal(await page.locator(".duplicate-group").count(), 66);
  });
});
test("copying a launch command only copies a literal project-relative path", async () => {
  await withPage(async page => {
    const details = page.locator("#unity-bundle .launch-details"); await details.locator("summary").click();
    await details.locator(".copy-button").click();
    assert.equal(await page.evaluate(() => window.COPIED), "& '.\\Assets\\Unity-Bundle分析工具\\启动Bundle分析工具.cmd'");
    assert.match(await page.locator("#nav-toast").textContent(), /已复制/);
    assert.equal(page.url(), index);
  }, {}, () => { Object.defineProperty(navigator, "clipboard", {value: {writeText: async value => { window.COPIED = value; }}, configurable: true}); });
});
test("denied clipboard access offers manual copy instead of claiming success", async () => {
  await withPage(async page => {
    const details = page.locator("#unity-bundle .launch-details"); await details.locator("summary").click(); await details.locator(".copy-button").click();
    assert.match(await page.locator("#nav-toast").textContent(), /手动选择/);
  }, {}, () => { Object.defineProperty(navigator, "clipboard", {value: {writeText: async () => { throw new Error("denied"); }}, configurable: true}); });
});
test("mobile navigation has no horizontal overflow even with implementation paths expanded", async () => {
  await withPage(async page => {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const details = page.locator("#unity-bundle .source-details").first(); await details.locator("summary").click();
    await page.locator("#unity-bundle .launch-details summary").click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.locator("#tool-query").fill("重复纹理"); assert.equal(await page.locator(".tool-card:visible").count(), 1);
    assert.equal(await page.locator("#unity-bundle [data-entry]").isVisible(), true);
  }, {viewport: {width: 390, height: 844}, isMobile: true});
});
