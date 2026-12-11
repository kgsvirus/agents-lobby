// P1-v8-r1 D2 executable verification. One fresh in-memory database per probe.
// Disposable scratch databases only; the canonical database is never opened.
const Database = require('better-sqlite3');
const fs = require('fs');
const os = require('os');
const path = require('path');

const NOW = Date.now();
const iso = (minutes) => new Date(NOW + minutes * 60000).toISOString();

// External Stage 4 variant: the same 41 probes, but every "fresh" database is
// a real migrated 0000..0015 schema (in-memory). Only fresh()/fixtures differ
// from the frozen harness; probe bodies and assertions are unchanged.
const MIGRATIONS = path.join(__dirname, '..', 'server', 'src', 'infrastructure', 'database', 'migrations');
const journal = JSON.parse(fs.readFileSync(path.join(MIGRATIONS, 'meta', '_journal.json'), 'utf8'));
const migrationSql = journal.entries.map((entry) =>
  fs.readFileSync(path.join(MIGRATIONS, entry.tag + '.sql'), 'utf8'),
);

function fresh() {
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  for (const sql of migrationSql) d.exec(sql);
  d.prepare("INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (1, 'P', '/p', 't', 'human')").run();
  d.prepare("INSERT INTO tasks (id, project_id, phase, title, status, revision, implementation_ref, implementation_ref_norm, created_at, updated_at) VALUES (1, 1, 0, 't1', 'To do', 1, 'REF-A', 'REF-A', 't', 't')").run();
  d.prepare("INSERT INTO tasks (id, project_id, phase, title, status, revision, implementation_ref, implementation_ref_norm, created_at, updated_at) VALUES (2, 1, 0, 't2', 'To do', 1, 'REF-A', 'REF-A', 't', 't')").run();
  return d;
}

const auth = (d, id, taskId = 1, opts = {}) =>
  d.prepare(`INSERT INTO task_bypass_authorizations
    (id, task_id, revision, implementation_ref, implementation_ref_norm, authorized_boss, reason, authorized_by, authorized_at, expires_at)
    VALUES (?,?,1,?,?,?, 'r', ?, ?, ?)`).run(
      id, taskId, opts.ref ?? 'REF-A', opts.ref ?? 'REF-A', opts.boss ?? 'boss', opts.by ?? 'human', opts.authorizedAt ?? iso(-120), opts.expires ?? iso(60));
const bypass = (d, id, taskId, authId, opts = {}) =>
  d.prepare(`INSERT INTO task_approvals
    (id, task_id, revision, implementation_ref, implementation_ref_norm, decision, bypass_kind,
     bypass_authorization_id, human_authorizer, boss_actor, actor, actor_kind, ts)
    VALUES (?,?,1,'REF-A','REF-A','bypass',?,?,?,?,?,'boss',?)`).run(
      id, taskId, opts.kind ?? 'missing', authId, opts.human ?? 'human', opts.boss ?? 'boss', opts.actor ?? opts.boss ?? 'boss', opts.ts ?? iso(-30));
const normal = (d, id, taskId = 1) =>
  d.prepare("INSERT INTO task_approvals (id, task_id, revision, implementation_ref, implementation_ref_norm, decision, actor, actor_kind, ts) VALUES (?,?,1,'REF-A','REF-A','approved','qa','agent',?)").run(id, taskId, iso(-30));

const results = [];
function probe(id, expected, fn) {
  const d = fresh();
  let actual;
  try { fn(d); actual = 'OK'; } catch (e) { actual = 'ABORT ' + (e.code || e.message); }
  results.push({ id, expected, actual, pass: expected === 'OK' ? actual === 'OK' : actual.startsWith('ABORT') });
  d.close();
}
const consume = (d, authId, approvalId, at = iso(-10)) =>
  d.prepare("UPDATE task_bypass_authorizations SET terminal_kind='consumed', terminal_at=?, consumed_approval_id=? WHERE id=?").run(at, approvalId, authId);

// FK (1)
probe('FK1-01 matching bypass insert', 'OK', d => { auth(d, 1); bypass(d, 10, 1, 1); });
probe('FK1-02 foreign task', 'ABORT', d => { auth(d, 1); bypass(d, 11, 2, 1); });
probe('FK1-03 wrong human authorizer', 'ABORT', d => { auth(d, 1); bypass(d, 12, 1, 1, { human: 'impostor' }); });
probe('FK1-04 wrong boss actor', 'ABORT', d => { auth(d, 1); bypass(d, 13, 1, 1, { boss: 'other', actor: 'other' }); });
probe('FK1-05 unknown authorization', 'ABORT', d => { bypass(d, 14, 1, 999); });

