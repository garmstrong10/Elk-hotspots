{
// =================== Configuration ===================
const TAXON = 8600904; // Cervus canadensis (elk) in GBIF
const GBIF = 'https://api.gbif.org/v1/occurrence/search';
const INAT_DATASET = '50c9509d-22c7-4a22-a47d-8c48425ef4a7';
const DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const MIN_ZOOM = 10, CELL = 4, GBIF_CAP = 3000;
const MI = 1609.34, FT = 3.28084;

// ArcGIS layers. role: road | trailhead | water | waterbody | range | collar | cover | forage
// range layers: season(attrs) -> 'winter'|'summer'|'calving'|'rut'|'migration'|'general'
const FS = 'https://apps.fs.usda.gov/arcx/rest/services/EDW', NHD = 'https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer';
const TIGER = 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer', IDFG = 'https://gisportal-idfg.idaho.gov/hosting/rest/services/Hosted';
const WATER_DEV = "('TROUGH','WATERHOLE','SPRING','GUZZLER','TANK','STORAGE TANK','WELL','RESERVOIR','POND','WATER HAUL','DUGOUT/PIT TANK','GUZZLER/TRICK TANK','HAULED-IN')";
const MVUM_FIELDS = 'seasonal,passengervehicle_datesopen,highclearancevehicle_datesopen,atv_datesopen,motorcycle_datesopen,fourwd_gt50_datesopen,other_ohv_lt50_datesopen';
// Key date per season for road/trail open checks (MVUM "MM/DD-MM/DD,..." ranges, may wrap the year end)
const KEY_DATE = {rut: [9, 15], winter: [1, 15], calving: [6, 1], summer: [7, 20], all: null};
function openOnDate(a) {
  const kd = KEY_DATE[season], vals = MVUM_FIELDS.split(',').slice(1).map(f => attr(a, f)).filter(v => v && /\d\d\/\d\d/.test(v));
  if (!vals.length) return true;                 // no dates listed: assume open
  if (!kd) return true;
  const day = kd[0] * 100 + kd[1];
  return vals.some(v => v.split(',').some(r => {
    const m = r.trim().match(/(\d\d)\/(\d\d)\s*-\s*(\d\d)\/(\d\d)/); if (!m) return false;
    const a0 = +m[1] * 100 + +m[2], a1 = +m[3] * 100 + +m[4];
    return a0 <= a1 ? day >= a0 && day <= a1 : day >= a0 || day <= a1;
  }));
}
const ARCGIS = [
  // collar / survey-derived elk ranges and observations
  {name: 'Montana FWP elk winter range', role: 'range', url: 'https://fwp-gis.mt.gov/arcgis/rest/services/wild/bigGameDistribution/MapServer/11', fields: 'OBJECTID', season: () => 'winter'},
  {name: 'Montana FWP elk distribution', role: 'range', url: 'https://fwp-gis.mt.gov/arcgis/rest/services/wild/bigGameDistribution/MapServer/12', fields: 'OBJECTID', season: () => 'general'},
  {name: 'Idaho F&G winter range & migration priority areas', role: 'range', url: `${IDFG}/Big_Game_Winter_Range_and_Migration_Priority_Areas/FeatureServer/0`, fields: 'name', season: () => 'winter', strength: 0.5},
  {name: 'Idaho F&G Lemhi elk survey observations', role: 'survey', url: `${IDFG}/Lemhi_elk_distribution_2011_2024/FeatureServer/0`, fields: 'surveydate,totalind', kind: 'point', page: 2000},
  // roads and trailheads (remoteness)
  // MVUM: a road closed to vehicles on the season's key date counts as a trail (walk-in), not a road
  {name: 'USFS roads open to motor vehicles (MVUM)', role: 'road', url: `${FS}/EDW_MVUM_02/MapServer/1`, fields: MVUM_FIELDS, page: 2000, roleOf: a => openOnDate(a) ? 'road' : 'trail'},
  {name: 'Census TIGER highways', role: 'road', url: `${TIGER}/2`, fields: 'MTFCC'},
  {name: 'Census TIGER secondary roads', role: 'road', url: `${TIGER}/6`, fields: 'MTFCC'},
  {name: 'Census TIGER local roads & 4WD routes', role: 'road', url: `${TIGER}/8`, fields: 'MTFCC'},
  {name: 'USFS trailheads', role: 'trailhead', url: `${FS}/EDW_InfraRecreationSites_01/MapServer/0`, where: "site_subtype='TRAILHEAD'", fields: 'site_name', kind: 'point'},
  {name: 'Idaho trailheads', role: 'trailhead', url: `${IDFG}/Roads_Trails_Trailheads_Offline/FeatureServer/0`, where: "site_type='Trailhead'", fields: 'site_name', kind: 'point'},
  // water
  {name: 'USGS NHD springs & seeps', role: 'water', url: `${NHD}/0`, where: 'ftype=458', fields: 'OBJECTID', kind: 'point', page: 2000, also: () => 'wallow'},
  {name: 'USGS NHD streams & rivers', role: 'water', url: `${NHD}/6`, where: 'ftype IN (460,558,336)', fields: 'OBJECTID', page: 2000, maxPages: 4},
  {name: 'USGS NHD ponds, reservoirs & stock tanks', role: 'water', url: `${NHD}/12`, where: 'ftype IN (390,436,466)', fields: 'ftype,areasqkm', page: 2000, maxPages: 3,
    also: a => [390, 436].includes(+attr(a, 'ftype')) && +attr(a, 'areasqkm') > 0.05 ? 'waterbody' : +attr(a, 'ftype') === 466 ? 'wallow' : null},
  {name: 'USFS range water developments', role: 'water', url: `${FS}/EDW_RangeManagement_01/MapServer/2`, where: `feature_type IN ${WATER_DEV}`, fields: 'feature_type', kind: 'point', page: 500, also: a => /SPRING|WATERHOLE/.test(attr(a, 'feature_type') || '') ? 'wallow' : null},
  {name: 'BLM Idaho water developments (troughs, tanks)', role: 'water', url: 'https://gis.blm.gov/idarcgis/rest/services/range/BLM_ID_Range_Improvement_Point/FeatureServer/0', where: `POINT_FEAT IN ${WATER_DEV}`, fields: 'POINT_FEAT', kind: 'point', page: 2000, also: a => /SPRING|WATERHOLE/.test(attr(a, 'POINT_FEAT') || '') ? 'wallow' : null},
  // land ownership and access (PAD-US: anything not listed is private)
  {name: 'PAD-US public & protected lands', role: 'public', url: 'https://edits.nationalmap.gov/arcgis/rest/services/PAD-US/PAD_US_4_1/MapServer/0', fields: 'Mang_Type,Mang_Name,Des_Tp,Unit_Nm,Pub_Access', page: 2000, maxPages: 3,
    also: a => attr(a, 'Pub_Access') === 'XA' || attr(a, 'Des_Tp') === 'NP' ? 'closed' : null},
  {name: 'Montana Block Management areas', role: 'blockmgmt', url: 'https://fwp-gis.mt.gov/arcgis/rest/services/wild/hpNewBMA_MIL/MapServer/5', fields: 'BMANUM,BMANAME'},
  {name: 'Wilderness areas', role: 'wilderness', url: `${FS}/EDW_Wilderness_01/MapServer/0`, fields: '*'},
  // closed to (elk) hunting
  {name: 'National Parks (closed to hunting)', role: 'closed', url: 'https://services1.arcgis.com/fBc8EJBxQRMcHlei/arcgis/rest/services/NPS_Land_Resources_Division_Boundary_and_Tract_Data_Service/FeatureServer/2', where: "UNIT_TYPE LIKE 'National Park%'", fields: 'UNIT_NAME,UNIT_TYPE'},
  {name: 'Montana elk closed / restricted areas', role: 'closed', url: 'https://fwp-gis.mt.gov/arcgis/rest/services/admbnd/huntingDistricts/MapServer/15', fields: 'DISTRICT,PORTIONNAME,PORTIONTYPE,COMMENTS',
    filter: a => attr(a, 'PORTIONTYPE') === 'C' || /closed/i.test(attr(a, 'COMMENTS') || '')},
  {name: 'Idaho areas closed to big game hunting', role: 'closed', url: `${IDFG.replace('/Hosted', '')}/Apps/HuntPlanner/MapServer/5`, fields: 'Closed_Are,Comments'},
  // hunting units (labels)
  {name: 'Montana elk hunting districts', role: 'unit', url: 'https://fwp-gis.mt.gov/arcgis/rest/services/admbnd/huntingDistricts/MapServer/11', fields: 'DISTRICT', label: a => `MT HD ${attr(a, 'DISTRICT')}`},
  {name: 'Idaho game management units', role: 'unit', url: `${IDFG.replace('/Hosted', '')}/Apps/QueryLayers/MapServer/1`, fields: 'NAME,Elk_Zone', label: a => `ID unit ${attr(a, 'NAME')}${attr(a, 'Elk_Zone') ? ' (' + attr(a, 'Elk_Zone') + ' elk zone)' : ''}`},
  // trails (hunting pressure). Motorized trails count like roads; others count less (Wisdom et al. 2018).
  {name: 'USFS trails', role: 'trail', url: `${FS}/EDW_TrailNFSPublish_01/MapServer/0`, fields: 'trail_name,terra_motorized,pack_saddle_managed,pack_saddle_accpt,pack_saddle_restricted', page: 2000, maxPages: 3, roleOf: a => attr(a, 'terra_motorized') === 'Y' ? 'mtrail' : 'trail'},
  {name: 'USFS motorized trails (MVUM)', role: 'mtrail', url: `${FS}/EDW_MVUM_02/MapServer/2`, fields: MVUM_FIELDS, page: 2000, roleOf: a => openOnDate(a) ? 'mtrail' : 'trail'},
  // disturbance: young burns and cuts grow elk forage
  {name: 'Wildfire perimeters 2000–2020', role: 'burn', url: 'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/InterAgencyFirePerimeterHistory_All_Years_View/FeatureServer/0',
    where: 'FIRE_YEAR_INT>=2000 AND FIRE_YEAR_INT<=2020', fields: 'FIRE_YEAR_INT,INCIDENT', page: 2000, maxPages: 2, year: a => +attr(a, 'FIRE_YEAR_INT'), label: a => attr(a, 'INCIDENT')},
  {name: 'Wildfire perimeters 2021–present', role: 'burn', url: 'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters/FeatureServer/0',
    where: "poly_FeatureCategory='Wildfire Final Fire Perimeter' AND attr_FireDiscoveryDateTime >= timestamp '2021-01-01 00:00:00'", fields: 'poly_IncidentName,attr_FireDiscoveryDateTime', page: 2000,
    year: a => new Date(+attr(a, 'attr_FireDiscoveryDateTime')).getUTCFullYear(), label: a => attr(a, 'poly_IncidentName')},
  {name: 'USFS timber harvest since 1990', role: 'harvest', url: `${FS}/EDW_TimberHarvest_01/MapServer/8`, where: "date_completed >= DATE '1990-01-01'", fields: 'date_completed,activity_name', page: 2000, maxPages: 2,
    year: a => new Date(+attr(a, 'date_completed')).getUTCFullYear(), label: a => attr(a, 'activity_name')}
];
const attr = (a, k) => { if (k in a) return a[k]; const lk = k.toLowerCase(); for (const x in a) if (x.toLowerCase() === lk) return a[x]; };
// NLCD 2021 land cover (WMS), colours as served -> class group
const NLCD_WMS = 'https://www.mrlc.gov/geoserver/mrlc_display/wms';
const NLCD = [
  [[71,107,160],'water'],[[209,222,248],'barren'],[[221,201,201],'open'],[[216,147,130],'dev'],[[237,0,0],'dev'],[[170,0,0],'dev'],
  [[178,173,163],'barren'],[[104,170,99],'cover'],[[28,99,48],'cover'],[[181,201,143],'cover'],[[204,186,124],'forage'],
  [[226,226,193],'forage'],[[220,217,57],'forage'],[[170,112,40],'forage'],[[186,216,234],'cover'],[[112,163,186],'wetmeadow']
];

const FACTORS = [
  {id: 'slope', name: 'Slope', w: 1},
  {id: 'elev', name: 'Elevation', w: 0.8},
  {id: 'aspect', name: 'Aspect', w: 0.6},
  {id: 'terrain', name: 'Terrain', w: 0.4},
  {id: 'water', name: 'Water', w: 0.9},
  {id: 'food', name: 'Food & cover', w: 1},
  {id: 'remote', name: 'Remoteness', w: 1.2},
  {id: 'security', name: 'Security cover', w: 1},
  {id: 'landform', name: 'Benches, saddles, finger ridges', w: 1, evidence: true},
  {id: 'evid', name: 'Sightings', w: 1, evidence: true},
  {id: 'range', name: 'Agency ranges', w: 1, evidence: true},
  {id: 'wallow', name: 'Wallows (rut)', w: 1, evidence: true},
  {id: 'calving', name: 'Calving-ground link (rut)', w: 1, evidence: true},
  {id: 'harvest', name: 'District harvest (MT)', w: 0.5, evidence: true}
];
const SEASONS = {
  all: {months: '', aspect: 0, pref: 180},
  // September rut. Summer (Jul–Aug) and October sightings count at 60%. May–June (calving) sightings count at 35% × the
  // calving-ground slider: female range fidelity supports it, but many migratory cows calve below their summer/rut range.
  rut: {months: '5,6,7,8,9,10', mw: {9: 1, 10: 0.6, 7: 0.6, 8: 0.6, 5: 0.35, 6: 0.35}, calvingMonths: [5, 6], aspect: 0.15, pref: 20},
  // winter: elk drop low onto open shrub/grass slopes, often near roads and fields; back-country factors matter less
  winter: {months: '11,12,1,2,3', aspect: 0.5, pref: 202, profile: {remote: 0.3, security: 0.3, landform: 0.3}, relElev: 'low', food: 'forage'},
  calving: {months: '5,6', aspect: 0.3, pref: 170},
  summer: {months: '7,8', aspect: 0.35, pref: 30}
};

// =================== Helpers ===================
function store0(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const wait = ms => new Promise(r => setTimeout(r, ms));
const COMPASS = ['N','NE','E','SE','S','SW','W','NW'];
const fmtMi = m => m == null || !isFinite(m) ? '—' : (m / MI < 0.1 ? Math.round(m * FT) + ' ft' : (m / MI).toFixed(m / MI < 10 ? 1 : 0) + ' mi');
const fmtFt = m => isFinite(m) ? Math.round(m * FT).toLocaleString() + ' ft' : '—';

async function fetchJSON(url, opts = {}, tries = 4, timeoutMs = 30000) {
  for (let i = 0; ; i++) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeoutMs);
    const r = await fetch(url, {...opts, signal: ctl.signal}).catch(() => null);
    clearTimeout(t);
    if (!r && ctl.signal.aborted && i >= 1) throw new Error('timed out');
    if (r && r.ok) return r.json();
    const retry = !r || r.status === 429 || r.status >= 500;
    if (!retry || i >= tries - 1) throw new Error(r ? 'HTTP ' + r.status : 'network error');
    await wait((+r?.headers.get('Retry-After') || 0) * 1000 || 800 * 2 ** i);
  }
}

