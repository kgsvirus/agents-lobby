// Metrics T4: UsageRepository (additive per-session writes over the 0024
// tables) and UsageRefreshService (backfill + incremental watermark refresh,
// batched, coalesced, never fetching inside a transaction). Spec 6.3.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import type { OpenCodeMessageUsage, OpenCodeTokenCounts, OpenCodeUsageSession } from '../src/integrations/opencode/index.js';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { UsageRepository } from '../src/modules/metrics/infrastructure/usage-repository.js';
import { UsageRefreshService } from '../src/modules/metrics/application/usage-refresh-service.js';
import { tempDir } from './helpers.js';

const tokens = (o: Partial<OpenCodeTokenCounts>): OpenCodeTokenCounts => ({
  input: null,
  output: null,
  reasoning: null,
  cacheRead: null,
  cacheWrite: null,
  ...o,
});

/** Epoch ms of a UTC day at 12:00 (well inside the day). */
const dayMs = (day: string): number => Date.parse(`${day}T12:00:00Z`);

const msg = (id: string, createdMs: number, model: string | null, t: OpenCodeTokenCounts | null): OpenCodeMessageUsage => ({
  id,
  createdMs,
  model,
  tokens: t,
});

const sess = (id: string, updatedAt: string | null = '2026-12-18T10:00:00Z', directory: string | null = 'E:\\Dev\\Proj'): OpenCodeUsageSession => ({
  id,
  updatedAt,
  agent: 'developer',
  model: 'glm-5.3-flash',
  directory,
  outcome: 'succeeded',
  tokens: tokens({ input: 1 }),
});

interface FakePort {
  listAllSessions(): Promise<{ sessions: OpenCodeUsageSession[]; truncated: boolean; limit: number }>;
  listSessionMessages(sessionId: string): Promise<{ messages: OpenCodeMessageUsage[]; truncated: boolean }>;
}

/** Temp migrated DB + instrumented fake port (fetch log and transaction flags). */
function setup(sessions: OpenCodeUsageSession[], messagesFor: (sessionId: string) => { messages: OpenCodeMessageUsage[]; truncated: boolean }) {
  const dir = tempDir();
  const handle = openDatabase(join(dir, 'usage.db'));
  runMigrations(handle.db, migrationsFolder());
  const repo = new UsageRepository(handle.sqlite);
  const listCalls: number[] = [];
  const fetched: string[] = [];
  const transactionFlags: boolean[] = [];
  const port: FakePort = {
    listAllSessions: async () => {
      listCalls.push(1);
      return { sessions, truncated: false, limit: 5000 };
    },
    listSessionMessages: async (sessionId) => {
      fetched.push(sessionId);
      transactionFlags.push(handle.sqlite.inTransaction);
      return messagesFor(sessionId);
    },
  };
  return { handle, repo, port, listCalls, fetched, transactionFlags };
}

