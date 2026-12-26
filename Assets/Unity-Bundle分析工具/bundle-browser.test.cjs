"use strict";
const {test,before,after}=require("node:test");
const assert=require("node:assert/strict");
const {chromium}=require("playwright");
const {spawn}=require("node:child_process");
const fs=require("node:fs"), path=require("node:path"), vm=require("node:vm");
const {pathToFileURL}=require("node:url");
const Core=require("./bundle-core.js");
const context={window:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,"bundle-example.js"),"utf8"),context);
const report=Core.normalizeReport(JSON.parse(JSON.stringify(context.window.BUNDLE_EXAMPLE)));
const actual=process.env.BUNDLE_FILE||"C:\\Users\\Administrator\\Downloads\\halloweenmapexplore_packbase";
const base="http://127.0.0.1:18766";
let server,browser,serverOutput="";
before(async()=>{
 server=spawn(process.execPath,[path.join(__dirname,"server.cjs")],{env:{...process.env,PORT:"18766"},stdio:["ignore","pipe","pipe"]});
 for(const stream of [server.stdout,server.stderr]) stream.on("data",chunk=>{serverOutput=(serverOutput+chunk.toString("utf8")).slice(-12000);});
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error("Server startup timeout")),15000);server.stdout.once("data",()=>{clearTimeout(timer);resolve();});server.once("error",reject);server.once("exit",code=>reject(new Error("Server exited "+code)));});
 browser=await chromium.launch({channel:"msedge",headless:true});
});
after(async()=>{if(browser)await browser.close();if(server)server.kill();});
async function pageTest(fn,options={}) {
 const ctx=await browser.newContext({acceptDownloads:true,viewport:{width:1440,height:1000},...options});const page=await ctx.newPage();const errors=[];page.on("pageerror",error=>errors.push(error.message));
 try{await page.goto(base+"/index.html");await page.waitForFunction(()=>document.getElementById("metric-count").textContent==="23,865");await fn(page);assert.deepEqual(errors,[]);}finally{await ctx.close();}
}
async function contents(download){const chunks=[];for await(const chunk of await download.createReadStream())chunks.push(chunk);return Buffer.concat(chunks).toString("utf8");}