// =================== Map ===================
$('y1').value = new Date().getFullYear();
const map = L.map('map').setView([45.0, -110.6], 11);
const bases = {
  topo: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {maxZoom: 17, attribution: 'Map © <a href="https://opentopomap.org">OpenTopoMap</a>, © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'}),
  sat: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {maxZoom: 19, attribution: 'Imagery © Esri'}),
  street: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'})
};
let base = bases.topo.addTo(map);
let heat = null;
const ptLayer = L.layerGroup(), featLayer = L.layerGroup();
map.attributionControl.addAttribution('Elevation: <a href="https://registry.opendata.aws/terrain-tiles/">AWS Terrain Tiles</a> · Sightings: <a href="https://www.gbif.org">GBIF</a>');

let season = 'rut', G = null, runId = 0;

// =================== Weight sliders ===================
const weights = {};
function buildWeights() {
  $('weights').innerHTML = FACTORS.map(f => `<div class="w"><label for="w-${f.id}">${esc(f.name)}</label><input type="range" id="w-${f.id}" min="0" max="2" step="0.1" value="${f.w}"><output id="o-${f.id}">${f.w.toFixed(1)}</output></div>`).join('');
  for (const f of FACTORS) {
    weights[f.id] = f.w;
    $('w-' + f.id).oninput = e => { weights[f.id] = +e.target.value; $('o-' + f.id).textContent = (+e.target.value).toFixed(1); if (f.id === 'calving' && G) G.needEvidence = true; rescoreSoon(); };
  }
}
buildWeights();
$('reset').onclick = () => { buildWeights(); rescore(); };
let rsT = 0; const rescoreSoon = () => { clearTimeout(rsT); rsT = setTimeout(rescore, 120); };

// =================== UI wiring ===================
$('loc').onchange = e => {
  if (!e.target.value) return;
  const [la, lo, z] = e.target.value.split(',').map(Number);
  map.once('moveend', search); map.setView([la, lo], z);
};
$('season').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  for (const x of $('season').children) x.setAttribute('aria-pressed', x === b);
  season = b.dataset.s; search();
};
$('base').onchange = e => { map.removeLayer(base); base = bases[e.target.value].addTo(map); base.bringToBack(); };
$('mode').onchange = rescore;
$('land').onchange = rescore;
const prefs = store0('elkPrefs', {});
if (prefs.travel) $('travel').value = prefs.travel; if (prefs.maxmi) $('maxmi').value = prefs.maxmi; if (prefs.mode) $('mode').value = prefs.mode;
const savePrefs = () => { try { localStorage.setItem('elkPrefs', JSON.stringify({travel: $('travel').value, maxmi: $('maxmi').value, mode: $('mode').value})); } catch {} };
$('travel').onchange = () => { $('maxmi').value = $('travel').value === 'horse' ? 15 : 6; savePrefs(); if (G) { computeTravel(G); rescore(); } };
$('maxmi').onchange = () => { savePrefs(); rescore(); };
$('mode').addEventListener('change', savePrefs);
$('hot').onchange = rescore;
$('reach').onchange = () => { if (G) { buildEvidence(G); rescore(); } };
$('pts').onchange = e => e.target.checked ? ptLayer.addTo(map) : map.removeLayer(ptLayer);
$('feat').onchange = e => e.target.checked ? featLayer.addTo(map) : map.removeLayer(featLayer);
let lfLayer = null;
function drawLandforms() {
  if (lfLayer) { map.removeLayer(lfLayer); lfLayer = null; }
  $('lflegend').hidden = !$('lfs').checked;
  const g = G; if (!$('lfs').checked || !g || !g.lf) return;
  const c = document.createElement('canvas'); c.width = g.W; c.height = g.H;
  const x = c.getContext('2d'), img = x.createImageData(g.W, g.H);
  for (let j = 0; j < g.H; j++) for (let i = 0; i < g.W; i++) {
    const v = g.lf[(j + g.P) * g.GW + i + g.P]; if (!v) continue;
    const o = (j * g.W + i) * 4, cc = LF_COLOR[v]; img.data[o] = cc[0]; img.data[o + 1] = cc[1]; img.data[o + 2] = cc[2]; img.data[o + 3] = 200;
  }
  x.putImageData(img, 0, 0);
  lfLayer = L.imageOverlay(c.toDataURL(), g.view, {interactive: false, className: 'lf'}).addTo(map);
}
$('lfs').onchange = drawLandforms;
$('y0').onchange = $('y1').onchange = search;
$('go').onclick = search;
map.on('click', e => { if (G) inspect(e.latlng); });

function setStatus(msg, frac, html) {
  $('status')[html ? 'innerHTML' : 'textContent'] = msg;
  if (frac != null) $('prog').style.width = Math.round(clamp(frac, 0, 1) * 100) + '%';
}
const sources = [];
function srcStatus(name, state, note) {
  let s = sources.find(x => x.name === name);
  if (!s) sources.push(s = {name});
  s.state = state; s.note = note || '';
  $('sources').innerHTML = sources.map(x => `<li><span class="${x.state}">${x.state === 'ok' ? '✓' : x.state === 'bad' ? '✕' : '…'}</span><span>${esc(x.name)}</span><span>${esc(x.note)}</span></li>`).join('');
}

// =================== Grid ===================
function makeGrid() {
  const z = map.getZoom(), size = map.getSize(), p0 = map.getPixelBounds().min;
  const lat = map.getCenter().lat;
  const mpc = 156543.03392 * Math.cos(lat * Math.PI / 180) / 2 ** z * CELL;
  const P = Math.min(120, Math.ceil(3600 / mpc));      // pad so roads just off-screen still count
  const W = Math.ceil(size.x / CELL), H = Math.ceil(size.y / CELL);
  const GW = W + 2 * P, GH = H + 2 * P;
  const origin = L.point(p0.x - P * CELL, p0.y - P * CELL);
  const nw = map.unproject(origin, z), se = map.unproject(origin.add([GW * CELL, GH * CELL]), z);
  const vnw = map.unproject(p0, z), vse = map.unproject(p0.add([W * CELL, H * CELL]), z);
  return {z, mpc, P, W, H, GW, GH, N: GW * GH, origin, bbox: {s: se.lat, w: nw.lng, n: nw.lat, e: se.lng},
    view: L.latLngBounds(vse, vnw), degPerCell: (se.lng - nw.lng) / GW, recs: [], feats: {}};
}
const toCell = (g, lat, lng) => { const p = map.project([lat, lng], g.z); return [(p.x - g.origin.x) / CELL, (p.y - g.origin.y) / CELL]; };
const cellLL = (g, i, j) => map.unproject(g.origin.add([(i + 0.5) * CELL, (j + 0.5) * CELL]), g.z);

// =================== Search pipeline ===================
async function search() {
  const id = ++runId;
  if (map.getZoom() < MIN_ZOOM) { setStatus('Zoom in a little more (to about a 40-mile-wide view) to score habitat.', 0); return; }
  const g = makeGrid();
  sources.length = 0; $('sources').innerHTML = '';
  setStatus('Loading terrain, sightings, roads, water and vegetation…', 0.05);
  let done = 0;
  addLocalData(g);
  const tasks = [loadDEM(g), loadGBIF(g), loadNLCD(g), loadOverpass(g), ...ARCGIS.map(s => loadArcGIS(g, s))];
  const tick = () => { done++; if (id === runId) setStatus(`Loading data… ${done} of ${tasks.length} sources`, 0.05 + 0.85 * done / tasks.length); };
  // score with whatever has arrived after 45 s; slow servers are listed as skipped
  let timedOut = false;
  await Promise.race([Promise.allSettled(tasks.map(t => t.then(tick, tick))), wait(45000).then(() => { timedOut = true; })]);
  g.skipped = timedOut ? tasks.length - done : 0;
  if (id !== runId) return;
  setStatus('Scoring…', 0.95);
  await wait(10);
  buildRasters(g);
  buildEvidence(g);
  G = g; window.elkDebug = {g, rangeStrength, attr, toCell};
  rescore();
  drawOverlays(g);
  drawLandforms();
}

// ---------- Elevation (Terrarium PNG tiles) ----------
async function loadDEM(g) {
  const ze = clamp(g.z - 1, 5, 13), sc = 2 ** (ze - g.z);
  const x0 = Math.floor(g.origin.x * sc / 256), y0 = Math.floor(g.origin.y * sc / 256);
  const x1 = Math.floor((g.origin.x + g.GW * CELL) * sc / 256), y1 = Math.floor((g.origin.y + g.GH * CELL) * sc / 256);
  const tiles = new Map(), jobs = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) jobs.push(loadImg(`${DEM}/${ze}/${x}/${y}.png`).then(d => tiles.set(x + ':' + y, d)).catch(() => {}));
  await Promise.all(jobs);
  const elev = new Float32Array(g.N).fill(NaN);
  for (let j = 0; j < g.GH; j++) for (let i = 0; i < g.GW; i++) {
    const px = (g.origin.x + (i + .5) * CELL) * sc, py = (g.origin.y + (j + .5) * CELL) * sc;
    const t = tiles.get(Math.floor(px / 256) + ':' + Math.floor(py / 256)); if (!t) continue;
    const k = ((Math.floor(py) & 255) * 256 + (Math.floor(px) & 255)) * 4;
    elev[j * g.GW + i] = t[k] * 256 + t[k + 1] + t[k + 2] / 256 - 32768;
  }
  if (tiles.size) g.elev = elev;
  srcStatus('Elevation (AWS Terrain Tiles)', tiles.size ? 'ok' : 'bad', tiles.size ? `${tiles.size} tiles` : 'unavailable');
}
function loadImg(url) {
  return new Promise((res, rej) => {
    const im = new Image(); im.crossOrigin = 'anonymous';
    im.onload = () => { const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d'); x.drawImage(im, 0, 0); res(x.getImageData(0, 0, 256, 256).data); };
    im.onerror = rej; setTimeout(() => rej(new Error('timed out')), 30000); im.src = url;
  });
}

// ---------- NLCD land cover (one WMS image aligned to the grid) ----------
async function loadNLCD(g) {
  const C = 2 * Math.PI * 6378137, m = C / (256 * 2 ** g.z);
  const x0 = g.origin.x * m - C / 2, y1 = C / 2 - g.origin.y * m, x1 = x0 + g.GW * CELL * m, y0 = y1 - g.GH * CELL * m;
  const url = `${NLCD_WMS}?service=WMS&version=1.1.1&request=GetMap&layers=NLCD_2021_Land_Cover_L48&styles=&srs=EPSG:3857&bbox=${x0},${y0},${x1},${y1}&width=${g.GW}&height=${g.GH}&format=image/png&transparent=true`;
  try {
    const d = await new Promise((res, rej) => {
      const im = new Image(); im.crossOrigin = 'anonymous';
      im.onload = () => { const c = document.createElement('canvas'); c.width = g.GW; c.height = g.GH; const x = c.getContext('2d'); x.drawImage(im, 0, 0, g.GW, g.GH); res(x.getImageData(0, 0, g.GW, g.GH).data); };
      im.onerror = () => rej(new Error('unavailable')); setTimeout(() => rej(new Error('timed out')), 40000); im.src = url;
    });
    const lc = {}, cache = new Map();
    for (const [, grp] of NLCD) lc[grp] ||= new Float32Array(g.N);
    let n = 0;
    for (let k = 0; k < g.N; k++) {
      if (d[k * 4 + 3] < 128) continue;
      const key = (d[k * 4] << 16) | (d[k * 4 + 1] << 8) | d[k * 4 + 2];
      let grp = cache.get(key);
      if (grp === undefined) { let bd = Infinity; for (const [c, gname] of NLCD) { const dd = (c[0] - d[k * 4]) ** 2 + (c[1] - d[k * 4 + 1]) ** 2 + (c[2] - d[k * 4 + 2]) ** 2; if (dd < bd) { bd = dd; grp = gname; } } cache.set(key, grp); }
      lc[grp][k] = 1; n++;
    }
    if (n < g.N * 0.2) throw new Error('outside coverage (lower 48 only)');
    g.lc = lc;
    srcStatus('NLCD 2021 land cover', 'ok', 'timber, grass, shrub, developed');
  } catch (e) { srcStatus('NLCD 2021 land cover', 'bad', e.message); }
}

// ---------- GBIF sightings ----------
async function loadGBIF(g) {
  const [a, b] = [parseInt($('y0').value) || 1900, parseInt($('y1').value) || new Date().getFullYear()].sort((x, y) => x - y);
  const q = offset => {
    const p = new URLSearchParams({taxonKey: TAXON, hasCoordinate: true, hasGeospatialIssue: false, occurrenceStatus: 'PRESENT',
      decimalLatitude: `${g.bbox.s.toFixed(4)},${g.bbox.n.toFixed(4)}`, decimalLongitude: `${g.bbox.w.toFixed(4)},${g.bbox.e.toFixed(4)}`,
      year: `${a},${b}`, limit: 300, offset});
    const m = SEASONS[season].months; if (m) for (const x of m.split(',')) p.append('month', x);
    return fetchJSON(`${GBIF}?${p}`);
  };
  try {
    const first = await q(0), want = Math.min(first.count, GBIF_CAP), got = first.results.slice();
    for (let o = 300; o < want; o += 600) {
      const pages = await Promise.allSettled([q(o), o + 300 < want ? q(o + 300) : null].filter(Boolean));
      for (const p of pages) if (p.status === 'fulfilled') got.push(...p.value.results);
    }
    const now = new Date().getFullYear();
    g.recs = got.filter(r => r.decimalLatitude != null && !(r.coordinateUncertaintyInMeters > 5000)).map(r => {
      const machine = r.basisOfRecord === 'MACHINE_OBSERVATION';
      const verified = machine || ['PRESERVED_SPECIMEN', 'MATERIAL_SAMPLE'].includes(r.basisOfRecord) || r.datasetKey === INAT_DATASET || /verified/i.test(r.identificationVerificationStatus || '');
      const kind = (machine ? 'Collar / camera' : verified ? 'Verified' : 'Unverified') + (season === 'rut' && (r.month === 5 || r.month === 6) ? ' (calving season)' : season === 'rut' && (r.month === 7 || r.month === 8) ? ' (summer)' : '');
      const conf = machine ? 1.5 : verified ? 1 : 0.5;
      const age = r.year ? Math.max(0, now - r.year) : 10;
      return {lat: r.decimalLatitude, lng: r.decimalLongitude, date: (r.eventDate || '').slice(0, 10), kind,
        w: conf * (0.5 + 0.5 * Math.exp(-age / 8)), month: r.month, unc: r.coordinateUncertaintyInMeters || 0,
        place: cleanPlace(r.locality || r.verbatimLocality || (r.county ? r.county + ' County' : '') || r.stateProvince),
        url: r.references || `https://www.gbif.org/occurrence/${r.key}`};
    });
    srcStatus('Elk sightings (GBIF)', 'ok', `${g.recs.length.toLocaleString()}${first.count > GBIF_CAP ? ' of ' + first.count.toLocaleString() : ''}`);
  } catch (e) { srcStatus('Elk sightings (GBIF)', 'bad', e.message); }
}
function cleanPlace(t) {
  return String(t || '').replace(/Comté de ([^,]+)/g, '$1 County').replace(/,?\s*(USA|US|United States( of America)?|États-Unis|Canada)\s*$/i, '').replace(/\bUS-([A-Z]{2})\b/g, '$1').replace(/\s+\d{5}(-\d{4})?\b/g, '').replace(/\s{2,}/g, ' ').trim()
    .split(/\s*,\s*/).filter((x, i, a) => x && a.indexOf(x) === i).join(', ');
}

// ---------- OpenStreetMap (vegetation, water, roads, trailheads, development) ----------
async function loadOverpass(g) {
  const b = g.bbox, bb = `${b.s.toFixed(5)},${b.w.toFixed(5)},${b.n.toFixed(5)},${b.e.toFixed(5)}`;
  const q = `[out:json][timeout:60][bbox:${bb}];(
    way["natural"~"^(wood|grassland|heath|scrub|water|wetland|bare_rock|scree|glacier)$"];
    relation["natural"~"^(wood|grassland|heath|scrub|water|wetland)$"];
    way["landuse"~"^(forest|meadow|grass|farmland|orchard|residential|commercial|industrial|retail|quarry)$"];
    relation["landuse"~"^(forest|meadow)$"];
    way["waterway"~"^(river|stream|canal)$"];
    node["natural"="spring"];node["man_made"~"^(water_tank|water_well)$"];node["amenity"="watering_place"];
    way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|service|track)$"];
    node["highway"="trailhead"];);out geom qt;`;
  for (const url of OVERPASS) {
    try {
      const d = await fetchJSON(url, {method: 'POST', body: 'data=' + encodeURIComponent(q), headers: {'Content-Type': 'application/x-www-form-urlencoded'}}, 2);
      const add = (role, f) => (g.feats[role] ||= []).push(f);
      for (const e of d.elements) {
        const t = e.tags || {}, geo = osmGeom(e); if (!geo) continue;
        const nat = t.natural, lu = t.landuse;
        geo.src = 'OpenStreetMap';
        if (t.highway === 'trailhead') add('trailhead', geo);
        else if (t.highway) add('road', geo);
        else if (t.waterway || nat === 'spring' || t.man_made || t.amenity === 'watering_place' || nat === 'wetland') add('water', geo);
        else if (nat === 'water') { add('water', geo); add('waterbody', geo); }
        else if (nat === 'wood' || lu === 'forest') add('cover', geo);
        else if (['grassland', 'heath', 'scrub'].includes(nat) || ['meadow', 'grass', 'farmland', 'orchard'].includes(lu)) add('forage', geo);
        else if (['bare_rock', 'scree', 'glacier'].includes(nat)) add('barren', geo);
        else if (lu) add('dev', geo);
      }
      srcStatus('OpenStreetMap (roads, water, vegetation)', 'ok', `${d.elements.length.toLocaleString()} features`);
      return;
    } catch (e) { /* try next mirror */ }
  }
  srcStatus('OpenStreetMap (roads, water, vegetation)', 'bad', 'unavailable');
}
function osmGeom(e) {
  if (e.type === 'node') return {kind: 'point', pts: [[e.lat, e.lon]]};
  if (e.type === 'way' && e.geometry) {
    const ring = e.geometry.filter(Boolean).map(p => [p.lat, p.lon]);
    const t = e.tags || {}, closed = ring.length > 3 && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1];
    return {kind: closed && !t.highway && !t.waterway ? 'poly' : 'line', rings: [ring]};
  }
  if (e.type === 'relation' && e.members) {
    const segs = e.members.filter(m => m.type === 'way' && m.geometry).map(m => m.geometry.filter(Boolean).map(p => [p.lat, p.lon]));
    const rings = stitch(segs); return rings.length ? {kind: 'poly', rings} : null;
  }
  return null;
}
function stitch(segs) {
  const key = p => p[0].toFixed(7) + ',' + p[1].toFixed(7), out = [], pool = segs.filter(s => s.length > 1);
  while (pool.length) {
    let ring = pool.pop().slice(), grew = true;
    while (grew && key(ring[0]) !== key(ring.at(-1))) {
      grew = false;
      for (let i = 0; i < pool.length; i++) {
        const s = pool[i], end = key(ring.at(-1));
        if (key(s[0]) === end) ring = ring.concat(s.slice(1));
        else if (key(s.at(-1)) === end) ring = ring.concat(s.slice().reverse().slice(1));
        else continue;
        pool.splice(i, 1); grew = true; break;
      }
    }
    out.push(ring);
  }
  return out;
}

