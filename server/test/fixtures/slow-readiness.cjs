// Test fixture: makes the SUPERVISOR's readiness fetch slow after a delay, so a
// child that was healthy stops answering and the supervisor reaches 2/2 by
// itself (the only path that arms the force-kill timer). Active only in the
// supervisor process, never in the app child. Loaded with NODE_OPTIONS=--require.
const delay = Number(process.env.SUP_TEST_DELAY_MS || '0');
const after = Number(process.env.SUP_TEST_DELAY_AFTER_MS || '0');
const isSupervisor = process.argv.some((arg) =>
  arg.replace(/\\/g, '/').includes('supervisor/main.ts'),
);

if (delay > 0 && isSupervisor) {
  const realFetch = globalThis.fetch;
  const started = Date.now();
  globalThis.fetch = async (...args) => {
    if (Date.now() - started >= after) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    return realFetch(...args);
  };
}
