import { expect, test } from '@playwright/test';
import { mockApi } from './fixtures';

for (const width of [1280, 1625]) {
  test(`template search keeps one visible frame when focused at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 876 });
    await mockApi(page);
    await page.goto('/models');
    await page.getByRole('button', { name: '从模板克隆', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '选择内置模板' });
    const search = modal.getByRole('textbox', { name: '搜索模板名称或编码' });
    await search.focus();
    await expect(search).toBeFocused();
    const appearance = await search.evaluate(element => {
      const input = getComputedStyle(element);
      const wrapper = getComputedStyle(element.parentElement!);
      return {
        innerBorder: input.borderWidth,
        innerOutline: input.outlineStyle,
        innerShadow: input.boxShadow,
        wrapperBorder: wrapper.borderWidth,
        wrapperOutline: wrapper.outlineStyle,
      };
    });
    expect(appearance).toEqual({
      innerBorder: '0px', innerOutline: 'none', innerShadow: 'none',
      wrapperBorder: '1px', wrapperOutline: 'solid',
    });
    await search.fill('economic');
    await modal.getByRole('combobox', { name: '选择内置模板' }).click();
    await expect(page.getByText('经济调度 (economic_dispatch)', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await search.clear();
    await search.focus();
    await expect(modal).not.toHaveClass(/zoom-enter|zoom-appear/);
    await page.screenshot({ path: `test-results/frontend-mock/template-search-focused-${width}.png`, animations: 'disabled' });
  });
}