describe('UsageRepository', () => {
  it('writeSession replaces only that session rows and upserts the state row', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'repo.db'));
    runMigrations(handle.db, migrationsFolder());
    const repo = new UsageRepository(handle.sqlite);
    repo.writeSession('a', [
      { sessionId: 'a', day: '2026-12-01', model: 'm1', input: 10, output: 5, reasoning: 0, cacheRead: 1, cacheWrite: 2 },
    ], { directory: 'E:\\Dev\\Proj', watermarkUpdated: '2026-12-01T00:00:00Z', status: 'ok', error: null, refreshedAt: '2026-12-19T00:00:00Z' });
    // Second write for the same session replaces its rows and state.
    repo.writeSession('a', [
      { sessionId: 'a', day: '2026-12-02', model: 'm1', input: 1, output: 1, reasoning: 1, cacheRead: 1, cacheWrite: 1 },
    ], { directory: 'E:\\Dev\\Proj', watermarkUpdated: '2026-12-02T00:00:00Z', status: 'truncated', error: null, refreshedAt: '2026-12-19T01:00:00Z' });
    expect(repo.readDailySince(null).map((r) => [r.sessionId, r.day])).toEqual([['a', '2026-12-02']]);
    expect(repo.listStates()).toEqual([
      { sessionId: 'a', directory: 'E:\\Dev\\Proj', watermarkUpdated: '2026-12-02T00:00:00Z', status: 'truncated', error: null, refreshedAt: '2026-12-19T01:00:00Z' },
    ]);
    handle.sqlite.close();
  });

  it('readDailySince filters by first day and sorts deterministically', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'repo2.db'));
    runMigrations(handle.db, migrationsFolder());
    const repo = new UsageRepository(handle.sqlite);
    repo.writeSession('b', [
      { sessionId: 'b', day: '2026-12-05', model: 'm2', input: 2, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      { sessionId: 'b', day: '2026-12-01', model: 'm1', input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    ], { directory: null, watermarkUpdated: '2026-12-05T00:00:00Z', status: 'ok', error: null, refreshedAt: '2026-12-19T00:00:00Z' });
    repo.writeSession('a', [
      { sessionId: 'a', day: '2026-12-03', model: 'm1', input: 3, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    ], { directory: null, watermarkUpdated: '2026-12-03T00:00:00Z', status: 'ok', error: null, refreshedAt: '2026-12-19T00:00:00Z' });
    expect(repo.readDailySince(null).map((r) => [r.day, r.sessionId, r.model])).toEqual([
      ['2026-12-01', 'b', 'm1'],
      ['2026-12-03', 'a', 'm1'],
      ['2026-12-05', 'b', 'm2'],
    ]);
    expect(repo.readDailySince('2026-12-03').map((r) => r.day)).toEqual(['2026-12-03', '2026-12-05']);
    handle.sqlite.close();
  });

  it('recordFetchError upserts state only and keeps usage rows', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'repo3.db'));
    runMigrations(handle.db, migrationsFolder());
    const repo = new UsageRepository(handle.sqlite);
    repo.writeSession('c', [
      { sessionId: 'c', day: '2026-12-01', model: 'm', input: 4, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    ], { directory: 'E:\\Dev\\Proj', watermarkUpdated: '2026-12-01T00:00:00Z', status: 'ok', error: null, refreshedAt: '2026-12-19T00:00:00Z' });
    repo.recordFetchError('c', { directory: 'E:\\Dev\\Proj', watermarkUpdated: '2026-12-01T00:00:00Z', status: 'ok', error: 'upstream 500', refreshedAt: '2026-12-19T01:00:00Z' });
    expect(repo.listStates()).toEqual([
      { sessionId: 'c', directory: 'E:\\Dev\\Proj', watermarkUpdated: '2026-12-01T00:00:00Z', status: 'ok', error: 'upstream 500', refreshedAt: '2026-12-19T01:00:00Z' },
    ]);
    expect(repo.readDailySince(null)).toHaveLength(1);
    handle.sqlite.close();
  });
});

