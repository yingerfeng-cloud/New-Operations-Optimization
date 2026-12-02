import { expect, test } from '@playwright/test';
import { mockApi } from './fixtures';

for (const mode of ['new', 'template']) {
test(`${mode} model creation workbench shows pending checks before a model definition exists`, async ({ page }) => {
  await mockApi(page);
  await page.goto(`/models/create?mode=${mode}`);

  await expect(page.locator('.model-progress-card')).toBeVisible();
  await expect(page.getByText('五步建模流程', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /校验发布/ })).toBeVisible();
  await page.getByRole('button', { name: '模型检查' }).click();
  await expect(page.getByRole('heading', { name: '模型摘要' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '发布条件' })).toBeVisible();
  const inspection = page.getByRole('dialog', { name: '模型检查' });
  await expect(inspection.getByText('待数学展开确认', { exact: true })).toBeVisible();
  await expect(inspection.getByText('待问题类型确认', { exact: true })).toBeVisible();
  await expect(inspection.locator('[data-check-section="problem_type"]')).toHaveText('问题类型待检查');
  await expect(inspection.locator('[data-check-section="solver_compatibility"]')).toHaveText('求解器兼容性待检查');
  await expect(inspection.getByText('非时序模型', { exact: true })).toBeVisible();
  await expect(inspection.getByText('LP', { exact: true })).toHaveCount(0);
  await expect(inspection.getByText('HiGHS', { exact: true })).toHaveCount(0);
  await expect(inspection.locator('.inspection-check-grid')).not.toContainText('basic_info');
  await expect(inspection).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: `test-results/frontend-mock/model-inspection-${mode}-model.png` });
  await page.getByRole('dialog', { name: '模型检查' }).getByRole('button', { name: '关闭' }).click();
  await expect(page.getByRole('navigation', { name: '步骤内章节导航' })).toHaveCount(0);
});
}

test('a complete template is diagnosed in the first step and solver availability is checked separately', async ({ page }) => {
  await mockApi(page);
  await page.route('**/api/templates/inspection_ready**', route => route.fulfill({ json: {
    code: 'inspection_ready', name: '模型检查验收模板', scenario: '经济负荷分配', build_mode: 'generic_linear',
    model_draft: {
      semantic: { sets: [], parameters: [], variables: [{ code: 'x', name: '产量', variableType: 'continuous' }] },
      formulas: [{ formula_id: 'cost', name: '成本', kind: 'objective', objective_direction: 'minimize', dsl_formula: 'x', display_formula: 'x', tokens: [], foreach: [], referenced_sets: [], referenced_parameters: [], referenced_variables: [], free_indices: [], compile_status: 'ready' }],
      advanced: { generic_spec: { formula_compiler: 'backend_authoritative_v2', variables: [{ name: 'x' }], objective: { terms: [{ var: 'x' }] }, constraints: [] } },
    },
  } }));
  await page.route('**/api/solvers/status', route => route.fulfill({ json: { highs: { available: false }, ipopt: { available: false } } }));
  await page.goto('/models/create?mode=template&template=inspection_ready');
  await page.getByRole('button', { name: '模型检查', exact: true }).click();
  const inspection = page.getByRole('dialog', { name: '模型检查' });
  await expect(inspection.getByText('LP', { exact: true })).toBeVisible();
  await expect(inspection.getByText('HiGHS', { exact: true })).toBeVisible();
  await expect(inspection.locator('[data-check-section="problem_type"]')).toHaveText('问题类型通过');
  await expect(inspection.locator('[data-check-section="solver_compatibility"]')).toHaveText('求解器兼容性通过');
  await expect(inspection.getByText('○ 求解器不可用', { exact: true })).toBeVisible();
  await expect(inspection.getByText('暂不满足发布条件', { exact: true })).toBeVisible();
  await expect(inspection.getByText('✓ 求解器可用', { exact: true })).toHaveCount(0);
  await expect(inspection).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: 'test-results/frontend-mock/model-inspection-complete-definition.png' });
});
