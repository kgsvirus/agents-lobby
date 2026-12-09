// Database backup. Uses SQLite's online backup API, verifies the copy and
// prunes old files. A copy of the live file with the file manager is not safe
// while the server is writing; this is.
import Database from 'better-sqlite3';
import { readdirSync, statSync, unlinkSync } from 'node:fs';
import { basename, join } from 'node:path';

export interface BackupOptions {
  readonly source: string;
  readonly dir: string;
  readonly now?: Date;
}

export interface BackupResult {
  readonly dest: string;
  readonly bytes: number;
  readonly integrity: string;
  readonly tables: number;
}

/** `<source base>-YYYYMMDDTHHMMSSZ.db`, so lexical order is age order. */
export function backupName(source: string, now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `${basename(source, '.db')}-${stamp}.db`;
}

/** Backup files for this source, newest first. */
export function listBackups(dir: string, sourceBase: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const pattern = new RegExp(`^${sourceBase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d{8}T\\d{6}Z\\.db$`);
  return names
    .filter((name) => pattern.test(name))
    .sort()
    .reverse()
    .map((name) => join(dir, name));
}

export async function backupDatabase(opts: BackupOptions): Promise<BackupResult> {
  const now = opts.now ?? new Date();
  const dest = join(opts.dir, backupName(opts.source, now));

  const source = new Database(opts.source, { readonly: true, fileMustExist: true });
  try {
    await source.backup(dest);
  } finally {
    source.close();
  }

  const copy = new Database(dest, { readonly: true, fileMustExist: true });
  try {
    const integrity = String(copy.pragma('integrity_check', { simple: true }));
    if (integrity !== 'ok') {
      // A bad backup is worse than none: never leave it where a restore would
      // pick it up.
      copy.close();
      unlinkSync(dest);
      throw new Error(`backup failed integrity_check: ${integrity}`);
    }
    const tables = copy
      .prepare("select count(*) c from sqlite_master where type = 'table'")
      .get() as { c: number };
    return { dest, bytes: statSync(dest).size, integrity, tables: tables.c };
  } finally {
    copy.close();
  }
}

/** Delete backups beyond `keep`, newest first. Returns the removed paths. */
export function pruneBackups(dir: string, sourceBase: string, keep: number): string[] {
  const removed: string[] = [];
  for (const file of listBackups(dir, sourceBase).slice(keep)) {
    unlinkSync(file);
    removed.push(file);
  }
  return removed;
}
