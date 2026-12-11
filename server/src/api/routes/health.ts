// Liveness and readiness probes. Both are unauthenticated on purpose: a probe
// must be reachable when everything else is not.
//
// /api/health answers without touching the database. It says the process is
// alive, nothing more. The 2026-12-09 outage had a live process with a dead
// database handle: health was green while every request failed.
//
// /api/ready answers only if the database can be read. It is the signal a
// supervisor watches. A failing read answers 503, never 200.
import type { FastifyInstance } from 'fastify';

export interface HealthRoutesOptions {
  /** Runs a trivial database read. Throws when the handle is unusable. */
  readonly ping: () => void;
}

export function healthRoutes(app: FastifyInstance, opts: HealthRoutesOptions): void {
  app.get('/api/health', async () => ({ status: 'ok' }));

  app.get('/api/ready', async (_request, reply) => {
    try {
      // Synchronous on purpose: better-sqlite3 is synchronous, and the probe
      // either returns or throws. A wedged native call blocks this route;
      // the supervisor's request abort (PROBE_TIMEOUT_MS, 5 s) still catches
      // that, a human watching the endpoint does not. No timer is invented here.
      opts.ping();
      return { status: 'ok' };
    } catch {
      return reply.status(503).send({ status: 'error', check: 'database' });
    }
  });
}
