"""Read-only Unity AssetBundle inspection. Uses UnityPy; never loads executable code from the bundle."""
import argparse
import collections
import json
from pathlib import Path
import struct
import time


def cstring(handle):
    data = bytearray()
    while True:
        value = handle.read(1)
        if not value or value == b"\x00":
            return data.decode("utf-8", "replace")
        data.extend(value)
        if len(data) > 4096:
            raise ValueError("Invalid bundle header string")


def header_info(path):
    with path.open("rb") as handle:
        signature = cstring(handle)
        if signature not in ("UnityFS", "UnityWeb", "UnityRaw"):
            raise ValueError(f"Unsupported bundle signature {signature!r}; no protection bypass will be attempted")
        version = struct.unpack(">I", handle.read(4))[0]
        unity_version = cstring(handle)
        revision = cstring(handle)
        result = dict(signature=signature, format_version=version, unity_version=unity_version, revision=revision, disk_bytes=path.stat().st_size)
        if signature == "UnityFS":
            total_size, compressed_info, uncompressed_info, flags = struct.unpack(">QIII", handle.read(20))
            result.update(declared_bytes=total_size, compressed_block_info_bytes=compressed_info, uncompressed_block_info_bytes=uncompressed_info, flags=flags, block_info_compression={0:"none",1:"LZMA",2:"LZ4",3:"LZ4HC"}.get(flags & 63, str(flags & 63)))
            # Accept only ordinary documented storage flags; never attempt protected bundles.
            import re
            parts = re.match(r"(\d+)\.(\d+)\.(\d+)", revision)
            version_tuple = tuple(map(int, parts.groups())) if parts else (0, 0, 0)
            padding_supported = version_tuple >= (2022, 1, 1) or (version_tuple[:2] == (2021, 3) and version_tuple[2] >= 2) or (version_tuple[:2] == (2020, 3) and version_tuple[2] >= 34)
            allowed_flags = 0xFF | (0x200 if padding_supported else 0)
            if flags & ~allowed_flags:
                raise ValueError(f"Unsupported or protected bundle flags: {flags:#x}; no further parsing attempted")
        return result


def bundle_layout(path, header):
    """Parse ordinary compression metadata, without using any protected-content paths."""
    from UnityPy.helpers.CompressionHelper import DECOMPRESSION_MAP
    from UnityPy.streams import EndianBinaryReader
    with path.open("rb") as handle:
        cstring(handle)
        handle.read(4)
        cstring(handle)
        cstring(handle)
        handle.read(20)
        if header["format_version"] >= 7:
            handle.seek((handle.tell() + 15) & ~15)
        start = handle.tell()
        if header["flags"] & 0x80:
            handle.seek(header["disk_bytes"] - header["compressed_block_info_bytes"])
        info = handle.read(header["compressed_block_info_bytes"])
        raw = DECOMPRESSION_MAP[header["flags"] & 63](info, header["uncompressed_block_info_bytes"])
        reader = EndianBinaryReader(raw)
        reader.read_bytes(16)
        count = reader.read_int()
        blocks = []
        logical_offset = 0
        for index in range(count):
            uncompressed, compressed, flags = reader.read_u_int(), reader.read_u_int(), reader.read_u_short()
            if flags & ~0x7f:
                raise ValueError(f"Unsupported data block flags: {flags:#x}")
            extra_offset = reader.read_u_long() if header["format_version"] >= 9 else None
            blocks.append({"index": index, "uncompressed_bytes": uncompressed, "compressed_bytes": compressed, "flags": flags, "compression": {0:"none",1:"LZMA",2:"LZ4",3:"LZ4HC"}.get(flags & 63, "unsupported"), "logical_offset": logical_offset, "physical_offset": extra_offset})
            logical_offset += uncompressed
        directories = []
        for _ in range(reader.read_int()):
            directories.append({"offset": reader.read_long(), "size": reader.read_long(), "flags": reader.read_u_int(), "path": reader.read_string_to_null()})
        return {"blocks": blocks, "directories": directories, "uncompressed_bytes": sum(b["uncompressed_bytes"] for b in blocks), "compressed_data_bytes": sum(b["compressed_bytes"] for b in blocks)}


def small(value):
    if value is None or isinstance(value, (str, bool, int, float)):
        return value
    if hasattr(value, "value"):
        return value.value
    return str(value)


