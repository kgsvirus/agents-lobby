// Metrics T7: the two human/boss-only metrics routes (spec 6.4/6.5). Access
// rules (401 identity / 403 agent / 200 human+boss+open), the full overview
// payload shape (no events key), date windowing, project scoping, catalog
// pricing incl. the TTL cache states, truncated paging, and the recent-events
// feed. Route-level tests go through buildApp with an injected fake usage
// port; the catalog-TTL cache needs a controllable clock, so those cases
// build MetricsService directly.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/infrastructure/config/index.js';
import type { OpenCodeMessageUsage, OpenCodeModelRates, OpenCodeTokenCounts, OpenCodeUsagePort, OpenCodeUsageSession } from '../src/integrations/opencode/index.js';
import type { Caller } from '../src/modules/tasks/application/caller.js';
import { ALL_CAPABILITIES } from '../src/modules/tasks/domain/capabilities.js';
import { MetricsService } from '../src/modules/metrics/application/metrics-service.js';
import { UsageRepository } from '../src/modules/metrics/infrastructure/usage-repository.js';
import { MetricsEventsRepository } from '../src/modules/metrics/infrastructure/events-repository.js';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import type { MetricsReport } from '../src/modules/reporting/domain/report.js';
import { fakeOpenCode } from './chat-fakes.js';
import { makeConfig, registerProject, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'Metrics', session: 'ses_boss' },
  agents: [{ name: 'qa', project: 'ProjA', session: 'ses_qa', role: 'qa-reviewer' }],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-qa': { name: 'qa', kind: 'agent' },
  },
};

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

const tokens = (o: Partial<OpenCodeTokenCounts>): OpenCodeTokenCounts => ({
  input: null,
  output: null,
  reasoning: null,
  cacheRead: null,
  cacheWrite: null,
  ...o,
});

const sess = (id: string, o: Partial<OpenCodeUsageSession>): OpenCodeUsageSession => ({
  id,
  updatedAt: '2026-12-18T10:00:00Z',
  agent: 'developer',
  model: 'glm',
  directory: null,
  outcome: 'succeeded',
  tokens: null,
  ...o,
});

const GLM: OpenCodeModelRates = { model: 'glm', rateIn: 3, rateOut: 12, rateCacheRead: 0.6 };

/** Fixture set: 2 projects, 1 unmatched directory, 1 no-model session, 1
 *  interrupted with usage, 1 without tokens, 1 with null updatedAt. */
function fixtureSessions(dirA: string, dirB: string): OpenCodeUsageSession[] {
  return [
    sess('ses_boss', { updatedAt: '2026-12-18T10:00:00Z', directory: dirA, tokens: tokens({ input: 1e6, output: 5e5, cacheRead: 1e5 }) }),
    sess('ses_qa', { id: 'ses_qa', updatedAt: '2026-12-17T10:00:00Z', directory: dirB, agent: 'qa-reviewer', tokens: tokens({ input: 2e6 }) }),
    sess('s_unmatched', { updatedAt: '2026-12-16T10:00:00Z', directory: 'F:\\old', tokens: tokens({ input: 9e6 }) }),
    sess('s_nomodel', { updatedAt: '2026-12-16T10:00:00Z', directory: dirA, model: null, tokens: tokens({ input: 100, output: 50 }) }),
    sess('s_interrupted', { updatedAt: '2026-12-15T10:00:00Z', directory: dirB, outcome: 'interrupted', tokens: tokens({ input: 5e5 }) }),
    sess('s_notokens', { updatedAt: '2026-12-14T10:00:00Z', directory: dirA, model: null, tokens: null }),
    sess('s_nullupdated', { updatedAt: null, directory: dirB, model: null, tokens: tokens({ input: 1 }) }),
  ];
}

function fakeUsage(
  sessions: OpenCodeUsageSession[],
  rates: OpenCodeModelRates[] = [GLM],
): OpenCodeUsagePort & { sessionError: string | null; modelError: string | null; truncated: boolean } {
  const port = {
    sessionError: null as string | null,
    modelError: null as string | null,
    truncated: false,
    listAllSessions: async () => {
      if (port.sessionError !== null) throw new Error(port.sessionError);
      return { sessions, truncated: port.truncated, limit: 5000 };
    },
    listModels: async () => {
      if (port.modelError !== null) throw new Error(port.modelError);
      return rates;
    },
    listSessionMessages: async () => ({ messages: [], truncated: false }),
  };
  return port;
}