// ---------- ArcGIS feature layers ----------
async function loadArcGIS(g, src) {
  srcStatus(src.name, 'wait', 'loading…');
  const b = g.bbox, out = [];
  const params = new URLSearchParams({
    where: src.where || '1=1', geometry: `${b.w},${b.s},${b.e},${b.n}`, geometryType: 'esriGeometryEnvelope', inSR: 4326, outSR: 4326,
    spatialRel: 'esriSpatialRelIntersects', outFields: src.fields || '*', returnGeometry: true, f: 'json'
  });
  if (src.kind !== 'point') params.set('maxAllowableOffset', (g.degPerCell / 2).toPrecision(3));
  if (src.page) params.set('resultRecordCount', src.page);
  try {
    const get = async off => {
      const pp = new URLSearchParams(params); if (src.page) pp.set('resultOffset', off);
      const d = await fetchJSON(`${src.url}/query?${pp}`, {}, 3);
      if (d.error) throw new Error(d.error.message || 'service error');
      return d;
    };
    // first page, then any further pages in parallel (deep offsets are slow on some servers)
    const first = await get(0), pages = [first];
    if (src.page && first.exceededTransferLimit && (first.features || []).length) {
      const n = first.features.length, more = [];
      for (let i = 1; i < (src.maxPages || 4); i++) more.push(get(i * n).catch(() => null));
      pages.push(...(await Promise.all(more)).filter(Boolean));
    }
    for (const d of pages) {
      const fs = d.features || [];
      for (const f of fs) {
        const geo = esriGeom(f.geometry); if (!geo) continue;
        geo.attrs = f.attributes || {};
        if (src.filter && !src.filter(geo.attrs)) continue;
        if (src.role === 'range') { geo.season = src.season ? src.season(geo.attrs) : 'general'; geo.strength = src.strength || 1; }
        if (src.year) geo.year = src.year(geo.attrs);
        if (src.label) geo.label = src.label(geo.attrs);
        geo.src = src.name; geo.role = src.roleOf ? src.roleOf(geo.attrs) : src.role; out.push(geo);
        for (const extra of [].concat((src.also && src.also(geo.attrs)) || [])) (g.feats[extra] ||= []).push(geo);
      }
    }
    for (const f of out) (g.feats[f.role] ||= []).push(f);
    if (src.role === 'public') g.loadedPublic = true;
    srcStatus(src.name, 'ok', `${out.length.toLocaleString()} features`);
  } catch (e) { srcStatus(src.name, 'bad', e.message); }
}
function esriGeom(gm) {
  if (!gm) return null;
  if (gm.x != null) return {kind: 'point', pts: [[gm.y, gm.x]]};
  if (gm.points) return {kind: 'point', pts: gm.points.map(p => [p[1], p[0]])};
  if (gm.paths) return {kind: 'line', rings: gm.paths.map(r => r.map(p => [p[1], p[0]]))};
  if (gm.rings) return {kind: 'poly', rings: gm.rings.map(r => r.map(p => [p[1], p[0]]))};
  return null;
}

// =================== Rasters ===================
function raster(g, feats, opts = {}) {
  const c = document.createElement('canvas'); c.width = g.GW; c.height = g.GH;
  const x = c.getContext('2d');
  x.fillStyle = x.strokeStyle = '#fff'; x.lineWidth = 1;
  if (opts.max) x.globalCompositeOperation = 'lighten';
  for (const f of feats || []) {
    if (opts.value) { const v = Math.round(255 * opts.value(f)); x.fillStyle = x.strokeStyle = `rgb(${v},${v},${v})`; }
    if (f.kind === 'point') { for (const p of f.pts) { const [i, j] = toCell(g, p[0], p[1]); x.fillRect(Math.floor(i), Math.floor(j), 1, 1); } continue; }
    x.beginPath();
    for (const r of f.rings) r.forEach((p, k) => { const [i, j] = toCell(g, p[0], p[1]); k ? x.lineTo(i, j) : x.moveTo(i, j); });
    if (f.kind === 'poly') x.fill('evenodd'); else x.stroke();
  }
  const d = x.getImageData(0, 0, g.GW, g.GH).data, out = new Float32Array(g.N);
  for (let k = 0; k < g.N; k++) out[k] = d[k * 4] * d[k * 4 + 3] / 65025;   // weight by coverage: edge pixels are partly transparent
  return out;
}
// Chamfer distance transform from cells where mask > 0.3. Returns meters, or null if no sources.
function distance(g, mask) {
  const W = g.GW, H = g.GH, D = new Float32Array(g.N), INF = 1e9, b = Math.SQRT2;
  let any = false;
  for (let k = 0; k < g.N; k++) { D[k] = mask[k] > 0.3 ? 0 : INF; if (!D[k]) any = true; }
  if (!any) return null;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i; let v = D[k];
    if (i > 0) v = Math.min(v, D[k - 1] + 1);
    if (j > 0) { v = Math.min(v, D[k - W] + 1); if (i > 0) v = Math.min(v, D[k - W - 1] + b); if (i < W - 1) v = Math.min(v, D[k - W + 1] + b); }
    D[k] = v;
  }
  for (let j = H - 1; j >= 0; j--) for (let i = W - 1; i >= 0; i--) {
    const k = j * W + i; let v = D[k];
    if (i < W - 1) v = Math.min(v, D[k + 1] + 1);
    if (j < H - 1) { v = Math.min(v, D[k + W] + 1); if (i < W - 1) v = Math.min(v, D[k + W + 1] + b); if (i > 0) v = Math.min(v, D[k + W - 1] + b); }
    D[k] = v;
  }
  for (let k = 0; k < g.N; k++) D[k] *= g.mpc;
  return D;
}

