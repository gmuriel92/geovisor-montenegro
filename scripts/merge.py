#!/usr/bin/env python3
"""Une los frag_*.json en config.json. Uso: python3 -I merge.py <dir_sitio>"""
import json, os, sys, glob
SITE = sys.argv[1]
ORDER = ['Cartografia_basica', 'INSTITUCIONAL', 'Montenegro_01092026', 'ECONOMICA', 'FUNCIONAL', 'AMBIENTAL',
         'SOCIO_CULTURAL', 'SINTESIS', 'FORMULACION']
old = {}
cp = os.path.join(SITE, 'config.json')
if os.path.exists(cp):
    old = json.load(open(cp))
frags = {}
for f in glob.glob(os.path.join(SITE, 'frag_*.json')):
    d = json.load(open(f))
    frags[d['key']] = d
keys = [k for k in ORDER if k in frags] + sorted(k for k in frags if k not in ORDER)
bounds = [1e9, 1e9, -1e9, -1e9]
groups, predial = [], []
for k in keys:
    g = frags[k]
    predial += g.pop('predial', [])
    b = g.pop('bounds')
    if b[0] < 1e8 and g['key'] in ('Montenegro_01092026', 'INSTITUCIONAL'):
        bounds = [min(bounds[0], b[0]), min(bounds[1], b[1]), max(bounds[2], b[2]), max(bounds[3], b[3])]
    groups.append(g)
if bounds[0] > 1e8:
    bounds = [-75.86, 4.5, -75.7, 4.62]
LBL = {
 'av_zonahomogeneafisicarural': 'Zonas homogéneas físicas rurales', 'av_zonahomogeneafisicaurbana': 'Zonas homogéneas físicas urbanas',
 'av_zonahomogeneageoeconomicarural': 'Zonas homogéneas geoeconómicas rurales', 'av_zonahomogeneageoeconomicaurbana': 'Zonas homogéneas geoeconómicas urbanas',
 'cc_barrio': 'Barrios', 'cc_centropoblado': 'Centro poblado', 'cc_manzana': 'Manzanas', 'cc_perimetrourbano': 'Perímetro urbano',
 'cc_sectorrural': 'Sector rural', 'cc_sectorurbano': 'Sector urbano', 'cc_vereda': 'Veredas',
 'cr_construccion_rur': 'Construcciones rurales', 'cr_construccion_urb': 'Construcciones urbanas',
 'cr_terreno_rur': 'Terrenos rurales', 'cr_terreno_urb': 'Terrenos urbanos',
 'cr_unidadconstruccion_rur': 'Unidades de construcción rurales', 'cr_unidadconstruccion_urb': 'Unidades de construcción urbanas',
}
GLBL = {'NormadelSuelo': 'Norma del suelo', 'DivisionAdministrativa': 'División administrativa', 'SistemasEstructurantes': 'Sistemas estructurantes',
 'AmenazayRiesgo': 'Amenaza y riesgo', 'ConservacionProteccionAmbiental': 'Conservación y protección ambiental',
 'PatrimonioCulturalPaisajistico': 'Patrimonio cultural y paisajístico', 'ManejoSostenibleSuelo': 'Manejo sostenible del suelo', 'MOT': 'MOT'}
def relabel(g):
    for l in g['layers']:
        if l['name'] in LBL: l['label'] = LBL[l['name']]
    for sg in g['groups']:
        sg['label'] = GLBL.get(sg['label'], sg['label'])
        relabel(sg)
for g in groups: relabel(g)
for p in predial:
    p['label'] = LBL.get(p['id'].split('__', 1)[1], p['label'])
DEFAULT_ON = {'montenegro_01092026__cc_vereda': 0.15, 'montenegro_01092026__cc_perimetrourbano': 0.15}
def setdef(g):
    for l in g['layers']:
        if l['id'] in DEFAULT_ON: l['opacity'] = DEFAULT_ON[l['id']]
    for sg in g['groups']: setdef(sg)
for g in groups: setdef(g)
cfg = {'title': old.get('title', 'Geovisor POT Montenegro'), 'bounds': bounds, 'defaultOn': list(DEFAULT_ON), 'predial': predial, 'groups': groups}
json.dump(cfg, open(cp, 'w'), ensure_ascii=False, indent=1)
n = 0
def count(g):
    return len(g['layers']) + sum(count(s) for s in g['groups'])
used = set()
def urls(g):
    for l in g['layers']: used.add(os.path.basename(l['url']))
    for sg in g['groups']: urls(sg)
for g in groups: urls(g)
for p in predial: used.add(os.path.basename(p['index']))
stale = [f for f in os.listdir(os.path.join(SITE, 'data')) if f not in used]
for f in stale: os.remove(os.path.join(SITE, 'data', f))
print('borrados', len(stale))
print('grupos', len(groups), 'capas', sum(count(g) for g in groups), 'bounds', bounds)
