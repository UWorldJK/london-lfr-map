// Shared, DOM-free logic. Used by the page and by the Node scripts and tests.

export const LONDON = {
  center: [51.5074, -0.1278],
  zoom: 11,
  bbox: { west: -0.52, south: 51.28, east: 0.34, north: 51.7 },
};

export const TYPES = {
  'met-deployment': { label: 'Police LFR deployment', color: '#ff4f45' },
  'fixed-police': { label: 'Fixed police LFR camera', color: '#a77bff' },
  private: { label: 'Private / retail facial recognition', color: '#ffa43a' },
  other: { label: 'Other / unsure', color: '#7fa3b5' },
};

export function inLondon(lat, lng) {
  const b = LONDON.bbox;
  return Number.isFinite(lat) && Number.isFinite(lng)
    && lat >= b.south && lat <= b.north && lng >= b.west && lng <= b.east;
}

export function safeUrl(value) {
  try {
    const u = new URL(String(value));
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '';
  } catch {
    return '';
  }
}

const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// Validates a camera submitted by a member of the public. Returns
// { camera } on success or { error } describing the first problem.
export function validateCamera(input) {
  if (!input || typeof input !== 'object') return { error: 'Submission is not an object' };
  const lat = Number(input.lat);
  const lng = Number(input.lng);
  if (!inLondon(lat, lng)) return { error: 'Location is outside London' };
  const type = Object.hasOwn(TYPES, input.type) ? input.type : null;
  if (!type) return { error: 'Unknown camera type' };
  const name = clean(input.name, 120);
  if (!name) return { error: 'A name or location is required' };
  const seen = /^\d{4}-\d{2}-\d{2}$/.test(input.seen ?? '') ? input.seen : '';
  return {
    camera: {
      type,
      name,
      operator: clean(input.operator, 120),
      description: clean(input.description, 600),
      seen,
      sourceUrl: safeUrl(input.sourceUrl),
      lat: Math.round(lat * 1e6) / 1e6,
      lng: Math.round(lng * 1e6) / 1e6,
    },
  };
}

// Turns the Met deployment list into one site per location, newest event first.
export function groupDeployments(deployments) {
  const sites = new Map();
  let unlocated = 0;
  for (const d of deployments) {
    if (!Number.isFinite(d.lat) || !Number.isFinite(d.lng)) { unlocated++; continue; }
    const key = `${d.lat.toFixed(4)},${d.lng.toFixed(4)}`;
    if (!sites.has(key)) {
      sites.set(key, {
        id: `met-${key}`,
        type: 'met-deployment',
        name: d.location,
        operator: 'Metropolitan Police',
        borough: d.borough || '',
        lat: d.lat,
        lng: d.lng,
        events: [],
      });
    }
    sites.get(key).events.push(d);
  }
  for (const s of sites.values()) s.events.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return { sites: [...sites.values()], unlocated };
}

// rangeDays: a number of days, 'all', or a year or span of years written as
// 'year:2025' or 'year:2020-2022'. Fixed cameras are always shown.
export function siteVisible(site, { types, rangeDays, today = new Date() }) {
  if (!types.has(site.type)) return false;
  if (!site.events || rangeDays === 'all') return true;
  const years = /^year:(\d{4})(?:-(\d{4}))?$/.exec(String(rangeDays));
  if (years) {
    const from = `${years[1]}-01-01`;
    const to = `${years[2] || years[1]}-12-31`;
    return site.events.some((e) => e.date && e.date >= from && e.date <= to);
  }
  const cutoff = new Date(today.getTime() - rangeDays * 86400000).toISOString().slice(0, 10);
  return site.events.some((e) => e.date && e.date >= cutoff);
}

export function issueBody(camera) {
  const lines = [
    '### Camera submission',
    '',
    `- **Type:** ${TYPES[camera.type].label}`,
    `- **Name / location:** ${camera.name}`,
    `- **Operator:** ${camera.operator || 'not given'}`,
    `- **Date seen:** ${camera.seen || 'not given'}`,
    `- **Coordinates:** ${camera.lat}, ${camera.lng}`,
    `- **Map:** https://www.openstreetmap.org/?mlat=${camera.lat}&mlon=${camera.lng}#map=18/${camera.lat}/${camera.lng}`,
    `- **Source:** ${camera.sourceUrl || 'not given'}`,
    '',
    camera.description || '_No description._',
    '',
    'Machine-readable copy (please leave as is):',
    '',
    '```json',
    JSON.stringify(camera, null, 2),
    '```',
  ];
  return lines.join('\n');
}

export function parseIssueBody(body) {
  const m = /```json\s*([\s\S]*?)```/.exec(String(body ?? ''));
  if (!m) return { error: 'No JSON block found in the issue' };
  try {
    return validateCamera(JSON.parse(m[1]));
  } catch {
    return { error: 'The JSON block could not be parsed' };
  }
}

export function formatDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return iso || 'date unknown';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${Number(m[3])} ${months[Number(m[2]) - 1]} ${m[1]}`;
}
