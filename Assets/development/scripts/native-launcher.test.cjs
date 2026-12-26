"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {setTimeout: delay} = require("node:timers/promises");
const {createNativeLauncher, startNodeTool, validateToolURL} = require("./native-launcher.cjs");

// Read registry data only. Never import a business tool, launch its service or open a browser.
const rootDir = path.resolve(__dirname, "../../..");
const map = JSON.parse(fs.readFileSync(path.join(rootDir, "ToolMap/ToolMap.json"), "utf8"));
const xml = map.tools.find(tool => tool.id === "gameconfig-xml");
const bundle = map.tools.find(tool => tool.id === "unity-bundle");
const TEST_TIMEOUT = 10000;

async function localURL(t) {
  const server = net.createServer(socket => socket.destroy());
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${server.address().port}/actual/index.html`;
}
function fileEntry(tool, entry) {
  const [file, fragment] = entry.split("#");
  const url = pathToFileURL(path.join(rootDir, tool.directory, file));
  if (fragment) url.hash = fragment;
  return url.href;
}
function isAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === "ESRCH") return false; throw error; }
}
async function waitForExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid) && Date.now() < deadline) await delay(20);
  return !isAlive(pid);
}
function scriptFixture(t, source) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "toolmap-native-test-"));
  const entry = path.join(directory, "owned test 入口.cjs");
  const pidFile = path.join(directory, "owned-pid.json");
  const stateFile = path.join(directory, "state.json");
  // The PID is written only by this fixture's own child. No process discovery or port killing.
  const bootstrap = `"use strict";
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({pid: process.pid}));
fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify({cwd: process.cwd(), port: process.env.PORT, openBrowser: process.env.OPEN_BROWSER}));
process.on("disconnect", () => process.exit(0));
setTimeout(() => process.exit(0), 5000);
${source}\n`;
  fs.writeFileSync(entry, bootstrap);
  t.after(async () => {
    try {
      if (fs.existsSync(pidFile)) {
        const {pid} = JSON.parse(fs.readFileSync(pidFile, "utf8"));
        assert.ok(Number.isInteger(pid) && pid > 0 && pid !== process.pid);
        if (!await waitForExit(pid, 300)) {
          // Only the recorded direct child created by this unique temporary fixture is killed.
          try { process.kill(pid); }
          catch (error) { if (error.code !== "ESRCH") throw error; }
          assert.equal(await waitForExit(pid, 2000), true, "owned fixture child exited");
        }
      }
    } finally {
      // Windows can briefly retain a killed process's working-directory handle.
      await fs.promises.rm(directory, {recursive: true, force: true, maxRetries: 20, retryDelay: 30});
    }
  });
  return {directory, entry, port: 0, timeoutMs: 2500, stateFile};
}

test("native XML launch opens only the tool's own file HTML without starting Node", {timeout: TEST_TIMEOUT}, async () => {
  const opened = [];
  const launch = createNativeLauncher({rootDir,
    openURL: async url => { opened.push(url); },
    startNode: async () => { assert.fail("offline XML must not start Node"); }});
  assert.deepEqual(await launch(xml), {opened: true});
  for (const feature of xml.features) {
    assert.deepEqual(await launch(xml, {featureId: feature.id}), {opened: true});
  }
  assert.deepEqual(opened, [fileEntry(xml, xml.entry), ...xml.features.map(feature => fileEntry(xml, feature.entry))]);
  for (const value of opened) {
    const url = new URL(value);
    assert.equal(url.protocol, "file:");
    assert.equal(url.search, "");
    assert.ok(url.pathname.endsWith("/index.html"));
  }
});

test("native Bundle launch uses only registered automation.entry and returns the actual HTTP URL", {timeout: TEST_TIMEOUT}, async t => {
  const actual = await localURL(t);
  const started = [];
  const launch = createNativeLauncher({rootDir,
    openURL: async () => assert.fail("HTTP tools return their actual URL instead of opening a second native browser"),
    startNode: async options => { started.push(options); return {url: actual}; }});
  assert.deepEqual(await launch(bundle), {url: actual});
  for (const feature of bundle.features) {
    const target = new URL(actual);
    target.hash = feature.entry.split("#")[1] || "";
    assert.deepEqual(await launch(bundle, {featureId: feature.id}), {url: target.href});
  }
  assert.equal(started.length, bundle.features.length + 1);
  for (const options of started) {
    assert.deepEqual(options, {directory: path.join(rootDir, bundle.directory),
      entry: path.join(rootDir, bundle.directory, bundle.automation.entry),
      port: new URL(bundle.usage.serviceUrl).port});
    assert.notEqual(options.entry, path.join(rootDir, bundle.directory, bundle.launcher));
  }
  assert.notEqual(new URL(actual).pathname, new URL(bundle.usage.serviceUrl).pathname);
});

test("native offline Bundle launch opens its own HTML and never starts a service", {timeout: TEST_TIMEOUT}, async () => {
  const opened = [];
  const launch = createNativeLauncher({rootDir, openURL: async url => { opened.push(url); },
    startNode: async () => assert.fail("offline mode must not start Node")});
  await launch(bundle, {offline: true});
  for (const feature of bundle.features) await launch(bundle, {offline: true, featureId: feature.id});
  assert.deepEqual(opened, [fileEntry(bundle, bundle.entry), ...bundle.features.map(feature => fileEntry(bundle, feature.entry))]);
});

test("native launcher rejects unknown features and missing/unsupported automation before side effects", {timeout: TEST_TIMEOUT}, async () => {
  const launch = createNativeLauncher({rootDir,
    openURL: async () => assert.fail("invalid registry entry must not open a browser"),
    startNode: async () => assert.fail("invalid registry entry must not start Node")});
  for (const tool of [xml, bundle]) {
    await assert.rejects(launch(tool, {featureId: "not-registered"}), /功能入口不存在/);
    await assert.rejects(launch(tool, {featureId: "../index.html#resources"}), /功能入口不存在/);
  }
  await assert.rejects(launch({...bundle, automation: undefined}), /尚未配置自动启动入口/);
  await assert.rejects(launch({...bundle, automation: {runtime: "shell", entry: bundle.launcher}}), /尚未配置自动启动入口/);
});

test("validateToolURL accepts explicit loopback HTTP and rejects remote/credentialed/fragment URLs", {timeout: TEST_TIMEOUT}, async t => {
  const actual = await localURL(t);
  const port = new URL(actual).port;
  assert.equal(validateToolURL(actual), actual);
  const rejected = [
    `https://127.0.0.1:${port}/index.html`,
    `http://localhost:${port}/index.html`,
    `http://[::1]:${port}/index.html`,
    `http://example.invalid:${port}/index.html`,
    `http://127.0.0.1.example.invalid:${port}/index.html`,
    `http://192.0.2.1:${port}/index.html`,
    `http://user:password@127.0.0.1:${port}/index.html`,
    `http://127.0.0.1:${port}@example.invalid/index.html`,
    "http://127.0.0.1/index.html", "file:///C:/index.html", "javascript:alert(1)",
    actual + "?path=../private", actual + "#resources", "not a URL"
  ];
  for (const value of rejected) await t.test(value, () => assert.throws(() => validateToolURL(value)));
});