function buildRasters(g) {
  const W = g.GW, H = g.GH, F = g.feats;
  if (g.elev) {
    g.slope = new Float32Array(g.N).fill(NaN); g.aspect = new Float32Array(g.N).fill(NaN); g.relief = new Float32Array(g.N).fill(NaN);
    const e = g.elev, d = g.mpc;
    for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) {
      const k = j * W + i, z = o => e[k + o];
      const a1 = z(-W - 1), a2 = z(-W), a3 = z(-W + 1), b1 = z(-1), b3 = z(1), c1 = z(W - 1), c2 = z(W), c3 = z(W + 1);
      const dzdx = ((a3 + 2 * b3 + c3) - (a1 + 2 * b1 + c1)) / (8 * d);   // east
      const dzdn = ((a1 + 2 * a2 + a3) - (c1 + 2 * c2 + c3)) / (8 * d);   // north
      if (!isFinite(dzdx + dzdn)) continue;
      g.slope[k] = Math.atan(Math.hypot(dzdx, dzdn)) * 180 / Math.PI;
      g.aspect[k] = (Math.atan2(-dzdx, -dzdn) * 180 / Math.PI + 360) % 360;  // compass direction the slope faces
    }
    // local relief over ~1 km window, computed on a 2-cell lattice
    const R = Math.max(1, Math.round(500 / d)), st = Math.max(1, R >> 2);
    for (let j = 0; j < H; j += 2) for (let i = 0; i < W; i += 2) {
      let mn = Infinity, mx = -Infinity;
      for (let y = Math.max(0, j - R); y <= Math.min(H - 1, j + R); y += st) for (let x = Math.max(0, i - R); x <= Math.min(W - 1, i + R); x += st) { const v = e[y * W + x]; if (v < mn) mn = v; if (v > mx) mx = v; }
      for (let y = j; y < Math.min(H, j + 2); y++) for (let x = i; x < Math.min(W, i + 2); x++) g.relief[y * W + x] = mx - mn;
    }
  }
  const has = r => F[r] && F[r].length, lc = g.lc;
  const mask = (role, ...extra) => {   // OSM/ArcGIS features merged with NLCD classes; null when nothing at all
    const parts = extra.filter(Boolean); if (has(role)) parts.push(raster(g, F[role]));
    if (!parts.length) return null;
    const m = parts[0].slice(); for (const p of parts.slice(1)) for (let k = 0; k < g.N; k++) if (p[k] > m[k]) m[k] = p[k];
    return m;
  };
  const any = m => m && m.some(v => v > 0.3) ? m : null;
  const wm = mask('water', lc?.water, lc?.wetmeadow);
  g.dWater = wm ? distance(g, wm) : null;
  g.waterbody = mask('waterbody', lc?.water);
  // pressure: open roads, motorized trails and trailheads; non-motorized trails separately
  const openMotor = (F.road || []).concat(F.mtrail || []), access = openMotor.concat(F.trailhead || []);
  g.dAccess = access.length ? distance(g, raster(g, access)) : null;
  g.dOpenRoad = openMotor.length ? distance(g, raster(g, openMotor)) : null;
  g.dTrail = has('trail') ? distance(g, raster(g, F.trail)) : null;
  // vegetation: NLCD when available (consistent everywhere), otherwise OpenStreetMap
  const fm = lc ? any(mask('', lc.forage, lc.wetmeadow)) : any(mask('forage'));
  const cm = lc ? any(lc.cover) : any(mask('cover'));
  g.dForage = fm ? distance(g, fm) : null;
  g.dCover = cm ? distance(g, cm) : null;
  g.dev = lc ? lc.dev : mask('dev');
  g.barren = lc ? lc.barren : mask('barren');
  // security cover (Hillis et al. 1991): timber blocks of 250+ acres at least 0.5 mi from open motorized routes
  g.dSecurity = null; g.secAcres = 0;
  if (cm && g.dOpenRoad) {
    const sec = new Uint8Array(g.N), seen = new Uint8Array(g.N), minCells = 1011714 / (g.mpc * g.mpc), st = [];
    for (let k = 0; k < g.N; k++) if (cm[k] > 0.3 && g.dOpenRoad[k] >= 805) sec[k] = 1;
    const keep = new Float32Array(g.N);
    for (let q0 = 0; q0 < g.N; q0++) {
      if (!sec[q0] || seen[q0]) continue;
      const comp = []; st.push(q0); seen[q0] = 1;
      while (st.length) { const q = st.pop(); comp.push(q); const i = q % W;
        for (const r of [q - 1, q + 1, q - W, q + W]) if (r >= 0 && r < g.N && sec[r] && !seen[r] && Math.abs((r % W) - i) <= 1) { seen[r] = 1; st.push(r); } }
      if (comp.length >= minCells) for (const q of comp) keep[q] = 1;
    }
    if (keep.some(v => v)) { g.dSecurity = distance(g, keep); g.security = keep; }
  }
  // young burns and timber cuts grow forage (Ruprecht et al. 2023; burn studies peak ~3–10 yr)
  const yr = new Date().getFullYear();
  const burnV = f => { const a = yr - f.year; return !(a >= 0) ? 0 : a < 1 ? 0.2 : a < 3 ? 0.6 : a <= 10 ? 1 : a <= 20 ? 1 - 0.07 * (a - 10) : a <= 30 ? 0.2 : 0; };
  const cutV = f => { const a = yr - f.year; return !(a >= 0) ? 0 : a < 3 ? 0.3 : a <= 25 ? 1 - Math.abs(a - 14) / 14 * 0.5 : a <= 33 ? 0.4 : 0; };
  const db = has('burn') ? raster(g, F.burn, {max: true, value: burnV}) : null, dc = has('harvest') ? raster(g, F.harvest, {max: true, value: cutV}) : null;
  g.disturb = db || dc ? (db && dc ? db.map((v, k) => Math.max(v, dc[k])) : db || dc) : null;
  // wallows: springs, seeps, marshes, wet meadows
  const wl = mask('wallow', lc?.wetmeadow); g.dWallow = any(wl) ? distance(g, wl) : null;
  // land: 1 open public, 0.6 restricted, 0.7 Block Management, 0 private / closed
  const pubVal = f => f.role === 'blockmgmt' ? 0.7 : ({OA: 1, RA: 0.6, UK: 0.8, XA: 0})[attr(f.attrs, 'Pub_Access')] ?? 0.8;
  const pubF = (F.public || []).concat(F.blockmgmt || []);
  g.publicV = pubF.length || g.loadedPublic ? raster(g, pubF, {max: true, value: pubVal}) : null;
  g.closed = has('closed') ? raster(g, F.closed) : null;
  g.wild = has('wilderness') ? raster(g, F.wilderness) : null;
  g.lf = null; if (g.elev) landforms(g);
  g.coverM = cm || null; g.openM = fm || null;
  // local timberline: 97th percentile elevation of timber cells; open ground well above it is alpine (no bedding cover)
  g.alpine = null; g.timberline = null;
  if (cm && g.elev) {
    const te = []; for (let k = 0; k < g.N; k++) if (cm[k] > 0.3 && isFinite(g.elev[k])) te.push(g.elev[k]);
    if (te.length >= 200) { te.sort((a, b) => a - b); g.timberline = te[Math.floor(0.97 * (te.length - 1))];
      const al = new Uint8Array(g.N); let n = 0; for (let k = 0; k < g.N; k++) if (!(cm[k] > 0.3) && g.elev[k] > g.timberline + 30) { al[k] = 1; n++; }
      if (n) g.alpine = al; }
  }
  // travel network: open roads + trailheads are start points; trails (incl. roads closed to vehicles) speed travel
  const roadsOpen = F.road || [], ths = F.trailhead || [];
  g.startM = roadsOpen.length || ths.length ? raster(g, roadsOpen.concat(ths)) : null;
  const tr = (F.trail || []).concat(F.mtrail || []);
  g.trailFoot = tr.length ? raster(g, tr) : null;
  const stockOK = f => { const a = f.attrs || {}, v = [attr(a, 'pack_saddle_managed'), attr(a, 'pack_saddle_accpt')].filter(x => x && x !== 'N/A');
    const rs = attr(a, 'pack_saddle_restricted'); return v.length > 0 || !(rs && rs !== 'N/A'); };
  const trH = tr.filter(stockOK);
  g.trailHorse = trH.length ? raster(g, trH) : null;
  computeTravel(g);
  rasterUnits(g);
  // percentile rank of elevation within the view (used when no local elevation band can be learned)
  if (g.elev) { const ev = []; for (let j = g.P; j < g.GH - g.P; j += 2) for (let i = g.P; i < g.GW - g.P; i += 2) { const v = g.elev[j * g.GW + i]; if (isFinite(v)) ev.push(v); }
    ev.sort((a, b) => a - b); g.elevRank = v => { let lo = 0, hi = ev.length; while (lo < hi) { const m = (lo + hi) >> 1; if (ev[m] < v) lo = m + 1; else hi = m; } return ev.length ? lo / ev.length : 0.5; }; }
  buildRange(g);
}
function buildRange(g) {
  const F = g.feats;
  g.range = F.range && F.range.length ? raster(g, F.range, {max: true, value: f => Math.min(1, rangeStrength(f.season) * (f.strength || 1))}) : null;
}
function rangeStrength(s) {
  if (season === 'all') return s === 'general' ? 0.35 : 0.5;
  if (season === 'rut' && s === 'calving') return 0.45 * weights.calving;   // calving-ground link, adjustable
  if (s === season) return 0.7;
  if (season === 'rut' && s === 'summer') return 0.6;
  if (s === 'migration') return 0.4;
  if (s === 'general') return 0.35;
  return 0.2;
}

// =================== Landforms: benches, saddles, long finger ridges ===================
// Window mean ignoring NaN, via summed-area tables.
function boxMean(g, a, R) {
  const W = g.GW, H = g.GH, W1 = W + 1, S = new Float64Array(W1 * (H + 1)), C = new Float64Array(W1 * (H + 1)), out = new Float32Array(g.N);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const v = a[j * W + i], ok = isFinite(v), q = (j + 1) * W1 + i + 1;
    S[q] = (ok ? v : 0) + S[q - 1] + S[q - W1] - S[q - W1 - 1];
    C[q] = (ok ? 1 : 0) + C[q - 1] + C[q - W1] - C[q - W1 - 1];
  }
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const x0 = Math.max(0, i - R), x1 = Math.min(W, i + R + 1), y0 = Math.max(0, j - R), y1 = Math.min(H, j + R + 1);
    const q = (A, y, x) => A[y * W1 + x], n = q(C, y1, x1) - q(C, y0, x1) - q(C, y1, x0) + q(C, y0, x0);
    out[j * W + i] = n ? (q(S, y1, x1) - q(S, y0, x1) - q(S, y1, x0) + q(S, y0, x0)) / n : NaN;
  }
  return out;
}
function landforms(g) {
  const W = g.GW, H = g.GH, d = g.mpc, N = g.N;
  const es = boxMean(g, g.elev, 1);                                   // lightly smoothed DEM
  const R1 = Math.max(1, Math.round(400 / d)), R2 = Math.max(2, Math.round(1500 / d));
  const m1 = boxMean(g, es, R1), m2 = boxMean(g, es, R2), slopeAround = boxMean(g, g.slope, Math.max(1, Math.round(500 / d)));
  const bench = new Uint8Array(N), saddle = new Uint8Array(N), spur = new Uint8Array(N);
  const k = Math.max(1, Math.round(300 / d)), h = Math.max(8, 0.03 * k * d);
  const E = (i, j) => es[j * W + i];
  for (let j = k; j < H - k; j++) for (let i = k; i < W - k; i++) {
    const q = j * W + i, v = es[q], sl = g.slope[q], rel = g.relief[q], t1 = v - m1[q], t2 = v - m2[q];
    if (!isFinite(v + sl + rel)) continue;
    // Bench: a flat shelf (< 12°) inside steep country (> 16° around it), neither ridge top nor draw bottom.
    if (sl < 12 && slopeAround[q] > 16 && Math.abs(t1) < Math.max(15, 0.08 * rel)) bench[q] = 1;
    // Saddle: lower than the ridge on both ends, higher than the ground off both sides.
    const pairs = [[E(i - k, j), E(i + k, j), E(i, j - k), E(i, j + k)], [E(i - k, j - k), E(i + k, j + k), E(i + k, j - k), E(i - k, j + k)]];
    for (const [a1, a2, b1, b2] of pairs) {
      if ((Math.min(a1, a2) - v > h && v - Math.max(b1, b2) > h) || (Math.min(b1, b2) - v > h && v - Math.max(a1, a2) > h)) { if (t2 > -0.15 * rel) saddle[q] = 1; }
    }
    // Finger ridge candidate: a local crest (high at ~400 m scale) that sits mid-slope at ~1.5 km scale (a spur, not the main crest).
    if (t1 > Math.max(6, 0.05 * rel) && t2 < 0.25 * rel && t2 > -0.35 * rel && sl >= 3 && sl <= 28) spur[q] = 1;
  }
  // keep only long, narrow spurs (≥ 1 km long, elongated)
  const finger = new Uint8Array(N), seen = new Uint8Array(N), stack = [];
  for (let q0 = 0; q0 < N; q0++) {
    if (!spur[q0] || seen[q0]) continue;
    const comp = []; stack.push(q0); seen[q0] = 1;
    while (stack.length) {
      const q = stack.pop(); comp.push(q); const i = q % W, j = (q / W) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const x = i + dx, y = j + dy, r = y * W + x;
        if (x >= 0 && y >= 0 && x < W && y < H && spur[r] && !seen[r]) { seen[r] = 1; stack.push(r); }
      }
    }
    let x0 = W, x1 = 0, y0 = H, y1 = 0;
    for (const q of comp) { const i = q % W, j = (q / W) | 0; x0 = Math.min(x0, i); x1 = Math.max(x1, i); y0 = Math.min(y0, j); y1 = Math.max(y1, j); }
    const len = Math.hypot(x1 - x0 + 1, y1 - y0 + 1) * d;
    if (len >= 1200 && comp.length >= 4 && (len / d) ** 2 / comp.length >= 4) for (const q of comp) finger[q] = 1;
  }
  // grow saddles a little (a saddle is a few hundred metres across), drop single-cell benches
  const grow = Math.max(1, Math.round(150 / d)), sad2 = new Uint8Array(N);
  for (let q = 0; q < N; q++) if (saddle[q]) { const i = q % W, j = (q / W) | 0;
    for (let y = Math.max(0, j - grow); y <= Math.min(H - 1, j + grow); y++) for (let x = Math.max(0, i - grow); x <= Math.min(W - 1, i + grow); x++) sad2[y * W + x] = 1; }
  for (let q = W; q < N - W; q++) if (bench[q] && !(bench[q - 1] || bench[q + 1] || bench[q - W] || bench[q + W])) bench[q] = 0;
  const lf = new Uint8Array(N);   // 0 none, 1 finger ridge, 2 bench, 3 saddle
  for (let q = 0; q < N; q++) lf[q] = sad2[q] ? 3 : bench[q] ? 2 : finger[q] ? 1 : 0;
  g.lf = lf;
  g.lfCount = [0, 0, 0, 0]; for (let j = g.P; j < g.GH - g.P; j++) for (let i = g.P; i < g.GW - g.P; i++) g.lfCount[lf[j * W + i]]++;
}
const LF_NAME = ['', 'Finger ridge', 'Bench', 'Saddle'], LF_VALUE = [0, 0.8, 0.9, 1], LF_COLOR = [null, [146, 64, 14], [21, 128, 61], [109, 40, 217]];

// Evidence (sightings + collar fixes) as a kernel density; learned elevation band
function monthWeight(m) {
  const S = SEASONS[season]; if (!m || !S.mw) return 1;
  return (S.mw[m] ?? 1) * (S.calvingMonths?.includes(m) ? weights.calving : 1);
}
function buildEvidence(g, opt = {}) {
  const sig = +$('reach').value, E = new Float32Array(g.N);
  const months = SEASONS[season].months ? SEASONS[season].months.split(',').map(Number) : null;
  const inSeason = m => !months || !m || months.includes(m);
  const pts = g.recs.filter(r => !opt.exclude || !opt.exclude.has(r)).map(r => ({lat: r.lat, lng: r.lng, w: r.w * monthWeight(r.month), unc: r.unc})).concat(
    (g.feats.collar || []).flatMap(f => f.pts.flatMap((p, i) => { const m = f.months?.[i]; return inSeason(m) ? [{lat: p[0], lng: p[1], w: 1.5 * monthWeight(m), unc: 0}] : []; })),
    opt.noSurvey ? [] : (g.feats.survey || []).flatMap(f => {
      const t = attr(f.attrs, 'surveydate'), m = t ? new Date(t).getUTCMonth() + 1 : null;
      if (!inSeason(m)) return [];
      return f.pts.map(p => ({lat: p[0], lng: p[1], w: 1.25 * monthWeight(m), unc: 0}));
    }));
  for (const r of pts) {
    const s = Math.max(Math.hypot(sig, Math.min(r.unc, 3000)), 1.2 * g.mpc) / g.mpc, rad = Math.ceil(3 * s), s2 = 2 * s * s;
    const [ci, cj] = toCell(g, r.lat, r.lng);
    for (let j = Math.max(0, Math.floor(cj - rad)); j <= Math.min(g.GH - 1, cj + rad); j++)
      for (let i = Math.max(0, Math.floor(ci - rad)); i <= Math.min(g.GW - 1, ci + rad); i++) {
        const d2 = (i + .5 - ci) ** 2 + (j + .5 - cj) ** 2; if (d2 <= rad * rad) E[j * g.GW + i] += r.w * Math.exp(-d2 / s2);
      }
  }
  g.E = E;
  g.band = null;
  if (g.elev) {
    const ev = [];
    for (const r of pts) { const [i, j] = toCell(g, r.lat, r.lng).map(Math.floor); if (i >= 0 && j >= 0 && i < g.GW && j < g.GH) { const v = g.elev[j * g.GW + i]; if (isFinite(v)) ev.push(v); } }
    if (ev.length >= 12) { ev.sort((a, b) => a - b); const q = p => ev[Math.floor(p * (ev.length - 1))]; g.band = [q(0.1), q(0.9), ev.length]; }
  }
}

