"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const {spawn} = require("node:child_process");
const {serviceIdentity, parsePort, probeExisting, startLocalServer} = require("./startup.cjs");
const identity = serviceIdentity(__dirname);
function track(t, server) {
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  });
  return server;
}
async function fixture(t, {status = {...identity, available: true}, pageCode = 200, missing = "", hang = false} = {}) {
  const server = track(t, http.createServer((request, response) => {
    if (hang) return;
    if (request.url === "/api/status") { response.writeHead(200, {"Content-Type": "application/json"}); response.end(JSON.stringify(status)); return; }
    if (request.url === "/index.html") { response.writeHead(pageCode, {"Content-Type": "text/html"}); response.end('<body class="bundle-app"></body>'); return; }
    const type = request.url.endsWith(".css") ? "text/css" : "application/javascript";
    response.writeHead(request.url === missing ? 500 : 200, {"Content-Type": type}); response.end(request.method === "HEAD" ? undefined : "fixture");
  }));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return {server, port: server.address().port};
}
function contender(t) { return track(t, http.createServer((request, response) => response.end("new"))); }
function startOptions(port, other = {}) { return {port, rootDir: __dirname, log() {}, ...other}; }
function get(port, route = "/api/status") {
  return new Promise((resolve, reject) => {
    http.get({hostname: "127.0.0.1", port, path: route, agent: false}, response => {
      const chunks = []; response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({status: response.statusCode, text: Buffer.concat(chunks).toString("utf8")}));
    }).once("error", reject);
  });
}

