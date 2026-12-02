const { chromium, expect } = require('../frontend/node_modules/@playwright/test');
const { buildSync } = require('../frontend/node_modules/esbuild');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'docs/visual-acceptance/workbench-refinements-2026-10-26');
const base = process.env.OPTIFORGE_VERIFY_URL || 'http://127.0.0.1:18000';

(async () => {
  await fs.mkdir(output, { recursive: true });
  const converter = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'optiforge-ui-')), 'convert.cjs');
  buildSync({ entryPoints: [path.join(root, 'frontend/src/features/model-creation/utils/modelAssetToDraft.ts')], outfile: converter, bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' });
  const { modelAssetToDraft } = require(converter);
  const browser = await chromium.launch();
  const checks = [], writes = [], errors = [];
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      localStorage.setItem('optiforge.sidebar.collapsed', 'false');
      localStorage.setItem('optiforge.platform.audience', 'expert');
    });
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', route => {
      if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.continue();
      writes.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
      return route.abort();
    });
    await page.goto(`${base}/scenarios`);
    const response = await page.request.get(`${base}/api/models`);
    expect(response.ok()).toBe(true);
    const models = await response.json();
    const source = models.find(model => model.id === 'MODEL-POWER-RETAIL-DA-SPOT-BIDDING-V1');
    expect(source).toBeTruthy();
    const draft = modelAssetToDraft(source);
    const sessionId = `version:${source.id}::`;
    async function openStep(step) {
      await page.evaluate(({ draft, sourceId, sessionId, step }) => {
        localStorage.setItem('optiforge-model-workspaces:v1', JSON.stringify({ [sessionId]: {
          schema_version: 1, updatedAt: new Date().toISOString(), draft, step,
          workspace: { mode: 'version', sourceModelId: sourceId, sessionId, initialized: true, dirty: false },
        } }));
      }, { draft, sourceId: source.id, sessionId, step });
      await page.goto(`${base}/models/create?mode=version&source=${encodeURIComponent(source.id)}`);
    }
    for (const width of [1280, 1920]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(`${base}/scenarios`);
      await page.getByTestId('scenario-card-cascade_hydro_day_ahead').getByRole('link', { name: '梯级水电日前调度' }).click();
      const expectedIds = models.filter(model => model.scenario_id === 'cascade_hydro_day_ahead').map(model => model.id).sort();
      await expect.poll(() => page.locator('.model-asset-table tbody tr[data-row-key]').evaluateAll(rows => rows.map(row => row.getAttribute('data-row-key')).sort())).toEqual(expectedIds);
      await page.screenshot({ path: `${output}/scenario-filter-${width}.png`, animations: 'disabled' });
      checks.push({ width, scenario: 'cascade_hydro_day_ahead', modelIds: expectedIds });

      await openStep(0);
      const facts = page.locator('.model-summary-facts');
      await expect(facts).toBeVisible();
      for (const value of await facts.locator('dd').all()) {
        expect(await value.evaluate(element => element.getBoundingClientRect().height / parseFloat(getComputedStyle(element).lineHeight))).toBeLessThanOrEqual(2);
      }
      await page.screenshot({ path: `${output}/model-summary-${width}.png`, animations: 'disabled' });

      await openStep(2);
      const panel = page.locator('.formula-management-panel');
      await panel.scrollIntoViewIfNeeded();
      await page.locator('.main-content').evaluate(element => {
        const panel = element.querySelector('.formula-management-panel').getBoundingClientRect();
        element.scrollTop += panel.top - element.getBoundingClientRect().top - 88;
      });
      const expressions = await panel.locator('.formula-management-expression').evaluateAll(elements => elements.map(element => ({
        length: element.textContent.length, lines: element.getBoundingClientRect().height / parseFloat(getComputedStyle(element).lineHeight),
        overflow: element.scrollWidth - element.clientWidth, whiteSpace: getComputedStyle(element).whiteSpace,
      })));
      expect(expressions.some(item => item.length > 200 && item.lines > 2)).toBe(true);
      expect(expressions.every(item => item.whiteSpace === 'pre-wrap' && item.overflow <= 1)).toBe(true);
      await page.screenshot({ path: `${output}/formula-wrap-${width}.png`, animations: 'disabled' });
      await panel.getByRole('button', { name: /编\s*辑/, exact: true }).first().click();
      const modal = page.getByRole('dialog', { name: '公式编辑器' });
      await expect(modal).toBeVisible();
      await expect(modal).not.toHaveClass(/zoom-enter|zoom-appear/);
      expect(await modal.locator('.formula-symbol-search input').evaluate(element => getComputedStyle(element).borderWidth)).toBe('0px');
      await page.screenshot({ path: `${output}/formula-editor-${width}.png`, animations: 'disabled' });
      await modal.getByRole('button', { name: /取\s*消/, exact: true }).click();
      checks.push({ width, expressions });

      await openStep(4);
      const nav = page.getByRole('navigation', { name: '步骤内章节导航' });
      for (const [key, label] of [['validation', '模型校验'], ['publish-info', '发布信息'], ['compatibility', '兼容性'], ['test', '测试运行'], ['publish', '发布操作']]) {
        await nav.getByRole('button', { name: label, exact: true }).click();
        await expect.poll(() => page.evaluate(key => {
          const head = document.querySelector(`[data-section-key="${key}"] > .ant-card-head`).getBoundingClientRect();
          const nav = document.querySelector('.step-section-nav').getBoundingClientRect();
          const footer = document.querySelector('.action-footer').getBoundingClientRect();
          return head.top >= nav.bottom && head.bottom <= footer.top;
        }, key)).toBe(true);
        if (key === 'validation' || key === 'publish') await page.screenshot({ path: `${output}/review-${key}-${width}.png`, animations: 'disabled' });
      }
      expect(await page.locator('[data-section-key="validation"]').getByText('求解运行设置', { exact: true }).count()).toBe(0);
      checks.push({ width, reviewTargets: 5, validationSeparateFromRunSettings: true });
    }

    let healthCalls = 0;
    await page.route('**/api/health', async route => {
      healthCalls += 1;
      const response = await route.fetch();
      await new Promise(resolve => setTimeout(resolve, 800));
      await route.fulfill({ response });
    });
    await page.goto(`${base}/runtime`);
    await expect(page.getByText('检查中', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('后端接口当前不可用')).toHaveCount(0);
    await expect(page.getByText('在线', { exact: true }).first()).toBeVisible();
    const firstCalls = healthCalls;
    await page.getByRole('complementary', { name: '主导航' }).getByRole('button', { name: 'appstore 业务场景' }).click();
    await page.getByRole('complementary', { name: '主导航' }).getByRole('button', { name: 'thunderbolt 求解环境' }).click();
    await expect(page.getByText('检查中', { exact: true })).toHaveCount(0);
    await expect(page.getByText('后端接口当前不可用')).toHaveCount(0);
    expect(healthCalls).toBe(firstCalls);
    await page.screenshot({ path: `${output}/runtime.png`, animations: 'disabled' });
    checks.push({ delayedHealthProbe: true, noInitialWarning: true, reusedFreshHealthResult: true });
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
    await fs.writeFile(`${output}/checks.json`, JSON.stringify({ base, sourceModel: source.id, checks, writes, errors }, null, 2) + '\n');
    console.log('PASS: actual backend data; two desktop widths; formula wrapping/editor, summary, five navigation targets, scenario filtering, delayed/cached health checks; zero business writes.');
  } finally {
    await browser.close();
    await fs.rm(path.dirname(converter), { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
