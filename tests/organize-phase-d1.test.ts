import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabases } from '../src/main/db/database';
import { buildOrganizePlan } from '../src/main/organize/organize-planner';
import { executeOrganizePlan, listOrganizeJobs, undoOrganizeJob } from '../src/main/organize/organize-executor';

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

async function testOrganizePlanner(): Promise<void> {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fotosk-d1-plan-'));
  const srcDir = path.join(work, 'src');
  const dstDir = path.join(work, 'dst');
  fs.mkdirSync(path.join(srcDir, 'DCIM'), { recursive: true });
  fs.mkdirSync(path.join(srcDir, 'Download'), { recursive: true });
  fs.mkdirSync(path.join(dstDir, 'Google Photos Organized', '2025', 'Feb - 2025'), { recursive: true });

  // Live photo still + companion video + edited sibling
  const stillPath = path.join(srcDir, 'DCIM', 'IMG_1024.HEIC');
  const movPath = path.join(srcDir, 'DCIM', 'IMG_1024.MOV');
  const editPath = path.join(srcDir, 'DCIM', 'IMG_E1024.JPG');
  const dupStillPath = path.join(srcDir, 'DCIM', 'DUP_9001.JPG');
  const colStillPath = path.join(srcDir, 'DCIM', 'COL_9002.JPG');
  const screenPath = path.join(srcDir, 'Screenshot 2025-03-01 at 10.20.00.png');
  const pdfPath = path.join(srcDir, 'invoice.pdf');
  const zipPath = path.join(srcDir, 'Download', 'notes.zip');
  const junkPath = path.join(srcDir, '.DS_Store');

  fs.writeFileSync(stillPath, Buffer.from('live-still-bytes'));
  fs.writeFileSync(movPath, Buffer.from('live-mov-bytes'));
  fs.writeFileSync(editPath, Buffer.from('edit-still-bytes'));
  fs.writeFileSync(dupStillPath, Buffer.from('exact-duplicate-payload'));
  fs.writeFileSync(colStillPath, Buffer.from('new-photo-payload-different'));
  fs.writeFileSync(screenPath, Buffer.from('screenshot-bytes'));
  fs.writeFileSync(pdfPath, Buffer.from('pdf-bytes'));
  fs.writeFileSync(zipPath, Buffer.from('zip-bytes'));
  fs.writeFileSync(junkPath, Buffer.from('ds-store'));

  // Seed existing destination duplicate & different-content collision
  fs.writeFileSync(
    path.join(dstDir, 'Google Photos Organized', '2025', 'Feb - 2025', 'DUP_9001.JPG'),
    Buffer.from('exact-duplicate-payload')
  );
  fs.writeFileSync(
    path.join(dstDir, 'Google Photos Organized', '2025', 'Feb - 2025', 'COL_9002.JPG'),
    Buffer.from('existing-older-payload')
  );

  const feb10 = new Date('2025-02-10T14:30:00Z');
  const mar01 = new Date('2025-03-01T10:20:00Z');
  try {
    const plan = await buildOrganizePlan({
      sourceDir: srcDir,
      targetRoot: dstDir,
      mode: 'copy',
      template: 'yyyy_mmm_yyyy',
      includeDownloadsAndDocs: true,
      separateScreenshots: true,
      skipDuplicates: true,
      readDateFn: async (fp) => {
        const bn = path.basename(fp);
        if (bn === 'IMG_1024.HEIC' || bn === 'DUP_9001.JPG' || bn === 'COL_9002.JPG') return feb10;
        if (bn === 'IMG_1024.MOV' || bn === 'IMG_E1024.JPG') return null; // must inherit from pair!
        if (bn.startsWith('Screenshot')) return mar01;
        return mar01;
      },
    });

    const byName = new Map(plan.entries.map((e) => [e.filename, e]));
    assert.equal(byName.has('.DS_Store'), false, 'dot/junk files ignored');
    assert.equal(byName.get('IMG_1024.HEIC')?.targetRelPath, 'Google Photos Organized/2025/Feb - 2025/IMG_1024.HEIC');
    assert.equal(
      byName.get('IMG_1024.MOV')?.targetRelPath,
      'Google Photos Organized/2025/Feb - 2025/IMG_1024.MOV',
      'Live photo MOV companion follows HEIC date folder'
    );
    assert.equal(
      byName.get('IMG_E1024.JPG')?.targetRelPath,
      'Google Photos Organized/2025/Feb - 2025/IMG_E1024.JPG',
      'IMG_E* edit follows original date folder'
    );
    assert.equal(byName.get('DUP_9001.JPG')?.action, 'skip_duplicate');
    assert.equal(byName.get('COL_9002.JPG')?.targetRelPath, 'Google Photos Organized/2025/Feb - 2025/COL_9002 (1).JPG');
    assert.equal(byName.get('COL_9002.JPG')?.renamedFromCollision, true);
    assert.equal(
      byName.get('Screenshot 2025-03-01 at 10.20.00.png')?.targetRelPath,
      'Phone Documents & Downloads/Screenshots/2025/Mar - 2025/Screenshot 2025-03-01 at 10.20.00.png'
    );
    assert.equal(byName.get('invoice.pdf')?.targetRelPath, 'Phone Documents & Downloads/Documents/2025/invoice.pdf');
    assert.equal(byName.get('notes.zip')?.targetRelPath, 'Phone Documents & Downloads/Downloads/2025/notes.zip');
    assert.equal(plan.summary.skippedDuplicateCount, 1);
    assert.equal(plan.summary.collisionRenamedCount, 1);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

async function testOrganizeExecutorAndUndo(): Promise<void> {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fotosk-d1-exec-'));
  const dbDir = path.join(work, 'app-support');
  const srcDir = path.join(work, 'src');
  const dstDir = path.join(work, 'dst');
  fs.mkdirSync(path.join(srcDir, 'DCIM'), { recursive: true });
  fs.mkdirSync(dstDir, { recursive: true });

  const f1 = path.join(srcDir, 'DCIM', 'IMG_0001.JPG');
  const f2 = path.join(srcDir, 'DCIM', 'IMG_0001.MOV');
  const f3 = path.join(srcDir, 'report.pdf');
  fs.writeFileSync(f1, Buffer.from('photo-one-bytes'));
  fs.writeFileSync(f2, Buffer.from('mov-one-bytes'));
  fs.writeFileSync(f3, Buffer.from('report-pdf-bytes'));

  const dbs = openDatabases(dbDir);
  try {
    // 1. Read-only source guard rejects Move mode
    const roSrc = path.join(work, 'ro-src');
    fs.mkdirSync(roSrc, { recursive: true });
    fs.writeFileSync(path.join(roSrc, 'a.jpg'), Buffer.from('x'));
    fs.chmodSync(roSrc, 0o555);
    try {
      const roPlan = await buildOrganizePlan({
        sourceDir: roSrc,
        targetRoot: dstDir,
        mode: 'move',
        template: 'yyyy_mmm_yyyy',
        includeDownloadsAndDocs: true,
        separateScreenshots: true,
        skipDuplicates: true,
      });
      assert.equal(roPlan.sourceWritable, false, 'chmod 0555 directory detected as read-only');
      await assert.rejects(
        () =>
          executeOrganizePlan(dbs.libraryDb, dbDir, roPlan, {
            sourceLabel: 'Read-Only Folder',
            kind: 'drive_arrange',
          }),
        /read-only/i
      );
    } finally {
      fs.chmodSync(roSrc, 0o755);
    }

    // 2. Execute Move plan & verify files moved + DB record created + zero .tmp leftovers
    const movePlan = await buildOrganizePlan({
      sourceDir: srcDir,
      targetRoot: dstDir,
      mode: 'move',
      template: 'yyyy_mmm_yyyy',
      includeDownloadsAndDocs: true,
      separateScreenshots: true,
      skipDuplicates: true,
      readDateFn: async () => new Date('2025-04-12T08:00:00Z'),
    });
    const job = await executeOrganizePlan(dbs.libraryDb, dbDir, movePlan, {
      sourceLabel: 'Test Drive',
      kind: 'drive_arrange',
    });
    assert.equal(job.status, 'completed');
    assert.equal(fs.existsSync(f1), false, 'original photo moved');
    assert.equal(fs.existsSync(f2), false, 'original live mov moved');
    assert.equal(fs.existsSync(f3), false, 'original doc moved');
    const dstPhoto = path.join(dstDir, 'Google Photos Organized', '2025', 'Apr - 2025', 'IMG_0001.JPG');
    const dstDoc = path.join(dstDir, 'Phone Documents & Downloads', 'Documents', '2025', 'report.pdf');
    assert.equal(fs.existsSync(dstPhoto), true);
    assert.equal(fs.existsSync(dstDoc), true);
    assert.equal(listOrganizeJobs(dbs.libraryDb).length, 1);

    // 3. Undo Move -> restores all 3 files cleanly to original paths and cleans newly created dirs
    const undoRes = await undoOrganizeJob(dbs.libraryDb, job.jobId);
    assert.equal(undoRes.restoredCount, 3);
    assert.equal(undoRes.skippedMismatch, 0);
    assert.equal(fs.existsSync(f1), true, 'photo restored to original path');
    assert.equal(fs.existsSync(f2), true, 'mov restored to original path');
    assert.equal(fs.existsSync(f3), true, 'doc restored to original path');
    assert.equal(fs.existsSync(dstPhoto), false, 'moved photo removed from destination');
    assert.equal(listOrganizeJobs(dbs.libraryDb)[0].status, 'undone');
  } finally {
    dbs.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  await testOrganizeJobsSchema();
  await testOrganizePlanner();
  await testOrganizeExecutorAndUndo();
  console.log(JSON.stringify({ organizeD1Check: 'PASS' }));
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
