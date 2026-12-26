"use strict";
// Independent local-service startup. Never stops an existing process.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const {createHash} = require("node:crypto");
const {spawn} = require("node:child_process");

function serviceIdentity(rootDir) {
  let directory = fs.realpathSync(path.resolve(rootDir));
  if (process.platform === "win32") directory = directory.toLowerCase();
  return {service: "unity-bundle-analyzer", startupProtocol: 2, instanceKey: createHash("sha256").update(directory).digest("hex")};
}
function parsePort(value = "8766") {
  if (typeof value !== "string" || !/^\d{1,5}$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error("PORT 必须是 1–65535 的整数，例如在 PowerShell 中设置 $env:PORT='8770'。");
  }
  return Number(value);
}
function localRequest(port, route, method = "GET") {
  return new Promise(resolve => {
    let settled = false, timer;
    const finish = value => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
    const request = http.request({hostname: "127.0.0.1", port, path: route, method, agent: false}, response => {
      let bytes = 0; const chunks = [];
      response.on("data", chunk => {
        bytes += chunk.length;
        if (bytes > 262144) { finish(null); request.destroy(); return; }
        chunks.push(chunk);
      });
      response.once("end", () => finish({status: response.statusCode, type: String(response.headers["content-type"] || ""), text: Buffer.concat(chunks).toString("utf8")}));
      response.once("error", () => finish(null));
    });
    request.once("error", () => finish(null));
    timer = setTimeout(() => { finish(null); request.destroy(); }, 1200);
    timer.unref(); request.end();
  });
}
async function probeExisting(port, identity) {
  const status = await localRequest(port, "/api/status");
  if (!status || status.status !== 200 || !status.type.startsWith("application/json")) return false;
  let data;
  try { data = JSON.parse(status.text); } catch { return false; }
  if (!data || data.service !== identity.service || data.startupProtocol !== identity.startupProtocol || data.instanceKey !== identity.instanceKey || data.available !== true || data.lifecycle?.closing === true) return false;
  // An old server may answer /api/status while all of its moved files fail.
  const page = await localRequest(port, "/index.html");
  if (!page || page.status !== 200 || !page.type.startsWith("text/html") || !page.text.includes('class="bundle-app"')) return false;
  for (const [route, type] of [["/bundle-app.js", "application/javascript"], ["/bundle-core.js", "application/javascript"], ["/bundle-example.js", "application/javascript"], ["/styles.css", "text/css"], ["/bundle.css", "text/css"]]) {
    const response = await localRequest(port, route, "HEAD");
    if (!response || response.status !== 200 || !response.type.startsWith(type)) return false;
  }
  return true;
}
function openBrowser(url, log = console.log) {
  if (process.platform !== "win32") { log("请在浏览器打开：" + url); return; }
  try {
    const child = spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], {stdio: "ignore", windowsHide: true});
    child.once("error", () => log("浏览器未自动打开，请手动访问：" + url));
    child.unref();
  } catch { log("浏览器未自动打开，请手动访问：" + url); }
}
function listenOnce(server, port) {
  return new Promise((resolve, reject) => {
    const clean = () => { server.off("error", failed); server.off("listening", ready); };
    const failed = error => { clean(); reject(error); };
    const ready = () => { clean(); resolve(server.address().port); };
    server.once("error", failed); server.once("listening", ready);
    try { server.listen({port, host: "127.0.0.1", exclusive: true}); } catch (error) { failed(error); }
  });
}
async function startLocalServer(server, {port, rootDir, maxAttempts = 20, open = false, openURL = openBrowser, log = console.log} = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("无效的启动端口。");
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) throw new Error("无效的端口尝试次数。");
  const identity = serviceIdentity(rootDir);
  const end = port === 0 ? 0 : Math.min(65535, port + maxAttempts - 1);
  for (let candidate = port; candidate <= end; candidate++) {
    let actual;
    try { actual = await listenOnce(server, candidate); }
    catch (error) {
      if (!["EADDRINUSE", "EACCES"].includes(error.code)) throw error;
      if (error.code === "EADDRINUSE" && await probeExisting(candidate, identity)) {
        const url = `http://127.0.0.1:${candidate}/index.html`;
        log(`Bundle 工具已运行，复用现有服务：${url}`);
        log("当前启动窗口可以关闭；请保持原服务窗口运行。");
        if (open) await openURL(url, log);
        return {reused: true, port: candidate, url};
      }
      log(`端口 ${candidate} 被占用、服务不可用或系统不允许监听，正在尝试其他端口。`);
      continue;
    }
    const url = `http://127.0.0.1:${actual}/index.html`;
    log(`Bundle analyzer ready: ${url}`);
    if (actual !== port && port !== 0) log(`已自动避让端口 ${port}；请使用上方实际地址，保持此窗口运行。`);
    if (open) await openURL(url, log);
    return {reused: false, port: actual, url};
  }
  throw new Error(`端口 ${port}–${end} 均不可用。工具未终止任何占用程序；请设置其他 PORT 后重试。`);
}
module.exports = {serviceIdentity, parsePort, probeExisting, startLocalServer};