// =================== Scoring ===================
function factorsAt(g, k) {
  const out = {}, S = SEASONS[season];
  const sl = g.slope?.[k];
  if (isFinite(sl)) out.slope = sl <= 15 ? 1 : sl <= 25 ? 1 - 0.04 * (sl - 15) : Math.max(0.1, 0.6 - (sl - 25) / 30);
  const el = g.elev?.[k];
  if (!g.band && S.relElev && g.elevRank && isFinite(el)) out.elev = 1 - 0.75 * g.elevRank(el);   // no local band: favour the lower part of the view
  if (g.band && isFinite(el)) { const [lo, hi] = g.band, s = Math.max(150, (hi - lo) / 2), d = el < lo ? lo - el : el > hi ? el - hi : 0; out.elev = Math.max(0.15, Math.exp(-0.5 * (d / s) ** 2)); }
  const asp = g.aspect?.[k];
  const hot = $('hot').checked, strength = hot ? 0.5 : S.aspect, prefA = hot ? 0 : S.pref;   // hot spell: north slopes and dark timber
  if (strength && isFinite(asp)) { const pref = g.view.getCenter().lat < 0 ? (prefA + 180) % 360 : prefA; out.aspect = 1 - strength * (1 - Math.cos((asp - pref) * Math.PI / 180)) / 2 * Math.min(1, sl / 8); }
  const rl = g.relief?.[k];
  if (isFinite(rl)) out.terrain = rl < 15 ? 0.65 + rl / 15 * 0.25 : rl <= 250 ? 1 : Math.max(0.5, 1 - (rl - 250) / 800);
  if (g.dWater) { const d = g.dWater[k]; out.water = d <= 400 ? 1 : 0.3 + 0.7 * Math.exp(-(d - 400) / 1200); }
  if (g.dForage || g.dCover) {
    const nf = g.dForage ? Math.exp(-g.dForage[k] / 500) : 0.6, nc = g.dCover ? Math.exp(-g.dCover[k] / 500) : 0.6;
    out.food = 0.25 + 0.75 * (hot ? nf ** 0.3 * nc ** 0.7 : S.food === 'forage' ? nf ** 0.85 * nc ** 0.15 : Math.sqrt(nf * nc));
    if (g.disturb) out.food = 1 - (1 - out.food) * (1 - 0.5 * g.disturb[k]);
    // feeding ground only pays if timber is within a few bounds (use of openings drops fast beyond ~150 m from cover)
    if (g.coverM && g.dCover && g.dForage && S.food !== 'forage') {
      const open = g.openM?.[k] > 0.3 || (g.disturb && g.disturb[k] > 0.5), cov = g.coverM[k] > 0.3;
      let fd = open ? 0.3 + 0.7 * Math.exp(-g.dCover[k] / 150) : cov ? 0.35 + 0.65 * Math.exp(-g.dForage[k] / 250) : 0.3;
      if (hot) fd = cov ? Math.max(fd, 0.7) : fd * 0.85;
      if (g.disturb) fd = 1 - (1 - fd) * (1 - 0.5 * g.disturb[k]);
      out.food = fd;
    }
  }
  // remoteness from motorized access: 0.35 at the road, 0.75 at 1.5 km, 1.0 at 2.8 km (Ranglack et al. 2017, SW Montana);
  // hiking/horse trails count about 40% as much (Wisdom et al. 2018)
  if (g.dAccess || g.dTrail) {
    const d = g.dAccess ? g.dAccess[k] : Infinity, fm = Math.min(1, 0.35 + 0.4 * Math.min(1, d / 1500) + 0.25 * clamp((d - 1500) / 1300, 0, 1));
    const ft = g.dTrail ? 0.6 + 0.4 * Math.min(1, g.dTrail[k] / 1000) : 1;
    out.remote = (g.dAccess ? fm : 1) * ft;
  }
  if (g.dSecurity) out.security = 0.55 + 0.45 * Math.exp(-g.dSecurity[k] / 600);
  return out;
}
function scoreAt(g, k, mode) {
  const f = factorsAt(g, k);
  let sw = 0, sl = 0;
  const prof = SEASONS[season].profile || {}, W = id => weights[id] * (prof[id] ?? 1);
  for (const F of FACTORS) if (!F.evidence && f[F.id] != null && W(F.id) > 0) { sw += W(F.id); sl += W(F.id) * Math.log(Math.max(0.05, f[F.id])); }
  let hab = sw ? Math.exp(sl / sw) : 0.5;
  if (g.dev && g.dev[k] > 0.5) hab *= 0.3;
  if (g.barren && g.barren[k] > 0.5) hab *= 0.5;
  if (g.alpine && g.alpine[k]) hab *= 0.75;   // open ground above local timberline: dawn/dusk feeding at best
  const dA = g.dAccess ? g.dAccess[k] : Infinity;
  // sightings cluster where people drive; within a mile of a road they count somewhat less
  const roadBias = mode === 'evidence' ? 1 : 0.55 + 0.45 * Math.min(1, dA / MI);
  const ev = 0.85 * (1 - Math.exp(-g.E[k] * weights.evid / 3)) * roadBias;   // ~3 weighted sightings nearby -> 54%; at most 85%
  const rg = g.range ? Math.min(0.95, g.range[k] * weights.range) : 0;
  // direct bonus for ground 2+ miles from any road or trailhead
  const rb = g.dAccess && dA >= 2 * MI ? Math.min(0.6, 0.35 * W('remote')) : 0;
  // terrain-feature bonus: saddles, benches and long finger ridges
  const lfk = g.lf ? g.lf[k] : 0, lb = lfk ? Math.min(0.6, 0.3 * W('landform') * LF_VALUE[lfk]) : 0;
  // rut wallows: springs, seeps, marshes and wet meadows within a few hundred metres
  const wb = season === 'rut' && g.dWallow ? Math.min(0.5, 0.25 * weights.wallow * Math.exp(-g.dWallow[k] / 350)) : 0;
  let s = mode === 'habitat' ? 1 - (1 - hab) * (1 - lb) * (1 - wb) : mode === 'evidence' ? 1 - (1 - ev) * (1 - rg) : 1 - (1 - 0.75 * hab) * (1 - ev) * (1 - rg) * (1 - rb) * (1 - lb) * (1 - wb);
  if (g.waterbody && g.waterbody[k] > 0.5) s = 0;
  const closed = g.closed && g.closed[k] > 0.5, pub = g.publicV ? g.publicV[k] : null, priv = pub != null && pub < 0.3;
  if (closed) s = 0;
  else if (priv && $('land').value === 'public') s *= 0.3;
  return {s, hab, ev, rg, rb, lb, lfk, wb, f, closed, pub, priv};
}

// =================== Render & rank ===================
function rescore() {
  const g = G; if (!g) return;
  if (g.needEvidence) { buildEvidence(g); buildRange(g); g.needEvidence = false; }
  const mode = $('mode').value, c = document.createElement('canvas'); c.width = g.W; c.height = g.H;
  const x = c.getContext('2d'), img = x.createImageData(g.W, g.H), S = new Float32Array(g.W * g.H);
  const ramp = [[253,230,138],[251,146,60],[220,38,38],[127,29,29]];
  if (['bedding', 'feeding', 'ambush'].includes(mode)) computeLayers(g);
  for (let j = 0; j < g.H; j++) for (let i = 0; i < g.W; i++) S[j * g.W + i] = finalScore(g, (j + g.P) * g.GW + (i + g.P), mode).s;
  // colour relative to this view: below the median is clear, the top 1% is darkest
  const sorted = Float32Array.from(S).sort(), pct = q => sorted[Math.floor(q * (sorted.length - 1))];
  const lo = Math.max(0.3, pct(0.5)), hi = Math.max(lo + 0.08, pct(0.99));
  g.scale = [lo, hi];
  for (let o = 0; o < S.length; o++) {
    const s = S[o], t = clamp((s - lo) / (hi - lo), 0, 1), seg = Math.min(2, Math.floor(t * 3)), u = t * 3 - seg, A = ramp[seg], B = ramp[seg + 1];
    img.data[o * 4] = A[0] + (B[0] - A[0]) * u; img.data[o * 4 + 1] = A[1] + (B[1] - A[1]) * u; img.data[o * 4 + 2] = A[2] + (B[2] - A[2]) * u;
    img.data[o * 4 + 3] = s < lo ? 0 : 50 + 160 * t;
  }
  x.putImageData(img, 0, 0);
  if (heat) map.removeLayer(heat);
  heat = L.imageOverlay(c.toDataURL(), g.view, {opacity: 0.85, interactive: false}).addTo(map);
  g.S = S;
  $('lg0').textContent = 'Score ' + Math.round(lo * 100); $('lg1').textContent = Math.round(hi * 100) + '+';
  rank(g);
  districtPanel(g);
  const notes = [];
  if (!g.band) notes.push('elevation preference skipped (fewer than 12 confirmed points here)');
  if (!g.dAccess) notes.push('no road or trailhead data, so remoteness is skipped');
  if (g.tDist) notes.push(`ground beyond ${$('maxmi').value} mi ${$('travel').value === 'horse' ? 'by horse' : 'on foot'} is faded`);
  else notes.push('no roads or trailheads found, so travel distance is skipped');
  if (g.skipped) notes.push(`${g.skipped} slow source${g.skipped > 1 ? 's' : ''} skipped (see Data sources)`);
  const used = [`${g.recs.length.toLocaleString()} sightings`];
  if ((g.feats.survey || []).length) used.push(`${g.feats.survey.length} agency survey points`);
  if (g.range) used.push('agency elk ranges');
  used.push('terrain'); if (g.lf) used.push(`${g.lfCount[3] ? 'saddles, ' : ''}${g.lfCount[2] ? 'benches, ' : ''}${g.lfCount[1] ? 'finger ridges, ' : ''}`.replace(/, $/, '') || 'landforms'); if (g.dWater) used.push('water'); if (g.lc) used.push('land cover'); if (g.dAccess) used.push('roads & trailheads');
  setStatus(`Scored from ${used.join(', ')}.${notes.length ? ' Note: ' + notes.join('; ') + '.' : ''} Click the map for a breakdown.`, 1, true);
}

function rank(g) {
  const idx = [];
  const floor = Math.max(0.2, g.scale ? g.scale[0] : 0.45);
  for (let k = 0; k < g.S.length; k++) if (g.S[k] >= floor) idx.push(k);
  idx.sort((a, b) => g.S[b] - g.S[a]);
  const R = Math.max(10, Math.round(1500 / g.mpc)), picks = [];
  for (const k of idx) {
    const i = k % g.W, j = (k / g.W) | 0;
    const kk = (j + g.P) * g.GW + (i + g.P);
    if (g.closed && g.closed[kk] > 0.5) continue;
    if ($('land').value === 'public' && g.publicV && g.publicV[kk] < 0.3) continue;
    if (g.tDist && !(g.tDist[kk] <= maxReach())) continue;
    if (picks.some(p => (p.i - i) ** 2 + (p.j - j) ** 2 < R * R)) continue;
    picks.push({i, j, s: g.S[k]}); if (picks.length >= 10) break;
  }
  g.picks = picks.map(p => {
    const ll = cellLL(g, p.i + g.P, p.j + g.P), k = (p.j + g.P) * g.GW + (p.i + g.P), sc = scoreAt(g, k, 'combined'), dead = deadEnd(g, k);
    let near = 0, best = {d: Infinity};
    for (const r of g.recs) { const d = map.distance([r.lat, r.lng], ll); if (d < MI) near++; if (d < best.d) best = {d, r}; }
    const name = best.d < 5 * MI && best.r.place ? (best.d < 0.75 * MI ? best.r.place : 'Near ' + best.r.place) : `${ll.lat.toFixed(3)}, ${ll.lng.toFixed(3)}`;
    const unit = lookup(g, 'unit', ll);
    return {ll, s: p.s, k, sc, near, name, unit: unit?.label || '', dead};
  });
  $('list').innerHTML = g.picks.length ? g.picks.map((p, n) => {
    const bits = [p.near ? `${p.near} sighting${p.near > 1 ? 's' : ''} within 1 mi` : 'none within 1 mi'];
    if (g.tDist) bits.push(`${fmtMi(g.tDist[p.k])} in (${fmtTime(g.tTime[p.k])} ${$('travel').value === 'horse' ? 'riding' : 'walking'})`);
    else if (g.dAccess) bits.push(fmtMi(g.dAccess[p.k]) + ' from road/trailhead');
    if (g.dWater) bits.push(fmtMi(g.dWater[p.k]) + ' to water');
    if (isFinite(g.elev?.[p.k])) bits.push(fmtFt(g.elev[p.k]));
    if (p.sc.lfk) bits.unshift(LF_NAME[p.sc.lfk]);
    if (p.unit) bits.unshift(p.unit);
    const hs = harvStats(districtCode(p.unit)); if (hs) bits.push(harvText(hs, true));
    const tags = []; if (p.sc.rb > 0) tags.push('2+ mi from roads'); if (p.sc.rg >= 0.1) tags.push('Agency elk range'); if (p.sc.ev < 0.1) tags.push('Unreported');
    if (g.security && g.security[p.k]) tags.push('Security cover'); if (p.sc.wb > 0.1) tags.push('Wallow nearby');
    if (g.wild && g.wild[p.k] > 0.5) tags.push('Wilderness'); if (p.dead) tags.push('Dead-end basin'); if (p.sc.pub != null && p.sc.pub > 0.65 && p.sc.pub < 0.75) tags.push('Block Management');
    if (p.sc.pub != null && p.sc.pub >= 0.55 && p.sc.pub < 0.65) tags.push('Restricted access');
    const tag = tags.map(t => `<span class="tag">${t}</span>`).join('');
    return `<li><button data-i="${n}"><span class="rank">${n + 1}</span><span><span class="where">${esc(p.name)}</span>${tag}<br><span class="meta">${esc(bits.join(' · '))}</span></span><span class="n">${Math.round(p.s * 100)}</span></button></li>`;
  }).join('') : '<li class="empty">Nothing scores highly here. Try another season, or move to a different area.</li>';
  $('list').onclick = e => {
    const b = e.target.closest('button[data-i]'); if (!b) return;
    const p = g.picks[+b.dataset.i];
    map.once('moveend', () => inspect(p.ll));
    map.setView(p.ll, Math.max(map.getZoom(), Math.min(g.z + 2, 15)));
  };
}

