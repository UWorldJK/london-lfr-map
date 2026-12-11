#!/usr/bin/env node
// Converts Met Police LFR deployment records (saved as CSV) into data/deployments.json.
//
//   node scripts/import-met-record.mjs record.csv [--source <url>] [more.csv [--source <url>]] [--geocode]
//
// Give every yearly record at once: the output is rebuilt from the files given, so
// a record left off the command is left off the map. Each --source names the
// published record for the file just before it.
//
// Columns are matched by header name, so the column order does not matter. A row
// needs a date and a location; latitude/longitude columns are used when present.
// Every other column is kept as a statistic and shown in the map popup.
// Locations without coordinates are looked up in data/geocode-cache.json, and with
// --geocode any that are missing are fetched from OpenStreetMap's Nominatim
// (one request per second) and added to that cache. Check new cache entries by eye.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { LONDON, inLondon } from '../lib.js';

const root = new URL('..', import.meta.url);
const COLUMN = {
  date: /^(deployment )?date/i,
  location: /location|where|site|address|street/i,
  borough: /borough|bcu/i,
  lat: /^lat/i,
  lng: /^(lng|lon)/i,
  start: /start/i,
  end: /end|finish/i,
};
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

// Accepts 2026-01-08, 08/01/2026 (day first) and "8 January 2026". Returns ISO or ''.
export function parseDate(value) {
  const s = String(value).trim().replace(/^[A-Za-z]+day,?\s+/, '');
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  let y, mo, d;
  if (m) [, y, mo, d] = m;
  else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(s))) [, d, mo, y] = m;
  else if ((m = /^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3})[A-Za-z]*\.?,?\s+(\d{4})$/.exec(s))) {
    [, d, , y] = m;
    mo = MONTHS.indexOf(m[2].toLowerCase()) + 1;
  } else return '';
  y = Number(y) < 100 ? 2000 + Number(y) : Number(y);
  mo = Number(mo); d = Number(d);
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return '';
  return date.toISOString().slice(0, 10);
}

export function rowsToDeployments(rows, cache = {}) {
  const headerAt = rows.findIndex((r) => r.some((c) => COLUMN.date.test(c.trim())) && r.some((c) => COLUMN.location.test(c.trim())));
  if (headerAt < 0) throw new Error('No header row with both a date and a location column was found');
  const headers = rows[headerAt].map((h) => h.replace(/\s+/g, ' ').trim());
  const roles = {};
  headers.forEach((h, i) => {
    const role = Object.keys(COLUMN).find((k) => !(k in roles) && COLUMN[k].test(h));
    if (role) roles[role] = i;
  });
  const used = new Set(Object.values(roles));
  const deployments = [];
  const skipped = [];
  rows.slice(headerAt + 1).forEach((r, n) => {
    const get = (role) => (roles[role] == null ? '' : (r[roles[role]] ?? '').replace(/\s+/g, ' ').trim());
    const date = parseDate(get('date'));
    const location = get('location');
    if (!date || !location) { skipped.push(headerAt + n + 2); return; }
    let lat = Number.parseFloat(get('lat'));
    let lng = Number.parseFloat(get('lng'));
    const cached = cache[location.toLowerCase()];
    if (!inLondon(lat, lng)) [lat, lng] = cached ? [cached.lat, cached.lng] : [null, null];
    const stats = {};
    headers.forEach((h, i) => {
      const v = (r[i] ?? '').replace(/\s+/g, ' ').trim();
      if (h && v && !used.has(i)) stats[h] = v;
    });
    deployments.push({
      id: `${date}-${deployments.length + 1}`,
      date, location, borough: get('borough'), start: get('start'), end: get('end'), lat, lng, stats,
    });
  });
  return { deployments, skipped };
}

async function lookup(location) {
  const b = LONDON.bbox;
  const params = new URLSearchParams({
    q: `${location}, London`, format: 'jsonv2', limit: '1', countrycodes: 'gb',
    viewbox: `${b.west},${b.north},${b.east},${b.south}`, bounded: '1',
  });
  const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
    headers: { 'User-Agent': 'lfr-map-importer/1.0' },
  });
  if (!res.ok) throw new Error(`Nominatim returned ${res.status}`);
  const [hit] = await res.json();
  return hit ? { lat: Number(hit.lat), lng: Number(hit.lon), matched: hit.display_name } : null;
}

async function main() {
  const args = process.argv.slice(2);
  const records = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--source') {
      if (!records.length) { console.error('--source must follow the CSV it belongs to'); process.exit(1); }
      records.at(-1).source = args[++i] ?? '';
    } else if (!args[i].startsWith('--')) records.push({ file: args[i], source: '' });
  }
  if (!records.length) {
    console.error('Usage: node scripts/import-met-record.mjs record.csv [--source <url>] [more.csv [--source <url>]] [--geocode]');
    process.exit(1);
  }
  const cachePath = new URL('data/geocode-cache.json', root);
  const cache = JSON.parse(await readFile(cachePath, 'utf8').catch(() => '{}'));
  for (const r of records) r.rows = parseCsv((await readFile(r.file, 'utf8')).replace(/^﻿/, ''));
  const build = () => {
    const all = [];
    const skipped = [];
    for (const r of records) {
      const out = rowsToDeployments(r.rows, cache);
      all.push(...out.deployments);
      if (out.skipped.length) skipped.push(`${r.file} lines ${out.skipped.join(', ')}`);
    }
    all.sort((a, b) => a.date.localeCompare(b.date));
    all.forEach((d, i) => { d.id = `${d.date}-${i + 1}`; });
    return { deployments: all, skipped };
  };
  let { deployments, skipped } = build();

  if (args.includes('--geocode')) {
    const missing = [...new Set(deployments.filter((d) => d.lat == null).map((d) => d.location))];
    for (const location of missing) {
      const hit = await lookup(location);
      console.log(hit ? `  ${location} -> ${hit.matched}` : `  ${location} -> not found`);
      if (hit) cache[location.toLowerCase()] = hit;
      await new Promise((r) => setTimeout(r, 1100));
    }
    await writeFile(cachePath, `${JSON.stringify(cache, null, 2)}\n`);
    ({ deployments, skipped } = build());
  }

  const sources = records.map((r) => r.source).filter(Boolean);
  const out = { sources, updated: new Date().toISOString().slice(0, 10), deployments };
  await writeFile(new URL('data/deployments.json', root), `${JSON.stringify(out, null, 2)}\n`);
  const unplaced = deployments.filter((d) => d.lat == null);
  console.log(`Wrote ${deployments.length} deployments (${unplaced.length} without coordinates).`);
  if (skipped.length) console.log(`Skipped rows with no date or location: ${skipped.join('; ')}`);
  if (unplaced.length) console.log(`Not on the map yet: ${[...new Set(unplaced.map((d) => d.location))].join('; ')}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