test("standalone report loads with exact totals and root/legacy routes work",async()=>{
 await pageTest(async page=>{
 assert.match(await page.locator("#metric-disk").innerText(),/32.90/);assert.match(await page.locator("#metric-logical").innerText(),/75.15/);assert.equal(await page.locator("#metric-duplicates").innerText(),"66");assert.equal(await page.locator("#type-chart button").count(),7);assert.equal(await page.locator(".mobile-views").isVisible(),false);await page.waitForFunction(()=>document.getElementById("service-status").textContent==="本机解析服务已连接");
 for(const route of ["/", "/bundle.html"]) { await page.goto(base+route); await page.waitForFunction(()=>document.getElementById("metric-count").textContent==="23,865"); }
 for(const route of ["/app.js", "/core.js", "/analysis/requirements.txt", "/package.json"]) { const response=await page.request.get(base+route); assert.equal(response.status(),404); }
 });
});
test("type chart, combined filters, byte sorting, page size and invalid range",async()=>{
 await pageTest(async page=>{
 await page.locator('[data-type="Texture2D"]').click();assert.equal(await page.locator("#filtered-count").textContent(),"695");assert.equal(await page.locator("#bundle-rows tr").count(),50);await page.locator("#bundle-next").click();assert.equal(await page.locator("#bundle-page-number").textContent(),"2 / 14");
 await page.locator("#resource-type").selectOption("AudioClip");await page.locator("#resource-format").selectOption("PCM");assert.equal(await page.locator("#filtered-count").textContent(),"54");
 await page.locator("#resource-query").fill("DarkCorridor");await page.waitForFunction(()=>document.getElementById("filtered-count").textContent==="3");await page.locator("#resource-sort").selectOption("bytes-asc");assert.equal(await page.locator("#bundle-rows .name-button").first().textContent(),"Sound_DarkCorridor_2");
 await page.locator("#resource-min").fill("100");await page.locator("#resource-max").fill("1");assert.equal(await page.locator("#export-resources").isDisabled(),true);assert.equal(await page.locator("#bundle-filter-error").isVisible(),true);
 await page.locator("#reset-bundle-filters").click();assert.equal(await page.locator("#filtered-count").textContent(),"23,865");await page.locator("#bundle-page-size").selectOption("100");assert.equal(await page.locator("#bundle-rows tr").count(),100);
 });
});
test("duplicate groups navigate to details and filters without duplicate budget counting",async()=>{
 await pageTest(async page=>{
 await page.locator('.sidebar nav [data-view="duplicates"]').click();assert.equal(await page.locator(".duplicate-group").count(),66);assert.match(await page.locator("#duplicate-summary").textContent(),/66 个额外副本/);await page.locator(".duplicate-member .name-button").first().click();assert.equal(await page.locator("#bundle-detail").isVisible(),true);assert.equal(await page.locator("#detail-show-duplicates").isVisible(),true);await page.locator("#detail-show-duplicates").click();await page.locator("#filter-all-duplicates").click();assert.equal(await page.locator("#filtered-count").textContent(),"132");assert.equal(await page.locator("#duplicates-only").isChecked(),true);
 });
});
test("CSV export includes all filtered records beyond the visible page",async()=>{
 await pageTest(async page=>{
 await page.locator('[data-type="Texture2D"]').click();const waiting=page.waitForEvent("download");await page.locator("#export-resources").click();const text=await contents(await waiting);assert.equal(text.split("\r\n").length,696);assert.ok(text.includes("ASTC_RGB_6x6"));assert.ok(text.includes("1871644"));
 });
});
test("JSON and Markdown export work and JSON can be reimported",async()=>{
 await pageTest(async page=>{
 await page.locator("#export-report").click();let waiting=page.waitForEvent("download");await page.locator("#download-md").click();assert.match(await contents(await waiting),/统计口径/);
 waiting=page.waitForEvent("download");await page.locator("#download-json").click();const text=await contents(await waiting);const parsed=JSON.parse(text);assert.equal(parsed.resources.length,23865);assert.equal(parsed.duplicates.length,66);await page.locator("#close-export").click();
 await page.locator("#report-file").setInputFiles({name:"history.json",mimeType:"application/json",buffer:Buffer.from(text)});await page.waitForFunction(()=>document.getElementById("report-notice").textContent.includes("当前文件"));assert.equal(await page.locator("#metric-count").textContent(),"23,865");
 });
});
test("malicious history content is escaped; bad input and drag-drop preserve the previous report",async()=>{
 await pageTest(async page=>{
 const x={schemaVersion:1,name:'<img src=x onerror="window.BAD=1">',diskBytes:1,uncompressedBytes:10,overheadBytes:0,containerCount:0,resources:[{id:"9007199254740993",type:"Texture2D",name:'<script>window.BAD=1</script>',bytes:10,serializedBytes:10,streamBytes:0,paths:["<img src=x>"]}],duplicates:[]};
 await page.locator("#report-file").setInputFiles({name:"unsafe.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(x))});await page.waitForFunction(()=>document.getElementById("metric-count").textContent==="1");assert.equal(await page.evaluate(()=>window.BAD),undefined);assert.equal(await page.locator("#report-notice img").count(),0);
 await page.evaluate(()=>{const dt=new DataTransfer();dt.items.add(new File(["invalid bundle"],"invalid.ab"));document.dispatchEvent(new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer:dt}));});await page.locator("#app-error").waitFor({state:"visible"});assert.equal(await page.locator("#metric-count").textContent(),"1");assert.match(await page.locator("#app-error").textContent(),/UnityFS/);
 await page.locator("#report-file").setInputFiles({name:"bad.json",mimeType:"application/json",buffer:Buffer.from("{}")});await page.waitForFunction(()=>document.getElementById("app-error").textContent.includes("不是有效"));assert.equal(await page.locator("#metric-count").textContent(),"1");
 });
});
test("file:// opens the built-in report and explains why raw Bundle upload needs a server",async()=>{
 await pageTest(async page=>{
 await page.goto(pathToFileURL(path.join(__dirname,"index.html")).href);await page.waitForFunction(()=>document.getElementById("metric-count").textContent==="23,865");assert.equal(await page.locator("#service-status").textContent(),"离线查看模式");
 await page.locator("#bundle-file").setInputFiles({name:"header.bundle",mimeType:"application/octet-stream",buffer:Buffer.from("UnityFS\0anything")});await page.locator("#app-error").waitFor({state:"visible"});assert.match(await page.locator("#app-error").textContent(),/启动Bundle分析工具/);assert.equal(await page.locator("#metric-count").textContent(),"23,865");
 });
});
test("mobile layout stays within viewport and core views remain reachable",async()=>{
 await pageTest(async page=>{
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);assert.equal(await page.locator(".mobile-views").isVisible(),true);await page.locator('[data-type="AudioClip"]').click();assert.equal(await page.locator("#filtered-count").textContent(),"61");assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
 },{viewport:{width:390,height:844},isMobile:true});
});
test("actual Bundle uploads and generates a new full report through the local Python service",{timeout:160000},async t=>{
 if(!fs.existsSync(actual)){t.skip("Actual Bundle unavailable");return;}
 await pageTest(async page=>{
 await page.waitForFunction(()=>document.getElementById("service-status").textContent==="本机解析服务已连接");await page.locator("#bundle-file").setInputFiles(actual);
 await page.waitForFunction(()=>!document.getElementById("analysis-progress").hidden || !document.getElementById("app-error").hidden);
 await page.waitForFunction(()=>document.getElementById("analysis-progress").hidden,{},{timeout:150000});
 assert.equal(await page.locator("#app-error").isVisible(),false,(await page.locator("#app-error").textContent())+"\nLocal service diagnostics:\n"+serverOutput);assert.match(await page.locator("#report-notice").textContent(),/当前文件/);assert.equal(await page.locator("#metric-count").textContent(),"23,865");assert.equal(await page.locator("#metric-duplicates").textContent(),"66");
 await page.locator('[data-type="AudioClip"]').click();assert.equal(await page.locator("#filtered-count").textContent(),"61");await page.locator("#bundle-rows .name-button").first().click();assert.match(await page.locator("#bundle-detail-content").textContent(),/PCM/);await page.locator("#close-bundle-detail").click();
 await page.locator('.sidebar nav [data-view="overview"]').click();await page.screenshot({path:path.join(__dirname,"bundle-preview.png"),fullPage:true});
 });
});
