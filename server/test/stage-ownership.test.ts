// Workflow 1:1 T3: a declared stage transition is the handoff. The matrix
// assigns the stage owner (QA, unowned gate, or the last On-going owner), the
// move records the note and a handed_off event, and the declared phase advance
// lands in the same transaction. Real SQLite, persisted rows.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/infrastructure/config/index.js';
import { nextPhase } from '../src/modules/tasks/domain/stage-matrix.js';
import { fakeOpenCode } from './chat-fakes.js';
import { issuePassVerdict, makeConfig, registerProject, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [
    { name: 'qa', project: 'TaskFlow', session: 'ses_qa', role: 'qa-reviewer' },
    { name: 'dev', project: 'TaskFlow', session: 'ses_dev', role: 'developer' },
  ],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-qa': { name: 'qa', kind: 'agent' },
    'tok-dev': { name: 'dev', kind: 'agent' },
  },
};

async function setupApp(
  registry: Record<string, unknown> = REGISTRY,
  tokens: Record<string, { name: string; kind: string }> = PEER_AUTH.tokens,
): Promise<{ app: FastifyInstance; config: AppConfig }> {
  const dir = tempDir();
  const registryPath = `${dir}/agents.json`;
  writeFileSync(registryPath, JSON.stringify(registry));
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/TaskFlow`, { recursive: true });
  const peerAuthFile = `${dir}/peer-auth.json`;
  writeFileSync(peerAuthFile, JSON.stringify({ tokens }));
  const config = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/server.auth.json`,
    peerAuthFile,
  );
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  await registerProject(app, 'TaskFlow', join(projectsDir, 'TaskFlow'));
  return { app, config };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const post = (app: FastifyInstance, url: string, payload: unknown, token = 'tok-human') =>
  app.inject({ method: 'POST', url, headers: auth(token), payload });
const get = (app: FastifyInstance, url: string, token = 'tok-human') =>
  app.inject({ method: 'GET', url, headers: auth(token) });

