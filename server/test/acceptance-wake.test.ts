// Acceptance wake (D-acceptance, 2026-12-19): a task moved to Done delivers
// one short prompt to the project's scrum-master (coordinator fallback), so a
// Boss/human acceptance cannot leave the scrum-master idle. The message is
// stored from sender boss (dashboard-visible) and delivered through the
// existing prompt transport; a prompt failure never fails the move.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/infrastructure/config/index.js';
import { fakeOpenCode } from './chat-fakes.js';
import { issuePassVerdict, makeConfig, registerProject, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [
    { name: 'sm', project: 'TaskFlow', session: 'ses_sm', role: 'scrum-master' },
    { name: 'smOther', project: 'Other', session: 'ses_sm_other', role: 'scrum-master' },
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
    'tok-sm': { name: 'sm', kind: 'agent' },
  },
};

const fake = fakeOpenCode();

async function setupApp(): Promise<{ app: FastifyInstance; config: AppConfig }> {
  const dir = tempDir();
  const registryPath = `${dir}/agents.json`;
  writeFileSync(registryPath, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/TaskFlow`, { recursive: true });
  mkdirSync(`${projectsDir}/Other`, { recursive: true });
  const peerAuthFile = `${dir}/peer-auth.json`;
  writeFileSync(peerAuthFile, JSON.stringify({ tokens: PEER_AUTH.tokens }));
  const config = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/server.auth.json`,
    peerAuthFile,
  );
  const app = buildApp(config, { opencode: fake.integration });
  await registerProject(app, 'TaskFlow', join(projectsDir, 'TaskFlow'));
  await registerProject(app, 'Other', join(projectsDir, 'Other'));
  return { app, config };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const post = (app: FastifyInstance, url: string, payload: unknown, token = 'tok-human') =>
  app.inject({ method: 'POST', url, headers: auth(token), payload });

async function createTask(app: FastifyInstance, title = 'Acceptance wake'): Promise<number> {
  const res = await post(app, '/api/tasks', { project: 'TaskFlow', phase: 4, title });
  expect(res.statusCode).toBe(200);
  return (res.json() as { id: number }).id;
}

const move = (app: FastifyInstance, id: number, to: string, expected: string, token = 'tok-human', note?: string) =>
  post(app, `/api/tasks/${id}/move`, { to_status: to, expected_status: expected, ...(note === undefined ? {} : { note }) }, token);

/** Walk to For approval and record the approval id (Boss accepts). */
async function walkToForApproval(app: FastifyInstance, id: number, mover = 'tok-qa'): Promise<number> {
  expect((await move(app, id, 'On-going', 'To do', 'tok-dev')).statusCode).toBe(200);
  expect((await move(app, id, 'Ready for testing', 'On-going', 'tok-dev', 'ready')).statusCode).toBe(200);
  expect((await move(app, id, 'Testing', 'Ready for testing', mover)).statusCode).toBe(200);
  const verdictId = await issuePassVerdict(app, id, mover);
  expect((await move(app, id, 'For approval', 'Testing', mover, 'verdict recorded')).statusCode).toBe(200);
  const approval = await post(app, `/api/tasks/${id}/approvals`, { decision: 'approved', verdict_id: verdictId }, 'tok-boss');
  expect(approval.statusCode).toBe(200);
  return (approval.json() as { id: number }).id;
}

const promptsFor = (session: string) => fake.promptCalls.filter((call) => call.sessionId === session);

afterEach(() => {
  fake.promptCalls.length = 0;
  vi.unstubAllGlobals();
});

describe('acceptance wake', () => {
  it('(a) a Done move prompts the project scrum-master once with task id, title and approval id', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, 'Wake me');
      const approvalId = await walkToForApproval(app, id);
      const before = promptsFor('ses_sm').length;
      const done = await move(app, id, 'Done', 'For approval', 'tok-boss');
      expect(done.statusCode).toBe(200);
      // Wait for the fire-and-forget prompt to land.
      for (let i = 0; i < 10 && promptsFor('ses_sm').length === before; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const prompts = promptsFor('ses_sm').slice(before);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]?.text).toContain(`Task ${id} "Wake me" accepted and moved Done`);
      expect(prompts[0]?.text).toContain(`approval ${approvalId}`);
      expect(prompts[0]?.text).toContain('Clear the linked backlog item');
      expect(prompts[0]?.text.startsWith('Boss: ')).toBe(true);
      // The dashboard-visible store: one message from boss to the scrum-master.
      const feed = await app.inject({ method: 'GET', url: '/api/messages?limit=50&view=boss' });
      const rows = (feed.json() as { messages?: Array<{ from: string; to: string; text: string }> }).messages ?? [];
      const wake = rows.find((row) => row.from === 'boss' && row.to?.includes('sm') && row.text.includes(`Task ${id}`));
      expect(wake).toBeDefined();
      expect(config.dbPath).toBeTruthy();
    } finally {
      await app.close();
    }
  });

  it('(b) a non-Done move prompts nobody', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app);
      const before = fake.promptCalls.length;
      expect((await move(app, id, 'On-going', 'To do', 'tok-dev')).statusCode).toBe(200);
      expect((await move(app, id, 'Ready for testing', 'On-going', 'tok-dev', 'ready')).statusCode).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(fake.promptCalls.length).toBe(before);
    } finally {
      await app.close();
    }
  });

  it('(c) a refused move (missing approval) prompts nobody', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app);
      await walkToForApproval(app, id);
      const before = promptsFor('ses_sm').length;
      // A duplicate/failed Done move: the pair is already settled, so the
      // second approval attempt is refused; a Done move needs its approval
      // and this task is not at For approval any more in a failing path.
      const refused = await post(app, `/api/tasks/${id}/approvals`, { decision: 'approved' }, 'tok-boss');
      expect(refused.statusCode).toBe(409);
      const stale = await move(app, id, 'Done', 'To do', 'tok-boss');
      expect(stale.statusCode).toBe(409);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(promptsFor('ses_sm').length).toBe(before);
    } finally {
      await app.close();
    }
  });

  it('(d) the scrum-master as the mover does not self-prompt', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app);
      await walkToForApproval(app, id, 'tok-dev'); // QA path unused; approval by boss
      const before = promptsFor('ses_sm').length;
      // The scrum-master cannot approve (no capability), but it can MOVE to
      // Done when an approval already exists - that mover is the recipient.
      const done = await move(app, id, 'Done', 'For approval', 'tok-dev');
      expect(done.statusCode).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 150));
      // dev is not the recipient: the wake still goes to the scrum-master.
      expect(promptsFor('ses_sm').length).toBe(before + 1);

      // Now the scrum-master itself moves a second card Done: no self-prompt.
      const id2 = await createTask(app, 'Self move');
      const approvalId = await walkToForApproval(app, id2, 'tok-qa');
      expect(approvalId).toBeGreaterThan(0);
      await post(app, `/api/tasks/${id2}/approvals`, { decision: 'approved', verdict_id: approvalId }, 'tok-boss');
      const smDone = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id2}/move`,
        headers: auth('tok-sm'),
        payload: { to_status: 'Done', expected_status: 'For approval' },
      });
      expect(smDone.statusCode).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(promptsFor('ses_sm').length).toBe(before + 1);
    } finally {
      await app.close();
    }
  });

  it('(e) a prompt failure does not fail the move', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      fake.promptOutcome.set('ses_sm', 'unavailable');
      const id = await createTask(app, 'Failing wake');
      const approvalId = await walkToForApproval(app, id);
      expect(approvalId).toBeGreaterThan(0);
      const done = await move(app, id, 'Done', 'For approval', 'tok-boss');
      expect(done.statusCode).toBe(200);
      expect(done.json()).toMatchObject({ status: 'Done' });
      await new Promise((resolve) => setTimeout(resolve, 150));
      // The move stands even though the prompt was refused upstream.
      const detail = await app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: auth('tok-human') });
      expect(detail.json().status).toBe('Done');
    } finally {
      await app.close();
    }
  });

  it('(f) another project scrum-master is never prompted', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, 'Cross project');
      await walkToForApproval(app, id);
      const done = await move(app, id, 'Done', 'For approval', 'tok-boss');
      expect(done.statusCode).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(promptsFor('ses_sm_other')).toHaveLength(0);
      expect(promptsFor('ses_sm').length).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });
});
