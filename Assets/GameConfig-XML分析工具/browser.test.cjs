"use strict";
// Developer-only integration tests. npm install, then npm run test:browser.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const Core = require("./core.js");
const actualXML = process.env.GAMECONFIG_XML || "C:\\Users\\Administrator\\Downloads\\GameConfig.xml";
const baseURL = "http://127.0.0.1:18765/index.html";
let server;
let browser;

before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, "server.cjs")], {
    env: { ...process.env, PORT: "18765" }, stdio: ["ignore", "pipe", "pipe"]
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Preview server startup timed out")), 15000);
    server.stdout.once("data", () => { clearTimeout(timeout); resolve(); });
    server.once("error", error => { clearTimeout(timeout); reject(error); });
    server.once("exit", code => { clearTimeout(timeout); reject(new Error(`Preview server exited: ${code}`)); });
  });
  browser = await chromium.launch({ channel: "msedge", headless: true });
});

after(async () => {
  if (browser) await browser.close();
  if (server) server.kill();
});

async function withPage(fn, options = {}) {
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1000 }, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(baseURL);
    await fn(page);
    assert.deepEqual(errors, [], "The application should not throw runtime errors");
  } finally { await context.close(); }
}

async function importText(page, text) {
  await page.locator("#file-input").setInputFiles({ name: "test.xml", mimeType: "application/xml", buffer: Buffer.from(text) });
  await page.locator("#source-strip").waitFor({ state: "visible" });
}

async function sample(page) {
  await page.locator("#sample-button").click();
  assert.equal(await page.locator("#stat-count").textContent(), "12");
}

test("direct file:// opening works without a server or network", async () => {
  await withPage(async page => {
    await page.goto(pathToFileURL(path.join(__dirname, "index.html")).href);
    await sample(page);
    assert.equal(await page.locator("#resource-rows tr").count(), 12);
    await page.locator("#name-query").fill("game2");
    await page.waitForFunction(() => document.getElementById("result-count").textContent === "2");
  });
});

test("sample import, numeric sorting, DLC filters and reset", async () => {
  await withPage(async page => {
    await sample(page);
    assert.equal(await page.locator("#resource-rows .name-button").first().textContent(), "scenes_game61");
    await page.locator('[data-dlc="false"]').click();
    assert.equal(await page.locator("#result-count").textContent(), "4");
    assert.equal(await page.locator("#stat-dlc").textContent(), "0");
    await page.locator("#reset-filters").click();
    await page.locator("#sort-select").selectOption("size-asc");
    assert.equal(await page.locator("#resource-rows .name-button").first().textContent(), "mergechallenge_it.manifest");
    await page.locator("#resource-table th button[data-sort=size]").click();
    assert.equal(await page.locator("#resource-rows .name-button").first().textContent(), "scenes_game61");
  });
});

test("combined Name, IsDLC, manifest exclusion and size conditions", async () => {
  await withPage(async page => {
    await sample(page);
    await page.locator("#name-query").fill("scenes_game");
    await page.locator('[data-dlc="true"]').click();
    await page.locator("#file-type").selectOption("resource");
    await page.locator("#min-size").fill("1");
    assert.equal(await page.locator("#result-count").textContent(), "2");
    assert.equal(await page.locator("#stat-dlc").textContent(), "2");
    assert.equal(await page.locator("#stat-base").textContent(), "0");
    assert.equal(await page.locator("#filter-tags button").count(), 4);
    await page.locator('[data-clear="size"]').click();
    assert.equal(await page.locator("#result-count").textContent(), "3");
  });
});

test("invalid range disables export, then recovers without a reload", async () => {
  await withPage(async page => {
    await sample(page);
    await page.locator("#min-size").fill("2");
    await page.locator("#max-size").fill("1");
    assert.equal(await page.locator("#filter-error").isVisible(), true);
    assert.equal(await page.locator("#export-button").isDisabled(), true);
    await page.locator("#max-size").fill("3");
    assert.equal(await page.locator("#filter-error").isVisible(), false);
    assert.equal(await page.locator("#result-count").textContent(), "0");
    assert.equal(await page.locator("#empty-title").textContent(), "没有找到匹配的资源");
  });
});

test("unknown IsDLC flags remain separate and invalid rows are reported", async () => {
  await withPage(async page => {
    await importText(page, '<Files><File ID="1" Name="a" FileSize="0" IsDLC="false"/><File ID="2" Name="b" FileSize="10"/><File Name="bad" FileSize="oops"/></Files>');
    assert.equal(await page.locator("#result-count").textContent(), "2");
    assert.match(await page.locator("#validation-notice").textContent(), /1 条记录因缺少/);
    await page.locator('[data-dlc="unknown"]').click();
    assert.equal(await page.locator("#result-count").textContent(), "1");
    assert.equal(await page.locator("#stat-base").textContent(), "0");
    assert.equal(await page.locator(".name-button").textContent(), "b");
  });
});

