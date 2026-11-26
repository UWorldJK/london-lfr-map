#!/usr/bin/env python3
"""Converts the Met's LFR deployment record PDF into a CSV the importer can read.

    python3 scripts/extract-met-pdf.py record.pdf data/met-record-2026.csv

Needs pdfplumber (pip install -r scripts/requirements.txt).

The PDF table wraps long locations over several lines and sometimes over a page
break; those pieces are joined back together. The two-line column headers are
merged ("Deployment" + "Location" -> "Deployment Location"). The purpose
reference table on the last page is dropped.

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


def clean(cell):
    return ' '.join((cell or '').split())


def read_tables(path):
    header, rows = None, []
    with pdfplumber.open(path) as pdf:
        for page in pdf.pages:
            for table in page.extract_tables():
                for raw in table:
                    cells = [clean(c) for c in raw]
                    if not any(cells):
                        continue
                    if cells[0].lower() == 'deployment':
                        header = header or cells
                        continue
                    rows.append(cells)
    if header is None:
        sys.exit('No table with a "Deployment" header was found in the PDF.')
    return header, rows


def main():
    if len(sys.argv) != 3:
        sys.exit('Usage: python3 scripts/extract-met-pdf.py record.pdf out.csv')
    header, rows = read_tables(sys.argv[1])
    width = len(header)

    # The second header line ("Location", "", "", "", "Size", "Setting", ...) is the first row.
    second = rows.pop(0) if rows and rows[0][0].lower() == 'location' else [''] * width
    header = [f'{a} {b}'.strip() for a, b in zip(header, second)] + ['Date as published']

    out = []
    for r in rows:
        if len(r) != width:
            continue  # the purpose reference table on the last page
        if not any(r[1:]):
            out[-1][0] += ' ' + r[0]  # location that ran over a page break
            continue
        out.append(r + [''])

    fixes = json.loads(FIXES.read_text()) if FIXES.exists() else []
    for fix in fixes:
        hits = [r for r in out if r[0] == fix['location'] and r[1] == fix['published']]
        if not hits:
            print(f'Date fix not used: {fix["location"]} {fix["published"]}', file=sys.stderr)
        for r in hits:
            r[1], r[-1] = fix['date'], fix['published']

    def parse(value):
        try:
            return datetime.datetime.strptime(value, '%d/%m/%y')
        except ValueError:
            return None

    previous = None
    for r in out:
        d = parse(r[1]) if re.fullmatch(r'\d{1,2}/\d{1,2}/\d{2}', r[1]) else None
        if d is None:
            print(f'Unreadable date: {r[0]} "{r[1]}"', file=sys.stderr)
        elif previous and d < previous:
            print(f'Out of sequence: {r[0]} {r[1]} comes after {previous:%d/%m/%y}', file=sys.stderr)
        previous = d or previous

    with open(sys.argv[2], 'w', newline='') as f:
        csv.writer(f).writerows([header] + out)
    print(f'Wrote {len(out)} deployments to {sys.argv[2]}')


if __name__ == '__main__':
    main()
