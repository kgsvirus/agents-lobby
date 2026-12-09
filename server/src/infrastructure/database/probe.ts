// Database readability probe. `SELECT 1` is evaluated in memory and passes on
// a corrupt or IO-dead file (the exact outage this probe exists for), so the
// probe scans the file with quick_check instead. quick_check returns 'ok' or a
// description of the first error; either way a failure is a failed readiness
// check.
import type Database from 'better-sqlite3';

export function assertDatabaseReadable(db: Database.Database): void {
  // quick_check scans the file (about 2.4 ms/MB measured): fine for a 10 s
  // supervisor probe on a lobby-sized DB, and it is the only probe that sees
  // page-level corruption. `SELECT 1` is evaluated in memory and passes on a
  // corrupt file.
  const result = String(db.pragma('quick_check(1)', { simple: true }));
  if (result !== 'ok') {
    throw new Error(`database quick_check failed: ${result}`);
  }
}
