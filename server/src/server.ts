// Server entry point: load config (zod-validated), build the app, listen.
// Dev binds 127.0.0.1:3006 by default (decisions 4-5); 3005 is the single
// production port.
import { buildApp, LOG_REDACTION } from './app.js';
import { loadConfig } from './infrastructure/config/index.js';

const config = loadConfig();
const app = buildApp(config, {
  logger: true,
  // Bearer tokens and browser session cookies must never reach the log.
  loggerRedact: LOG_REDACTION,
});

/** One close per process: a second signal while closing must not re-enter. */
let closing = false;
const shutdown = async (signal: string): Promise<void> => {
  if (closing) return;
  closing = true;
  app.log.info(`[server] ${signal} received; closing (buffered chat turns are flushed)`);
  try {
    // onClose flushes the chat's per-turn buffer before the db is closed.
    await app.close();
  } finally {
    process.exit(0);
  }
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ host: config.host, port: config.port });
} catch (err) {
  app.log.error(err);
  // A failed listen must not leave the app's resources alive: the onClose
  // hooks (OpenCode event-stream unsubscribe, bus, db) only run on close(),
  // so without this the stream/retry timers can outlive the failed listen.
  await app.close().catch(() => {});
  process.exitCode = 1;
}
