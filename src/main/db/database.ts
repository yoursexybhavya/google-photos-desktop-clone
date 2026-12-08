import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';

export interface AppDatabases {
  libraryDb: Database.Database;
  vectorsDb: Database.Database;
  appSupportDir: string;
  close(): void;
}

const SCHEMA_VERSION = 1;

export function getDefaultAppSupportDir(): string {
  if (process.env.GPHOTOS_DATA_DIR) {
    return path.resolve(process.env.GPHOTOS_DATA_DIR);
  }
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'GooglePhotosClone');
  }
  return path.join(os.homedir(), 'Library', 'Application Support', 'GooglePhotosClone');
}

export function resolveAppResource(appSupportDir: string, relPath: string): string {
  const userPath = path.join(appSupportDir, relPath);
  if (fs.existsSync(userPath)) return userPath;
  const resBase = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resBase) {
    const resPath = path.join(resBase, relPath);
    if (fs.existsSync(resPath)) return resPath;
  }
  return userPath;
}

function configurePragmas(db: Database.Database): void {
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('temp_store = MEMORY');
  db.pragma('mmap_size = 268435456');
}

function resolveSchemaPath(): string {
  const candidates = [
    path.join(__dirname, 'schema.sql'),
    path.join(__dirname, 'main/db/schema.sql'),
    path.resolve(process.cwd(), 'src/main/db/schema.sql'),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error(`schema.sql not found. Checked: ${candidates.join(', ')}`);
  }
  return found;
}

/** Opens and initializes library.sqlite (WAL + R-Tree + FTS5) and vectors.sqlite (vec0). */
export function openDatabases(appSupportDir = getDefaultAppSupportDir()): AppDatabases {
  fs.mkdirSync(appSupportDir, { recursive: true });

  const libraryPath = path.join(appSupportDir, 'library.sqlite');
  const vectorsPath = path.join(appSupportDir, 'vectors.sqlite');
  const schemaPath = resolveSchemaPath();

  const libraryDb = new Database(libraryPath);
  configurePragmas(libraryDb);

  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  libraryDb.exec(schemaSql);

  const cols = libraryDb.prepare('PRAGMA table_info(media_items)').all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'face_scanned_at')) {
    libraryDb.exec('ALTER TABLE media_items ADD COLUMN face_scanned_at INTEGER;');
  }
  libraryDb.exec(
    "CREATE INDEX IF NOT EXISTS idx_media_face_scan ON media_items(is_trashed, media_type, face_scanned_at) WHERE is_trashed = 0 AND media_type IN ('photo', 'raw');"
  );

  const currentVersion = libraryDb
    .prepare('SELECT version FROM schema_migrations WHERE version = ?')
    .get(SCHEMA_VERSION) as { version: number } | undefined;

  if (!currentVersion) {
    libraryDb
      .prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
      .run(SCHEMA_VERSION, Date.now());
  }

  const vectorsDb = new Database(vectorsPath);
  configurePragmas(vectorsDb);
  sqliteVec.load(vectorsDb);
  vectorsDb.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS vec_media USING vec0(
      media_rowid INTEGER PRIMARY KEY,
      embedding float[512] distance_metric=cosine
    );
  `);

  return {
    libraryDb,
    vectorsDb,
    appSupportDir,
    close() {
      if (vectorsDb.open) vectorsDb.close();
      if (libraryDb.open) libraryDb.close();
    },
  };
}
