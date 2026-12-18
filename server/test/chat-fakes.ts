// Chat-module test support: a fake Phase 3 OpenCode integration (no live
// server, no canonical db) and a ChatService assembler over a temp db.
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import type { OpenCodeIntegration } from '../src/integrations/opencode/index.js';
import type { NormalizedEvent, SessionResolver } from '../src/integrations/opencode/events.js';
import type { PortErrorCode } from '../src/integrations/opencode/errors.js';
import { PortError } from '../src/integrations/opencode/errors.js';
import { openDatabase, runMigrations, migrationsFolder } from '../src/infrastructure/database/client.js';
import { EventBus } from '../src/infrastructure/events/bus.js';
import { ChatMessageRepository } from '../src/modules/chat/infrastructure/message-repository.js';
import { ChatService } from '../src/modules/chat/application/chat-service.js';
import type { ChatRegistry, RegistrySnapshot, ChatDeliveryPort } from '../src/modules/chat/application/ports.js';
import { createCoordinationModule, type CoordinationModule } from '../src/modules/coordination/coordination-module.js';
import { CoordinationDeliveryService } from '../src/modules/coordination/application/delivery-service.js';
import { tempDir } from './helpers.js';

export interface FakeSessionSummary {
  readonly id: string;
  readonly updatedAt: string | null;
  readonly agent?: string | null;
}

export interface FakeOpenCode {
  readonly integration: OpenCodeIntegration;
  /** Recorded prompt calls, in order. */
  readonly promptCalls: Array<{ sessionId: string; text: string }>;
  /** The live session list the presence probe returns (mutable per test). */
  sessionList: FakeSessionSummary[];
  /** Non-null makes the session-list probe throw (presence = unknown). */
  sessionListError: string | null;
  /** Whether the fake probe reports its window as cut short by the cap. */
  sessionWindowTruncated: boolean;
  /** Configure prompt outcomes per session id: undefined = resolve; a code = reject. */
  readonly promptOutcome: Map<string, PortErrorCode>;
  /** Optional hook fired when a prompt starts (before it settles). */
  onPrompt?: (sessionId: string, text: string) => void;
  /** Optional gate the prompt waits on before settling. */
  promptGate?: Promise<void>;
  /** Neutral availability (default true). Set false to simulate "no effective
   *  server URL" (bridge !SERVER_URL - finding 3 semantics). */
  available: boolean;
  /** Deliver a normalized event through the subscribed sink (as the stream would). */
  deliver(event: NormalizedEvent): Promise<void>;
  /** The resolver the composition root registered (for direct checks). */
  resolveSession(sessionId: string): ReturnType<SessionResolver>;
}

export function fakeOpenCode(): FakeOpenCode {
  const promptCalls: FakeOpenCode['promptCalls'] = [];
  const promptOutcome = new Map<string, PortErrorCode>();
  let available = true;
  let handler: ((event: NormalizedEvent) => void | Promise<void>) | null = null;
  let resolver: SessionResolver | null = null;
  let onPrompt: FakeOpenCode['onPrompt'];
  let promptGate: Promise<void> | undefined;
  let sessionList: FakeSessionSummary[] = [];
  let sessionListError: string | null = null;
  let sessionWindowTruncated = false;
  const integration: OpenCodeIntegration = {
    events: {
      subscribe(h, r) {
        handler = h;
        resolver = r;
        return () => {};
      },
    },
    prompts: {
      isAvailable: () => available,
      async prompt(sessionId, text) {
        promptCalls.push({ sessionId, text });
        onPrompt?.(sessionId, text);
        if (promptGate !== undefined) await promptGate;
        const code = promptOutcome.get(sessionId);
        if (code !== undefined) throw new PortError(code, `fake ${code} failure`);
      },
    },
    sessions: {
      async listSessions() {
        if (sessionListError !== null) throw new PortError('unavailable', sessionListError);
        return {
          sessions: sessionList.map((session) => ({
            id: session.id,
            updatedAt: session.updatedAt,
            agent: session.agent ?? null,
          })),
          truncated: sessionWindowTruncated,
          limit: 300,
        };
      },
    },
  };
  return {
    integration,
    promptCalls,
    promptOutcome,
    get sessionList() {
      return sessionList;
    },
    set sessionList(value) {
      sessionList = value;
    },
    get sessionListError() {
      return sessionListError;
    },
    set sessionListError(value) {
      sessionListError = value;
    },
    get sessionWindowTruncated() {
      return sessionWindowTruncated;
    },
    set sessionWindowTruncated(value: boolean) {
      sessionWindowTruncated = value;
    },
    get onPrompt() {
      return onPrompt;
    },
    set onPrompt(value) {
      onPrompt = value;
    },
    get promptGate() {
      return promptGate;
    },
    set promptGate(value) {
      promptGate = value;
    },
    get available() {
      return available;
    },
    set available(value: boolean) {
      available = value;
    },
    deliver: async (event) => {
      if (handler === null) throw new Error('chat sink not subscribed');
      await handler(event);
    },
    resolveSession: (sessionId) => (resolver === null ? null : resolver(sessionId)),
  };
}

/** Fixed in-memory registry (unit tests). */
export function fakeRegistry(snapshot: RegistrySnapshot): ChatRegistry {
  return {
    read: async () => snapshot,
    loadSync: () => snapshot,
  };
}

export interface ChatFixture {
  readonly dir: string;
  readonly dbPath: string;
  readonly sqlite: Database.Database;
  readonly bus: EventBus;
  readonly store: ChatMessageRepository;
  readonly service: ChatService;
}

/** A ChatService over a fresh temp db (real store + real bus, injected fakes
 *  for the registry and the OpenCode ports). `allowlist` installs the
 *  peer-to-peer policy reader (absent = peer messaging off). */
export function makeChatFixture(
  registry: ChatRegistry,
  opencode = fakeOpenCode(),
  allowlist?: Readonly<Record<string, readonly string[]>>,
  withDelivery = false,
  deliveryOverride?: ChatDeliveryPort,
): ChatFixture & {
  opencode: FakeOpenCode;
  delivery?: CoordinationDeliveryService | ChatDeliveryPort;
  deliveries?: CoordinationModule['deliveries'];
} {
  const dir = tempDir();
  const dbPath = join(dir, 'chat.db');
  const { sqlite, db } = openDatabase(dbPath);
  runMigrations(db, migrationsFolder());
  const bus = new EventBus(sqlite);
  const store = new ChatMessageRepository(sqlite);
  const coordination = withDelivery ? createCoordinationModule(sqlite) : undefined;
  const delivery = deliveryOverride ?? (coordination === undefined
    ? undefined
    : new CoordinationDeliveryService(coordination.deliveries, opencode.integration.prompts, bus));
  const service = new ChatService({
    store,
    registry,
    ports: { prompts: opencode.integration.prompts, bus },
    ...(delivery === undefined ? {} : { delivery }),
    ...(allowlist === undefined ? {} : { readAllowlist: async () => allowlist }),
  });
  return {
    dir,
    dbPath,
    sqlite,
    bus,
    store,
    service,
    opencode,
    ...(delivery === undefined ? {} : { delivery }),
    ...(coordination === undefined ? {} : { deliveries: coordination.deliveries }),
  };
}

/** Registry snapshot matching agents.example.json's real-world shape. */
export function exampleRegistry(): RegistrySnapshot {
  return {
    serverUrl: 'http://localhost:4096',
    boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
    agents: [
      { name: 'taskflow', project: 'TaskFlow', session: 'ses_taskflow' },
      { name: 'immigapp', project: 'ImmigApp', session: 'ses_immigapp' },
    ],
  };
}