def inspect(source, output, header_only=False):
    path = Path(source)
    result = {"source": str(path.resolve()), "header": header_info(path), "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"), "objects": [], "files": [], "containers": [], "errors": []}
    print(json.dumps(result["header"], ensure_ascii=False), flush=True)
    if header_only:
        return
    import UnityPy
    result["layout"] = bundle_layout(path, result["header"])
    print(json.dumps({"layout": result["layout"]}, ensure_ascii=False), flush=True)
    started = time.monotonic()
    env = UnityPy.load(str(path))
    print(f"Parsed bundle in {time.monotonic()-started:.2f}s; objects={len(env.objects)}", flush=True)

    def files_walk(files):
        for name, file in files.items():
            file_type = type(file).__name__
            info = {"name": name, "type": file_type}
            for key in ("length", "byte_size", "size", "data_offset", "version", "unity_version", "target_platform", "flags"):
                try:
                    value = getattr(file, key, None)
                    if value is not None and isinstance(value, (str, bool, int, float)):
                        info[key] = value
                except Exception:
                    pass
            reader = getattr(file, "reader", None)
            if reader is not None:
                info["reader_type"] = type(reader).__name__
                info["reader_length"] = getattr(reader, "Length", None)
            if file_type == "EndianBinaryReader":
                info["length"] = getattr(file, "Length", None)
            if file_type == "SerializedFile":
                info["externals"] = [getattr(external, "path", getattr(external, "pathName", str(external))) for external in getattr(file, "externals", [])]
            result["files"].append(info)
            nested = getattr(file, "files", None) if file_type in ("BundleFile", "WebFile") else None
            if isinstance(nested, dict):
                files_walk(nested)
    files_walk(env.files)
    # Do not access env.container: its preload indexing can resolve external bundles.
    # Read this bundle's own AssetBundle directory directly in the object loop instead.
    print("Inspecting only objects embedded in the supplied bundle; external dependencies are not loaded", flush=True)

    fields = {
        "Texture2D": ["m_Width", "m_Height", "m_CompleteImageSize", "m_TextureFormat", "m_MipCount", "m_IsReadable", "m_ImageCount", "m_TextureDimension", "m_ColorSpace", "m_StreamingMipmaps"],
        "AudioClip": ["m_Channels", "m_Frequency", "m_Length", "m_LoadType", "m_CompressionFormat", "m_BitsPerSample", "m_Stream"],
        "Mesh": ["m_IsReadable", "m_KeepVertices", "m_KeepIndices", "m_MeshCompression", "m_IndexFormat"],
        "Sprite": ["m_PixelsToUnits"],
        "AnimationClip": ["m_Legacy", "m_Compressed", "m_UseHighQualityCurve", "m_SampleRate"],
        "VideoClip": ["m_Width", "m_Height", "m_FrameCount", "m_FrameRate"]
    }
    skipped_read = {"MonoBehaviour", "MonoScript", "Shader"}
    for i, obj in enumerate(env.objects):
        row = {"path_id": obj.path_id, "type": obj.type.name, "class_id": obj.class_id, "serialized_bytes": obj.byte_size, "byte_start": obj.byte_start, "assets_file": getattr(obj.assets_file, "name", "")}
        try:
            if obj.type.name in skipped_read:
                try:
                    row["name"] = obj.peek_name() or ""
                except Exception:
                    row["name"] = ""
            else:
                data = obj.read()
                row["name"] = getattr(data, "m_Name", "")
                for key in fields.get(obj.type.name, []):
                    if hasattr(data, key):
                        row[key] = small(getattr(data, key))
                for stream_key in ("m_StreamData", "m_Resource", "m_StreamingInfo"):
                    stream = getattr(data, stream_key, None)
                    if stream is not None:
                        row["stream"] = {"path": str(getattr(stream, "path", getattr(stream, "m_Source", ""))), "offset": int(getattr(stream, "offset", getattr(stream, "m_Offset", 0))), "size": int(getattr(stream, "size", getattr(stream, "m_Size", 0)))}
                if obj.type.name == "Texture2D":
                    image_data = getattr(data, "image_data", None)
                    row["inline_payload_bytes"] = len(image_data) if image_data is not None else 0
                if obj.type.name == "Mesh":
                    vertices = getattr(data, "m_VertexData", None)
                    if vertices:
                        row["vertex_count"] = getattr(vertices, "m_VertexCount", None)
                        raw_vertices = getattr(vertices, "m_DataSize", None)
                        row["vertex_buffer_bytes"] = len(raw_vertices) if raw_vertices is not None else 0
                    indices = getattr(data, "m_IndexBuffer", None)
                    row["index_buffer_bytes"] = len(indices) if indices is not None else 0
                    row["submesh_count"] = len(getattr(data, "m_SubMeshes", []))
                if obj.type.name == "Sprite":
                    rect = getattr(data, "m_Rect", None)
                    if rect:
                        row["rect"] = {key: small(getattr(rect, key, None)) for key in ("x", "y", "width", "height")}
                    render = getattr(data, "m_RD", None)
                    if render:
                        texture = getattr(render, "texture", None)
                        row["texture_path_id"] = getattr(texture, "path_id", None)
                        row["texture_file_id"] = getattr(texture, "file_id", None)
                if obj.type.name == "SpriteAtlas":
                    row["packed_sprite_count"] = len(getattr(data, "m_PackedSprites", []))
                if obj.type.name == "AssetBundle":
                    containers = getattr(data, "m_Container", [])
                    row["container_count"] = len(containers)
                    row["dependencies"] = list(getattr(data, "m_Dependencies", []))
                    for container_path, info in containers:
                        pointer = info.asset
                        result["containers"].append({"path": container_path, "path_id": getattr(pointer, "path_id", None), "file_id": getattr(pointer, "file_id", None)})
        except Exception as error:
            row["read_error"] = str(error)
            result["errors"].append({"path_id": obj.path_id, "type": obj.type.name, "error": str(error)})
        stream_size = row.get("stream", {}).get("size", 0)
        row["logical_bytes"] = row["serialized_bytes"] + stream_size
        result["objects"].append(row)
        if (i+1) % 500 == 0:
            print(f"Inspected {i+1} objects", flush=True)
    by_type = collections.defaultdict(lambda: {"count": 0, "serialized_bytes": 0, "stream_bytes": 0, "logical_bytes": 0})
    for row in result["objects"]:
        item = by_type[row["type"]]
        item["count"] += 1
        item["serialized_bytes"] += row["serialized_bytes"]
        item["stream_bytes"] += row.get("stream", {}).get("size", 0)
        item["logical_bytes"] += row["logical_bytes"]
    result["by_type"] = dict(sorted(by_type.items(), key=lambda pair: pair[1]["logical_bytes"], reverse=True))
    result["elapsed_seconds"] = time.monotonic() - started
    out = Path(output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"by_type": result["by_type"], "files": result["files"], "errors": result["errors"][:8], "output": str(out)}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source")
    parser.add_argument("--output", required=True)
    parser.add_argument("--header-only", action="store_true")
    args = parser.parse_args()
    inspect(args.source, args.output, args.header_only)