async function setupApp(
  usage?: (dirA: string, dirB: string) => OpenCodeUsagePort,
): Promise<{ app: FastifyInstance; config: AppConfig; dirA: string; dirB: string }> {
  const dir = tempDir();
  const registryPath = `${dir}/agents.json`;
  writeFileSync(registryPath, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/ProjA`, { recursive: true });
  mkdirSync(`${projectsDir}/ProjB`, { recursive: true });
  const peerAuthFile = `${dir}/peer-auth.json`;
  writeFileSync(peerAuthFile, JSON.stringify({ tokens: PEER_AUTH.tokens }));
  const config = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/server.auth.json`,
    peerAuthFile,
  );
  const app = buildApp(config, {
    opencode: fakeOpenCode().integration,
    ...(usage === undefined ? {} : { usage: usage(join(projectsDir, 'ProjA'), join(projectsDir, 'ProjB')) }),
  });
  await registerProject(app, 'ProjA', join(projectsDir, 'ProjA'));
  await registerProject(app, 'ProjB', join(projectsDir, 'ProjB'));
  return { app, config, dirA: join(projectsDir, 'ProjA'), dirB: join(projectsDir, 'ProjB') };
}

const overviewUrl = (q = '') => `/api/metrics/overview${q}`;
const eventsUrl = (q = '') => `/api/metrics/recent-events${q}`;

describe('metrics route access (human/boss only)', () => {
  it('401 in identity mode without a credential; 403 for an agent with read; 200 for human and boss', async () => {
    const { app } = await setupApp((a, b) => fakeUsage(fixtureSessions(a, b)));
    for (const url of [overviewUrl(), eventsUrl()]) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
      const agentRes = await app.inject({ method: 'GET', url, headers: auth('tok-qa') });
      expect(agentRes.statusCode).toBe(403);
      expect(agentRes.json().error.code).toBe('not_allowed');
      expect((await app.inject({ method: 'GET', url, headers: auth('tok-human') })).statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url, headers: auth('tok-boss') })).statusCode).toBe(200);
    }
    await app.close();
  });

  it('open mode answers the local operator (human) with 200', async () => {
    const dir = tempDir();
    const registryPath = `${dir}/agents.json`;
    writeFileSync(registryPath, JSON.stringify(REGISTRY));
    const projectsDir = `${dir}/projects`;
    mkdirSync(`${projectsDir}/ProjA`, { recursive: true });
    mkdirSync(`${projectsDir}/ProjB`, { recursive: true });
    const config = makeConfig(dir, { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: projectsDir });
    const app = buildApp(config, {
      opencode: fakeOpenCode().integration,
      usage: fakeUsage(fixtureSessions(join(projectsDir, 'ProjA'), join(projectsDir, 'ProjB'))),
    });
    await registerProject(app, 'ProjA', join(projectsDir, 'ProjA'));
    await registerProject(app, 'ProjB', join(projectsDir, 'ProjB'));
    const res = await app.inject({ method: 'GET', url: overviewUrl() });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it('absent usage port -> 503 metrics_upstream_unavailable', async () => {
    const { app } = await setupApp();
    const res = await app.inject({ method: 'GET', url: overviewUrl(), headers: auth('tok-human') });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('metrics_upstream_unavailable');
    await app.close();
  });
});

