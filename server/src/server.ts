// Server entry point: load config (zod-validated), build the app, listen.
// Binds 127.0.0.1:3005 by default (decisions 4-5) - the single port the whole
// project uses.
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
  if (closing) {
    // A signal while already closing means the close is wedged: force it.
    app.log.warn(`[server] ${signal} received during shutdown; forcing exit`);
    process.exit(1);
  }
  closing = true;
  app.log.info(`[server] ${signal} received; closing (buffered chat turns are flushed)`);
  let code = 0;
  try {
    // onClose flushes the chat's per-turn buffer before the db is closed.
    await app.close();
  } catch (err) {
    app.log.error(err);
    code = 1; // a failed shutdown (e.g. a lost flush) must not report success
  }
  process.exit(code);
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
  closing = true; // no second close from a signal racing startup
  process.exitCode = 1;
  await app.close().catch(() => {});
}
