"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const {setTimeout: delay} = require("node:timers/promises");
const {createNavigationServer} = require("./navigation-server.cjs");

// Use the real index, but never execute a business tool or open a browser.
const rootDir = path.resolve(__dirname, "../../..");
const map = JSON.parse(fs.readFileSync(path.join(rootDir, "ToolMap/ToolMap.json"), "utf8"));
const xml = map.tools.find(tool => tool.id === "gameconfig-xml");
const bundle = map.tools.find(tool => tool.id === "unity-bundle");
const TEST_TIMEOUT = 10000;

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
}
async function bounded(promise, description, timeout = 2500) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Timed out: " + description)), timeout);
    })]);
  } finally { clearTimeout(timer); }
}
async function waitFor(predicate, description) {
  await bounded((async () => { while (!await predicate()) await delay(10); })(), description);
}
async function fixture(t, options = {}) {
  const calls = [];
  const sockets = new Set();
  const requests = new Set();
  const app = createNavigationServer({rootDir, log() {}, startupIdleMs: 5000, closeGraceMs: 80,
    launch: async (tool, args) => { calls.push({tool, args}); return {opened: true}; }, ...options});
  const closed = new Promise(resolve => app.server.once("close", resolve));
  app.server.on("connection", socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  t.after(async () => {
    for (const request of requests) request.destroy();
    app.close();
    for (const socket of sockets) socket.destroy();
    if (app.server.listening) await bounded(closed, "navigation cleanup");
  });
  await new Promise((resolve, reject) => {
    app.server.once("error", reject);
    app.server.listen(0, "127.0.0.1", () => { app.server.off("error", reject); resolve(); });
  });
  const port = app.server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  function request(route, {method = "GET", headers = {}, body, chunks} = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({hostname: "127.0.0.1", port, path: route, method, agent: false,
        headers: {Connection: "close", ...headers}}, res => {
        const received = [];
        res.on("data", chunk => received.push(chunk));
        res.once("error", reject);
        res.once("end", () => resolve({status: res.statusCode, headers: res.headers,
          text: Buffer.concat(received).toString("utf8")}));
      });
      requests.add(req);
      req.once("close", () => requests.delete(req));
      req.once("error", reject);
      req.setTimeout(2000, () => req.destroy(new Error("HTTP request timeout")));
      if (chunks) for (const chunk of chunks) req.write(chunk);
      req.end(body);
    });
  }
  async function token() {
    const response = await request("/index.html");
    assert.equal(response.status, 200);
    const matches = [...response.text.matchAll(/<meta name="toolmap-native-token" content="([^"]+)">/g)];
    assert.equal(matches.length, 1);
    assert.match(matches[0][1], /^[a-f0-9]{64}$/);
    return matches[0][1];
  }
  function session(value) {
    return new Promise((resolve, reject) => {
      const req = http.request({hostname: "127.0.0.1", port, agent: false,
        path: "/api/session?token=" + encodeURIComponent(value),
        headers: {Accept: "text/event-stream", Origin: origin}}, res => {
        res.once("error", reject);
        let text = "";
        res.on("data", chunk => {
          text += chunk;
          if (!text.includes("event: connected\ndata: {}\n\n")) return;
          assert.equal(res.statusCode, 200);
          assert.match(res.headers["content-type"], /^text\/event-stream/);
          resolve({close() { res.destroy(); req.destroy(); }});
        });
      });
      requests.add(req);
      req.once("close", () => requests.delete(req));
      req.once("error", reject);
      req.setTimeout(2000, () => req.destroy(new Error("SSE connection timeout")));
      req.end();
    });
  }
  function launch(value, args, overrides = {}) {
    return request("/api/launch", {method: "POST", body: JSON.stringify(args), ...overrides,
      headers: {Origin: origin, "Content-Type": "application/json", "X-ToolMap-Token": value,
        ...overrides.headers}});
  }
  async function status() { return JSON.parse((await request("/api/status")).text); }
  return {...app, calls, closed, port, origin, request, token, session, launch, status};
}
function assertJSONError(response, status) {
  assert.equal(response.status, status);
  assert.match(response.headers["content-type"], /^application\/json/);
  const data = JSON.parse(response.text);
  assert.equal(typeof data.error, "string");
  assert.ok(data.error.length > 0);
  assert.equal(data.ok, undefined);
  assert.equal(response.headers["cache-control"], "no-store");
}
async function assertPortReleased(port) {
  const probe = net.createServer();
  try {
    await new Promise((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(port, "127.0.0.1", resolve);
    });
  } finally {
    if (probe.listening) await new Promise(resolve => probe.close(resolve));
  }
}

