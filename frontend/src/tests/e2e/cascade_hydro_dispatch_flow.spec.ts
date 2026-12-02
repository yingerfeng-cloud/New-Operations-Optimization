import { expect, test } from '@playwright/test';
import { mockApi } from './fixtures';

test('result center exposes the selected task report and signed archive', async ({ page }) => {
  await mockApi(page);
  await page.goto('/results');
  await expect(page.getByRole('heading', { name: '结果分析' })).toBeVisible();
  await page.getByRole('button', { name: '查看报告' }).first().click();
  await expect(page.getByRole('dialog').getByRole('button', { name: '生成报告并提交复核' })).toBeVisible();
});
