#!/usr/bin/env python3
"""Convierte GDB -> PMTiles por capa (EPSG:4326) + config.json para el geovisor.

Uso: python3 -I build.py <dir_gdbs> <dir_inventarios> <dir_salida_sitio> <dir_tmp>
"""
import json, os, re, subprocess, sys, glob, math
from collections import Counter

GDB_PATH, INV_DIR, SITE, TMP = sys.argv[1:5]
DATA = os.path.join(SITE, 'data')
os.makedirs(DATA, exist_ok=True)
os.makedirs(TMP, exist_ok=True)

GROUP_LABEL = {'INSTITUCIONAL': 'Institucional', 'ECONOMICA': 'Económica', 'FUNCIONAL': 'Funcional',
               'AMBIENTAL': 'Ambiental', 'SOCIO_CULTURAL': 'Socio-cultural', 'SINTESIS': 'Síntesis',
               'Cartografia_basica': 'Cartografía básica', 'FORMULACION': 'Formulación',
               'Montenegro_01092026': 'Catastro (01-09-2026)'}
# capa -> campos buscables por numero predial
PREDIAL = {'cr_terreno_urb': ['npn'], 'cr_terreno_rur': ['npn']}
SKIP_LAYER = re.compile(r'(_Anot$|Anno$|^T_\d+_|^layer_styles$)')
NO_STYLE = {'SYMBOL', 'RuleID', 'Override', 'ISVISIBLE', 'ELEMENTO_VISIBLE', 'CODIGO_NOMBRE', 'PROYECTO'}

HIDE = re.compile(r'^(OBJECTID(_\d+)?|SHAPE_?Leng(th)?|SHAPE_?Area|Shape_Leng|GlobalID|GLOBALID|global|created_user|created_date|'
                  r'last_edited_user|last_edited_date|FID_.*|target_fid|ORIG_FID|InPoly_FID|SmoPgnFlag|SHAPE_1|IsRetired|RuleID|Override|RULEID|t_id|t_ili_tid|espacio_de_nombres)$', re.I)
STYLE_CANDIDATES = ['nivel', 'NIVEL', 'GRAD_AME_', 'AMEN_MM', 'ame_inu', 'CATEGORIA', 'categoria', 'CONFLICTO', 'clasificacion',
                    'categoria_rural', 'CAT_ORD', 'ZO_US_MA', 'tratamiento', 'usos', 'Tipo_area', 'TIPO', 'tipo', 'tipoeqp', 'tipoep',
                    'TipoTeji', 'Trama', 'Rango', 'Periodo', 'estado', 'tipo_servicio', 'niveltension', 'jerarquia_u', 'Tenencia',
                    'TIPO_PRE', 'Deficit', 'DESCRIPCION', 'SUBSECTOR', 'CLASE', 'PENDIENTE', 'ZONA', 'PCC', 'cobertura', 'niv_pot_max',
                    'material', 'TIPO_ZONA', 'UND', 'Vacios_urb', 'CLAS_SUE', 'clas_suelo', 'CLAS_SUEL', 'SUELO', 'TIPO_CONSTRUCCION',
                    'Layer', 'tipo_uso', 'grupo_uso', 'ESTADO', 'MODALIDAD', 'empresa', 'RUTA', 'tipositio', 'CATEG', 'nombre', 'NOMBRE', 'NOM']
MAX_CATS = 24

PALETTE = ['#1f78b4', '#33a02c', '#e31a1c', '#ff7f00', '#6a3d9a', '#b15928', '#a6cee3', '#b2df8a', '#fb9a99', '#fdbf6f',
           '#cab2d6', '#ffff99', '#8dd3c7', '#bebada', '#80b1d3', '#fccde5', '#bc80bd', '#ccebc5', '#ffed6f', '#1b9e77',
           '#d95f02', '#7570b3', '#e7298a', '#66a61e']
SINGLE = ['#3182bd', '#31a354', '#e6550d', '#756bb1', '#636363', '#d6616b', '#8c6d31', '#17becf', '#9467bd', '#bcbd22']
LEVEL_COLORS = [(r'muy\s*alt', '#7f0000'), (r'alt', '#d7301f'), (r'med', '#fdae61'), (r'muy\s*baj', '#d9ef8b'), (r'baj', '#ffffbf'),
                (r'sin|no\s', '#cccccc')]


def humanize(name, strip_tokens=0):
    t = name.split('_')
    if strip_tokens and len(t) > strip_tokens:
        t = t[strip_tokens:]
    s = ' '.join(t).strip()
    s = re.sub(r'\s+', ' ', s)
    return s[:1].upper() + s[1:]