test("navigation injects a stable per-instance token and exposes status without a page", {timeout: TEST_TIMEOUT}, async t => {
  const app = await fixture(t);
  const token = await app.token();
  assert.equal(await app.token(), token);
  const home = await app.request("/");
  assert.match(home.text, new RegExp(`content="${token}"`));
  assert.match(home.text, /connect-src 'self'/);
  assert.equal(home.headers["x-frame-options"], "DENY");
  assert.equal(home.headers["x-content-type-options"], "nosniff");
  assert.equal(home.headers["referrer-policy"], "no-referrer");
  assert.deepEqual(await app.status(), {service: "toolmap-navigation", protocol: 1,
    instanceKey: app.instanceKey, pages: 0, launches: 0, closing: false});
  const second = await fixture(t);
  assert.notEqual(await second.token(), token);
  assert.equal(second.instanceKey, app.instanceKey);
});

test("navigation launches only registered tools/features with normalized options", {timeout: TEST_TIMEOUT}, async t => {
  const app = await fixture(t);
  const token = await app.token();
  for (const args of [{toolId: xml.id}, {toolId: bundle.id, featureId: "resources"},
    {toolId: bundle.id, featureId: "overview", offline: true}]) {
    const result = await app.launch(token, args);
    assert.equal(result.status, 200);
    assert.deepEqual(JSON.parse(result.text), {ok: true, opened: true});
  }
  assert.deepEqual(app.calls, [
    {tool: xml, args: {featureId: undefined, offline: false}},
    {tool: bundle, args: {featureId: "resources", offline: false}},
    {tool: bundle, args: {featureId: "overview", offline: true}}
  ]);
});

test("navigation rejects unknown IDs, arbitrary paths and malformed launch parameters", {timeout: TEST_TIMEOUT}, async t => {
  const app = await fixture(t);
  const token = await app.token();
  const invalid = [
    ["unknown tool", {toolId: "not-registered"}, 404],
    ["unknown feature", {toolId: xml.id, featureId: "not-registered"}, 404],
    ["another tool's feature", {toolId: xml.id, featureId: "duplicates"}, 404],
    ["null", null, 400], ["array", [], 400], ["missing tool", {}, 400],
    ["numeric tool", {toolId: 7}, 400],
    ["numeric feature", {toolId: xml.id, featureId: 7}, 400],
    ["string offline", {toolId: xml.id, offline: "true"}, 400],
    ["null offline", {toolId: xml.id, offline: null}, 400],
    ...["path", "entry", "directory", "url", "command", "port", "__proto__"].map(key =>
      ["arbitrary " + key, JSON.parse(`{"toolId":"${xml.id}","${key}":"../server.cjs"}`), 400])
  ];
  for (const [name, args, status] of invalid) await t.test(name, async () => {
    assertJSONError(await app.launch(token, args), status);
  });
  assert.equal(app.calls.length, 0);
});

test("navigation enforces Origin, Host, token, fetch marker, method and JSON limits", {timeout: TEST_TIMEOUT}, async t => {
  const app = await fixture(t);
  const token = await app.token();
  const args = {toolId: xml.id};
  const cases = [
    ["cross-site Origin", {headers: {Origin: "https://example.invalid"}}, 403],
    ["null Origin", {headers: {Origin: "null"}}, 403],
    ["missing Origin", {headers: {Origin: ""}}, 403],
    ["foreign Host", {headers: {Host: "example.invalid:" + app.port}}, 403],
    ["wrong Host port", {headers: {Host: "127.0.0.1:0"}}, 403],
    ["Origin host mismatch", {headers: {Host: "localhost:" + app.port}}, 403],
    ["missing token", {headers: {"X-ToolMap-Token": ""}}, 403],
    ["wrong token", {headers: {"X-ToolMap-Token": "invalid"}}, 403],
    ["cross-site marker", {headers: {"Sec-Fetch-Site": "cross-site"}}, 403],
    ["same-site marker", {headers: {"Sec-Fetch-Site": "same-site"}}, 403],
    ["GET launch", {method: "GET"}, 405],
    ["PUT launch", {method: "PUT"}, 405],
    ["OPTIONS launch", {method: "OPTIONS"}, 405],
    ["text body", {headers: {"Content-Type": "text/plain"}}, 415],
    ["missing content type", {headers: {"Content-Type": ""}}, 415],
    ["malformed JSON", {body: "{"}, 400],
    ["empty JSON", {body: ""}, 400],
    ["oversize declared JSON", {body: " ".repeat(4097), headers: {"Content-Length": "4097"}}, 413],
    ["oversize chunked JSON", {body: undefined, chunks: [" ".repeat(2048), " ".repeat(2050)],
      headers: {"Transfer-Encoding": "chunked"}}, 413]
  ];
  for (const [name, overrides, status] of cases) await t.test(name, async () => {
    assertJSONError(await app.launch(token, args, overrides), status);
  });
  assert.equal(app.calls.length, 0);
  for (const marker of ["same-origin", "none"]) {
    const response = await app.launch(token, args, {headers: {"Sec-Fetch-Site": marker,
      "Content-Type": "application/json; charset=utf-8"}});
    assert.equal(response.status, 200);
  }
  const localhost = await app.launch(token, args, {headers: {Host: `localhost:${app.port}`,
    Origin: `http://localhost:${app.port}`}});
  assert.equal(localhost.status, 200);
});

