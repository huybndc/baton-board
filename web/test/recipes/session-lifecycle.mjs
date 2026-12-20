import { prepare as prepareCore } from './baton-fixture.mjs';

export const binding = 'baton.session-lifecycle';
export const prepare = ctx => prepareCore(ctx, { methods: ['GET', 'HEAD', 'POST', 'DELETE'] });

export async function run({ page, params, step, expect, mutate, api, fixture }) {
  let id;
  const overview = page.getByTestId('linear-overview');
  const entry = page.locator('.ln-side-sess').getByText(params.title, { exact: true });
  await step('create-session', async () => {
    await overview.getByRole('button', { name: 'Mở phiên mới', exact: true }).click();
    const modal = page.getByRole('dialog', { name: 'Mở phiên làm việc mới' });
    const agentName = { claude: 'Claude', copilot: 'Copilot' }[params.agent];
    await modal.getByRole('button').filter({ has: page.getByText(agentName, { exact: true }) }).click();
    await modal.getByRole('radio', { name: /^Terminal/ }).click();
    await modal.locator('#ln-modal-title').fill(params.title);
    await modal.locator('#ln-modal-cwd').fill(fixture.home);
    await modal.getByRole('button', { name: /^Khởi chạy phiên/ }).click();
  });
  await step('active-session-outcome', async () => {
    await expect(page.locator('.ln-zoom-head')).toContainText(params.title);
    await expect(entry).toBeVisible();
    id = new URL(page.url()).pathname.split('/').pop();
    const { sessions } = await api(fixture.base, 'GET', '/api/sessions/active?detail=1');
    expect(sessions.find(s => s.id === id)).toMatchObject({ agent: params.agent, title: params.title, live: true });
  });
  await step('close-session', async () => {
    const close = '.ln-zoom-head button:text-is("Đóng phiên")';
    await mutate('control', close);
    await page.locator(close).click();
    await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  });
  await step('closed-session-outcome', async () => {
    const empty = '[data-testid="linear-overview"] h3:text-is("Chưa có phiên agent nào đang chạy")';
    await page.locator(empty).waitFor();
    await mutate('outcome', empty);
    await expect(page.locator(empty)).toBeVisible();
    await expect(entry).toHaveCount(0);
    const { sessions } = await api(fixture.base, 'GET', '/api/sessions/active?detail=1');
    expect(sessions.some(s => s.id === id)).toBe(false);
  });
}