function inspect(ll) {
  const g = G, [ci, cj] = toCell(g, ll.lat, ll.lng).map(Math.floor);
  if (ci < g.P || cj < g.P || ci >= g.GW - g.P || cj >= g.GH - g.P) return;
  if (!g.bed) computeLayers(g);
  const k = cj * g.GW + ci, r = finalScore(g, k, $('mode').value), f = r.f;
  const line = (name, v, note) => v == null ? `<div class="fx"><span>${name}</span><span style="color:#a8a29e">not used</span><span></span></div>`
    : `<div class="fx"><span>${name}</span><i style="width:${Math.round(v * 100)}%"></i><span>${esc(note)}</span></div>`;
  const asp = g.aspect?.[k], sl = g.slope?.[k];
  const rows = [
    line('Slope', f.slope, isFinite(sl) ? Math.round(sl) + '°' : ''),
    line('Elevation', f.elev, fmtFt(g.elev?.[k])),
    line('Aspect', f.aspect, isFinite(asp) && sl > 3 ? COMPASS[Math.round(asp / 45) % 8] + '-facing' : 'flat'),
    line('Terrain', f.terrain, isFinite(g.relief?.[k]) ? Math.round(g.relief[k] * FT) + ' ft relief' : ''),
    line('Water', f.water, g.dWater ? fmtMi(g.dWater[k]) : ''),
    line('Food & cover', f.food, (g.dForage ? 'open ' + fmtMi(g.dForage[k]) : '') + (g.dCover ? ' / timber ' + fmtMi(g.dCover[k]) : '')),
    line('Remoteness', f.remote, (g.dAccess ? 'road ' + fmtMi(g.dAccess[k]) : '') + (g.dTrail ? ' / trail ' + fmtMi(g.dTrail[k]) : '')),
    line('Security cover', f.security, g.dSecurity ? (g.dSecurity[k] < 1 ? 'inside block' : fmtMi(g.dSecurity[k])) : '')
  ].join('');
  const land = landText(g, ll, r), unit = lookup(g, 'unit', ll), burn = lookup(g, 'burn', ll), cut = lookup(g, 'harvest', ll);
  const hs = harvStats(districtCode(unit?.label));
  const extra = [unit && esc(unit.label), hs && harvText(hs), burn && `Burned ${burn.year}${burn.label ? ' (' + esc(burn.label) + ')' : ''}`, cut && `Logged ${cut.year}`].filter(Boolean).join(' · ');
  const band = g.band ? `<div style="font-size:12.5px;color:#78716c;margin-top:4px">Elk in this view were confirmed between ${fmtFt(g.band[0])} and ${fmtFt(g.band[1])} (${g.band[2]} points).</div>` : '';
  const how = $('travel').value === 'horse' ? 'riding' : 'walking';
  const route = g.tDist ? `<br>${isFinite(g.tDist[k]) ? `Route in: <b>${fmtMi(g.tDist[k])}</b>, about ${fmtTime(g.tTime[k])} ${how}${r.far ? ` <b style="color:#b91c1c">(beyond your ${$('maxmi').value} mi limit)</b>` : ''}` : 'No route found from a road or trailhead in this view'}` : '';
  const dead = deadEnd(g, k) ? '<br><b>Dead-end basin</b>: cliffs on most sides, one way in and out. Glass it from the side or above; elk you bump will leave down the drainage.' : '';
  const modeName = {combined: 'Overall', bedding: 'Bedding', feeding: 'Feeding', ambush: 'Ambush', habitat: 'Habitat', evidence: 'Evidence'}[$('mode').value];
  L.popup({maxWidth: 340}).setLatLng(ll).setContent(`<h3>${modeName} score ${Math.round(r.s * 100)}</h3>
    <div style="font-size:13px;margin-bottom:4px">${land}${extra ? '<br>' + extra : ''}${route}${dead}</div>
    <div class="fx"><span><b>Bedding</b></span><i style="width:${Math.round(g.bed[k] * 100)}%;background:#166534"></i><span>${Math.round(g.bed[k] * 100)}</span></div>
    <div class="fx"><span><b>Feeding</b></span><i style="width:${Math.round(g.feed[k] * 100)}%;background:#a16207"></i><span>${Math.round(g.feed[k] * 100)}</span></div>
    <div class="fx"><span><b>Ambush</b></span><i style="width:${Math.round(g.amb[k] * 100)}%;background:#7f1d1d"></i><span>${Math.round(g.amb[k] * 100)}</span></div>
    <div class="fx"><span><b>Habitat</b></span><i style="width:${Math.round(r.hab * 100)}%"></i><span>${Math.round(r.hab * 100)}</span></div>${rows}
    <div class="fx" style="margin-top:6px"><span><b>Sightings</b></span><i style="width:${Math.round(r.ev * 100)}%;background:#7f1d1d"></i><span>+${Math.round(r.ev * 100)}</span></div>
    <div class="fx"><span><b>${r.lfk ? LF_NAME[r.lfk] : 'Landform'}</b></span><i style="width:${Math.round(r.lb * 100)}%;background:#7f1d1d"></i><span>${g.lf ? (r.lfk ? '+' + Math.round(r.lb * 100) : 'none here') : 'no data'}</span></div>
    <div class="fx"><span><b>Remote (2+ mi)</b></span><i style="width:${Math.round(r.rb * 100)}%;background:#7f1d1d"></i><span>${g.dAccess ? '+' + Math.round(r.rb * 100) : 'no data'}</span></div>
    ${season === 'rut' ? `<div class="fx"><span><b>Wallows</b></span><i style="width:${Math.round(r.wb * 100)}%;background:#7f1d1d"></i><span>${g.dWallow ? '+' + Math.round(r.wb * 100) + ' · ' + fmtMi(g.dWallow[k]) : 'no data'}</span></div>` : ''}
    <div class="fx"><span><b>Agency ranges</b></span><i style="width:${Math.round(r.rg * 100)}%;background:#7f1d1d"></i><span>${g.range ? '+' + Math.round(r.rg * 100) : 'no data'}</span></div>
    ${band}<div style="margin-top:6px"><a href="https://www.google.com/maps/dir/?api=1&destination=${ll.lat.toFixed(5)},${ll.lng.toFixed(5)}" target="_blank" rel="noopener">Directions</a> · ${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}</div>
    <button class="savebtn" data-lat="${ll.lat}" data-lng="${ll.lng}" data-score="${Math.round(r.s * 100)}" data-name="${esc((unit ? unit.label + ' · ' : '') + (r.lfk ? LF_NAME[r.lfk] : 'Spot'))}">☆ Save this spot</button>`).openOn(map);
}

function drawOverlays(g) {
  ptLayer.clearLayers(); featLayer.clearLayers();
  const col = k => /Collar/.test(k) ? '#7f1d1d' : /calving/.test(k) ? '#db2777' : /^Verified/.test(k) ? '#c2410c' : '#a8a29e';
  for (const r of g.recs) L.circleMarker([r.lat, r.lng], {radius: 3.5, color: '#1c1917', weight: 1, fillColor: col(r.kind), fillOpacity: .95})
    .bindPopup(`<b>${esc(r.kind)} sighting</b><br>${esc(r.date || 'Undated')}<br>${esc(r.place)}<br><a href="${esc(r.url)}" target="_blank" rel="noopener">View record</a>`).addTo(ptLayer);
  for (const f of g.feats.survey || []) for (const p of f.pts) L.circleMarker(p, {radius: 4, color: '#fff', weight: 1, fillColor: '#7c3aed', fillOpacity: .9}).bindTooltip(`${esc(f.src)}${attr(f.attrs, 'totalind') ? ': ' + esc(attr(f.attrs, 'totalind')) + ' elk' : ''}`).addTo(ptLayer);
  for (const f of g.feats.collar || []) for (const p of f.pts) L.circleMarker(p, {radius: 2.5, weight: 0, fillColor: '#7f1d1d', fillOpacity: .8}).bindTooltip(esc(f.src)).addTo(ptLayer);
  const style = {road: {color: '#57534e', weight: 1.5}, mtrail: {color: '#57534e', weight: 1.2, dashArray: '6 3'}, trail: {color: '#92400e', weight: 1, dashArray: '2 3'},
    water: {color: '#0369a1', weight: 1.2, fillOpacity: .25}, range: {color: '#7c3aed', weight: 1, fillOpacity: .06, dashArray: '4 3'},
    closed: {color: '#b91c1c', weight: 2, fillColor: '#b91c1c', fillOpacity: .12}, burn: {color: '#ea580c', weight: 1, fillOpacity: .08}, harvest: {color: '#a16207', weight: 1, fillOpacity: .08}};
  for (const role of ['closed', 'burn', 'harvest', 'range', 'water', 'trail', 'mtrail', 'road']) for (const f of g.feats[role] || []) {
    if (f.kind === 'point') { for (const p of f.pts) L.circleMarker(p, {radius: 3, ...style[role], fillColor: style[role].color, fillOpacity: .9}).bindTooltip(esc(f.src)).addTo(featLayer); continue; }
    const tip = role === 'range' ? `${f.src}: ${f.season}` : role === 'closed' ? `Closed: ${attr(f.attrs || {}, 'UNIT_NAME') || attr(f.attrs || {}, 'Closed_Are') || attr(f.attrs || {}, 'PORTIONNAME') || f.src}` : (role === 'burn' || role === 'harvest') ? `${role === 'burn' ? 'Burn' : 'Cut'} ${f.year}${f.label ? ': ' + f.label : ''}` : '';
    const shape = f.kind === 'poly' ? L.polygon(f.rings, {...style[role], interactive: !!tip}) : L.polyline(f.rings, {...style[role], interactive: false});
    if (tip) shape.bindTooltip(esc(tip), {sticky: true});
    shape.addTo(featLayer);
  }
  for (const f of g.feats.trailhead || []) for (const p of f.pts) L.circleMarker(p, {radius: 5, color: '#fff', weight: 2, fillColor: '#15803d', fillOpacity: 1}).bindTooltip('Trailhead').addTo(featLayer);
}

// =================== Travel: least-time route from open roads / trailheads ===================
const maxReach = () => (+$('maxmi').value || 6) * MI;
function computeTravel(g) {
  g.tTime = g.tDist = null;
  if (!g.startM || !g.slope) return;
  const horse = $('travel').value === 'horse', N = g.N, W = g.GW, H = g.GH, sp = new Float32Array(N);
  for (let k = 0; k < N; k++) {
    const sl = isFinite(g.slope[k]) ? g.slope[k] : 0, t = Math.tan(sl * Math.PI / 180);
    const onT = g.startM[k] > 0.3 || (horse ? g.trailHorse?.[k] > 0.3 : g.trailFoot?.[k] > 0.3);
    let v;   // km/h
    if (!horse) {   // Tobler's hiking function, averaged up/down; off-trail at 60% (Tobler's own off-path factor)
      const tob = (6 * Math.exp(-3.5 * Math.abs(t + 0.05)) + 6 * Math.exp(-3.5 * Math.abs(-t + 0.05))) / 2;
      v = onT ? tob : tob * 0.6;
    } else {        // horses: steady on stock trails, slow off-trail, near-impassable on steep side-hills
      v = onT ? 5 * Math.max(0.45, 1 - 0.8 * t) : sl > 35 ? 0.15 : 2.6 * Math.exp(-3 * t);
    }
    if (g.waterbody && g.waterbody[k] > 0.5) v = 0.1;
    sp[k] = v / 3.6;
  }
  const time = new Float64Array(N).fill(Infinity), dist = new Float32Array(N).fill(Infinity);
  let hk = new Float64Array(1 << 16), hv = new Int32Array(1 << 16), n = 0;
  const push = (key, v) => {
    if (n === hk.length) { const a = new Float64Array(n * 2), b = new Int32Array(n * 2); a.set(hk); b.set(hv); hk = a; hv = b; }
    let i = n++; while (i > 0) { const p = (i - 1) >> 1; if (hk[p] <= key) break; hk[i] = hk[p]; hv[i] = hv[p]; i = p; } hk[i] = key; hv[i] = v;
  };
  const pop = () => {
    const v = hv[0], lk = hk[--n], lv = hv[n]; let i = 0;
    for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && hk[c + 1] < hk[c]) c++; if (hk[c] >= lk) break; hk[i] = hk[c]; hv[i] = hv[c]; i = c; }
    hk[i] = lk; hv[i] = lv; return v;
  };
  for (let k = 0; k < N; k++) if (g.startM[k] > 0.3) { time[k] = 0; dist[k] = 0; push(0, k); }
  const D = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
  const cap = 14 * 3600;
  while (n) {
    const tk = hk[0], k = pop(); if (tk > time[k]) continue; if (tk > cap) break;
    const i = k % W, j = (k / W) | 0;
    for (const [dx, dy, m] of D) {
      const x = i + dx, y = j + dy; if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const q = y * W + x, step = m * g.mpc, nt = tk + step / ((sp[k] + sp[q]) / 2);
      if (nt < time[q]) { time[q] = nt; dist[q] = dist[k] + step; push(nt, q); }
    }
  }
  g.tTime = time; g.tDist = dist;
}
const fmtTime = s => !isFinite(s) ? '—' : s < 3600 ? Math.round(s / 60) + ' min' : Math.floor(s / 3600) + ' h ' + String(Math.round((s % 3600) / 60)).padStart(2, '0') + ' min';

