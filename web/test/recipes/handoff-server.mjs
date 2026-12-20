// Only inherit fixture settings. In particular core and its children must not
// discover the launching user's CLI credentials, sessions, or history roots.
import { writeFileSync } from 'node:fs';
const allowed = new Set(['HOME', 'PATH', 'BATON_HOME', 'BATON_TMUX_SOCKET', 'CLAUDE_CONFIG_DIR',
  'CODEX_HOME', 'BATON_LOGIN_CHECKS', 'RECIPE_READY_FILE', 'RECIPE_CALLS']);
for (const key of Object.keys(process.env)) {
  if (!allowed.has(key)) delete process.env[key];
}
// tmux list-panes preserves its tab-delimited columns in a UTF-8 locale.
process.env.LANG = 'C.UTF-8';
if (!process.env.BATON_HOME || process.env.HOME !== process.env.BATON_HOME ||
    !/^recipe-baton-[a-f0-9-]{36}$/.test(process.env.BATON_TMUX_SOCKET ?? '')) {
  throw Error('Disposable recipe home and socket required');
}
const { createServer, newConductor } = await import('../../../core/src/server.ts');
const server = createServer({ conductor: newConductor() }).listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
writeFileSync(process.env.RECIPE_READY_FILE, JSON.stringify({ baseURL: `http://127.0.0.1:${server.address().port}` }));
process.on('SIGTERM', () => server.close(() => process.exit()));
