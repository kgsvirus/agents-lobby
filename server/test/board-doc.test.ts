// GET /board.md - the task board contract served verbatim from the lobby root
// so an agent without repository access can read it. Open, like the other
// non-task reads; missing file answers a controlled 404.
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { fakeOpenCode } from './chat-fakes.js';
import { makeConfig, tempDir } from './helpers.js';

const appFor = (rootDir: string) =>
  buildApp(makeConfig(tempDir(), { LOBBY_ROOT: rootDir }), {
    opencode: fakeOpenCode().integration,
  });

describe('GET /board.md', () => {
  it('serves BOARD.md from the lobby root as markdown, without credentials', async () => {
    const root = tempDir();
    writeFileSync(`${root}/BOARD.md`, '# Agents-Lobby Board\n\nStatuses: To do .. Done\n');
    const app = appFor(root);

    const res = await app.inject({ method: 'GET', url: '/board.md' });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/markdown');
    expect(res.body).toContain('# Agents-Lobby Board');
    expect(res.body).toContain('To do');
    await app.close();
  });

  it('answers a controlled 404 when the file is absent', async () => {
    const app = appFor(tempDir());

    const res = await app.inject({ method: 'GET', url: '/board.md' });

    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('board_doc_missing');
    await app.close();
  });

  it('serves the real repository contract when pointed at it', async () => {
    const app = appFor(process.cwd());

    const res = await app.inject({ method: 'GET', url: '/board.md' });

    expect(res.statusCode).toBe(200);
    // The contract must name the rule agents keep getting wrong.
    expect(res.body).toContain('registered');
    expect(res.body).toContain('expected_status');
    await app.close();
  });
});
