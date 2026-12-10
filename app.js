/* Geovisor estático PBOT Montenegro: MapLibre + PMTiles.
   La estructura de capas y la simbología vienen de config.json (traducido de los .lyrx de ArcGIS Pro). */
(async function () {
  const protocol = new pmtiles.Protocol();
  maplibregl.addProtocol('pmtiles', protocol.tile);

  const OPT = window.GEOVISOR || {};
  const BASE = OPT.base || '';
  const $ = id => document.getElementById(id);
  const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const cfg = await (await fetch(BASE + 'config.json')).json();
  document.title = OPT.title || cfg.title;
  if ($('title') && !OPT.keepTitle) $('title').textContent = cfg.title;

  // ---------- proyecciones (MAGNA-SIRGAS) ----------
  proj4.defs('EPSG:9377', '+proj=tmerc +lat_0=4 +lon_0=-73 +k=0.9992 +x_0=5000000 +y_0=2000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs');
  proj4.defs('EPSG:3116', '+proj=tmerc +lat_0=4.596200416666666 +lon_0=-74.07750791666666 +k=1 +x_0=1000000 +y_0=1000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs');
  proj4.defs('EPSG:3115', '+proj=tmerc +lat_0=4.596200416666666 +lon_0=-77.07750791666666 +k=1 +x_0=1000000 +y_0=1000000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs');
  const toPlanar = ll => proj4('EPSG:4326', 'EPSG:9377', ll);

  // ---------- mapa base ----------
  const BASES = {
    carto: { tiles: ['a', 'b', 'c'].map(s => `https://${s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png`), attribution: '© OpenStreetMap © CARTO' },
    osm: { tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], attribution: '© OpenStreetMap' },
    esri: { tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], attribution: 'Imágenes © Esri, Maxar, Earthstar Geographics' }
  };
  function baseStyle(active) {
    const style = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#f4f4f2' } }] };
    for (const [k, b] of Object.entries(BASES)) {
      style.sources['base-' + k] = { type: 'raster', tiles: b.tiles, tileSize: 256, attribution: b.attribution, maxzoom: 19 };
      style.layers.push({ id: 'base-' + k, type: 'raster', source: 'base-' + k, layout: { visibility: k === active ? 'visible' : 'none' } });
    }
    style.layers.push({ id: 'slot-top', type: 'background', layout: { visibility: 'none' }, paint: {} });
    if (cfg.sprite) style.sprite = new URL(BASE + cfg.sprite, location.href).href;
    return style;
  }
  const map = new maplibregl.Map({ container: 'map', style: baseStyle('carto'), bounds: cfg.bounds, fitBoundsOptions: { padding: 20 }, maxZoom: 20, attributionControl: { compact: true } });
  map.addControl(new maplibregl.NavigationControl(), OPT.mapControls || 'top-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
  map.addControl(new maplibregl.FullscreenControl(), OPT.mapControls || 'top-right');
  map.doubleClickZoom.disable();
  window._map = map;
  await new Promise(r => map.on('load', r));

  // ---------- capas del config ----------
  const LAYERS = {};
  const ACTIVE = [];
  (function walk(gs, path) {
    gs.forEach(g => {
      g.layers.forEach(l => { l.path = path.concat(g.label); LAYERS[l.id] = l; });
      walk(g.groups, path.concat(g.label));
    });
  })(cfg.groups, []);

  // símbolos -> expresiones
  const TRANSP = 'rgba(0,0,0,0)';
  const keyExpr = st => st.kind === 'breaks'
    ? ['to-number', ['get', st.fields[0]], -1e30]
    : (st.fields.length === 1 ? ['to-string', ['coalesce', ['get', st.fields[0]], '']]
      : ['concat', ...st.fields.flatMap((f, i) => (i ? ['|'] : []).concat([['to-string', ['coalesce', ['get', f], '']]]))]);
  function classExpr(st, fn, dflt) {
    const cls = st.classes;
    if (st.kind === 'single' || !cls.length) return fn(cls[0] ? cls[0].sym : {}) ?? dflt;
    const outs = cls.map(c => fn(c.sym) ?? dflt);
    if (outs.every(o => JSON.stringify(o) === JSON.stringify(outs[0])) && (st.kind === 'breaks' || !st.default)) return outs[0];
    if (st.kind === 'breaks') {
      const e = ['step', keyExpr(st), outs[0]];
      cls.slice(0, -1).forEach((c, i) => e.push(c.upper + 1e-9, outs[i + 1]));
      for (let i = e.length - 2; i > 3; i -= 2) if (e[i] <= e[i - 2]) e[i] = e[i - 2] + 1e-9;
      return e;
    }
    const e = ['match', keyExpr(st)];
    const seen = new Set();
    cls.forEach((c, i) => {
      const vals = c.values.filter(v => !seen.has(v));
      vals.forEach(v => seen.add(v));
      if (vals.length) e.push(vals.length === 1 ? vals[0] : vals, outs[i]);
    });
    e.push(st.default ? (fn(st.default.sym) ?? dflt) : dflt);
    return e.length > 3 ? e : dflt;
  }
  function styleFilter(l) {
    const st = l.style, parts = [];
    if (l.filter) parts.push(l.filter);
    if (st.kind === 'unique' && !st.default) {
      const vals = [...new Set(st.classes.flatMap(c => c.values))];
      if (vals.length) parts.push(['match', keyExpr(st), vals, true, false]);
    }
    return parts.length ? (parts.length === 1 ? parts[0] : ['all', ...parts]) : null;
  }
  // tramas (hatch) dibujadas en canvas
  const hatchId = h => 'h-' + [h.color, h.angle, h.sep, h.width].join('_').replace(/[^\w.-]/g, '');
  function ensureHatch(m, h) {
    const id = hatchId(h);
    if (m.hasImage(id)) return id;
    const s = Math.max(4, Math.round(h.sep * 2)) * 2, c = document.createElement('canvas');
    c.width = c.height = s;
    const g = c.getContext('2d');
    g.strokeStyle = h.color; g.lineWidth = Math.max(0.6, h.width);
    g.translate(s / 2, s / 2); g.rotate(-(h.angle || 0) * Math.PI / 180);
    for (let o = -2 * s; o <= 2 * s; o += h.sep) { g.beginPath(); g.moveTo(-2 * s, o); g.lineTo(2 * s, o); g.stroke(); }
    m.addImage(id, g.getImageData(0, 0, s, s), { pixelRatio: 2 });
    return id;
  }
  const allSyms = st => st.classes.map(c => c.sym).concat(st.default ? [st.default.sym] : []);
  function subIds(l) { return l._ids || []; }

  // orden: capas más arriba en la tabla de contenido se dibujan encima
  function beforeIdFor(m, order) {
    let best = null;
    for (const id of Object.keys(LAYERS)) {
      const o = LAYERS[id];
      if (!o._added || !o._added.has(m) || o.order >= order) continue;
      if (!best || o.order > best.order) best = o;
    }
    return best ? best._ids[0] : 'slot-top';
  }
  function addLayerTo(m, l) {
    l._added = l._added || new Set();
    if (l._added.has(m)) return;
    const src = 'src-' + l.url;
    if (!m.getSource(src)) m.addSource(src, { type: 'vector', url: 'pmtiles://' + new URL(BASE + l.url, location.href).href });
    const st = l.style, op = l.opacity ?? 1, filter = styleFilter(l), before = beforeIdFor(m, l.order);
    const zoom = {}; if (l.minzoom) zoom.minzoom = l.minzoom; if (l.maxzoom) zoom.maxzoom = l.maxzoom;
    const ids = [];
    const add = (suffix, def) => {
      const id = l.id + suffix;
      const lyr = Object.assign({ id, source: src, 'source-layer': 'l', layout: { visibility: 'visible' } }, zoom, def);
      if (filter) lyr.filter = lyr.filter ? ['all', filter, lyr.filter] : filter;
      m.addLayer(lyr, before); ids.push(id);
    };
    const syms = allSyms(st);
    if (l.geom === 'polygon') {
      if (syms.some(s => s.fill)) add('', { type: 'fill', paint: { 'fill-color': classExpr(st, s => s.fill, TRANSP), 'fill-opacity': op } });
      if (syms.some(s => s.hatch && s.hatch.length)) {
        syms.forEach(s => (s.hatch || []).forEach(h => ensureHatch(m, h)));
        if (!m.hasImage('h-none')) m.addImage('h-none', { width: 1, height: 1, data: new Uint8Array(4) });
        add('__h', { type: 'fill', paint: { 'fill-pattern': classExpr(st, s => (s.hatch && s.hatch[0]) ? hatchId(s.hatch[0]) : null, 'h-none'), 'fill-opacity': op } });
      }
      for (const k of [0, 1]) {
        if (!syms.some(s => s.strokes && s.strokes[k])) continue;
        const dash = (syms.find(s => s.strokes[k]) || {}).strokes[k].dash;
        const paint = { 'line-color': classExpr(st, s => s.strokes[k] && s.strokes[k].color, TRANSP), 'line-width': classExpr(st, s => s.strokes[k] && s.strokes[k].width, 0), 'line-opacity': op };
        if (dash && syms.every(s => !s.strokes[k] || JSON.stringify(s.strokes[k].dash) === JSON.stringify(dash))) paint['line-dasharray'] = dash;
        add(k ? '__o2' : '__o', { type: 'line', paint });
      }
      if (!ids.length) add('', { type: 'fill', paint: { 'fill-color': TRANSP } });
    } else if (l.geom === 'line') {
      for (const k of [0, 1]) {
        if (!syms.some(s => s.strokes && s.strokes[k])) continue;
        const dash = (syms.find(s => s.strokes[k]) || {}).strokes[k].dash;
        const paint = { 'line-color': classExpr(st, s => s.strokes[k] && s.strokes[k].color, TRANSP), 'line-width': classExpr(st, s => s.strokes[k] && s.strokes[k].width, 0), 'line-opacity': op };
        if (dash && syms.every(s => !s.strokes[k] || JSON.stringify(s.strokes[k].dash) === JSON.stringify(dash))) paint['line-dasharray'] = dash;
        add(k ? '' : '__c', { type: 'line', layout: { visibility: 'visible', 'line-cap': 'round', 'line-join': 'round' }, paint });
      }
      if (!ids.length) add('', { type: 'line', paint: { 'line-color': '#0070c0', 'line-width': 1.2 } });
    } else {
      const withIcon = syms.filter(s => s.icon).length;
      if (withIcon < syms.length) add('', { type: 'circle', paint: {
        'circle-color': classExpr(st, s => s.marker ? s.marker.color : (s.fill || null), '#0070c0'),
        'circle-radius': classExpr(st, s => s.icon ? 0 : (s.marker ? Math.max(2.5, s.marker.size / 2) : null), 4),
        'circle-stroke-color': classExpr(st, s => s.marker ? s.marker.stroke : null, '#ffffff'),
        'circle-stroke-width': classExpr(st, s => s.icon ? 0 : (s.marker ? s.marker.strokeWidth : null), 1),
        'circle-opacity': op, 'circle-stroke-opacity': op } });
      if (withIcon) add('__i', { type: 'symbol',
        layout: { visibility: 'visible', 'icon-image': classExpr(st, s => s.icon || null, ''), 'icon-allow-overlap': true, 'icon-ignore-placement': true },
        paint: { 'icon-opacity': op } });
    }
    l._ids = ids;
    l._added.add(m);
  }
  function setVisible(id, onv) {
    const l = LAYERS[id];
    if (!l) return;
    if (onv) addLayerTo(map, l);
    subIds(l).forEach(s => map.getLayer(s) && map.setLayoutProperty(s, 'visibility', onv ? 'visible' : 'none'));
    const i = ACTIVE.indexOf(id);
    if (onv && i < 0) ACTIVE.push(id);
    if (!onv && i >= 0) ACTIVE.splice(i, 1);
    document.querySelectorAll(`.lyr[data-id="${id}"]`).forEach(row => { row.classList.toggle('on', onv); row.querySelector('input[type=checkbox]').checked = onv; });
    saveState();
  }
  function setOpacity(l, v) {
    l.opacity = v;
    for (const id of subIds(l)) {
      const lyr = map.getLayer(id); if (!lyr) continue;
      const p = { fill: 'fill-opacity', line: 'line-opacity', circle: 'circle-opacity', symbol: 'icon-opacity' }[lyr.type];
      map.setPaintProperty(id, p, v);
      if (lyr.type === 'circle') map.setPaintProperty(id, 'circle-stroke-opacity', v);
    }
  }

  // ---------- leyenda / árbol ----------
  function swatch(geom, sym) {
    sym = sym || {};
    if (sym.icon) {
      const [w, h] = sym.iconSize || [14, 14], k = Math.min(1, 18 / Math.max(w, h));
      return `<img class="sw icon" src="${BASE}img/sym/${esc(sym.icon)}.png" style="width:${(w * k).toFixed(1)}px;height:${(h * k).toFixed(1)}px" alt="">`;
    }
    if (geom === 'point') {
      const mk = sym.marker || { color: sym.fill || '#0070c0', stroke: '#fff', strokeWidth: 1, size: 8 };
      const d = Math.min(14, Math.max(7, mk.size));
      return `<span class="sw point" style="width:${d}px;height:${d}px;background:${esc(mk.color)};border:${Math.max(1, mk.strokeWidth)}px solid ${esc(mk.stroke)}"></span>`;
    }
    if (geom === 'line') {
      const s = sym.strokes || [];
      const a = s[0] || { color: '#0070c0', width: 2 }, b = s[1];
      const dash = (b || a).dash ? 'background-image:repeating-linear-gradient(90deg,' + esc((b || a).color) + ' 0 6px,transparent 6px 9px);background-color:transparent;' : '';
      return `<span class="sw line" style="height:${Math.min(8, Math.max(2, a.width))}px;background:${esc(a.color)};${b ? `box-shadow:inset 0 0 0 ${Math.max(0, (a.width - b.width) / 2)}px ${esc(a.color)};background:${esc(b.color)};` : ''}${dash}"></span>`;
    }
    const h = (sym.hatch || [])[0];
    let bg = sym.fill || 'transparent';
    if (h) bg = `repeating-linear-gradient(${-(h.angle || 0) + 90}deg, ${h.color} 0 1px, transparent 1px 4px), ${sym.fill || 'transparent'}`;
    const ss = sym.strokes || [], s = ss[ss.length - 1];
    return `<span class="sw" style="background:${esc(bg)};border:${s ? Math.min(3, Math.max(1, s.width)) + 'px solid ' + esc(s.color) : '1px dashed #bbb'}"></span>`;
  }
  function legendHTML(l) {
    const st = l.style;
    let html = `<div class="opac">Opacidad <input type="range" min="0" max="1" step="0.05" value="${l.opacity ?? 1}"></div>`;
    if (st.kind !== 'single' || (st.classes[0] && st.classes[0].label)) {
      html += st.classes.map(c => `<div>${swatch(l.geom, c.sym)}<span>${esc(c.label)}</span></div>`).join('');
      if (st.default) html += `<div>${swatch(l.geom, st.default.sym)}<span>${esc(/^<all other values>$/i.test(st.default.label) ? 'Otros valores' : st.default.label)}</span></div>`;
    }
    return html;
  }
  function layerRow(l) {
    const st = l.style;
    const d = document.createElement('div');
    d.className = 'lyr'; d.dataset.id = l.id;
    d.dataset.search = (l.label + ' ' + l.path.join(' ')).toLowerCase();
    d.innerHTML = `<label><input type="checkbox">${swatch(l.geom, st.kind === 'single' ? st.classes[0].sym : (st.classes[0] || {}).sym)}<span>${esc(l.label)}</span><button class="zoom" title="Acercar a la capa">⤢</button></label><div class="legend">${legendHTML(l)}</div>`;
    d.querySelector('input[type=checkbox]').addEventListener('change', e => setVisible(l.id, e.target.checked));
    d.querySelector('.zoom').addEventListener('click', e => { e.preventDefault(); if (l.bounds) map.fitBounds(l.bounds, { padding: 30, maxZoom: 17 }); });
    d.querySelector('input[type=range]').addEventListener('input', e => setOpacity(l, +e.target.value));
    return d;
  }
  function groupNode(g, depth) {
    const det = document.createElement('details');
    det.dataset.key = g.key || g.label;
    det.innerHTML = `<summary><input type="checkbox" class="gchk" title="Encender/apagar todo el grupo"><span>${esc(g.label)}</span></summary>`;
    const order = g.children || [...g.groups.map((_, i) => ({ group: i })), ...g.layers.map(l => ({ layer: l.id }))];
    order.forEach(ch => det.appendChild('layer' in ch ? layerRow(LAYERS[ch.layer]) : groupNode(g.groups[ch.group], depth + 1)));
    const chk = det.querySelector(':scope > summary > .gchk');
    chk.addEventListener('click', e => e.stopPropagation());
    chk.addEventListener('change', e => {
      const ids = [...det.querySelectorAll('.lyr')].map(r => r.dataset.id);
      if (e.target.checked && ids.length > 25 && !confirmBig(ids.length)) { e.target.checked = false; return; }
      ids.forEach(id => setVisible(id, e.target.checked));
      det.querySelectorAll('.gchk').forEach(c => c.checked = e.target.checked);
      if (e.target.checked) det.open = true;
    });
    return det;
  }
  function confirmBig(n) {
    const t = $('toast');
    if (t && t.dataset.ok === String(n)) { t.dataset.ok = ''; t.classList.remove('show'); return true; }
    toast(`Este grupo tiene ${n} capas. Marca de nuevo para encenderlas todas.`, n);
    return false;
  }
  function toast(msg, okKey) {
    let t = $('toast');
    if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
    t.textContent = msg; t.dataset.ok = okKey ?? ''; t.classList.add('show');
    clearTimeout(t._h); t._h = setTimeout(() => { t.classList.remove('show'); t.dataset.ok = ''; }, 4000);
  }
  const tree = $('tree');
  cfg.groups.forEach(g => tree.appendChild(groupNode(g, 0)));
  if (tree.firstChild) tree.firstChild.open = true;

  on('filter', 'input', e => {
    const q = e.target.value.trim().toLowerCase();
    tree.querySelectorAll('.lyr').forEach(r => r.classList.toggle('hidden', !!q && !r.dataset.search.includes(q)));
    tree.querySelectorAll('details').forEach(d => {
      const any = d.querySelector('.lyr:not(.hidden)');
      d.classList.toggle('hidden', !any);
      if (q) d.open = !!any;
    });
  });
  on('clear', 'click', () => { ACTIVE.slice().forEach(id => setVisible(id, false)); tree.querySelectorAll('.gchk').forEach(c => c.checked = false); });
  on('basemap', 'change', e => { for (const k of Object.keys(BASES)) map.setLayoutProperty('base-' + k, 'visibility', k === e.target.value ? 'visible' : 'none'); });
  on('toggle', 'click', () => { document.body.classList.toggle('collapsed'); setTimeout(() => map.resize(), 260); });
  on('show', 'click', () => { document.body.classList.remove('collapsed'); setTimeout(() => map.resize(), 260); });

  function saveState() { history.replaceState(null, '', ACTIVE.length ? '#capas=' + ACTIVE.join(',') : location.pathname + location.search); }
  const m0 = location.hash.match(/capas=([^&]+)/);
  const initial = m0 ? m0[1].split(',').filter(id => LAYERS[id]) : Object.values(LAYERS).filter(l => l.on).map(l => l.id);
  initial.forEach(id => {
    setVisible(id, true);
    const row = document.querySelector(`.lyr[data-id="${id}"]`);
    for (let d = row && row.parentElement; d && d.tagName === 'DETAILS'; d = d.parentElement) d.open = true;
  });

  // ---------- popups ----------
  function fmt(v) {
    if (v === null || v === undefined || v === '') return null;
    const s = String(v);
    const a = s.match(/href=["']([^"']+)["'][^>]*>([^<]*)</i);
    if (a && /^https?:/i.test(a[1])) return `<a href="${esc(a[1])}" target="_blank" rel="noopener">${esc(a[2] || 'Abrir enlace')}</a>`;
    if (/^https?:\/\/\S+$/i.test(s)) return `<a href="${esc(s)}" target="_blank" rel="noopener">Abrir enlace</a>`;
    if (typeof v === 'number' && !Number.isInteger(v)) return esc(v.toLocaleString('es-CO', { maximumFractionDigits: 3 }));
    return esc(s);
  }
  function popupHTML(items, i) {
    const it = items[i];
    const title = it.title || (LAYERS[it.layerId] || {}).label || '';
    const l = LAYERS[it.layerId];
    const pairs = l && l.fields ? l.fields.map(([k, a]) => [a, it.props[k]]) : Object.entries(it.props);
    const rows = pairs.map(([k, v]) => { const f = fmt(v); return f === null ? '' : `<tr><td>${esc(k)}</td><td>${f}</td></tr>`; }).join('');
    const nav = items.length > 1 ? `<div class="nav"><button data-d="-1">‹</button><span>${i + 1} de ${items.length}</span><button data-d="1">›</button></div>` : '';
    return `<div class="pop"><h3>${esc(title)}</h3>${nav}<div class="body"><table>${rows || '<tr><td>Sin atributos</td></tr>'}</table></div></div>`;
  }
  const popup = new maplibregl.Popup({ maxWidth: '360px', closeOnClick: false });
  const $info = $('info');
  function showPopup(lngLat, items) {
    let i = 0;
    const target = $info ? ($info.querySelector('.info-body') || $info) : null;
    const render = () => {
      if (target) { target.innerHTML = popupHTML(items, i); document.body.classList.add('info-open'); }
      else popup.setLngLat(lngLat).setHTML(popupHTML(items, i)).addTo(map);
      const root = target || popup.getElement();
      root.querySelectorAll('.nav button').forEach(b => b.addEventListener('click', () => { i = (i + (+b.dataset.d) + items.length) % items.length; render(); highlight(items[i]); }));
    };
    render();
    highlight(items[0]);
  }
  map.addSource('hl', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'hl-fill', type: 'fill', source: 'hl', filter: ['==', '$type', 'Polygon'], paint: { 'fill-color': '#ffeb3b', 'fill-opacity': 0.25 } });
  map.addLayer({ id: 'hl-line', type: 'line', source: 'hl', paint: { 'line-color': '#00e5ff', 'line-width': 3 } });
  map.addLayer({ id: 'hl-pt', type: 'circle', source: 'hl', filter: ['==', '$type', 'Point'], paint: { 'circle-radius': 9, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#00e5ff', 'circle-stroke-width': 3 } });
  function highlight(it) { map.getSource('hl').setData({ type: 'FeatureCollection', features: it && it.geometry ? [{ type: 'Feature', geometry: it.geometry, properties: {} }] : [] }); }
  popup.on('close', () => highlight(null));
  on('info-close', 'click', () => { document.body.classList.remove('info-open'); highlight(null); });

  let TOOL = null; // herramienta activa (medir) bloquea la consulta
  const queryIds = () => ACTIVE.flatMap(id => subIds(LAYERS[id])).concat(USER.flatMap(u => u.ids)).filter(id => map.getLayer(id));
  const idToLayer = sub => sub.replace(/__(o2|o|h|c|i)$/, '');
  map.on('click', e => {
    if (TOOL) return;
    const ids = queryIds();
    if (!ids.length) return;
    const p = e.point;
    const feats = map.queryRenderedFeatures([[p.x - 4, p.y - 4], [p.x + 4, p.y + 4]], { layers: ids });
    const seen = new Set(), items = [];
    for (const f of feats) {
      const lid = idToLayer(f.layer.id);
      const key = lid + ':' + (f.id ?? JSON.stringify(f.properties));
      if (seen.has(key)) continue; seen.add(key);
      const u = USER.find(x => x.ids.includes(f.layer.id));
      items.push({ layerId: lid, title: u ? u.name : null, props: f.properties, geometry: f.geometry });
    }
    if (items.length) showPopup(e.lngLat, items); else { popup.remove(); highlight(null); if ($info) document.body.classList.remove('info-open'); }
  });
  map.on('mousemove', e => {
    if (TOOL) return;
    const ids = queryIds();
    map.getCanvas().style.cursor = ids.length && map.queryRenderedFeatures(e.point, { layers: ids }).length ? 'pointer' : '';
  });

  // ---------- coordenadas del cursor ----------
  const $xy = $('cursor-xy');
  if ($xy) map.on('mousemove', e => {
    const { lng, lat } = e.lngLat, [x, y] = toPlanar([lng, lat]);
    $xy.textContent = `Lat ${lat.toFixed(6)}  Lon ${lng.toFixed(6)}  ·  E ${x.toFixed(1)}  N ${y.toFixed(1)} (EPSG:9377)`;
  });

  // ---------- buscador predial ----------
  const INDEX = [];
  let loaded = null;
  const loadIndex = () => loaded || (loaded = Promise.all((cfg.predial || []).map(async p => {
    const rows = await (await fetch(BASE + p.index)).json();
    rows.forEach(r => INDEX.push({ codes: r.slice(0, -1), bbox: r[r.length - 1], layer: p.id, field: p.fields }));
  })));
  const $q = $('q'), $res = $('results');
  async function search() {
    const q = $q.value.replace(/\s|-/g, '').trim();
    $res.innerHTML = '';
    if (q.length < 3) { $res.innerHTML = '<li class="msg">Escribe al menos 3 dígitos.</li>'; return; }
    $res.innerHTML = '<li class="msg">Buscando…</li>';
    await loadIndex();
    const exact = [], partial = [];
    for (const r of INDEX) {
      for (const c of r.codes) {
        if (!c) continue;
        if (c === q) { exact.push([r, c]); break; }
        if (c.includes(q)) { partial.push([r, c]); break; }
      }
      if (exact.length + partial.length > 200) break;
    }
    const hits = exact.concat(partial).slice(0, 50);
    $res.innerHTML = hits.length ? '' : '<li class="msg">No se encontró ningún predio con ese número.</li>';
    hits.forEach(([r, c]) => {
      const li = document.createElement('li');
      li.innerHTML = `${esc(c)} <small>${esc(LAYERS[r.layer].label)}</small>`;
      li.addEventListener('click', () => goTo(r, c));
      $res.appendChild(li);
    });
    if (exact.length === 1) goTo(exact[0][0], exact[0][1]);
  }
  async function goTo(r, code) {
    $res.innerHTML = '';
    const l = LAYERS[r.layer];
    setVisible(l.id, true);
    const row = document.querySelector(`.lyr[data-id="${l.id}"]`);
    for (let d = row && row.parentElement; d && d.tagName === 'DETAILS'; d = d.parentElement) d.open = true;
    const [x0, y0, x1, y1] = r.bbox;
    map.fitBounds([[x0, y0], [x1, y1]], { padding: 80, maxZoom: 18, duration: 800 });
    const center = [(x0 + x1) / 2, (y0 + y1) / 2];
    const find = () => {
      const fs = map.querySourceFeatures('src-' + l.url, { sourceLayer: 'l' }).filter(f => r.field.some(k => String(f.properties[k]) === code));
      if (!fs.length) return false;
      const polys = [];
      fs.forEach(f => { const g = f.geometry; if (g.type === 'Polygon') polys.push(g.coordinates); else if (g.type === 'MultiPolygon') polys.push(...g.coordinates); });
      showPopup(center, [{ layerId: l.id, props: fs[0].properties, geometry: polys.length ? { type: 'MultiPolygon', coordinates: polys } : fs[0].geometry }]);
      return true;
    };
    const t0 = Date.now();
    const tick = () => { if (map.isMoving() || !find()) { if (Date.now() - t0 < 15000) setTimeout(tick, 300); } };
    map.once('moveend', tick);
  }
  on('go', 'click', search);
  if ($q) $q.addEventListener('keydown', e => { if (e.key === 'Enter') search(); });

  // =====================================================================
  // HERRAMIENTAS
  // =====================================================================
  const panels = [...document.querySelectorAll('.tool-panel')];
  function openTool(name) {
    panels.forEach(p => p.classList.toggle('open', p.dataset.tool === name && !p.classList.contains('open')));
    document.querySelectorAll('[data-open-tool]').forEach(b => b.classList.toggle('active', !!document.querySelector(`.tool-panel.open[data-tool="${b.dataset.openTool}"]`)));
    if (name !== 'measure' || !document.querySelector('.tool-panel.open[data-tool="measure"]')) stopMeasure();
    if (name === 'swipe') toggleSwipe(!!document.querySelector('.tool-panel.open[data-tool="swipe"]'));
  }
  document.querySelectorAll('[data-open-tool]').forEach(b => b.addEventListener('click', () => openTool(b.dataset.openTool)));
  document.querySelectorAll('.tool-panel .close').forEach(b => b.addEventListener('click', () => openTool(b.closest('.tool-panel').dataset.tool)));

  // ---------- 1. cargar capas del usuario ----------
  const USER = [];
  const USER_COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#42d4f4', '#f032e6', '#9a6324'];
  function looksProjected(gj) {
    let c = null;
    (function f(o) { if (c) return; if (Array.isArray(o) && typeof o[0] === 'number') c = o; else if (Array.isArray(o)) o.forEach(f); else if (o && typeof o === 'object') Object.values(o).forEach(f); })(gj.features ? gj.features.map(x => x.geometry && x.geometry.coordinates) : gj);
    return c && (Math.abs(c[0]) > 180 || Math.abs(c[1]) > 90);
  }
  function reproject(gj, from) {
    const tr = c => proj4(from, 'EPSG:4326', c.slice(0, 2));
    const rec = a => typeof a[0] === 'number' ? tr(a) : a.map(rec);
    gj.features.forEach(f => { if (f.geometry && f.geometry.coordinates) f.geometry.coordinates = rec(f.geometry.coordinates); });
    return gj;
  }
  function bboxOf(gj) {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    (function f(a) { if (typeof a[0] === 'number') { b[0] = Math.min(b[0], a[0]); b[1] = Math.min(b[1], a[1]); b[2] = Math.max(b[2], a[0]); b[3] = Math.max(b[3], a[1]); } else a.forEach(f); })(gj.features.filter(x => x.geometry).map(x => x.geometry.coordinates));
    return b;
  }
  function addUserLayer(name, gj) {
    if (gj.type === 'Feature') gj = { type: 'FeatureCollection', features: [gj] };
    if (!gj.features || !gj.features.length) { toast(`«${name}» no tiene elementos.`); return; }
    if (looksProjected(gj)) { reproject(gj, 'EPSG:9377'); toast(`«${name}» sin sistema de coordenadas: se asumió MAGNA-SIRGAS Origen Nacional (EPSG:9377).`); }
    const n = USER.length, col = USER_COLORS[n % USER_COLORS.length], sid = 'user-' + n + '-' + Date.now();
    map.addSource(sid, { type: 'geojson', data: gj });
    const ids = [sid + '-f', sid + '-l', sid + '-p'];
    map.addLayer({ id: ids[0], type: 'fill', source: sid, filter: ['==', '$type', 'Polygon'], paint: { 'fill-color': col, 'fill-opacity': 0.3 } }, 'slot-top');
    map.addLayer({ id: ids[1], type: 'line', source: sid, filter: ['!=', '$type', 'Point'], paint: { 'line-color': col, 'line-width': 2 } }, 'slot-top');
    map.addLayer({ id: ids[2], type: 'circle', source: sid, filter: ['==', '$type', 'Point'], paint: { 'circle-color': col, 'circle-radius': 5, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } }, 'slot-top');
    const u = { name, ids, sid, bbox: bboxOf(gj) };
    USER.push(u);
    const li = document.createElement('li');
    li.innerHTML = `<input type="checkbox" checked><span class="sw" style="background:${col}"></span><span class="nm">${esc(name)} <small>(${gj.features.length})</small></span><button title="Acercar">⤢</button><button title="Quitar">✕</button>`;
    const [chk, , , bz, bx] = li.children;
    chk.addEventListener('change', () => ids.forEach(id => map.setLayoutProperty(id, 'visibility', chk.checked ? 'visible' : 'none')));
    bz.addEventListener('click', () => map.fitBounds(u.bbox, { padding: 40, maxZoom: 17 }));
    bx.addEventListener('click', () => { ids.forEach(id => map.removeLayer(id)); map.removeSource(sid); USER.splice(USER.indexOf(u), 1); li.remove(); });
    $('user-list').appendChild(li);
    map.fitBounds(u.bbox, { padding: 40, maxZoom: 17 });
  }
  async function handleFiles(files) {
    files = [...files];
    const byExt = ext => files.filter(f => f.name.toLowerCase().endsWith(ext));
    try {
      for (const f of byExt('.zip')) {
        const r = await shp(await f.arrayBuffer());
        (Array.isArray(r) ? r : [r]).forEach(gj => addUserLayer(gj.fileName || f.name.replace(/\.zip$/i, ''), gj));
      }
      for (const f of byExt('.shp')) {
        const base = f.name.replace(/\.shp$/i, '').toLowerCase();
        const find = ext => files.find(x => x.name.toLowerCase() === base + ext);
        const dbf = find('.dbf'), prj = find('.prj'), cpg = find('.cpg');
        const geoms = shp.parseShp(await f.arrayBuffer(), prj ? await prj.text() : undefined);
        const props = dbf ? shp.parseDbf(await dbf.arrayBuffer(), cpg ? await cpg.text() : undefined) : [];
        addUserLayer(f.name.replace(/\.shp$/i, ''), shp.combine([geoms, props]));
        if (!dbf) toast('Falta el .dbf: la capa se cargó sin atributos.');
      }
      for (const f of byExt('.geojson').concat(byExt('.json'))) addUserLayer(f.name.replace(/\.(geo)?json$/i, ''), JSON.parse(await f.text()));
      for (const f of byExt('.kml')) addUserLayer(f.name.replace(/\.kml$/i, ''), toGeoJSON.kml(new DOMParser().parseFromString(await f.text(), 'text/xml')));
      for (const f of byExt('.gpx')) addUserLayer(f.name.replace(/\.gpx$/i, ''), toGeoJSON.gpx(new DOMParser().parseFromString(await f.text(), 'text/xml')));
      const known = /\.(zip|shp|dbf|prj|cpg|shx|sbn|sbx|xml|geojson|json|kml|gpx)$/i;
      const bad = files.filter(f => !known.test(f.name));
      if (bad.length) toast('Formato no soportado: ' + bad.map(f => f.name).join(', '));
    } catch (err) { console.error(err); toast('No se pudo leer el archivo: ' + err.message); }
  }
  on('file-in', 'change', e => { handleFiles(e.target.files); e.target.value = ''; });
  const drop = $('drop-zone');
  if (drop) {
    ['dragover', 'dragenter'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', e => handleFiles(e.dataTransfer.files));
  }

  // ---------- 2. ir a coordenadas ----------
  let gotoMarker = null;
  function parseDMS(s) {
    const m = String(s).trim().match(/^(-?\d+(?:[.,]\d+)?)(?:[°º\s:]+(\d+(?:[.,]\d+)?))?(?:['’\s:]+(\d+(?:[.,]\d+)?))?["”\s]*([NSEOW])?$/i);
    if (!m) return NaN;
    const n = x => x ? parseFloat(x.replace(',', '.')) : 0;
    let v = Math.abs(n(m[1])) + n(m[2]) / 60 + n(m[3]) / 3600;
    if (m[1].startsWith('-') || /[SOW]/i.test(m[4] || '')) v = -v;
    return v;
  }
  on('goto-go', 'click', () => {
    const sys = $('goto-sys').value, a = $('goto-a').value, b = $('goto-b').value;
    let lng, lat;
    if (sys === '4326') { lat = parseDMS(a); lng = parseDMS(b); if (lng > 0) lng = -lng; }
    else { const x = parseFloat(a.replace(',', '.')), y = parseFloat(b.replace(',', '.')); [lng, lat] = proj4('EPSG:' + sys, 'EPSG:4326', [x, y]); }
    if (!isFinite(lng) || !isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lng) > 180) { toast('Coordenadas no válidas.'); return; }
    const [x, y] = toPlanar([lng, lat]);
    if (gotoMarker) gotoMarker.remove();
    gotoMarker = new maplibregl.Marker({ color: '#346d18' }).setLngLat([lng, lat])
      .setPopup(new maplibregl.Popup({ offset: 25 }).setHTML(`<div class="pop"><h3>Punto ubicado</h3><div class="body"><table>
        <tr><td>Latitud</td><td>${lat.toFixed(6)}</td></tr><tr><td>Longitud</td><td>${lng.toFixed(6)}</td></tr>
        <tr><td>Este (9377)</td><td>${x.toFixed(2)}</td></tr><tr><td>Norte (9377)</td><td>${y.toFixed(2)}</td></tr></table></div></div>`))
      .addTo(map);
    gotoMarker.togglePopup();
    map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 16) });
  });
  on('goto-sys', 'change', e => {
    const geo = e.target.value === '4326';
    $('goto-a').placeholder = geo ? 'Latitud (4.5650 o 4°33\'54"N)' : 'Este / X (m)';
    $('goto-b').placeholder = geo ? 'Longitud (-75.75 o 75°45\'W)' : 'Norte / Y (m)';
  });
  on('goto-clear', 'click', () => { if (gotoMarker) { gotoMarker.remove(); gotoMarker = null; } });

  // ---------- 3. medir ----------
  map.addSource('measure', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'measure-fill', type: 'fill', source: 'measure', filter: ['==', '$type', 'Polygon'], paint: { 'fill-color': '#97b043', 'fill-opacity': 0.25 } });
  map.addLayer({ id: 'measure-line', type: 'line', source: 'measure', filter: ['!=', '$type', 'Point'], paint: { 'line-color': '#346d18', 'line-width': 2.5, 'line-dasharray': [2, 1] } });
  map.addLayer({ id: 'measure-pt', type: 'circle', source: 'measure', filter: ['==', '$type', 'Point'], paint: { 'circle-radius': 4, 'circle-color': '#fff', 'circle-stroke-color': '#346d18', 'circle-stroke-width': 2 } });
  let pts = [], mode = 'line', finished = false;
  const fmtLen = m => m >= 1000 ? (m / 1000).toLocaleString('es-CO', { maximumFractionDigits: 3 }) + ' km' : m.toLocaleString('es-CO', { maximumFractionDigits: 1 }) + ' m';
  const fmtArea = a => a >= 10000 ? (a / 10000).toLocaleString('es-CO', { maximumFractionDigits: 3 }) + ' ha  (' + a.toLocaleString('es-CO', { maximumFractionDigits: 0 }) + ' m²)' : a.toLocaleString('es-CO', { maximumFractionDigits: 1 }) + ' m²';
  function measureUpdate(hover) {
    const p = hover && !finished ? pts.concat([hover]) : pts;
    const P = p.map(toPlanar);
    const feats = pts.map(c => ({ type: 'Feature', geometry: { type: 'Point', coordinates: c } }));
    let txt = mode === 'line' ? 'Haz clic para añadir puntos; doble clic para terminar.' : 'Haz clic para dibujar el polígono; doble clic para cerrarlo.';
    if (p.length >= 2) {
      let len = 0; for (let i = 1; i < P.length; i++) len += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
      if (mode === 'line') {
        feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: p } });
        txt = 'Distancia: <b>' + fmtLen(len) + '</b>';
      } else if (p.length >= 3) {
        let a = 0; for (let i = 0; i < P.length; i++) { const [x1, y1] = P[i], [x2, y2] = P[(i + 1) % P.length]; a += x1 * y2 - x2 * y1; }
        const per = len + Math.hypot(P[0][0] - P[P.length - 1][0], P[0][1] - P[P.length - 1][1]);
        feats.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [p.concat([p[0]])] } });
        txt = 'Área: <b>' + fmtArea(Math.abs(a) / 2) + '</b><br>Perímetro: ' + fmtLen(per);
      } else feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: p } });
    }
    map.getSource('measure').setData({ type: 'FeatureCollection', features: feats });
    $('measure-out').innerHTML = txt + (finished ? '<br><small>Clic en el mapa para empezar otra medición.</small>' : '');
  }
  function startMeasure(m) {
    mode = m; pts = []; finished = false; TOOL = 'measure';
    map.getCanvas().style.cursor = 'crosshair';
    document.querySelectorAll('[data-measure]').forEach(b => b.classList.toggle('active', b.dataset.measure === m));
    measureUpdate();
  }
  function stopMeasure() {
    TOOL = null; pts = []; finished = false;
    map.getCanvas().style.cursor = '';
    map.getSource('measure').setData({ type: 'FeatureCollection', features: [] });
    document.querySelectorAll('[data-measure]').forEach(b => b.classList.remove('active'));
    if ($('measure-out')) $('measure-out').innerHTML = 'Elige distancia o área.';
  }
  document.querySelectorAll('[data-measure]').forEach(b => b.addEventListener('click', () => startMeasure(b.dataset.measure)));
  on('measure-clear', 'click', () => { if (TOOL) startMeasure(mode); });
  map.on('click', e => {
    if (TOOL !== 'measure') return;
    if (finished) { pts = []; finished = false; }
    pts.push([e.lngLat.lng, e.lngLat.lat]); measureUpdate();
  });
  map.on('dblclick', e => { if (TOOL !== 'measure') return; e.preventDefault(); finished = true; measureUpdate(); });
  map.on('mousemove', e => { if (TOOL === 'measure' && pts.length && !finished) measureUpdate([e.lngLat.lng, e.lngLat.lat]); });

  // ---------- 4. comparar (swipe) ----------
  let map2 = null, syncing = false, swipeX = 0.5;
  const $sw = $('swipe-wrap'), $div = $('swipe-divider');
  function sync(a, b) { a.on('move', () => { if (syncing) return; syncing = true; b.jumpTo({ center: a.getCenter(), zoom: a.getZoom(), bearing: a.getBearing(), pitch: a.getPitch() }); syncing = false; }); }
  function setSwipe(x) {
    swipeX = Math.min(0.98, Math.max(0.02, x));
    const w = $('map').clientWidth;
    $sw.style.clipPath = `inset(0 0 0 ${swipeX * w}px)`;
    $div.style.left = (swipeX * w) + 'px';
  }
  function fillSwipeSelect() {
    const sel = $('swipe-layer');
    if (sel.options.length > 1) return;
    const addOpts = (g, path) => {
      const og = document.createElement('optgroup'); og.label = path.concat(g.label).join(' › ');
      g.layers.forEach(l => { const o = document.createElement('option'); o.value = l.id; o.textContent = l.label; og.appendChild(o); });
      if (g.layers.length) sel.appendChild(og);
      g.groups.forEach(s => addOpts(s, path.concat(g.label)));
    };
    cfg.groups.forEach(g => addOpts(g, []));
  }
  function swipeShow() {
    if (!map2) return;
    const id = $('swipe-layer').value, base = $('swipe-base').value;
    for (const k of Object.keys(BASES)) map2.setLayoutProperty('base-' + k, 'visibility', k === base ? 'visible' : 'none');
    Object.values(LAYERS).forEach(l => { if (l._added && l._added.has(map2)) subIds2(l).forEach(s => map2.getLayer(s) && map2.setLayoutProperty(s, 'visibility', l.id === id ? 'visible' : 'none')); });
    if (id) {
      const l = LAYERS[id];
      const mainIds = l._ids, mainAdded = l._added;
      // las capas del mapa derecho guardan sus propios ids
      l._ids = l._ids2 || []; l._added = l._added2 || new Set();
      addLayerTo(map2, l);
      l._ids2 = l._ids; l._added2 = l._added;
      l._ids = mainIds; l._added = mainAdded;
      subIds2(l).forEach(s => map2.setLayoutProperty(s, 'visibility', 'visible'));
    }
  }
  const subIds2 = l => l._ids2 || [];
  function toggleSwipe(onv) {
    document.body.classList.toggle('swipe-on', onv);
    if (!onv) { if (map2) { map2.remove(); map2 = null; Object.values(LAYERS).forEach(l => { delete l._ids2; delete l._added2; }); } return; }
    fillSwipeSelect();
    map2 = new maplibregl.Map({ container: 'map2', style: baseStyle($('swipe-base').value), center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), attributionControl: false, interactive: true });
    map2.doubleClickZoom.disable();
    sync(map, map2); sync(map2, map);
    map2.on('load', swipeShow);
    setSwipe(swipeX);
  }
  on('swipe-layer', 'change', swipeShow);
  on('swipe-base', 'change', swipeShow);
  if ($div) {
    let drag = false;
    $div.addEventListener('pointerdown', e => { drag = true; $div.setPointerCapture(e.pointerId); });
    $div.addEventListener('pointermove', e => { if (drag) { const r = $('map').getBoundingClientRect(); setSwipe((e.clientX - r.left) / r.width); } });
    $div.addEventListener('pointerup', () => { drag = false; });
    window.addEventListener('resize', () => { if (map2) { map2.resize(); setSwipe(swipeX); } });
  }
})();
