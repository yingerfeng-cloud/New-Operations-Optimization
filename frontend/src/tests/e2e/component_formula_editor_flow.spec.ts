import { expect, test } from '@playwright/test';
import { mockApi } from './fixtures';

test('component editor formulas use FormulaEditor and preserve DSL display', async ({ page }) => {
  await mockApi(page);
  await page.goto('/components');

  await page.getByRole('button', { name: '编辑' }).first().click();
  const editor = page.getByRole('dialog', { name: '组件编辑器' });
  await expect(editor.getByRole('textbox', { name: /组件名称/ })).toHaveValue('功率平衡');
  await editor.getByRole('button', { name: '约束公式' }).click();
  await expect(editor.getByText(/p_grid|负荷|约束/).last()).toBeVisible();
});
