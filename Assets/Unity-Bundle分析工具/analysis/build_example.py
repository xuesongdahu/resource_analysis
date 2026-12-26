"""Build the bundled, offline-readable example from the inspected real Bundle."""
import collections
import json
from pathlib import Path

base = Path(__file__).parent
raw = json.loads((base / 'halloweenmapexplore_packbase.raw.json').read_text(encoding='utf-8'))
s = json.loads((base / 'halloweenmapexplore_packbase.summary.json').read_text(encoding='utf-8'))
paths = collections.defaultdict(list)
for entry in raw['containers']:
    if entry['file_id'] == 0:
        paths[str(entry['path_id'])].append(entry['path'])
from UnityPy.enums import TextureFormat, AudioCompressionFormat
rows = []
for obj in raw['objects']:
    row = {'id':str(obj['path_id']), 'type':obj['type'], 'name':obj.get('name',''), 'bytes':obj['logical_bytes'], 'serializedBytes':obj['serialized_bytes'], 'streamBytes':obj.get('stream',{}).get('size',0), 'paths':paths[str(obj['path_id'])]}
    for target, source in {'width':'m_Width','height':'m_Height','mips':'m_MipCount','readable':'m_IsReadable','duration':'m_Length','channels':'m_Channels','frequency':'m_Frequency','loadType':'m_LoadType'}.items():
        if source in obj: row[target] = obj[source]
    if obj['type'] == 'Texture2D': row['format'] = TextureFormat(obj['m_TextureFormat']).name
    if obj['type'] == 'AudioClip': row['format'] = AudioCompressionFormat(obj['m_CompressionFormat']).name
    rows.append(row)
report = {'schemaVersion':1,'name':Path(s['source']).name,'source':s['source'],'generatedAt':s['generated_at'],'unityVersion':s['header']['revision'],'platform':s.get('build_target','未知'),'diskBytes':s['header']['disk_bytes'],'uncompressedBytes':s['layout']['uncompressed_bytes'],'overheadBytes':s['overhead_bytes'],'compression':' + '.join(sorted(set(b['compression'] for b in s['layout']['blocks']))),'objectCount':len(rows),'containerCount':s['container_count'],'types':[{'type':t['type'],'count':t['count'],'bytes':t['logical_bytes'],'serializedBytes':t['serialized_bytes'],'streamBytes':t['stream_bytes']} for t in s['types']],'resources':rows,'duplicates':[{'group':i,'ids':g['path_ids'],'names':g['names'],'count':g['count'],'bytesEach':g['payload_bytes_each'],'redundantBytes':g['redundant_payload_bytes']} for i,g in enumerate(s['duplicate_texture_groups'],1)],'dependencies':s['dependencies'][0],'warnings':[]}
output = base.parent / 'bundle-example.js'
output.write_text('// Real inspection data for the supplied Bundle; works with file://.\nwindow.BUNDLE_EXAMPLE=' + json.dumps(report,ensure_ascii=False,separators=(',',':')) + ';\n',encoding='utf-8')
print(f'Example written: {output}; {len(rows)} objects, {len(report["duplicates"])} duplicate groups')