def layer_label(lname):
    t = lname.split('_')
    # prefijos tipo amb_da_, fun_ocu_, eco_pre_, soc_pob_, ins_div_, eje1_
    if re.match(r'^eje\d$', t[0]):
        return humanize(lname, 1)
    if len(t) > 2 and t[0] in ('amb', 'fun', 'eco', 'soc', 'ins'):
        return humanize(lname, 2)
    if len(t) > 1 and t[0] in ('nor', 'da', 'se', 'ar', 'cpa', 'pcp', 'mot', 'mss', 'proy', 'cc', 'cr', 'av'):
        return humanize(lname, 1)
    return humanize(lname)


def group_label(gname):
    t = gname.split('_')
    if re.match(r'^eje\d$', gname):
        return 'Eje ' + gname[3:]
    if len(t) > 1 and t[0] in ('amb', 'fun', 'eco', 'soc', 'ins'):
        return humanize(gname, 1)
    return humanize(gname)


def norm_code(v):
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def geom_kind(gtype):
    g = (gtype or '').lower()
    if 'point' in g:
        return 'point'
    if 'line' in g:
        return 'line'
    if 'polygon' in g:
        return 'polygon'
    return None


def bbox_of(geom, bb):
    def walk(c):
        if isinstance(c[0], (int, float)):
            x, y = c[0], c[1]
            if x < bb[0]: bb[0] = x
            if y < bb[1]: bb[1] = y
            if x > bb[2]: bb[2] = x
            if y > bb[3]: bb[3] = y
        else:
            for cc in c:
                walk(cc)
    if geom and geom.get('coordinates'):
        walk(geom['coordinates'])
    return bb


def load_table(gdb, table):
    out = subprocess.run(['ogr2ogr', '-f', 'GeoJSONSeq', '/vsistdout/', gdb, table], capture_output=True, text=True, check=True).stdout
    return [json.loads(l)['properties'] for l in out.splitlines() if l.strip()]


