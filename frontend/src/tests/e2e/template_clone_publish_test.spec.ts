import { expect, test } from '@playwright/test';
import { mockApi } from './fixtures';

test('new mode starts blank and offers backend templates', async ({ page }) => {
  await mockApi(page);
  await page.goto('/models/create?mode=new');
  await expect(page.getByRole('radio', { name: '空白创建' })).toBeChecked();
  await page.getByRole('radio', { name: '从模板创建' }).check();
  await expect(page.getByRole('combobox', { name: '模型模板' })).toBeVisible();
  await expect(page.getByRole('button', { name: /校验发布/ })).toBeVisible();
});

test('dirty workspace confirms template switch and cancel preserves the draft', async ({ page }) => {
  await mockApi(page);
  await page.goto('/models/create?mode=new');
  const name = page.locator('[data-field-code="name"] input');
  await name.fill('不得丢失的草稿');
  const templates = page.getByRole('radio', { name: '从模板创建' });
  await templates.check();
  const dialog = page.getByRole('dialog', { name: '当前草稿尚未保存' });
  await dialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(name).toHaveValue('不得丢失的草稿');
  await expect(page).toHaveURL(/mode=new/);
  await templates.click();
  await dialog.getByRole('button', { name: '放弃并离开' }).click();
  await page.getByRole('combobox', { name: '模型模板' }).click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').getByText('经济调度').click();
  await expect(page).toHaveURL(/mode=template&template=economic_dispatch/);
  await expect(name).toHaveValue('经济调度');
});
