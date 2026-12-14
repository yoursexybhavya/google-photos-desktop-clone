import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabases } from '../src/main/db/database';

async function testOrganizeJobsSchema(): Promise<void> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fotosk-d1-schema-'));
  const dbs = openDatabases(tmp);
  try {
    const tables = dbs.libraryDb
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='organize_jobs'")
      .all() as Array<{ name: string }>;
    assert.equal(tables.length, 1, 'organize_jobs table must exist');
    const ver = dbs.libraryDb.prepare('SELECT version FROM schema_migrations WHERE version = 3').get() as
      | { version: number }
      | undefined;
    assert.equal(ver?.version, 3, 'schema version 3 must be recorded');
  } finally {
    dbs.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  await testOrganizeJobsSchema();
  console.log(JSON.stringify({ organizeD1Check: 'PASS' }));
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