async function createTask(app: FastifyInstance, input: Record<string, unknown> = {}) {
  const res = await post(app, '/api/tasks', {
    project: 'TaskFlow',
    phase: 4,
    title: 'T',
    assignee: 'dev',
    ...input,
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

const move = (
  app: FastifyInstance,
  id: number,
  to: string,
  expected: string,
  note?: string,
) =>
  post(app, `/api/tasks/${id}/move`, {
    to_status: to,
    expected_status: expected,
    ...(note === undefined ? {} : { note }),
  });

async function walkToReady(app: FastifyInstance, id: number) {
  expect((await move(app, id, 'On-going', 'To do')).statusCode).toBe(200);
  const ready = await move(app, id, 'Ready for testing', 'On-going', 'ready for QA');
  expect(ready.statusCode).toBe(200);
  return ready;
}

describe('stage ownership and the handoff note', () => {
  it('entering Ready for testing takes the QA owner, advances phase and stores the note', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      const ready = await walkToReady(app, task.id);

      expect(ready.json()).toMatchObject({
        status: 'Ready for testing',
        assignee: 'qa',
        phase: 5,
        handoff_note: 'ready for QA',
      });
      const detail = (await get(app, `/api/tasks/${task.id}`)).json();
      expect(detail.handoff_note).toBe('ready for QA');
      expect(detail.events.at(-1)).toMatchObject({
        kind: 'handed_off',
        field: 'assignee',
        old_value: 'dev',
        new_value: 'qa',
        body: 'ready for QA',
      });
    } finally {
      await app.close();
    }
  });

  it('refuses a stage-owner-changing move with no note and changes nothing', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      expect((await move(app, task.id, 'On-going', 'To do')).statusCode).toBe(200);

      const refused = await move(app, task.id, 'Ready for testing', 'On-going');
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('handoff_note_required');

      const detail = (await get(app, `/api/tasks/${task.id}`)).json();
      expect(detail).toMatchObject({
        status: 'On-going',
        assignee: 'dev',
        phase: 4,
        handoff_note: null,
      });
    } finally {
      await app.close();
    }
  });

  it('keeps QA through Ready -> Testing and unassigns on entry to For approval', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      await walkToReady(app, task.id);

      const testing = await move(app, task.id, 'Testing', 'Ready for testing');
      expect(testing.statusCode).toBe(200);
      expect(testing.json()).toMatchObject({ assignee: 'qa', handoff_note: null });
      await issuePassVerdict(app, task.id);

      const missing = await move(app, task.id, 'For approval', 'Testing');
      expect(missing.statusCode).toBe(409);
      expect(missing.json().error.code).toBe('handoff_note_required');

      const approval = await move(app, task.id, 'For approval', 'Testing', 'ready to sign');
      expect(approval.statusCode).toBe(200);
      expect(approval.json()).toMatchObject({
        status: 'For approval',
        assignee: null,
        handoff_note: 'ready to sign',
      });
    } finally {
      await app.close();
    }
  });

  it('returns a rejected item to the last On-going owner', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      await walkToReady(app, task.id);
      expect((await move(app, task.id, 'Testing', 'Ready for testing')).statusCode).toBe(200);
      await issuePassVerdict(app, task.id);
      expect(
        (await move(app, task.id, 'For approval', 'Testing', 'ready to sign')).statusCode,
      ).toBe(200);

      const rework = await move(app, task.id, 'On-going', 'For approval', 'rework needed');
      expect(rework.statusCode).toBe(200);
      expect(rework.json()).toMatchObject({
        status: 'On-going',
        assignee: 'dev',
        handoff_note: 'rework needed',
      });
    } finally {
      await app.close();
    }
  });

  it('takes the phase advance from the matrix and leaves docs unchanged', () => {
    expect(nextPhase('code', 'To do', 'On-going')).toBe(4);
    expect(nextPhase('ops', 'To do', 'On-going')).toBe(6);
    expect(nextPhase('docs', 'To do', 'On-going')).toBeNull();
    // D47-era ops profile: Ready for testing no longer re-phases (deploy items
    // hold their phase end to end).
    expect(nextPhase('code', 'On-going', 'Ready for testing')).toBe(5);
    expect(nextPhase('ops', 'On-going', 'Ready for testing')).toBeNull();
    expect(nextPhase('docs', 'On-going', 'For approval')).toBeNull();
    // The reverse is not implied: no other transition declares a phase.
    expect(nextPhase('code', 'On-going', 'To do')).toBeNull();
    expect(nextPhase('code', 'Testing', 'On-going')).toBeNull();
    expect(nextPhase('code', 'For approval', 'On-going')).toBeNull();
    expect(nextPhase('code', 'Done', 'On-going')).toBeNull();
  });

  it('advances On-going to the working phase per profile in the move transaction', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const createItem = async (title: string, type: string) => {
        const res = await post(app, '/api/backlog', {
          project: 'TaskFlow',
          title,
          type,
          acceptance_criteria: 'green',
        });
        expect(res.statusCode).toBe(200);
        return res.json().id as number;
      };

      // code -> 4 (Implementation) from a To do phase-0 work row.
      const codeId = await createItem('Code phase move', 'feature');
      const codeMoved = await move(app, codeId, 'On-going', 'To do');
      expect(codeMoved.statusCode).toBe(200);
      expect(codeMoved.json()).toMatchObject({ status: 'On-going', phase: 4 });
      const codeDb = new Database(config.dbPath, { readonly: true });
      expect(codeDb.prepare('SELECT phase FROM tasks WHERE id = ?').get(codeId)).toEqual({ phase: 4 });
      codeDb.close();

      // docs keeps its phase (set to 3 before the move).
      const docsId = await createItem('Docs phase move', 'research');
      const docsPatch = await app.inject({
        method: 'PATCH',
        url: `/api/tasks/${docsId}`,
        headers: auth('tok-human'),
        payload: { phase: 3 },
      });
      expect(docsPatch.statusCode).toBe(200);
      const docsMoved = await move(app, docsId, 'On-going', 'To do');
      expect(docsMoved.statusCode).toBe(200);
      expect(docsMoved.json()).toMatchObject({ status: 'On-going', phase: 3 });

      // ops -> 6 (Deployment): a deploy-typed item is now part of the
      // planning vocabulary (created through the API, no raw SQL).
      const opsId = await createItem('Ops phase move', 'deploy');
      const opsMoved = await move(app, opsId, 'On-going', 'To do');
      expect(opsMoved.statusCode).toBe(200);
      expect(opsMoved.json()).toMatchObject({ status: 'On-going', phase: 6 });

      // A deploy item holds stored phase 6 (Deployment) end to end: QA handoff
      // no longer re-phases, and Testing / For approval / Done keep it.
      const deployReady = await move(app, opsId, 'Ready for testing', 'On-going', 'deploy evidence verified');
      expect(deployReady.statusCode).toBe(200);
      expect(deployReady.json()).toMatchObject({ status: 'Ready for testing', phase: 6 });
      const deployTesting = await move(app, opsId, 'Testing', 'Ready for testing');
      expect(deployTesting.statusCode).toBe(200);
      expect(deployTesting.json()).toMatchObject({ status: 'Testing', phase: 6 });
      // D47: QA records the per-criterion verdict (update capability), then
      // hands over to the acceptance gate.
      const verdictId = await issuePassVerdict(app, opsId, 'tok-qa');
      const deployForApproval = await move(app, opsId, 'For approval', 'Testing', 'verdict recorded');
      expect(deployForApproval.statusCode).toBe(200);
      expect(deployForApproval.json()).toMatchObject({ status: 'For approval', phase: 6 });
      // Boss accepts (the human created the item, so the human would self-approve).
      const accepted = await post(app, `/api/tasks/${opsId}/approvals`, { decision: 'approved', verdict_id: verdictId }, 'tok-boss');
      expect(accepted.statusCode).toBe(200);
      const deployDone = await move(app, opsId, 'Done', 'For approval');
      expect(deployDone.statusCode).toBe(200);
      expect(deployDone.json()).toMatchObject({ status: 'Done', phase: 6 });
      const deployDb = new Database(config.dbPath, { readonly: true });
      expect(deployDb.prepare('SELECT phase FROM tasks WHERE id = ?').get(opsId)).toEqual({ phase: 6 });
      deployDb.close();

      // Other transitions keep their declared phase behaviour: Ready for
      // testing still advances to 5, and the unschedule back to To do keeps 5.
      const ready = await move(app, codeId, 'Ready for testing', 'On-going', 'ready for QA');
      expect(ready.statusCode).toBe(200);
      expect(ready.json()).toMatchObject({ status: 'Ready for testing', phase: 5 });
      const unscheduled = await move(app, codeId, 'To do', 'Ready for testing');
      expect(unscheduled.statusCode).toBe(200);
      expect(unscheduled.json()).toMatchObject({ status: 'To do', phase: 5 });
      const backOnGoing = await move(app, codeId, 'On-going', 'To do');
      expect(backOnGoing.statusCode).toBe(200);
      expect(backOnGoing.json()).toMatchObject({ status: 'On-going', phase: 4 });
    } finally {
      await app.close();
    }
  });
});