test("PORT validation rejects invalid numbers with a readable error", () => {
  assert.equal(parsePort(), 8766); assert.equal(parsePort("8770"), 8770);
  for (const value of ["0", "-1", "1.5", "65536", "abc", "", " 8766", 8766]) assert.throws(() => parsePort(value), /PORT 必须/);
});
test("instance identity is stable, directory-specific and does not reveal paths", () => {
  assert.deepEqual(serviceIdentity(__dirname), identity);
  assert.notEqual(serviceIdentity(path.resolve(__dirname, "..")).instanceKey, identity.instanceKey);
  assert.match(identity.instanceKey, /^[0-9a-f]{64}$/); assert.ok(!JSON.stringify(identity).includes(__dirname));
});
test("fresh startup listens only on loopback and opens the actual selected URL", async t => {
  const server = contender(t), opened = [];
  const result = await startLocalServer(server, startOptions(0, {open: true, openURL: url => opened.push(url)}));
  assert.equal(result.reused, false); assert.equal(server.address().address, "127.0.0.1");
  assert.equal(result.port, server.address().port); assert.deepEqual(opened, [result.url]);
  assert.equal((await get(result.port)).text, "new");
});
test("healthy same-directory service is reused and a second listener is not created", async t => {
  const owner = await fixture(t), server = contender(t), opened = [];
  const result = await startLocalServer(server, startOptions(owner.port, {open: true, openURL: url => opened.push(url)}));
  assert.equal(result.reused, true); assert.equal(result.port, owner.port); assert.equal(server.listening, false);
  assert.deepEqual(opened, [result.url]); assert.equal((await get(owner.port)).status, 200);
});
test("an unrelated service with available:true is not mistaken for the Bundle tool", async t => {
  const owner = await fixture(t, {status: {available: true}}), server = contender(t);
  assert.equal(await probeExisting(owner.port, identity), false);
  const result = await startLocalServer(server, startOptions(owner.port));
  assert.equal(result.reused, false); assert.notEqual(result.port, owner.port);
  assert.deepEqual(JSON.parse((await get(owner.port)).text), {available: true});
});
test("same application in a different folder is not reused", async t => {
  const owner = await fixture(t, {status: {...serviceIdentity(path.resolve(__dirname, "..")), available: true}});
  assert.equal(await probeExisting(owner.port, identity), false);
});
test("an old service with successful API but broken index is bypassed", async t => {
  const owner = await fixture(t, {pageCode: 500}), server = contender(t);
  assert.equal(await probeExisting(owner.port, identity), false);
  const result = await startLocalServer(server, startOptions(owner.port));
  assert.equal(result.reused, false); assert.ok(result.port > owner.port);
  assert.equal((await get(owner.port, "/index.html")).status, 500);
});
test("missing scripts or styles prevent reuse even if API and page look healthy", async t => {
  for (const missing of ["/bundle-app.js", "/bundle-example.js", "/bundle-core.js", "/styles.css", "/bundle.css"]) {
    const owner = await fixture(t, {missing}); assert.equal(await probeExisting(owner.port, identity), false, missing);
  }
});
test("a closing service is not reused by a new launcher", async t => {
  const owner = await fixture(t, {status: {...identity, available: true, lifecycle: {enabled: true, closing: true}}});
  assert.equal(await probeExisting(owner.port, identity), false);
});
test("a busy but healthy existing parser is reused without stopping its job", async t => {
  const owner = await fixture(t, {status: {...identity, available: true, busy: true}});
  assert.equal(await probeExisting(owner.port, identity), true);
  const result = await startLocalServer(contender(t), startOptions(owner.port));
  assert.equal(result.reused, true); assert.equal(JSON.parse((await get(owner.port)).text).busy, true);
});
test("unresponsive occupied ports have bounded probes and are bypassed", {timeout: 7000}, async t => {
  const owner = await fixture(t, {hang: true});
  const result = await startLocalServer(contender(t), startOptions(owner.port));
  assert.equal(result.reused, false); assert.ok(result.port > owner.port);
});
test("exhaustion reports an actionable error and leaves other services untouched", async t => {
  const owner = await fixture(t, {status: {available: true}}), server = contender(t);
  await assert.rejects(startLocalServer(server, startOptions(owner.port, {maxAttempts: 1})), /未终止任何占用程序/);
  assert.equal(server.listening, false); assert.equal((await get(owner.port)).status, 200);
});
function launch(t, port) {
  const child = spawn(process.execPath, [path.join(__dirname, "server.cjs")], {cwd: __dirname, env: {...process.env, PORT: String(port), OPEN_BROWSER: "0"}, stdio: ["ignore", "pipe", "pipe"]});
  let text = "";
  child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
  child.stdout.on("data", data => { text += data; }); child.stderr.on("data", data => { text += data; });
  const closed = new Promise((resolve, reject) => { child.once("error", reject); child.once("close", code => resolve(code)); });
  t.after(async () => { if (child.exitCode === null) child.kill(); await closed; });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("startup timeout: " + text)), 12000);
    const inspect = () => { if (/Bundle analyzer ready:/.test(text)) { clearTimeout(timer); child.stdout.off("data", inspect); resolve(); } };
    child.stdout.on("data", inspect);
    closed.then(code => { clearTimeout(timer); reject(new Error("exited " + code + ": " + text)); }, reject);
  });
  // A CLI that intentionally exits (reuse / invalid PORT) need not emit ready.
  ready.catch(() => {});
  return {child, closed, ready, output: () => text};
}
test("real CLI repeated startup exits successfully and keeps the original server usable", {timeout: 20000}, async t => {
  const placeholder = await fixture(t); const port = placeholder.port;
  await new Promise(resolve => placeholder.server.close(resolve));
  const first = launch(t, port); await first.ready;
  const second = launch(t, port); assert.equal(await second.closed, 0); assert.match(second.output(), /复用现有服务/);
  const response = await get(port); assert.equal(response.status, 200); assert.equal(JSON.parse(response.text).instanceKey, identity.instanceKey);
  assert.equal((await get(port, "/index.html")).status, 200); assert.equal(first.child.exitCode, null);
});
test("real CLI invalid PORT exits with a concise error rather than a stack trace", async t => {
  const app = launch(t, "invalid"); assert.equal(await app.closed, 1); assert.match(app.output(), /PORT 必须/); assert.ok(!app.output().includes("at Server"));
});