describe('overview payload shape and scoping', () => {
  it('carries every spec 6.5 top-level key and no events key; unmatched sessions are excluded but counted', async () => {
    const { app } = await setupApp((a, b) => fakeUsage(fixtureSessions(a, b)));
    const res = await app.inject({ method: 'GET', url: overviewUrl(), headers: auth('tok-human') });
    expect(res.statusCode).toBe(200);
    const body = res.json() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      ['by_model', 'by_project', 'daily', 'daily_truncated_sessions', 'generated_at', 'kpis', 'scope', 'sessions', 'table'].sort(),
    );
    expect(body.scope).toEqual({
      project: null,
      projects: expect.arrayContaining(['ProjA', 'ProjB']),
      range: { since: null, until: null },
    });
    expect(body.sessions).toMatchObject({ total: 6, excluded_unmatched: 1, truncated: false });
    const kpis = body.kpis as Record<string, unknown>;
    // Error rate: 0 failed + 1 interrupted over the 5 sessions with tokens.
    expect(kpis.error_rate).toEqual({ value: 0.2, failed: 0, interrupted: 1, denominator: 5 });
    // Spend sums only priced sessions: 9.06 + 6 + 1.5 = 16.56 of 3 priced.
    const spend = kpis.spend as { usd: number | null; priced_sessions: number; total_sessions: number; catalog_available: boolean; catalog_stale: boolean };
    expect(spend.priced_sessions).toBe(3);
    expect(spend.total_sessions).toBe(6);
    expect(spend.catalog_available).toBe(true);
    expect(spend.catalog_stale).toBe(false);
    expect(spend.usd).toBeCloseTo(16.56, 10);
    expect(kpis.tokens).toEqual({ headline: 4000151, input: 3500101, output: 500050, reasoning: 0, cache_read: 100000 });
    expect((body.by_project as Array<{ project: string; sessions: number; tokens: number }>)).toEqual([
      { project: 'ProjB', sessions: 3, tokens: 2500001, input: 2500001, output: 0, reasoning: 0, cache_read: 0 },
      { project: 'ProjA', sessions: 3, tokens: 1500150, input: 1000100, output: 500050, reasoning: 0, cache_read: 100000 },
    ]);
    expect(body.by_model).toEqual([
      { model: 'glm', tokens: 4000000 },
      { model: null, tokens: 151 },
    ]);
    await app.close();
  });

  it('table is newest first (nulls last) with agent_name from the registry and agent_profile from the session', async () => {
    const { app } = await setupApp((a, b) => fakeUsage(fixtureSessions(a, b)));
    const body = (await app.inject({ method: 'GET', url: overviewUrl(), headers: auth('tok-human') })).json();
    const table = body.table as Array<Record<string, unknown>>;
    expect(table.map((r) => r.session_id)).toEqual(['ses_boss', 'ses_qa', 's_nomodel', 's_interrupted', 's_notokens', 's_nullupdated']);
    expect(table[0]).toMatchObject({
      session_id: 'ses_boss',
      project: 'ProjA',
      agent_name: 'boss',
      agent_profile: 'developer',
      model: 'glm',
      input: 1e6,
      output: 5e5,
      reasoning: 0,
      cache_read: 1e5,
      total: 15e5,
      outcome: 'succeeded',
    });
    expect(table[0]?.cost_usd).toBeCloseTo(9.06, 10);
    expect(table[1]).toMatchObject({ agent_name: 'qa', agent_profile: 'qa-reviewer' });
    expect(table[1]?.cost_usd).toBeCloseTo(6, 10);
    // Unpriced (no model) and token-less rows.
    expect(table[2]).toMatchObject({ cost_usd: null, total: 150 });
    expect(table[4]).toMatchObject({ input: null, total: null, cost_usd: null });
    await app.close();
  });

  it('date window filters sessions by UTC day and daily rows by day; malformed or inverted bounds are 400', async () => {
    const { app, config, dirA } = await setupApp((a, b) => fakeUsage(fixtureSessions(a, b)));
    // Daily rows seeded straight into the 0024 tables.
    const second = openDatabase(config.dbPath);
    runMigrations(second.db, migrationsFolder());
    const repo = new UsageRepository(second.sqlite);
    repo.writeSession('ses_boss', [
      { sessionId: 'ses_boss', day: '2026-12-18', model: 'glm', input: 10, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      { sessionId: 'ses_boss', day: '2026-12-10', model: 'glm', input: 20, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    ], { directory: dirA, watermarkUpdated: '2026-12-18T10:00:00Z', status: 'ok', error: null, refreshedAt: '2026-12-19T00:00:00Z' });
    second.sqlite.close();

    const res = await app.inject({ method: 'GET', url: overviewUrl('?since=2026-12-17'), headers: auth('tok-human') });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.scope.range).toEqual({ since: '2026-12-17', until: null });
    // In range: ses_boss (2026-12-18) and ses_qa (2026-12-17); null-updatedAt excluded when bounded.
    expect(body.sessions.total).toBe(2);
    expect((body.table as Array<{ session_id: string }>).map((r) => r.session_id)).toEqual(['ses_boss', 'ses_qa']);
    expect((body.daily as Array<{ day: string }>).map((d) => d.day)).toEqual(['2026-12-18']);
    // The 2026-12-10 daily row is outside the window; the 12-18 row remains.
    expect(body.daily[0].models[0]?.tokens).toBe(10);
    expect(body.daily[0].models[0]?.cost_usd).toBeCloseTo(3 * 10 / 1e6, 12);

    const untilRes = await app.inject({ method: 'GET', url: overviewUrl('?until=2026-12-15'), headers: auth('tok-human') });
    expect((untilRes.json().table as Array<{ session_id: string }>).map((r) => r.session_id)).toEqual(['s_interrupted', 's_notokens']);

    expect((await app.inject({ method: 'GET', url: overviewUrl('?since=2026-1-1'), headers: auth('tok-human') })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: overviewUrl('?since=2026-12-18&until=2026-12-17'), headers: auth('tok-human') })).statusCode).toBe(400);
    await app.close();
  });

  it('?project scopes every panel; unknown project is 404', async () => {
    const { app } = await setupApp((a, b) => fakeUsage(fixtureSessions(a, b)));
    const res = await app.inject({ method: 'GET', url: overviewUrl('?project=ProjA'), headers: auth('tok-human') });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.scope.project).toBe('ProjA');
    expect(body.sessions.total).toBe(3);
    expect((body.by_project as unknown[]).map((p) => (p as { project: string }).project)).toEqual(['ProjA']);
    expect((body.table as Array<{ session_id: string }>).every((r) => r.project === 'ProjA')).toBe(true);
    const unknown = await app.inject({ method: 'GET', url: overviewUrl('?project=Nope'), headers: auth('tok-human') });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.code).toBe('project_not_found');
    await app.close();
  });

  it('session read failure is 503; truncated paging reports truncated with figures from what was read', async () => {
    const failing = fakeUsage(fixtureSessions('E:\\Dev\\ProjA', 'E:\\Dev\\ProjB'));
    (failing as { sessionError: string | null }).sessionError = 'upstream down';
    const { app } = await setupApp(() => failing);
    const res = await app.inject({ method: 'GET', url: overviewUrl(), headers: auth('tok-human') });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('metrics_upstream_unavailable');
    await app.close();

    const truncatedApp = await setupApp((dirA) => {
      const truncatedPort = fakeUsage([sess('ses_boss', { directory: dirA, tokens: tokens({ input: 1e6 }) })]);
      truncatedPort.truncated = true;
      return truncatedPort;
    });
    const truncatedRes = await truncatedApp.app.inject({ method: 'GET', url: overviewUrl(), headers: auth('tok-human') });
    expect(truncatedRes.json().sessions.truncated).toBe(true);
    expect(truncatedRes.json().sessions.total).toBe(1);
    await truncatedApp.app.close();
  });
});

