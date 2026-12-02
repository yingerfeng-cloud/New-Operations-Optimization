import { expect, test, type Page } from '@playwright/test';
import { mockApi } from './fixtures';
import { createBlankDraft } from '../../features/model-creation/stores/modelCreationStore';

async function recover(page: Page, step: number, mode: 'new' | 'version' = 'new') {
  const draft = createBlankDraft();
  draft.basic_info = { ...draft.basic_info, name: '布局验收模型', model_code: 'layout_review', scenario: '经济负荷分配', scenario_id: 'economic_dispatch' };
  draft.semantic.variables = [{ code: 'power', name: '出力', variableType: 'continuous' }];
  for (let index = 0; index < 14; index += 1) {
    draft.semantic.variables.push({ code: `contract_energy_${index}`, variableType: 'continuous' }, { code: `storage_discharge_${index}`, variableType: 'continuous' });
  }
  draft.semantic.parameters = [{ code: 'delta_t', source_type: 'static', default_value: 1 }, { code: 'load_forecast', source_type: 'static', default_value: 100 }];
  draft.formulas = [{
    formula_id: 'balance', name: '合同、现货与储能电量平衡', kind: 'constraint', solve_participation: 'preview_only',
    dsl_formula: `${Array.from({ length: 14 }, (_, index) => `contract_energy_${index} + storage_discharge_${index} * delta_t`).join(' + ')} == load_forecast`,
    display_formula: '', tokens: [], foreach: [], referenced_sets: [], referenced_parameters: [], referenced_variables: [], free_indices: [], compile_status: 'ready',
  }];
  if (mode === 'version') draft.formulas = [];
  const sessionId = mode === 'new' ? 'new:::' : 'version:m2::';
  await page.addInitScript(({ draft, step, mode, sessionId }) => {
    localStorage.setItem('optiforge.sidebar.collapsed', 'false');
    localStorage.setItem('optiforge.platform.audience', 'expert');
    localStorage.setItem('optiforge-model-workspaces:v1', JSON.stringify({ [sessionId]: {
      schema_version: 1, updatedAt: new Date().toISOString(), draft, step,
      workspace: { mode, sessionId, sourceModelId: mode === 'version' ? 'm2' : undefined, initialized: true, dirty: false },
    } }));
  }, { draft, step, mode, sessionId });
  await mockApi(page);
  await page.goto(mode === 'new' ? '/models/create?mode=new' : '/models/create?mode=version&source=m2');
}

