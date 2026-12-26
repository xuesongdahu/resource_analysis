"""Analyze one ordinary, unencrypted UnityFS upload without resolving external files.

Usage: python analyze_uploaded_bundle.py INPUT_FILE DISPLAY_NAME OUTPUT_JSON
No embedded code is executed and texture payloads are fingerprinted without decoding.
"""
import collections
from datetime import datetime, timezone
import hashlib
import json
import math
from pathlib import Path
import re
import struct
import sys

from inspect_bundle import cstring, header_info

MAX_EXPANDED = 1024 * 1024 * 1024
MAX_METADATA = 32 * 1024 * 1024


class AnalysisError(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def require(condition, code="invalid"):
    if not condition:
        raise AnalysisError(code)


def audited_layout(source, header):
    """Validate storage flags, ranges and expansion limits before object parsing."""
    from UnityPy.helpers.CompressionHelper import DECOMPRESSION_MAP
    from UnityPy.streams import EndianBinaryReader
    require(header["signature"] == "UnityFS", "unsupported")
    require(header["format_version"] in (6, 7, 8), "unsupported")
    require(header["declared_bytes"] == header["disk_bytes"])
    require((header["flags"] & 63) in (0, 1, 2, 3), "unsupported")
    require(0 < header["uncompressed_block_info_bytes"] <= MAX_METADATA, "expanded")
    require(0 < header["compressed_block_info_bytes"] <= min(MAX_METADATA, header["disk_bytes"]), "expanded")
    with source.open("rb") as handle:
        cstring(handle)
        handle.read(4)
        cstring(handle)
        revision = cstring(handle)
        handle.read(20)
        match = re.match(r"(\d+)\.(\d+)\.(\d+)", revision)
        version = tuple(map(int, match.groups())) if match else (0, 0, 0)
        aligned = header["format_version"] >= 7 or (version[0] == 2019 and version >= (2019, 4, 15))
        if aligned:
            handle.seek((handle.tell() + 15) & ~15)
        data_start = handle.tell()
        at_end = bool(header["flags"] & 0x80)
        info_start = header["disk_bytes"] - header["compressed_block_info_bytes"] if at_end else data_start
        require(info_start >= data_start)
        handle.seek(info_start)
        compressed = handle.read(header["compressed_block_info_bytes"])
        require(len(compressed) == header["compressed_block_info_bytes"])
        raw = DECOMPRESSION_MAP[header["flags"] & 63](compressed, header["uncompressed_block_info_bytes"])
        require(len(raw) == header["uncompressed_block_info_bytes"])
    reader = EndianBinaryReader(raw)
    reader.read_bytes(16)
    count = reader.read_int()
    require(0 <= count <= min(100000, (len(raw) - 24) // 10))
    blocks = []
    total = 0
    for _ in range(count):
        unpacked, packed, flags = reader.read_u_int(), reader.read_u_int(), reader.read_u_short()
        require(not (flags & ~0x7f) and (flags & 63) <= 3, "unsupported")
        total += unpacked
        require(total <= MAX_EXPANDED, "expanded")
        blocks.append({"uncompressed_bytes": unpacked, "compressed_bytes": packed, "compression": {0: "none", 1: "LZMA", 2: "LZ4", 3: "LZ4HC"}[flags & 63]})
    count = reader.read_int()
    require(0 <= count <= min(100000, max(0, len(raw) - reader.Position) // 21))
    nodes = []
    for _ in range(count):
        offset, size, flags = reader.read_long(), reader.read_long(), reader.read_u_int()
        name = reader.read_string_to_null()
        require(0 <= offset <= total and 0 <= size <= total - offset)
        nodes.append({"offset": offset, "size": size, "path": name, "flags": flags})
    require(len({node["path"] for node in nodes}) == len(nodes))
    previous = 0
    for node in sorted(nodes, key=lambda item: item["offset"]):
        require(node["offset"] >= previous or node["size"] == 0, "overlap")
        previous = max(previous, node["offset"] + node["size"])
    physical_start = data_start if at_end else data_start + header["compressed_block_info_bytes"]
    if header["flags"] & 0x200:
        physical_start = (physical_start + 15) & ~15
    physical_end = info_start if at_end else header["disk_bytes"]
    require(sum(block["compressed_bytes"] for block in blocks) <= physical_end - physical_start)
    return {"blocks": blocks, "directories": nodes, "uncompressed_bytes": total}


def enum_name(enum, value):
    try:
        return enum(value).name
    except (ValueError, TypeError):
        return str(value)


def finite(value):
    return value if not isinstance(value, float) or math.isfinite(value) else 0


def analyze(input_path, display_name):
    import UnityPy
    from fsspec.implementations.memory import MemoryFileSystem
    from UnityPy.enums import TextureFormat, AudioCompressionFormat, BuildTarget, FileType
    from UnityPy.helpers import ImportHelper
    from UnityPy.streams import EndianBinaryReader

    source = Path(input_path)
    try:
        header = header_info(source)
    except ValueError as error:
        # The existing helper rejects unsupported/protected flags before any decoding.
        raise AnalysisError("unsupported") from error
    layout = audited_layout(source, header)

    class EmbeddedOnlyEnvironment(UnityPy.Environment):
        def load_file(self, file, *args, **kwargs):
            if isinstance(file, (str, Path)):
                raise AnalysisError("external")
            return super().load_file(file, *args, **kwargs)

    # Load bytes, never a filesystem path. The empty memory filesystem and blocked
    # string loader prevent dependency resolution from reading the host filesystem.
    env = EmbeddedOnlyEnvironment(fs=MemoryFileSystem(), path="/")
    original_parse = ImportHelper.parse_file

    def embedded_parse(reader, parent, name, typ=None, **kwargs):
        node_type = typ if typ is not None else ImportHelper.check_file_type(reader)[0]
        # Reject nested archives BEFORE invoking any archive parser. The outer
        # UnityFS metadata has already passed the ordinary-format audit above.
        require(node_type in (FileType.AssetsFile, FileType.ResourceFile), "unsupported")
        return original_parse(reader, parent, name, typ=node_type, **kwargs)

    ImportHelper.parse_file = embedded_parse
    try:
        bundle = env.load_file(source.read_bytes(), name="bundle.bin")
    finally:
        ImportHelper.parse_file = original_parse
    require(type(bundle).__name__ == "BundleFile")
    files = bundle.files
    # Nested archive nodes are outside the single ordinary-bundle accounting model.
    require(all(type(item).__name__ not in ("BundleFile", "WebFile") for item in files.values()), "unsupported")
    nodes = {node["path"]: node for node in layout["directories"]}
    require(set(files) == set(nodes))
    file_names = {id(file): name for name, file in files.items()}
    serialized = [file for file in files.values() if type(file).__name__ == "SerializedFile"]
    file_indexes = {id(file): index for index, file in enumerate(serialized)}
    objects = list(env.objects)
    resources = []
    spans = collections.defaultdict(list)
    containers = collections.defaultdict(list)
    dependencies = set()
    warnings = ["仅分析当前上传 Bundle 的内嵌对象；不会加载外部依赖，也不会执行脚本或解码纹理。", "资源大小为序列化数据与流数据之和；磁盘压缩大小不能直接归属到单个对象。"]
    duplicate_candidates = collections.defaultdict(list)
    container_count = 0
    platforms = set()

    def resource_id(file, path_id):
        value = str(path_id)
        return value if len(serialized) == 1 else f"{file_indexes[id(file)]}:{value}"

    def embedded_stream(stream_path):
        # archive:/... paths are identifiers, not filesystem paths. Match only a
        # unique embedded directory entry; never fall back to a local file.
        normalized = stream_path.replace("\\", "/")
        exact = [name for name in files if name.replace("\\", "/") == normalized]
        candidates = exact or [name for name in files if name.replace("\\", "/").rsplit("/", 1)[-1] == normalized.rsplit("/", 1)[-1]]
        require(len(candidates) == 1, "external")
        return candidates[0]

    def span(file_name, start, size, owner):
        require(isinstance(start, int) and isinstance(size, int) and 0 <= start <= nodes[file_name]["size"] and 0 <= size <= nodes[file_name]["size"] - start)
        if size:
            spans[file_name].append((start, start + size, owner))

    for file in serialized:
        platform = getattr(file, "target_platform", None)
        if platform is not None:
            platforms.add(enum_name(BuildTarget, platform))
        for external in getattr(file, "externals", []):
            dependency = getattr(external, "path", "")
            if dependency:
                dependencies.add(str(dependency))

    for obj in objects:
        file_name = file_names[id(obj.assets_file)]
        identity = resource_id(obj.assets_file, obj.path_id)
        kind = obj.type.name
        serial_size = int(obj.byte_size)
        span(file_name, int(obj.byte_start), serial_size, identity)
        row = {"id": identity, "type": kind, "name": "", "bytes": serial_size, "serializedBytes": serial_size, "streamBytes": 0, "paths": []}
        data = None
        # No MonoBehaviour type tree interpretation is needed to account for bytes.
        if kind in ("MonoBehaviour", "MonoScript", "Shader"):
            try:
                row["name"] = str(obj.peek_name() or "")
            except Exception:
                warnings.append(f"对象 {identity}（{kind}）的名称不可读，仍已计入序列化大小。")
        else:
            try:
                data = obj.read()
                row["name"] = str(getattr(data, "m_Name", "") or "")
            except AnalysisError:
                raise
            except Exception:
                # Without reading the object, its streamed bytes cannot be known.
                # Return an explicit partial report rather than silently claim completeness.
                warnings.append(f"对象 {identity}（{kind}）字段解析失败：仅计入序列化数据，流数据与重复检测可能不完整。")
        if data is not None:
            stream_specs = []
            for key in ("m_StreamData", "m_Resource", "m_StreamingInfo"):
                stream = getattr(data, key, None)
                if stream is None:
                    continue
                size = int(getattr(stream, "size", getattr(stream, "m_Size", 0)))
                if not size:
                    continue
                start = int(getattr(stream, "offset", getattr(stream, "m_Offset", 0)))
                stream_path = str(getattr(stream, "path", getattr(stream, "m_Source", "")))
                require(bool(stream_path), "external")
                target = embedded_stream(stream_path)
                spec = (target, start, size)
                # Some class versions expose aliases for the same stream field.
                if spec not in stream_specs:
                    stream_specs.append(spec)
                    span(target, start, size, identity)
                    row["streamBytes"] += size
            row["bytes"] += row["streamBytes"]
            if kind == "Texture2D":
                for source_key, dest in (("m_Width", "width"), ("m_Height", "height"), ("m_MipCount", "mips"), ("m_IsReadable", "readable")):
                    value = getattr(data, source_key, None)
                    if value is not None:
                        row[dest] = value
                row["format"] = enum_name(TextureFormat, getattr(data, "m_TextureFormat", None))
                # Hash encoded bytes directly. Never call get_image_data(), which
                # can resolve an external resource via UnityPy's convenience API.
                payload = bytes(getattr(data, "image_data", b"") or b"")
                digest = hashlib.sha256()
                digest.update(payload)
                payload_size = len(payload)
                for target, start, size in stream_specs:
                    reader = files[target]
                    require(isinstance(reader, EndianBinaryReader), "unsupported")
                    old_position = reader.Position
                    try:
                        reader.Position = start
                        remaining = size
                        while remaining:
                            chunk = reader.read_bytes(min(remaining, 1024 * 1024))
                            require(bool(chunk) and len(chunk) <= remaining)
                            digest.update(chunk)
                            remaining -= len(chunk)
                    finally:
                        reader.Position = old_position
                    payload_size += size
                if payload_size:
                    key = (row.get("width"), row.get("height"), row["format"], row.get("mips"), payload_size, digest.hexdigest())
                    duplicate_candidates[key].append((row, payload_size))
            elif kind == "AudioClip":
                for source_key, dest in (("m_Length", "duration"), ("m_Channels", "channels"), ("m_Frequency", "frequency"), ("m_LoadType", "loadType")):
                    value = getattr(data, source_key, None)
                    if value is not None:
                        row[dest] = finite(value)
                row["format"] = enum_name(AudioCompressionFormat, getattr(data, "m_CompressionFormat", None))
            elif kind == "AssetBundle":
                for dependency in getattr(data, "m_Dependencies", []):
                    dependencies.add(str(dependency))
                for asset_path, info in getattr(data, "m_Container", []):
                    container_count += 1
                    pointer = info.asset
                    if getattr(pointer, "file_id", -1) == 0:
                        containers[resource_id(obj.assets_file, pointer.path_id)].append(str(asset_path))
        resources.append(row)

    # Reject shared spans instead of assigning arbitrary ownership and double counting.
    for file_spans in spans.values():
        previous = 0
        for start, end, _ in sorted(file_spans):
            require(start >= previous, "overlap")
            previous = max(previous, end)
    total = sum(row["bytes"] for row in resources)
    require(total <= layout["uncompressed_bytes"], "overlap")
    types = collections.defaultdict(lambda: {"count": 0, "serializedBytes": 0, "streamBytes": 0, "bytes": 0})
    for row in resources:
        row["paths"] = sorted(set(containers[row["id"]]))
        item = types[row["type"]]
        item["count"] += 1
        for key in ("serializedBytes", "streamBytes", "bytes"):
            item[key] += row[key]
    duplicates = []
    for candidates in duplicate_candidates.values():
        if len(candidates) < 2:
            continue
        group = len(duplicates) + 1
        for row, _ in candidates:
            row["duplicateGroup"] = group
        duplicates.append({"group": group, "ids": [row["id"] for row, _ in candidates], "names": [row["name"] for row, _ in candidates], "count": len(candidates), "bytesEach": candidates[0][1], "redundantBytes": sum(size for _, size in candidates[1:])})
    if duplicates:
        warnings.append("重复纹理按尺寸、格式、Mip 数和编码内容一致判断；可节省大小仅统计多余编码载荷，不含对象元数据。")
    if dependencies:
        warnings.append("依赖项仅列出名称；外部 Bundle 和资源均未加载。")
    compression = sorted({block["compression"] for block in layout["blocks"]})
    return {"schemaVersion": 1, "name": display_name, "source": display_name, "generatedAt": datetime.now(timezone.utc).isoformat(), "unityVersion": header.get("revision") or header.get("unity_version", ""), "platform": ", ".join(sorted(platforms)) or "Unknown", "diskBytes": header["disk_bytes"], "uncompressedBytes": layout["uncompressed_bytes"], "overheadBytes": layout["uncompressed_bytes"] - total, "compression": ", ".join(compression) or header["block_info_compression"], "objectCount": len(resources), "containerCount": container_count, "types": sorted(({"type": kind, **value} for kind, value in types.items()), key=lambda row: row["bytes"], reverse=True), "resources": sorted(resources, key=lambda row: row["bytes"], reverse=True), "duplicates": duplicates, "dependencies": sorted(dependencies), "warnings": warnings}


def main():
    require(len(sys.argv) == 4)
    report = analyze(sys.argv[1], sys.argv[2])
    Path(sys.argv[3]).write_text(json.dumps(report, ensure_ascii=False, allow_nan=False), encoding="utf-8")


if __name__ == "__main__":
    try:
        main()
    except AnalysisError as error:
        print("BUNDLE_ERROR:" + error.code, file=sys.stderr)
        sys.exit(2)
    except ImportError:
        print("BUNDLE_ERROR:dependency", file=sys.stderr)
        sys.exit(2)
    except Exception:
        # Deliberately suppress filesystem paths, parser internals and object payloads.
        print("BUNDLE_ERROR:invalid", file=sys.stderr)
        sys.exit(2)