test("resource details and optional metadata columns render safely", async () => {
  await withPage(async page => {
    await importText(page, '<Files><File ID="0" Name="&lt;img src=x onerror=alert(1)&gt;" FileSize="1024" IsDLC="False" CRC32="123" MD5="metadata"/></Files>');
    assert.equal(await page.locator("#resource-rows img").count(), 0);
    await page.locator("#show-hashes").check();
    assert.equal(await page.locator("#resource-rows td").count(), 6);
    assert.equal(await page.locator("#resource-rows td").last().textContent(), "metadata");
    await page.locator(".name-button").click();
    assert.equal(await page.locator("#detail-dialog").isVisible(), true);
    assert.match(await page.locator("#detail-content").textContent(), /1,024 B/);
    assert.equal(await page.locator("#detail-content img").count(), 0);
    await page.locator("#close-detail").click();
  });
});

test("malformed and unsupported XML leave the current data intact", async () => {
  await withPage(async page => {
    await sample(page);
    for (const text of ['<Files><File></Files>', '<Other/>', '<Files/>', '<!DOCTYPE Files><Files/>']) {
      await page.locator("#file-input").setInputFiles({ name: "invalid.xml", mimeType: "text/xml", buffer: Buffer.from(text) });
      await page.waitForFunction(() => !document.querySelector(".workspace").classList.contains("loading"));
      assert.equal(await page.locator("#result-count").textContent(), "12");
      assert.equal(await page.locator("#toast.error").isVisible(), true);
    }
  });
});

test("UTF-16 XML imports correctly", async () => {
  await withPage(async page => {
    const text = '<?xml version="1.0" encoding="utf-16"?><Files><File Name="中文资源" FileSize="128" IsDLC="True"/></Files>';
    await page.locator("#file-input").setInputFiles({ name: "utf16.xml", mimeType: "application/xml", buffer: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]) });
    await page.locator("#source-strip").waitFor({ state: "visible" });
    assert.equal(await page.locator(".name-button").textContent(), "中文资源");
  });
});

test("pasted XML can be validated and imported", async () => {
  await withPage(async page => {
    await page.locator("#paste-button").click();
    await page.locator("#paste-input").fill("bad");
    await page.locator("#parse-paste").click();
    assert.equal(await page.locator("#paste-error").isVisible(), true);
    await page.locator("#paste-input").fill('<Files><File Name="pasted" FileSize="5" IsDLC="True"/></Files>');
    await page.locator("#parse-paste").click();
    assert.equal(await page.locator("#paste-dialog").isVisible(), false);
    assert.equal(await page.locator(".name-button").textContent(), "pasted");
  });
});

test("mobile layout fits the viewport and retains import options", async () => {
  await withPage(async page => {
    assert.equal(await page.locator("#paste-button").isVisible(), true);
    assert.equal(await page.locator("#sample-button").isVisible(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await sample(page);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.locator("#show-hashes").check();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  }, { viewport: { width: 390, height: 844 }, isMobile: true });
});

test("actual GameConfig.xml imports completely and CSV export covers all pages", { skip: !fs.existsSync(actualXML) }, async () => {
  await withPage(async page => {
    const text = fs.readFileSync(actualXML, "utf8");
    const expected = [...text.matchAll(/<File\s[^>]*>/g)].map(match => Object.fromEntries(
      [...match[0].matchAll(/(\w+)="([^"]*)"/g)].map(attr => [attr[1], attr[2]])
    ));
    const normalized = Core.normalizeRows(expected).records;
    const stats = Core.summarize(normalized);
    await page.locator("#file-input").setInputFiles(actualXML);
    await page.locator("#source-strip").waitFor({ state: "visible" });
    assert.equal(await page.locator("#stat-count").textContent(), stats.count.toLocaleString("en-US"));
    assert.equal(await page.locator("#stat-dlc").textContent(), stats.dlcCount.toLocaleString("en-US"));
    assert.equal(await page.locator("#stat-base").textContent(), stats.baseCount.toLocaleString("en-US"));
    assert.equal(await page.locator("#resource-rows tr").count(), 50);
    const expectedLargest = [...normalized].sort((a, b) => b.size - a.size)[0];
    assert.equal(await page.locator(".name-button").first().textContent(), expectedLargest.name);
    await page.locator("#next-page").click();
    assert.equal(await page.locator("#page-indicator").textContent(), `2 / ${Math.ceil(stats.count / 50)}`);
    await page.locator("#last-page").click();
    assert.equal(await page.locator("#resource-rows tr").count(), stats.count % 50 || 50);
    const downloadEvent = page.waitForEvent("download");
    await page.locator("#export-button").click();
    const download = await downloadEvent;
    const csv = fs.readFileSync(await download.path(), "utf8");
    assert.equal(csv.split("\r\n").length, stats.count + 1);
    assert.ok(download.suggestedFilename().includes(String(stats.count)));
    await page.locator('[data-dlc="false"]').click();
    assert.equal(await page.locator("#result-count").textContent(), String(stats.baseCount));
    await page.locator("#name-query").fill("scenes_game1");
    await page.locator("#name-mode").selectOption("exact");
    assert.equal(await page.locator("#result-count").textContent(), "1");
    await page.locator("#reset-filters").click();
    await page.screenshot({ path: path.join(__dirname, "preview.png"), fullPage: true });
    console.log(`Actual XML verified: ${stats.count} files, ${stats.bytes} bytes, ${stats.dlcCount} DLC, ${stats.baseCount} non-DLC`);
  });
});
