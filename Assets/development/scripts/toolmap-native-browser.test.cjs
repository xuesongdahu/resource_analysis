"use strict";
const {test,before,after}=require("node:test");
const assert=require("node:assert/strict");
const path=require("node:path"),http=require("node:http");
const {pathToFileURL}=require("node:url");
const {chromium}=require("playwright");
const {createNavigationServer}=require("./navigation-server.cjs");
const {createNativeLauncher,startNodeTool}=require("./native-launcher.cjs");
const root=path.resolve(__dirname,"../../..");
let browser;
before(async()=>{browser=await chromium.launch({channel:"msedge",headless:true});});
after(async()=>{if(browser)await browser.close();});
async function listen(app){await new Promise(resolve=>app.server.listen(0,"127.0.0.1",resolve));return `http://127.0.0.1:${app.server.address().port}/index.html`;}
async function freePort(){const server=http.createServer();await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
async function waitUntil(check,ms=15000){const deadline=Date.now()+ms;while(!await check()){if(Date.now()>deadline)throw new Error("native startup state timed out");await new Promise(resolve=>setTimeout(resolve,40));}}
test("native navigation opens XML directly with no download or startup dialog",async t=>{
  const ctx=await browser.newContext(),opened=[];t.after(()=>ctx.close());
  const launch=createNativeLauncher({rootDir:root,openURL:async url=>{opened.push(url);const page=await ctx.newPage();await page.goto(url);}});
  const app=createNavigationServer({rootDir:root,launch,log(){}});t.after(()=>app.close());
  const page=await ctx.newPage();await page.goto(await listen(app));
  await page.waitForFunction(()=>document.getElementById("launch-mode").textContent.includes("全自动模式"));
  let downloads=0;page.on("download",()=>downloads++);
  await page.locator('#gameconfig-xml [data-entry]').click();
  await waitUntil(()=>opened.length===1&&ctx.pages().length===2);
  const xml=ctx.pages().find(item=>item!==page);await xml.locator("#sample-button").click();
  assert.equal(await xml.locator("#stat-count").textContent(),"12");
  assert.equal(await page.locator("dialog").count(),0);assert.equal(downloads,0);
  assert.equal(await page.locator("#gameconfig-xml .shortcut-button").isVisible(),false);
  assert.ok(opened[0].startsWith("file:"));
});
test("one click starts the real Bundle service; it survives closing navigation and releases its own port",{timeout:45000},async t=>{
  const ctx=await browser.newContext();t.after(()=>ctx.close());
  const port=await freePort(),children=[];
  t.after(async()=>{for(const child of children){if(child.exitCode===null)child.kill();}});
  const launch=createNativeLauncher({rootDir:root,startNode:async options=>{const result=await startNodeTool({...options,port});children.push(result.child);return result;}});
  const app=createNavigationServer({rootDir:root,launch,closeGraceMs:300,startupIdleMs:10000,log(){}});t.after(()=>app.close());
  const page=await ctx.newPage();await page.goto(await listen(app));
  const popup=ctx.waitForEvent("page");await page.locator('#unity-bundle [data-entry]').click();
  const bundle=await popup;await bundle.waitForFunction(()=>document.getElementById("metric-count")?.textContent==="23,865");
  await bundle.waitForFunction(()=>!document.getElementById("exit-tool").disabled);
  assert.equal(new URL(bundle.url()).port,String(port));
  assert.equal(await page.locator("dialog").count(),0);
  await page.close();await waitUntil(()=>!app.server.listening,5000);
  assert.equal(children[0].exitCode,null,"closing the navigation must not kill its launched tool");
  await bundle.locator('[data-type="AudioClip"]').click();assert.equal(await bundle.locator("#filtered-count").textContent(),"61");
  await bundle.close();await waitUntil(()=>children[0].exitCode===0,15000);
  const probe=http.createServer();await new Promise((resolve,reject)=>{probe.once("error",reject);probe.listen(port,"127.0.0.1",resolve);});await new Promise(resolve=>probe.close(resolve));
});
test("native launch failure closes the reserved page and shows an inline error",async t=>{
  const ctx=await browser.newContext();t.after(()=>ctx.close());
  const app=createNavigationServer({rootDir:root,launch:async()=>{throw new Error("测试启动失败");},log(){}});t.after(()=>app.close());
  const page=await ctx.newPage();await page.goto(await listen(app));
  await page.locator('#unity-bundle [data-entry]').click();
  await page.waitForFunction(()=>document.getElementById("nav-toast").textContent.includes("测试启动失败"));
  await waitUntil(()=>ctx.pages().length===1);
  assert.equal(await page.locator("dialog").count(),0);
});
test("native feature navigation sends only registered IDs and preserves the view fragment",async t=>{
  const ctx=await browser.newContext();t.after(()=>ctx.close());const requests=[];
  const target=http.createServer((request,response)=>{response.end("opened");});t.after(()=>{target.closeAllConnections();target.close();});
  await new Promise(resolve=>target.listen(0,"127.0.0.1",resolve));
  const app=createNavigationServer({rootDir:root,launch:async(tool,options)=>{requests.push({id:tool.id,...options});return {url:`http://127.0.0.1:${target.address().port}/index.html#resources`};},log(){}});t.after(()=>app.close());
  const page=await ctx.newPage();await page.goto(await listen(app));
  const popup=ctx.waitForEvent("page");await page.getByRole("link",{name:"Bundle 资源明细",exact:false}).click();
  const child=await popup;await child.waitForURL(/#resources$/);
  assert.equal(requests[0].id,"unity-bundle");assert.equal(requests[0].featureId,"resources");assert.equal(requests[0].offline,false);
});