// T17 liveness
probe('T17-01 expired authorization', 'ABORT', d => { auth(d, 1, 1, { expires: iso(-60) }); bypass(d, 20, 1, 1, { ts: iso(-30) }); });
probe('T17-02 revoked authorization', 'ABORT', d => {
  auth(d, 1);
  d.prepare("UPDATE task_bypass_authorizations SET terminal_kind='revoked', terminal_at=?, revoked_by='human' WHERE id=1").run(iso(-10));
  bypass(d, 21, 1, 1);
});
probe('T17-03 superseded authorization', 'ABORT', d => {
  auth(d, 1, 1, { expires: iso(-60) });
  d.prepare("UPDATE task_bypass_authorizations SET terminal_kind='superseded', terminal_at=? WHERE id=1").run(iso(-30));
  bypass(d, 22, 1, 1);
});
probe('T17-04 consumed authorization', 'ABORT', d => {
  auth(d, 1); bypass(d, 23, 1, 1); consume(d, 1, 23);
  bypass(d, 24, 1, 1, { ts: iso(-5) });
});

// K18/K19 null-safety + terminal exclusivity
probe('K-01 live row + consumed id', 'ABORT', d => {
  d.prepare("INSERT INTO task_bypass_authorizations (id,task_id,revision,implementation_ref,implementation_ref_norm,authorized_boss,reason,authorized_by,authorized_at,expires_at,consumed_approval_id) VALUES (1,1,1,'REF-A','REF-A','boss','r','human',?,?,999)").run(iso(-120), iso(60));
});
probe('K-02 live row + revoked_by', 'ABORT', d => {
  d.prepare("INSERT INTO task_bypass_authorizations (id,task_id,revision,implementation_ref,implementation_ref_norm,authorized_boss,reason,authorized_by,authorized_at,expires_at,revoked_by) VALUES (1,1,1,'REF-A','REF-A','boss','r','human',?,?,'human')").run(iso(-120), iso(60));
});
probe('K-03 consumed without id', 'ABORT', d => {
  d.prepare("INSERT INTO task_bypass_authorizations (id,task_id,revision,implementation_ref,implementation_ref_norm,authorized_boss,reason,authorized_by,authorized_at,expires_at,terminal_kind,terminal_at) VALUES (1,1,1,'REF-A','REF-A','boss','r','human',?,?,'consumed',?)").run(iso(-120), iso(60), iso(-10));
});
probe('K-04 revoked without actor', 'ABORT', d => {
  d.prepare("INSERT INTO task_bypass_authorizations (id,task_id,revision,implementation_ref,implementation_ref_norm,authorized_boss,reason,authorized_by,authorized_at,expires_at,terminal_kind,terminal_at) VALUES (1,1,1,'REF-A','REF-A','boss','r','human',?,?,'revoked',?)").run(iso(-120), iso(60), iso(-10));
});
probe('K-05 terminal without timestamp', 'ABORT', d => {
  d.prepare("INSERT INTO task_bypass_authorizations (id,task_id,revision,implementation_ref,implementation_ref_norm,authorized_boss,reason,authorized_by,authorized_at,expires_at,terminal_kind) VALUES (1,1,1,'REF-A','REF-A','boss','r','human',?,?,'revoked')").run(iso(-120), iso(60));
});

// reference equality
probe('REF-01 wire/norm divergence', 'ABORT', d => { d.prepare("INSERT INTO tasks (id,project_id,phase,title,status,revision,implementation_ref,implementation_ref_norm,created_at,updated_at) VALUES (9,1,0,'x','To do',1,'REF-B','REF-A','t','t')").run(); });
probe('REF-02 empty wire ref', 'ABORT', d => { d.prepare("INSERT INTO tasks (id,project_id,phase,title,status,revision,implementation_ref,implementation_ref_norm,created_at,updated_at) VALUES (10,1,0,'x','To do',1,'','','t','t')").run(); });
probe('REF-03 null ref, empty norm', 'OK', d => { d.prepare("INSERT INTO tasks (id,project_id,phase,title,status,revision,implementation_ref,implementation_ref_norm,created_at,updated_at) VALUES (11,1,0,'x','To do',1,NULL,'','t','t')").run(); });
probe('REF-04 case-different norm', 'ABORT', d => { d.prepare("INSERT INTO tasks (id,project_id,phase,title,status,revision,implementation_ref,implementation_ref_norm,created_at,updated_at) VALUES (12,1,0,'x','To do',1,'ref-a','REF-A','t','t')").run(); });
probe('REF-05 whitespace-different norm', 'ABORT', d => { d.prepare("INSERT INTO tasks (id,project_id,phase,title,status,revision,implementation_ref,implementation_ref_norm,created_at,updated_at) VALUES (13,1,0,'x','To do',1,'REF-A ','REF-A','t','t')").run(); });