describe('catalog pricing (service-level, controllable clock)', () => {
  const caller: Caller = { name: 'human', kind: 'human', role: 'human', projects: null };

  function emptyReport(): MetricsReport {
    const metric = { sample: 0, sufficient: false, median_ms: null, mean_ms: null, min_ms: null, max_ms: null };
    return {
      min_sample: 3,
      cycle_time: metric,
      lead_time: metric,
      review_turnaround: metric,
      blocker_duration: metric,
      delivery_to_ack: metric,
      delivery_to_processed: metric,
      handoff_turnaround: metric,
      commitment: { sprints: 0, sufficient: false, committed: 0, completed: 0, carried: 0, dropped: 0, completion_rate: null },
      definitions: {},
      exclusions: [],
    };
  }

  async function buildService(usage: OpenCodeUsagePort, now: () => Date): Promise<MetricsService> {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'metrics.db'));
    runMigrations(handle.db, migrationsFolder());
    return new MetricsService({
      usage,
      resolveAgent: () => null,
      roles: () => ({ human: ALL_CAPABILITIES, boss: ALL_CAPABILITIES }),
      listProjects: async () => [
        { id: 1, name: 'ProjA', path: 'E:\\Dev\\ProjA' },
        { id: 2, name: 'ProjB', path: 'E:\\Dev\\ProjB' },
      ],
      deliveryHealth: () => emptyReport(),
      usageRepo: new UsageRepository(handle.sqlite),
      events: new MetricsEventsRepository(handle.sqlite),
      now,
      catalogTtlMs: 1_000,
    });
  }

  it('catalog failure with no cache: 200, all costs null, catalog_available false, spend null', async () => {
    const usage = fakeUsage([sess('ses_boss', { directory: 'E:\\Dev\\ProjA', tokens: tokens({ input: 1e6 }) })]);
    (usage as { modelError: string | null }).modelError = 'catalog down';
    const service = await buildService(usage, () => new Date('2026-12-19T00:00:00Z'));
    const overview = await service.overview(caller, {});
    expect(overview.kpis.spend).toEqual({ usd: null, priced_sessions: 0, total_sessions: 1, catalog_available: false, catalog_stale: false });
    expect(overview.table[0]?.cost_usd).toBeNull();
  });

  it('a prior success caches the rates: failure within TTL still prices, after TTL marks catalog_stale', async () => {
    const nowMs = { v: Date.parse('2026-12-19T00:00:00Z') };
    const now = (): Date => new Date(nowMs.v);
    const usage = fakeUsage([sess('ses_boss', { directory: 'E:\\Dev\\ProjA', tokens: tokens({ input: 1e6 }) })]);
    const service = await buildService(usage, now);
    const first = await service.overview(caller, {});
    expect(first.kpis.spend.usd).toBe(3); // 1e6 input at 3 per 1M
    expect(first.kpis.spend.catalog_stale).toBe(false);

    (usage as { modelError: string | null }).modelError = 'catalog down';
    const withinTtl = await service.overview(caller, {});
    expect(withinTtl.kpis.spend.usd).toBe(3);
    expect(withinTtl.kpis.spend.catalog_available).toBe(true);

    nowMs.v = Date.parse('2026-12-19T00:00:00Z') + 2_000; // beyond the 1 s TTL
    const stale = await service.overview(caller, {});
    expect(stale.kpis.spend.usd).toBe(3); // previous catalog still used
    expect(stale.kpis.spend.catalog_stale).toBe(true);
    expect(stale.kpis.spend.catalog_available).toBe(true);
  });
});

