"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { createBundleAPI, reply } = require("./bundle-api.cjs");
const { createLifecycle } = require("./session-lifecycle.cjs");
const { parsePort, startLocalServer } = require("./startup.cjs");
// Explicit allowlist: local analysis files and source assets are not exposed.
const assets = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/bundle.html", ["index.html", "text/html; charset=utf-8"]],
  ["/bundle.css", ["bundle.css", "text/css; charset=utf-8"]],
  ["/bundle-core.js", ["bundle-core.js", "application/javascript; charset=utf-8"]],
  ["/bundle-app.js", ["bundle-app.js", "application/javascript; charset=utf-8"]],
  ["/bundle-example.js", ["bundle-example.js", "application/javascript; charset=utf-8"]]
]);
let lifecycle;
const handleAPI = createBundleAPI({rootDir:__dirname, lifecycleStatus:()=>lifecycle.status()});
lifecycle = createLifecycle({isBusy:handleAPI.isBusy, onStop:reason=>{
  // No parser job remains; finish shutdown even if a browser leaves an HTTP socket open.
  const drain = setTimeout(()=>server.closeAllConnections(),250); drain.unref();
  server.close(()=>{clearTimeout(drain);console.log(`${reason}，服务已退出，端口已释放。`);});
  server.closeIdleConnections();
}});
const headers = {
  "Cache-Control":"no-store",
  "X-Content-Type-Options":"nosniff",
  "Referrer-Policy":"no-referrer",
  "Content-Security-Policy":"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
};
const server = http.createServer(async (request,response) => {
  try {
    if(lifecycle.handle(request,response)) return;
    if(lifecycle.status().closing && String(request.url).startsWith("/api/analyze")) {
      request.resume(); reply(response,503,{error:"服务正在退出，请重新运行启动脚本。"}); return;
    }
    if(await handleAPI(request,response)) return;
    if(request.method!=="GET" && request.method!=="HEAD") {
      response.writeHead(405,{...headers,Allow:"GET, HEAD"});response.end("Method not allowed");return;
    }
    const pathname = new URL(request.url,"http://localhost").pathname;
    const asset = assets.get(pathname);
    if(!asset){response.writeHead(404,headers);response.end("Not found");return;}
    fs.readFile(path.join(__dirname,asset[0]),(error,contents)=>{
      if(error){response.writeHead(500,headers);response.end("Unable to read application asset");return;}
      response.writeHead(200,{...headers,"Content-Type":asset[1]});
      response.end(request.method==="HEAD"?undefined:contents);
    });
  } catch(error) {
    console.error("Local request failed:",error.message);
    if(!response.headersSent) response.writeHead(500,{...headers,"Content-Type":"application/json; charset=utf-8"});
    if(!response.writableEnded) response.end(JSON.stringify({error:"本机服务处理失败，请重试。"}));
  }
});
server.requestTimeout = 240000;
server.on("listening",()=>{
  lifecycle.start();
  console.log("自动退出已启用：最后一个页面关闭后约 8 秒释放端口；启动后 2 分钟未打开页面也会退出。");
});
server.once("close",()=>{
  lifecycle.dispose();
  for(const signal of ["SIGINT","SIGTERM","SIGHUP"]) process.off(signal,stopForSignal);
});
function stopForSignal() { handleAPI.cancelActive(); lifecycle.stop("服务窗口已退出"); }
if (require.main === module) {
  for(const signal of ["SIGINT","SIGTERM","SIGHUP"]) process.once(signal,stopForSignal);
  Promise.resolve().then(() => startLocalServer(server, {
    port: parsePort(process.env.PORT || "8766"), rootDir: __dirname,
    open: process.env.OPEN_BROWSER === "1"
    })).then(result=>{
      if(process.send&&process.connected) process.send({type:"tool-ready",url:result.url},()=>{if(process.connected)process.disconnect();});
    }).catch(error => {
      console.error("Bundle 工具启动失败：" + error.message); process.exitCode = 1;
      if(process.send&&process.connected) process.send({type:"tool-error",error:error.message},()=>{if(process.connected)process.disconnect();});
    });
}
module.exports = server;
