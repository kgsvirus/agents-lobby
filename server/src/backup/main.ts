// `npm run backup` - one verified database backup, then prune to `keep`.
import { mkdirSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupDatabase, pruneBackups } from './backup.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const dbPath = process.env.LOBBY_DB_PATH ?? join(repoRoot, '.data', 'dev.db');
// Same base as the server's config: a relative LOBBY_DB_PATH is relative to
// the process working directory, not to the repository.
const source = isAbsolute(dbPath) ? dbPath : resolve(process.cwd(), dbPath);
const dir = process.env.LOBBY_BACKUP_DIR ?? join(repoRoot, '.data', 'backups');
const keep = Math.max(1, Number(process.env.LOBBY_BACKUP_KEEP ?? 7));

mkdirSync(dir, { recursive: true });
const result = await backupDatabase({ source, dir });
const removed = pruneBackups(dir, basename(source, '.db'), keep);
process.stdout.write(
  `${JSON.stringify({ source, ...result, removed: removed.length, keep })}\n`,
);
