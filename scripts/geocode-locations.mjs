#!/usr/bin/env node
// Finds coordinates for the locations in a Met deployment record CSV and saves
// them to data/geocode-cache.json, which import-met-record.mjs reads.
//
//   node scripts/geocode-locations.mjs record.csv [--dry]
//
// Manual placements in data/geocode-overrides.json are applied first: an entry
// with lat/lng puts that location there, and null keeps it off the map. Locations
// already in the cache are skipped. The rest are looked up on OpenStreetMap's
// Nominatim, one request a second. The record writes places like
// "Edgware Road, J/W Penfold Pl" or "Tooting B'way o/s Stn", so each is tried as
// a few cleaned-up queries: the side street or landmark first (it is near the
// spot), then the main street, then the area.
//
// Every match that was not the first query, or that only matched a whole area,
// is listed at the end. Check those by eye and add any that are wrong to
// data/geocode-overrides.json. --dry prints the queries without sending them.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { LONDON } from '../lib.js';
import { parseCsv, rowsToDeployments } from './import-met-record.mjs';

const root = new URL('..', import.meta.url);
const cachePath = new URL('data/geocode-cache.json', root);
const overridesPath = new URL('data/geocode-overrides.json', root);

const ABBREVIATIONS = [
  [/\bStn\b\.?/gi, 'Station'],
  [/\bRd\b\.?/gi, 'Road'],
  [/\bSt\b\.?(?=\s*(?:,|$|\(|\b(?:j\/w|jw|jct|o\/s|os)\b))/gi, 'Street'],
  [/\bSt\.?\s*(?=[A-Z])/g, 'St '],
  [/\bSq\b\.?|\bSqu\b/gi, 'Square'],
  [/\bGdns?\b\.?/gi, 'Garden'],
  [/\bPk\b/gi, 'Park'],
  [/\bPl\b\.?/gi, 'Place'],
  [/\bAve?\b\.?/gi, 'Avenue'],
  [/\bB[’']way\b/gi, 'Broadway'],
  [/\bHippodrone\b/gi, 'Hippodrome'],
  [/\bSteet\b/gi, 'Street'],
  [/\bNoth\b/g, 'North'],
];
// "j/w" (junction with), "o/s" (outside), "op" (opposite) and similar split a location in two.
const SPLIT = /\s*,?\s*\b(?:j\/w|jw|jct|junction(?: with)?|o\/\s?s|os|outside|near|op|opp(?:osite)?|by)\b\.?\s*/i;
// Queries that would match somewhere arbitrary on their own.
const GENERIC = /^(station|tube station|underground|high (street|road)|the broadway|broadway|asda|lidl|argos|kfc|footlocker|mcdonalds|primark|boots|tesco|sainsbury'?s|cafe nero|market|shopping centre)$/i;
const trim = (s) => s.replace(/^[ ,]+|[ ,]+$/g, '');

function tidy(location) {
  // Older records write "Borough – Street" and add notes in brackets.
  const plain = location.replace(/\([^)]*\)/g, ' ').replace(/\s+[–-]\s+/g, ', ');
  return trim(ABBREVIATIONS.reduce((s, [re, to]) => s.replace(re, to), plain)
    .replace(/\.+/g, '').replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', '));
}

export function queries(location) {
  const s = tidy(location);
  const parts = s.split(SPLIT).map(trim).filter(Boolean);
  const pieces = s.replace(SPLIT, ', ').split(',').map((p) => p.trim()).filter(Boolean);
  const out = [];
  if (parts.length > 1) {
    const [main, other] = parts;
    const side = /^(tube |underground |br |train |rail )?(station|underground|tube|br)$/i.test(other) ? `${main} Station` : other;
    const area = main.includes(',') ? main.split(',').at(-1).trim() : main;
    out.push(`${side}, ${area}`, `${side}, ${main}`);
  }
  out.push(s.replace(SPLIT, ', '), pieces.slice(0, 2).join(', '), pieces.slice(-2).join(', '), pieces[0], pieces.at(-1));
  return [...new Set(out.map(trim))].filter((q) => q.length > 3 && !GENERIC.test(q));
}

async function search(q, tries = 3) {
  const b = LONDON.bbox;
  const params = new URLSearchParams({
    q: `${q}, London`, format: 'jsonv2', limit: '1', countrycodes: 'gb',
    viewbox: `${b.west},${b.north},${b.east},${b.south}`, bounded: '1',
  });
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
      headers: { 'User-Agent': 'lfr-map-importer/1.0' },
    });
    if (!res.ok) throw new Error(`Nominatim returned ${res.status}`);
    return (await res.json())[0];
  } catch (err) {
    if (tries <= 1) throw err;
    await new Promise((r) => setTimeout(r, 5000));
    return search(q, tries - 1);
  } finally {
    await new Promise((r) => setTimeout(r, 1100));
  }
}

async function main() {
  const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!file) {
    console.error('Usage: node scripts/geocode-locations.mjs record.csv [--dry]');
    process.exit(1);
  }
  const rows = parseCsv((await readFile(file, 'utf8')).replace(/^﻿/, ''));
  const locations = [...new Set(rowsToDeployments(rows).deployments.map((d) => d.location))];

  if (process.argv.includes('--dry')) {
    for (const l of locations) console.log(`${l}\n    ${queries(l).join(' | ')}`);
    return;
  }

  const cache = JSON.parse(await readFile(cachePath, 'utf8').catch(() => '{}'));
  const overrides = JSON.parse(await readFile(overridesPath, 'utf8').catch(() => '{}'));
  for (const [location, spot] of Object.entries(overrides)) {
    if (spot) cache[location.toLowerCase()] = { lat: spot.lat, lng: spot.lng, matched: spot.note || 'Placed by hand' };
    else delete cache[location.toLowerCase()];
  }

  const todo = locations.filter((l) => !(l.toLowerCase() in cache) && overrides[l] !== null);
  console.log(`${locations.length} locations, ${todo.length} to look up.`);
  const review = [];
  const save = () => writeFile(cachePath, `${JSON.stringify(cache, null, 2)}\n`);
  for (const [n, location] of todo.entries()) {
    const tried = queries(location);
    let hit, query;
    for (query of tried) if ((hit = await search(query))) break;
    if (hit) {
      cache[location.toLowerCase()] = { lat: Number(hit.lat), lng: Number(hit.lon), matched: hit.display_name };
      const areaOnly = hit.category === 'boundary' || (hit.category === 'place' && hit.type !== 'square');
      if (query !== tried[0] || areaOnly) review.push(`${location}\n    searched "${query}" -> ${hit.display_name}`);
    } else review.push(`${location}\n    NOT FOUND (tried ${tried.map((q) => `"${q}"`).join(', ')})`);
    console.log(`${n + 1}/${todo.length} ${location} -> ${hit ? hit.display_name : 'not found'}`);
    await save();
  }
  await save();
  if (review.length) console.log(`\nCheck these ${review.length} by eye:\n${review.join('\n')}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
