import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const externalHead = '11111111-1111-4111-8111-111111111111';

export async function prepare({ root, state, cleanup, startNode, startVite, execFile }, { seed, methods = ['GET', 'HEAD', 'POST', 'PUT', 'DELETE'] } = {}) {
  const home = join(state, 'baton');
  const bin = join(home, 'bin');
  const socket = `recipe-baton-${randomUUID()}`;
  mkdirSync(bin, { recursive: true });
  // Every executable core can choose or probe resolves inside the fixture.
  for (const agent of ['claude', 'copilot', 'codex', 'agy']) {
    copyFileSync(new URL('./fake-cli.py', import.meta.url), join(bin, agent));
  }
  const callsFile = join(state, 'fake-cli.jsonl');
  writeFileSync(callsFile, '');
  const accounts = [['huy', 'Huy'], ['capped-2', 'Capped A']].map(([id, label]) => {
    const dir = join(home, id);
    mkdirSync(dir);
    return { agent: 'claude', id, label, home: dir };
  });
  writeFileSync(join(home, 'baton-policy.json'), JSON.stringify({ accounts }));
  seed?.(home);
  cleanup(() => {
    // A session-lifecycle run may already have closed the last pane.
    try { execFile('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }); } catch {}
  });
  const env = {
    BATON_HOME: home, HOME: home, PATH: `${bin}:/usr/bin:/bin`, BATON_TMUX_SOCKET: socket,
    CLAUDE_CONFIG_DIR: join(home, 'default'), CODEX_HOME: join(home, 'codex'),
    BATON_LOGIN_CHECKS: 'off', RECIPE_CALLS: callsFile,
  };
  const base = await startNode(join(root, 'web/test/recipes/handoff-server.mjs'), root, env);
  const baseURL = await startVite(join(root, 'web'), { BATON_API_URL: base });
  return { baseURL, base, home, methods, fakeCLI: { path: join(bin, 'claude'), callsFile } };
}
