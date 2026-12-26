"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assets = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/core.js", ["core.js", "application/javascript; charset=utf-8"]],
  ["/app.js", ["app.js", "application/javascript; charset=utf-8"]]
]);
const port = Number(process.env.PORT || 8765);
const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
};
const server = http.createServer((request, response) => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, {...headers, Allow: "GET, HEAD"});
    response.end("Method not allowed");
    return;
  }
  let asset;
  try { asset = assets.get(new URL(request.url, "http://localhost").pathname); } catch {}
  if (!asset) { response.writeHead(404, headers); response.end("Not found"); return; }
  fs.readFile(path.join(__dirname, asset[0]), (error, contents) => {
    if (error) { response.writeHead(500, headers); response.end("Unable to read application asset"); return; }
    response.writeHead(200, {...headers, "Content-Type": asset[1]});
    response.end(request.method === "HEAD" ? undefined : contents);
  });
});
server.on("error", error => {
  console.error(error.code === "EADDRINUSE" ? `端口 ${port} 已占用；可直接双击 index.html，或设置 PORT 更换端口。` : error.message);
  process.exitCode = 1;
});
server.listen(port, "127.0.0.1", () => console.log(`GameConfig XML ready: http://127.0.0.1:${port}/index.html`));
module.exports = server;
