/* Geovisor estático: MapLibre + PMTiles. Toda la configuración está en config.json */
(async function () {
  const protocol = new pmtiles.Protocol();
  maplibregl.addProtocol('pmtiles', protocol.tile);

  // Opciones de la página (opcionales): window.GEOVISOR = { base: '../../', tabs: [...], mapControls: 'top-right' }
  const OPT = window.GEOVISOR || {};
  const BASE = OPT.base || '';
  const on = (id, ev, fn) => { const el = document.getElementById(id); if (el) el.addEventListener(ev, fn); };
  const cfg = await (await fetch(BASE + 'config.json')).json();
  document.title = OPT.title || cfg.title;
  const $title = document.getElementById('title');
  if ($title && !OPT.keepTitle) $title.textContent = cfg.title;

  const BASES = {
    carto: { tiles: ['a', 'b', 'c'].map(s => `https://${s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png`), attribution: '© OpenStreetMap © CARTO' },
    osm: { tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], attribution: '© OpenStreetMap' },
    esri: { tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], attribution: 'Imágenes © Esri, Maxar, Earthstar Geographics' }
  };
  const style = { version: 8, glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf', sources: {}, layers: [] };
  style.layers.push({ id: 'bg', type: 'background', paint: { 'background-color': '#f4f4f2' } });
  for (const [k, b] of Object.entries(BASES)) {
    style.sources['base-' + k] = { type: 'raster', tiles: b.tiles, tileSize: 256, attribution: b.attribution, maxzoom: 19 };
    style.layers.push({ id: 'base-' + k, type: 'raster', source: 'base-' + k, layout: { visibility: k === 'carto' ? 'visible' : 'none' } });
  }
  // anclas de orden: poligonos < lineas < puntos < resaltado
  for (const s of ['slot-polygon', 'slot-line', 'slot-point', 'slot-top'])
    style.layers.push({ id: s, type: 'background', layout: { visibility: 'none' }, paint: {} });

  const map = new maplibregl.Map({ container: 'map', style, bounds: cfg.bounds, fitBoundsOptions: { padding: 20 }, maxZoom: 20, attributionControl: { compact: true } });
  map.addControl(new maplibregl.NavigationControl(), OPT.mapControls || 'top-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
  map.addControl(new maplibregl.FullscreenControl(), OPT.mapControls || 'top-right');
  window._map = map;
  await new Promise(r => map.on('load', r));

  // ---------- capas ----------
  const LAYERS = {};          // id -> entry
  const ACTIVE = [];          // ids encendidos, en orden de encendido
  const walk = (g, path) => { g.layers.forEach(l => { l.path = path; LAYERS[l.id] = l; }); g.groups.forEach(s => walk(s, path.concat(s.label))); };
  cfg.groups.forEach(g => walk(g, [g.label]));

  function colorExpr(st) {
    if (st.type !== 'categorized') return st.color;
    const e = ['match', ['to-string', ['get', st.field]]];
    const seen = new Set();
    st.categories.forEach(c => { const v = String(c.value); if (!seen.has(v)) { seen.add(v); e.push(v, c.color); } });
    e.push('#9e9e9e');
    return e;
  }

  function ensureLayer(l) {
    if (map.getLayer(l.id)) return;
    // varias capas del visor pueden compartir el mismo archivo con simbologías distintas
    const src = l.url;
    if (!map.getSource(src)) map.addSource(src, { type: 'vector', url: 'pmtiles://' + new URL(BASE + l.url, location.href).href });
    const c = colorExpr(l.style);
    const op = l.opacity ?? (l.geom === 'polygon' ? 0.55 : 1);
    if (l.geom === 'polygon') {
      map.addLayer({ id: l.id, type: 'fill', source: src, 'source-layer': 'l', paint: { 'fill-color': c, 'fill-opacity': op } }, 'slot-polygon');
      map.addLayer({ id: l.id + '__o', type: 'line', source: src, 'source-layer': 'l', paint: { 'line-color': l.style.type === 'categorized' ? '#555' : c, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.3, 16, 1], 'line-opacity': Math.min(1, op + 0.3) } }, 'slot-polygon');
    } else if (l.geom === 'line') {
      map.addLayer({ id: l.id, type: 'line', source: src, 'source-layer': 'l', paint: { 'line-color': c, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1, 16, 2.5], 'line-opacity': op } }, 'slot-line');
    } else {
      map.addLayer({ id: l.id, type: 'circle', source: src, 'source-layer': 'l', paint: { 'circle-color': c, 'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 2.5, 16, 6], 'circle-stroke-color': '#fff', 'circle-stroke-width': 1, 'circle-opacity': op } }, 'slot-point');
    }
  }
  function subIds(l) { return l.geom === 'polygon' ? [l.id, l.id + '__o'] : [l.id]; }
  function setVisible(id, on) {
    const l = LAYERS[id];
    if (on) ensureLayer(l);
    if (map.getLayer(id)) subIds(l).forEach(s => map.setLayoutProperty(s, 'visibility', on ? 'visible' : 'none'));
    const i = ACTIVE.indexOf(id);
    if (on && i < 0) ACTIVE.push(id);
    if (!on && i >= 0) ACTIVE.splice(i, 1);
    const row = document.querySelector(`.lyr[data-id="${id}"]`);
    if (row) { row.classList.toggle('on', on); row.querySelector('input[type=checkbox]').checked = on; }
    saveState();
  }
  function setOpacity(l, v) {
    l.opacity = v;
    if (!map.getLayer(l.id)) return;
    if (l.geom === 'polygon') { map.setPaintProperty(l.id, 'fill-opacity', v); map.setPaintProperty(l.id + '__o', 'line-opacity', Math.min(1, v + 0.3)); }
    else if (l.geom === 'line') map.setPaintProperty(l.id, 'line-opacity', v);
    else map.setPaintProperty(l.id, 'circle-opacity', v);
  }

  // ---------- árbol ----------
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function swatch(geom, color) { return `<span class="sw ${geom}" style="background:${esc(color)}"></span>`; }
  function layerRow(l) {
    const st = l.style;
    const main = st.type === 'categorized' ? 'linear-gradient(90deg,' + st.categories.slice(0, 4).map(c => c.color).join(',') + ')' : st.color;
    let leg = `<div class="opac">Opacidad <input type="range" min="0" max="1" step="0.05" value="${l.opacity ?? (l.geom === 'polygon' ? 0.55 : 1)}"></div>`;
    if (st.type === 'categorized') {
      leg += `<div><em>${esc(st.field)}</em></div>` + st.categories.map(c => `<div>${swatch(l.geom, c.color)}<span>${esc(c.label)}</span></div>`).join('');
    }
    const d = document.createElement('div');
    d.className = 'lyr'; d.dataset.id = l.id; d.dataset.search = (l.label + ' ' + l.name + ' ' + l.path.join(' ')).toLowerCase();
    d.innerHTML = `<label><input type="checkbox">${swatch(l.geom, main).replace('background:', 'background:')}<span>${esc(l.label)} <small style="color:#8a96a3">(${l.count})</small></span><button class="zoom" title="Acercar a la capa">⤢</button></label><div class="legend">${leg}</div>`;
    d.querySelector('input[type=checkbox]').addEventListener('change', e => setVisible(l.id, e.target.checked));
    d.querySelector('.zoom').addEventListener('click', e => { e.preventDefault(); map.fitBounds(l.bounds, { padding: 30, maxZoom: 17 }); });
    d.querySelector('input[type=range]').addEventListener('input', e => setOpacity(l, +e.target.value));
    return d;
  }
  function groupNode(g, open) {
    const det = document.createElement('details');
    if (g.key) det.dataset.key = g.key;
    if (open) det.open = true;
    det.innerHTML = `<summary>${esc(g.label)}</summary>`;
    g.groups.forEach(s => det.appendChild(groupNode(s, false)));
    g.layers.forEach(l => det.appendChild(layerRow(l)));
    return det;
  }
  const tree = document.getElementById('tree');
  cfg.groups.forEach(g => tree.appendChild(groupNode(g, false)));

  // pestañas opcionales en la barra superior: filtran los grupos del árbol
  const $tabs = document.getElementById('tabs');
  if ($tabs && OPT.tabs) {
    const select = (t, btn) => {
      $tabs.querySelectorAll('button').forEach(b => b.classList.toggle('active', b === btn));
      tree.querySelectorAll(':scope > details').forEach(d => {
        const show = !t.groups || t.groups.includes(d.dataset.key);
        d.classList.toggle('tab-hidden', !show);
        if (t.groups) d.open = show;
      });
      document.body.classList.remove('collapsed');
      const $tt = document.getElementById('panel-title');
      if ($tt) $tt.textContent = t.label;
      map.resize();
    };
    OPT.tabs.forEach((t, i) => {
      const b = document.createElement('button');
      b.textContent = t.label;
      if (t.title) b.title = t.title;
      b.addEventListener('click', () => select(t, b));
      $tabs.appendChild(b);
      if (i === 0) select(t, b);
    });
  }

  document.getElementById('filter').addEventListener('input', e => {
    const q = e.target.value.trim().toLowerCase();
    tree.querySelectorAll('.lyr').forEach(r => r.classList.toggle('hidden', q && !r.dataset.search.includes(q)));
    tree.querySelectorAll('details').forEach(d => {
      const any = d.querySelector('.lyr:not(.hidden)');
      d.classList.toggle('hidden', !any);
      if (q) d.open = !!any;
    });
  });
  on('clear', 'click', () => ACTIVE.slice().forEach(id => setVisible(id, false)));
  document.getElementById('basemap').addEventListener('change', e => {
    for (const k of Object.keys(BASES)) map.setLayoutProperty('base-' + k, 'visibility', k === e.target.value ? 'visible' : 'none');
  });
  on('toggle', 'click', () => { document.body.classList.toggle('collapsed'); setTimeout(() => map.resize(), 250); });
  on('show', 'click', () => { document.body.classList.remove('collapsed'); setTimeout(() => map.resize(), 250); });

  // estado en la URL (#capas=id1,id2)
  function saveState() { history.replaceState(null, '', ACTIVE.length ? '#capas=' + ACTIVE.join(',') : location.pathname + location.search); }
  const m = location.hash.match(/capas=([^&]+)/);
  const initial = m ? m[1].split(',').filter(id => LAYERS[id]) : (cfg.defaultOn || []).filter(id => LAYERS[id]);
  initial.forEach(id => {
    setVisible(id, true);
    const row = document.querySelector(`.lyr[data-id="${id}"]`);
    for (let d = row && row.parentElement; d && d.tagName === 'DETAILS'; d = d.parentElement) d.open = true;
  });

  // ---------- popups ----------
  const HIDDEN_KEYS = new Set(['__layer']);
  function fmt(k, v) {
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
    const l = LAYERS[it.layerId];
    const rows = Object.entries(it.props).filter(([k]) => !HIDDEN_KEYS.has(k)).map(([k, v]) => { const f = fmt(k, v); return f === null ? '' : `<tr><td>${esc(k)}</td><td>${f}</td></tr>`; }).join('');
    const nav = items.length > 1 ? `<div class="nav"><button data-d="-1">‹</button><span>${i + 1} de ${items.length}</span><button data-d="1">›</button></div>` : '';
    return `<div class="pop"><h3>${esc(l.label)}</h3>${nav}<div class="body"><table>${rows || '<tr><td>Sin atributos</td></tr>'}</table></div></div>`;
  }
  const popup = new maplibregl.Popup({ maxWidth: '360px', closeOnClick: false });
  const $info = document.getElementById('info');
  function showPopup(lngLat, items) {
    let i = 0;
    if ($info) {
      const body = $info.querySelector('.info-body') || $info;
      const renderInfo = () => {
        body.innerHTML = popupHTML(items, i);
        body.querySelectorAll('.nav button').forEach(b => b.addEventListener('click', () => { i = (i + (+b.dataset.d) + items.length) % items.length; renderInfo(); highlight(items[i]); }));
      };
      renderInfo();
      document.body.classList.add('info-open');
      highlight(items[0]);
      return;
    }
    const render = () => {
      popup.setLngLat(lngLat).setHTML(popupHTML(items, i)).addTo(map);
      popup.getElement().querySelectorAll('.nav button').forEach(b => b.addEventListener('click', () => { i = (i + (+b.dataset.d) + items.length) % items.length; render(); highlight(items[i]); }));
    };
    render();
    highlight(items[0]);
  }

  // resaltado
  map.addSource('hl', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'hl-fill', type: 'fill', source: 'hl', filter: ['==', '$type', 'Polygon'], paint: { 'fill-color': '#ffeb3b', 'fill-opacity': 0.25 } }, 'slot-top');
  map.addLayer({ id: 'hl-line', type: 'line', source: 'hl', paint: { 'line-color': '#00e5ff', 'line-width': 3 } }, 'slot-top');
  map.addLayer({ id: 'hl-pt', type: 'circle', source: 'hl', filter: ['==', '$type', 'Point'], paint: { 'circle-radius': 9, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#00e5ff', 'circle-stroke-width': 3 } }, 'slot-top');
  function highlight(it) { map.getSource('hl').setData({ type: 'FeatureCollection', features: it && it.geometry ? [{ type: 'Feature', geometry: it.geometry, properties: {} }] : [] }); }
  popup.on('close', () => highlight(null));
  on('info-close', 'click', () => { document.body.classList.remove('info-open'); highlight(null); });

  map.on('click', e => {
    const ids = ACTIVE.filter(id => map.getLayer(id));
    if (!ids.length) return;
    const p = e.point, box = [[p.x - 4, p.y - 4], [p.x + 4, p.y + 4]];
    const feats = map.queryRenderedFeatures(box, { layers: ids });
    const seen = new Set(), items = [];
    for (const f of feats) {
      const key = f.layer.id + ':' + (f.id ?? JSON.stringify(f.properties));
      if (seen.has(key)) continue; seen.add(key);
      items.push({ layerId: f.layer.id, props: f.properties, geometry: f.geometry });
    }
    // capas de arriba primero
    items.sort((a, b) => ACTIVE.indexOf(b.layerId) - ACTIVE.indexOf(a.layerId));
    if (items.length) showPopup(e.lngLat, items); else { popup.remove(); if ($info) { document.body.classList.remove('info-open'); highlight(null); } }
  });
  map.on('mousemove', e => {
    const ids = ACTIVE.filter(id => map.getLayer(id));
    map.getCanvas().style.cursor = ids.length && map.queryRenderedFeatures(e.point, { layers: ids }).length ? 'pointer' : '';
  });

  // ---------- buscador predial ----------
  const INDEX = [];
  let loaded = null;
  function loadIndex() {
    if (!loaded) loaded = Promise.all((cfg.predial || []).map(async p => {
      const rows = await (await fetch(BASE + p.index)).json();
      rows.forEach(r => INDEX.push({ codes: r.slice(0, -1), bbox: r[r.length - 1], layer: p.id, field: p.fields }));
    }));
    return loaded;
  }
  const $q = document.getElementById('q'), $res = document.getElementById('results');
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
    const l = LAYERS[r.layer];
    $res.innerHTML = '';
    setVisible(l.id, true);
    // mostrar la capa en el árbol
    let row = document.querySelector(`.lyr[data-id="${l.id}"]`);
    for (let d = row && row.parentElement; d && d.tagName === 'DETAILS'; d = d.parentElement) d.open = true;
    const [x0, y0, x1, y1] = r.bbox;
    map.fitBounds([[x0, y0], [x1, y1]], { padding: 80, maxZoom: 18, duration: 800 });
    const center = [(x0 + x1) / 2, (y0 + y1) / 2];
    const find = () => {
      const fs = map.querySourceFeatures(l.url, { sourceLayer: 'l' }).filter(f => r.field.some(k => String(f.properties[k]) === code));
      if (!fs.length) return false;
      // unir fragmentos de teselas
      const polys = [];
      fs.forEach(f => { const g = f.geometry; if (g.type === 'Polygon') polys.push(g.coordinates); else if (g.type === 'MultiPolygon') polys.push(...g.coordinates); });
      const geometry = polys.length ? { type: 'MultiPolygon', coordinates: polys } : fs[0].geometry;
      showPopup(center, [{ layerId: l.id, props: fs[0].properties, geometry }]);
      return true;
    };
    // reintenta hasta que las teselas del predio estén cargadas (máx. 15 s)
    const t0 = Date.now();
    const tick = () => { if (map.isMoving() || !find()) { if (Date.now() - t0 < 15000) setTimeout(tick, 300); } };
    map.once('moveend', tick);
  }
  document.getElementById('go').addEventListener('click', search);
  $q.addEventListener('keydown', e => { if (e.key === 'Enter') search(); });
})();
