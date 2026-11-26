#!/usr/bin/env node
// Adds the camera described in a submission issue to data/cameras.json.
// Reads the issue text from ISSUE_BODY and its number from ISSUE_NUMBER.

import { readFile, writeFile } from 'node:fs/promises';
import { parseIssueBody } from '../lib.js';

const path = new URL('../data/cameras.json', import.meta.url);
const { camera, error } = parseIssueBody(process.env.ISSUE_BODY);
if (error) {
  console.error(`Cannot add camera: ${error}`);
  process.exit(1);
}

const data = JSON.parse(await readFile(path, 'utf8'));
const issue = Number(process.env.ISSUE_NUMBER) || null;
const id = issue ? `issue-${issue}` : `cam-${Date.now().toString(36)}`;
if (data.cameras.some((c) => c.id === id)) {
  console.log(`${id} is already on the map.`);
  process.exit(0);
}
data.cameras.push({ id, ...camera, added: new Date().toISOString().slice(0, 10) });
await writeFile(path, `${JSON.stringify(data, null, 2)}\n`);
console.log(`Added ${id}: ${camera.name}`);
