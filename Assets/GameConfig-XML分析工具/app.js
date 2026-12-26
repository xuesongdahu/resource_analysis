/* The complete application runs locally; no uploads, analytics, or dependencies. */
(() => {
  "use strict";
  const Core = window.PackageAnalyzer;
  const $ = id => document.getElementById(id);
  const escape = Core.escapeHTML;
  const number = value => value.toLocaleString("en-US");
  const state = { records: [], filtered: [], source: null, page: 1, pageSize: 50, sort: "size-desc", dlc: "all", totalBytes: 0, currentDetail: null, valid: true, importing: 0 };
  let toastTimer;
  let searchTimer;
  const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;

  function notify(message, error = false) {
    clearTimeout(toastTimer);
    $("toast").textContent = message;
    $("toast").classList.toggle("error", error);
    $("toast").hidden = false;
    toastTimer = setTimeout(() => { $("toast").hidden = true; }, error ? 6500 : 3500);
  }

  function readFilters() {
    const minInput = $("min-size");
    const maxInput = $("max-size");
    if (minInput.validity.badInput || maxInput.validity.badInput) throw new Error("请输入完整的文件大小数字。");
    const bounds = Core.sizeBounds(minInput.value, maxInput.value, $("size-unit").value);
    return { query: $("name-query").value, mode: $("name-mode").value, caseSensitive: $("case-sensitive").checked, dlc: state.dlc, type: $("file-type").value, ...bounds };
  }

  function applyFilters(resetPage = true) {
    clearTimeout(searchTimer);
    let filters;
    try {
      filters = readFilters();
    } catch (error) {
      state.valid = false;
      $("filter-error").textContent = error.message + " 当前表格保留上次有效结果，导出暂不可用。";
      $("filter-error").hidden = false;
      $("export-button").disabled = true;
      return;
    }
    state.valid = true;
    $("filter-error").hidden = true;
    state.filtered = Core.sortRecords(Core.filterRecords(state.records, filters), state.sort);
    if (resetPage) state.page = 1;
    renderStats();
    renderTags(filters);
    renderTable();
  }

  function renderStats() {
    if (!state.source) {
      for (const key of ["count", "size", "dlc", "base"]) $("stat-" + key).textContent = "—";
      $("stat-count-note").textContent = "导入 XML 后显示";
      $("stat-size-note").textContent = "按 FileSize 字节数汇总";
      $("stat-dlc-note").textContent = "当前筛选内的 DLC 文件";
      $("stat-base-note").textContent = "当前筛选内的非 DLC 文件";
      return;
    }
    const stats = Core.summarize(state.filtered);
    const size = Core.formatSize(stats.bytes);
    const countPercent = state.records.length ? stats.count / state.records.length * 100 : 0;
    const sizePercent = state.totalBytes ? stats.bytes / state.totalBytes * 100 : 0;
    $("stat-count").textContent = number(stats.count);
    $("stat-count-note").innerHTML = `全部 ${number(state.records.length)} 条中的 <span class="accent">${countPercent.toFixed(1)}%</span>`;
    $("stat-size").innerHTML = `${size.value}<span class="unit">${size.unit}</span>`;
    $("stat-size-note").textContent = `占全部资源 ${sizePercent.toFixed(1)}% · ${number(stats.bytes)} B`;
    $("stat-dlc").textContent = number(stats.dlcCount);
    $("stat-dlc-note").textContent = `${Core.formatSize(stats.dlcBytes).text} · 当前匹配文件内`;
    $("stat-base").textContent = number(stats.baseCount);
    $("stat-base-note").textContent = `${Core.formatSize(stats.baseBytes).text} · 当前匹配文件内`;
  }

  function renderTags(filters) {
    const tags = [];
    if (Core.getKeywords(filters.query).length) tags.push(["query", `Name：${filters.query.trim()}`]);
    if (filters.dlc !== "all") tags.push(["dlc", `IsDLC：${{ true: "True", false: "False", unknown: "未知" }[filters.dlc]}`]);
    if (filters.min !== null || filters.max !== null) {
      const unit = $("size-unit").selectedOptions[0].textContent;
      tags.push(["size", `大小：${$("min-size").value || "0"} – ${$("max-size").value || "∞"} ${unit}`]);
    }
    if (filters.type !== "all") tags.push(["type", filters.type === "manifest" ? "仅 .manifest" : "排除 .manifest"]);
    if (filters.caseSensitive) tags.push(["case", "区分大小写"]);
    $("active-filters").hidden = !tags.length;
    $("filter-tags").innerHTML = tags.map(([key, label]) => `<button class="filter-tag" data-clear="${key}" title="移除此条件"><span>${escape(label)}</span>${icon("close")}</button>`).join("");
  }

  function highlightName(name) {
    const keywords = Core.getKeywords($("name-query").value);
    if (!keywords.length) return escape(name);
    const caseSensitive = $("case-sensitive").checked;
    const haystack = caseSensitive ? name : name.toLowerCase();
    const intervals = [];
    for (const keyword of keywords) {
      const needle = caseSensitive ? keyword : keyword.toLowerCase();
      let from = 0;
      let at;
      while ((at = haystack.indexOf(needle, from)) !== -1) {
        intervals.push([at, at + needle.length]);
        from = at + needle.length;
      }
    }
    intervals.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const interval of intervals) {
      const last = merged[merged.length - 1];
      if (last && interval[0] <= last[1]) last[1] = Math.max(last[1], interval[1]);
      else merged.push([...interval]);
    }
    let result = "";
    let previous = 0;
    for (const [start, end] of merged) {
      result += escape(name.slice(previous, start)) + `<mark>${escape(name.slice(start, end))}</mark>`;
      previous = end;
    }
    return result + escape(name.slice(previous));
  }

  function dlcBadge(dlc) {
    if (dlc === true) return '<span class="dlc-badge">True</span>';
    if (dlc === false) return '<span class="dlc-badge base">False</span>';
    return '<span class="dlc-badge unknown">未知</span>';
  }

  function renderTable() {
    const total = state.filtered.length;
    const pages = Math.ceil(total / state.pageSize);
    state.page = Math.max(1, Math.min(state.page, pages || 1));
    const start = (state.page - 1) * state.pageSize;
    const rows = state.filtered.slice(start, start + state.pageSize);
    const showHashes = $("show-hashes").checked;
    const maxSize = state.filtered.reduce((largest, record) => Math.max(largest, record.size), 0);
    $("resource-table").classList.toggle("show-hashes", showHashes);
    document.querySelectorAll("th.hash-column").forEach(th => { th.hidden = !showHashes; });
    $("resource-rows").innerHTML = rows.map(record => {
      const size = Core.formatSize(record.size);
      const percent = maxSize ? record.size / maxSize * 100 : 0;
      return `<tr>
        <td class="row-id">${escape(record.id || "—")}</td>
        <td><div class="resource-name"><span class="resource-file-icon${record.manifest ? " manifest" : ""}">${icon(record.manifest ? "code" : "file")}</span><button class="name-button" data-detail="${record.index}" title="${escape(record.name)} · 点击查看详情">${highlightName(record.name)}</button></div></td>
        <td class="row-size"><div class="size-content"><div><span class="size-text">${size.text}</span><span class="size-bytes">${number(record.size)} B</span></div><span class="size-bar" aria-hidden="true"><span style="width:${percent}%"></span></span></div></td>
        <td>${dlcBadge(record.dlc)}</td>
        ${showHashes ? `<td class="hash-cell" title="${escape(record.crc32)}">${escape(record.crc32 || "—")}</td><td class="hash-cell" title="${escape(record.md5)}">${escape(record.md5 || "—")}</td>` : ""}
      </tr>`;
    }).join("");
    $("result-count").textContent = number(total);
    $("results-description").textContent = state.source ? `共 ${number(state.records.length)} 条资源${state.source.sample ? " · 示例数据" : ""}` : "等待导入文件";
    $("export-button").disabled = !total || !state.valid;
    $("empty-state").hidden = total > 0;
    $("empty-title").textContent = state.source ? "没有找到匹配的资源" : "资源清单，清晰可见";
    $("empty-message").textContent = state.source ? "试试更换名称关键词、放宽大小范围，或点击「重置筛选」。" : "导入 XML，即可按名称、大小和 DLC 标记探索打包资源。";
    $("empty-features").hidden = Boolean(state.source);
    $("page-summary").textContent = total ? `显示 ${number(start + 1)}–${number(Math.min(start + state.pageSize, total))} 条，共 ${number(total)} 条` : state.source ? "0 条匹配结果" : "暂无资源";
    $("page-indicator").textContent = `${total ? state.page : 0} / ${pages}`;
    for (const id of ["first-page", "prev-page"]) $(id).disabled = !total || state.page <= 1;
    for (const id of ["next-page", "last-page"]) $(id).disabled = !total || state.page >= pages;
    const [field, direction] = state.sort.split("-");
    document.querySelectorAll("th button[data-sort]").forEach(button => {
      const active = button.dataset.sort === field;
      button.parentElement.setAttribute("aria-sort", active ? direction === "desc" ? "descending" : "ascending" : "none");
      button.querySelector(".sort-arrow").textContent = active ? direction === "desc" ? "↓" : "↑" : "↕";
    });
  }

  function selectDlc(value) {
    state.dlc = value;
    document.querySelectorAll("[data-dlc]").forEach(button => {
      const active = button.dataset.dlc === value;
      button.classList.toggle("selected", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }

  function resetFilters(shouldRender = true) {
    $("name-query").value = "";
    $("name-mode").value = "contains";
    $("min-size").value = "";
    $("max-size").value = "";
    $("size-unit").value = "1048576";
    $("file-type").value = "all";
    $("case-sensitive").checked = false;
    selectDlc("all");
    if (shouldRender) applyFilters();
  }

  function loadParsed(parsed, source) {
    clearTimeout(searchTimer);
    state.records = parsed.records;
    state.source = source;
    state.totalBytes = Core.summarize(parsed.records).bytes;
    state.currentDetail = null;
    if ($("detail-dialog").open) $("detail-dialog").close();
    resetFilters(false);
    state.sort = "size-desc";
    $("sort-select").value = state.sort;
    $("sidebar-file").textContent = source.name;
    $("sidebar-file").title = source.name;
    $("sidebar-meta").textContent = `${number(parsed.records.length)} 条资源 · ${Core.formatSize(state.totalBytes).text}`;
    $("source-strip").hidden = false;
    $("source-name").textContent = source.name;
    $("source-info").textContent = `${number(parsed.records.length)} 条资源 · ${source.sample ? "真实文件的部分摘录，仅供体验" : source.bytes ? `XML ${Core.formatSize(source.bytes).text}` : "从剪贴文本导入"}`;
    $("drop-zone").hidden = true;
    const warnings = [];
    if (parsed.skipped) warnings.push(`${number(parsed.skipped)} 条记录因缺少 Name 或 FileSize 不是有效非负安全整数而跳过`);
    if (parsed.unknown) warnings.push(`${number(parsed.unknown)} 条记录的 IsDLC 缺失或无法识别，已归入「未知」，不会算作 False`);
    if (source.sample) warnings.unshift("当前是 12 条示例记录，不代表完整的 GameConfig.xml。请点击「导入 XML」分析你的完整文件");
    $("validation-notice").hidden = !warnings.length;
    $("validation-notice").textContent = warnings.join("；") + (warnings.length ? "。" : "");
    applyFilters();
    notify(`已导入 ${number(parsed.records.length)} 条资源${parsed.skipped ? `，跳过 ${parsed.skipped} 条无效记录` : ""}`);
  }

  async function importFile(file) {
    if (!file) return;
    if (file.size > Core.MAX_FILE_BYTES) { notify("XML 文件不能超过 50 MiB，请拆分清单后再导入。", true); return; }
    const importId = ++state.importing;
    document.querySelector(".workspace").classList.add("loading");
    $("import-button").setAttribute("aria-busy", "true");
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let encoding = "utf-8";
      if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && bytes[1] === 0 && bytes[2] === 0x3f && bytes[3] === 0)) encoding = "utf-16le";
      else if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] === 0x3c && bytes[2] === 0 && bytes[3] === 0x3f)) encoding = "utf-16be";
      else {
        const prefix = new TextDecoder("ascii").decode(bytes.slice(0, 300));
        const declaration = prefix.match(/^\s*(?:\u00ef\u00bb\u00bf)?<\?xml\b[^?]*encoding\s*=\s*["']([^"']+)["']/i);
        if (declaration) encoding = declaration[1];
      }
      let text;
      try { text = new TextDecoder(encoding, { fatal: true }).decode(buffer); }
      catch { throw new Error(`无法按 ${encoding} 编码读取文件，请将 XML 另存为 UTF-8 后导入。`); }
      const parsed = Core.parseXML(text);
      if (importId !== state.importing) return;
      loadParsed(parsed, { name: file.name, bytes: file.size, sample: false });
    } catch (error) {
      if (importId === state.importing) notify(error.message || "文件读取失败，请重新选择。", true);
    } finally {
      if (importId === state.importing) {
        document.querySelector(".workspace").classList.remove("loading");
        $("import-button").removeAttribute("aria-busy");
      }
    }
  }

  function clearFile() {
    ++state.importing;
    document.querySelector(".workspace").classList.remove("loading");
    $("import-button").removeAttribute("aria-busy");
    state.records = [];
    state.source = null;
    state.totalBytes = 0;
    state.currentDetail = null;
    if ($("detail-dialog").open) $("detail-dialog").close();
    $("source-strip").hidden = true;
    $("drop-zone").hidden = false;
    $("validation-notice").hidden = true;
    $("sidebar-file").textContent = "尚未导入文件";
    $("sidebar-file").removeAttribute("title");
    $("sidebar-meta").textContent = "支持 GameConfig XML";
    $("file-input").value = "";
    resetFilters();
    notify("已移除当前文件，源 XML 未被修改。");
  }

  function showDetail(index) {
    const record = state.records.find(item => item.index === index);
    if (!record) return;
    state.currentDetail = record;
    const pairs = [
      ["ID", escape(record.id || "—")],
      ["FileSize", `${number(record.size)} B（${Core.formatSize(record.size).text}）`],
      ["IsDLC", dlcBadge(record.dlc) + (record.dlc === null && record.rawDlc ? ` <span>原值：${escape(record.rawDlc)}</span>` : "")],
      ["文件类型", record.manifest ? ".manifest 清单" : "资源文件"],
      ["CRC32", escape(record.crc32 || "—")],
      ["MD5", escape(record.md5 || "—")]
    ];
    $("detail-content").innerHTML = `<div class="detail-name">${escape(record.name)}</div><dl class="detail-grid">${pairs.map(([key, value]) => `<div><dt>${key}</dt><dd>${value}</dd></div>`).join("")}</dl>`;
    $("detail-dialog").showModal();
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard?.writeText && window.isSecureContext) await navigator.clipboard.writeText(text);
      else {
        const input = document.createElement("textarea");
        input.value = text;
        input.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0";
        const host = document.querySelector("dialog[open]") || document.body;
        host.append(input);
        input.select();
        const copied = document.execCommand("copy");
        input.remove();
        if (!copied) throw new Error("Clipboard unavailable");
      }
      notify("已复制到剪贴板");
    } catch { notify("浏览器未允许剪贴板访问，请手动选中文本复制。", true); }
  }

  function exportCSV() {
    // Flush pending name input so export always matches the visible filter controls.
    applyFilters(false);
    if (!state.valid || !state.filtered.length) return;
    const csv = Core.toCSV(state.filtered);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const base = state.source.name.replace(/\.xml$/i, "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_");
    link.href = url;
    link.download = `${base}_筛选结果_${state.filtered.length}条.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    notify(`已导出全部 ${number(state.filtered.length)} 条匹配结果（不限当前页）`);
  }

  $("import-button").addEventListener("click", () => $("file-input").click());
  $("choose-file").addEventListener("click", () => $("file-input").click());
  $("file-input").addEventListener("change", event => {
    importFile(event.target.files[0]);
    event.target.value = "";
  });
  $("clear-file").addEventListener("click", clearFile);
  $("reset-filters").addEventListener("click", () => resetFilters());
  $("name-query").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => applyFilters(), 120);
  });
  for (const id of ["name-mode", "min-size", "max-size", "size-unit", "file-type", "case-sensitive"]) {
    $(id).addEventListener(id.includes("size") && id !== "size-unit" ? "input" : "change", () => applyFilters());
  }
  $("show-hashes").addEventListener("change", () => renderTable());
  document.querySelectorAll("[data-dlc]").forEach(button => button.addEventListener("click", () => {
    selectDlc(button.dataset.dlc);
    applyFilters();
  }));
  $("filter-tags").addEventListener("click", event => {
    const key = event.target.closest("[data-clear]")?.dataset.clear;
    if (!key) return;
    if (key === "query") $("name-query").value = "";
    if (key === "dlc") selectDlc("all");
    if (key === "size") { $("min-size").value = ""; $("max-size").value = ""; }
    if (key === "type") $("file-type").value = "all";
    if (key === "case") $("case-sensitive").checked = false;
    applyFilters();
  });
  $("sort-select").addEventListener("change", () => {
    state.sort = $("sort-select").value;
    applyFilters();
  });
  document.querySelectorAll("th button[data-sort]").forEach(button => button.addEventListener("click", () => {
    const field = button.dataset.sort;
    const [currentField, direction] = state.sort.split("-");
    state.sort = `${field}-${field === currentField ? direction === "asc" ? "desc" : "asc" : field === "size" ? "desc" : "asc"}`;
    $("sort-select").value = state.sort;
    applyFilters();
  }));
  $("resource-rows").addEventListener("click", event => {
    const button = event.target.closest("[data-detail]");
    if (button) showDetail(Number(button.dataset.detail));
  });
  $("page-size").addEventListener("change", () => {
    state.pageSize = Number($("page-size").value);
    state.page = 1;
    renderTable();
  });
  for (const [id, getPage] of [
    ["first-page", () => 1], ["prev-page", () => state.page - 1],
    ["next-page", () => state.page + 1], ["last-page", () => Math.ceil(state.filtered.length / state.pageSize)]
  ]) $(id).addEventListener("click", () => {
    state.page = getPage();
    renderTable();
    document.querySelector(".table-scroll").scrollTop = 0;
  });
  $("export-button").addEventListener("click", exportCSV);
  $("close-detail").addEventListener("click", () => $("detail-dialog").close());
  $("copy-name").addEventListener("click", () => { if (state.currentDetail) copyText(state.currentDetail.name); });
  $("copy-details").addEventListener("click", () => {
    const record = state.currentDetail;
    if (!record) return;
    copyText(JSON.stringify({ ID: record.id, Name: record.name, FileSize: record.size, IsDLC: record.dlc === null ? record.rawDlc : record.dlc ? "True" : "False", CRC32: record.crc32, MD5: record.md5 }, null, 2));
  });
  $("paste-button").addEventListener("click", () => {
    $("paste-error").hidden = true;
    $("paste-dialog").showModal();
    $("paste-input").focus();
  });
  $("parse-paste").addEventListener("click", () => {
    try {
      const text = $("paste-input").value;
      if (new Blob([text]).size > Core.MAX_FILE_BYTES) throw new Error("XML 内容不能超过 50 MiB。");
      const parsed = Core.parseXML(text);
      ++state.importing;
      loadParsed(parsed, { name: "粘贴的 GameConfig.xml", bytes: 0, sample: false });
      $("paste-dialog").close();
      $("paste-input").value = "";
    } catch (error) {
      $("paste-error").textContent = error.message;
      $("paste-error").hidden = false;
    }
  });
  for (const dialog of document.querySelectorAll("dialog")) dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  });

  // Dropping a replacement file works anywhere, including after the import panel collapses.
  let dragDepth = 0;
  document.addEventListener("dragenter", event => {
    if (!Array.from(event.dataTransfer?.types || []).includes("Files")) return;
    event.preventDefault();
    dragDepth += 1;
    if (!state.source) $("drop-zone").classList.add("drag-over");
    else $("source-strip").style.outline = "2px dashed #3267e3";
  });
  document.addEventListener("dragover", event => {
    if (Array.from(event.dataTransfer?.types || []).includes("Files")) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; }
  });
  function clearDragStyle() {
    $("drop-zone").classList.remove("drag-over");
    $("source-strip").style.outline = "";
  }
  document.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) clearDragStyle();
  });
  document.addEventListener("drop", event => {
    event.preventDefault();
    dragDepth = 0;
    clearDragStyle();
    const files = Array.from(event.dataTransfer?.files || []);
    if (!files.length) return;
    if (files.length > 1) notify("每次支持分析一份 XML，已选择第一个文件。");
    importFile(files[0]);
  });
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing) return;
    const editing = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    if (event.key === "/" && !editing && !document.querySelector("dialog[open]")) { event.preventDefault(); $("name-query").focus(); }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o" && !document.querySelector("dialog[open]")) { event.preventDefault(); $("file-input").click(); }
  });

  // A clearly labelled subset of the user's supplied XML, not generated placeholder data.
  $("sample-button").addEventListener("click", () => {
    const rows = [
      [0, "scenes_game1", 125931, "False"], [1, "scenes_game1.manifest", 2419, "False"],
      [2, "scenes_game2", 124481, "True"], [3, "scenes_game2.manifest", 2485, "True"],
      [4, "scenes_game3", 113631, "False"], [5, "scenes_game3.manifest", 2380, "False"],
      [120, "scenes_game61", 1817397, "True"], [121, "scenes_game61.manifest", 3320, "True"],
      [132, "scenes_game67", 1816993, "True"], [133, "scenes_game67.manifest", 3252, "True"],
      [3352, "mergechallenge_it", 57167, "True"], [3353, "mergechallenge_it.manifest", 547, "True"]
    ].map(([ID, Name, FileSize, IsDLC]) => ({ ID, Name, FileSize, IsDLC }));
    ++state.importing;
    loadParsed(Core.normalizeRows(rows), { name: "GameConfig 示例（12 条）.xml", bytes: 0, sample: true });
  });
  applyFilters();
})();