test("native launcher rejects an untrusted Node URL before constructing a feature destination", {timeout: TEST_TIMEOUT}, async () => {
  let opened = 0;
  const launch = createNativeLauncher({rootDir, openURL: async () => { opened++; },
    startNode: async () => ({url: "https://example.invalid/index.html"})});
  await assert.rejects(launch(bundle, {featureId: "resources"}), /本机地址无效/);
  assert.equal(opened, 0);
});

test("native launcher propagates injected browser and startup failures", {timeout: TEST_TIMEOUT}, async () => {
  const launch = createNativeLauncher({rootDir,
    openURL: async () => { throw new Error("fake browser failure"); },
    startNode: async () => { throw new Error("fake Node failure"); }});
  await assert.rejects(launch(xml), /fake browser failure/);
  await assert.rejects(launch(bundle), /fake Node failure/);
});

test("startNodeTool waits for tool-ready IPC, returns its actual dynamic address and sets safe environment", {timeout: TEST_TIMEOUT}, async t => {
  const own = scriptFixture(t, `
const server = require("node:http").createServer((request, response) => response.end("fixture"));
server.listen(0, "127.0.0.1", () => {
  const url = "http://127.0.0.1:" + server.address().port + "/ipc-confirmed.html";
  fs.writeFileSync(require("node:path").join(process.cwd(), "ready.json"), JSON.stringify({url}));
  process.send({type: "progress", url: "https://example.invalid/ignored"});
  process.send({type: "tool-ready", url}, () => server.close(() => { if (process.connected) process.disconnect(); }));
});`);
  const result = await startNodeTool(own);
  const ready = JSON.parse(fs.readFileSync(path.join(own.directory, "ready.json"), "utf8"));
  assert.equal(result.url, ready.url);
  assert.equal(validateToolURL(result.url), result.url);
  assert.equal(new URL(result.url).pathname, "/ipc-confirmed.html");
  assert.deepEqual(JSON.parse(fs.readFileSync(own.stateFile, "utf8")),
    {cwd: own.directory, port: "0", openBrowser: "0"});
});

test("startNodeTool propagates tool-error IPC instead of treating it as readiness", {timeout: TEST_TIMEOUT}, async t => {
  const own = scriptFixture(t, `process.send({type: "tool-error", error: "owned fixture startup error"});`);
  await assert.rejects(startNodeTool(own), /owned fixture startup error/);
});

test("startNodeTool rejects a remote tool-ready URL and terminates only its own child", {timeout: TEST_TIMEOUT}, async t => {
  const own = scriptFixture(t, `process.send({type: "tool-ready", url: "https://example.invalid/index.html"});`);
  await assert.rejects(startNodeTool(own), /本机地址无效/);
});

test("startNodeTool rejects early child exit without a tool-ready message", {timeout: TEST_TIMEOUT}, async t => {
  const own = scriptFixture(t, `process.exit(7);`);
  await assert.rejects(startNodeTool(own), /启动完成前退出（7）/);
});

test("startNodeTool times out without IPC confirmation even if its own HTTP listener is ready", {timeout: TEST_TIMEOUT}, async t => {
  const own = scriptFixture(t, `
const server = require("node:http").createServer((request, response) => response.end("not confirmation"));
server.listen(0, "127.0.0.1", () => {
  fs.writeFileSync(require("node:path").join(process.cwd(), "listening.json"), JSON.stringify({port: server.address().port}));
  process.send({type: "unrelated-status", ready: true});
});`);
  await assert.rejects(startNodeTool({...own, timeoutMs: 900}), /启动超时/);
  const listening = JSON.parse(fs.readFileSync(path.join(own.directory, "listening.json"), "utf8"));
  assert.ok(listening.port > 0);
});

test("startNodeTool rejects a missing entry and an invalid working directory", {timeout: TEST_TIMEOUT}, async t => {
  const own = scriptFixture(t, "process.exit(0);");
  await assert.rejects(startNodeTool({...own, entry: path.join(own.directory, "missing.cjs")}), /启动完成前退出/);
  await assert.rejects(startNodeTool({...own, directory: path.join(own.directory, "missing-directory")}), /无法启动工具/);
});
