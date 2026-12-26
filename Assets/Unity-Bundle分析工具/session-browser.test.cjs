"use strict";
const {test, before, after} = require("node:test");
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const http = require("node:http");
const net = require("node:net");
const {spawn} = require("node:child_process");
const path = require("node:path");
const {setTimeout: delay} = require("node:timers/promises");
let browser;
before(async () => {browser = await chromium.launch({channel:"msedge", headless:true});});
after(async () => {if(browser) await browser.close();});
function deadline(promise, ms, detail = () => "") {
  let timer;
  return Promise.race([promise, new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(new Error("Timed out waiting for service exit: "+detail())),ms);})]).finally(()=>clearTimeout(timer));
}
async function freePort() {
  const server=http.createServer();
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const port=server.address().port; await new Promise(resolve=>server.close(resolve)); return port;
}
async function app(t, requestedPort) {
  const port=requestedPort||await freePort();
  const child=spawn(process.execPath,[path.join(__dirname,"server.cjs")],{cwd:__dirname,env:{...process.env,PORT:String(port),OPEN_BROWSER:"0"},stdio:["ignore","pipe","pipe"]});
  let output="";child.stdout.setEncoding("utf8");child.stderr.setEncoding("utf8");
  child.stdout.on("data",data=>{output+=data;});child.stderr.on("data",data=>{output+=data;});
  const closed=new Promise((resolve,reject)=>{child.once("error",reject);child.once("close",code=>resolve(code));});
  t.after(async()=>{if(child.exitCode===null)child.kill();await closed;});
  await deadline(new Promise((resolve,reject)=>{
    const inspect=()=>{if(output.includes("Bundle analyzer ready:")){child.stdout.off("data",inspect);resolve();}};
    child.stdout.on("data",inspect);closed.then(code=>reject(new Error("Service exited before ready: "+code+" "+output)),reject);
  }),12000);
  return {port,url:`http://127.0.0.1:${port}/index.html`,child,closed,output:()=>output};
}
async function context(t) {
  const ctx=await browser.newContext({acceptDownloads:true});t.after(()=>ctx.close());return ctx;
}
async function connected(ctx, url) {
  const page=await ctx.newPage();await page.goto(url);
  await page.waitForFunction(()=>!document.getElementById("exit-tool").disabled);
  assert.equal(await page.locator("#metric-count").textContent(),"23,865");return page;
}
async function status(page) {return (await page.request.get(new URL("/api/status",page.url()).href)).json();}
async function explicitExit(page) {
  await page.locator("#exit-tool").click();await page.locator("#confirm-exit").click();
  await page.waitForFunction(()=>document.getElementById("exit-dialog").open===false);
}

test("closing the last page exits the real process, releases its port and permits restart",{timeout:30000},async t=>{
  const service=await app(t),ctx=await context(t);
  const page=await connected(ctx,service.url);
  assert.equal((await status(page)).lifecycle.pages,1);
  const leftover=net.createConnection({host:"127.0.0.1",port:service.port});
  t.after(()=>leftover.destroy());
  await new Promise((resolve,reject)=>{leftover.once("connect",resolve);leftover.once("error",reject);});
  leftover.write("GET /styles.css HTTP/1.1\r\nHost: 127.0.0.1\r\n");
  await page.close();
  assert.equal(await deadline(service.closed,14000,service.output),0);
  assert.match(service.output(),/端口已释放/);
  const probe=http.createServer();
  await new Promise((resolve,reject)=>{probe.once("error",reject);probe.listen(service.port,"127.0.0.1",resolve);});
  await new Promise(resolve=>probe.close(resolve));
  const again=await app(t,service.port),reopened=await connected(ctx,again.url);
  await explicitExit(reopened);assert.equal(await deadline(again.closed,5000),0);
  assert.equal(await reopened.locator("#metric-count").textContent(),"23,865");
});
test("refresh retains the service and closing one of two pages never closes the other",{timeout:25000},async t=>{
  const service=await app(t),ctx=await context(t);
  const first=await connected(ctx,service.url),second=await connected(ctx,service.url);
  await first.reload();await first.waitForFunction(()=>!document.getElementById("exit-tool").disabled);
  await first.close();await delay(8500);
  assert.equal(service.child.exitCode,null);
  assert.equal((await status(second)).lifecycle.pages,1);
  await second.locator('[data-type="AudioClip"]').click();assert.equal(await second.locator("#filtered-count").textContent(),"61");
  await explicitExit(second);assert.equal(await deadline(service.closed,5000),0);
});
test("explicit exit detaches only its own page while retaining report filters and export",{timeout:15000},async t=>{
  const service=await app(t),ctx=await context(t);
  const first=await connected(ctx,service.url),second=await connected(ctx,service.url);
  await first.locator("#exit-tool").click();await first.locator("#cancel-exit").click();
  assert.equal((await status(first)).lifecycle.pages,2);
  await explicitExit(first);
  assert.match(await first.locator("#service-status").textContent(),/另有 1 个页面/);
  assert.equal(await first.locator("#import-bundle").isDisabled(),true);
  await first.locator('[data-type="AudioClip"]').click();assert.equal(await first.locator("#filtered-count").textContent(),"61");
  const download=first.waitForEvent("download");await first.locator("#export-resources").click();await download;
  assert.equal((await status(second)).lifecycle.pages,1);
  await explicitExit(second);assert.equal(await deadline(service.closed,5000),0);
  await first.locator("#resource-query").fill("DarkCorridor");await first.waitForFunction(()=>document.getElementById("filtered-count").textContent==="3");
});
