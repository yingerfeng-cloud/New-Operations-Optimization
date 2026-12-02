import { expect, test, type Locator, type Page } from '@playwright/test';

async function fill(locator: Locator, value: string) {
  await locator.fill(value);
}

async function chooseOption(page: Page, select: Locator, name: string | RegExp) {
  await select.click();
  const dropdown = page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)');
  const option = dropdown.locator('.ant-select-item-option').filter({ hasText: name }).first();
  await expect(option).toBeVisible();
  await option.click();
}

async function fillFormulaEditor(page: Page, value: string) {
  const editor = page.getByRole('dialog', { name: '公式编辑器' }).getByLabel('公式表达式').locator('.cm-content');
  await editor.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.insertText(value);
}

async function compileAndApplyFormula(page: Page, value: string) {
  const dialog = page.getByRole('dialog', { name: '公式编辑器' });
  await expect(dialog).toBeVisible();
  const formulaName = await dialog.getByLabel('公式名称', { exact: true }).inputValue();
  await fillFormulaEditor(page, value);
  const compileResponsePromise = page.waitForResponse(response => response.url().endsWith('/api/formulas/expand'));
  await dialog.getByRole('button', { name: '后端编译与展开' }).click();
  const compileResponse = await compileResponsePromise;
  expect(compileResponse.ok(), await compileResponse.text()).toBeTruthy();
  const applyButton = dialog.getByRole('button', { name: '应用公式' });
  await expect(applyButton).toBeEnabled({ timeout: 30_000 });
  await applyButton.click();
  const savedCard = page.locator('.formula-business-card').filter({ hasText: formulaName });
  await Promise.all([
    expect(dialog).toBeHidden(),
    (async () => {
      await savedCard.getByRole('button', { name: /原始 DSL/ }).click();
      await expect(savedCard.locator('code')).toHaveText(value);
      await expect(savedCard).toContainText('已校验');
    })(),
  ]);
}

test('@real real backend smoke creates generic model draft and runs backend testModel', async ({ page, request }) => {
  await page.goto('/models/create?mode=new');
  await expect(page.locator('[data-field-code="name"] input')).toBeVisible();

  const scenarioSelect = page.locator('.ant-form-item').filter({ hasText: '业务场景' }).locator('.ant-select').first();
  await expect(scenarioSelect).toBeVisible();
  await chooseOption(page, scenarioSelect, '日前机组组合优化');
  await page.locator('[data-field-code="name"] input').fill('真实后端 UI Smoke');
  await page.getByText('高级编辑：模型编码', { exact: true }).click();
  await page.locator('[data-field-code="model_code"] input').fill(`real_backend_smoke_${Date.now()}`);

  await page.getByRole('button', { name: '下一步' }).click();
  await expect(page.getByRole('heading', { name: '模型语义' })).toBeVisible();
  await page.getByRole('button', { name: '新增集合' }).first().click();
  let dialog = page.getByRole('dialog', { name: '新增集合' });
  await fill(dialog.getByLabel('编码'), 'resource');
  await fill(dialog.getByLabel('名称'), '资源集合');
  await dialog.getByLabel('集合成员（JSON 数组）').fill('["R1"]');
  await dialog.getByRole('button', { name: /保.*存/ }).click();

  await page.getByRole('button', { name: '新增参数' }).click();
  dialog = page.getByRole('dialog', { name: '新增参数' });
  await fill(dialog.getByLabel('编码'), 'load');
  await fill(dialog.getByLabel('名称'), '负荷');
  await dialog.getByRole('button', { name: /保.*存/ }).click();

  await page.getByRole('button', { name: '新增变量' }).click();
  dialog = page.getByRole('dialog', { name: '新增变量' });
  await fill(dialog.getByLabel('编码'), 'p_grid');
  await fill(dialog.getByLabel('名称'), '电网功率');
  await dialog.getByRole('button', { name: /保.*存/ }).click();

  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('button', { name: '新增目标函数' }).click();
  await page.getByRole('radio', { name: '最小化' }).check();
  await compileAndApplyFormula(page, 'p_grid');

  await page.getByRole('button', { name: '新增约束公式' }).click();
  await compileAndApplyFormula(page, 'p_grid >= load');
  await page.getByRole('button', { name: '编译模型（后端权威）' }).click();
  await expect(page.getByRole('dialog', { name: '通用模型结构权威编译成功' })).toBeVisible();
  await page.getByRole('button', { name: '知道了' }).click();

  await page.getByRole('button', { name: '下一步' }).click();
  const runtimeValue = page.getByLabel(/load 当前值/);
  await runtimeValue.fill('10');
  await runtimeValue.press('Tab');
  await expect(page.getByText('缺失', { exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: '下一步' }).click();
  const testButton = page.getByTestId('model-test-run-button');
  await expect(testButton).toBeEnabled();
  const publishButton = page.getByRole('button', { name: '发布模型' });
  await expect(publishButton).toBeDisabled();

  // Autosave may already have created this asset; an explicit save can update
  // it or reuse the saved snapshot without another POST.
  await page.getByRole('button', { name: '保存草稿' }).click();
  await expect(page.getByText('草稿已保存', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/models\/[^/]+\/edit$/);
  const modelId = new URL(page.url()).pathname.split('/')[2];

  const testResponsePromise = page.waitForResponse(response => response.url().endsWith(`/api/models/${modelId}/test-jobs`) && response.request().method() === 'POST');
  await testButton.click();
  const testResponse = await testResponsePromise;
  expect(testResponse.ok(), await testResponse.text()).toBeTruthy();
  await expect(page.getByText('测试运行结果', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(publishButton).toBeEnabled();

  const modelResponse = await request.get(`/api/models/${modelId}`);
  expect(modelResponse.ok(), await modelResponse.text()).toBeTruthy();
  const testedModel = await modelResponse.json();
  expect(testedModel.status).toBe('trial');
  expect(testedModel.tested_model_id).toBe(modelId);
  expect(testedModel.content_hash).toBeTruthy();
  expect(testedModel.tested_content_hash).toBe(testedModel.content_hash);
  expect(testedModel.dry_run_result.structure_check.status).toBe('passed');
  expect(testedModel.dry_run_result.solver_check.status).toBe('passed');
  expect(testedModel.dry_run_result.solver_check.objective_value).toBeCloseTo(10);
});
