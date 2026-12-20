import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { weeklyReset } from '../src/weeklyReset.ts';
test('runtime schedule, measurement precedence, KST and weekly roll-forward', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reset-'));
  const file = join(dir, 'schedule.md');
  const now = new Date('2026-12-06T00:00:00Z');
  try {
    writeFileSync(file, '| Codex (`codex`) | thứ 5, 16:45 | 2026-12-10 |\n| Agy (`antigravity`) | thứ 3, khoảng 21:00 | 2026-12-08 |');
    assert.deepEqual(weeklyReset('codex', null, now, file), { resetAt: '2026-12-10T07:45:00.000Z', resetSource: 'table' });
    assert.equal(weeklyReset('codex', Date.parse('2026-12-11T00:00Z') / 1000, now, file).resetSource, 'measured');
    assert.equal(weeklyReset('codex', 1, now, file).resetSource, 'table');
    assert.deepEqual(weeklyReset('antigravity', null, new Date('2026-12-23T00:00Z'), file), { resetAt: '2026-12-29T12:00:00.000Z', resetSource: 'estimated' });
    assert.equal(weeklyReset('claude:unknown', null, now, file).resetAt, null);
    assert.equal(weeklyReset('copilot', null, now, file).resetAt, null);
    writeFileSync(file, '| Codex (`codex`) | thứ 5, 17:45 | 2026-12-10 |');
    assert.equal(weeklyReset('codex', null, now, file).resetAt, '2026-12-10T08:45:00.000Z');
    assert.equal(weeklyReset('codex', null, now, '/missing').resetAt, null);
  } finally { rmSync(dir, { recursive: true }); }
});
