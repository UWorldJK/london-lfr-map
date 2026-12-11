import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCamera, groupDeployments, siteVisible, issueBody, parseIssueBody, safeUrl } from '../lib.js';
import { parseCsv, parseDate, rowsToDeployments } from '../scripts/import-met-record.mjs';

const good = { type: 'private', name: ' Shop  entrance ', lat: 51.5, lng: -0.1, seen: '2026-03-01', sourceUrl: 'https://example.org/a' };

test('validateCamera cleans a good submission', () => {
  const { camera } = validateCamera(good);
  assert.equal(camera.name, 'Shop entrance');
  assert.equal(camera.sourceUrl, 'https://example.org/a');
});

test('validateCamera rejects bad input', () => {
  assert.match(validateCamera({ ...good, lat: 53.4, lng: -2.2 }).error, /outside London/);
  assert.match(validateCamera({ ...good, type: 'constructor' }).error, /type/);
  assert.match(validateCamera({ ...good, name: '  ' }).error, /name/);
  assert.equal(validateCamera({ ...good, sourceUrl: 'javascript:alert(1)' }).camera.sourceUrl, '');
  assert.equal(safeUrl('data:text/html,x'), '');
});

test('a submission survives the issue round trip', () => {
  const { camera } = validateCamera(good);
  assert.deepEqual(parseIssueBody(issueBody(camera)).camera, camera);
  assert.ok(parseIssueBody('no json here').error);
  assert.ok(parseIssueBody('```json\n{"lat": 1}\n```').error);
});

test('deployments group by location and filter by date', () => {
  const { sites, unlocated } = groupDeployments([
    { date: '2026-01-05', location: 'A', lat: 51.5, lng: -0.1 },
    { date: '2026-06-01', location: 'A', lat: 51.5, lng: -0.1 },
    { date: '2026-02-01', location: 'B', lat: null, lng: null },
  ]);
  assert.equal(sites.length, 1);
  assert.equal(unlocated, 1);
  assert.equal(sites[0].events[0].date, '2026-06-01');
  const types = new Set(['met-deployment']);
  const today = new Date('2026-06-20T00:00:00Z');
  assert.equal(siteVisible(sites[0], { types, rangeDays: 30, today }), true);
  assert.equal(siteVisible(sites[0], { types, rangeDays: 30, today: new Date('2026-09-01T00:00:00Z') }), false);
  assert.equal(siteVisible(sites[0], { types, rangeDays: 'all', today }), true);
  assert.equal(siteVisible(sites[0], { types, rangeDays: 'year:2026', today }), true);
  assert.equal(siteVisible(sites[0], { types, rangeDays: 'year:2020-2022', today }), false);
  assert.equal(siteVisible(sites[0], { types: new Set(), rangeDays: 'all', today }), false);
});

test('parseDate reads the usual UK formats', () => {
  assert.equal(parseDate('2026-01-08'), '2026-01-08');
  assert.equal(parseDate('08/01/2026'), '2026-01-08');
  assert.equal(parseDate('Thursday 8th January 2026'), '2026-01-08');
  assert.equal(parseDate('31/02/2026'), '');
  assert.equal(parseDate('Total'), '');
});

test('CSV rows become deployments', () => {
  const csv = 'Live Facial Recognition record\r\nDate,Location,Borough,Start time,End time,Alerts,Notes\r\n'
    + '08/01/2026,"High Street, Croydon",Croydon,10:00,16:00,3,"said ""hi"""\r\n'
    + ',,,,,,\r\nTotal,,,,,3,\r\n';
  const cache = { 'high street, croydon': { lat: 51.372, lng: -0.1 } };
  const { deployments, skipped } = rowsToDeployments(parseCsv(csv), cache);
  assert.equal(deployments.length, 1);
  assert.equal(skipped.length, 1);
  const d = deployments[0];
  assert.deepEqual([d.date, d.location, d.borough, d.start, d.end, d.lat], ['2026-01-08', 'High Street, Croydon', 'Croydon', '10:00', '16:00', 51.372]);
  assert.deepEqual(d.stats, { Alerts: '3', Notes: 'said "hi"' });
});

test('queries tries the side street first and never a bare landmark', async () => {
  const { queries } = await import('../scripts/geocode-locations.mjs');
  assert.deepEqual(queries('Edgware Road, J/W Penfold Pl').slice(0, 2), ['Penfold Place, Edgware Road', 'Edgware Road, Penfold Place']);
  assert.equal(queries('Tooting Broadway o/s Station')[0], 'Tooting Broadway Station, Tooting Broadway');
  assert.equal(queries('Clapham Jct, St John’s Hill').some((q) => q.includes('Street John')), false);
  assert.equal(queries('Bruce Grove o/s Asda').includes('Asda'), false);
});
