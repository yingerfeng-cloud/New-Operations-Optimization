import { expect, test } from '@playwright/test';

for (const code of ['renewable_storage_dispatch', 'chp_dispatch']) {
  test(`@real unedited ${code} clone can be tested and published`, async ({ page }) => {
    await page.goto('/models');
    await page.getByRole('button', { name: '从模板克隆' }).click();
    const picker = page.getByRole('dialog', { name: '选择内置模板' });
    await picker.getByRole('textbox', { name: '搜索模板名称或编码' }).fill(code);
    await picker.getByRole('combobox', { name: '选择内置模板' }).click();
    await page.locator('.ant-select-item-option').filter({ hasText: code }).click();
    const cloned = page.waitForResponse(response => response.url().endsWith(`/api/templates/${code}/clone`));
    await picker.getByRole('button', { name: /确\s*定|^OK$/i }).click();
    const clone = await cloned;
    expect(clone.ok(), await clone.text()).toBeTruthy();
    const { id } = await clone.json();
    await expect(page).toHaveURL(new RegExp(`/models/${id}$`));

    await page.getByRole('button', { name: '测试运行', exact: true }).click();
    const publish = page.getByRole('button', { name: '正式发布', exact: true });
    await publish.click();
    const approved = page.waitForResponse(response => response.url().endsWith(`/api/models/${id}/publish`));
    await page.getByRole('dialog', { name: '正式发布？' }).getByRole('button', { name: '正式发布' }).click();
    const published = await approved;
    expect(published.ok(), await published.text()).toBeTruthy();
    expect((await published.json()).status).toBe('published');
    await expect(page.getByRole('button', { name: '下线模型', exact: true })).toBeVisible();
  });
}
