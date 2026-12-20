import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { externalHead, prepare as prepareCore } from './baton-fixture.mjs';

export const binding = 'baton.chat-compact-report';

// Boot the real conductor with a previously packed report. Four rows exercise
// the three-row preview without running checks or spawning a reviewer.
function seedReport(home) {
  const items = {};
  for (let n = 1; n <= 4; n++) {
    const id = `22222222-2222-4222-8222-22222222222${n}`;
    items[id] = {
      sessionId: id, title: `Mục kiểm ${n}`, cwd: home, agent: 'claude', taskId: null,
      status: 'passed', round: 1, accept: { doneWhen: [], check: [], evidence: [], review: false },
      checks: [], evidence: [], verdict: null, note: `Bằng chứng mục ${n}`, dirty: [], commits: [],
    };
  }
  const dir = join(home, 'conductor');
  mkdirSync(dir);
  writeFileSync(join(dir, externalHead + '.json'), JSON.stringify({
    head: externalHead, state: 'ready', items, outbox: [], headQuiet: 0, updatedAt_ms: 1,
  }));
}
export const prepare = ctx => prepareCore(ctx, { seed: seedReport, methods: ['GET', 'HEAD', 'POST'] });

export async function run({ page, params, step, expect, mutate, api, fixture }) {
  const card = page.locator('.ln-reports .ln-accept');
  const rows = card.locator('tbody tr');
  await step('open-mailbox', async () => {
    await api(fixture.base, 'POST', '/api/sessions', {
      agent: 'claude', cwd: fixture.home, title: 'Recipe worker',
      openedBy: { sessionId: externalHead, agent: 'Recipe fixture', name: params.title },
    });
    await api(fixture.base, 'POST', `/api/mailbox/${externalHead}/profile`, { name: params.title, mascot: 'claude' });
    await api(fixture.base, 'POST', `/api/mailbox/${externalHead}/reply`, { text: params.message });
    await page.reload();
    const folder = page.locator('.ln-mail-preview').filter({ hasText: params.title });
    await expect(folder.locator('.ln-report-chip')).toHaveText('1 báo cáo chờ nhận');
    await folder.click();
  });
  await step('compact-report-outcome', async () => {
    await expect(page.locator('.ln-mail-thread .ln-mail-msg.head').getByText(params.message, { exact: true })).toBeVisible();
    await expect(page.locator('.ln-report-row')).toContainText('4/4 mục đạt');
    await expect(page.locator('.ln-mail-preview').filter({ hasText: params.title })).toHaveCount(1);
    await expect(rows).toHaveCount(4);
    await expect(card.getByText('Bằng chứng mục 4', { exact: true })).toBeVisible();
    await card.getByRole('button', { name: 'Thu gọn', exact: true }).click();
    await expect(rows).toHaveCount(3);
    await expect(card.getByText('Bằng chứng mục 4', { exact: true })).toHaveCount(0);
  });
  await step('expand-report', async () => {
    const expand = '.ln-reports footer button:text-is("Xem đủ 4 mục")';
    await mutate('control', expand);
    await page.locator(expand).click();
  });
  await step('expanded-report-outcome', async () => {
    const proof = '.ln-reports tbody tr:nth-child(4) td[data-label="Bằng chứng"]';
    await mutate('outcome', proof);
    await expect(rows).toHaveCount(4);
    await expect(page.locator(proof)).toHaveText('Bằng chứng mục 4');
    await card.getByRole('button', { name: 'Thu gọn', exact: true }).click();
    await expect(rows).toHaveCount(3);
    await expect(card.getByRole('button', { name: 'Xem đủ 4 mục' })).toHaveAttribute('aria-expanded', 'false');
  });
}
