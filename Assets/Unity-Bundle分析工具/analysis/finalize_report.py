"""Validate inspection accounting and emit a readable report and duplicate inventory."""
import collections
import csv
import json
from pathlib import Path

BASE = Path(__file__).parent
MIB = 1048576
s = json.loads((BASE / 'halloweenmapexplore_packbase.summary.json').read_text(encoding='utf-8'))
r = json.loads((BASE / 'halloweenmapexplore_packbase.raw.json').read_text(encoding='utf-8'))
m = json.loads((BASE / 'halloweenmapexplore_packbase.metrics.json').read_text(encoding='utf-8'))
assert not s['errors'] and not s['texture_decode_errors']
assert len(r['objects']) == s['object_count'] == 23865
assert sum(x['logical_bytes'] for x in s['types']) + s['overhead_bytes'] == s['layout']['uncompressed_bytes']
assert sum(x['size'] for x in s['layout']['directories']) == s['layout']['uncompressed_bytes']
assert all(x['overlap_bytes'] == 0 for x in s['stream_audit'])
assert r['header']['disk_bytes'] == s['header']['disk_bytes'] == Path(s['source']).stat().st_size
assert sum(x['redundant_payload_bytes'] for x in s['duplicate_texture_groups']) == m['duplicate_redundant_texture_bytes']
paths = collections.defaultdict(list)
for entry in r['containers']:
    if entry['file_id'] == 0:
        paths[str(entry['path_id'])].append(entry['path'])

def safe(value):
    value = str(value)
    return "'" + value if value.lstrip().startswith(('=', '+', '-', '@')) else value

with (BASE / 'halloweenmapexplore_packbase.duplicates.csv').open('w', encoding='utf-8-sig', newline='') as handle:
    writer = csv.writer(handle)
    writer.writerow(['group', 'group_count', 'payload_bytes_each', 'redundant_payload_bytes_group', 'name', 'path_id', 'asset_paths'])
    for index, group in enumerate(s['duplicate_texture_groups'], 1):
        for name, path_id in zip(group['names'], group['path_ids']):
            writer.writerow([index, group['count'], group['payload_bytes_each'], group['redundant_payload_bytes'], safe(name), safe(path_id), ' | '.join(paths[path_id])])

