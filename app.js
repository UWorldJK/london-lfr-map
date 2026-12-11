import {
  LONDON, TYPES, inLondon, safeUrl, validateCamera, groupDeployments,
  siteVisible, issueBody, formatDate,
} from './lib.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null && c !== ''));
  return node;
};

const PENDING_KEY = 'lfr.pending.v1';
const state = {
  sites: [],          // published sites (deployments grouped by location + cameras)
  pending: [],        // cameras saved on this device only
  types: new Set(Object.keys(TYPES)),
  rangeDays: 'all',
  placing: false,
  draft: null,        // Leaflet marker while adding
};

// ---------- map ----------
const b = LONDON.bbox;
const map = L.map('map', {
  center: LONDON.center,
  zoom: LONDON.zoom,
  minZoom: 9,
  maxBounds: [[b.south - 0.3, b.west - 0.6], [b.north + 0.3, b.east + 0.6]],
});
// The dark map is the standard OpenStreetMap tiles with a CSS filter (style.css).
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  for (const b of document.querySelectorAll('[data-theme-choice]')) {
    b.setAttribute('aria-checked', String(b.dataset.themeChoice === theme));
  }
  try { localStorage.setItem('lfr.theme', theme); } catch { /* private window */ }
}
for (const b of document.querySelectorAll('[data-theme-choice]')) b.onclick = () => setTheme(b.dataset.themeChoice);
setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
const markerLayer = L.layerGroup().addTo(map);
const markers = new Map();
let searchPin = null;

// ---------- data ----------
async function loadJson(path, fallback) {
  try {
    const res = await fetch(path, { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    return await res.json();
  } catch (err) {
    console.warn(`Could not load ${path}`, err);
    return fallback;
  }
}

function loadPending() {
  try {
    const list = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]');
    return list.map((c) => ({ ...validateCamera(c).camera, id: c.id })).filter((c) => c.type);
  } catch {
    return [];
  }
}

function savePending() {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(state.pending));
  } catch { /* private window: the camera just won't survive a reload */ }
}

async function init() {
  const [dep, cams] = await Promise.all([
    loadJson('data/deployments.json', { deployments: [] }),
    loadJson('data/cameras.json', { cameras: [] }),
  ]);
  const { sites, unlocated } = groupDeployments(dep.deployments || []);
  const cameras = (cams.cameras || [])
    .filter((c) => inLondon(c.lat, c.lng) && TYPES[c.type])
    .map((c, i) => ({ ...c, id: c.id || `cam-${i}` }));
  state.sites = [...sites, ...cameras];
  state.pending = loadPending();

  const nDep = (dep.deployments || []).length;
  $('summary').textContent = nDep || cameras.length
    ? `${nDep} police deployment${nDep === 1 ? '' : 's'} at ${sites.length} location${sites.length === 1 ? '' : 's'}, ${cameras.length} reported camera${cameras.length === 1 ? '' : 's'}`
    : 'No records loaded yet';
  const notes = [];
  if (dep.updated) notes.push(`Police deployment record last imported ${formatDate(dep.updated)}.`);
  if (unlocated) notes.push(`${unlocated} deployment${unlocated === 1 ? '' : 's'} could not be placed on the map.`);
  $('data-note').textContent = notes.join(' ');

  buildFilters();
  render();
}

// ---------- rendering ----------
function allSites() {
  return [...state.sites, ...state.pending.map((c) => ({ ...c, pending: true }))];
}

function visibleSites() {
  return allSites().filter((s) => siteVisible(s, { types: state.types, rangeDays: state.rangeDays }));
}

function render() {
  markerLayer.clearLayers();
  markers.clear();
  for (const site of visibleSites()) {
    const color = TYPES[site.type].color;
    const marker = L.circleMarker([site.lat, site.lng], {
      radius: site.events ? Math.min(5 + Math.sqrt(site.events.length) * 1.6, 13) : 6,
      color,
      weight: 1.5,
      opacity: 0.9,
      fillColor: color,
      fillOpacity: site.pending ? 0.15 : 0.7,
      className: 'site-marker',
      dashArray: site.pending ? '4 3' : null,
    });
    // Keep popups clear of the search bar floating over the top of the map.
    marker.bindPopup(() => popupContent(site), { maxWidth: 300, autoPanPaddingTopLeft: [20, 90] });
    marker.addTo(markerLayer);
    markers.set(site.id, marker);
  }
  renderList();
}

