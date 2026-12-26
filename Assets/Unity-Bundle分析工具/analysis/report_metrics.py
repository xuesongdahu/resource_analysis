import collections
import json
from pathlib import Path

base = Path(__file__).parent
raw = json.loads((base / 'halloweenmapexplore_packbase.raw.json').read_text(encoding='utf-8'))
s = json.loads((base / 'halloweenmapexplore_packbase.summary.json').read_text(encoding='utf-8'))
objects = raw['objects']
textures = [x for x in objects if x['type']=='Texture2D']
audios = s['audio']
paths = collections.defaultdict(list)
for item in raw['containers']:
    if item['file_id']==0: paths[item['path_id']].append(item['path'])
formats = {str(x['path_id']): x['format_name'] for x in s['top_textures']}
pcm = [x for x in audios if x['format_name']=='PCM']
long_pcm = [x for x in pcm if x['m_Length'] >= 1]
short_pcm = [x for x in pcm if x['m_Length'] < 1]
bg = [x for x in textures if x['m_Width']==1010 and x['m_Height']==1714]
folder_stats = collections.defaultdict(lambda: {'count':0,'bytes':0})
for x in textures:
    p = paths[x['path_id']]
    if any('/spine/' in p1 for p1 in p): group='Spine贴图'
    elif any('/sprites/oversize/' in p1 for p1 in p): group='oversize大图'
    elif x['name'].startswith('sactx-'): group='图集生成贴图'
    else: group='其他贴图'
    folder_stats[group]['count']+=1
    folder_stats[group]['bytes']+=x['logical_bytes']
output = {
    'disk_mib': raw['header']['disk_bytes']/1048576,
    'uncompressed_mib': raw['layout']['uncompressed_bytes']/1048576,
    'compression_ratio_percent': raw['header']['disk_bytes']/raw['layout']['uncompressed_bytes']*100,
    'rows': [{'type':r['type'],'count':r['count'],'mib':r['logical_bytes']/1048576,'percent':r['percent_uncompressed']} for r in s['types'][:14]],
    'other_bytes': raw['layout']['uncompressed_bytes'] - sum(s['types'][i]['logical_bytes'] for i in range(4)) - s['overhead_bytes'],
    'overhead_mib': s['overhead_bytes']/1048576,
    'duplicate_groups':len(s['duplicate_texture_groups']),
    'duplicate_redundant_texture_bytes':sum(x['redundant_payload_bytes'] for x in s['duplicate_texture_groups']),
    'bg_count':len(bg),'bg_total_bytes':sum(x['stream']['size'] for x in bg),
    'bg_names':[x['name'] for x in bg],
    'rgba32':[{k:x.get(k) for k in ['name','m_Width','m_Height','m_MipCount','logical_bytes']} for x in textures if x['m_TextureFormat']==4],
    'pcm':{'count':len(pcm),'seconds':sum(x['m_Length'] for x in pcm),'payload_bytes':sum(x['stream']['size'] for x in pcm)},
    'long_pcm':{'count':len(long_pcm),'seconds':sum(x['m_Length'] for x in long_pcm),'payload_bytes':sum(x['stream']['size'] for x in long_pcm)},
    'short_pcm':{'count':len(short_pcm),'seconds':sum(x['m_Length'] for x in short_pcm),'payload_bytes':sum(x['stream']['size'] for x in short_pcm)},
    'top_audio_5':[{'name':x['name'],'mib':x['logical_bytes']/1048576,'seconds':x['m_Length']} for x in audios[:5]],
    'spine_text_top':[{'name':x['name'],'mib':x['logical_bytes']/1048576,'path':x.get('paths')} for x in s['text_assets'][:10]],
    'texture_folders':folder_stats,
    'large_texture_alpha':[{'name':x['name'],'nonzero_percent':x.get('alpha_nonzero_percent'),'bbox_percent':x.get('bbox_area_percent')} for x in s['top_textures'][:14]],
    'particle_bytes':s['types'][2]['logical_bytes']+raw['by_type']['ParticleSystemRenderer']['logical_bytes'],
    'sprite_atlases':[{k:x.get(k) for k in ['name','packed_sprite_count','logical_bytes']} for x in objects if x['type']=='SpriteAtlas']
}
# Model is an encoded-payload budget, not a claim about Unity output or the final LZMA bundle.
seconds = output['long_pcm']['seconds']
output['audio_budget_model'] = {str(kbps):{'bytes':seconds*kbps*1000/8,'saved_bytes':output['long_pcm']['payload_bytes']-seconds*kbps*1000/8} for kbps in [96,128]}
output['bgm_budget_model'] = {str(kbps):{'bytes':audios[0]['m_Length']*kbps*1000/8,'saved_bytes':audios[0]['stream']['size']-audios[0]['m_Length']*kbps*1000/8} for kbps in [96,128]}
(base / 'halloweenmapexplore_packbase.metrics.json').write_text(json.dumps(output,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(output,ensure_ascii=False,indent=2))