test("navigation session requires its token, event-stream acceptance and same-site requests", {timeout: TEST_TIMEOUT}, async t => {
  const app = await fixture(t);
  const token = await app.token();
  assertJSONError(await app.request("/api/session?token=invalid", {headers: {Accept: "text/event-stream"}}), 403);
  assertJSONError(await app.request("/api/session?token=" + token), 406);
  assertJSONError(await app.request("/api/session?token=" + token,
    {headers: {Accept: "text/event-stream", Origin: "https://example.invalid"}}), 403);
  assertJSONError(await app.request("/api/status", {headers: {"Sec-Fetch-Site": "cross-site"}}), 403);
  const page = await app.session(token);
  assert.equal((await app.status()).pages, 1);
  page.close();
  await waitFor(async () => (await app.status()).pages === 0, "session disconnect");
});

test("navigation serves an explicit static allowlist and never serves tool code or source data", {timeout: TEST_TIMEOUT}, async t => {
  const app = await fixture(t);
  for (const route of ["/", "/index.html", "/ToolMap/index.html", "/ToolMap.md", "/ToolMap/ToolMap.md",
    "/ToolMap.json", "/ToolMap/ToolMap.json", "/README.md",
    ...map.tools.map(tool => "/" + tool.directory + "/" + tool.readme)]) {
    await t.test("allow " + route, async () => {
      const response = await app.request(encodeURI(route));
      assert.equal(response.status, 200);
      assert.ok(response.text.length > 0);
    });
  }
  const blocked = ["/Assets/", "/ToolMap/", "/package.json", "/AGENTS.md", "/.cursor/rules/",
    "/Assets/development/scripts/navigation-server.cjs", "/Assets/development/scripts/native-launcher.cjs",
    "/Assets/Unity-Bundle分析工具/server.cjs", "/Assets/Unity-Bundle分析工具/analysis/inspect_bundle.py",
    "/Assets/Unity-Bundle分析工具/analysis/analyze_uploaded_bundle.py",
    "/Assets/GameConfig-XML分析工具/core.js", "/Assets/GameConfig-XML分析工具/GameConfig.xml",
    "/Assets/Unity-Bundle分析工具/example.bundle", "/ToolMap/ToolMap.json.bak",
    "/../Assets/development/scripts/navigation-server.cjs",
    "/%2e%2e/Assets/development/scripts/navigation-server.cjs",
    "/ToolMap/../../Assets/development/scripts/native-launcher.cjs",
    "/%2e%2e%2fAssets%2fdevelopment%2fscripts%2fnavigation-server.cjs",
    "/..%5cAssets%5cdevelopment%5cscripts%5cnavigation-server.cjs", "/index.html%00.cjs"];
  for (const route of blocked) await t.test("deny " + route, async () => {
    assertJSONError(await app.request(encodeURI(route).replace(/%25/g, "%")), 404);
  });
  const head = await app.request("/index.html", {method: "HEAD"});
  assert.equal(head.status, 200);
  assert.equal(head.text, "");
  assertJSONError(await app.request("/index.html", {method: "POST"}), 405);
  assertJSONError(await app.request("/api/not-registered"), 404);
  assert.equal(app.calls.length, 0);
});

