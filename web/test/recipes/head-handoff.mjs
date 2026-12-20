export { prepare } from './baton-fixture.mjs';
export const binding = 'baton.head-handoff';
export async function run({ page, params, step, expect, mutate, api, fixture }) {
  const old = '11111111-1111-4111-8111-111111111111';
  const signature = { agent: 'Recipe fixture', sessionId: old };
  let child, dest;
  await step('seed-core', async () => {
    child = (await api(fixture.base, 'POST', '/api/sessions', { agent: 'claude', account: 'huy', cwd: fixture.home, title: 'Recipe child', openedBy: signature, accept: { doneWhen: ['x'], evidence: ['result.txt'] } })).sessionId;
    await api(fixture.base, 'POST', `/api/mailbox/${old}/send`, { text: 'Recipe fixture mail' }, true);
    await api(fixture.base, 'PUT', `/api/plans/${old}`, { title: 'Recipe plan', updatedAt: '', note: '', decisions: [], waves: [] });
  });
  await step('handoff', async () => {
    const result = await api(fixture.base, 'POST', `/api/head/${old}/handoff`, { openedBy: signature, agent: 'claude', account: params.account, cwd: fixture.home, title: 'Recipe head' });
    dest = result.sessionId;
    expect(result.briefDelivered).toBe(true);
  });
  await step('ownership-outcome', async () => {
    const sessions = (await api(fixture.base, 'GET', '/api/sessions/active?detail=1')).sessions;
    expect(sessions.find(s => s.id === child).openedBy.sessionId).toBe(dest);
    expect(sessions.find(s => s.id === child).originalOpenedBy.sessionId).toBe(old);
    expect((await api(fixture.base, 'GET', `/api/mailbox/${dest}`)).pending).toBe(1);
    const boards = (await api(fixture.base, 'GET', '/api/conductor')).boards;
    expect(boards.some(b => b.head === dest && b.items[child])).toBe(true);
    expect(boards.some(b => b.head === old)).toBe(false);
  });
  await step('open-current-head', async () => {
    await page.reload();
    await expect(page.locator('.ln-cchip-head')).toHaveCount(1);
    await mutate('control', '.ln-cchip-head');
    await page.locator('.ln-cchip-head').filter({ hasText: 'Recipe head' }).click();
    const detail = page.getByTestId('linear-zoom');
    await expect(detail.locator('.ln-zoom-head')).toContainText('Recipe head');
    await detail.getByRole('button', { name: '← Tổng quan' }).click();
  });
  await step('handoff-label-outcome', async () => {
    const note = '.ln-mail-preview .ln-handoff-note';
    await page.locator(note).waitFor();
    await mutate('outcome', note);
    await expect(page.locator(note)).toContainText('Bàn giao từ Recipe fixture');
    await page.locator('.ln-mail-preview').click();
    await expect(page.locator('.ln-mail-thread')).toContainText('Recipe fixture mail');
  });
}
