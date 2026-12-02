const { chromium, expect } = require('../frontend/node_modules/@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');

const base = process.env.DRAWER_BASE_URL || 'http://127.0.0.1:18000';
const output = path.resolve(process.env.DRAWER_OUTPUT || 'docs/visual-acceptance/function-drawers-2026-10-25');

async function resize(page, table, name, delta) {
  const handle = table.getByRole('separator', { name: `调整${name}列宽`, exact: true });
  const header = table.getByRole('columnheader', { name, exact: true });
  const before = await header.boundingBox();
  const nextBefore = await header.locator('xpath=following-sibling::th[1]').boundingBox();
  const grip = await handle.boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + delta, grip.y + grip.height / 2, { steps: 8 });
  await page.mouse.up();
  const after = await header.boundingBox();
  const nextAfter = await header.locator('xpath=following-sibling::th[1]').boundingBox();
  expect(Math.abs(after.width - before.width - delta), `${name} drag distance`).toBeLessThanOrEqual(2);
  if (nextBefore && nextAfter) expect(Math.abs(nextAfter.width - nextBefore.width), 'adjacent width remains stable').toBeLessThanOrEqual(2);
  await handle.focus();
  await page.keyboard.press('ArrowLeft');
  expect(Math.abs((await header.boundingBox()).width - after.width + 16), `${name} keyboard resize`).toBeLessThanOrEqual(2);
  return { before: before.width, dragged: after.width, keyboard: (await header.boundingBox()).width };
}

async function main() {
  await fs.mkdir(output, { recursive: true });
  const browser = await chromium.launch();
  const errors = [], writes = [], checks = [];
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      localStorage.setItem('optiforge.platform.audience', 'expert');
      localStorage.setItem('optiforge.sidebar.collapsed', 'false');
    });
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', route => {
      if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.continue();
      writes.push(route.request().method() + ' ' + new URL(route.request().url()).pathname);
      return route.abort();
    });
    for (const width of [1920, 1280, 768]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(new URL('/functions', base).href);
      await page.waitForLoadState('networkidle');
      const firstRow = page.locator('.platform-page .ant-table-tbody > tr[data-row-key]').first();
      await firstRow.getByRole('button', { name: '查看', exact: true }).click();
      const drawer = page.getByRole('dialog');
      await expect(drawer.locator('.function-asset-summary')).toBeVisible();
      // ECharts draws the preview on canvas; allow its entrance animation to finish.
      await page.waitForTimeout(1200);
      const measure = await drawer.evaluate(element => {
        const header = element.querySelector('.ant-drawer-header').getBoundingClientRect();
        const body = element.querySelector('.ant-drawer-body').getBoundingClientRect();
        const summary = element.querySelector('.function-asset-summary').getBoundingClientRect();
        const footer = element.querySelector('.ant-drawer-footer').getBoundingClientRect();
        return {
          summaryGap: summary.top - header.bottom,
          footerGap: footer.top - body.bottom,
          footerBottom: footer.bottom,
          labelsWrap: [...element.querySelectorAll('.function-asset-summary .ant-descriptions-item-label')].some(label => label.scrollWidth > label.clientWidth + 1 || getComputedStyle(label).whiteSpace !== 'nowrap'),
        };
      });
      expect(measure.summaryGap).toBeGreaterThanOrEqual(14);
      expect(measure.footerGap).toBeGreaterThanOrEqual(0);
      expect(measure.footerBottom).toBeLessThanOrEqual(900);
      expect(measure.labelsWrap).toBe(false);
      await page.screenshot({ path: path.join(output, `detail-top-${width}.png`), animations: 'disabled' });
      const references = drawer.locator('.function-reference-table');
      if (await references.count()) {
        await references.scrollIntoViewIfNeeded();
        const first = references.locator('tbody > tr[data-row-key]').first();
        expect((await first.boundingBox()).height, 'reference rows remain compact').toBeLessThan(80);
        const resizing = await resize(page, references, '模型', 80);
        checks.push({ width, referenceResize: resizing });
        await page.screenshot({ path: path.join(output, `references-${width}.png`), animations: 'disabled' });
      }
      await drawer.locator('.ant-drawer-footer').getByRole('button', { name: '编辑', exact: true }).click();
      await expect(drawer.getByLabel('资产名称', { exact: true })).toBeVisible();
      await drawer.locator('.ant-drawer-body').evaluate(element => { element.scrollTop = 0; });
      const description = await drawer.getByRole('textbox', { name: '说明', exact: true }).boundingBox();
      const advanced = await drawer.locator('.function-asset-disclosure').first().boundingBox();
      const descriptionGap = advanced.y - description.y - description.height;
      expect(descriptionGap, 'description to advanced configuration gap').toBeGreaterThanOrEqual(8);
      expect(descriptionGap, 'description to advanced configuration gap').toBeLessThanOrEqual(20);
      await page.screenshot({ path: path.join(output, `edit-top-${width}.png`), animations: 'disabled' });
      await drawer.getByText('高级 JSON 调试', { exact: true }).click();
      await expect.poll(async () => {
        await drawer.locator('.ant-drawer-body').evaluate(element => { element.scrollTop = element.scrollHeight; });
        return drawer.getByRole('textbox', { name: '点 JSON', exact: true }).evaluate(element => {
          const box = element.getBoundingClientRect();
          const body = element.closest('.ant-drawer-body').getBoundingClientRect();
          return box.top >= body.top && box.bottom <= body.bottom;
        });
      }, { message: 'expanded JSON fits above the fixed footer' }).toBe(true);
      await expect(drawer.getByRole('textbox', { name: '点 JSON', exact: true })).toBeInViewport({ ratio: 0.95 });
      const bottom = await drawer.evaluate(element => {
        const disclosure = [...element.querySelectorAll('.function-asset-disclosure')].at(-1);
        const footer = element.querySelector('.ant-drawer-footer').getBoundingClientRect();
        return { contentBottom: disclosure.getBoundingClientRect().bottom, footerTop: footer.top, border: getComputedStyle(disclosure).borderTopWidth };
      });
      expect(bottom.border).toBe('0px');
      expect(bottom.contentBottom).toBeLessThanOrEqual(bottom.footerTop);
      await page.screenshot({ path: path.join(output, `edit-json-${width}.png`), animations: 'disabled' });
      checks.push({ width, ...measure, descriptionGap, ...bottom });
    }
    await page.setViewportSize({ width: 1920, height: 900 });
    for (const [route, column, tableClass] of [
      ['/components', '组件名称', '.component-list-table'],
      ['/models', '模型资产', '.model-asset-table'],
      ['/tasks', '任务编号', '.table-card'],
    ]) {
      await page.goto(new URL(route, base).href);
      await page.waitForLoadState('networkidle');
      checks.push({ route, resized: await resize(page, page.locator(tableClass), column, 64) });
      if (route === '/components') expect(await page.locator('.component-filter-bar').evaluate(element => getComputedStyle(element).borderBottomWidth)).toBe('0px');
      await page.screenshot({ path: path.join(output, `${route.slice(1)}-resized.png`), animations: 'disabled' });
    }
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
    await fs.writeFile(path.join(output, 'checks.json'), JSON.stringify({ base, checks, errors, writes }, null, 2) + '\n');
    console.log('PASS: drawer geometry, non-wrapping labels, fixed actions, JSON disclosure, mouse and keyboard column resizing; no data writes.');
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