// D52: the agent working a card self-assigns on the stage move. agentByRole
// returns the FIRST registered qa-reviewer, which flipped the acting QA's
// assignee to another qa-reviewer on every Ready for testing / Testing move.
describe('stage ownership - self-assign (D52)', () => {
  const TWO_QA = {
    serverUrl: 'http://localhost:4096',
    boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
    // The FIRST qa-reviewer wins agentByRole - the incident's shape.
    agents: [
      { name: 'qa', project: 'TaskFlow', session: 'ses_qa', role: 'qa-reviewer' },
      { name: 'qa2', project: 'TaskFlow', session: 'ses_qa2', role: 'qa-reviewer' },
      { name: 'dev', project: 'TaskFlow', session: 'ses_dev', role: 'developer' },
    ],
  };
  const TWO_QA_TOKENS = {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-qa': { name: 'qa', kind: 'agent' },
    'tok-qa2': { name: 'qa2', kind: 'agent' },
    'tok-dev': { name: 'dev', kind: 'agent' },
  };

  const moveAs = (app: FastifyInstance, id: number, to: string, expected: string, token: string, note?: string) =>
    post(app, `/api/tasks/${id}/move`, {
      to_status: to,
      expected_status: expected,
      ...(note === undefined ? {} : { note }),
    }, token);

  it('a second qa-reviewer moving to Testing self-assigns over the first qa-reviewer', async () => {
    const { app } = await setupApp(TWO_QA, TWO_QA_TOKENS);
    try {
      await app.ready();
      const task = await createTask(app);
      // Developer hands to QA: the fallback still assigns the registered
      // qa-reviewer (the first one, as before).
      expect((await moveAs(app, task.id, 'On-going', 'To do', 'tok-dev')).statusCode).toBe(200);
      const ready = await moveAs(app, task.id, 'Ready for testing', 'On-going', 'tok-dev', 'ready for QA');
      expect(ready.statusCode).toBe(200);
      expect(ready.json()).toMatchObject({ assignee: 'qa' });

      // The D52 incident: a DIFFERENT qa-reviewer takes the card from Ready
      // for testing to Testing and becomes the assignee (Priyanka was
      // flipped to Nia by exactly this move).
      const takeover = await moveAs(app, task.id, 'Testing', 'Ready for testing', 'tok-qa2', 'taking over the audit');
      expect(takeover.statusCode).toBe(200);
      expect(takeover.json()).toMatchObject({ assignee: 'qa2' });
    } finally {
      await app.close();
    }
  });

  it('the assigned qa-reviewer moving to Testing stays the assignee without a handoff note', async () => {
    const { app } = await setupApp(TWO_QA, TWO_QA_TOKENS);
    try {
      await app.ready();
      const task = await createTask(app);
      expect((await moveAs(app, task.id, 'On-going', 'To do', 'tok-dev')).statusCode).toBe(200);
      const ready = await moveAs(app, task.id, 'Ready for testing', 'On-going', 'tok-dev', 'ready for QA');
      expect(ready.statusCode).toBe(200);
      expect(ready.json()).toMatchObject({ assignee: 'qa' });
      // Self-assign keeps the caller: no owner change, so no note is needed.
      const testing = await moveAs(app, task.id, 'Testing', 'Ready for testing', 'tok-qa');
      expect(testing.statusCode).toBe(200);
      expect(testing.json()).toMatchObject({ assignee: 'qa', handoff_note: null });
    } finally {
      await app.close();
    }
  });

  it('Ready for testing self-assigns to a qa-reviewer caller; a human mover keeps the fallback', async () => {
    const { app } = await setupApp(TWO_QA, TWO_QA_TOKENS);
    try {
      await app.ready();
      const task = await createTask(app);
      // qa2 picks the card up from On-going: self-assign beats agentByRole.
      expect((await moveAs(app, task.id, 'On-going', 'To do', 'tok-dev')).statusCode).toBe(200);
      const picked = await moveAs(app, task.id, 'Ready for testing', 'On-going', 'tok-qa2', 'picking up the audit');
      expect(picked.statusCode).toBe(200);
      expect(picked.json()).toMatchObject({ assignee: 'qa2' });

      const other = await createTask(app, { title: 'T2' });
      expect((await move(app, other.id, 'On-going', 'To do')).statusCode).toBe(200);
      const ready = await move(app, other.id, 'Ready for testing', 'On-going', 'ready for QA');
      expect(ready.statusCode).toBe(200);
      expect(ready.json()).toMatchObject({ assignee: 'qa' });
      const testing = await move(app, other.id, 'Testing', 'Ready for testing');
      expect(testing.statusCode).toBe(200);
      expect(testing.json()).toMatchObject({ assignee: 'qa' });
    } finally {
      await app.close();
    }
  });
});
