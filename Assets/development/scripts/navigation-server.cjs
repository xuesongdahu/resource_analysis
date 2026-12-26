"use strict";
const http=require("node:http"),fs=require("node:fs"),path=require("node:path");
const {randomBytes,createHash}=require("node:crypto");
const {validateMap}=require("./build-toolmap.cjs");
const {createNativeLauncher,openNativeURL}=require("./native-launcher.cjs");
const ROOT=path.resolve(__dirname,"../../..");
class HTTPError extends Error {constructor(status,message){super(message);this.status=status;}}
function identity(rootDir) {let real=fs.realpathSync(rootDir);if(process.platform==="win32")real=real.toLowerCase();return createHash("sha256").update(real).digest("hex");}
function json(response,status,data) {
  if(response.destroyed||response.writableEnded)return;
  response.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'"});
  response.end(JSON.stringify(data));
}
function readJSON(request) {
  return new Promise((resolve,reject)=>{
    let size=0,failed=false;const chunks=[];
    const fail=error=>{if(failed)return;failed=true;request.resume();reject(error);};
    request.on("data",chunk=>{if(failed)return;size+=chunk.length;if(size>4096){fail(new HTTPError(413,"启动请求过大。"));return;}chunks.push(chunk);});
    request.once("error",fail);
    request.once("aborted",()=>fail(new HTTPError(400,"启动请求已断开。")));
    request.once("end",()=>{if(failed)return;try{resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));}catch{fail(new HTTPError(400,"启动请求 JSON 无效。"));}});
  });
}
function createNavigationServer({rootDir=ROOT,launch,closeGraceMs=8000,startupIdleMs=120000,log=console.log}={}) {
  if(!Number.isInteger(closeGraceMs)||closeGraceMs<1||!Number.isInteger(startupIdleMs)||startupIdleMs<1)throw new TypeError("导航空闲时间必须为正整数。");
  rootDir=path.resolve(rootDir);
  const loadTools=()=>new Map(validateMap(JSON.parse(fs.readFileSync(path.join(rootDir,"ToolMap","ToolMap.json"),"utf8")),rootDir).tools.map(tool=>[tool.id,tool]));
  let tools=loadTools();
  const launchTool=launch||createNativeLauncher({rootDir});
  const token=randomBytes(32).toString("hex"),instanceKey=identity(rootDir);
  const pages=new Set(),pending=new Map();
  let timer,heartbeat,closing=false;
  const server=http.createServer(async(request,response)=>{
    try {
      const port=server.address()?.port;
      const host=request.headers.host;
      if(typeof host!=="string" || ![`127.0.0.1:${port}`,`localhost:${port}`,...(port===80?["127.0.0.1","localhost"]:[])].includes(host.toLowerCase())) throw new HTTPError(403,"仅允许本机访问导航。");
      const origin=new URL("http://"+host).origin;
      const url=new URL(request.url,origin);
      const api=url.pathname.startsWith("/api/");
      if(api) {
        if(request.headers.origin!==undefined&&request.headers.origin!==origin)throw new HTTPError(403,"拒绝跨来源访问。");
        const site=request.headers["sec-fetch-site"];
        if(site&&!["same-origin","none"].includes(site))throw new HTTPError(403,"拒绝跨站启动工具。");
      }
      if(url.pathname==="/api/status"&&request.method==="GET") {
        json(response,200,{service:"toolmap-navigation",protocol:1,instanceKey,pages:pages.size,launches:pending.size,closing});return;
      }
      if(url.pathname==="/api/session"&&request.method==="GET") {
        if(url.searchParams.get("token")!==token)throw new HTTPError(403,"页面连接凭据无效。");
        if(closing)throw new HTTPError(503,"导航正在退出，请重新运行根目录启动脚本。");
        if(!String(request.headers.accept||"").includes("text/event-stream"))throw new HTTPError(406,"页面连接格式无效。");
        if(pages.size>=64)throw new HTTPError(429,"导航页面过多。");
        clearTimeout(timer);pages.add(response);
        response.writeHead(200,{"Content-Type":"text/event-stream; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"});
        response.write("retry: 1000\nevent: connected\ndata: {}\n\n");
        const forget=()=>{if(pages.delete(response)&&!pages.size&&!closing)arm(closeGraceMs);};
        response.once("close",forget);response.once("error",forget);return;
      }
      if(url.pathname==="/api/launch") {
        if(request.method!=="POST")throw new HTTPError(405,"自动启动仅接受 POST。");
        if(closing)throw new HTTPError(503,"导航正在退出，请重新运行根目录启动脚本。");
        if(request.headers.origin!==origin || request.headers["x-toolmap-token"]!==token)throw new HTTPError(403,"启动凭据无效。");
        if(String(request.headers["content-type"]||"").split(";")[0].trim()!=="application/json")throw new HTTPError(415,"启动请求需要 JSON。");
        if(Number(request.headers["content-length"]||0)>4096)throw new HTTPError(413,"启动请求过大。");
        const body=await readJSON(request);
        if(!body||Array.isArray(body)||typeof body.toolId!=="string"||Object.keys(body).some(key=>!["toolId","featureId","offline"].includes(key))||body.featureId!==undefined&&typeof body.featureId!=="string"||body.offline!==undefined&&typeof body.offline!=="boolean")throw new HTTPError(400,"启动参数无效。");
        tools=loadTools();
        const tool=tools.get(body.toolId);
        if(!tool)throw new HTTPError(404,"工具未登记，拒绝启动。");
        if(body.featureId&&!tool.features.some(item=>item.id===body.featureId))throw new HTTPError(404,"功能入口不存在。");
        const key=JSON.stringify([tool.id,body.featureId||"",!!body.offline]);
        if(!pending.has(key)) {
          if(pending.size>=16)throw new HTTPError(429,"正在启动的工具过多。");
          const work=Promise.resolve().then(()=>launchTool(tool,{featureId:body.featureId,offline:!!body.offline}));
          pending.set(key,work);
          work.finally(()=>{pending.delete(key);}).catch(()=>{});
        }
        const result=await pending.get(key);
        json(response,200,{ok:true,...result});return;
      }
      if(api)throw new HTTPError(404,"导航接口不存在。");
      if(request.method!=="GET"&&request.method!=="HEAD")throw new HTTPError(405,"网页仅支持 GET 或 HEAD。");
      const assets=new Map([["/","ToolMap/index.html"],["/index.html","ToolMap/index.html"],["/ToolMap/index.html","ToolMap/index.html"],["/ToolMap.md","ToolMap/ToolMap.md"],["/ToolMap/ToolMap.md","ToolMap/ToolMap.md"],["/ToolMap.json","ToolMap/ToolMap.json"],["/ToolMap/ToolMap.json","ToolMap/ToolMap.json"],["/README.md","README.md"]]);
      for(const tool of tools.values())assets.set("/"+tool.directory+"/"+tool.readme,tool.directory+"/"+tool.readme);
      let pathname;
      try{pathname=decodeURIComponent(url.pathname);}catch{throw new HTTPError(400,"网页路径编码无效。");}
      const asset=assets.get(pathname);
      if(!asset)throw new HTTPError(404,"文件未公开。");
      let contents=await fs.promises.readFile(path.join(rootDir,asset));
      const isHTML=asset.endsWith(".html");
      if(isHTML) {
        const config=`<meta name="toolmap-native-token" content="${token}">`;
        contents=Buffer.from(contents.toString("utf8").replace("</head>",config+"</head>").replace("connect-src 'none'","connect-src 'self'"));
      }
      response.writeHead(200,{"Content-Type":isHTML?"text/html; charset=utf-8":asset.endsWith(".json")?"application/json; charset=utf-8":"text/plain; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY","Content-Security-Policy":"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"});
      response.end(request.method==="HEAD"?undefined:contents);
    }catch(error){request.resume();json(response,error instanceof HTTPError?error.status:500,{error:error instanceof HTTPError?error.message:"打开工具失败："+error.message});}
  });
  function arm(ms) {clearTimeout(timer);timer=setTimeout(()=>{if(pages.size||closing)return;if(pending.size){arm(250);return;}close();},ms);}
  function close() {
    if(closing)return;closing=true;clearTimeout(timer);clearInterval(heartbeat);
    for(const page of pages)page.end();pages.clear();
    if(!server.listening)return;
    const drain=setTimeout(()=>server.closeAllConnections(),250);drain.unref();
    server.close(()=>{clearTimeout(drain);log("导航已退出，端口已释放；已打开的工具继续独立运行。");});
    server.closeIdleConnections();
  }
  server.requestTimeout=30000;
  server.on("listening",()=>{
    arm(startupIdleMs);
    heartbeat=setInterval(()=>{for(const page of pages){if(page.destroyed||page.writableLength>16384)page.destroy();else page.write(": keep-alive\n\n");}},15000);heartbeat.unref();
  });
  server.once("close",()=>{clearTimeout(timer);clearInterval(heartbeat);});
  return {server,close,instanceKey};
}
async function probeNavigation(port,instanceKey) {
  return new Promise(resolve=>{
    let timer,done=false;
    const finish=value=>{if(!done){done=true;clearTimeout(timer);resolve(value);}};
    const request=http.get({hostname:"127.0.0.1",port,path:"/api/status",agent:false},response=>{
      let size=0;const chunks=[];
      response.on("data",chunk=>{size+=chunk.length;if(size>16384){finish(false);request.destroy();return;}chunks.push(chunk);});
      response.once("error",()=>finish(false));
      response.once("end",()=>{try{const data=JSON.parse(Buffer.concat(chunks).toString("utf8"));finish(response.statusCode===200&&data.service==="toolmap-navigation"&&data.protocol===1&&data.instanceKey===instanceKey&&!data.closing);}catch{finish(false);}});
    });
    request.once("error",()=>finish(false));timer=setTimeout(()=>{finish(false);request.destroy();},800);timer.unref();
  });
}
async function startNavigation({rootDir=ROOT,port=Number(process.env.TOOLMAP_PORT||8764),open=process.env.TOOLMAP_OPEN_BROWSER==="1"}={}) {
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error("TOOLMAP_PORT 必须是 1–65535 的整数。");
  const app=createNavigationServer({rootDir});
  for(let candidate=port;candidate<=Math.min(port+19,65535);candidate++) {
    try {
      await new Promise((resolve,reject)=>{const failed=error=>{app.server.off("listening",ready);reject(error);};const ready=()=>{app.server.off("error",failed);resolve();};app.server.once("error",failed);app.server.once("listening",ready);app.server.listen(candidate,"127.0.0.1");});
      const url=`http://127.0.0.1:${candidate}/index.html`;
      console.log("全自动工具导航已启动："+url);
      if(open)await openNativeURL(url);
      return {...app,url,reused:false};
    }catch(error) {
      if(!["EADDRINUSE","EACCES"].includes(error.code))throw error;
      if(error.code==="EADDRINUSE"&&await probeNavigation(candidate,app.instanceKey)) {
        const url=`http://127.0.0.1:${candidate}/index.html`;console.log("复用已运行的工具导航："+url);
        if(open)await openNativeURL(url);
        return {...app,url,reused:true};
      }
    }
  }
  throw new Error("导航端口均不可用，请设置其他 TOOLMAP_PORT。");
}
if(require.main===module) {
  startNavigation().then(app=>{
    if(!app.reused)for(const signal of ["SIGINT","SIGTERM","SIGHUP"])process.once(signal,app.close);
  }).catch(error=>{console.error("导航启动失败："+error.message);process.exitCode=1;});
}
module.exports={createNavigationServer,startNavigation};
