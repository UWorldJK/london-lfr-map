# London Facial Recognition Map

A community map of live facial recognition (LFR) in London: Metropolitan Police
deployments from the force's published records, plus fixed and private cameras
reported by the public. Search an area, filter by type and date, and add a camera.

It is a static site with no build step and no server.

## Run it

```bash
npm start
```

Then open http://localhost:8000. Tests run with `npm test`.

## Data

| File | What it holds |
|---|---|
| `data/deployments.json` | Police deployments, imported from the Met's deployment record. This is what the map reads. |
| `data/met-record-*.csv` | Each of the Met's records as a CSV, extracted from its PDF: 2020–2022, 2023–2024, 2025 and 2026 |
| `data/date-fixes.json` | Dates that are mistyped in the Met's record, with the corrected date |
| `data/geocode-overrides.json` | Locations placed by hand because the geocoder got them wrong |
| `data/geocode-cache.json` | Coordinates for every deployment location |
| `data/cameras.json` | Cameras reported by the public and approved by a maintainer |

There is no database. The site is static and reads these JSON files, so updating
the map means changing the files and pushing them to GitHub. Nothing on the map
is invented: every deployment comes from the Met's record, and every coordinate
comes from OpenStreetMap or from a hand placement listed in
`data/geocode-overrides.json` with a note saying why.

## Updating the Met deployments

The Met publishes its LFR deployment records at
https://www.met.police.uk/advice/advice-and-information/fr/facial-recognition-technology/.
There are four records: 2020–2022 (`lfr-deployment-grid.pdf`), 2023–2024
(`lfr-deployment-grid-2023-to-2024.pdf`), 2025, and 2026, which is a PDF that
grows as the year goes on. The older records are laid out differently, and the
extraction script reads all three layouts. To bring the map up to
date, you need Node 20 or later and Python 3.

### 1. Download the record

Open the record's link in a browser and save the PDF into this folder. The Met's
site blocks scripts and `curl`, so it has to be downloaded by hand. The 2026
record is at
https://www.met.police.uk/SysSiteAssets/media/downloads/force-content/met/advice/lfr/deployment-records/live-facial-recognition-deployment-record-2026.

### 2. Turn the PDF into a CSV

One time only, set up the PDF reader:

```bash
python3 -m venv .venv
.venv/bin/pip install -r scripts/requirements.txt
```

Then:

```bash
.venv/bin/python scripts/extract-met-pdf.py live-facial-recognition-deployment-record-2026.pdf data/met-record-2026.csv
```

It prints how many deployments it found, plus any dates it could not read or
that are out of order. The record is in date order, so an out-of-order date is
almost always a typo in the PDF (for example `28/05/25` listed between two
`28/05/26` rows). For each one, look at the rows either side in the PDF, add an
entry to `data/date-fixes.json` with the location and date exactly as the script
printed them, and run this step again. The map shows the original value as
"Date as published" next to the corrected one.

### 3. Find coordinates for new locations

```bash
node scripts/geocode-locations.mjs data/met-record-2026.csv
```

Locations that are already in `data/geocode-cache.json` are skipped, so this only
looks up new ones. It uses OpenStreetMap's Nominatim at one request a second, so
expect about a minute per 50 new locations. It is safe to stop and run again.

When it finishes it lists the matches to check by eye. These are the ones where
the first search failed or only a whole area matched. Look each one up on a map.
Common mistakes are a street with the same name in another borough (for example
"High Street, Bromley" matching Bromley-by-Bow) or a town centre instead of a
street. For each wrong one, add it to `data/geocode-overrides.json`:

```json
"High St, Hounslow": { "lat": 51.4696, "lng": -0.3577, "note": "Hounslow High Street" }
```

Use `null` instead to leave a location off the map when you cannot tell where it
is. The key must match the location exactly as the record writes it. To get
coordinates, right-click the spot on https://www.openstreetmap.org and choose
"Show address". Then run the script again to apply the overrides.

### 4. Import

```bash
B=https://www.met.police.uk/SysSiteAssets/media/downloads/force-content/met/advice/lfr/deployment-records
node scripts/import-met-record.mjs \
  data/met-record-2020-2022.csv --source "$B/lfr-deployment-grid.pdf" \
  data/met-record-2023-2024.csv --source "$B/lfr-deployment-grid-2023-to-2024.pdf" \
  data/met-record-2025.csv --source "$B/live-facial-recognition-deployment-record-2025.pdf" \
  data/met-record-2026.csv --source "$B/live-facial-recognition-deployment-record-2026"
```

Give every year's CSV, each followed by the link to its record. This rewrites
`data/deployments.json` from the files given, so a year left off the command is
left off the map. It prints how many deployments it wrote
and lists any that have no coordinates. Those are left off the map.

### 5. Check and publish

```bash
npm test
npm start
```

Open http://localhost:8000 and check that the new deployments appear. Then
commit and push:

```bash
git add data
git commit -m "Update Met deployments to <date of the last deployment>"
git push
```

Render updates the live site a few minutes after the push. Don't commit
the PDF; `.gitignore` leaves it out.

### Other CSV records

`import-met-record.mjs` reads any CSV with a date column and a location column.
Columns are matched by header name, and every other column is shown in the map
popup. Its `--geocode` flag does a simpler lookup than step 3 and is kept for
records that already have clean addresses.

## How people add cameras

"Add a camera" drops a pin and saves the camera in the visitor's browser. "Send
for review" opens a pre-filled GitHub issue in this repository. When a maintainer
adds the `approved` label to that issue, the `Add approved camera` workflow adds
it to `data/cameras.json` and closes the issue.

On GitHub Pages the repository is detected from the URL. Hosted elsewhere, set
`repo` in `config.js`.

## Publishing

The site is hosted on Render as a static site, set up from `render.yaml`. Every
push to `main` runs the tests and, if they pass, deploys. There is no server or
container; Render serves the files as they are.

To set it up again: in Render, choose New > Blueprint, connect this repository,
and apply. `config.js` names the repository that receives camera submissions;
change it if the repository moves.

It also works on GitHub Pages (Settings > Pages > `main` branch, root folder),
where the repository is detected from the URL.

## Terms

`terms.html` is the site's terms of use, linked from the map's footer. It says the
map is for information only and that the maintainers are not responsible for the
cameras or for anything that happens to them.

## Credits

Map data © OpenStreetMap contributors. Map library: Leaflet (BSD 2-Clause, in `vendor/leaflet`).
