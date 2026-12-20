import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

it('the shared shell leaves native mouse and Alt-arrow history traversal to the browser', () => {
  const shell = readFileSync(new URL('../src/linear/LinearShell.tsx', import.meta.url), 'utf8');
  // Chromium handles side-button navigation on release. A mousedown handler
  // can traverse first and then let the same gesture traverse a second time.
  assert.doesNotMatch(shell, /addEventListener\("mousedown",\s*sideButton\)/);
  assert.doesNotMatch(shell, /addEventListener\("keydown",\s*historyKey\)/);
});