describe('UsageRefreshService', () => {
  it('backfills sessions with no state row: rows per (day, model) summed, user messages skipped, state written', async () => {
    const now = () => new Date('2026-12-19T00:00:00Z');
    const { handle, repo, port, fetched } = setup([sess('s1')], () => ({
      messages: [
        msg('m1', dayMs('2026-12-10'), 'glm', tokens({ input: 100, output: 40, cacheRead: 5, cacheWrite: 7 })),
        msg('m2', dayMs('2026-12-10'), 'glm', tokens({ input: 10 })),
        msg('m3', dayMs('2026-12-10'), 'other', tokens({ input: 1 })),
        msg('m4', dayMs('2026-12-11'), 'glm', tokens({ input: 3 })),
        msg('user1', dayMs('2026-12-11'), null, null), // user message: skipped
      ],
      truncated: false,
    }));
    const service = new UsageRefreshService({ port, repo, now });
    await service.tick();

    expect(fetched).toEqual(['s1']);
    const rows = repo.readDailySince(null);
    expect(rows).toEqual([
      { sessionId: 's1', day: '2026-12-10', model: 'glm', input: 110, output: 40, reasoning: 0, cacheRead: 5, cacheWrite: 7 },
      { sessionId: 's1', day: '2026-12-10', model: 'other', input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      { sessionId: 's1', day: '2026-12-11', model: 'glm', input: 3, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    ]);
    expect(repo.listStates()).toEqual([
      { sessionId: 's1', directory: 'E:\\Dev\\Proj', watermarkUpdated: '2026-12-18T10:00:00Z', status: 'ok', error: null, refreshedAt: '2026-12-19T00:00:00.000Z' },
    ]);
    handle.sqlite.close();
  });

  it('backfills a 40-day history session in one tick', async () => {
    const { handle, repo, port } = setup([sess('long')], () => ({
      messages: Array.from({ length: 40 }, (_, i) => {
        const day = new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10);
        return msg(`m${i}`, dayMs(day), 'glm', tokens({ input: i + 1 }));
      }),
      truncated: false,
    }));
    const service = new UsageRefreshService({ port, repo, now: () => new Date('2026-12-19T00:00:00Z') });
    await service.tick();
    const rows = repo.readDailySince(null);
    expect(rows).toHaveLength(40);
    expect(rows[0]).toEqual({ sessionId: 'long', day: '2026-11-01', model: 'glm', input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 });
    expect(rows[39]?.day).toBe('2026-12-10');
    expect(rows[39]?.input).toBe(40);
    handle.sqlite.close();
  });

  it('never clears another session: second tick with unchanged updatedAt fetches nothing', async () => {
    const sessions = [sess('a'), sess('b')];
    const { handle, repo, port, fetched, listCalls } = setup(sessions, (id) => ({
      messages: [msg(`${id}-1`, dayMs('2026-12-10'), 'glm', tokens({ input: 5 }))],
      truncated: false,
    }));
    const service = new UsageRefreshService({ port, repo, now: () => new Date('2026-12-19T00:00:00Z') });
    await service.tick();
    expect(repo.readDailySince(null)).toHaveLength(2);
    const aRowsBefore = repo.readDailySince(null).filter((r) => r.sessionId === 'a');
    await service.tick();
    // Watermarks unchanged: the live list is read, but no session is re-fetched.
    expect(listCalls).toHaveLength(2);
    expect(fetched).toEqual(['a', 'b']);
    expect(repo.readDailySince(null).filter((r) => r.sessionId === 'a')).toEqual(aRowsBefore);
    handle.sqlite.close();
  });

  it('a changed session is the only one fetched; rows replaced and watermark updated', async () => {
    const nowMs = { v: Date.parse('2026-12-19T00:00:00Z') };
    const now = () => new Date(nowMs.v);
    const sessions = [sess('keep', '2026-12-01T00:00:00Z'), sess('move', '2026-12-01T00:00:00Z')];
    const { handle, repo, port, fetched } = setup(sessions, (id) => ({
      messages: [msg(`${id}-1`, dayMs('2026-12-01'), 'glm', tokens({ input: 5 }))],
      truncated: false,
    }));
    const service = new UsageRefreshService({ port, repo, now });
    await service.tick();
    expect(fetched).toEqual(['keep', 'move']);

    // Only 'move' advances its updatedAt; its new fetch returns different content.
    sessions[1] = sess('move', '2026-12-18T00:00:00Z');
    nowMs.v = Date.parse('2026-12-19T02:00:00Z');
    (port as unknown as { listSessionMessages: (id: string) => Promise<{ messages: OpenCodeMessageUsage[]; truncated: boolean }> }).listSessionMessages =
      async (id) => {
        fetched.push(id);
        return { messages: [msg(`${id}-new`, dayMs('2026-12-18'), 'glm', tokens({ input: 9 }))], truncated: false };
      };
    await service.tick();
    expect(fetched).toEqual(['keep', 'move', 'move']);
    const moveRows = repo.readDailySince(null).filter((r) => r.sessionId === 'move');
    expect(moveRows).toEqual([
      { sessionId: 'move', day: '2026-12-18', model: 'glm', input: 9, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    ]);
    expect(repo.listStates().find((s) => s.sessionId === 'move')?.watermarkUpdated).toBe('2026-12-18T00:00:00Z');
    handle.sqlite.close();
  });

  it('processes at most batch candidates per tick, oldest refreshedAt first', async () => {
    const sessions = Array.from({ length: 15 }, (_, i) => sess(`s${String(i).padStart(2, '0')}`));
    const { handle, repo, port, fetched } = setup(sessions, (id) => ({
      messages: [msg(`${id}-1`, dayMs('2026-12-10'), 'glm', tokens({ input: 1 }))],
      truncated: false,
    }));
    const service = new UsageRefreshService({ port, repo, now: () => new Date('2026-12-19T00:00:00Z'), batch: 10 });
    await service.tick();
    expect(fetched).toHaveLength(10);
    expect(repo.listStates()).toHaveLength(10);
    await service.tick();
    expect(fetched).toHaveLength(15);
    expect(repo.listStates()).toHaveLength(15);
    handle.sqlite.close();
  });

  it('orders candidates with existing state rows by oldest refreshedAt first', async () => {
    const sessions = [sess('late', '2026-12-18T00:00:00Z'), sess('early', '2026-12-18T00:00:00Z')];
    const { handle, repo, port, fetched } = setup(sessions, (id) => ({
      messages: [msg(`${id}-1`, dayMs('2026-12-10'), 'glm', tokens({ input: 1 }))],
      truncated: false,
    }));
    const service = new UsageRefreshService({ port, repo, now: () => new Date('2026-12-19T00:00:00Z'), batch: 1 });
    // Seed prior state so both are candidates (watermark differs) with known refreshedAt.
    repo.writeSession('late', [], { directory: null, watermarkUpdated: '2026-12-17T00:00:00Z', status: 'ok', error: null, refreshedAt: '2026-12-19T10:00:00Z' });
    repo.writeSession('early', [], { directory: null, watermarkUpdated: '2026-12-17T00:00:00Z', status: 'ok', error: null, refreshedAt: '2026-12-19T01:00:00Z' });
    await service.tick();
    expect(fetched).toEqual(['early']);
    handle.sqlite.close();
  });

  it('fetch error: error recorded, watermark unchanged, rows kept, retried next tick', async () => {
    const nowMs = { v: Date.parse('2026-12-19T00:00:00Z') };
    const now = () => new Date(nowMs.v);
    const sessions = [sess('flaky')];
    const { handle, repo, port, fetched } = setup(sessions, (id) => {
      if (fetched.length === 1) throw new Error('upstream 500');
      return { messages: [msg(`${id}-1`, dayMs('2026-12-10'), 'glm', tokens({ input: 2 }))], truncated: false };
    });
    const service = new UsageRefreshService({ port, repo, now });
    await service.tick();
    const state = repo.listStates()[0];
    expect(state).toEqual({ sessionId: 'flaky', directory: 'E:\\Dev\\Proj', watermarkUpdated: null, status: 'ok', error: 'upstream 500', refreshedAt: '2026-12-19T00:00:00.000Z' });
    expect(repo.readDailySince(null)).toEqual([]);

    // Retry on the next tick: watermark unchanged, so it is still a candidate.
    nowMs.v = Date.parse('2026-12-19T01:00:00Z');
    await service.tick();
    expect(fetched).toHaveLength(2);
    expect(repo.readDailySince(null)).toEqual([
      { sessionId: 'flaky', day: '2026-12-10', model: 'glm', input: 2, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    ]);
    const okState = repo.listStates()[0];
    expect(okState.error).toBeNull();
    expect(okState.watermarkUpdated).toBe('2026-12-18T10:00:00Z');
    handle.sqlite.close();
  });

  it('truncated message paging: status truncated, watermark advanced, no retry while updatedAt unchanged', async () => {
    const { handle, repo, port, fetched } = setup([sess('big')], () => ({
      messages: [msg('m1', dayMs('2026-12-10'), 'glm', tokens({ input: 1 }))],
      truncated: true,
    }));
    const service = new UsageRefreshService({ port, repo, now: () => new Date('2026-12-19T00:00:00Z') });
    await service.tick();
    expect(repo.listStates()).toEqual([
      { sessionId: 'big', directory: 'E:\\Dev\\Proj', watermarkUpdated: '2026-12-18T10:00:00Z', status: 'truncated', error: null, refreshedAt: '2026-12-19T00:00:00.000Z' },
    ]);
    await service.tick();
    expect(fetched).toEqual(['big']);
    handle.sqlite.close();
  });

  it('tick() is coalesced: a concurrent call returns without a second run', async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let listCount = 0;
    const { handle, repo } = setup([sess('slow')], () => ({ messages: [], truncated: false }));
    const service = new UsageRefreshService({
      port: {
        listAllSessions: async () => {
          listCount += 1;
          await gate;
          return { sessions: [sess('slow')], truncated: false, limit: 5000 };
        },
        listSessionMessages: async () => ({ messages: [], truncated: false }),
      },
      repo,
      now: () => new Date('2026-12-19T00:00:00Z'),
    });
    const first = service.tick();
    const second = service.tick();
    release?.();
    await Promise.all([first, second]);
    expect(listCount).toBe(1);
    handle.sqlite.close();
  });

  it('requestTick is rate-limited to one trigger per interval', async () => {
    const nowMs = { v: Date.parse('2026-12-19T00:00:00Z') };
    const now = () => new Date(nowMs.v);
    const sessions = [sess('r1')];
    const { handle, repo } = setup(sessions, (id) => ({
      messages: [msg(`${id}-1`, dayMs('2026-12-10'), 'glm', tokens({ input: 1 }))],
      truncated: false,
    }));
    let listCount = 0;
    const port: FakePort = {
      listAllSessions: async () => {
        listCount += 1;
        return { sessions, truncated: false, limit: 5000 };
      },
      listSessionMessages: async (id) => ({ messages: [msg(`${id}-1`, dayMs('2026-12-10'), 'glm', tokens({ input: 1 }))], truncated: false }),
    };
    const service = new UsageRefreshService({ port, repo, now, requestMinIntervalMs: 60_000 });
    service.requestTick();
    service.requestTick(); // within the interval: skipped
    // Let the fire-and-forget run drain.
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(listCount).toBe(1);
    expect(repo.listStates()).toHaveLength(1);
    handle.sqlite.close();
  });

  it('no port fetch ever runs inside a transaction', async () => {
    const { handle, repo, port, transactionFlags } = setup([sess('t1'), sess('t2')], (id) => ({
      messages: [msg(`${id}-1`, dayMs('2026-12-10'), 'glm', tokens({ input: 1 }))],
      truncated: false,
    }));
    const service = new UsageRefreshService({ port, repo, now: () => new Date('2026-12-19T00:00:00Z') });
    await service.tick();
    expect(transactionFlags).toHaveLength(2);
    expect(transactionFlags.every((flag) => flag === false)).toBe(true);
    handle.sqlite.close();
  });

  it('start schedules ticks (interval plus startup tick); stop clears them', async () => {
    const sessions = [sess('c1')];
    const { handle, repo, port, fetched } = setup(sessions, () => ({ messages: [], truncated: false }));
    const service = new UsageRefreshService({ port, repo, now: () => new Date('2026-12-19T00:00:00Z'), tickMs: 50 });
    service.start();
    await new Promise((resolve) => setTimeout(resolve, 150));
    service.stop();
    expect(fetched.length).toBeGreaterThanOrEqual(1);
    const afterStop = fetched.length;
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(fetched.length).toBe(afterStop); // no further ticks after stop()
    handle.sqlite.close();
  });
});
