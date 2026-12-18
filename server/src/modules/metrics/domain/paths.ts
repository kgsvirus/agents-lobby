// Metrics domain - project path normalization and mapping
// (modules/metrics/domain/paths.ts). Normalization follows spec 5.5: trim,
// resolve, strip trailing separators (except a filesystem root), lowercase on
// Windows only. Match is exact equality of normalized paths - no prefix or
// ancestor matching; a session in a worktree or subdirectory matches nothing.
import path from 'node:path';

export type Platform = NodeJS.Platform;

function normalize(p: string, platform: Platform): string | null {
  const trimmed = p.trim();
  if (trimmed === '') return null;
  const impl = platform === 'win32' ? path.win32 : path.posix;
  let resolved = impl.resolve(trimmed);
  // Strip trailing separators, but keep a bare filesystem root ("E:\" or "/").
  const root = impl.parse(resolved).root;
  while (resolved.length > root.length && (resolved.endsWith('\\') || resolved.endsWith('/'))) {
    resolved = resolved.slice(0, -1);
  }
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Normalized form of a project or session path, or null when empty. The
 *  platform parameter exists for tests (defaults to the running platform). */
export function normalizeProjectPath(p: string, platform: Platform = process.platform): string | null {
  return normalize(p, platform);
}

/** Normalized registered-project path -> name. Nested registered projects
 *  each map to their own name (exact-path lookup). */
export function projectPathIndex(
  projects: readonly { name: string; path: string }[],
  platform: Platform = process.platform,
): Map<string, string> {
  const index = new Map<string, string>();
  for (const project of projects) {
    const normalized = normalize(project.path, platform);
    if (normalized !== null) index.set(normalized, project.name);
  }
  return index;
}

/** The registered project a session directory belongs to, or null when there
 *  is no directory or no exact match (excluded, never deleted - spec 5.1). */
export function resolveProject(directory: string | null, index: Map<string, string>, platform: Platform = process.platform): string | null {
  if (directory === null) return null;
  const normalized = normalize(directory, platform);
  if (normalized === null) return null;
  return index.get(normalized) ?? null;
}