// K21
probe('K21-01 second live row', 'ABORT', d => { auth(d, 1); auth(d, 2); });
probe('K21-02 new live row after revocation', 'OK', d => {
  auth(d, 1);
  d.prepare("UPDATE task_bypass_authorizations SET terminal_kind='revoked', terminal_at=?, revoked_by='human' WHERE id=1").run(iso(-10));
  auth(d, 2);
});
probe('K21-03 new live row after supersession', 'OK', d => {
  auth(d, 1, 1, { expires: iso(-60) });
  d.prepare("UPDATE task_bypass_authorizations SET terminal_kind='superseded', terminal_at=? WHERE id=1").run(iso(-30));
  auth(d, 2);
});

// T7
probe('T7-01 consume exactly at expiry', 'ABORT', d => { auth(d, 1, 1, { expires: iso(60) }); bypass(d, 30, 1, 1); consume(d, 1, 30, iso(60)); });
probe('T7-02 consume before expiry', 'OK', d => { auth(d, 1, 1, { expires: iso(60) }); bypass(d, 31, 1, 1); consume(d, 1, 31, iso(-10)); });
probe('T7-03 supersede unexpired row (pre-expiry stamp)', 'ABORT', d => {
  auth(d, 1, 1, { expires: iso(60) });
  d.prepare("UPDATE task_bypass_authorizations SET terminal_kind='superseded', terminal_at=? WHERE id=1").run(iso(30));
});
probe('T7-03b supersede unexpired row (future stamp past expiry)', 'ABORT', d => {
  auth(d, 1, 1, { expires: iso(60) });
  d.prepare("UPDATE task_bypass_authorizations SET terminal_kind='superseded', terminal_at=? WHERE id=1").run(iso(90));
});
probe('T7-04 supersede expired row', 'OK', d => {
  auth(d, 1, 1, { expires: iso(-60) });
  d.prepare("UPDATE task_bypass_authorizations SET terminal_kind='superseded', terminal_at=? WHERE id=1").run(iso(-30));
});
probe('T7-05 update a terminal row', 'ABORT', d => {
  auth(d, 1, 1, { expires: iso(-60) });
  d.prepare("UPDATE task_bypass_authorizations SET terminal_kind='superseded', terminal_at=? WHERE id=1").run(iso(-30));
  d.prepare("UPDATE task_bypass_authorizations SET reason='x' WHERE id=1").run();
});
probe('T7-06 mutate a binding', 'ABORT', d => { auth(d, 1); d.prepare("UPDATE task_bypass_authorizations SET authorized_boss='other' WHERE id=1").run(); });
probe('T7-07 revoke a live row', 'OK', d => { auth(d, 1); d.prepare("UPDATE task_bypass_authorizations SET terminal_kind='revoked', terminal_at=?, revoked_by='human' WHERE id=1").run(iso(-10)); });
probe('T7-08 revoke a superseded row', 'ABORT', d => {
  auth(d, 1, 1, { expires: iso(-60) });
  d.prepare("UPDATE task_bypass_authorizations SET terminal_kind='superseded', terminal_at=? WHERE id=1").run(iso(-30));
  d.prepare("UPDATE task_bypass_authorizations SET terminal_kind='revoked', terminal_at=?, revoked_by='human' WHERE id=1").run(iso(-5));
});
probe('T7-09 consume with a future terminal stamp', 'ABORT', d => {
  auth(d, 1, 1, { expires: iso(120) }); bypass(d, 32, 1, 1);
  consume(d, 1, 32, iso(60));
});

// FK (2)
probe('FK2-01 consume naming a normal approval', 'ABORT', d => { auth(d, 1); normal(d, 400); consume(d, 1, 400); });
probe('FK2-02 consume naming the matching bypass', 'OK', d => { auth(d, 1); bypass(d, 401, 1, 1); consume(d, 1, 401); });
probe('FK2-03 consume naming another authorisation approval', 'ABORT', d => { auth(d, 1); auth(d, 9, 2); bypass(d, 402, 2, 9); consume(d, 1, 402); });

// approval append-only (F1)
probe('F1-01 update a bypass approval', 'ABORT', d => {
  auth(d, 1); bypass(d, 500, 1, 1);
  d.prepare("UPDATE task_approvals SET bypass_kind='rejected' WHERE id=500").run();
});
probe('F1-02 update a normal approval body', 'ABORT', d => {
  normal(d, 501);
  d.prepare("UPDATE task_approvals SET body='rewritten' WHERE id=501").run();
});

// deletion
probe('DEL-01 delete authorization', 'ABORT', d => { auth(d, 1); d.prepare('DELETE FROM task_bypass_authorizations WHERE id=1').run(); });
probe('DEL-02 delete approval', 'ABORT', d => { normal(d, 502); d.prepare('DELETE FROM task_approvals WHERE id=502').run(); });