// =================== Bedding, feeding and ambush layers ===================
function maxFilter(a, W, H, r) {
  const t = new Float32Array(a.length), o = new Float32Array(a.length);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { let m = 0; for (let x = Math.max(0, i - r); x <= Math.min(W - 1, i + r); x++) m = Math.max(m, a[j * W + x]); t[j * W + i] = m; }
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { let m = 0; for (let y = Math.max(0, j - r); y <= Math.min(H - 1, j + r); y++) m = Math.max(m, t[y * W + i]); o[j * W + i] = m; }
  return o;
}
function computeLayers(g) {
  const N = g.N, bed = new Float32Array(N), feed = new Float32Array(N), hot = $('hot').checked;
  const cover = k => g.coverM ? g.coverM[k] > 0.3 : g.dCover ? g.dCover[k] < g.mpc : false;
  const open = k => (g.openM ? g.openM[k] > 0.3 : g.dForage ? g.dForage[k] < g.mpc : false) || (g.disturb && g.disturb[k] > 0.5);
  for (let k = 0; k < N; k++) {
    if (g.waterbody && g.waterbody[k] > 0.5) continue;
    const r = scoreAt(g, k, 'combined'), f = r.f, asp = g.aspect?.[k], sl = g.slope?.[k];
    const north = isFinite(asp) ? (Math.cos(asp * Math.PI / 180) + 1) / 2 : 0.5;
    const sec = f.security ?? 0.8, rem = f.remote ?? 0.8, dist = g.disturb ? g.disturb[k] : 0;
    // bedding: timber, north-leaning slopes, benches/saddles/ridges, security cover, away from pressure; not above timberline
    let base = cover(k) ? 1 : 0.15; if (g.alpine && g.alpine[k]) base = 0.08;
    const a = hot ? 0.4 + 0.6 * north : 0.55 + 0.45 * north, slb = !isFinite(sl) ? 0.8 : sl <= 25 ? 1 : sl <= 35 ? 0.7 : 0.4;
    const vb = base * a * slb * sec ** 0.7 * rem ** 0.7 * [1, 1.1, 1.25, 1.15][r.lfk] / 1.25;   // scaled so the best possible cell is 1
    bed[k] = 1 - (1 - 0.85 * vb) * (1 - 0.5 * r.ev) * (1 - 0.5 * r.rg);
    // feeding: open forage (meadows, grass/shrub, young burns/cuts) with timber within a few bounds, water nearby
    const adj = g.dCover ? 0.2 + 0.8 * Math.exp(-g.dCover[k] / 150) : 0.7;
    const vf = (open(k) ? 1 : 0.1) * adj * (f.water ?? 0.8) ** 0.5 * rem ** 0.5 * (1 + 0.3 * dist) / 1.3;
    feed[k] = 1 - (1 - 0.85 * vf) * (1 - 0.5 * r.ev) * (1 - r.wb);
  }
  // ambush: timber edge with good bedding within ~800 m and good feeding within ~400 m; saddles and finger ridges funnel travel
  const mB = maxFilter(bed, g.GW, g.GH, Math.max(1, Math.round(800 / g.mpc))), mF = maxFilter(feed, g.GW, g.GH, Math.max(1, Math.round(400 / g.mpc)));
  const amb = new Float32Array(N);
  for (let k = 0; k < N; k++) {
    if (g.waterbody && g.waterbody[k] > 0.5) continue;
    const dF = g.dForage ? g.dForage[k] : Infinity, dC = g.dCover ? g.dCover[k] : Infinity;
    const edge = cover(k) ? (dF <= 150 ? 1 : dF <= 400 ? 0.5 : 0.15) : (open(k) && dC <= 60 ? 0.6 : 0.1);
    amb[k] = edge * Math.sqrt(mB[k] * mF[k]) * [1, 1.1, 1.05, 1.25][g.lf ? g.lf[k] : 0] / 1.25;
  }
  g.bed = bed; g.feed = feed; g.amb = amb;
}
function finalScore(g, k, mode) {
  const layer = ['bedding', 'feeding', 'ambush'].includes(mode);
  const r = scoreAt(g, k, layer ? 'combined' : mode);
  let s = layer ? (mode === 'bedding' ? g.bed[k] : mode === 'feeding' ? g.feed[k] : g.amb[k]) : r.s;
  if ((g.waterbody && g.waterbody[k] > 0.5) || r.closed) s = 0;
  else if (layer && r.priv && $('land').value === 'public') s *= 0.3;
  // district harvest: mild lift/drop by the district's statewide rank for elk (and bow) harvest per area
  if (g.unitIdx && weights.harvest > 0 && g.unitIdx[k]) {
    const hv = harvValue(districtCode(g.unitList[g.unitIdx[k] - 1].label));
    if (hv != null) s = Math.min(1, s * (1 - 0.15 * weights.harvest + 0.3 * weights.harvest * hv));
  }
  const far = !!g.tDist && !(g.tDist[k] <= maxReach());
  if (far) s *= 0.3;
  return {...r, s, far};
}
// dead-end basin: cliffs (>= 40 deg, rising 60 m+) block most directions within ~700 m
function deadEnd(g, k) {
  if (!g.elev || !g.slope || !(g.slope[k] < 25)) return false;
  const W = g.GW, i0 = k % W, j0 = (k / W) | 0, e0 = g.elev[k], R = Math.round(700 / g.mpc);
  let blocked = 0;
  for (let a = 0; a < 16; a++) {
    const dx = Math.sin(a * Math.PI / 8), dy = -Math.cos(a * Math.PI / 8);
    for (let s = 1; s <= R; s++) {
      const x = Math.round(i0 + dx * s), y = Math.round(j0 + dy * s); if (x < 0 || y < 0 || x >= W || y >= g.GH) break;
      const q = y * W + x; if (g.slope[q] >= 40 && g.elev[q] >= e0 + 60) { blocked++; break; }
    }
  }
  return blocked >= 11;
}

// =================== Montana harvest by hunting district (FWP estimates) ===================
const HARV = window.ELK_HARVEST_MT || null;
const districtCode = label => { const m = /^MT HD (\S+)/.exec(label || ''); return m ? m[1] : null; };
const harvStatsCache = {};
function harvStats(hd) {
  if (!HARV || !hd || !HARV.districts[hd]) return null;
  if (harvStatsCache[hd]) return harvStatsCache[hd];
  const d = HARV.districts[hd], ys = Object.keys(d.y).sort(), last = ys.slice(-5), prev = ys.slice(-10, -5);
  const avg = (yrs, i) => yrs.length ? yrs.reduce((s, y) => s + (d.y[y][i] || 0), 0) / yrs.length : null;
  const withH = ys.filter(y => d.y[y][0]).slice(-3);
  const success = withH.length ? withH.reduce((s, y) => s + d.y[y][2] / d.y[y][0], 0) / withH.length : null;
  const harvest = avg(last, 2), bow = avg(last, 5), big = avg(last, 7), before = avg(prev, 2);
  const st = {hd, years: [last[0], last.at(-1)], harvest, bow, big, success, area: d.area_mi,
    per100: d.area_mi ? 100 * harvest / d.area_mi : null, bowPer100: d.area_mi ? 100 * bow / d.area_mi : null,
    trend: before ? harvest / before - 1 : null, hunters: withH.length ? d.y[withH.at(-1)][0] : null, huntersYear: withH.at(-1)};
  return (harvStatsCache[hd] = st);
}
// statewide percentile of harvest density and bow-harvest density (mapped districts only)
let harvPct = null;
function harvValue(hd) {
  if (!HARV) return null;
  if (!harvPct) {
    const rows = Object.keys(HARV.districts).map(harvStats).filter(s => s && s.per100 != null);
    const rank = (k) => { const v = rows.map(r => r[k]).sort((a, b) => a - b); return x => v.findIndex(y => y >= x) / Math.max(1, v.length - 1); };
    const rp = rank('per100'), rb = rank('bowPer100');
    harvPct = {}; for (const r of rows) harvPct[r.hd] = 0.6 * rp(r.per100) + 0.4 * rb(r.bowPer100);
  }
  return harvPct[hd] ?? null;
}
function harvText(st, short) {
  if (!st) return '';
  const t = st.trend == null ? '' : st.trend > 0.15 ? ' ↑' : st.trend < -0.15 ? ' ↓' : '';
  if (short) return `HD ${st.hd}: ${Math.round(st.harvest)} elk/yr, ${Math.round(st.bow)} by bow${t}`;
  return `HD ${st.hd} harvest ${st.years[0]}–${st.years[1]}: <b>${Math.round(st.harvest)} elk/yr</b> (${Math.round(st.bow)} by bow, ${Math.round(st.big)} bulls 6+ pts)` +
    (st.per100 != null ? ` · ${st.per100.toFixed(0)} elk per 100 sq mi` : '') + (st.success != null ? ` · ${Math.round(st.success * 100)}% success` : '') + (t ? ` · trend${t}` : '');
}
function rasterUnits(g) {
  g.unitIdx = null; g.unitList = [];
  const units = (g.feats.unit || []).filter(f => f.kind === 'poly'); if (!units.length) return;
  const c = document.createElement('canvas'); c.width = g.GW; c.height = g.GH; const x = c.getContext('2d');
  units.forEach((f, n) => {
    const id = n + 1; x.fillStyle = `rgb(${id >> 8},${id & 255},77)`; x.beginPath();
    for (const r of f.rings) r.forEach((p, k) => { const [i, j] = toCell(g, p[0], p[1]); k ? x.lineTo(i, j) : x.moveTo(i, j); });
    x.fill('evenodd');
  });
  const d = x.getImageData(0, 0, g.GW, g.GH).data, idx = new Int16Array(g.N);
  for (let k = 0; k < g.N; k++) if (d[k * 4 + 2] === 77 && d[k * 4 + 3] === 255) { const id = d[k * 4] * 256 + d[k * 4 + 1]; if (id >= 1 && id <= units.length) idx[k] = id; }
  g.unitIdx = idx; g.unitList = units;
}
function districtPanel(g) {
  const el = $('districts'); if (!el) return;
  if (!HARV) { el.innerHTML = '<p class="empty">Harvest data not loaded.</p>'; return; }
  const seen = new Set(), rows = [];
  for (const f of g.unitList || []) { const hd = districtCode(f.label); if (!hd || seen.has(hd)) continue; seen.add(hd); const st = harvStats(hd); if (st) rows.push(st); }
  rows.sort((a, b) => (b.per100 ?? -1) - (a.per100 ?? -1));
  el.innerHTML = rows.length ? `<div class="scroll"><table class="dt"><thead><tr><th>District</th><th>Elk/yr</th><th>Bow/yr</th><th>Per 100 mi²</th><th>Success</th><th>Trend</th></tr></thead><tbody>` +
    rows.map(r => `<tr><td>HD ${esc(r.hd)}</td><td>${Math.round(r.harvest)}</td><td>${Math.round(r.bow)}</td><td>${r.per100 != null ? r.per100.toFixed(0) : '—'}</td><td>${r.success != null ? Math.round(r.success * 100) + '%' : '—'}</td><td>${r.trend == null ? '—' : (r.trend > 0 ? '+' : '') + Math.round(r.trend * 100) + '%'}</td></tr>`).join('') +
    `</tbody></table></div><p class="meta">Montana FWP harvest estimates, ${rows[0].years[0]}–${rows[0].years[1]} averages; success uses the latest years FWP estimated hunters; trend compares with the 5 years before.</p>`
    : '<p class="empty">No Montana hunting districts in this view.</p>';
}

// =================== Lookups ===================
function inRing(r, lat, lng) {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [ya, xa] = r[i], [yb, xb] = r[j];
    if ((ya > lat) !== (yb > lat) && lng < (xb - xa) * (lat - ya) / (yb - ya) + xa) c = !c;
  }
  return c;
}
function lookup(g, role, ll) {
  for (const f of g.feats[role] || []) if (f.kind === 'poly') { let c = false; for (const r of f.rings) if (inRing(r, ll.lat, ll.lng)) c = !c; if (c) return f; }
  return null;
}
function landText(g, ll, r) {
  const cl = lookup(g, 'closed', ll);
  if (cl || r.closed) return `<b style="color:#b91c1c">Closed to hunting</b>${cl ? ': ' + esc(attr(cl.attrs, 'UNIT_NAME') || attr(cl.attrs, 'Closed_Are') || attr(cl.attrs, 'PORTIONNAME') || cl.src) : ''}`;
  const bm = lookup(g, 'blockmgmt', ll);
  if (bm) return `<b>Block Management</b>: ${esc(attr(bm.attrs, 'BMANAME') || '')} (check FWP rules)`;
  const pf = lookup(g, 'public', ll);
  if (pf) { const a = pf.attrs, acc = {OA: 'open access', RA: 'restricted access', XA: 'closed', UK: 'access unknown'}[attr(a, 'Pub_Access')] || '';
    return `<b>${esc(attr(a, 'Unit_Nm') || 'Public land')}</b> (${esc(attr(a, 'Mang_Name') || attr(a, 'Mang_Type') || '')}${acc ? ', ' + acc : ''})${g.wild && lookup(g, 'wilderness', ll) ? ' · Wilderness' : ''}`; }
  return g.publicV ? '<b>Private land</b> (not in the public-lands database; permission needed)' : 'Land ownership unavailable';
}

