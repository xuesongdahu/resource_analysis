"use strict";
const {randomBytes} = require("node:crypto");
const {checkLocal, reply, APIError} = require("./bundle-api.cjs");

// Each open page owns a live SSE connection. No background-tab JS timer is needed.
function createLifecycle({isBusy, onStop, closeGraceMs = 8000, startupIdleMs = 120000, heartbeatMs = 15000, pollMs = 250} = {}) {
  if (typeof isBusy !== "function" || typeof onStop !== "function") throw new TypeError("isBusy/onStop required");
  for (const value of [closeGraceMs, startupIdleMs, heartbeatMs, pollMs]) if (!Number.isInteger(value) || value < 1) throw new TypeError("positive lifecycle timings required");
  const pages = new Map();
  let timer, heartbeat, running = false, closing = false, stopped = false, disposed = false;
  let reason = "所有工具页面已关闭";
  const status = () => ({enabled: true, pages: pages.size, closing, closeGraceMs, startupIdleMs});
  function clearTimers() { clearTimeout(timer); clearInterval(heartbeat); timer = heartbeat = undefined; }
  function arm(ms, why) {
    clearTimeout(timer);
    if (!running || disposed || stopped) return;
    reason = why;
    timer = setTimeout(checkIdle, ms);
  }
  function checkIdle() {
    if (disposed || stopped || (!closing && pages.size)) return;
    if (isBusy()) { arm(pollMs, reason); return; }
    closing = stopped = true; clearTimers();
    onStop(reason);
  }
  function forget(token, {immediate = false, notify = false, schedule = true} = {}) {
    const page = pages.get(token);
    if (!page) return false;
    pages.delete(token);
    if (notify && !page.destroyed) page.write('event: detached\ndata: {}\n\n');
    page.end();
    if (schedule && !pages.size && !closing) arm(immediate ? 1 : closeGraceMs, immediate ? "最后一个页面已退出工具" : "所有工具页面已关闭");
    return true;
  }
  function start() {
    if (running || disposed) return;
    running = true;
    if (closing) { arm(1, reason); return; }
    arm(startupIdleMs, "启动后未打开工具页面");
    heartbeat = setInterval(() => {
      for (const [token, page] of pages) {
        if (page.destroyed || page.writableLength > 16384) { page.destroy(); forget(token); }
        else page.write(": keep-alive\n\n");
      }
    }, heartbeatMs);
    heartbeat.unref();
  }
  function handle(request, response) {
    const raw = String(request.url || "").split("?")[0];
    if (!["/api/session", "/api/session/exit", "/api/session/leave"].includes(raw)) return false;
    try {
      checkLocal(request);
      if (closing || disposed) throw new APIError(503, "服务正在退出，请重新运行启动脚本。");
      if (raw === "/api/session") {
        if (request.method !== "GET") throw new APIError(405, "页面连接仅接受 GET。");
        if (!String(request.headers.accept || "").includes("text/event-stream")) throw new APIError(406, "页面连接需要 text/event-stream。");
        if (pages.size >= 64) throw new APIError(429, "工具页面过多，请关闭不使用的标签页。");
        const token = randomBytes(24).toString("hex");
        clearTimeout(timer);
        response.writeHead(200, {"Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "Connection": "keep-alive", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'"});
        pages.set(token, response);
        response.on("error", () => forget(token));
        response.once("close", () => forget(token));
        response.write(`retry: 1000\nevent: session\ndata: ${JSON.stringify({token, closeGraceMs})}\n\n`);
        return true;
      }
      if (request.method !== "POST") throw new APIError(405, "退出当前页面连接仅接受 POST。");
      const token = new URL(request.url, "http://localhost").searchParams.get("token");
      if (!/^[0-9a-f]{48}$/.test(token || "")) throw new APIError(400, "页面连接凭据无效。");
      const gracefulLeave = raw === "/api/session/leave";
      if (!pages.has(token) && !gracefulLeave) throw new APIError(404, "该页面连接已关闭。");
      request.resume();
      const removed = forget(token, {notify: true, schedule: false});
      response.once("finish", () => {
        if (removed && !pages.size && !closing) arm(gracefulLeave ? closeGraceMs : 1, gracefulLeave ? "所有工具页面已关闭" : "最后一个页面已退出工具");
      });
      reply(response, 200, {remainingPages: pages.size, waitingForAnalysis: isBusy()});
    } catch (error) {
      request.resume();
      reply(response, error instanceof APIError ? error.status : 500, {error: error instanceof APIError ? error.message : "页面连接管理失败。"});
    }
    return true;
  }
  function stop(why = "服务窗口已退出") {
    if (disposed || stopped || closing) return;
    closing = true; reason = why;
    for (const token of [...pages.keys()]) forget(token, {notify: true, schedule: false});
    arm(1, why);
  }
  function dispose() {
    disposed = true; clearTimers();
    for (const token of [...pages.keys()]) forget(token, {schedule: false});
  }
  return {start, handle, status, stop, dispose};
}
module.exports = {createLifecycle};
