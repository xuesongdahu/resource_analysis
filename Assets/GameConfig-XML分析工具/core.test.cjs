"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("./core.js");
const fixture = [
  { ID: "10", Name: "Scenes_Game10", FileSize: "100", IsDLC: "False" },
  { ID: "2", Name: "scenes_game2", FileSize: "20", IsDLC: "True" },
  { ID: "3", Name: "scenes_game2.manifest", FileSize: "9", IsDLC: "true" },
  { ID: "4", Name: "sound,music", FileSize: "0", IsDLC: "0" },
  { ID: "5", Name: "unknown", FileSize: "1024", IsDLC: "unexpected" }
];
const records = Core.normalizeRows(fixture).records;
const baseFilter = { query: "", mode: "contains", dlc: "all", type: "all", min: null, max: null, caseSensitive: false };
const filter = changes => Core.filterRecords(records, { ...baseFilter, ...changes });

test("normalization preserves zero sizes and separates unknown DLC flags", () => {
  const result = Core.normalizeRows(fixture);
  assert.equal(result.records.length, 5);
  assert.equal(result.unknown, 1);
  assert.equal(result.records[3].size, 0);
  assert.equal(result.records[3].dlc, false);
  assert.equal(result.records[4].dlc, null);
});

test("invalid sizes and missing names are skipped rather than treated as zero", () => {
  const result = Core.normalizeRows([
    { Name: "ok", FileSize: "0" }, { Name: "", FileSize: "1" },
    { Name: "bad", FileSize: "-1" }, { Name: "bad", FileSize: "1.5" },
    { Name: "bad", FileSize: "" }, { Name: "bad", FileSize: "Infinity" },
    { Name: "bad", FileSize: "9007199254740992" }, { Name: "bad", FileSize: null }
  ]);
  assert.equal(result.records.length, 1);
  assert.equal(result.skipped, 7);
});

test("unsafe aggregate is rejected", () => {
  assert.throws(() => Core.normalizeRows([
    { Name: "large", FileSize: String(Number.MAX_SAFE_INTEGER) },
    { Name: "extra", FileSize: "1" }
  ]), /整数范围/);
});

test("FileSize sorts numerically rather than as strings and does not mutate input", () => {
  assert.deepEqual(Core.sortRecords(records, "size-desc").map(row => row.size), [1024, 100, 20, 9, 0]);
  assert.deepEqual(Core.sortRecords(records, "size-asc").map(row => row.size), [0, 9, 20, 100, 1024]);
  assert.equal(records[0].size, 100);
});

test("equal sizes keep original input order", () => {
  const equal = Core.normalizeRows([{ Name: "b", FileSize: "1" }, { Name: "a", FileSize: "1" }]).records;
  assert.deepEqual(Core.sortRecords(equal, "size-desc").map(row => row.name), ["b", "a"]);
});

test("ID ordering is natural numeric ordering", () => {
  assert.deepEqual(Core.sortRecords(records, "id-asc").map(row => row.id), ["2", "3", "4", "5", "10"]);
});

test("Name search is case insensitive by default and optionally case sensitive", () => {
  assert.equal(filter({ query: "SCENES" }).length, 3);
  assert.equal(filter({ query: "SCENES", caseSensitive: true }).length, 0);
  assert.equal(filter({ query: "Scenes", caseSensitive: true }).length, 1);
});

test("comma, Chinese comma, semicolon and newline separate keywords", () => {
  assert.deepEqual(Core.getKeywords(" game2，unknown;game2\nsound；  "), ["game2", "unknown", "sound"]);
  assert.equal(filter({ query: "game2,unknown" }).length, 3);
  assert.equal(filter({ query: "scenes,game2", mode: "all" }).length, 2);
});

test("exact, prefix and suffix name matching work", () => {
  assert.equal(filter({ query: "scenes_game2", mode: "exact" }).length, 1);
  assert.equal(filter({ query: "scenes", mode: "starts" }).length, 3);
  assert.equal(filter({ query: ".manifest", mode: "ends" }).length, 1);
  assert.equal(filter({ query: "game2", mode: "exact" }).length, 0);
});

test("IsDLC filtering does not confuse missing flags with False", () => {
  assert.equal(filter({ dlc: "true" }).length, 2);
  assert.equal(filter({ dlc: "false" }).length, 2);
  assert.equal(filter({ dlc: "unknown" }).length, 1);
});

test("name, file type, DLC and size conditions combine using AND", () => {
  const result = filter({ query: "game2", dlc: "true", type: "resource", min: 10, max: 20 });
  assert.equal(result.length, 1);
  assert.equal(result[0].name, "scenes_game2");
  assert.equal(filter({ type: "manifest" }).length, 1);
});

test("range endpoints are inclusive and zero is meaningful", () => {
  assert.equal(filter({ min: 20, max: 100 }).length, 2);
  assert.equal(filter({ min: 0, max: 0 }).length, 1);
});

test("range unit conversion supports fractional MiB", () => {
  assert.deepEqual(Core.sizeBounds("0.5", "2", "1048576"), { min: 524288, max: 2097152 });
  assert.deepEqual(Core.sizeBounds("", "", "1"), { min: null, max: null });
  assert.deepEqual(Core.sizeBounds("0", "0", "1"), { min: 0, max: 0 });
  for (const values of [["5", "2", "1"], ["-1", "", "1"], ["x", "", "1"], ["Infinity", "", "1"]]) {
    assert.throws(() => Core.sizeBounds(...values));
  }
});

test("summary totals use the currently supplied result set", () => {
  assert.deepEqual(Core.summarize(records), { count: 5, bytes: 1153, dlcCount: 2, dlcBytes: 29, baseCount: 2, baseBytes: 100, unknownCount: 1 });
  assert.equal(Core.summarize(filter({ dlc: "true" })).bytes, 29);
});

test("readable sizes use binary units", () => {
  assert.equal(Core.formatSize(0).text, "0 B");
  assert.equal(Core.formatSize(1023).text, "1,023 B");
  assert.equal(Core.formatSize(1024).text, "1.00 KiB");
  assert.equal(Core.formatSize(1048576).text, "1.00 MiB");
});

test("HTML escaping treats imported names as text", () => {
  assert.equal(Core.escapeHTML('<img src=x onerror="alert(1)">'), "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  assert.equal(Core.escapeHTML("a&b'"), "a&amp;b&#39;");
});

test("CSV exports raw byte counts, quoted fields, UTF-8 BOM and every supplied record", () => {
  const csv = Core.toCSV(records);
  assert.ok(csv.startsWith("\uFEFF"));
  assert.equal(csv.split("\r\n").length, 6);
  assert.ok(csv.includes('"sound,music"'));
  assert.ok(csv.includes('"1024","1.00 KiB","unexpected"'));
  assert.equal(Core.csvCell('a"b'), '"a""b"');
});

test("CSV neutralizes spreadsheet formulas and leading control characters", () => {
  for (const input of ["=1+1", "+SUM(A1)", "-1+2", "@SUM(A1)", "  =1", "\t=1", "\nvalue"]) {
    assert.ok(Core.csvCell(input).startsWith('"\''));
  }
  assert.equal(Core.csvCell("scenes_game2"), '"scenes_game2"');
});