for (const width of [1280, 1920]) {
  test(`long formulas wrap and the editor has clear metadata and a single search border at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await recover(page, 2);
    const panel = page.locator('.formula-management-panel');
    await panel.scrollIntoViewIfNeeded();
    const expression = panel.locator('.formula-management-expression').first();
    await expect(expression).toBeVisible();
    const layout = await expression.evaluate(element => ({
      height: element.getBoundingClientRect().height, lineHeight: parseFloat(getComputedStyle(element).lineHeight),
      overflow: element.scrollWidth - element.clientWidth, whiteSpace: getComputedStyle(element).whiteSpace,
    }));
    expect(layout.whiteSpace).toBe('pre-wrap');
    expect(layout.height).toBeGreaterThan(layout.lineHeight * 2);
    expect(layout.overflow).toBeLessThanOrEqual(1);
    await page.screenshot({ path: `test-results/frontend-mock/formula-wrap-${width}.png` });
    await panel.getByRole('button', { name: /编\s*辑/, exact: true }).first().click();
    const modal = page.getByRole('dialog', { name: '公式编辑器' });
    await expect(modal).toBeVisible();
    await expect(modal).not.toHaveClass(/zoom-enter|zoom-appear/);
    const search = modal.getByRole('searchbox', { name: '搜索集合、变量、参数、函数' });
    await expect(search).toBeVisible();
    const editorLayout = await modal.evaluate(element => {
      const inputs = [...element.querySelectorAll('.formula-builder-meta-grid input')].map(input => input.getBoundingClientRect().top);
      const config = element.querySelector('.formula-builder-config-row')!;
      const meta = element.querySelector('.formula-builder-meta-grid')!;
      const search = element.querySelector('.formula-symbol-search input')!;
      return {
        inputs, configBelowMeta: config.getBoundingClientRect().top >= meta.getBoundingClientRect().bottom,
        innerBorder: getComputedStyle(search).borderWidth, innerShadow: getComputedStyle(search).boxShadow,
        overflow: element.scrollWidth - element.clientWidth,
      };
    });
    expect(Math.max(...editorLayout.inputs) - Math.min(...editorLayout.inputs)).toBeLessThanOrEqual(1);
    expect(editorLayout.configBelowMeta).toBe(true);
    expect(editorLayout.innerBorder).toBe('0px');
    expect(editorLayout.innerShadow).toBe('none');
    expect(editorLayout.overflow).toBeLessThanOrEqual(1);
    await search.fill('没有匹配的对象');
    await expect(modal.getByText('没有匹配项').first()).toBeVisible();
    await search.clear();
    await page.screenshot({ path: `test-results/frontend-mock/formula-editor-${width}.png` });
  });

  test(`review navigation reaches every real section and the narrow summary stays readable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await recover(page, 4);
    const nav = page.getByRole('navigation', { name: '步骤内章节导航' });
    const sections = [ ['validation', '模型校验'], ['publish-info', '发布信息'], ['compatibility', '兼容性'], ['test', '测试运行'], ['publish', '发布操作'] ];
    for (const [key, label] of sections) {
      await nav.getByRole('button', { name: label, exact: true }).click();
      await expect(nav.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-current', 'page');
      await expect(page.locator(`[data-section-key="${key}"] > .ant-card-head`)).toBeInViewport();
      await expect.poll(() => page.evaluate(key => {
        const head = document.querySelector(`[data-section-key="${key}"] > .ant-card-head`)!.getBoundingClientRect();
        const nav = document.querySelector('.step-section-nav')!.getBoundingClientRect();
        const footer = document.querySelector('.action-footer')!.getBoundingClientRect();
        return head.top >= nav.bottom && head.bottom <= footer.top;
      }, key)).toBe(true);
    }
    await page.screenshot({ path: `test-results/frontend-mock/review-publish-${width}.png` });
    const validation = page.locator('[data-section-key="validation"]');
    await expect(validation.getByText('求解运行设置')).toHaveCount(0);
    await expect(page.locator('[data-section-key="test"]').getByText('求解运行设置', { exact: true })).toBeVisible();

    await page.goto('/scenarios');
    await recover(page, 0, 'version');
    const summary = page.locator('.model-summary-facts');
    await expect(summary).toBeVisible();
    const facts = await summary.locator('dd').evaluateAll(elements => elements.map(element => ({
      text: element.textContent, height: element.getBoundingClientRect().height, lineHeight: parseFloat(getComputedStyle(element).lineHeight),
    })));
    for (const fact of facts) expect(fact.height).toBeLessThanOrEqual(fact.lineHeight * 2);
    await page.screenshot({ path: `test-results/frontend-mock/model-summary-${width}.png` });
  });
}

test('scenario title navigates to its complete filtered asset list and reset clears the URL filter', async ({ page }) => {
  await mockApi(page);
  await page.goto('/scenarios');
  await page.getByTestId('scenario-card-cascade_hydro_day_ahead').getByRole('link', { name: '梯级水电日前调度' }).click();
  await expect(page).toHaveURL(/\/models\?scenario=cascade_hydro_day_ahead/);
  await expect(page.locator('.model-asset-table').getByText('梯级水电模型', { exact: true })).toBeVisible();
  await expect(page.locator('.model-asset-table').getByText('示例模型', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /重\s*置/ }).click();
  await expect(page).toHaveURL(/\/models$/);
  await expect(page.locator('.model-asset-table').getByText('示例模型', { exact: true })).toBeVisible();
});

test('runtime shows no false warning during delayed probes and preserves fresh results on return', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('optiforge.sidebar.collapsed', 'false');
    localStorage.setItem('optiforge.platform.audience', 'expert');
  });
  await mockApi(page);
  let calls = 0;
  await page.route('**/api/health', async route => {
    calls += 1;
    await new Promise(resolve => setTimeout(resolve, 800));
    await route.fulfill({ json: { ok: true, solver: 'HiGHS' } });
  });
  await page.goto('/runtime');
  await expect(page.getByText('检查中', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('后端接口当前不可用')).toHaveCount(0);
  await expect(page.getByText('在线', { exact: true }).first()).toBeVisible();
  const firstCalls = calls;
  await page.getByRole('complementary', { name: '主导航' }).getByRole('button', { name: 'appstore 业务场景' }).click();
  await page.getByRole('complementary', { name: '主导航' }).getByRole('button', { name: 'thunderbolt 求解环境' }).click();
  await expect(page.getByText('在线', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('检查中', { exact: true })).toHaveCount(0);
  await expect(page.getByText('后端接口当前不可用')).toHaveCount(0);
  expect(calls).toBe(firstCalls);
});
