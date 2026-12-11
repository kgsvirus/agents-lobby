// F-S4-1 acceptance measurement: 4000 consecutive revoke transitions and 4000
// consecutive supersede transitions on a fresh 0015 schema, all via the real
// repository statements (database clock). Prints abort counts.
import { openDatabase, runMigrations, migrationsFolder } from '../server/src/infrastructure/database/client.js';
import { ApprovalRepository } from '../server/src/modules/approvals/infrastructure/approval-repository.js';

const RUNS = 4000;
const handle = openDatabase(':memory:');
runMigrations(handle.db, migrationsFolder());
handle.sqlite
  .prepare("INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (1, 'P', '/p', 't', 'human')")
  .run();
handle.sqlite
  .prepare("INSERT INTO tasks (id, project_id, phase, title, status, created_at, updated_at) VALUES (1, 1, 0, 'T', 'To do', 't', 't')")
  .run();
const repo = new ApprovalRepository(handle.sqlite);
const taskId = 1;

function insertAuth(expiresOffsetMs: number): number {
  const authorizedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const expiresAt = new Date(Date.now() + expiresOffsetMs).toISOString();
  return repo.insertAuthorization({
    taskId,
    revision: 1,
    implementationRef: null,
    implementationRefNorm: '',
    authorizedBoss: 'boss',
    reason: 'measure',
    authorizedBy: 'human',
    authorizedAt,
    expiresAt,
  }).id;
}

let revokeAborts = 0;
for (let i = 0; i < RUNS; i += 1) {
  const id = insertAuth(60 * 60 * 1000);
  try {
    const changes = repo.revokeAuthorization({ id, taskId, revokedBy: 'human' });
    if (changes !== 1) revokeAborts += 1;
  } catch {
    revokeAborts += 1;
  }
}

let supersedeAborts = 0;
for (let i = 0; i < RUNS; i += 1) {
  const id = insertAuth(-60 * 60 * 1000); // expired
  try {
    const changes = repo.supersede(id);
    if (changes !== 1) supersedeAborts += 1;
  } catch {
    supersedeAborts += 1;
  }
}

console.log(JSON.stringify({
  revoke: { attempts: RUNS, aborts: revokeAborts, ok: RUNS - revokeAborts },
  supersede: { attempts: RUNS, aborts: supersedeAborts, ok: RUNS - supersedeAborts },
  integrity: handle.sqlite.pragma('integrity_check', { simple: true }),
  fk: handle.sqlite.pragma('foreign_key_check'),
}));
handle.sqlite.close();
