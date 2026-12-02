import { expect, test } from '@playwright/test';

test('@real fixed market model rejects an hourly import and settles the quarter-hour sample', async ({ page, request }) => {
  await page.goto('/tasks');
  await page.getByRole('button', { name: '创建任务' }).click();
  const model = page.getByLabel('选择模型');
  await model.click();
  const name = '中长期合约分解与现货暴露控制模型';
  await model.fill(name);
  await page.locator('.ant-select-item-option').getByText(`${name} · v1.0`, { exact: true }).click();
  const next = page.getByRole('button', { name: '下一步' });
  await next.click();
  await page.getByRole('button', { name: '展开高级 JSON 输入' }).click();
  const input = page.getByLabel('高级参数 JSON');
  const merge = page.getByRole('button', { name: '导入并合并' });
  await input.fill('{"delta_t":1}');
  await merge.click();
  await expect(page.getByText(/每点 15 分钟，delta_t 应为 0.25/)).toBeVisible();
  await expect(next).toBeDisabled();

  await input.fill(JSON.stringify({
    delivery_date: '2026-12-02', timezone: 'Asia/Shanghai', delta_t: 0.25, contract_total: 180, contract_price: 360,
    load_forecast: Array(96).fill(2.5), max_exposure_ratio: Array(96).fill(1),
    spot_price_forecast: [...Array(24).fill(100), ...Array(72).fill(500)], deviation_penalty: Array(96).fill(0),
  }));
  await merge.click();
  await next.click();
  const posted = page.waitForResponse(response => new URL(response.url()).pathname === '/api/tasks' && response.request().method() === 'POST');
  await page.getByRole('button', { name: '提交求解并打开详情' }).click();
  const response = await posted;
  expect(response.ok()).toBe(true);
  const task = await response.json();
  expect(task.interval_minutes).toBe(15);
  expect(task.runtime_parameters.delta_t).toBe(0.25);
  await expect.poll(async () => (await (await request.get(`/api/tasks/${task.id}`)).json()).status, { timeout: 45_000 }).toBe('SUCCESS');
  const result = await (await request.get(`/api/tasks/${task.id}/result`)).json();
  expect(result.chart.labels).toEqual(task.runtime_parameters.time_labels);
  expect(result.objective_value).toBe(70800);
  await page.goto(`/results?task=${task.id}`);
  await expect(page.getByText(/业务日期 2026-12-02（Asia\/Shanghai）/)).toContainText('96 点');
  await expect(page.getByText(/^70,?800$/).first()).toBeVisible();
});
