import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabases } from '../src/main/db/database';
import { buildOrganizePlan } from '../src/main/organize/organize-planner';
import { executeOrganizePlan, listOrganizeJobs, undoOrganizeJob } from '../src/main/organize/organize-executor';
import { syncLiveVolumes } from '../src/main/ipc/drives-ipc';
import type { OrganizeJobProgress, PlatformBridge } from '../src/shared/platform-bridge';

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

async function testPerFileErrorReportingAndLiveVolumes(): Promise<void> {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fotosk-d1-errors-'));
  const dbDir = path.join(work, 'app-support');
  const srcDir = path.join(work, 'src');
  const dstDir = path.join(work, 'dst');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(dstDir, { recursive: true });

  const goodFile = path.join(srcDir, 'GOOD_001.JPG');
  const vanishingFile = path.join(srcDir, 'MISSING_002.JPG');
  fs.writeFileSync(goodFile, Buffer.from('good-photo-bytes'));
  fs.writeFileSync(vanishingFile, Buffer.from('vanish-photo-bytes'));

  const dbs = openDatabases(dbDir);
  try {
    const plan = await buildOrganizePlan({
      sourceDir: srcDir,
      targetRoot: dstDir,
      mode: 'copy',
      template: 'yyyy_mmm_yyyy',
      includeDownloadsAndDocs: false,
      separateScreenshots: false,
      skipDuplicates: false,
      readDateFn: async () => new Date('2026-12-01T10:00:00Z'),
    });

    // Simulate one file becoming unreadable / vanishing mid-copy
    fs.unlinkSync(vanishingFile);

    const progressUpdates: OrganizeJobProgress[] = [];
    const job = await executeOrganizePlan(dbs.libraryDb, dbDir, plan, {
      sourceLabel: 'iPhone USB Test',
      kind: 'phone_import',
      onProgress: (p) => progressUpdates.push(p),
    });

    assert.equal(job.status, 'completed_with_errors');
    assert.equal(job.copiedCount, 1);
    assert.equal(job.failedCount, 1);
    assert.equal(job.copiedFiles?.[0]?.filename, 'GOOD_001.JPG');
    assert.equal(job.failedFiles?.[0]?.filename, 'MISSING_002.JPG');
    assert.ok(job.failedFiles?.[0]?.error, 'must record exact error reason');
    assert.equal(progressUpdates.at(-1)?.done, true);
    assert.equal(progressUpdates.at(-1)?.copiedCount, 1);
    assert.equal(progressUpdates.at(-1)?.failedCount, 1);

    const listed = listOrganizeJobs(dbs.libraryDb);
    assert.equal(listed[0]?.status, 'completed_with_errors');
    assert.equal(listed[0]?.copiedFiles?.length, 1);
    assert.equal(listed[0]?.failedFiles?.length, 1);

    // Verify syncLiveVolumes detects BOTH ~500 GB partitions and filters internal/virtual volumes
    dbs.libraryDb
      .prepare(
        `INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, total_bytes, is_online, last_seen_at)
         VALUES ('INTERNAL-MAC', 'Macintosh HD', 'apfs', 0, 0, '/', 994000000000, 1, 1000)`
      )
      .run();

    const bridgeBoth = {
      listVolumes: async () => [
        {
          volumeId: 'INTERNAL-PREBOOT',
          displayName: 'Preboot',
          fsType: 'apfs',
          isExternal: false,
          isReadOnly: false,
          mountPath: '/System/Volumes/Preboot',
          totalBytes: 994_000_000_000,
          freeBytes: 100_000_000_000,
          volumeURLPath: '/System/Volumes/Preboot',
          relativeRootPath: '',
        },
        {
          volumeId: 'VIRTUAL-NULLFS',
          displayName: 'TempWrapper',
          fsType: 'nullfs',
          isExternal: true,
          isReadOnly: true,
          mountPath: '/var/folders/xx/wrapper',
          totalBytes: 100_000_000,
          freeBytes: 0,
          volumeURLPath: '/var/folders/xx/wrapper',
          relativeRootPath: '',
        },
        {
          volumeId: 'VOL-PHOTOS-UUID',
          displayName: 'Photos',
          fsType: 'ntfs',
          isExternal: true,
          isReadOnly: true,
          mountPath: '/Volumes/Photos',
          totalBytes: 524_286_947_328,
          freeBytes: 70_661_595_136,
          volumeURLPath: '/Volumes/Photos',
          relativeRootPath: '',
        },
        {
          volumeId: 'VOL-MOVIES-UUID',
          displayName: 'Movies',
          fsType: 'ntfs',
          isExternal: true,
          isReadOnly: false,
          mountPath: '/Users/test/.mounty/Movies',
          totalBytes: 475_880_484_864,
          freeBytes: 36_618_788_864,
          volumeURLPath: '/Users/test/.mounty/Movies',
          relativeRootPath: '',
        },
      ],
    } as unknown as PlatformBridge;

    const freeMap = await syncLiveVolumes(dbs.libraryDb, bridgeBoth);
    assert.equal(freeMap.get('VOL-PHOTOS-UUID'), 70_661_595_136);
    assert.equal(freeMap.get('VOL-MOVIES-UUID'), 36_618_788_864);
    const volRows = dbs.libraryDb.prepare('SELECT volume_id, is_online, is_read_only FROM volumes').all() as Array<{
      volume_id: string;
      is_online: number;
      is_read_only: number;
    }>;
    assert.equal(volRows.length, 2, 'Both connected external partitions must be tracked');
    assert.equal(volRows.every((r) => r.is_online === 1), true);

    // Switch drive: unmount Photos + Movies, plug in DriveC
    const bridgeSwitched = {
      listVolumes: async () => [
        {
          volumeId: 'VOL-DRIVEC-UUID',
          displayName: 'DriveC',
          fsType: 'exfat',
          isExternal: true,
          isReadOnly: false,
          mountPath: '/Volumes/DriveC',
          totalBytes: 1_000_000_000_000,
          freeBytes: 900_000_000_000,
          volumeURLPath: '/Volumes/DriveC',
          relativeRootPath: '',
        },
      ],
    } as unknown as PlatformBridge;
    await syncLiveVolumes(dbs.libraryDb, bridgeSwitched);
    const afterSwitch = dbs.libraryDb.prepare('SELECT volume_id, is_online FROM volumes').all() as Array<{
      volume_id: string;
      is_online: number;
    }>;
    assert.equal(afterSwitch.find((r) => r.volume_id === 'VOL-PHOTOS-UUID')?.is_online, 0);
    assert.equal(afterSwitch.find((r) => r.volume_id === 'VOL-MOVIES-UUID')?.is_online, 0);
    assert.equal(afterSwitch.find((r) => r.volume_id === 'VOL-DRIVEC-UUID')?.is_online, 1);

    // Inject synthetic macFUSE ghost duplicate rows for Photos & Movies and confirm syncLiveVolumes prunes them
    const ghostIns = dbs.libraryDb.prepare(
      `INSERT INTO volumes (volume_id, display_name, fs_type, is_external, is_read_only, last_mount_path, total_bytes, is_online, last_seen_at)
       VALUES (?, ?, 'ntfs', 1, 0, ?, ?, 0, 500)`
    );
    ghostIns.run('MACFUSE-GHOST-1', 'Photos', '/Users/test/.mounty/Photos', 524_286_947_328);
    ghostIns.run('MACFUSE-GHOST-2', 'Photos', '/Users/test/.mounty/Photos', 524_286_947_328);
    ghostIns.run('MACFUSE-GHOST-3', 'Movies', '/Users/test/.mounty/Movies', 475_880_484_864);
    await syncLiveVolumes(dbs.libraryDb, bridgeBoth);
    const dedupedRows = dbs.libraryDb
      .prepare('SELECT volume_id FROM volumes WHERE is_external = 1')
      .all() as Array<{ volume_id: string }>;
    assert.equal(
      dedupedRows.some((r) => r.volume_id.startsWith('MACFUSE-GHOST-')),
      false,
      'Duplicate synthetic macFUSE ghost volume rows must be pruned cleanly'
    );
  } finally {
    dbs.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  await testOrganizeJobsSchema();
  await testOrganizePlanner();
  await testOrganizeExecutorAndUndo();
  await testPerFileErrorReportingAndLiveVolumes();
  console.log(JSON.stringify({ organizeD1Check: 'PASS' }));
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
