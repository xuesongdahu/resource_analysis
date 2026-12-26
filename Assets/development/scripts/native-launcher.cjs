"use strict";
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {spawn} = require("node:child_process");

function openNativeURL(url) {
  return new Promise((resolve,reject)=>{
    if(process.platform!=="win32") return reject(new Error("自动打开文件需要 Windows；可使用离线网页入口。"));
    const child=spawn("rundll32.exe",["url.dll,FileProtocolHandler",url],{shell:false,windowsHide:true,stdio:"ignore"});
    child.once("error",reject);
    child.once("close",code=>code===0?resolve():reject(new Error("系统未能打开工具网页，请检查默认浏览器设置。")));
  });
}
function validateToolURL(value) {
  const url=new URL(value);
  if(url.protocol!=="http:" || url.hostname!=="127.0.0.1" || !url.port || url.username || url.password || url.search || url.hash) throw new Error("工具返回的本机地址无效。");
  return url.href;
}
function startNodeTool({directory,entry,port,timeoutMs=30000}) {
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[entry],{cwd:directory,shell:false,windowsHide:true,detached:true,stdio:["ignore","ignore","ignore","ipc"],env:{...process.env,PORT:String(port),OPEN_BROWSER:"0"}});
    let settled=false;
    const timer=setTimeout(()=>{child.kill();finish(new Error("工具启动超时，请检查运行环境后重试。"));},timeoutMs);
    function finish(error,url) {
      if(settled) return;
      settled=true; clearTimeout(timer);
      child.unref();child.channel?.unref();
      if(error) {if(child.connected)child.disconnect();reject(error);} else resolve({url,child});
    }
    child.once("error",error=>finish(new Error("无法启动工具："+error.message)));
    child.once("close",code=>{if(!settled)finish(new Error(`工具在启动完成前退出（${code}），请检查运行环境。`));});
    child.on("message",message=>{
      if(settled || !message || typeof message!=="object") return;
      if(message.type==="tool-error") return finish(new Error(String(message.error||"工具启动失败")));
      if(message.type==="tool-ready") {
        try {finish(null,validateToolURL(message.url));} catch(error) {child.kill();finish(error);}
      }
    });
  });
}
function createNativeLauncher({rootDir,openURL=openNativeURL,startNode=startNodeTool}={}) {
  return async (tool,{featureId,offline=false}={})=>{
    const feature=featureId?tool.features.find(item=>item.id===featureId):undefined;
    if(featureId&&!feature) throw new Error("功能入口不存在。");
    const [file,fragment]=(feature?.entry||tool.entry).split("#");
    const directory=path.join(rootDir,tool.directory);
    if(tool.usage.mode==="offline" || offline) {
      const url=pathToFileURL(path.join(directory,file));
      if(fragment)url.hash=fragment;
      await openURL(url.href);
      return {opened:true};
    }
    if(!tool.automation || tool.automation.runtime!=="node") throw new Error("该工具尚未配置自动启动入口。");
    const preferred=new URL(tool.usage.serviceUrl).port;
    const result=await startNode({directory,entry:path.join(directory,tool.automation.entry),port:preferred});
    const url=new URL(validateToolURL(result.url));
    if(fragment)url.hash=fragment;
    return {url:url.href};
  };
}
module.exports={createNativeLauncher,startNodeTool,openNativeURL,validateToolURL};
