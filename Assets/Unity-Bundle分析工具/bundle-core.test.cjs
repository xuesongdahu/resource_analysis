"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const C = require("./bundle-core.js");
const fixture = () => ({schemaVersion:1,name:"test-bundle",source:"test",generatedAt:"2026-12-24",unityVersion:"2022.3",platform:"Android",diskBytes:100,uncompressedBytes:260,overheadBytes:10,objectCount:3,containerCount:1,compression:"LZMA",resources:[{id:"9223372036854775807",type:"Texture2D",name:"=SUM(A1)",bytes:100,serializedBytes:20,streamBytes:80,paths:["assets/UI/A.png"],width:12,height:12,format:"ASTC_RGB_6x6",mips:1},{id:"-9223372036854775808",type:"Texture2D",name:"second",bytes:100,serializedBytes:20,streamBytes:80,paths:["assets/ui/b.png"],width:12,height:12,format:"ASTC_RGB_6x6",mips:1},{id:"3",type:"AudioClip",name:"sfx",bytes:50,serializedBytes:10,streamBytes:40,paths:[],format:"PCM",duration:2,channels:2,frequency:32000}],duplicates:[{group:1,ids:["9223372036854775807","-9223372036854775808"],bytesEach:80,redundantBytes:80}],dependencies:[],warnings:[]});
test("normalization rebuilds correct type totals, preserves 64-bit IDs and duplicate membership",()=>{
 const r=C.normalizeReport(fixture());assert.equal(r.objectCount,3);assert.equal(r.types[0].bytes,200);assert.equal(r.resources[0].id,"9223372036854775807");assert.equal(r.resources[0].duplicateGroup,1);assert.equal(r.duplicates[0].count,2);
});
test("normalization rejects imprecise bytes, invalid totals, duplicate IDs and bad groups",()=>{
 let x=fixture();x.resources[0].bytes=Number.MAX_SAFE_INTEGER+1;assert.throws(()=>C.normalizeReport(x),/安全整数/);
 x=fixture();x.uncompressedBytes++;assert.throws(()=>C.normalizeReport(x),/不一致/);
 x=fixture();x.resources[1].id=x.resources[0].id;assert.throws(()=>C.normalizeReport(x),/重复/);
 x=fixture();x.duplicates[0].ids[1]="unknown";assert.throws(()=>C.normalizeReport(x),/无效/);
 x=fixture();x.duplicates[0].redundantBytes=79;assert.throws(()=>C.normalizeReport(x),/不一致/);
});
test("filters combine query, type, bytes, format, duplication and sorting",()=>{
 const r=C.normalizeReport(fixture());assert.equal(C.filterResources(r,{query:"assets/ui",type:"Texture2D",format:"ASTC_RGB_6x6",duplicatesOnly:true,min:100/1024,max:100/1024}).length,2);
 assert.equal(C.filterResources(r,{query:"sfx,second"}).length,2);assert.equal(C.filterResources(r,{sort:"bytes-asc"})[0].name,"sfx");assert.equal(C.filterResources(r,{query:"nonexistent"}).length,0);
 assert.throws(()=>C.filterResources(r,{min:5,max:1}),/最小值/);assert.throws(()=>C.filterResources(r,{min:-1}),/非负/);
});
test("CSV exports all passed rows, formula-safe strings and byte-accurate totals",()=>{
 const r=C.normalizeReport(fixture()),csv=C.toCSV(r.resources,r);assert.equal(csv.split("\r\n").length,4);assert.ok(csv.startsWith("\uFEFF"));assert.ok(csv.includes("'=SUM(A1)"));assert.ok(csv.includes("'-9223372036854775808"));assert.ok(csv.includes('"100"'));
});
test("recommendations and report are derived from supplied data",()=>{
 const r=C.normalizeReport(fixture()),advice=C.recommendations(r);assert.ok(advice.some(a=>a.title.includes("PCM")));assert.ok(advice.some(a=>a.title.includes("完全相同")));const text=C.reportText(r);assert.ok(text.includes("test-bundle"));assert.ok(text.includes("统计口径"));assert.ok(text.includes("真实下载节省"));
});
test("display escaping treats file-derived HTML as text",()=>{assert.equal(C.escapeHTML('<img src=x onerror="x">'),"&lt;img src=x onerror=&quot;x&quot;&gt;");});
test("real bundled report retains exact accounting",()=>{
 const vm=require("node:vm"),fs=require("node:fs");const context={window:{}};vm.runInNewContext(fs.readFileSync(require("node:path").join(__dirname,"bundle-example.js"),"utf8"),context);
 const r=C.normalizeReport(JSON.parse(JSON.stringify(context.window.BUNDLE_EXAMPLE)));assert.equal(r.objectCount,23865);assert.equal(r.diskBytes,34493174);assert.equal(r.uncompressedBytes,78802384);assert.equal(r.duplicates.length,66);assert.equal(C.filterResources(r,{type:"Texture2D"}).length,695);assert.equal(C.filterResources(r,{type:"AudioClip",format:"PCM"}).length,54);assert.equal(C.filterResources(r,{duplicatesOnly:true}).length,132);
});