// transaction
const tx = fresh();
auth(tx, 1);
let txOutcome;
try {
  tx.transaction(() => {
    bypass(tx, 600, 1, 1);
    const info = tx.prepare("UPDATE task_bypass_authorizations SET terminal_kind='consumed', terminal_at=?, consumed_approval_id=600 WHERE id=1 AND authorized_boss='not-boss'").run(iso(-5));
    if (info.changes === 0) throw new Error('lost the race');
  }).immediate();
  txOutcome = 'COMMITTED';
} catch (e) { txOutcome = 'ROLLED BACK (' + e.message + ')'; }
const orphan = tx.prepare('SELECT COUNT(*) n FROM task_approvals WHERE id=600').get().n;
const authRow = tx.prepare('SELECT terminal_kind FROM task_bypass_authorizations WHERE id=1').get();
results.push({ id: 'TX-01 approval then zero-row consume', expected: 'ROLLED BACK, no approval, authorisation live', actual: `${txOutcome}; approvals=${orphan}; terminal=${authRow ? authRow.terminal_kind : 'missing'}`, pass: txOutcome.startsWith('ROLLED BACK') && orphan === 0 && authRow && authRow.terminal_kind === null });
tx.close();

// pair-specific settlement
const ps = fresh();
ps.prepare("INSERT INTO task_approvals (id,task_id,revision,implementation_ref,implementation_ref_norm,decision,actor,actor_kind,ts) VALUES (700,1,1,'REF-A','REF-A','approved','qa','agent',?)").run(iso(-60));
ps.prepare("INSERT INTO task_approvals (id,task_id,revision,implementation_ref,implementation_ref_norm,decision,actor,actor_kind,ts) VALUES (701,1,2,'REF-A','REF-A','rejected','qa','agent',?)").run(iso(-30));
const overall = ps.prepare('SELECT id FROM task_approvals WHERE task_id=1 ORDER BY id DESC LIMIT 1').get().id;
const pair = ps.prepare("SELECT id,decision FROM task_approvals WHERE task_id=1 AND revision=1 AND implementation_ref_norm='REF-A' ORDER BY id DESC LIMIT 1").get();
results.push({ id: 'PAIR-01 overall latest is another pair', expected: 'overall=701, pair=700 approved', actual: `overall=${overall}, pair=${pair.id}/${pair.decision}`, pass: overall === 701 && pair.id === 700 && pair.decision === 'approved' });
ps.close();


// F-S4-1 regression probe (external variant only): a revoke and a supersede
// must use the DATABASE clock for terminal_at. With PRE_FIX_TERMINAL=1 the
// probe emulates the pre-fix JS timestamp and demonstrates the abort.
probe('T7-CLOCK revoke/supersede with database now', 'OK', d => {
  const useJsClock = process.env.PRE_FIX_TERMINAL === '1';
  for (let i = 0; i < 200; i += 1) {
    auth(d, 1000 + i, 1);
    if (useJsClock) {
      d.prepare("UPDATE task_bypass_authorizations SET terminal_kind='revoked', terminal_at=?, revoked_by='human' WHERE id=?").run(new Date().toISOString(), 1000 + i);
    } else {
      d.prepare("UPDATE task_bypass_authorizations SET terminal_kind='revoked', terminal_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'), revoked_by='human' WHERE id=?").run(1000 + i);
    }
  }
  for (let i = 0; i < 200; i += 1) {
    auth(d, 2000 + i, 1, { expires: iso(-60) });
    if (useJsClock) {
      d.prepare("UPDATE task_bypass_authorizations SET terminal_kind='superseded', terminal_at=? WHERE id=?").run(new Date().toISOString(), 2000 + i);
    } else {
      d.prepare("UPDATE task_bypass_authorizations SET terminal_kind='superseded', terminal_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(2000 + i);
    }
  }
});

const summary = {
  environment: { sqlite: new Database(':memory:').prepare('select sqlite_version() v').get().v, foreignKeys: 'ON', engine: 'better-sqlite3', database: 'in-memory, one per probe', clock: 'ISO strings anchored to Date.now(); triggers use strftime(...,\'now\')', triggers: ['t4_approvals','t7_transitions','t7_bindings','t12_approvals_delete','t13_no_delete','t16_terminal_immutable','t17_bypass_insert'], indexes: ['k21_one_live'] },
  results, passed: results.filter(r => r.pass).length, failed: results.filter(r => !r.pass).length,
};
console.log(JSON.stringify(summary, null, 1));
fs.writeFileSync(path.join(os.tmpdir(), 'p1v8-r1-d2-results.json'), JSON.stringify(summary, null, 1));