gbounds = [1e9, 1e9, -1e9, -1e9]
color_i = 0
gname = os.path.basename(GDB_PATH.rstrip('/'))[:-4]
color_i = sum(map(ord, gname)) % 10
predial_layers = []
if True:
    gdb = GDB_PATH
    inv = json.load(open(os.path.join(INV_DIR, f'inv_{gname}.json')))
    domains = inv.get('domains', {})
    layers = {l['name']: l for l in inv['layers']}

    # join de registro catastral al terreno
    reg = {}
    if gname == 'ECONOMICA' and 'dat_eco_pre_registro1' in layers:
        dom = domains.get('dest_economica', {}).get('codedValues', {})
        for r in load_table(gdb, 'dat_eco_pre_registro1'):
            k = r.get('NUMERO_DEL_PREDIO')
            if not k:
                continue
            if k not in reg:
                de = r.get('DESTINO_ECONOMICO')
                reg[k] = {'DIRECCION': r.get('DIRECCION'), 'DESTINO_ECONOMICO': dom.get(de, de),
                          'AREA_TERRENO_R1': r.get('AREA_TERRENO'), 'AREA_CONSTRUIDA_R1': r.get('AREA_CONSTRUIDA')}

    def build_layer(lname):
        global color_i
        L = layers.get(lname)
        if not L or SKIP_LAYER.search(lname):
            return None
        gf = L.get('geometryFields') or []
        if not gf:
            return None
        kind = geom_kind(gf[0].get('type'))
        if not kind or not L.get('featureCount'):
            return None
        if not gf[0].get('coordinateSystem'):
            print('  sin CRS, omitida:', lname)
            return None
        fdom = {f['name']: f['domainName'] for f in L['fields'] if f.get('domainName')}
        fields = [f['name'] for f in L['fields'] if not HIDE.match(f['name'])]
        lid = f'{gname}__{lname}'.lower()
        raw = os.path.join(TMP, lid + '.raw.geojsonl')
        clean = os.path.join(TMP, lid + '.geojsonl')
        print('  ->', lname, L['featureCount'], kind, flush=True)
        subprocess.run(['ogr2ogr', '-f', 'GeoJSONSeq', raw, gdb, lname, '-t_srs', 'EPSG:4326', '-dim', 'XY',
                        '-lco', 'COORDINATE_PRECISION=7', '-nlt', 'PROMOTE_TO_MULTI' if kind != 'point' else 'POINT',
                        '-makevalid', '-clipdst', '-76.08', '4.25', '-75.52', '4.78'], check=True, capture_output=True)
        counts = {f: Counter() for f in fields}
        search = []
        bb = [1e9, 1e9, -1e9, -1e9]
        n = 0
        with open(raw) as fi, open(clean, 'w') as fo:
            for line in fi:
                if not line.strip():
                    continue
                feat = json.loads(line)
                p = feat.get('properties') or {}
                np = {}
                for k in fields:
                    v = p.get(k)
                    if v is None or v == '':
                        continue
                    if k in fdom and fdom[k] in domains:
                        cv = domains[fdom[k]].get('codedValues', {})
                        v = cv.get(norm_code(v), v)
                    if isinstance(v, float):
                        v = round(v, 3)
                    np[k] = v
                    if len(counts[k]) <= 60:
                        counts[k][v] += 1
                if lname == 'eco_pre_terreno' and np.get('CODIGO') in reg:
                    np.update({k: v for k, v in reg[np['CODIGO']].items() if v not in (None, '')})
                feat['properties'] = np
                fb = bbox_of(feat.get('geometry'), [1e9, 1e9, -1e9, -1e9])
                if fb[0] > 1e8:
                    continue
                for i in range(2):
                    bb[i] = min(bb[i], fb[i]); bb[i + 2] = max(bb[i + 2], fb[i + 2])
                if lname in PREDIAL:
                    search.append([np.get(c) for c in PREDIAL[lname]] + [[round(x, 6) for x in fb]])
                fo.write(json.dumps(feat, ensure_ascii=False) + '\n')
                n += 1
        os.remove(raw)
        if n == 0:
            return None
        # campo de simbologia
        style_field = None
        cands = [f for f in fields if f in fdom and f not in NO_STYLE] + [c for c in STYLE_CANDIDATES if c in fields]
        for c in cands:
            u = len(counts[c])
            if 2 <= u <= MAX_CATS and sum(counts[c].values()) >= 0.5 * n:
                style_field = c
                break
        style = {'type': 'single'}
        if style_field:
            vals = sorted(counts[style_field].keys(), key=lambda x: str(x))
            cats = []
            for i, v in enumerate(vals):
                col = None
                if style_field.lower() in ('nivel', 'grad_ame_', 'amen_mm', 'ame_inu', 'categoria', 'conflicto', 'deficit', 'rango'):
                    for rx, c in LEVEL_COLORS:
                        if re.search(rx, str(v), re.I):
                            col = c
                            break
                cats.append({'value': v, 'label': str(v), 'color': col or PALETTE[i % len(PALETTE)], 'count': counts[style_field][v]})
            style = {'type': 'categorized', 'field': style_field, 'categories': cats}
        else:
            style['color'] = SINGLE[color_i % len(SINGLE)]
            color_i += 1
        # tiles
        out = os.path.join(DATA, lid + '.pmtiles')
        args = ['tippecanoe', '-o', out, '--force', '-l', 'l', '-Z', '8', '-zg', '--quiet',
                '--no-tile-stats', '--generate-ids', '--read-parallel']
        if kind == 'point':
            args += ['-r1', '--no-feature-limit', '--no-tile-size-limit']
        else:
            args += ['--drop-densest-as-needed', '--extend-zooms-if-still-dropping', '--no-tiny-polygon-reduction-at-maximum-zoom',
                     '--detect-shared-borders', '--simplify-only-low-zooms']
        args += [clean]
        if subprocess.run(args).returncode != 0:
            subprocess.run([a if a != '-zg' else '-z16' for a in args], check=True)
        for i in range(2):
            gbounds[i] = min(gbounds[i], bb[i]); gbounds[i + 2] = max(gbounds[i + 2], bb[i + 2])
        entry = {'id': lid, 'name': lname, 'label': layer_label(lname), 'geom': kind, 'count': n,
                 'url': f'data/{lid}.pmtiles', 'bounds': [round(x, 6) for x in bb], 'fields': fields, 'style': style}
        if lname in PREDIAL:
            json.dump(search, open(os.path.join(DATA, f'search_{lid}.json'), 'w'), separators=(',', ':'))
            if lname == 'eco_pre_terreno':
                entry['fields'] = fields + ['DIRECCION', 'DESTINO_ECONOMICO', 'AREA_TERRENO_R1', 'AREA_CONSTRUIDA_R1']
            predial_layers.append({'id': lid, 'label': entry['label'] + ' (' + GROUP_LABEL.get(gname, gname) + ')',
                                   'fields': PREDIAL[lname], 'index': f'data/search_{lid}.json'})
        os.remove(clean)
        return entry

    def build_group(node, label):
        g = {'label': label, 'layers': [], 'groups': []}
        for ln in node.get('layerNames', []):
            e = build_layer(ln)
            if e:
                g['layers'].append(e)
        for sub in node.get('groups', []):
            sg = build_group(sub, group_label(sub['name']))
            if sg['layers'] or sg['groups']:
                g['groups'].append(sg)
        return g

    print('GDB', gname, flush=True)
    root = build_group(inv['rootGroup'], GROUP_LABEL.get(gname, humanize(gname)))
    if root['layers'] and root['groups']:
        root['groups'].append({'label': 'Otras capas', 'layers': root['layers'], 'groups': []})
        root['layers'] = []
    root['bounds'] = [round(x, 6) for x in gbounds]
    root['predial'] = predial_layers
    root['key'] = gname
    json.dump(root, open(os.path.join(SITE, f'frag_{gname}.json'), 'w'), ensure_ascii=False, indent=1)
    print('OK', gname)