categories = [dict(label=label, **next(t for t in s['types'] if t['type'] == kind)) for label, kind in [('纹理 Texture2D','Texture2D'), ('音频 AudioClip','AudioClip'), ('粒子配置 ParticleSystem','ParticleSystem'), ('文本/骨骼 TextAsset','TextAsset')]]
other = s['layout']['uncompressed_bytes'] - sum(t['logical_bytes'] for t in categories) - s['overhead_bytes']
category_lines = [f"- {x['label']}：{x['count']:,} 个，{x['logical_bytes']/MIB:.2f} MiB，占 {x['percent_uncompressed']:.2f}%。" for x in categories]
category_lines += [f'- 其他对象：{other/MIB:.2f} MiB，占 {other/s["layout"]["uncompressed_bytes"]*100:.2f}%。', f'- 序列化结构、类型树与对齐等开销：{s["overhead_bytes"]/MIB:.2f} MiB，占 {s["overhead_bytes"]/s["layout"]["uncompressed_bytes"]*100:.2f}%。']
folder_lines = [f"- {name}：{x['count']} 张，{x['bytes']/MIB:.2f} MiB。" for name, x in m['texture_folders'].items()]
top_audio = [f"- `{x['name']}`：{x['mib']:.2f} MiB，{x['seconds']:.2f} 秒。" for x in m['top_audio_5']]
top_textures = [f"- `{x['name']}`：{x['m_Width']}×{x['m_Height']}，{x['logical_bytes']/MIB:.2f} MiB。" for x in s['top_textures'][:4]]
large_backgrounds = [x for x in r['objects'] if x['type']=='Texture2D' and x.get('m_Width')==1010 and x.get('m_Height')==1714]
new_bg_bytes = sum(((x['m_Width']+7)//8)*((x['m_Height']+7)//8)*16 for x in large_backgrounds)
bg_saving = (m['bg_total_bytes'] - new_bg_bytes)/MIB
bg_half_bytes = sum((((x['m_Width']//2)+5)//6)*(((x['m_Height']//2+5)//6))*16 for x in large_backgrounds)
report = f'''# halloweenmapexplore_packbase 资源体积分析

## 结论

主要体积来自纹理和音频：两者合计占解压后体积的 79.89%。最明确的设置问题是大量音频采用 PCM；其次是 66 组编码内容完全相同的纹理、7 张大尺寸 UI 背景，以及需要复核打包密度的 Spine 图集。粒子配置数量也值得检查，但应排在音频与纹理之后。

## 文件与分析范围

- 文件：`{s['source']}`。
- 分析时间（本机时间）：{s['generated_at']}。
- Unity：{s['header']['revision']}；目标平台：{s['build_target']}；格式：UnityFS。
- 实际文件：{s['header']['disk_bytes']:,} 字节 = {s['header']['disk_bytes']/MIB:.2f} MiB（十进制约 {s['header']['disk_bytes']/1000000:.2f} MB）。
- 解压后的 Bundle 数据：{s['layout']['uncompressed_bytes']:,} 字节 = {s['layout']['uncompressed_bytes']/MIB:.2f} MiB。
- 主数据块使用 LZMA，压缩后约为解压数据的 {m['compression_ratio_percent']:.2f}%；块信息使用 LZ4HC，二者不是同一层。
- 已检查 {s['object_count']:,} 个序列化对象和 {s['container_count']:,} 条资源目录记录。
- 仅分析本文件内的资源；未计入其声明依赖的其他 Bundle，未修改原始文件。

### 统计口径

以下占比分母统一是 **75.15 MiB 解压后数据**。每个对象按序列化字节加其引用的流式数据字节计量；纹理及音频数据区已检查边界、重叠和对齐。两类流数据没有重叠，因此未重复计数。

主数据是一个共享的 LZMA 压缩块，无法从现有块结构精确分摊每个资源在 32.90 MiB 下载文件中占多少。解压体积不等于运行时内存；下面的优化预算也不等于下载节省量，不能按当前整体压缩率简单换算。

## 一、资源类型占比

{chr(10).join(category_lines)}

说明：ParticleSystem 仅计粒子系统配置本身；对应渲染器另有 0.30 MiB，纹理仍计在 Texture2D，材质仍计在 Material。Sprite 元数据也不再重复计算其引用的 Texture2D 数据。

## 二、音频：优先级最高的导入设置问题

### 已确认的事实

- 共 61 段音频，其中 54 段是 PCM，7 段是 Vorbis。
- PCM 有效负载合计 {m['pcm']['payload_bytes']/MIB:.2f} MiB，时长合计 {m['pcm']['seconds']:.2f} 秒。
- 60 段为双声道、32 kHz；其余 1 段为单声道、44.1 kHz。
- 全部 61 段的 Load Type 为 Decompress On Load。该项主要影响运行时加载和内存，实际包内编码仍须看 Compression Format。

最大的几段：

{chr(10).join(top_audio)}

`Sound_HalloweenBGM` 的资源路径以 `.mp3` 结尾，但 Bundle 中实际编码是 PCM，32 kHz、16 bit、双声道，平均约 1024 kbps。文件扩展名不能证明导入后仍保留 MP3 压缩。这是该文件较大的直接原因。

### 建议

1. 在 Unity 的 AudioImporter 中检查 Android 平台覆盖设置。背景音乐优先试听 Vorbis，长背景音乐可结合 Streaming；较长音效可测试 Vorbis 与 Compressed In Memory。
2. 极短、频繁或对延迟敏感的音效不宜一律改成 Streaming；PCM、ADPCM、Vorbis 需按延迟、CPU 和听感取舍，ADPCM 也不是体积最小的方案。
3. 对没有立体声信息需求的音效试听 Force To Mono。不要只因“目前为双声道”就批量转成单声道。
4. 32 kHz 已是相对克制的采样率，优先调整编码格式，而不是先大幅降采样。

### 有明确口径的预算

- 单独对 64.58 秒 BGM，按平均 96–128 kbps 编码预算，音频负载约 0.74–0.99 MiB，相比当前约 7.88 MiB 可减少 **6.90–7.14 MiB 的解压后负载**。
- 41 段时长至少 1 秒的 PCM，合计 156.96 秒、19.17 MiB。按同样码率预算，负载约 1.80–2.40 MiB，可减少 **16.77–17.37 MiB 的解压后负载**。
- 第二项已包含第一项，二者不能相加。1 秒只是预算分组阈值，不是对所有音效强制使用同一设置的依据。
- 预算公式是“时长 × 平均码率 ÷ 8”，不包含编码头与对齐，也不是 Unity Vorbis Quality 滑块的精确映射；最终以 Unity 重新导入、打包、试听后的实际数据为准。

## 三、纹理：最大类别，但多数已启用 GPU 压缩

### 已确认的事实

- 695 张纹理共 39.75 MiB，其中 692 张已是 ASTC 6×6，仅 3 张为 RGBA32。
- 所有纹理均关闭 Read/Write；693 张只有 1 层 Mip，只有 2 张存在额外 Mip 链。因此，批量关闭 Read/Write 或 Mipmap 不是本包主要减包方向。
- ASTC 枚举名在解析器里显示为 `ASTC_RGB_6x6`，不能由这个名字推断贴图没有透明通道；已解码的大图实际包含透明像素。
- 调整源 PNG/JPEG 文件的无损压缩级别，通常不会改变同尺寸、同导入设置下 ASTC 的固定块负载大小。

按能从 Bundle 目录直接定位到的资源路径分类：

{chr(10).join(folder_lines)}

“其他贴图”包含世界地图、普通 UI、特效等；没有直接目录路径的资源也可能归入此类，这不是完整的业务分类。

最大的几张：

{chr(10).join(top_textures)}

### 3.1 编码内容完全相同的重复纹理

- 找到 **66 组**同尺寸、同格式、同 Mip 数且编码字节完全相同的纹理；多余副本的纹理负载合计 **{m['duplicate_redundant_texture_bytes']/MIB:.2f} MiB**。
- 其中 `mapexplore_task_bg3`（oversize 目录）与 `kldk_art_book_panel` 完全相同；`dreamRoad_start_bg` 与 `streak_window_bg` 完全相同。两组均为 1010×1714，每组多一份约 0.74 MiB。
- 完整重复组与可定位的源资源路径见 `halloweenmapexplore_packbase.duplicates.csv`。组节省量在组内每行重复展示，统计时必须按 group 去重。
- 建议统一引用同一个源纹理或 Sprite，修正 Prefab、材质、动画及动态加载路径后再删重复资源；必要时使用公共依赖 Bundle。
- 比对证明的是纹理有效负载一致，不代表 Sprite 的边框、Pivot、采样设置、色彩空间或业务语义可直接互换；替换前需要核对。
- 这 2.67 MiB 是多余解压负载，并不保证下载文件减少同样大小。LZMA 可能已压缩掉一部分重复内容。跨 Bundle 的重复情况还需要其他 Bundle 才能判断。

### 3.2 七张 1010×1714 大背景图

- 七张纹理负载合计 **{m['bg_total_bytes']/MIB:.2f} MiB**，单张约 0.74 MiB。
- 包括 `streak_window_bg`、`mapexplore_task_bg3`、`mapexploremash_img`、`dreamRoad_start_bg`、`streak_mainwindow_bg`、`ui_secondary_progress_bg`、`kldk_art_book_panel`。
- 对平色/渐变加边框的面板，优先评估九宫格（9-slice）、小纹理平铺或底色与装饰分离，避免整块面板保存为全屏大图。包含完整插画的背景不能简单套用同样方法。
- 对非关键背景测试 ASTC 8×8。这七张若全部从 6×6 改为 8×8，按实际块向上取整计算，理论减少约 **{bg_saving:.2f} MiB** 纹理负载，需美术验收。
- 若分辨率可接受，宽高各减半的固定块预算可减少约 **{(m['bg_total_bytes']-bg_half_bytes)/MIB:.2f} MiB**；实际 Unity 输出尺寸及边缘细节须重新检查。
- ASTC 改格式、降低分辨率、九宫格重构和重复资源去重互有重叠，不能直接叠加预算。

### 3.3 Spine 图集与普通 SpriteAtlas

- Spine 目录有 28 张纹理，共约 12.10 MiB。Spine 是二维骨骼动画工具，这些图集保存动画部件。
- `mapexplore_10` 为 2048×2048，非全透明像素约 58.45%；`mapexplore_11` 非全透明像素约 43.25%。它们的非透明包围框又接近整张图，因此仅裁掉四周透明边缘收益有限。
- 应在源工程中检查单部件透明边距、图集打包密度、是否包含未使用附件、可否分组重排，以及最终显示尺寸是否需要当前分辨率。透明像素比例不等于可直接回收的图集面积。
- `mapexplore_bomb_1` 至 `_5` 的预览包含相似部件，建议核对能否复用纹理页；它们并未被确认为字节级重复，不能直接作为重复资源删除。
- 普通 SpriteAtlas 的生成贴图有两张，合计约 1.34 MiB。`Sprites` 图集仅打包 4 个 Sprite，却输出 1024×1024；非全透明像素约 34.87%。建议复核 Atlas 的打包尺寸、Padding、旋转和分组。
- 图集合并不保证减包：需同时比较最终像素面积、加载粒度、跨 Bundle 依赖和是否出现源纹理与图集同时保留的情况。

### 3.4 三张 RGBA32：可修，但收益相对较小

- `mapexplore_7`：256×256，约 0.25 MiB。
- `bao`：468×104、9 层 Mip，约 0.25 MiB。
- `Default-ParticleSystem`：64×64、7 层 Mip，约 0.02 MiB。
- 三张总计约 0.52 MiB，检查能否使用 ASTC；不依赖缩小采样的 UI 可关闭多余 Mip。即使全部优化，收益也小于音频问题。
- 大图预览中的 `masktemplate` 看起来接近纯白，建议检查能否用小白图或程序色块替代；这里只是视觉线索，尚未做完整像素一致性验证，而且这种低信息量图在 LZMA 中可能压缩得很好。

## 四、粒子与文本：第二阶段再做

### 粒子

- 1,051 个 ParticleSystem 配置约 7.44 MiB，另有 1,051 个渲染器约 0.30 MiB，合计 7.74 MiB。此处没有把它们引用的纹理再次计入。
- 建议按 Prefab 追踪粒子来源，排查重复复制、废弃层级、无用子发射器、未使用模块与曲线；只有运行时可复用的效果才考虑共享实例或参数化。
- ParticleSystem 数量不等于同时运行数量，不能仅据此认定实际帧率问题；序列化配置通常又比 ASTC 和音频更容易压缩，7.74 MiB 不等于下载贡献。

### 文本与骨骼动画数据

- 58 个 TextAsset 合计 2.65 MiB，主要大项位于 Spine 目录，例如 `mapexplore_10.skel` 约 0.55 MiB，`mapexplore_11` JSON 约 0.35 MiB。
- 检查未使用动画、附件、冗余关键帧和导出精度；必要时对 JSON 与兼容版本的 Spine 二进制格式实测。LZMA 已压缩文本，JSON 转二进制不能按源文件缩小比例预测下载收益。

## 五、建议的执行顺序与验收方式

1. **先修音频。** 对 BGM 和较长 PCM 试听 Vorbis；检查 Android 覆盖、必要的单声道转换、Load Type。每次构建记录编码格式、负载大小、播放延迟和内存。
2. **再处理重复纹理。** 从两组大背景开始，统一资源引用并回归 Prefab、Sprite、动画与动态加载路径。避免只把资源移动到公共 Bundle，却新增不必要的首次下载依赖。
3. **优化大 UI 背景与图集。** 优先九宫格和低风险背景的 ASTC 8×8；Spine 图集在源导出流程重排并检查动画及材质兼容性。
4. **最后做粒子、文本及小项。** 清理确认无用的资源后再比较实际收益。
5. **如果目标是减小活动首次下载，另行评估拆包。** 可按地图阶段、后续剧情/插画、音频等加载时机拆分，但要由真实依赖和业务加载记录确定。拆包改变下载时机，不自动减少总下载量，重复依赖甚至可能增大总体积。
6. **保持相同平台与压缩方式做前后对比。** 当前主数据已经是 LZMA；切换 LZ4 通常偏向加载与随机访问性能，不应作为减小下载文件的默认方案。

当前 Bundle 声明了 {len(s['dependencies'][0])} 个依赖 Bundle：{', '.join('`'+x+'`' for x in s['dependencies'][0])}。它们未包含在 32.90 MiB 中，活动完整首次下载应结合 Manifest、缓存命中及其他 Bundle 单独核算。

## 验证边界

本报告进行了静态解析、资源大小核算、纹理有效负载比对和最大纹理的解码预览。资源解析错误为 0；没有运行游戏，没有验证资源是否实际使用，没有改变 Unity 导入设置或重新打包。真实下载节省量、画质、听感、CPU、加载时间和运行时内存必须在源工程与目标设备上验收。

## 交付文件

- `halloweenmapexplore_packbase.resources.csv`：全部资源，按体积降序，含类型、名称、路径、尺寸、格式、时长等。
- `halloweenmapexplore_packbase.duplicates.csv`：66 组完全相同纹理的组号、对象 ID、名称、路径。
- `halloweenmapexplore_packbase.summary.json`：解析汇总、依赖、流数据核验及大资源明细。
- `halloweenmapexplore_packbase.metrics.json`：统计值与编码预算。
- `halloween-textures-top32.jpg`：最大的 32 张纹理预览。
'''
output = BASE / 'halloweenmapexplore_packbase.report.md'
output.write_text(report, encoding='utf-8')
print(json.dumps({'report':str(output),'verified_object_count':len(r['objects']), 'type_percent_sum':sum(x['percent_uncompressed'] for x in s['types']) + s['overhead_bytes']/s['layout']['uncompressed_bytes']*100,'duplicate_groups':len(s['duplicate_texture_groups']), 'duplicate_extra_copies':sum(x['count']-1 for x in s['duplicate_texture_groups']), 'background_astc8_saving_mib':bg_saving,'background_half_resolution_saving_mib':(m['bg_total_bytes']-bg_half_bytes)/MIB}, ensure_ascii=False, indent=2))