function popupContent(site) {
  const box = el('div', { className: 'popup' });
  box.append(
    el('span', { className: 'tag', style: `background:${TYPES[site.type].color}` }, TYPES[site.type].label),
    el('h3', {}, site.name),
  );
  const meta = [site.operator, site.borough].filter(Boolean).join(' · ');
  if (meta) box.append(el('p', { className: 'muted' }, meta));

  if (site.events) {
    box.append(el('p', {}, `${site.events.length} recorded deployment${site.events.length === 1 ? '' : 's'}`));
    const list = el('ul', { className: 'events' });
    for (const e of site.events.slice(0, 8)) {
      const time = [e.start, e.end].filter(Boolean).join('–');
      const stats = Object.entries(e.stats || {}).map(([k, v]) => `${k}: ${v}`).join(' · ');
      list.append(el('li', {}, el('strong', {}, formatDate(e.date)), time ? ` ${time}` : '', stats ? el('div', { className: 'muted small' }, stats) : ''));
    }
    box.append(list);
    if (site.events.length > 8) box.append(el('p', { className: 'muted small' }, `…and ${site.events.length - 8} earlier`));
  } else {
    if (site.description) box.append(el('p', {}, site.description));
    if (site.seen) box.append(el('p', { className: 'muted small' }, `Seen ${formatDate(site.seen)}`));
  }

  const url = safeUrl(site.sourceUrl);
  if (url) box.append(el('p', {}, el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, 'Source')));

  if (site.pending) {
    box.append(el('p', { className: 'muted small' }, 'Saved on this device only — not yet on the public map.'));
    const submit = el('button', { type: 'button', className: 'link' }, 'Send for review');
    submit.onclick = () => { map.closePopup(); showSubmit(site); };
    const remove = el('button', { type: 'button', className: 'link danger' }, 'Remove');
    remove.onclick = () => {
      state.pending = state.pending.filter((c) => c.id !== site.id);
      savePending();
      map.closePopup();
      render();
    };
    box.append(el('p', { className: 'row' }, submit, remove));
  }
  return box;
}

function renderList() {
  const bounds = map.getBounds();
  const inView = visibleSites()
    .filter((s) => bounds.contains([s.lat, s.lng]))
    .sort((x, y) => latest(y).localeCompare(latest(x)));
  const list = $('site-list');
  list.replaceChildren();
  for (const site of inView.slice(0, 100)) {
    const sub = site.events
      ? `${site.events.length} deployment${site.events.length === 1 ? '' : 's'} · latest ${formatDate(site.events[0].date)}`
      : `${TYPES[site.type].label}${site.pending ? ' · not yet submitted' : ''}`;
    const btn = el('button', { type: 'button' },
      el('span', { className: 'dot', style: `background:${TYPES[site.type].color}` }),
      el('span', {}, el('strong', {}, site.name), el('span', { className: 'muted small block' }, sub)));
    btn.onclick = () => focusSite(site);
    list.append(el('li', {}, btn));
  }
  $('list-count').textContent = inView.length ? `(${inView.length})` : '';
  $('in-view-count').textContent = inView.length.toLocaleString('en-GB');
  $('list-empty').hidden = inView.length > 0;
}

const latest = (s) => (s.events ? s.events[0].date : s.seen) || '';

function focusSite(site) {
  map.setView([site.lat, site.lng], Math.max(map.getZoom(), 16));
  markers.get(site.id)?.openPopup();
}

function buildFilters() {
  const wrap = $('type-filters');
  for (const [key, t] of Object.entries(TYPES)) {
    const box = el('input', { type: 'checkbox', checked: true });
    box.onchange = () => {
      if (box.checked) state.types.add(key); else state.types.delete(key);
      render();
    };
    wrap.append(el('label', {}, box, el('span', { className: 'dot', style: `background:${t.color}` }), t.label));
  }
  $('range').onchange = (e) => {
    const v = e.target.value;
    state.rangeDays = v === 'all' || v.startsWith('year:') ? v : Number(v);
    render();
  };
}

map.on('moveend', renderList);

// ---------- search ----------
const results = $('search-results');

function localMatches(q) {
  const needle = q.toLowerCase();
  return allSites()
    .filter((s) => `${s.name} ${s.borough || ''} ${s.operator || ''}`.toLowerCase().includes(needle))
    .slice(0, 5);
}

