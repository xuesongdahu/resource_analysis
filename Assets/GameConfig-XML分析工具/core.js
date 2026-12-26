/* Shared, dependency-free data functions. Runs in both browsers and Node.js tests. */
(function (root) {
  "use strict";

  const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "variant" });
  const MAX_FILE_BYTES = 50 * 1024 * 1024;
  const UNIT_LABELS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];

  function normalizeRows(rows) {
    const records = [];
    let skipped = 0;
    let unknown = 0;
    let totalSize = 0;
    rows.forEach((row, index) => {
      const name = row.Name;
      const rawSize = String(row.FileSize ?? "").trim();
      const size = Number(rawSize);
      if (typeof name !== "string" || !name.trim() || !/^\d+$/.test(rawSize) || !Number.isSafeInteger(size)) {
        skipped += 1;
        return;
      }
      // Avoid silently rounding aggregates for unusually large input files.
      if (!Number.isSafeInteger(totalSize + size)) {
        throw new Error("资源总大小超过浏览器可精确计算的整数范围，无法安全汇总该文件。");
      }
      totalSize += size;
      const rawDlc = String(row.IsDLC ?? "").trim();
      const normalizedDlc = rawDlc.toLowerCase();
      const dlc = ["true", "1"].includes(normalizedDlc) ? true : ["false", "0"].includes(normalizedDlc) ? false : null;
      if (dlc === null) unknown += 1;
      records.push({
        index,
        id: String(row.ID ?? ""),
        name,
        searchName: name.toLowerCase(),
        size,
        dlc,
        rawDlc,
        manifest: name.toLowerCase().endsWith(".manifest"),
        crc32: String(row.CRC32 ?? ""),
        md5: String(row.MD5 ?? "")
      });
    });
    return { records, skipped, unknown, sourceCount: rows.length };
  }

  function parseXML(text) {
    if (!text || !text.trim()) throw new Error("文件内容为空，请选择有效的 XML 文件。");
    if (/<!DOCTYPE\b|<!ENTITY\b/i.test(text)) {
      throw new Error("为保证本地解析安全，不支持包含 DOCTYPE 或 ENTITY 声明的 XML。");
    }
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.getElementsByTagName("parsererror").length || doc.documentElement?.localName === "parsererror") {
      throw new Error("XML 格式不正确，请检查标签是否完整、属性引号是否闭合，以及 & 是否写为 &amp;。");
    }
    const rootNode = doc.documentElement;
    if (!rootNode || rootNode.tagName !== "Files") {
      throw new Error("无法识别文件结构：根节点必须为 <Files>，其下包含 <File ... />。");
    }
    const nodes = Array.from(rootNode.children).filter(node => node.tagName === "File");
    if (!nodes.length) throw new Error("该 XML 没有找到任何 <File> 资源记录。");
    const rows = nodes.map(node => Object.fromEntries(
      ["ID", "Name", "FileSize", "IsDLC", "CRC32", "MD5"].map(key => [key, node.getAttribute(key)])
    ));
    const parsed = normalizeRows(rows);
    if (!parsed.records.length) throw new Error("没有可导入的记录。每条 File 必须包含非空 Name 和非负整数 FileSize（字节）。");
    return parsed;
  }

  function getKeywords(query) {
    return [...new Set(String(query || "").split(/[,，;；\r\n]+/).map(word => word.trim()).filter(Boolean))];
  }

  function matchesName(record, filter) {
    const keywords = getKeywords(filter.query);
    if (!keywords.length) return true;
    const name = filter.caseSensitive ? record.name : record.searchName;
    const words = filter.caseSensitive ? keywords : keywords.map(word => word.toLowerCase());
    switch (filter.mode) {
      case "all": return words.every(word => name.includes(word));
      case "exact": return words.some(word => name === word);
      case "starts": return words.some(word => name.startsWith(word));
      case "ends": return words.some(word => name.endsWith(word));
      default: return words.some(word => name.includes(word));
    }
  }

  function sizeBounds(min, max, unit) {
    const parse = (value) => {
      if (String(value).trim() === "") return null;
      const number = Number(value);
      const bytes = number * Number(unit);
      if (!Number.isFinite(number) || number < 0 || !Number.isFinite(bytes) || bytes > Number.MAX_SAFE_INTEGER) {
        throw new Error("大小范围须为有效的非负数字，且换算后的字节数不能超过安全整数范围。");
      }
      return bytes;
    };
    const lower = parse(min);
    const upper = parse(max);
    if (lower !== null && upper !== null && lower > upper) throw new Error("最小值不能大于最大值，请调整文件大小范围。");
    return { min: lower, max: upper };
  }

  function filterRecords(records, filter) {
    // Prepare the name query once, rather than once per resource.
    const keywords = getKeywords(filter.query);
    const words = filter.caseSensitive ? keywords : keywords.map(word => word.toLowerCase());
    return records.filter(record => {
      if (filter.dlc === "true" && record.dlc !== true) return false;
      if (filter.dlc === "false" && record.dlc !== false) return false;
      if (filter.dlc === "unknown" && record.dlc !== null) return false;
      if (filter.type === "manifest" && !record.manifest) return false;
      if (filter.type === "resource" && record.manifest) return false;
      if (filter.min !== null && filter.min !== undefined && record.size < filter.min) return false;
      if (filter.max !== null && filter.max !== undefined && record.size > filter.max) return false;
      if (!words.length) return true;
      const name = filter.caseSensitive ? record.name : record.searchName;
      switch (filter.mode) {
        case "all": return words.every(word => name.includes(word));
        case "exact": return words.some(word => name === word);
        case "starts": return words.some(word => name.startsWith(word));
        case "ends": return words.some(word => name.endsWith(word));
        default: return words.some(word => name.includes(word));
      }
    });
  }

  function sortRecords(records, sort) {
    const [field, direction] = sort.split("-");
    const sign = direction === "asc" ? 1 : -1;
    const dlcOrder = record => record.dlc === null ? 2 : record.dlc ? 1 : 0;
    return [...records].sort((a, b) => {
      let compared = 0;
      if (field === "size") compared = a.size - b.size;
      else if (field === "name") compared = collator.compare(a.name, b.name);
      else if (field === "id") compared = collator.compare(a.id, b.id);
      else if (field === "dlc") compared = dlcOrder(a) - dlcOrder(b);
      return compared * sign || a.index - b.index;
    });
  }

  function summarize(records) {
    const result = { count: records.length, bytes: 0, dlcCount: 0, dlcBytes: 0, baseCount: 0, baseBytes: 0, unknownCount: 0 };
    for (const record of records) {
      result.bytes += record.size;
      if (record.dlc === true) { result.dlcCount += 1; result.dlcBytes += record.size; }
      else if (record.dlc === false) { result.baseCount += 1; result.baseBytes += record.size; }
      else result.unknownCount += 1;
    }
    return result;
  }

  function formatSize(bytes) {
    if (!bytes) return { value: "0", unit: "B", text: "0 B" };
    const unitIndex = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), UNIT_LABELS.length - 1);
    const amount = bytes / (1024 ** unitIndex);
    const value = new Intl.NumberFormat("en-US", { minimumFractionDigits: unitIndex ? 2 : 0, maximumFractionDigits: unitIndex ? 2 : 0 }).format(amount);
    return { value, unit: UNIT_LABELS[unitIndex], text: `${value} ${UNIT_LABELS[unitIndex]}` };
  }

  function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  }

  function csvCell(value) {
    let text = String(value ?? "");
    // Treat text as data, including when opened in spreadsheet software.
    if (/^[\s\u0000-\u001f]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }

  function toCSV(records) {
    const header = ["ID", "Name", "FileSize", "ReadableSize", "IsDLC", "CRC32", "MD5"];
    return "\uFEFF" + [header.map(csvCell).join(","), ...records.map(record => [
      record.id, record.name, record.size, formatSize(record.size).text,
      record.dlc === null ? record.rawDlc : record.dlc ? "True" : "False", record.crc32, record.md5
    ].map(csvCell).join(","))].join("\r\n");
  }

  const api = { MAX_FILE_BYTES, normalizeRows, parseXML, getKeywords, matchesName, sizeBounds, filterRecords, sortRecords, summarize, formatSize, escapeHTML, csvCell, toCSV };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PackageAnalyzer = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
