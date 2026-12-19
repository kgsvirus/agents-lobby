// Application composition root. Builds the Fastify instance with db,
// migrations, event bus, error handling, the OpenCode integration (Phase 3)
// and the chat module (Phase 4). Returns the instance UN-booted so tests can
// register additional routes before ready() and inject fake ports.
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdirSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { AppConfig } from './infrastructure/config/index.js';
import { migrationsFolder, openDatabase, runMigrations } from './infrastructure/database/client.js';
import { EventBus } from './infrastructure/events/bus.js';
import { JsonRegistryReader, registryFallbackServerUrl } from './infrastructure/registry/reader.js';
import { MembershipResolver } from './infrastructure/registry/membership.js';
import { assertDatabaseReadable } from './infrastructure/database/probe.js';
import { wireMessageSchema, type WireMessage } from './shared/schemas/wire.js';
import { registerErrorHandler } from './api/plugins/error-handler.js';
import { healthRoutes } from './api/routes/health.js';
import { eventsRoutes } from './api/routes/events.js';
import { boardRoutes } from './api/routes/board.js';
import { uiRoutes, defaultUiRoot } from './api/routes/ui.js';
import { createOpenCodeIntegration, type OpenCodeIntegration } from './integrations/opencode/index.js';
// The session resolver comes through the adapter's ENTRY SURFACE (the
// documented split point, exported consciously from index.ts - the resolver
// maps session handles to domain names with a per-event-line registry
// re-read). It is pure; no transport crosses here.
import { createSessionResolver } from './integrations/opencode/index.js';
import { ChatMessageRepository } from './modules/chat/infrastructure/message-repository.js';
import { readPeerAllowlist } from './modules/chat/infrastructure/peer-allowlist.js';
import { SessionStore } from './api/middleware/session.js';
import { ChatService } from './modules/chat/application/chat-service.js';
import { createTypingTracker, type TypingTracker } from './modules/chat/application/typing-tracker.js';
import { chatRoutes } from './modules/chat/presentation/routes.js';
import { AgentMirrorRepository } from './modules/agents/infrastructure/agent-mirror-repository.js';
import { AgentsService } from './modules/agents/application/agents-service.js';
import { agentsRoutes } from './modules/agents/presentation/routes.js';
import { ProjectRegistryRepository } from './modules/projects/infrastructure/project-registry-repository.js';
import { ProjectsService } from './modules/projects/application/projects-service.js';
import { projectsRoutes } from './modules/projects/presentation/routes.js';
import { readLocalProjects } from './modules/projects/infrastructure/local-projects-reader.js';
import { TaskRepository } from './modules/tasks/infrastructure/task-repository.js';
import { TaskService } from './modules/tasks/application/task-service.js';
import { tasksRoutes } from './modules/tasks/presentation/routes.js';
import { seedTaskDefaults } from './modules/tasks/infrastructure/seed.js';
import { BacklogRepository } from './modules/planning/infrastructure/backlog-repository.js';
import { SprintRepository } from './modules/planning/infrastructure/sprint-repository.js';
import { PlanningService } from './modules/planning/application/planning-service.js';
import { SprintService } from './modules/planning/application/sprint-service.js';
import { ReviewService } from './modules/planning/application/review-service.js';
import { ReviewRepository } from './modules/planning/infrastructure/review-repository.js';
import { planningRoutes } from './modules/planning/presentation/routes.js';
import { sprintRoutes } from './modules/planning/presentation/sprint-routes.js';
import { reviewRoutes } from './modules/planning/presentation/review-routes.js';
import { ApprovalRepository } from './modules/approvals/infrastructure/approval-repository.js';
import { ApprovalService } from './modules/approvals/application/approval-service.js';
import { approvalRoutes } from './modules/approvals/presentation/routes.js';
import { VerdictRepository } from './modules/verdicts/infrastructure/verdict-repository.js';
import { VerdictService } from './modules/verdicts/application/verdict-service.js';
import { verdictRoutes } from './modules/verdicts/presentation/routes.js';
import { ReportingRepository } from './modules/reporting/infrastructure/reporting-repository.js';
import { ReportingService } from './modules/reporting/application/reporting-service.js';
import { reportingRoutes } from './modules/reporting/presentation/routes.js';
import { createCoordinationModule, type CoordinationModule } from './modules/coordination/coordination-module.js';
import { CoordinationDeliveryService } from './modules/coordination/application/delivery-service.js';
import { CoordinationCorrelationService } from './modules/coordination/application/correlation-service.js';
import { OpenCodeSessionRowReader } from './modules/coordination/infrastructure/opencode-session-rows.js';
import { coordinationRoutes } from './api/routes/coordination.js';
import { AcmRepository } from './modules/coordination/acm/acm-repository.js';
import { AcmService } from './modules/coordination/acm/acm-service.js';
import { acmRoutes } from './modules/coordination/acm/routes.js';
import type { OpenCodeUsagePort } from './integrations/opencode/index.js';
import { MetricsService } from './modules/metrics/application/metrics-service.js';
import { UsageRepository } from './modules/metrics/infrastructure/usage-repository.js';
import { MetricsEventsRepository } from './modules/metrics/infrastructure/events-repository.js';
import { UsageRefreshService } from './modules/metrics/application/usage-refresh-service.js';
import { metricsRoutes } from './modules/metrics/presentation/routes.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** The single-process event bus (single shared events sequence). */
    bus: EventBus;
    /** The assembled chat application service (wired by this composition root). */
    chat: ChatService;
    /** The assembled agents application service (wired by this composition root). */
    agents: AgentsService;
    /** The chat's ephemeral per-agent activity tracker (presence composes it). */
    typing: TypingTracker;
    /** P0.1/P0.2 coordination repositories and persistence composition. */
    coordination: CoordinationModule;
  }
}

