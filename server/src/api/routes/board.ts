// Board contract route: GET /board.md serves the repository's BOARD.md verbatim
// so an agent whose working directory is a project worktree can read the task
// board contract without repository access. Not auth-gated, like the other open
// reads (/api/events, /api/local-projects): the file holds no secrets, and a
// token-gated fetch would be one more thing an agent gets wrong.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { AppError } from '../../shared/errors/index.js';

export interface BoardRoutesOptions {
  /** Lobby repository root (config.lobbyRoot); BOARD.md sits at its top level. */
  readonly rootDir: string;
}

export function boardRoutes(app: FastifyInstance, opts: BoardRoutesOptions): void {
  app.get('/board.md', async (_request, reply) => {
    let text: string;
    try {
      text = await readFile(join(opts.rootDir, 'BOARD.md'), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new AppError(404, 'board_doc_missing', 'BOARD.md is not present in the lobby root');
      }
      throw err;
    }
    return reply.type('text/markdown; charset=utf-8').send(text);
  });
}
