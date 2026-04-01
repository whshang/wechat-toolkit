import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { SCHEMA_VERSION, MIGRATIONS } from './schema.js';

const dbDir = path.join(os.homedir(), '.wechat-toolkit', 'ops-tui');
export const dbPath = path.join(dbDir, 'ops.db');

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (db) return db;

  fs.mkdirSync(dbDir, { recursive: true });
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  migrate(db);
  return db;
}

function migrate(db: Database.Database): void {
  const current = currentVersion(db);
  if (current >= SCHEMA_VERSION) return;

  for (let v = current + 1; v <= SCHEMA_VERSION; v++) {
    const sql = MIGRATIONS[v];
    if (!sql) continue;
    db.exec(sql);
  }
  setVersion(db, SCHEMA_VERSION);
}

function currentVersion(db: Database.Database): number {
  const cols = db.pragma('table_info(_meta)') as { name: string }[];
  if (cols.length === 0) return 0;
  const row = db
    .prepare("SELECT value FROM _meta WHERE key = 'schema_version'")
    .get() as { value: string } | undefined;
  return row ? parseInt(row.value, 10) : 0;
}

function setVersion(db: Database.Database, version: number): void {
  db.prepare(
    "INSERT OR REPLACE INTO _meta (key, value) VALUES ('schema_version', ?)",
  ).run(String(version));
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}
