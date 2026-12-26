/* Local Bundle dashboard. No external services, libraries or telemetry. */
(() => {
  "use strict";
  const C = window.BundleCore;
  const $ = id => document.getElementById(id);
  const e = C.escapeHTML;
  const n = x => x.toLocaleString("en-US");
  const state = {report:null,rows:[],page:1,pageSize:50,view:"overview",busy:false,available:false,maxBytes:256*C.MIB,detail:null,builtin:true,valid:true,exited:false};
  let toastTimer, searchTimer, progressTimer, dragDepth = 0;
  let pageSession, sessionToken, pageActive=true;
  const svg = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const reportName = suffix => (state.report.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g,"_").slice(0,160) || "bundle") + suffix;
  function notify(message) {
    clearTimeout(toastTimer);
    $("bundle-toast").textContent = message; $("bundle-toast").hidden = false;
    toastTimer = setTimeout(()=>{$("bundle-toast").hidden=true;},4000);
  }
  function showError(message) { $("app-error").textContent=message; $("app-error").hidden=!message; }
  function disconnectPageSession() {
    const source=pageSession; pageSession=undefined; sessionToken=undefined;
    if(source) source.close();
  }
  function markExited(message="本页已退出本机服务，可继续筛选和导出") {
    state.exited=true; state.available=false; disconnectPageSession();
    $("service-status").textContent=message; $("service-dot").classList.remove("ready");
    $("exit-tool").disabled=true;
    $("import-bundle").disabled=$("choose-bundle").disabled=true;
  }
  function connectPageSession() {
    if(pageSession || !pageActive || state.exited || location.protocol==="file:") return;
    const source=pageSession=new EventSource("/api/session");
    source.addEventListener("session",event=>{
      if(source!==pageSession || state.exited) return;
      try {
        const data=JSON.parse(event.data);
        if(!/^[0-9a-f]{48}$/.test(data.token)) return;
        sessionToken=data.token; state.available=true;
        $("service-status").textContent="本机解析服务已连接"; $("service-dot").classList.add("ready");
        $("exit-tool").disabled=state.busy;
      } catch { showError("页面连接信息无效，请重新启动工具。"); }
    });
    source.addEventListener("detached",()=>{if(source===pageSession) markExited();});
    source.onerror=()=>{
      if(source!==pageSession || state.exited) return;
      sessionToken=undefined; state.available=false;
      $("service-status").textContent="服务连接中断，正在重连…"; $("service-dot").classList.remove("ready");
      $("exit-tool").disabled=true;
    };
  }
  async function checkService() {
    if(state.exited) return;
    if (location.protocol === "file:") {
      $("service-status").textContent="离线查看模式";
      state.available=false; $("service-dot").classList.remove("ready");
      $("exit-tool").hidden=true;
      $("service-retry").title="解析新 Bundle 需要双击“启动Bundle分析工具.cmd”";
      return;
    }
    $("exit-tool").hidden=false;
    try {
      const response = await fetch("/api/status",{signal:AbortSignal.timeout(3500)});
      if (!response.ok) throw new Error("服务未就绪");
      const status = await response.json();
      if(state.exited || !pageActive) return;
      if(status.service!=="unity-bundle-analyzer" || status.startupProtocol!==2 || !status.lifecycle?.enabled) throw new Error("请重新启动工具以启用自动退出");
      state.available=status.available===true && !status.lifecycle.closing;
      if (Number.isSafeInteger(status.maxBytes) && status.maxBytes>0) state.maxBytes=status.maxBytes;
      $("service-status").textContent=state.available ? "本机解析服务已连接" : "解析环境未就绪";
      if(state.available) connectPageSession();
    } catch { state.available=false; $("service-status").textContent="服务未连接，请运行启动脚本"; }
    $("service-dot").classList.toggle("ready",state.available);
  }
  async function exitPageService() {
    if(state.busy) {notify("正在分析，请等待完成后退出，或关闭页面取消当前任务。");return;}
    if(!sessionToken) {notify("页面连接尚未就绪，请稍后重试。");return;}
    $("confirm-exit").disabled=true;
    try {
      const response=await fetch("/api/session/exit?token="+encodeURIComponent(sessionToken),{method:"POST",headers:{"X-Bundle-Analyzer":"1"},signal:AbortSignal.timeout(5000)});
      const result=await response.json();
      if(!response.ok) throw new Error(result.error||"退出未完成");
      markExited(result.remainingPages ? `本页已退出，另有 ${result.remainingPages} 个页面在使用服务` : "已退出，服务将清理任务并释放端口");
      $("exit-dialog").close(); notify("本页报告仍可筛选与导出；解析新文件请重新运行启动脚本。");
    } catch(error) {showError("退出未完成："+error.message+"。也可关闭所有工具页面，服务将自动退出。");}
    finally {$("confirm-exit").disabled=false;}
  }
  function setView(view, syncHash=true) {
    if (!["overview","resources","duplicates","advice"].includes(view)) view="overview";
    if(syncHash && location.hash!=="#"+view) location.hash=view;
    state.view=view;
    document.querySelectorAll(".view-section").forEach(section=>{section.hidden=section.id!=="view-"+view;});
    document.querySelectorAll("nav [data-view]").forEach(button=>{
      const active=button.dataset.view===view;
      button.classList.toggle("active",active);
      if(active) button.setAttribute("aria-current","page"); else button.removeAttribute("aria-current");
    });
    $("view-title").textContent=({overview:"Bundle 分析概览",resources:"Bundle 资源明细",duplicates:"重复纹理检查",advice:"包体优化建议"})[view];
    if(view==="resources") renderRows();
  }
  function resetFilters() {
    for(const id of ["resource-query","resource-type","resource-format","resource-min","resource-max"]) $(id).value="";
    $("duplicates-only").checked=false; $("resource-sort").value="bytes-desc";
    applyFilters();
  }
  function readFilters() {
    if($("resource-min").validity.badInput || $("resource-max").validity.badInput) throw new Error("请输入完整的体积范围数字。");
    return {query:$("resource-query").value,type:$("resource-type").value,format:$("resource-format").value,min:$("resource-min").value,max:$("resource-max").value,duplicatesOnly:$("duplicates-only").checked,sort:$("resource-sort").value};
  }
  function applyFilters(reset=true) {
    clearTimeout(searchTimer);
    if(!state.report) return;
    try {
      state.rows=C.filterResources(state.report,readFilters()); state.valid=true;
      $("bundle-filter-error").hidden=true;
    } catch(error) {
      state.valid=false; $("bundle-filter-error").textContent=error.message+" 当前显示上一次有效结果。"; $("bundle-filter-error").hidden=false;
    }
    if(reset) state.page=1;
    renderRows();
  }
  function renderRows() {
    const report=state.report;
    if(!report) return;
    const pages=Math.ceil(state.rows.length/state.pageSize);
    state.page=Math.max(1,Math.min(state.page,pages||1));
    const start=(state.page-1)*state.pageSize;
    $("filtered-count").textContent=n(state.rows.length);
    const bytes=state.rows.reduce((sum,r)=>sum+r.bytes,0);
    $("filtered-bytes").textContent=`${C.formatSize(bytes)} · 占全部 ${(bytes/report.uncompressedBytes*100).toFixed(2)}%`;
    $("bundle-rows").innerHTML=state.rows.slice(start,start+state.pageSize).map(r=>{
      const spec=r.width!=null ? `${r.width} × ${r.height}` : r.duration!=null ? r.duration.toFixed(2)+" 秒" : "—";
      const sub=r.mips!=null ? `${r.mips} Mip` : r.channels!=null ? `${r.channels} 声道 · ${r.frequency ? r.frequency/1000+" kHz" : ""}` : "";
      return `<tr><td><button class="name-button" data-detail="${e(r.id)}" title="查看资源详情">${e(r.name||"（未命名对象）")}</button>${r.duplicateGroup?'<span class="duplicate-badge">重复</span>':""}<div class="resource-path" title="${e(r.paths.join(" | "))}">${e(r.paths[0]||"无直接资源路径 · ID "+r.id)}</div></td><td><span class="type-chip">${e(r.type)}</span></td><td>${e(spec)}<span class="row-secondary">${e(sub)}</span></td><td class="row-format">${e(r.format||"—")}</td><td class="row-size">${C.formatSize(r.bytes)}<span class="row-secondary">${n(r.bytes)} B</span></td><td>${(r.bytes/report.uncompressedBytes*100).toFixed(2)}%</td></tr>`;
    }).join("");
    $("resource-empty").hidden=state.rows.length>0;
    $("bundle-page-summary").textContent=state.rows.length?`显示 ${n(start+1)}–${n(Math.min(start+state.pageSize,state.rows.length))}，共 ${n(state.rows.length)} 条` : "0 条匹配资源";
    $("bundle-page-number").textContent=`${pages?state.page:0} / ${pages}`;
    $("bundle-prev").disabled=state.page<=1; $("bundle-next").disabled=!pages||state.page>=pages;
    $("export-resources").disabled=!state.rows.length||!state.valid;
    $("sort-bytes").textContent=$("resource-sort").value==="bytes-asc"?"解压大小 ↑":"解压大小 ↓";
  }
  function metric(id, bytes) {
    const [value,unit]=C.formatSize(bytes).split(" "); $(id).innerHTML=`${value}<span class="unit">${unit}</span>`;
  }
  function renderOverview() {
    const r=state.report;
    metric("metric-disk",r.diskBytes); metric("metric-logical",r.uncompressedBytes);
    $("metric-count").textContent=n(r.objectCount); $("metric-duplicates").textContent=n(r.duplicates.length);
    $("metric-compression").textContent=`${r.compression || "未知压缩"} · 为解压后 ${(r.diskBytes/r.uncompressedBytes*100).toFixed(1)}%`;
    $("metric-types").textContent=`${r.types.length} 种类型 · ${n(r.containerCount)} 条目录记录`;
    const redundant=r.duplicates.reduce((sum,g)=>sum+g.redundantBytes,0);
    $("metric-redundant").textContent=`多余负载 ${C.formatSize(redundant)} · 非下载节省`;
    $("current-name").textContent=r.name; $("current-name").title=r.name;
    $("current-meta").textContent=`${C.formatSize(r.diskBytes)} · ${r.platform||"未知平台"}`;
    $("nav-count").textContent=n(r.objectCount); $("nav-dups").textContent=r.duplicates.length;
    const incomplete=r.warnings.some(w=>/字段解析失败|可能不完整/.test(w));
    $("report-notice").innerHTML=`<span class="report-tag">${state.builtin?"已内置 · 你的真实 Bundle 分析":"已解析 · 当前文件"}</span><strong>${e(r.name)}</strong><span>${e(r.platform)} · Unity ${e(r.unityVersion)}</span><span>${e(r.generatedAt)}</span>${incomplete?'<span class="report-warning">部分对象字段未能解析，资源归属可能不完整；请展开底部解析信息。</span>':""}`;
    const chart=r.types.slice(0,5).map(t=>({label:t.type,bytes:t.bytes,type:t.type}));
    const other=r.types.slice(5).reduce((sum,t)=>sum+t.bytes,0);
    if(other) chart.push({label:"其他对象",bytes:other});
    if(r.overheadBytes) chart.push({label:incomplete?"未归属与结构开销":"结构与对齐开销",bytes:r.overheadBytes});
    $("type-chart").innerHTML=chart.map(t=>`<button class="type-bar-row" ${t.type?`data-type="${e(t.type)}"`:"disabled"} title="${t.type?"查看此类型的全部资源":"未按对象类型进一步展开"}"><span class="type-bar-label">${e(t.label)}</span><span class="type-bar-track"><span class="type-bar-fill" style="width:${t.bytes/r.uncompressedBytes*100}%"></span></span><span class="type-bar-value">${(t.bytes/C.MIB).toFixed(2)} MiB<em>${(t.bytes/r.uncompressedBytes*100).toFixed(1)}%</em></span></button>`).join("");
    $("chart-source").textContent=`来源：${r.name} · ${r.generatedAt} · 对象序列化字节 + 流数据字节，分母 ${C.formatSize(r.uncompressedBytes)}`;
    const top=r.types.slice(0,2), topBytes=top.reduce((sum,t)=>sum+t.bytes,0);
    $("dominant-insight").innerHTML=`<div class="dominant-number">${(topBytes/r.uncompressedBytes*100).toFixed(1)}%</div><p class="dominant-label">${top.map(t=>e(t.type)).join(" 与 ")}<br>占解压数据的主要部分</p><p class="dominant-breakdown">${top.map(t=>`${e(t.type)} ${C.formatSize(t.bytes)}`).join("<br>")}</p>`;
    $("top-resources").innerHTML=C.filterResources(r).slice(0,5).map((row,index)=>`<div class="top-resource-row"><span class="rank">${String(index+1).padStart(2,"0")}</span><div style="min-width:0"><button class="name-button" data-detail="${e(row.id)}">${e(row.name||"（未命名对象）")}</button><p class="tiny-path">${e(row.paths[0]||"对象 ID "+row.id)}</p></div><span class="type-chip">${e(row.type)}</span><span class="top-size">${C.formatSize(row.bytes)}</span></div>`).join("");
    const advice=C.recommendations(r);
    $("quick-advice").innerHTML=advice.slice(0,3).map((item,index)=>adviceCard(item,index,true)).join("");
    $("all-advice").innerHTML=advice.map((item,index)=>adviceCard(item,index,false)).join("");
    $("report-metadata").innerHTML=`<dl><dt>资源文件</dt><dd>${e(r.name)}</dd><dt>数据压缩</dt><dd>${e(r.compression)}；解压 ${n(r.uncompressedBytes)} B</dd><dt>结构开销</dt><dd>${C.formatSize(r.overheadBytes)}</dd><dt>外部依赖</dt><dd>${r.dependencies.map(e).join("、")||"未声明"}（未计入本文件体积）</dd>${r.warnings.length?`<dt>解析提示</dt><dd>${r.warnings.map(e).join("<br>")}</dd>`:""}</dl><p>静态解析不执行 Bundle 中的脚本，不加载外部依赖，不判断资源是否实际使用。解压体积不等于运行时内存；任何优化须在源工程重新打包并验证目标设备表现。</p>`;
  }
  function adviceCard(item,index,compact) {
    return `<article class="advice-card"><span class="priority${item.priority==="优先"?" high":""}">${e(item.priority)}</span><h3>${e(item.title)}</h3><p class="evidence">${e(item.evidence)}</p>${compact?"":`<p>${e(item.advice)}</p><p class="budget">${e(item.budget)}</p>`}<button class="text-button" data-advice="${index}">${compact?"查看分析与建议":"定位相关资源"} →</button></article>`;
  }
  function renderDuplicates() {
    const r=state.report, byID=new Map(r.resources.map(row=>[row.id,row]));
    const extra=r.duplicates.reduce((sum,g)=>sum+g.count-1,0);
    $("duplicate-summary").textContent=`${r.duplicates.length} 组 · ${extra} 个额外副本 · 多余负载 ${C.formatSize(r.duplicates.reduce((sum,g)=>sum+g.redundantBytes,0))}，非下载节省承诺`;
    $("duplicate-list").innerHTML=r.duplicates.length?r.duplicates.map((g,index)=>`<details class="duplicate-group" id="duplicate-group-${g.group}"${index<2?" open":""}><summary><span class="dup-name">${e(g.names[0]||"未命名纹理")}</span><span class="dup-count">${g.count} 个副本</span><span class="dup-saving">多余 ${C.formatSize(g.redundantBytes)}</span></summary><div class="duplicate-members">${g.ids.map(id=>{
      const row=byID.get(id);
      return `<div class="duplicate-member"><div><button class="name-button" data-detail="${e(id)}">${e(row.name||"未命名纹理")}</button><p>${row.paths.map(e).join("<br>")||"无直接资源路径"}</p><span class="row-secondary">对象 ID：${e(id)}</span></div><span class="type-chip">${row.width}×${row.height}</span></div>`;
    }).join("")}</div></details>`).join(""):"<div class=\"duplicates-none\">未发现编码内容完全相同的纹理。</div>";
    $("filter-all-duplicates").disabled=!r.duplicates.length;
  }
  function loadReport(input,builtin=false,view="overview") {
    const report=C.normalizeReport(input);
    state.report=report; state.builtin=builtin;
    if($("bundle-detail").open) $("bundle-detail").close();
    state.detail=null;
    $("resource-type").innerHTML='<option value="">全部类型</option>'+report.types.map(t=>`<option value="${e(t.type)}">${e(t.type)} (${t.count})</option>`).join("");
    const formats=[...new Set(report.resources.map(r=>r.format).filter(Boolean))].sort();
    $("resource-format").innerHTML='<option value="">全部格式</option>'+formats.map(format=>`<option>${e(format)}</option>`).join("");
    resetFilters(); renderOverview(); renderDuplicates(); setView(view); showError("");
  }
  function selectResources(options={}) {
    resetFilters();
    if(options.type) $("resource-type").value=options.type;
    if(options.format) $("resource-format").value=options.format;
    if(options.duplicatesOnly) $("duplicates-only").checked=true;
    applyFilters(); setView("resources");
  }
  function detail(id) {
    const row=state.report.resources.find(r=>r.id===id); if(!row) return;
    state.detail=row;
    const data=[["资源类型",row.type],["对象 ID",row.id],["解压后大小",`${C.formatSize(row.bytes)} / ${n(row.bytes)} B`],["序列化部分",C.formatSize(row.serializedBytes)],["流数据部分",C.formatSize(row.streamBytes)],["占全部解压数据",(row.bytes/state.report.uncompressedBytes*100).toFixed(4)+"%"]];
    if(row.width!=null) data.push(["纹理尺寸",`${row.width} × ${row.height}`],["Mip 数",row.mips],["Read/Write",row.readable?"开启":"关闭"]);
    if(row.format) data.push(["编码格式",row.format]);
    if(row.duration!=null) data.push(["音频时长",row.duration.toFixed(3)+" 秒"],["声道 / 采样率",`${row.channels} / ${row.frequency} Hz`],["Load Type",({0:"Decompress On Load",1:"Compressed In Memory",2:"Streaming"})[row.loadType]||String(row.loadType)]);
    if(row.duplicateGroup) data.push(["重复纹理组",row.duplicateGroup]);
    data.push(["源资源路径",row.paths.join("\n")||"无直接目录路径（可能由其他资源间接引用）"]);
    $("bundle-detail-content").innerHTML=`<div class="detail-name">${e(row.name||"（未命名对象）")}</div><dl class="detail-grid">${data.map(([key,value])=>`<div><dt>${e(key)}</dt><dd style="white-space:pre-wrap">${e(value??"未知")}</dd></div>`).join("")}</dl>`;
    $("detail-show-duplicates").hidden=!row.duplicateGroup;
    $("bundle-detail").showModal();
  }
  function download(contents,name,type) {
    const url=URL.createObjectURL(new Blob([contents],{type}));
    const anchor=document.createElement("a");anchor.href=url;anchor.download=name;document.body.append(anchor);anchor.click();anchor.remove();
    setTimeout(()=>URL.revokeObjectURL(url),10000);
    notify("已导出 "+name);
  }
  function exportCSV(all=false) {
    if(!state.report || (!all&&!state.valid)) return;
    const rows=all?C.filterResources(state.report):state.rows;
    download(C.toCSV(rows,state.report),reportName(all?".resources.csv":".filtered.csv"),"text/csv;charset=utf-8");
  }
  function setBusy(busy,name="") {
    state.busy=busy;
    for(const id of ["import-bundle","choose-bundle","import-report"]) $(id).disabled=busy;
    $("import-bundle").disabled=$("choose-bundle").disabled=busy||state.exited;
    $("exit-tool").disabled=busy||!sessionToken||state.exited;
    $("analysis-progress").hidden=!busy;
    $("import-bundle").setAttribute("aria-busy",String(busy));
    if(busy) {
      $("progress-title").textContent="正在分析 "+name;
      const start=Date.now();$("progress-time").textContent="0 秒";
      progressTimer=setInterval(()=>{$("progress-time").textContent=Math.floor((Date.now()-start)/1000)+" 秒";},1000);
    } else clearInterval(progressTimer);
  }
  async function importFile(file,forceJSON=false) {
    if(!file) return;
    if(state.busy) {notify("当前 Bundle 正在分析，请完成后再导入。");return;}
    showError("");
    setBusy(true,file.name);
    try {
      if(!file.size) throw new Error("文件为空，请选择有效的 Bundle 或 JSON 报告。");
      if(forceJSON || /\.json$/i.test(file.name)) {
        if(file.size>80*C.MIB) throw new Error("JSON 报告不能超过 80 MiB。");
        loadReport(JSON.parse(await file.text()));notify("已导入历史分析报告。");return;
      }
      if(file.size>state.maxBytes) throw new Error(`Bundle 文件不能超过 ${C.formatSize(state.maxBytes)}。`);
      const header=new Uint8Array(await file.slice(0,8).arrayBuffer());
      if(new TextDecoder().decode(header.slice(0,7))!=="UnityFS"||header[7]!==0) throw new Error("当前支持普通 UnityFS Bundle；此文件不是可识别的 UnityFS 格式。不会尝试解析受保护内容。");
      if(!state.available) await checkService();
      if(!state.available) throw new Error(location.protocol==="file:" ? "当前是离线网页，无法解析新 Bundle。请双击工具目录的“启动Bundle分析工具.cmd”，或在下载列表中双击已下载的启动快捷方式；下载文件本身不会启动服务。请在脚本自动打开的 http://127.0.0.1 页面中重新拖入 Bundle。" : "本机解析服务未连接或已退出。请重新运行“启动Bundle分析工具.cmd”，并使用脚本自动打开的实际 HTTP 网页；不要继续在旧页面上传。内置报告与历史 JSON 仍可离线查看。");
      const response=await fetch("/api/analyze?name="+encodeURIComponent(file.name),{method:"POST",headers:{"Content-Type":"application/octet-stream","X-Bundle-Analyzer":"1"},body:file,signal:AbortSignal.timeout(195000)});
      const output=await response.json();
      if(!response.ok) throw new Error(output.error||"Bundle 解析失败，请检查文件。");
      loadReport(output); notify(`分析完成：${n(state.report.objectCount)} 个对象。`);
    } catch(error) {
      showError((error.name==="TimeoutError"?"分析超时，请尝试较小的 Bundle，或检查本机 Python 解析环境。":error instanceof SyntaxError?"JSON 报告格式无效，请导入本工具导出的完整 JSON。":error.message)+"\n当前已有报告已保留。");
    } finally {setBusy(false);}
  }
  document.addEventListener("click",event=>{
    const button=event.target.closest("[data-view],[data-type],[data-detail],[data-advice]");if(!button) return;
    if(button.dataset.view) setView(button.dataset.view);
    else if(button.dataset.type) selectResources({type:button.dataset.type});
    else if(button.dataset.detail) detail(button.dataset.detail);
    else if(button.dataset.advice!=null) {
      const advice=C.recommendations(state.report)[Number(button.dataset.advice)];
      if(state.view==="advice") selectResources(advice); else setView("advice");
    }
  });
  $("import-bundle").onclick=$("choose-bundle").onclick=()=>{$("bundle-file").value="";$("bundle-file").click();};
  $("import-report").onclick=()=>{$("report-file").value="";$("report-file").click();};
  $("bundle-file").onchange=event=>importFile(event.target.files[0]);
  $("report-file").onchange=event=>importFile(event.target.files[0],true);
  $("service-retry").onclick=()=>{state.exited=false;setBusy(state.busy);checkService();if(location.protocol==="file:") notify("请双击“启动Bundle分析工具.cmd”解析新文件。");};
  $("exit-tool").onclick=()=>{if(!state.busy)$("exit-dialog").showModal();};
  $("cancel-exit").onclick=()=>$("exit-dialog").close();
  $("confirm-exit").onclick=exitPageService;
  window.addEventListener("pagehide",()=>{
    pageActive=false;
    const token=sessionToken;
    disconnectPageSession();
    if(token && !state.exited && location.protocol!=="file:") {
      fetch("/api/session/leave?token="+encodeURIComponent(token),{method:"POST",headers:{"X-Bundle-Analyzer":"1"},keepalive:true}).catch(()=>{});
    }
  });
  window.addEventListener("pageshow",event=>{pageActive=true;if(event.persisted&&!state.exited)checkService();});
  $("resource-query").oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>applyFilters(),150);};
  for(const id of ["resource-type","resource-format","duplicates-only","resource-sort"]) $(id).onchange=()=>applyFilters();
  for(const id of ["resource-min","resource-max"]) $(id).oninput=()=>applyFilters();
  $("reset-bundle-filters").onclick=resetFilters;
  $("sort-bytes").onclick=()=>{$("resource-sort").value=$("resource-sort").value==="bytes-desc"?"bytes-asc":"bytes-desc";applyFilters();};
  $("bundle-page-size").onchange=()=>{state.pageSize=Number($("bundle-page-size").value);state.page=1;renderRows();};
  $("bundle-prev").onclick=()=>{state.page--;renderRows();};$("bundle-next").onclick=()=>{state.page++;renderRows();};
  $("filter-all-duplicates").onclick=()=>selectResources({duplicatesOnly:true});
  $("export-resources").onclick=()=>exportCSV();
  $("export-report").onclick=()=>$("export-dialog").showModal();
  $("close-export").onclick=()=>$("export-dialog").close();
  $("download-md").onclick=()=>download(C.reportText(state.report),reportName(".report.md"),"text/markdown;charset=utf-8");
  $("download-json").onclick=()=>download(JSON.stringify(state.report),reportName(".analysis.json"),"application/json;charset=utf-8");
  $("download-all-csv").onclick=()=>exportCSV(true);
  $("close-bundle-detail").onclick=()=>$("bundle-detail").close();
  $("copy-resource").onclick=async()=>{try{await navigator.clipboard.writeText(JSON.stringify(state.detail,null,2));notify("已复制详情。");}catch{notify("当前浏览器未授予剪贴板权限，可改为导出 JSON。");}};
  $("detail-show-duplicates").onclick=()=>{
    const group=state.detail.duplicateGroup;$("bundle-detail").close();setView("duplicates");
    const el=$("duplicate-group-"+group);if(el){el.open=true;el.scrollIntoView({block:"center"});}
  };
  document.addEventListener("dragenter",event=>{if([...event.dataTransfer.types].includes("Files")){event.preventDefault();dragDepth++;$("drop-overlay").hidden=false;}});
  document.addEventListener("dragover",event=>{event.preventDefault();if(event.dataTransfer) event.dataTransfer.dropEffect="copy";});
  document.addEventListener("dragleave",event=>{event.preventDefault();dragDepth=Math.max(0,dragDepth-1);if(!dragDepth) $("drop-overlay").hidden=true;});
  document.addEventListener("drop",event=>{event.preventDefault();dragDepth=0;$("drop-overlay").hidden=true;if(event.dataTransfer.files.length>1){showError("每次请仅拖入一个 Bundle 或 JSON 报告，当前报告已保留。");return;}importFile(event.dataTransfer.files[0]);});
  window.addEventListener("blur",()=>{dragDepth=0;$("drop-overlay").hidden=true;});
  document.addEventListener("keydown",event=>{
    if(event.key==="/"&&!/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)&&!$("bundle-detail").open&&!$("export-dialog").open){event.preventDefault();setView("resources");$("resource-query").focus();}
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="o"){event.preventDefault();if(!state.busy&&!state.exited)$("import-bundle").click();}
  });
  window.addEventListener("hashchange",()=>setView(location.hash.slice(1),false));
  try {loadReport(window.BUNDLE_EXAMPLE,true,location.hash.slice(1));} catch(error) {showError("内置报告加载失败："+error.message);}
  checkService();
})();
