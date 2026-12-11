#!/usr/bin/env python3
"""Converts one of the Met's LFR deployment record PDFs into a CSV the importer can read.

    python3 scripts/extract-met-pdf.py record.pdf data/met-record-2026.csv

Needs pdfplumber (pip install -r scripts/requirements.txt).

The Met has published its records in three layouts, and all three are read:

- 2020 to 2022 (lfr-deployment-grid.pdf): 12 columns, with a purpose reference
  number and alert "engagements".
- 2023 to 2024 (lfr-deployment-grid-2023-to-2024.pdf): 16 columns. Early pages give
  a purpose reference number, later pages a use case.
- 2025 onwards (live-facial-recognition-deployment-record-<year>.pdf): 16 columns
  with a use case.

A row is a deployment when its second cell is a date. The PDF wraps long locations
over several lines and sometimes over a page break; those pieces are joined back
together. Header rows and the reference tables on the last pages are dropped.

Dates that are mistyped in the record are corrected from data/date-fixes.json,
and the published value is kept in a "Date as published" column. Any date still
out of sequence afterwards is printed so it can be checked and added there.
"""

import csv
import datetime
import json
import pathlib
import re
import sys

import pdfplumber

FIXES = pathlib.Path(__file__).resolve().parent.parent / 'data' / 'date-fixes.json'
DATE = re.compile(r'\d{1,2}/\d{1,2}/\d{2}')

# Column names for each layout, matched by how many cells a deployment row has.
# The 16-column names are those of the 2025 and 2026 records.
LAYOUT_16 = [
    'Deployment Location', 'Date', 'Duration', 'LFR Use Case', 'Watchlist Size',
    'Min Threshold Setting', 'Total Alerts', 'True Alerts Confirmed', 'True Alerts Unconfirmed',
    'False Alerts Confirmed', 'False Alerts Unconfirmed', 'False Alert Rate',
    'Outcome - Arrest', 'Outcome - Other', 'No action', 'Faces seen (estimate)',
]
LAYOUT_12 = [
    'Deployment Location', 'Date', 'LFR Purpose Reference', 'Watchlist Size', 'Total Alerts',
    'False Alerts Confirmed', 'False Alert Engagements', 'True Alerts', 'True Alert Engagements',
    'Arrests / Disposals', 'Faces seen (estimate)', 'False Alert Rate',
]


def clean(cell):
    return ' '.join((cell or '').split())


def is_header(text):
    return ' '.join(text.split()).lower().startswith(('deployment', 'location'))


def read_rows(path):
    """Yields each deployment as a dict, in the order the PDF lists them."""
    out = []
    with pdfplumber.open(path) as pdf:
        for page in pdf.pages:
            for table in page.extract_tables():
                head = ' '.join(clean(c) for row in table[:3] for c in row).lower()
                purpose = 'purpose' in head and 'use case' not in head
                for raw in table:
                    cells = [clean(c) for c in raw if c is not None]
                    if len(cells) < 2:
                        continue
                    if DATE.fullmatch(cells[1].replace(' ', '')) or re.fullmatch(r'\d{2,4}/\d{1,2}/ ?\d{2}', cells[1]):
                        names = {16: LAYOUT_16, 12: LAYOUT_12}.get(len(cells))
                        if names is None:
                            print(f'Row with {len(cells)} cells skipped: {cells}', file=sys.stderr)
                            continue
                        row = dict(zip(names, cells))
                        if purpose and len(cells) == 16:
                            row['LFR Purpose Reference'] = row.pop('LFR Use Case')
                        out.append(row)
                    elif out and cells[0] and not any(cells[1:]) and not is_header(cells[0]) \
                            and len(raw) >= 12:
                        # a location that ran over a page break
                        out[-1]['Deployment Location'] += ' ' + cells[0]
    if not out:
        sys.exit('No deployments were found in the PDF.')
    return out


def main():
    if len(sys.argv) != 3:
        sys.exit('Usage: python3 scripts/extract-met-pdf.py record.pdf out.csv')
    out = read_rows(sys.argv[1])
    for r in out:
        r['Date as published'] = ''

    years = {r['Date'][-2:] for r in out}
    fixes = json.loads(FIXES.read_text()) if FIXES.exists() else []
    for fix in fixes:
        hits = [r for r in out if r['Deployment Location'] == fix['location'] and r['Date'] == fix['published']]
        if not hits and fix['date'][-2:] in years:
            print(f'Date fix not used: {fix["location"]} {fix["published"]}', file=sys.stderr)
        for r in hits:
            r['Date'], r['Date as published'] = fix['date'], fix['published']

    def parse(value):
        try:
            return datetime.datetime.strptime(value, '%d/%m/%y')
        except ValueError:
            return None

    previous = None
    for r in out:
        d = parse(r['Date']) if DATE.fullmatch(r['Date']) else None
        if d is None:
            print(f'Unreadable date: {r["Deployment Location"]} "{r["Date"]}"', file=sys.stderr)
        elif previous and d < previous:
            print(f'Out of sequence: {r["Deployment Location"]} {r["Date"]} comes after {previous:%d/%m/%y}', file=sys.stderr)
        previous = d or previous

    header = []
    for r in out:
        header += [k for k in r if k not in header]
    header.append(header.pop(header.index('Date as published')))
    with open(sys.argv[2], 'w', newline='') as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows([r.get(k, '') for k in header] for r in out)
    print(f'Wrote {len(out)} deployments to {sys.argv[2]}')


if __name__ == '__main__':
    main()
