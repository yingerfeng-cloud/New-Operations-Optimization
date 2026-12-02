import { expect, test } from '@playwright/test';
import { mockApi } from './fixtures';

const pages = [
  { path: '/', title: '首页', action: '发起优化任务', container: '.dashboard-tasks-card > .ant-card-head' },
  { path: '/scenarios', title: '业务场景', action: '进入建模', container: '.scenario-library-filters .filter-bar-actions' },
  { path: '/models', title: '模型资产', action: '创建模型', container: '.model-asset-list > .ant-card-head' },
  { path: '/tasks', title: '求解任务', action: '创建任务', container: '.content-card > .ant-card-head' },
  { path: '/components', title: '组件资产', action: '新建组件', container: '.content-card > .ant-card-head' },
  { path: '/functions', title: '函数与曲线', action: '新建函数资产', container: '.content-card > .ant-card-head' },
  { path: '/skills', title: 'Skill 服务', action: '刷新', container: '.content-card > .ant-card-head' },
  { path: '/runtime', title: '求解环境' },
  { path: '/settings', title: '系统配置' },
];

for (const width of [1024, 1280, 1920]) {
  test(`desktop pages start with content and retain contextual actions at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => {
      localStorage.setItem('optiforge.sidebar.collapsed', 'false');
      localStorage.setItem('optiforge.platform.audience', 'expert');
    });
    await mockApi(page);
    for (const item of pages) {
      await page.goto(item.path);
      await expect(page.locator('.top-header').getByRole('heading', { name: item.title, exact: true })).toBeVisible();
      await expect(page.locator('.platform-page .page-context-toolbar, .platform-page .page-hero')).toHaveCount(0);
      const layout = await page.evaluate(() => {
        const content = document.querySelector('.platform-page')!;
        const header = document.querySelector('.top-header')!;
        const first = content.firstElementChild!;
        const title = header.querySelector('h1')!;
        return {
          contentGap: first.getBoundingClientRect().top - header.getBoundingClientRect().bottom,
          overflow: document.documentElement.scrollWidth - innerWidth,
          headerOverflow: header.scrollWidth - header.clientWidth,
          titleClipped: title.scrollWidth > title.clientWidth + 1,
        };
      });
      expect(layout.contentGap, item.path).toBeGreaterThanOrEqual(12);
      expect(layout.contentGap, item.path).toBeLessThanOrEqual(26);
      expect(layout.overflow, item.path).toBeLessThanOrEqual(1);
      expect(layout.headerOverflow, item.path).toBeLessThanOrEqual(1);
      expect(layout.titleClipped, item.path).toBe(false);
      if (item.action) {
        const action = page.locator(item.container!).getByRole('button', { name: new RegExp(item.action.split('').join('\\s*')) });
        await expect(action).toBeVisible();
        await expect(action).toBeEnabled();
        const fits = await action.evaluate(element => {
          const box = element.getBoundingClientRect();
          const section = element.closest('.ant-card')!.getBoundingClientRect();
          return box.left >= section.left && box.right <= section.right;
        });
        expect(fits, `${item.path} action`).toBe(true);
        if (item.path === '/scenarios') {
          expect(await page.locator('.scenario-library-filters .filter-bar').evaluate(element => {
            const action = element.querySelector('.filter-bar-actions')!.getBoundingClientRect();
            return [...element.querySelectorAll('.ant-segmented')].every(filter => filter.getBoundingClientRect().right <= action.left - 8);
          }), 'scenario filters must leave room for the action').toBe(true);
        }
      }
    }
  });
}