test("navigation deduplicates identical concurrent launches and permits a new launch after completion", {timeout: TEST_TIMEOUT}, async t => {
  const gate = deferred();
  let calls = 0;
  const app = await fixture(t, {launch: async () => { calls++; await gate.promise; return {url: app.origin + "/index.html#resources"}; }});
  t.after(() => gate.resolve());
  const token = await app.token();
  const args = {toolId: bundle.id, featureId: "resources"};
  const first = app.launch(token, args);
  const second = app.launch(token, {...args, offline: false});
  await waitFor(async () => (await app.status()).launches === 1 && calls === 1, "one pending launch");
  // A round trip after both requests were written ensures they share the pending operation.
  await delay(30);
  assert.equal(calls, 1);
  gate.resolve();
  const results = await Promise.all([first, second]);
  assert.equal(results[0].status, 200);
  assert.equal(results[1].status, 200);
  assert.deepEqual(JSON.parse(results[0].text), JSON.parse(results[1].text));
  assert.equal((await app.status()).launches, 0);
  assert.equal((await app.launch(token, args)).status, 200);
  assert.equal(calls, 2);
});

test("navigation keeps distinct launch parameters separate", {timeout: TEST_TIMEOUT}, async t => {
  const gate = deferred();
  const calls = [];
  const app = await fixture(t, {launch: async (tool, args) => {
    calls.push([tool.id, args.featureId, args.offline]); await gate.promise; return {opened: true};
  }});
  t.after(() => gate.resolve());
  const token = await app.token();
  const requests = [{toolId: xml.id}, {toolId: bundle.id},
    {toolId: bundle.id, featureId: "resources"}, {toolId: bundle.id, offline: true}]
    .map(args => app.launch(token, args));
  await waitFor(async () => (await app.status()).launches === 4, "four distinct pending launches");
  assert.equal(calls.length, 4);
  gate.resolve();
  for (const result of await Promise.all(requests)) assert.equal(result.status, 200);
});

test("navigation returns JSON for launch failures and clears failed pending operations", {timeout: TEST_TIMEOUT}, async t => {
  let calls = 0;
  const app = await fixture(t, {launch: () => { calls++; throw new Error("test-only startup failure"); }});
  const token = await app.token();
  for (let index = 0; index < 2; index++) {
    const response = await app.launch(token, {toolId: bundle.id});
    assertJSONError(response, 500);
    assert.match(JSON.parse(response.text).error, /test-only startup failure/);
    assert.equal((await app.status()).launches, 0);
  }
  assert.equal(calls, 2);
});

test("navigation stays alive for other pages and reconnects, then releases the last page's port", {timeout: TEST_TIMEOUT}, async t => {
  const app = await fixture(t, {closeGraceMs: 150, startupIdleMs: 300});
  const token = await app.token();
  const first = await app.session(token);
  const second = await app.session(token);
  assert.equal((await app.status()).pages, 2);
  first.close();
  await delay(350);
  assert.equal(app.server.listening, true);
  assert.equal((await app.status()).pages, 1);
  second.close();
  await waitFor(async () => (await app.status()).pages === 0, "last page disconnected");
  const replacement = await app.session(token);
  await delay(200);
  assert.equal(app.server.listening, true);
  replacement.close();
  await bounded(app.closed, "automatic close after last page");
  await assertPortReleased(app.port);
});

test("navigation waits for a pending launch after its last page disconnects", {timeout: TEST_TIMEOUT}, async t => {
  const gate = deferred();
  const started = deferred();
  const app = await fixture(t, {closeGraceMs: 50, launch: async () => {
    started.resolve(); await gate.promise; return {opened: true};
  }});
  t.after(() => gate.resolve());
  const token = await app.token();
  const page = await app.session(token);
  const result = app.launch(token, {toolId: bundle.id});
  await bounded(started.promise, "pending launch starts");
  page.close();
  await delay(160);
  assert.equal(app.server.listening, true);
  assert.equal((await app.status()).launches, 1);
  gate.resolve();
  assert.equal((await result).status, 200);
  await bounded(app.closed, "close after pending launch completes");
  await assertPortReleased(app.port);
});

for (const hadPage of [false, true]) {
  test(`navigation status polling cannot keep it alive ${hadPage ? "after page disconnect" : "without any page"}`,
    {timeout: TEST_TIMEOUT}, async t => {
      const app = await fixture(t, {startupIdleMs: 350, closeGraceMs: 350});
      const token = await app.token();
      if (hadPage) (await app.session(token)).close();
      let polls = 0;
      const timer = setInterval(() => {
        app.status().then(() => { polls++; }, () => {});
      }, 25);
      try {
        await bounded(app.closed, "idle navigation closes despite status polling", 2000);
      } finally { clearInterval(timer); }
      assert.ok(polls >= 2, "status was queried repeatedly during the idle interval");
      await assertPortReleased(app.port);
    });
}