async function geocode(q) {
  const params = new URLSearchParams({
    q,
    format: 'jsonv2',
    limit: '6',
    countrycodes: 'gb',
    viewbox: `${b.west},${b.north},${b.east},${b.south}`,
    bounded: '1',
  });
  const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Search failed (${res.status})`);
  return res.json();
}

function showResults(items, message) {
  results.replaceChildren();
  for (const item of items) {
    const btn = el('button', { type: 'button' }, el('strong', {}, item.title), el('span', { className: 'muted small block' }, item.sub));
    btn.onclick = () => { results.hidden = true; item.go(); };
    results.append(el('li', {}, btn));
  }
  if (message) results.append(el('li', { className: 'muted note' }, message));
  results.hidden = false;
}

$('search-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const q = $('search-input').value.trim();
  if (q.length < 2) return;
  const local = localMatches(q).map((s) => ({ title: s.name, sub: TYPES[s.type].label, go: () => focusSite(s) }));
  showResults(local, 'Searching…');
  try {
    const places = (await geocode(q)).map((p) => ({
      title: p.display_name.split(',').slice(0, 2).join(','),
      sub: p.display_name.split(',').slice(2, 5).join(',').trim() || 'Place',
      go: () => {
        const at = [Number(p.lat), Number(p.lon)];
        if (p.boundingbox) {
          const [s, n, w, e] = p.boundingbox.map(Number);
          map.fitBounds([[s, w], [n, e]], { maxZoom: 16 });
        } else {
          map.setView(at, 16);
        }
        searchPin?.remove();
        searchPin = L.marker(at, { title: p.display_name }).addTo(map);
      },
    }));
    const all = [...local, ...places];
    showResults(all, all.length ? '' : 'Nothing found in London for that search.');
  } catch {
    showResults(local, 'Place search is unavailable right now.');
  }
});

document.addEventListener('click', (ev) => {
  if (!$('search-form').contains(ev.target)) results.hidden = true;
});
$('search-input').addEventListener('keydown', (ev) => { if (ev.key === 'Escape') results.hidden = true; });

// ---------- adding a camera ----------
function setPlacing(on) {
  state.placing = on;
  $('place-banner').hidden = !on;
  $('map').classList.toggle('placing', on);
}

function endAdd() {
  setPlacing(false);
  state.draft?.remove();
  state.draft = null;
  $('add-panel').hidden = true;
  $('add-form').reset();
}

function showCoords() {
  const { lat, lng } = state.draft.getLatLng();
  $('add-coords').textContent = `Pin at ${lat.toFixed(5)}, ${lng.toFixed(5)} — drag it to adjust.`;
}

$('add-btn').onclick = () => {
  endAdd();
  $('submit-panel').hidden = true;
  setPlacing(true);
};
$('cancel-place').onclick = endAdd;
$('cancel-add').onclick = endAdd;

map.on('click', (ev) => {
  if (!state.placing) return;
  if (!inLondon(ev.latlng.lat, ev.latlng.lng)) {
    $('place-banner').firstChild.textContent = 'That is outside London — click somewhere inside. ';
    return;
  }
  setPlacing(false);
  state.draft = L.marker(ev.latlng, { draggable: true }).addTo(map);
  state.draft.on('dragend', showCoords);
  showCoords();
  $('add-panel').hidden = false;
  $('add-panel').scrollIntoView({ block: 'nearest' });
  $('add-form').elements.name.focus();
});

$('add-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const data = Object.fromEntries(new FormData(ev.target));
  const { lat, lng } = state.draft.getLatLng();
  const { camera, error } = validateCamera({ ...data, lat, lng });
  if (error) {
    $('add-coords').textContent = error;
    return;
  }
  camera.id = `mine-${Date.now().toString(36)}`;
  state.pending.push(camera);
  savePending();
  endAdd();
  render();
  showSubmit(camera);
});

function repoSlug() {
  const configured = window.LFR_CONFIG?.repo;
  if (configured) return configured;
  const owner = /^([^.]+)\.github\.io$/.exec(location.hostname)?.[1];
  const repo = location.pathname.split('/').filter(Boolean)[0];
  return owner && repo ? `${owner}/${repo}` : '';
}

function showSubmit(camera) {
  const { id, pending, ...clean } = camera;
  const body = issueBody(clean);
  const actions = $('submit-actions');
  const text = $('submit-text');
  actions.replaceChildren();
  const slug = repoSlug();
  if (slug) {
    const params = new URLSearchParams({ title: `Camera: ${clean.name}`, body, labels: 'camera-submission' });
    actions.append(el('a', {
      className: 'button primary',
      href: `https://github.com/${slug}/issues/new?${params}`,
      target: '_blank',
      rel: 'noopener noreferrer',
    }, 'Send for review on GitHub'));
    text.hidden = true;
  } else {
    actions.textContent = 'Copy this text and send it to whoever runs this map:';
    text.value = body;
    text.hidden = false;
  }
  $('submit-panel').hidden = false;
  $('submit-panel').scrollIntoView({ block: 'nearest' });
}
$('submit-done').onclick = () => { $('submit-panel').hidden = true; };

init();
