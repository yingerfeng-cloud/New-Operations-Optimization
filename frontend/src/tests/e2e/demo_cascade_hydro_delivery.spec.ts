import { expect, test } from '@playwright/test';
import { mockApi } from './fixtures';

test('P4 cascade hydro demo route exposes delivery entry points', async ({ page }) => {
  await mockApi(page);
  await page.route('**/api/solvers/status', async route => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ highs: { available: true }, ipopt: { available: false, message: 'Ipopt executable not found' } }) });
  });

  await page.goto('/');
  await expect(page.getByText('求解能力摘要')).toBeVisible();
  await expect(page.getByText('HiGHS：可用')).toBeVisible();
  await page.goto('/models/m2');
  await expect(page).toHaveURL(/\/models\/m2/);
  await expect(page.getByRole('heading', { name: '模型资产' })).toBeVisible();

  await page.goto('/services');
  await expect(page.getByRole('heading', { name: '模型服务', exact: true })).toBeVisible();
  await page.goto('/results');
  await expect(page.getByRole('heading', { name: '结果分析' })).toBeVisible();
  await page.goto('/agents');
  await expect(page.getByRole('heading', { name: 'Agent 工作台', exact: true })).toBeVisible();
  await expect(page.getByPlaceholder('给 Agent 发消息')).toBeVisible();
});
