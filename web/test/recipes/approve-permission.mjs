import { readFileSync } from 'node:fs';
import { prepare as prepareCore } from './baton-fixture.mjs';

export const binding = 'baton.approve-permission';
export const prepare = ctx => prepareCore(ctx, { methods: ['GET', 'HEAD', 'POST'] });

export async function run({ page, params, step, expect, mutate, api, fixture }) {
  let id;
  const active = async () => (await api(fixture.base, 'GET', '/api/sessions/active?detail=1')).sessions.find(s => s.id === id);
  const inbox = page.getByTestId('linear-approvals');
  await step('pending-permission', async () => {
    const created = await api(fixture.base, 'POST', '/api/sessions', {
      agent: 'claude', cwd: fixture.home, title: params.title, prompt: 'recipe-permission ' + params.action,
    });
    id = created.sessionId;
    await expect.poll(active).toMatchObject({ title: params.title, live: true, attention: 'approval' });
    await page.reload();
    await expect(inbox.getByText('Cần xác nhận', { exact: true })).toBeVisible();
    await expect(inbox.locator('.ln-card')).toContainText(params.action);
  });
  await step('approve-permission', async () => {
    const allow = '[data-testid="linear-approvals"] button:text-is("Cho phép")';
    await mutate('control', allow);
    await page.locator(allow).click();
  });
  await step('approval-outcome', async () => {
    await expect.poll(() => readFileSync(fixture.fakeCLI.callsFile, 'utf8').trim().split('\n')
      .filter(Boolean).map(line => JSON.parse(line)).filter(e => e.session === id && e.event === 'approved').length).toBe(1);
    await expect.poll(active).toMatchObject({ live: true, attention: null });
    const empty = '[data-testid="linear-approvals"] h3:text-is("Không có lệnh nào đang chờ duyệt")';
    await page.locator(empty).waitFor();
    await mutate('outcome', empty);
    await expect(page.locator(empty)).toBeVisible();
    await expect(inbox.getByText('Cần xác nhận', { exact: true })).toHaveCount(0);
  });
}
