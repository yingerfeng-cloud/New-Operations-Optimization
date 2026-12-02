// Read-only visual regression against a running production build.
const { chromium, expect } = require('../frontend/node_modules/@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');

const baseURL = process.env.LAYOUT_BASE_URL || 'http://127.0.0.1:18000';
const output = path.resolve(process.env.LAYOUT_OUTPUT || 'docs/visual-acceptance/compact-headers-2026-10-25');
const pages = [
  ['home', '/', '首页', '发起优化任务', '.dashboard-tasks-card > .ant-card-head'],
  ['scenarios', '/scenarios', '业务场景', '进入建模', '.scenario-library-filters .filter-bar-actions'],
  ['models', '/models', '模型资产', '创建模型', '.model-asset-list > .ant-card-head'],
  ['tasks', '/tasks', '求解任务', '创建任务', '.content-card > .ant-card-head'],
  ['components', '/components', '组件资产', '新建组件', '.content-card > .ant-card-head'],
  ['functions', '/functions', '函数与曲线', '新建函数资产', '.content-card > .ant-card-head'],
  ['skills', '/skills', 'Skill 服务', '刷新', '.content-card > .ant-card-head'],
  ['runtime', '/runtime', '求解环境'],
  ['settings', '/settings', '系统配置'],
];

async function main() {
  await fs.mkdir(output, { recursive: true });
  const browser = await chromium.launch();
  const measurements = [];
  const writes = [];
  const pageErrors = [];
  try {
    const page = await browser.newPage();
    await expect.poll(async () => {
      try { return (await page.request.get(new URL('/api/health', baseURL).href)).ok(); }
      catch { return false; }
    }, { timeout: 30000, intervals: [500, 1000] }).toBe(true);
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem('optiforge.sidebar.collapsed', 'false');
      localStorage.setItem('optiforge.platform.audience', 'expert');
    });
    await page.route('**/api/**', route => {
      if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.continue();
      writes.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
      return route.abort();
    });
    for (const width of [1920, 1280, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [name, pathname, title, actionName, actionContainer] of pages) {
        await page.goto(new URL(pathname, baseURL).href);
        await expect(page.locator('.top-header h1')).toHaveText(title);
        await page.waitForLoadState('networkidle');
        await expect(page.locator('.platform-page .page-context-toolbar, .platform-page .page-hero')).toHaveCount(0);
        const geometry = await page.evaluate(() => {
          const header = document.querySelector('.top-header');
          const first = document.querySelector('.platform-page').firstElementChild;
          const title = header.querySelector('h1');
          const search = header.querySelector('.top-search-area');
          const actions = header.querySelector('.top-actions');
          return {
            contentGap: first.getBoundingClientRect().top - header.getBoundingClientRect().bottom,
            pageOverflow: document.documentElement.scrollWidth - innerWidth,
            headerOverflow: header.scrollWidth - header.clientWidth,
            headerGroupGap: actions.getBoundingClientRect().left - search.getBoundingClientRect().right,
            titleClipped: title.scrollWidth > title.clientWidth + 1,
            toolbarCount: document.querySelectorAll('.page-context-toolbar').length,
          };
        });
        expect(geometry.contentGap, pathname).toBeGreaterThanOrEqual(12);
        expect(geometry.contentGap, pathname).toBeLessThanOrEqual(26);
        expect(geometry.pageOverflow, pathname).toBeLessThanOrEqual(1);
        expect(geometry.headerOverflow, pathname).toBeLessThanOrEqual(1);
        expect(geometry.headerGroupGap, pathname).toBeGreaterThanOrEqual(8);
        expect(geometry.titleClipped, pathname).toBe(false);
        if (actionName) {
          const action = page.locator(actionContainer).getByRole('button', { name: new RegExp(actionName.split('').join('\\s*')) });
          await expect(action).toBeVisible();
          await expect(action).toBeEnabled();
          expect(await action.evaluate(element => {
            const bounds = element.getBoundingClientRect();
            const card = element.closest('.ant-card').getBoundingClientRect();
            return bounds.left >= card.left && bounds.right <= card.right;
          }), `${pathname} action bounds`).toBe(true);
          if (pathname === '/scenarios') {
            expect(await page.locator('.scenario-library-filters .filter-bar').evaluate(element => {
              const action = element.querySelector('.filter-bar-actions').getBoundingClientRect();
              return [...element.querySelectorAll('.ant-segmented')].every(filter => filter.getBoundingClientRect().right <= action.left - 8);
            }), 'scenario filters must not overlap the action').toBe(true);
          }
        }
        await page.screenshot({ path: path.join(output, `${name}-${width}.png`), animations: 'disabled' });
        measurements.push({ page: pathname, width, ...geometry });
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    for (const [pathname, button, dialogTitle] of [
      ['/tasks', '创建任务', '创建求解任务'],
      ['/components', '新建组件', '组件编辑器'],
      ['/functions', '新建函数资产', '新建函数资产'],
      ['/functions', '导入 CSV', '导入 CSV 函数资产'],
    ]) {
      await page.goto(new URL(pathname, baseURL).href);
      await page.waitForLoadState('networkidle');
      await page.locator('.content-card > .ant-card-head').getByRole('button', { name: button, exact: true }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page.getByRole('dialog')).toContainText(dialogTitle);
    }
    await page.goto(new URL('/skills', baseURL).href);
    await page.waitForLoadState('networkidle');
    const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/skills' && response.ok());
    await page.locator('.content-card > .ant-card-head').getByRole('button', { name: /刷新/ }).click();
    await refreshed;
    expect(writes, 'verification must not change application data').toEqual([]);
    expect(pageErrors, 'browser runtime errors').toEqual([]);
    await fs.writeFile(path.join(output, 'checks.json'), JSON.stringify({ baseURL, measurements, interactions: 5, writes, pageErrors }, null, 2) + '\n');
    console.log(`PASS: ${measurements.length} live page/width checks, 5 contextual actions, no application data writes.`);
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
