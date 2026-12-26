/* Unity Bundle report utilities. Browser and Node.js; no third-party runtime. */
(function(root) {
  "use strict";
  const MIB = 1048576;
  const MAX_OBJECTS = 150000;
  const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
  const integer = (value, label) => {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(label + "必须为非负安全整数。");
    return value;
  };
  const text = (value, max = 12000) => typeof value === "string" ? value.slice(0, max) : "";
  const formatSize = bytes => {
    const units = ["B", "KiB", "MiB", "GiB"];
    const i = bytes > 0 ? Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024))) : 0;
    return (bytes / 1024 ** i).toLocaleString("en-US", {minimumFractionDigits:i ? 2 : 0, maximumFractionDigits:i ? 2 : 0}) + " " + units[i];
  };
  function normalizeReport(input) {
    if (!input || input.schemaVersion !== 1 || !Array.isArray(input.resources) || !input.resources.length) throw new Error("不是有效的 Bundle 分析报告，请导入本工具导出的 JSON。");
    if (input.resources.length > MAX_OBJECTS) throw new Error("报告对象数超过 150,000，暂不支持在网页中展示。");
    const diskBytes = integer(input.diskBytes, "文件体积");
    const uncompressedBytes = integer(input.uncompressedBytes, "解压体积");
    const overheadBytes = integer(input.overheadBytes, "结构开销");
    if (!uncompressedBytes || overheadBytes > uncompressedBytes) throw new Error("解压体积或结构开销无效。");
    const ids = new Set();
    const resources = input.resources.map(row => {
      if (!row || typeof row.id !== "string" || !row.id || ids.has(row.id) || typeof row.type !== "string" || !row.type) throw new Error("资源 ID、类型缺失或 ID 重复。");
      ids.add(row.id);
      const bytes = integer(row.bytes, "资源体积");
      const serializedBytes = integer(row.serializedBytes, "序列化体积");
      const streamBytes = integer(row.streamBytes, "流数据体积");
      if (serializedBytes + streamBytes !== bytes) throw new Error("资源字节核算不一致。");
      const out = {id:text(row.id, 200), type:text(row.type, 200), name:text(row.name), bytes, serializedBytes, streamBytes, paths:Array.isArray(row.paths) ? row.paths.filter(p => typeof p === "string").map(p => text(p)) : []};
      for (const key of ["width","height","mips","channels","frequency","loadType"]) if (Number.isSafeInteger(row[key]) && row[key] >= 0) out[key] = row[key];
      if (typeof row.duration === "number" && Number.isFinite(row.duration) && row.duration >= 0) out.duration = row.duration;
      if (typeof row.readable === "boolean") out.readable = row.readable;
      if (typeof row.format === "string") out.format = text(row.format, 200);
      return out;
    });
    const types = new Map();
    let total = overheadBytes;
    for (const row of resources) {
      total += row.bytes;
      if (!Number.isSafeInteger(total)) throw new Error("报告总字节数超过安全范围。");
      const group = types.get(row.type) || {type:row.type,count:0,bytes:0,serializedBytes:0,streamBytes:0};
      group.count++; group.bytes += row.bytes; group.serializedBytes += row.serializedBytes; group.streamBytes += row.streamBytes;
      types.set(row.type, group);
    }
    if (total !== uncompressedBytes) throw new Error("资源总和与解压体积不一致，报告可能不完整。");
    const byID = new Map(resources.map(r => [r.id,r]));
    const duplicateIDs = new Set();
    const duplicateGroups = new Set();
    const duplicates = (Array.isArray(input.duplicates) ? input.duplicates : []).map((g, index) => {
      if (!g || !Array.isArray(g.ids) || g.ids.length < 2) throw new Error("重复纹理分组格式无效。");
      const group = integer(g.group ?? index+1, "重复组号");
      if (!group || duplicateGroups.has(group)) throw new Error("重复组号无效或重复。");
      duplicateGroups.add(group);
      const bytesEach = integer(g.bytesEach,"重复纹理负载");
      const members = g.ids.map(id => {
        if (typeof id !== "string" || !byID.has(id) || duplicateIDs.has(id)) throw new Error("重复组引用的对象无效或属于多个分组。");
        const row = byID.get(id);
        if (row.type !== "Texture2D" || bytesEach > row.bytes) throw new Error("重复组并非有效纹理。");
        duplicateIDs.add(id); row.duplicateGroup = group;
        return row;
      });
      const redundantBytes = integer(g.redundantBytes,"冗余体积");
      if (redundantBytes !== bytesEach * (members.length-1)) throw new Error("重复纹理的冗余体积不一致。");
      return {group,ids:members.map(r=>r.id),names:members.map(r=>r.name),count:members.length,bytesEach,redundantBytes};
    }).sort((a,b)=>b.redundantBytes-a.redundantBytes);
    return {schemaVersion:1,name:text(input.name) || "未命名 Bundle",source:text(input.source),generatedAt:text(input.generatedAt),unityVersion:text(input.unityVersion),platform:text(input.platform),diskBytes,uncompressedBytes,overheadBytes,compression:text(input.compression),objectCount:resources.length,containerCount:integer(input.containerCount ?? 0,"资源目录数量"),types:[...types.values()].sort((a,b)=>b.bytes-a.bytes),resources,duplicates,dependencies:Array.isArray(input.dependencies) ? input.dependencies.filter(x=>typeof x ==="string").map(x=>text(x)) : [],warnings:Array.isArray(input.warnings) ? input.warnings.filter(x=>typeof x ==="string").map(x=>text(x)) : []};
  }
  function filterResources(report, options = {}) {
    const query = String(options.query || "").trim().toLowerCase();
    const keywords = query.split(/[,，;；\n]+/).map(q=>q.trim()).filter(Boolean);
    const min = options.min === "" || options.min == null ? 0 : Number(options.min)*1024;
    const max = options.max === "" || options.max == null ? Infinity : Number(options.max)*1024;
    if (!Number.isFinite(min) || min < 0 || (max !== Infinity && !Number.isFinite(max)) || max < 0 || min > max) throw new Error("体积范围须为非负数字，且最小值不能大于最大值。");
    const rows = report.resources.filter(row => {
      if (options.type && row.type !== options.type) return false;
      if (options.format && row.format !== options.format) return false;
      if (options.duplicatesOnly && !row.duplicateGroup) return false;
      if (row.bytes < min || row.bytes > max) return false;
      const haystack = (row.name + " " + row.paths.join(" ") + " " + row.id).toLowerCase();
      return !keywords.length || keywords.some(q=>haystack.includes(q));
    });
    const order = options.sort || "bytes-desc";
    rows.sort((a,b)=> order === "bytes-asc" ? a.bytes-b.bytes : order === "name-asc" ? a.name.localeCompare(b.name,"zh-CN",{numeric:true}) : order === "type-asc" ? a.type.localeCompare(b.type)||b.bytes-a.bytes : b.bytes-a.bytes);
    return rows;
  }
  const csvCell = value => {
    let str = String(value ?? "");
    if (/^[\s\u0000-\u001f]*[=+\-@]/.test(str)) str = "'" + str;
    return '"' + str.replace(/"/g,'""') + '"';
  };
  function toCSV(rows, report) {
    const columns = ["Type","Name","PathID","Bytes","SerializedBytes","StreamBytes","PercentUncompressed","Width","Height","Format","Mips","DurationSeconds","Channels","Frequency","DuplicateGroup","Paths"];
    return "\uFEFF" + [columns, ...rows.map(r=>[r.type,r.name,r.id,r.bytes,r.serializedBytes,r.streamBytes,(r.bytes/report.uncompressedBytes*100).toFixed(6),r.width,r.height,r.format,r.mips,r.duration,r.channels,r.frequency,r.duplicateGroup,r.paths.join(" | ")])].map(r=>r.map(csvCell).join(",")).join("\r\n");
  }
  function recommendations(report) {
    const result = [];
    const audio = report.resources.filter(r=>r.type === "AudioClip");
    const pcm = audio.filter(r=>r.format === "PCM");
    if (pcm.length) {
      const bytes = pcm.reduce((n,r)=>n+r.streamBytes,0);
      const long = pcm.filter(r=>r.duration >= 1);
      const seconds = long.reduce((n,r)=>n+r.duration,0);
      const saved = long.reduce((n,r)=>n+r.streamBytes,0)-seconds*128000/8;
      result.push({priority:"优先",title:"检查 PCM 音频的导入设置",evidence:`${pcm.length} / ${audio.length} 段为 PCM，流数据 ${formatSize(bytes)}。`,advice:"BGM 与较长音效优先试听 Vorbis，检查目标平台覆盖。长 BGM 可结合 Streaming；短促、低延迟音效需单独取舍。Load Type 主要影响运行时，编码格式才决定包内负载。",budget:saved > 0 ? `≥1 秒 PCM 按平均 128 kbps 建模，可减少约 ${formatSize(saved)} 解压负载；仅为编码预算，非下载节省承诺。` : "实际收益以重新导入、构建和试听结果为准。",type:"AudioClip"});
    }
    if (report.duplicates.length) result.push({priority:"优先",title:"合并编码内容完全相同的纹理",evidence:`${report.duplicates.length} 组，冗余纹理负载 ${formatSize(report.duplicates.reduce((n,g)=>n+g.redundantBytes,0))}。`,advice:"先核对 Sprite 边框、Pivot、色彩空间和采样设置，再统一 Prefab、材质与动态加载引用。字节内容相同不代表业务属性可直接互换。",budget:"这是可去掉的多余解压负载；压缩算法可能已压缩部分重复数据，下载节省须重新打包测量。",type:"Texture2D",duplicatesOnly:true});
    const textures = report.resources.filter(r=>r.type === "Texture2D");
    const big = textures.filter(r=>Math.max(r.width||0,r.height||0)>=1024);
    if (big.length) result.push({priority:"评估",title:"复核大纹理与图集的实际显示需求",evidence:`最长边 ≥1024 的纹理 ${big.length} 张，共 ${formatSize(big.reduce((n,r)=>n+r.bytes,0))}。`,advice:"大 UI 面板可评估九宫格、底色与装饰拆分；非关键背景测试更小尺寸或 ASTC 8×8。Spine 图集检查部件透明边距与打包密度，不能将透明像素比例直接当成可节省面积。",budget:"降低尺寸和更有损压缩需要画质验收；与去重预算存在重叠，不可直接相加。",type:"Texture2D"});
    const rgba = textures.filter(r=>r.format === "RGBA32");
    if (rgba.length) result.push({priority:"检查",title:"检查未压缩纹理与额外 Mip",evidence:`${rgba.length} 张 RGBA32，共 ${formatSize(rgba.reduce((n,r)=>n+r.bytes,0))}；${textures.filter(r=>r.mips>1).length} 张纹理有多级 Mip。`,advice:"确认目标设备支持的 GPU 压缩格式，普通 UI 可按实际采样需求关闭 Mip。Read/Write 主要影响内存，不应当作通用减包手段。",budget:"修改源 PNG/JPEG 压缩等级，通常不会改变相同尺寸与导入设置下的 ASTC 固定块大小。",type:"Texture2D",format:"RGBA32"});
    const particle = report.types.find(t=>t.type === "ParticleSystem");
    if (particle) result.push({priority:"检查",title:"按 Prefab 检查粒子配置与复用",evidence:`${particle.count.toLocaleString("en-US")} 个 ParticleSystem，配置 ${formatSize(particle.bytes)}（不含引用纹理）。`,advice:"检查重复复制、废弃层级、子发射器与无用曲线；只有运行时可复用的效果才考虑参数化共享。对象数量不等于同时运行数量。",budget:"配置通常比纹理更易压缩，解压体积不能直接当作下载贡献。",type:"ParticleSystem"});
    if (report.types.some(t=>t.type === "TextAsset")) result.push({priority:"检查",title:"检查文本和骨骼动画导出数据",evidence:report.types.filter(t=>t.type ==="TextAsset").map(t=>`${t.count} 个 TextAsset，共 ${formatSize(t.bytes)}。`).join(""),advice:"在源工程中检查未使用动画、附件、冗余关键帧和导出精度；JSON 与兼容版本的二进制格式需实测，不应仅按文件后缀判断。",budget:"外层压缩已压缩文本，转二进制后的下载收益须重新构建验证。",type:"TextAsset"});
    if (!result.length) result.push({priority:"检查",title:"从最大资源和加载时机开始",evidence:`当前报告含 ${report.objectCount} 个对象。`,advice:"优先检查最大的资源是否必要、是否可按业务阶段延后下载，以及目标平台导入设置。静态分析不能证明资源未被使用。",budget:"拆包改变首次下载时机，不自动减少总下载量。"});
    return result;
  }
  function reportText(report) {
    const lines = [`# ${report.name} · Unity Bundle 分析报告`,"",`生成时间：${report.generatedAt}`,`Unity：${report.unityVersion} · 平台：${report.platform} · 数据压缩：${report.compression}`,"",`- 实际文件：${formatSize(report.diskBytes)}（${report.diskBytes} B）`,`- 解压数据：${formatSize(report.uncompressedBytes)}（${report.uncompressedBytes} B）`,`- 序列化对象：${report.objectCount}`,`- 结构与对齐开销：${formatSize(report.overheadBytes)}`,"","## 统计口径","资源字节数 = 对象序列化数据 + 引用流数据。占比的分母是整个 Bundle 解压后数据，非下载文件体积，也非运行时内存。共享压缩块不能精确按对象分摊下载大小。","","## 类型占比",...report.types.map(t=>`- ${t.type}：${t.count} 个，${formatSize(t.bytes)}，${(t.bytes/report.uncompressedBytes*100).toFixed(2)}%。`),`- 结构开销：${(report.overheadBytes/report.uncompressedBytes*100).toFixed(2)}%。`,"","## 最大的 20 个资源",...filterResources(report).slice(0,20).map(r=>`- ${r.name || "未命名"} / ${r.type}：${formatSize(r.bytes)}；${r.paths.join(" | ") || "无直接目录路径"}`),"","## 重复纹理",`同尺寸、同格式、同 Mip、编码内容完全相同的纹理 ${report.duplicates.length} 组；多余负载 ${formatSize(report.duplicates.reduce((n,g)=>n+g.redundantBytes,0))}。不同组按组计一次，不能按每个成员重复累加。`,...report.duplicates.map(g=>`- 组 ${g.group}：${g.names.join(" / ")}，${g.count} 份，多余 ${formatSize(g.redundantBytes)}。`),"","## 原因与建议"];
    for (const item of recommendations(report)) lines.push(`### ${item.priority} · ${item.title}`,item.evidence,item.advice,item.budget,"");
    if (report.dependencies.length) lines.push("## 外部依赖（未计入本文件体积）",...report.dependencies.map(d=>"- "+d),"");
    if (report.warnings.length) lines.push("## 解析提示",...report.warnings.map(w=>"- "+w),"");
    lines.push("## 验证边界","仅进行静态解析与大小核算。资源是否实际使用、真实下载节省、画质、听感、CPU 与运行时内存，需在源工程和目标设备上验证。各项优化预算可能重叠，不能直接相加。");
    return lines.join("\n");
  }
  const api = {MIB,MAX_OBJECTS,escapeHTML,formatSize,normalizeReport,filterResources,csvCell,toCSV,recommendations,reportText};
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.BundleCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
