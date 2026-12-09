// Health and readiness routes.
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { healthRoutes } from '../src/api/routes/health.js';
import { buildApp } from '../src/app.js';
import { makeConfig, tempDir } from './helpers.js';

describe('GET /api/health', () => {
  it('responds 200 { status: ok }', async () => {
    const app = buildApp(makeConfig(tempDir()));
    await app.ready();
    try {
      const res = await app.inject({ method: 'GET', url: '/api/health' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ status: 'ok' });
    } finally {
      await app.close();
    }
  });

  it('stays 200 when the database ping fails (liveness is not readiness)', async () => {
    const app = Fastify();
    healthRoutes(app, {
      ping: () => {
        throw new Error('disk I/O error');
      },
    });
    try {
      const res = await app.inject({ method: 'GET', url: '/api/health' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ status: 'ok' });
    } finally {
      await app.close();
    }
  });
});

describe('GET /api/ready', () => {
  it('responds 200 when the database answers', async () => {
    const app = Fastify();
    healthRoutes(app, { ping: () => undefined });
    try {
      const res = await app.inject({ method: 'GET', url: '/api/ready' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ status: 'ok' });
    } finally {
      await app.close();
    }
  });

  it('responds 503 with a named check when the database fails', async () => {
    const app = Fastify();
    healthRoutes(app, {
      ping: () => {
        throw new Error('SQLITE_IOERR_READ: disk I/O error');
      },
    });
    try {
      const res = await app.inject({ method: 'GET', url: '/api/ready' });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ status: 'error', check: 'database' });
    } finally {
      await app.close();
    }
  });

  it('responds 200 against a real built app', async () => {
    const app = buildApp(makeConfig(tempDir()));
    await app.ready();
    try {
      const res = await app.inject({ method: 'GET', url: '/api/ready' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ status: 'ok' });
    } finally {
      await app.close();
    }
  });
});