/** Pino redaction for every lobby process. Exported so a test can assert the
 *  real list instead of a copy: `server.ts` is an entry module and cannot be
 *  imported by a test. */
export const LOG_REDACTION = ['req.headers.authorization', 'req.headers.cookie'];

export interface BuildAppOptions {
  /** Request logging (Fastify/pino). Default false; server.ts enables it. */
  readonly logger?: boolean;
  /** Injected OpenCode integration. Default: the real Phase 3 adapter
   *  (with server-URL discovery - production path). Tests MUST inject fakes:
   *  no test may contact a live OpenCode server. */
  readonly opencode?: OpenCodeIntegration;
  /** Test-only SSE heartbeat override (EventsRouteOptions.heartbeatMs).
   *  Undefined = the production 25 s interval. */
  readonly eventsHeartbeatMs?: number;
  /** Pino redaction paths (default none). server.ts passes
   *  `req.headers.authorization` so bearer tokens never reach the log. */
  readonly loggerRedact?: string[];
  /** Test-only usage port override for the metrics module (spec 6.6).
   *  Undefined = the integration's own usage port (absent in a test double,
   *  which makes session reads fail with 503). */
  readonly usage?: OpenCodeUsagePort;
}

export function buildApp(config: AppConfig, options: BuildAppOptions = {}): FastifyInstance {
  mkdirSync(dirname(config.dbPath), { recursive: true });
  const { sqlite, db } = openDatabase(config.dbPath);
  runMigrations(db, migrationsFolder());
  seedTaskDefaults(sqlite);
  // The lobby repo is a project on the board from the first run. Seeding only an
  // empty table keeps a human's removal permanent while other rows exist;
  // insertIgnore closes the count-then-insert race between two processes.
  const projectRegistry = new ProjectRegistryRepository(sqlite);
  if (projectRegistry.count() === 0) {
    projectRegistry.insertIgnore({
      name: basename(config.lobbyRoot),
      path: config.lobbyRoot,
      createdBy: 'human',
      createdAt: new Date().toISOString(),
    });
  }
  const bus = new EventBus(sqlite);
  // Ephemeral per-agent activity for the chat's typing line: no table, no
  // replay, swept so a lost end event cannot leave a permanent indicator.
  const typing = createTypingTracker();
  const typingSweep = setInterval(() => typing.sweep(), 30_000);
  if (typeof typingSweep.unref === 'function') typingSweep.unref();

  // Phase 4 chat module wiring: store repository (same sqlite handle as the
  // bus - ingest transaction joins), per-request registry reader, injected
  // (or real) OpenCode ports.
  const registry = new JsonRegistryReader(config.registryPath);
  const store = new ChatMessageRepository(sqlite);
  // Phase 5 agents module wiring: the SAME per-request registry reader (chat's
  // contract unchanged) plus the read-only agents/projects mirror store.
  const agentMirror = new AgentMirrorRepository(db);

  // Startup registry read ONCE (the bridge reads agents.json once for startup
  // config, bridge.mjs:14-38): readSync parses it - the snapshot then seeds
  // the agents/projects mirror below. An absent file is the graceful
  // empty-registry default; an unreadable/malformed one leaves the mirrors empty here (per-request reads
  // fail loud instead - the bridge exits, the documented new-stack behavior
  // fails that request).
  let startupSnapshot: ReturnType<typeof registry.readSync> | null = null;
  try {
    startupSnapshot = registry.readSync();
  } catch (err) {
    // Fail-soft startup is deliberate (fail loud per request instead - the
    // bridge exits, bridge.mjs:14-19), but the operator must SEE why: an
    // unreadable/malformed agents.json is logged with its cause here. A
    // MISSING file never reaches this catch (readSync treats ENOENT as the
    // documented graceful fresh-clone empty registry, silently).
    console.error(`[registry] agents.json startup read failed (${config.registryPath}):`, err);
  }
  //
  // Effective server URL precedence (documented, decision 4 contract):
  //   1. discovery inside the adapter (`opencode service status`) - bridge.mjs:22-34
  //   2. LOBBY_OPENCODE_SERVER_URL (explicit operator override)
  //   3. agents.json serverUrl (the bridge's startup fallback, bridge.mjs:31)
  // The registry value is read ONCE here at startup (the bridge also reads
  // agents.json once for startup config, bridge.mjs:14-38); per-request
  // registry re-reads are unaffected. An absent/malformed registry file at
  // startup contributes no fallback (graceful fresh-clone default).
  const registryFallback = registryFallbackServerUrl(
    startupSnapshot === null ? null : { serverUrl: startupSnapshot.serverUrl },
  );
  const opencode =
    options.opencode ??
    createOpenCodeIntegration({
      fallbackServerUrl: config.opencodeServerUrl ?? registryFallback,
      timeoutMs: config.opencodeTimeoutMs,
    });
  const agentsService = new AgentsService({
    registry,
    mirror: agentMirror,
    ...(opencode.sessions === undefined ? {} : { sessions: opencode.sessions }),
  });
  agentsService.syncStartup(startupSnapshot);
  const coordination = createCoordinationModule(sqlite);
  const correlation = new CoordinationCorrelationService(
    coordination.deliveries,
    store,
    registry,
    new OpenCodeSessionRowReader(config.opencodeDbPath),
    bus,
  );
  const chat = new ChatService({
    store,
    registry,
    ports: { prompts: opencode.prompts, bus },
    delivery: new CoordinationDeliveryService(coordination.deliveries, opencode.prompts, bus),
    readAllowlist: () => readPeerAllowlist(config.peerAllowlistPath),
  });
  // Stranded-answer sweep: a lost turn-end event (or text arriving after it)
  // would otherwise keep an answer out of the chat until the next prompt. Only
  // parts older than 5 minutes on an idle session are archived.
  const replySweep = setInterval(() => void chat.sweepReplies(5 * 60_000), 60_000);
  if (typeof replySweep.unref === 'function') replySweep.unref();
  // One store per process: browser sessions are server state and must not be
  // re-created per request.
  const sessions = new SessionStore();
  // Fail-closed is correct but silent: an operator who created principals
  // expects the policy file to exist, and a missing one denies every send.
  if (config.peerAuth !== undefined && !existsSync(config.peerAllowlistPath)) {
    console.warn(
      `[chat] peer policy file not found at ${config.peerAllowlistPath} (relative to the run directory): every authenticated send will be refused`,
    );
  }

  const app = Fastify({
    logger: options.logger ?? false,
    ...(options.loggerRedact ? { redact: options.loggerRedact } : {}),
    bodyLimit: config.bodyLimit,
    // SSE connections are hijacked and never "finish"; without this the
    // process hangs in app.close() waiting on them.
    forceCloseConnections: true,
  });

  registerErrorHandler(app);
  app.decorate('bus', bus);
  app.decorate('chat', chat);
  app.decorate('coordination', coordination);
  app.decorate('agents', agentsService);
  app.decorate('typing', typing);
  app.register(healthRoutes, {
    ping: () => {
      assertDatabaseReadable(sqlite);
    },
  });
  app.register(chatRoutes, {
    service: chat,
    authToken: config.authToken,
    principals: config.peerAuth,
    sessions,
    host: config.host,
  });
  app.register(agentsRoutes, { service: agentsService });
  // One task store per process: the tasks service and the projects routes'
  // capability matrix read the same repository. The backlog store joins it for
  // the project-removal planning guard.
  const taskStore = new TaskRepository(sqlite);
  const backlog = new BacklogRepository(sqlite);
  const sprints = new SprintRepository(sqlite);
  const approvalStore = new ApprovalRepository(sqlite);
  const verdictStore = new VerdictRepository(sqlite);
  const reviewStore = new ReviewRepository(sqlite);
  const isBossPrincipal = (name: string): boolean => {
    try {
      return registry.readSync().boss?.name === name;
    } catch {
      return false;
    }
  };
  const isKnownPrincipal = (name: string): boolean => {
    if (name === 'human') return true;
    try {
      const snapshot = registry.readSync();
      return snapshot.boss?.name === name || snapshot.agents.some((agent) => agent.name === name);
    } catch {
      return false;
    }
  };
  // Membership is resolved per request from the registry (like the role), so a
  // projects[] edit applies on the next request. The startup scan logs one
  // warning per bad association instead of one per request.
  const membership = new MembershipResolver(registry, () => projectRegistry.names());
  const agentAccess = (name: string) => membership.resolve(name);
  // Startup scan is best-effort: a malformed registry already boots with an
  // empty mirror (the per-request read fails loud); it must not abort startup.
  try {
    membership.warnUnregistered();
  } catch (err) {
    console.error('[registry] membership startup scan failed:', err);
  }
  // Decision-2 compatibility: machine-local projects listing consumed by the
  // dashboard's Projects module (Task-1 ledger ruling).
  app.register(projectsRoutes, {
    service: new ProjectsService({
      rootDir: config.projectsDir,
      lobbyRoot: config.lobbyRoot,
      reader: readLocalProjects,
      registry: projectRegistry,
      taskCount: (project) => taskStore.countByProject(project),
      planningCount: (project) => backlog.countByProject(project),
      sprintCount: (project) => sprints.countByProject(project),
    }),
    principals: config.peerAuth,
    sessions,
    authToken: config.authToken,
    agentAccess,
    matrix: () => taskStore.roles(),
  });
  // Tasks ride the same sqlite handle as the bus, so a task row, its event rows
  // and its bus event commit or roll back together. Roles come from the
  // registry, re-read per request like the rest of the app.
  const planning = new PlanningService({
    store: backlog,
    listProjects: async () => projectRegistry.all(),
    // 0014 links tasks to backlog items; the completion gate reads the real
    // linked tasks inside the done() write transaction.
    linkedTasksOf: (itemId) => taskStore.linkedTasksOf(itemId),
    // Sprint memberships are real rows in 0013: an open membership blocks the
    // backlog drop/reopen lifecycle.
    membershipsOf: (itemId) => backlog.membershipsOf(itemId),
  });
  app.register(planningRoutes, {
    service: planning,
    principals: config.peerAuth,
    sessions,
    authToken: config.authToken,
    agentAccess,
  });
  const sprintService = new SprintService({
    store: sprints,
    backlog,
    listProjects: async () => projectRegistry.all(),
  });
  app.register(sprintRoutes, {
    service: sprintService,
    principals: config.peerAuth,
    sessions,
    authToken: config.authToken,
    agentAccess,
  });
  const reviewService = new ReviewService({
    store: reviewStore,
    sprints,
    backlog,
    isKnownPrincipal,
    bus,
  });
  app.register(reviewRoutes, {
    service: reviewService,
    principals: config.peerAuth,
    sessions,
    authToken: config.authToken,
    agentAccess,
  });
  const approvalService = new ApprovalService({
    store: approvalStore,
    isBoss: isBossPrincipal,
    verdicts: verdictStore,
  });
  app.register(approvalRoutes, {
    service: approvalService,
    principals: config.peerAuth,
    sessions,
    authToken: config.authToken,
    agentAccess,
  });
  const reportingService = new ReportingService({
    store: new ReportingRepository(sqlite),
    listProjects: async () => projectRegistry.all(),
  });
  app.register(reportingRoutes, {
    service: reportingService,
    principals: config.peerAuth,
    sessions,
    authToken: config.authToken,
    agentAccess,
  });
  // Registry lookup for the task routes and the acceptance wake: the agent
  // holding `role` in `project` (first match, registry order).
  const agentByRoleFn = (project: string, role: string): string | null =>
    registry
      .readSync()
      .agents.find(
        (agent) =>
          (agent.project === project || agent.projects?.includes(project)) &&
          agent.role === role,
      )?.name ?? null;
  // Acceptance wake (human-approved 2026-12-19): a Done move must not leave
  // the scrum-master idle - coordination is pull-based, so the acceptance
  // delivers one short Boss prompt to the project's scrum-master (coordinator
  // fallback, as acm reportingRecipient does). Never self-prompt the mover;
  // a failed delivery is logged and never fails the move.
  const notifyAcceptance = (input: {
    caller: { name: string };
    task: { id: number; title: string; project: string };
    approvalId: number | null;
  }): void => {
    const recipient =
      agentByRoleFn(input.task.project, 'scrum-master') ??
      agentByRoleFn(input.task.project, 'coordinator');
    if (recipient === null || recipient === input.caller.name) return;
    const text = `Task ${input.task.id} "${input.task.title}" accepted and moved Done (approval ${input.approvalId}). Clear the linked backlog item and continue with the next unblocked item.`;
    void chat
      .sendMessage({ to: [recipient], message: text, from: 'boss', authenticated: false })
      .catch((err) => console.error('[tasks] acceptance wake delivery failed:', err));
  };
  const tasks = new TaskService({
    store: taskStore,
    bus,
    approvals: approvalStore,
    listProjects: async () => projectRegistry.all(),
    listAgentRoles: () => [
      ...new Set(
        registry
          .readSync()
          .agents.map((agent) => agent.role)
          .filter((role): role is string => Boolean(role)),
      ),
    ],
    agentByRole: agentByRoleFn,
    hasPassVerdict: (taskId, revision, implementationRefNorm) =>
      verdictStore.hasPassVerdict(taskId, revision, implementationRefNorm),
    agentRole: (name) => {
      try {
        return registry.readSync().agents.find((agent) => agent.name === name)?.role ?? null;
      } catch {
        return null;
      }
    },
    agentFiles: async (project, names) => {
      if (opencode.sessions === undefined) return new Map();
      try {
        const window = await opencode.sessions.listSessions();
        const wanted = new Map(
          registry
            .readSync()
            .agents.filter(
              (agent) =>
                names.includes(agent.name) &&
                (agent.project === project || (agent.projects ?? []).includes(project)),
            )
            .map((agent) => [agent.session, agent.name]),
        );
        const out = new Map<string, string>();
        for (const session of window.sessions) {
          if (session.agent === null) continue;
          const name = wanted.get(session.id);
          if (name !== undefined) out.set(name, session.agent);
        }
        return out;
      } catch {
        return new Map();
      }
    },
    notifyAcceptance,
  });
  app.register(tasksRoutes, {
    service: tasks,
    principals: config.peerAuth,
    sessions,
    authToken: config.authToken,
    agentAccess,
  });
  const verdictService = new VerdictService({
    store: verdictStore,
    tasks: taskStore,
    taskService: tasks,
    approvals: approvalStore,
    bus,
  });
  app.register(verdictRoutes, {
    service: verdictService,
    principals: config.peerAuth,
    sessions,
    authToken: config.authToken,
    agentAccess,
  });

  // Metrics module (spec 6.5/6.6): the usage port comes from the injected or
  // real integration; absent -> reads fail 503 and no refresh worker runs.
  const metricsUsage = options.usage ?? opencode.usage;
  const usageRepo = new UsageRepository(sqlite);
  const metricsService = new MetricsService({
    usage: metricsUsage ?? null,
    resolveAgent: (sessionId) => createSessionResolver(() => registry.loadSync())(sessionId)?.name ?? null,
    roles: () => taskStore.roles(),
    listProjects: async () => projectRegistry.all(),
    deliveryHealth: (projectList) => reportingService.metricsFor(projectList),
    usageRepo,
    events: new MetricsEventsRepository(sqlite),
  });
  app.register(metricsRoutes, {
    service: metricsService,
    principals: config.peerAuth,
    sessions,
    authToken: config.authToken,
    agentAccess,
  });
  const usageRefresh =
    metricsUsage === undefined
      ? null
      : new UsageRefreshService({ port: metricsUsage, repo: usageRepo });
  usageRefresh?.start();

  // ACM (Agent Coordination Management): presence, delivery, handoff, blockers
  // and the portfolio/history read surfaces. Same task store and caller hook as
  // the task routes; the OpenCode prompt/session ports stay adapter-neutral.
  const acm = new AcmService({
    store: new AcmRepository(sqlite),
    tasks: taskStore,
    bus,
    registry: () => registry.readSync(),
    prompts: opencode.prompts,
    ...(opencode.sessions === undefined ? {} : { sessions: opencode.sessions }),
    typing,
    listProjects: async () => projectRegistry.all(),
  });
  app.register(acmRoutes, {
    service: acm,
    principals: config.peerAuth,
    sessions,
    authToken: config.authToken,
    agentAccess,
  });

  // Wire-alias lookup mirroring store.mjs:17. shortcut: Phase 4's chat
  // repository owns message persistence and replaces this inline accessor.
  const messageById = sqlite.prepare(
    'SELECT id, ts AS time, sender AS "from", receiver AS "to", body AS text FROM messages WHERE id = ?',
  );
  const messageFor = (id: number): WireMessage | null => {
    const row: unknown = messageById.get(id);
    return row === undefined ? null : wireMessageSchema.parse(row);
  };
  // P0.4 D10: human cancellation and the bounded read. Same three auth modes as
  // the task routes; `messageFor` feeds the read's `needsAttention`.
  app.register(coordinationRoutes, {
    deliveries: coordination.deliveries,
    bus,
    principals: config.peerAuth,
    sessions,
    authToken: config.authToken,
    agentAccess,
    messageFor: (id) => {
      const message = messageFor(id);
      return message === null ? null : { from: message.from, text: message.text };
    },
  });

  app.register(eventsRoutes, {
    messageFor,
    heartbeatMs: options.eventsHeartbeatMs,
    typing,
  });

  // /ui static serving (decision 2): the web/ Next.js export, bridge cache
  // semantics. Missing export dir -> per-file 404s (bridge's failed readFile).
  app.register(uiRoutes, { rootDir: config.uiDir ?? defaultUiRoot() });
  // The task board contract, served so an agent in another worktree can fetch it.
  app.register(boardRoutes, { rootDir: config.lobbyRoot });

  // The Phase 3 event-stream sink: normalized events flow into the chat
  // application (boss-only capture, echo suppression, per-turn reply archive).
  // The promise is RETURNED, not voided: an ingest failure (db write /
  // event-persistence error) rejects into the adapter's handler-error path
  // (pumpSseStream catch -> logged, stream keeps running) instead of becoming
  // an unhandled rejection. Session resolution re-reads the registry per
  // event line (bridge-faithful).
  const unsubscribeEvents = opencode.events.subscribe(
    async (event) => {
      if (event.kind === 'inbox') {
        try {
          correlation.correlateInbox(event);
        } catch (err) {
          console.error('[coordination] inbox correlation failed', err);
        }
      }
      if (event.kind === 'activity') {        typing.note(event.name, event.phase);
        if (event.turn === 'end' || event.phase === 'done') {
          try {
            await chat.flushTurn(
              event.sessionId,
              event.outcome === 'succeeded' || event.outcome === undefined ? 'succeeded' : 'interrupted',
            );
          } finally {
            // The marker must clear even when the save failed (the parts are
            // restored and will be retried, but the session is no longer live).
            await chat.noteActivity(event.sessionId, 'done', 'end');
          }
        } else {
          await chat.noteActivity(event.sessionId, event.phase, event.turn);
        }
        return;
      }
      return chat.handleEvent(event);
    },
    createSessionResolver(() => registry.loadSync()),
  );

  // P0.3: reconstruct missing rows and correlate exact session-row evidence.
  // Never prompts; no retry owner here.
  void correlation.reconcile().catch((err: unknown) => {
    console.error('[coordination] startup reconciliation failed:', err);
  });
  const reconcileSweep = setInterval(() => {
    void correlation.reconcile().catch((err: unknown) => {
      console.error('[coordination] periodic reconciliation failed:', err);
    });
  }, 60_000);
  if (typeof reconcileSweep.unref === 'function') reconcileSweep.unref();

  app.addHook('onClose', async () => {
    unsubscribeEvents();
    usageRefresh?.stop();
    clearInterval(typingSweep);
    clearInterval(replySweep);
    clearInterval(reconcileSweep);
    // A restart mid-turn must not lose the answer: the buffer is process memory.
    await chat.flushAll();
    bus.close();
    sqlite.close();
  });

  // P0.3: coordination correlation is the single reconciliation owner. The
  // legacy chat startup reconcile prompts unconfirmed rows and must not run
  // beside it; P0.4 owns automatic retry. The method stays for its unit tests
  // and legacy callers, but the app does not start it.

  return app;
}
