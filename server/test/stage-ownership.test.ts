// Workflow 1:1 T3: a declared stage transition is the handoff. The matrix
// assigns the stage owner (QA, unowned gate, or the last On-going owner), the
// move records the note and a handed_off event, and the declared phase advance
// lands in the same transaction. Real SQLite, persisted rows.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

async function setupApp(): Promise<{ app: FastifyInstance; config: AppConfig }> {
  const dir = tempDir();
  const registryPath = `${dir}/agents.json`;
  writeFileSync(registryPath, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/TaskFlow`, { recursive: true });
  const peerAuthFile = `${dir}/peer-auth.json`;
  writeFileSync(peerAuthFile, JSON.stringify({ tokens: PEER_AUTH.tokens }));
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
    expect(nextPhase('code', 'On-going', 'Ready for testing')).toBe(5);
    expect(nextPhase('ops', 'On-going', 'Ready for testing')).toBe(5);
    expect(nextPhase('docs', 'On-going', 'For approval')).toBeNull();
    expect(nextPhase('code', 'To do', 'On-going')).toBeNull();
  });
});