describe('recent-events route', () => {
  async function seedFeed(config: AppConfig, withMessage = false): Promise<void> {
    const second = openDatabase(config.dbPath);
    runMigrations(second.db, migrationsFolder());
    const insert = second.sqlite.prepare('INSERT INTO events (type, payload, ts) VALUES (?, ?, ?)');
    for (let i = 1; i <= 25; i += 1) {
      insert.run('task.created', JSON.stringify({ taskId: i, project: 'ProjA', actor: 'Sumit' }), `2026-12-18T00:00:00.${String(900 - i).padStart(3, '0')}Z`);
    }
    if (withMessage) {
      second.sqlite
        .prepare("INSERT INTO messages (ts, sender, receiver, body) VALUES (?, ?, ?, ?)")
        .run('2026-12-19T00:00:00Z', 'human', 'boss', 'a direct message preview');
    }
    second.sqlite.close();
  }

  it('returns { events } newest first, default 20, limit>50 is 400', async () => {
    const { app, config } = await setupApp(() => fakeUsage([]));
    await seedFeed(config);
    const res = await app.inject({ method: 'GET', url: eventsUrl(), headers: auth('tok-human') });
    expect(res.statusCode).toBe(200);
    const events = res.json().events as Array<{ id: string; text: string }>;
    expect(events).toHaveLength(20);
    expect(events[0].id).toMatch(/^events:\d+$/);
    expect(events[0].text).toBe('Sumit created "#1" in ProjA');
    expect((await app.inject({ method: 'GET', url: eventsUrl('?limit=100'), headers: auth('tok-human') })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: eventsUrl('?limit=0'), headers: auth('tok-human') })).statusCode).toBe(400);
    await app.close();
  });

  it('a project filter drops message rows; All (human) includes them', async () => {
    const { app, config } = await setupApp(() => fakeUsage([]));
    await seedFeed(config, true);
    const all = await app.inject({ method: 'GET', url: eventsUrl(), headers: auth('tok-human') });
    const allText = (all.json().events as Array<{ id: string; text: string }>).map((e) => e.text);
    expect(allText.some((t) => t.startsWith('human -> boss:'))).toBe(true);
    const filtered = await app.inject({ method: 'GET', url: eventsUrl('?project=ProjA'), headers: auth('tok-human') });
    const filteredText = (filtered.json().events as Array<{ text: string }>).map((e) => e.text);
    expect(filteredText.some((t) => t.startsWith('human -> boss:'))).toBe(false);
    expect(filteredText.every((t) => t.includes('ProjA'))).toBe(true);
    await app.close();
  });
});

describe('refresh worker wiring', () => {
  it('starts only with a usage port and stops on close', async () => {
    let calls = 0;
    const { app } = await setupApp(() => {
      const counting = fakeUsage([]);
      counting.listAllSessions = async () => {
        calls += 1;
        return { sessions: [], truncated: false, limit: 5000 };
      };
      return counting;
    });
    await new Promise((resolve) => setTimeout(resolve, 1_400)); // startup tick fired
    expect(calls).toBeGreaterThanOrEqual(1);
    await app.close();
    const afterClose = calls;
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(calls).toBe(afterClose);
  });
});