// =================== Saved spots, GPX, location ===================
const store = {get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } }};
let saved = store.get('elkSaved', []);
const savedLayer = L.layerGroup().addTo(map);
function drawSaved() {
  savedLayer.clearLayers();
  $('saved').innerHTML = saved.length ? saved.map((p, i) => `<li><button data-go="${i}"><span class="rank">★</span><span><span class="where">${esc(p.name)}</span><br><span class="meta">${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}${p.score != null ? ' · score ' + p.score : ''}</span></span><span class="n" data-del="${i}" title="Remove" aria-label="Remove ${esc(p.name)}">×</span></button></li>`).join('') : '<li class="empty">Save spots from the map popup.</li>';
  for (const p of saved) L.marker([p.lat, p.lng], {title: p.name}).bindTooltip(esc(p.name)).addTo(savedLayer);
}
$('saved').onclick = e => {
  const del = e.target.closest('[data-del]'); if (del) { saved.splice(+del.dataset.del, 1); store.set('elkSaved', saved); drawSaved(); return; }
  const b = e.target.closest('[data-go]'); if (b) { const p = saved[+b.dataset.go]; map.setView([p.lat, p.lng], Math.max(map.getZoom(), 13)); }
};
map.on('popupopen', e => {
  const btn = e.popup.getElement().querySelector('.savebtn'); if (!btn) return;
  btn.onclick = () => {
    saved.push({lat: +btn.dataset.lat, lng: +btn.dataset.lng, score: +btn.dataset.score, name: btn.dataset.name + ' ' + (saved.length + 1), at: new Date().toISOString().slice(0, 10)});
    store.set('elkSaved', saved); drawSaved(); btn.textContent = '★ Saved'; btn.disabled = true;
  };
});
function gpx(points) {
  const x = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Elk Hot Spots" xmlns="http://www.topografix.com/GPX/1/1">\n` +
    points.map(p => `  <wpt lat="${p.lat.toFixed(6)}" lon="${p.lng.toFixed(6)}"><name>${x(p.name)}</name><desc>${x(p.desc || '')}</desc></wpt>`).join('\n') + '\n</gpx>\n';
}
function exportPoints() {
  if (saved.length) return saved.map(p => ({...p, desc: `Score ${p.score ?? ''}`}));
  return (G?.picks || []).map((p, i) => ({lat: p.ll.lat, lng: p.ll.lng, name: `Elk spot ${i + 1}${p.unit ? ' ' + p.unit : ''}`, desc: `Score ${Math.round(p.s * 100)} · ${p.name}`}));
}
$('gpx').onclick = () => {
  const pts = exportPoints(); if (!pts.length) { $('savemsg').textContent = 'Score a view or save spots first.'; return; }
  const url = URL.createObjectURL(new Blob([gpx(pts)], {type: 'application/gpx+xml'}));
  const a = document.createElement('a'); a.href = url; a.download = 'elk-spots.gpx'; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  $('savemsg').textContent = `Downloaded ${pts.length} waypoint${pts.length > 1 ? 's' : ''} (${saved.length ? 'saved spots' : 'top spots'}). Import into onX, Gaia, CalTopo or a GPS.`;
};
$('copy').onclick = async () => {
  const pts = exportPoints(); if (!pts.length) { $('savemsg').textContent = 'Score a view or save spots first.'; return; }
  try { await navigator.clipboard.writeText(pts.map(p => `${p.name}\t${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`).join('\n')); $('savemsg').textContent = 'Coordinates copied.'; }
  catch { $('savemsg').textContent = 'Copy was blocked by the browser.'; }
};
drawSaved();
const Locate = L.Control.extend({onAdd() {
  const b = L.DomUtil.create('button', 'locbtn'); b.type = 'button'; b.title = 'Show my location'; b.setAttribute('aria-label', 'Show my location'); b.textContent = '◎';
  L.DomEvent.on(b, 'click', e => { L.DomEvent.stop(e); map.locate({setView: true, maxZoom: 14, enableHighAccuracy: true}); });
  return b;
}});
new Locate({position: 'topleft'}).addTo(map);
let me = null;
map.on('locationfound', e => { if (me) map.removeLayer(me); me = L.layerGroup([L.circle(e.latlng, {radius: e.accuracy, weight: 1, color: '#2563eb', fillOpacity: .1}), L.circleMarker(e.latlng, {radius: 7, color: '#fff', weight: 2, fillColor: '#2563eb', fillOpacity: 1})]).addTo(map); });
map.on('locationerror', e => setStatus('Location unavailable: ' + e.message, null));

// =================== Your own data (thesis / agency downloads) ===================
let imports = store.get('elkImports', []);
function drawImports() {
  $('imports').innerHTML = imports.length ? imports.map((d, i) => `<li><span>${esc(d.name)}</span><span class="meta">${esc(d.roleLabel)} · ${d.n.toLocaleString()} ${d.kind === 'point' ? 'points' : 'areas'}</span><button class="mini" data-rm="${i}" aria-label="Remove ${esc(d.name)}">Remove</button></li>`).join('') : '';
}
$('imports').onclick = e => { const b = e.target.closest('[data-rm]'); if (b) { imports.splice(+b.dataset.rm, 1); store.set('elkImports', imports); drawImports(); } };
drawImports();
const monthOf = v => { if (v == null || v === '') return null; if (/^\d{1,2}$/.test(String(v))) return +v; const d = new Date(typeof v === 'number' || /^\d{10,13}$/.test(v) ? +v : v); return isNaN(d) ? null : d.getUTCMonth() + 1; };
const DATE_KEYS = ['date', 'datetime', 'timestamp', 'time', 'acquisition_time', 'eventdate', 'surveydate', 'fix_date', 'month'];
const pickDate = o => { for (const k of Object.keys(o || {})) if (DATE_KEYS.includes(k.toLowerCase())) return o[k]; return null; };
function parseData(text, fname) {
  const pts = [], months = [], polys = [];
  const lower = fname.toLowerCase();
  if (lower.endsWith('.json') || lower.endsWith('.geojson') || /^\s*\{/.test(text)) {
    const j = JSON.parse(text), feats = j.type === 'FeatureCollection' ? j.features : j.type === 'Feature' ? [j] : [{geometry: j, properties: {}}];
    for (const f of feats) {
      const gm = f.geometry; if (!gm) continue; const m = monthOf(pickDate(f.properties));
      const P = c => { pts.push([c[1], c[0]]); months.push(m); };
      if (gm.type === 'Point') P(gm.coordinates); else if (gm.type === 'MultiPoint') gm.coordinates.forEach(P);
      else if (gm.type === 'Polygon') polys.push(gm.coordinates.map(r => r.map(c => [c[1], c[0]])));
      else if (gm.type === 'MultiPolygon') gm.coordinates.forEach(pg => polys.push(pg.map(r => r.map(c => [c[1], c[0]]))));
      else if (gm.type === 'LineString') gm.coordinates.forEach(P);
    }
  } else if (lower.endsWith('.gpx') || lower.endsWith('.kml') || /^\s*</.test(text)) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    for (const n of doc.querySelectorAll('wpt, trkpt, rtept')) { pts.push([+n.getAttribute('lat'), +n.getAttribute('lon')]); months.push(monthOf(n.querySelector('time')?.textContent)); }
    for (const pm of doc.getElementsByTagName('Placemark')) {
      const when = monthOf(pm.getElementsByTagName('when')[0]?.textContent || pm.getElementsByTagName('begin')[0]?.textContent);
      const coords = el => el.textContent.trim().split(/\s+/).map(t => t.split(',').map(Number)).filter(c => c.length >= 2 && isFinite(c[0])).map(c => [c[1], c[0]]);
      const poly = pm.getElementsByTagName('Polygon')[0];
      if (poly) { polys.push([...poly.getElementsByTagName('coordinates')].map(coords)); continue; }
      for (const c of pm.getElementsByTagName('coordinates')) for (const q of coords(c)) { pts.push(q); months.push(when); }
    }
  } else {   // CSV / TSV with latitude + longitude columns
    const lines = text.split(/\r?\n/).filter(Boolean), sep = lines[0].includes('\t') ? '\t' : ',';
    const head = lines[0].split(sep).map(h => h.trim().replace(/^"|"$/g, '').toLowerCase());
    const fi = names => head.findIndex(h => names.includes(h));
    const la = fi(['lat', 'latitude', 'y', 'location-lat', 'location_lat', 'decimallatitude']), lo = fi(['lon', 'lng', 'long', 'longitude', 'x', 'location-long', 'location_long', 'decimallongitude']);
    const di = head.findIndex(h => DATE_KEYS.includes(h) || h === 'timestamp' || h === 'study-local-timestamp');
    if (la < 0 || lo < 0) throw new Error('could not find latitude/longitude columns');
    for (const l of lines.slice(1)) { const c = l.split(sep).map(v => v.trim().replace(/^"|"$/g, '')); const y = +c[la], x = +c[lo]; if (isFinite(y) && isFinite(x) && Math.abs(y) <= 90) { pts.push([y, x]); months.push(di >= 0 ? monthOf(c[di]) : null); } }
  }
  return {pts, months, polys};
}
$('importbtn').onclick = async () => {
  const file = $('file').files[0], role = $('irole').value;
  if (!file) { $('importmsg').textContent = 'Choose a file first.'; return; }
  try {
    const d = parseData(await file.text(), file.name), label = $('irole').selectedOptions[0].textContent;
    const isPts = role === 'points';
    if (isPts && !d.pts.length) throw new Error('no points found');
    if (!isPts && !d.polys.length) throw new Error('no polygons found');
    let pts = d.pts, months = d.months;
    if (pts.length > 50000) { const step = Math.ceil(pts.length / 50000); pts = pts.filter((_, i) => i % step === 0); months = months.filter((_, i) => i % step === 0); }
    const r6 = v => Math.round(v * 1e5) / 1e5;
    const entry = isPts ? {name: file.name, kind: 'point', role, roleLabel: label, n: pts.length, pts: pts.map(p => [r6(p[0]), r6(p[1])]), months}
      : {name: file.name, kind: 'poly', role, roleLabel: label, n: d.polys.length, polys: d.polys.map(pg => pg.map(r => r.map(p => [r6(p[0]), r6(p[1])])))};
    imports.push(entry);
    if (!store.set('elkImports', imports)) $('importmsg').textContent = `Loaded ${file.name} for this session (too large to remember after closing).`;
    else $('importmsg').textContent = `Added ${entry.n.toLocaleString()} ${isPts ? 'points' : 'areas'} from ${file.name}. Score the view to use them.`;
    drawImports();
  } catch (e) { $('importmsg').textContent = 'Could not read that file: ' + e.message; }
};
function addLocalData(g) {
  const b = g.bbox, inB = p => p[0] >= b.s && p[0] <= b.n && p[1] >= b.w && p[1] <= b.e;
  const sets = imports.concat(window.ELK_BUNDLED || []);
  for (const d of sets) {
    if (d.kind === 'point') {
      const pts = [], months = [];
      d.pts.forEach((p, i) => { if (inB(p)) { pts.push(p); months.push(d.months?.[i] ?? null); } });
      if (pts.length) (g.feats.collar ||= []).push({kind: 'point', pts, months, src: d.name});
      srcStatus('Your data: ' + d.name, 'ok', `${pts.length.toLocaleString()} points here`);
    } else {
      let n = 0;
      for (const pg of d.polys) if (pg[0].some(inB)) { (g.feats.range ||= []).push({kind: 'poly', rings: pg, season: d.role, strength: 1, src: d.name}); n++; }
      srcStatus('Your data: ' + d.name, 'ok', `${n} areas here`);
    }
  }
}

// =================== Accuracy check (held-out data) ===================
function auc(pos, neg) {
  if (!pos.length || !neg.length) return null;
  const all = pos.map(v => [v, 1]).concat(neg.map(v => [v, 0])).sort((a, b) => a[0] - b[0]);
  let rank = 0, sumPos = 0;
  for (let i = 0; i < all.length;) { let j = i; while (j < all.length && all[j][0] === all[i][0]) j++; const avg = (i + j + 1) / 2; for (let t = i; t < j; t++) if (all[t][1]) sumPos += avg; i = j; }
  return (sumPos - pos.length * (pos.length + 1) / 2) / (pos.length * neg.length);
}
function checkAccuracy() {
  const g = G; if (!g) { $('acc').textContent = 'Score a view first.'; return; }
  let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const held = new Set(g.recs);   // every sighting is held back, so the model is tested only on locations it never saw
  // fair test: only in-season survey points; skip closed land and water; score all land (no private fade)
  const months = SEASONS[season].months ? SEASONS[season].months.split(',').map(Number) : null;
  const survey = (g.feats.survey || []).flatMap(f => { const t = attr(f.attrs, 'surveydate'), m = t ? new Date(t).getUTCMonth() + 1 : null;
    return !months || !m || months.includes(m) ? f.pts.map(p => ({lat: p[0], lng: p[1]})) : []; });
  const usable = k => !(g.waterbody && g.waterbody[k] > 0.5) && !(g.closed && g.closed[k] > 0.5);
  const cellOf = p => { const [i, j] = toCell(g, p.lat, p.lng).map(Math.floor); const k = j * g.GW + i; return i >= g.P && j >= g.P && i < g.GW - g.P && j < g.GH - g.P && usable(k) ? k : -1; };
  const landWas = $('land').value; $('land').value = 'all';
  buildEvidence(g, {exclude: held, noSurvey: true});
  const bg = [];
  for (let t = 0; t < 6000 && bg.length < 2000; t++) { const i = g.P + Math.floor(rnd() * g.W), j = g.P + Math.floor(rnd() * g.H), k = j * g.GW + i; if (usable(k)) bg.push(k); }
  const sc = (ks, mode) => ks.map(k => scoreAt(g, k, mode).s);
  const hk = [...held].map(cellOf).filter(k => k >= 0), sk = survey.map(cellOf).filter(k => k >= 0);
  const res = {
    sightCombined: auc(sc(hk, 'combined'), sc(bg, 'combined')), sightHabitat: auc(sc(hk, 'habitat'), sc(bg, 'habitat')),
    surveyCombined: auc(sc(sk, 'combined'), sc(bg, 'combined')), surveyHabitat: auc(sc(sk, 'habitat'), sc(bg, 'habitat')), nh: hk.length, ns: sk.length
  };
  $('land').value = landWas; buildEvidence(g); rescore();
  const pct = v => v == null ? '—' : Math.round(v * 100) + '%';
  $('acc').innerHTML = (res.nh < 10 && res.ns < 10) ? 'Not enough elk locations in this view to test (need at least 10). Try a busier area.' :
    `<p>Elk locations the model was <b>not shown</b> scored higher than random ground this often (50% = no better than a coin flip):</p>
     <table><tr><th></th><th>Model (no sightings)</th><th>Habitat only</th></tr>
     ${res.nh >= 10 ? `<tr><td>${res.nh} sightings</td><td>${pct(res.sightCombined)}</td><td>${pct(res.sightHabitat)}</td></tr>` : ''}
     ${res.ns >= 10 ? `<tr><td>${res.ns} agency survey points</td><td>${pct(res.surveyCombined)}</td><td>${pct(res.surveyHabitat)}</td></tr>` : ''}</table>
     <p>Closed land and open water are left out of the test. Public sightings cluster near roads, where this model deliberately scores lower, so they understate accuracy for back-country elk. Agency surveys and your own collar data are the fairer test.</p>`;
  return res;
}
$('accbtn').onclick = () => { $('acc').textContent = 'Checking…'; setTimeout(checkAccuracy, 20); };
window.elkCheckAccuracy = checkAccuracy;
// small helpers for scripted checks
window.elkCellLL = (i, j) => { const ll = cellLL(G, i, j); return {lat: ll.lat, lng: ll.lng}; };
window.elkLookup = p => { const ll = L.latLng(p.lat, p.lng), u = lookup(G, 'unit', ll), pf = lookup(G, 'public', ll), bm = lookup(G, 'blockmgmt', ll), b = lookup(G, 'burn', ll);
  return {unit: u?.label || '', land: pf ? `${attr(pf.attrs, 'Unit_Nm')} (${attr(pf.attrs, 'Mang_Name')}, ${attr(pf.attrs, 'Pub_Access')})` : bm ? 'Block Mgmt ' + attr(bm.attrs, 'BMANAME') : 'private', burn: b ? `${b.label} ${b.year}` : ''}; };

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});

search();
}
