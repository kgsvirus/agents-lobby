/**
 * better-sqlite3 reports a unique violation by code; some builds only expose it
 * in the message. A conflict means the row already exists, never a failure.
 */
export function isUniqueConflict(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  if (code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY') return true;
  const message = (err as { message?: string } | null)?.message;
  return typeof message === 'string' && message.includes('UNIQUE constraint failed');
}
