"""Generate reproducible, read-only size accounting and texture/audio diagnostics."""
import collections
import csv
import hashlib
import json
import math
from pathlib import Path
import sys

from inspect_bundle import header_info


def main(raw_path):
    import UnityPy
    from UnityPy.enums import TextureFormat, AudioCompressionFormat, BuildTarget
    from PIL import Image, ImageDraw, ImageFont
    raw_path = Path(raw_path)
    data = json.loads(raw_path.read_text(encoding="utf-8"))
    output_dir = raw_path.parent
    source = Path(data["source"])
    header_info(source)
    objects = data["objects"]
    logical_total = data["layout"]["uncompressed_bytes"]
    object_total = sum(row["logical_bytes"] for row in objects)
    type_rows = [{"type": key, **value, "percent_uncompressed": value["logical_bytes"] / logical_total * 100} for key, value in data["by_type"].items()]
    overhead = logical_total - object_total
    assert overhead >= 0
    path_map = collections.defaultdict(list)
    for item in data["containers"]:
        if item["file_id"] == 0:
            path_map[item["path_id"]].append(item["path"])
    for row in objects:
        row["paths"] = path_map[row["path_id"]]
    textures = sorted((row for row in objects if row["type"] == "Texture2D"), key=lambda row: row["logical_bytes"], reverse=True)
    audio = sorted((row for row in objects if row["type"] == "AudioClip"), key=lambda row: row["logical_bytes"], reverse=True)
    texts = sorted((row for row in objects if row["type"] == "TextAsset"), key=lambda row: row["logical_bytes"], reverse=True)
    for row in textures:
        try: row["format_name"] = TextureFormat(row["m_TextureFormat"]).name
        except Exception: row["format_name"] = str(row.get("m_TextureFormat"))
    for row in audio:
        try: row["format_name"] = AudioCompressionFormat(row["m_CompressionFormat"]).name
        except Exception: row["format_name"] = str(row.get("m_CompressionFormat"))
        duration = row.get("m_Length", 0)
        row["average_kbps"] = round(row.get("stream", {}).get("size", 0) * 8 / duration / 1000, 2) if duration else None
    def groups(rows, key):
        out = collections.defaultdict(lambda: {"count": 0, "bytes": 0})
        for row in rows:
            group = out[str(key(row))]
            group["count"] += 1
            group["bytes"] += row["logical_bytes"]
        return dict(sorted(out.items(), key=lambda pair: pair[1]["bytes"], reverse=True))
    result = {
        "source": data["source"], "generated_at": data["generated_at"], "header": data["header"], "layout": data["layout"],
        "object_count": len(objects), "container_count": len(data["containers"]), "object_logical_bytes": object_total,
        "overhead_bytes": overhead, "types": type_rows,
        "texture_formats": groups(textures, lambda row: row["format_name"]),
        "texture_dimensions": groups(textures, lambda row: f'{row.get("m_Width")}x{row.get("m_Height")}'),
        "texture_mips": groups(textures, lambda row: row.get("m_MipCount")),
        "texture_readable": groups(textures, lambda row: row.get("m_IsReadable")),
        "audio_formats": groups(audio, lambda row: row["format_name"]),
        "audio_frequencies": groups(audio, lambda row: row.get("m_Frequency")),
        "audio_channels": groups(audio, lambda row: row.get("m_Channels")),
        "audio_load_types": groups(audio, lambda row: row.get("m_LoadType")),
        "top_textures": textures[:40], "audio": audio, "text_assets": texts,
        "container_extensions": dict(collections.Counter(Path(item["path"]).suffix for item in data["containers"])),
        "container_directory_sample": dict(collections.Counter("/".join(item["path"].split("/")[:5]) for item in data["containers"]).most_common(25)),
        "dependencies": [row.get("dependencies", []) for row in objects if row["type"] == "AssetBundle"],
        "externals": next((f["externals"] for f in data["files"] if "externals" in f), []),
        "errors": data["errors"], "duplicate_texture_groups": [], "texture_decode_errors": []
    }
    try:
        result["build_target"] = BuildTarget(next(f["target_platform"] for f in data["files"] if "target_platform" in f)).name
    except Exception:
        pass
    print(json.dumps({key: result[key] for key in ("build_target", "types", "texture_formats", "texture_dimensions", "texture_mips", "texture_readable", "audio_formats", "audio_frequencies", "audio_channels", "audio_load_types", "overhead_bytes", "container_count", "container_extensions", "container_directory_sample")}, ensure_ascii=False), flush=True)
    print("Top textures: " + json.dumps(textures[:15], ensure_ascii=False), flush=True)
    print("Top audio: " + json.dumps(audio[:15], ensure_ascii=False), flush=True)

    # Check all streamed spans are in the bundle, non-overlapping and completely accounted for.
    streams = collections.defaultdict(list)
    for row in objects:
        stream = row.get("stream", {})
        if stream.get("size"):
            name = stream["path"].replace("\\", "/").split("/")[-1]
            streams[name].append((stream["offset"], stream["offset"] + stream["size"], row["path_id"]))
    audits = []
    for name, spans in streams.items():
        directory = next(node for node in data["layout"]["directories"] if node["path"] == name)
        ordered = sorted(spans)
        previous = 0
        gaps = 0
        overlap = 0
        for start, end, _ in ordered:
            assert start >= 0 and end <= directory["size"]
            gaps += max(0, start - previous)
            overlap += max(0, previous - start)
            previous = max(previous, end)
        gaps += directory["size"] - previous
        audits.append({"path": name, "node_bytes": directory["size"], "referenced_bytes": sum(end-start for start,end,_ in ordered), "gap_bytes": gaps, "overlap_bytes": overlap})
        assert overlap == 0, "Shared stream spans require deduplicated accounting"
    result["stream_audit"] = audits

    env = UnityPy.load(str(source))
    obj_map = {obj.path_id: obj for obj in env.objects}
    duplicate_map = collections.defaultdict(list)
    thumbnails = []
    for i, row in enumerate(textures):
        texture = obj_map[row["path_id"]].read()
        payload = texture.get_image_data()
        assert len(payload) == row.get("stream", {}).get("size", 0) + row.get("inline_payload_bytes", 0)
        key = (row.get("m_Width"), row.get("m_Height"), row["format_name"], row.get("m_MipCount"), hashlib.sha256(payload).hexdigest())
        duplicate_map[key].append(row)
        if i < 32:
            try:
                image = texture.image.convert("RGBA")
                alpha = image.getchannel("A")
                histogram = alpha.histogram()
                bbox = alpha.getbbox()
                row["alpha_nonzero_percent"] = round((1 - histogram[0] / (image.width * image.height)) * 100, 2)
                row["alpha_opaque_percent"] = round(histogram[255] / (image.width * image.height) * 100, 2)
                row["alpha_bbox"] = list(bbox) if bbox else None
                row["bbox_area_percent"] = round((bbox[2]-bbox[0])*(bbox[3]-bbox[1])/(image.width*image.height)*100,2) if bbox else 0
                image.thumbnail((216, 152))
                thumbnails.append((row, image.copy()))
            except Exception as error:
                result["texture_decode_errors"].append({"name": row["name"], "error": str(error)})
    for key, duplicate_rows in duplicate_map.items():
        if len(duplicate_rows) > 1:
            result["duplicate_texture_groups"].append({"names": [row["name"] for row in duplicate_rows], "path_ids": [str(row["path_id"]) for row in duplicate_rows], "count": len(duplicate_rows), "payload_bytes_each": duplicate_rows[0].get("stream", {}).get("size", 0), "redundant_payload_bytes": sum(row.get("stream", {}).get("size", 0) for row in duplicate_rows[1:])})
    if thumbnails:
        width, cell_height = 960, 222
        sheet = Image.new("RGB", (width, math.ceil(len(thumbnails) / 4) * cell_height), "#f1f3f7")
        draw = ImageDraw.Draw(sheet)
        try:
            font = ImageFont.truetype("C:/Windows/Fonts/msyh.ttc", 12)
        except OSError:
            font = ImageFont.load_default()
        for i, (row, image) in enumerate(thumbnails):
            left, top = (i % 4) * 240, (i // 4) * cell_height
            for x in range(left+8, left+232, 12):
                for y in range(top+6, top+164, 12):
                    draw.rectangle((x,y,min(x+11,left+231),min(y+11,top+163)), fill="#ccd3df" if (x//12+y//12)%2 else "#e2e7ef")
            sheet.paste(image, (left+120-image.width//2, top+82-image.height//2), image)
            draw.text((left+8,top+171), row["name"][:31], fill="#26354b", font=font)
            draw.text((left+8,top+190), f'{row["m_Width"]}x{row["m_Height"]} {row["format_name"]} {row["logical_bytes"]/1048576:.2f} MiB', fill="#53657e", font=font)
        sheet.save(output_dir / "halloween-textures-top32.jpg", quality=88)
    result["texture_scenarios"] = {
        "all_texture_payload_bytes": sum(row.get("stream", {}).get("size", 0) for row in textures),
        "large_2048_count": sum(max(row.get("m_Width",0), row.get("m_Height",0)) >= 2048 for row in textures),
        "large_2048_payload_bytes": sum(row.get("stream", {}).get("size", 0) for row in textures if max(row.get("m_Width",0), row.get("m_Height",0)) >= 2048),
        "top10_payload_bytes": sum(row.get("stream", {}).get("size",0) for row in textures[:10])
    }
    result["audio_duration_seconds"] = sum(row.get("m_Length",0) for row in audio)
    # Store all integer path IDs as strings for lossless use in JavaScript viewers.
    for row in objects:
        row["path_id"] = str(row["path_id"])
        if row.get("texture_path_id") is not None:
            row["texture_path_id"] = str(row["texture_path_id"])
    result["top_textures"] = textures[:40]
    output = output_dir / "halloweenmapexplore_packbase.summary.json"
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    columns = ["type", "name", "path_id", "logical_bytes", "serialized_bytes", "stream_bytes", "percent_uncompressed", "width", "height", "format", "mips", "duration_seconds", "channels", "frequency", "paths"]
    with (output_dir / "halloweenmapexplore_packbase.resources.csv").open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=columns)
        writer.writeheader()
        for row in sorted(objects, key=lambda item: item["logical_bytes"], reverse=True):
            entry = {"type":row["type"],"name":row.get("name",""),"path_id":row["path_id"],"logical_bytes":row["logical_bytes"],"serialized_bytes":row["serialized_bytes"],"stream_bytes":row.get("stream",{}).get("size",0),"percent_uncompressed":round(row["logical_bytes"]/logical_total*100,6),"width":row.get("m_Width",""),"height":row.get("m_Height",""),"format":row.get("format_name",""),"mips":row.get("m_MipCount",""),"duration_seconds":row.get("m_Length",""),"channels":row.get("m_Channels",""),"frequency":row.get("m_Frequency",""),"paths":" | ".join(row["paths"])}
            for key, value in entry.items():
                if isinstance(value, str) and (value.lstrip().startswith(("=", "+", "-", "@")) or value.startswith(("\t", "\r", "\n"))):
                    entry[key] = "'" + value
            writer.writerow(entry)
    print(json.dumps({"output":str(output), "stream_audit":audits,"duplicate_texture_groups":result["duplicate_texture_groups"],"texture_scenarios":result["texture_scenarios"],"texture_decode_errors":result["texture_decode_errors"],"duration_seconds":result["audio_duration_seconds"]}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main(sys.argv[1])
