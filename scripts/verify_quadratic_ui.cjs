// Exercise the production React application. HTTP reads cross-check the assets created by clicks.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium, expect } = require(require.resolve("@playwright/test", {paths: [path.join(__dirname, "../frontend")]}));

const baseURL = process.env.OPTIFORGE_ACCEPTANCE_URL || "http://127.0.0.1:18371";
const output = process.env.OPTIFORGE_EVIDENCE_DIR || "artifacts/qp-ui";
const miqp = process.argv[2] === "miqp";
const variables = miqp ? [["power", "出力", 3], ["online", "开机", 1]] : [["power", "出力", 4], ["reserve", "备用", 4]];
const constraint = miqp ? "power <= 1 + online" : "power + reserve <= 4";
const objective = miqp ? "(power - 1.3)**2 + 0.05 * online" : "(power + reserve - 4)**2 + (reserve - 1)**2";

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({baseURL, viewport: {width: 1550, height: 990}});
  page.setDefaultTimeout(15000);
  page.on("response", async response => {
    if (response.status() >= 400 && response.url().includes("/api/")) {
      console.error(response.status(), new URL(response.url()).pathname, (await response.text()).slice(0, 1800));
    }
  });
  await fs.mkdir(output, {recursive: true});
  const screenshot = name => page.screenshot({path: path.join(output, name + ".png")});
  const button = name => page.getByRole("button", {name, exact: typeof name === "string"});
  async function clickAndRead(control, matches) {
    const pending = page.waitForResponse(r => r.request().method() === "POST" && matches(new URL(r.url()).pathname));
    await control.click();
    const response = await pending;
    assert.ok(response.ok(), (await response.text()).slice(0, 2000));
    return response.json();
  }
  async function read(route) {
    const response = await page.request.get(route);
    assert.ok(response.ok(), await response.text());
    return response.json();
  }
  async function completed(id) {
    await expect.poll(async () => {
      const task = await read("/api/tasks/" + id);
      if (["FAILED", "INFEASIBLE", "TIMEOUT"].includes(task.status)) throw Error(JSON.stringify([task.status, task.error]));
      return task.status;
    }, {timeout: 60000}).toBe("SUCCESS");
    return read("/api/tasks/" + id + "/result");
  }
  try {
    await page.goto("/models/create");
    await page.getByTestId("scenario-select").click();
    await page.locator(".ant-select-item-option:visible").first().click();
    await expect(page.getByTestId("scenario-select")).not.toContainText("未选择");
    await page.locator('[data-field-code="name"] input').fill("二次调度 " + (miqp ? "MIQP " : "QP ") + Date.now());
    await page.getByText("高级编辑：模型编码").click();
    await page.locator('[data-field-code="model_code"] input').fill("quad_" + Date.now());
    await button(/模型语义/).first().click();
    for (const [code, name, upper] of variables) {
      await button(/新增变量|添加变量/).first().click();
      const form = page.getByRole("dialog", {name: "新增变量"});
      await form.getByLabel("编码", {exact: true}).fill(code);
      await form.getByLabel("名称", {exact: true}).fill(name);
      if (code === "online") {
        await form.locator(".ant-select").click();
        await page.locator(".ant-select-item-option:visible").filter({hasText: "0-1 变量"}).click();
      }
      await form.getByLabel("上界").fill(String(upper));
      await form.getByRole("button", {name: /保\s*存/}).click();
      await expect(form).toBeHidden();
    }
    await button(/数学展开/).first().click();
    for (const [kind, name, formula] of [["约束公式", "出力上限", constraint], ["目标函数", "原二次成本", objective]]) {
      await button("新增" + kind).click();
      const modal = page.locator(".ant-modal:visible").last();
      await modal.getByLabel("公式名称").fill(name);
      if (kind === "目标函数") await modal.getByText("最小化", {exact: true}).click();
      await modal.locator(".cm-content").fill(formula);
      await modal.getByRole("button", {name: "后端编译与展开"}).click();
      await expect(modal.getByText("后端权威编译通过，可参与求解")).toBeVisible();
      await modal.getByRole("button", {name: "应用公式"}).click();
    }
    await button("编译模型（后端权威）").click();
    await expect(page.locator(".ant-modal-confirm-title").filter({hasText: "通用模型结构权威编译成功"})).toBeVisible();
    await button("知道了").click();
    await button("保存草稿").click();
    await expect(page).toHaveURL(/\/models\/[^/]+\/edit/);
    const modelId = new URL(page.url()).pathname.split("/")[2];
    await expect.poll(async () => (await read("/api/models/" + modelId)).generic_spec?.objective?.terms?.length).toBeGreaterThan(0);
    const draft = await read("/api/models/" + modelId);
    await screenshot("01-model");
    await button(/校验发布/).first().click();
    if (miqp) await button("使用 SCIP").click();
    const trial = await clickAndRead(page.getByTestId("model-test-run-button"), p => p.endsWith("/test-jobs"));
    const trialResult = await completed(trial.id);
    await expect(page.getByText("测试运行结果", {exact: true})).toBeVisible({timeout: 30000});
    await screenshot("02-trial");
    const published = await clickAndRead(button("发布模型"), p => p.endsWith("/publish"));
    assert.equal(published.status, "published");
    await expect(page).toHaveURL(new RegExp("/models/" + draft.id + "$"));
    await screenshot("03-published");
    await page.goto("/tasks?create=1&model=" + encodeURIComponent(draft.id));
    const drawer = page.getByRole("dialog", {name: "创建求解任务"});
    await drawer.getByRole("button", {name: "下一步"}).click();
    await drawer.getByRole("button", {name: "下一步"}).click();
    await expect(drawer.getByText("参数检查通过，可以提交求解")).toBeVisible();
    const task = await clickAndRead(drawer.getByRole("button", {name: "提交求解并打开详情"}), p => p === "/api/tasks");
    const formal = await completed(task.id);
    const detail = page.getByRole("dialog", {name: "任务 " + task.id});
    await expect(detail.locator(".task-detail-tabs > .ant-tabs-nav .ant-tabs-tab-active")).toContainText("优化结果");
    await expect(detail.getByText("目标函数值", {exact: true}).first()).toBeVisible();
    if (miqp) {
      const label = formal.solver_status === "feasible" ? "有可行解，未证明最优" : "已在求解器容差内证明最优";
      await expect(detail.getByText(label, {exact: true})).toBeVisible();
      if (formal.mip_gap > 0) {
        const displayedGap = formal.metrics.gap;
        assert.ok(Math.abs(parseFloat(displayedGap) / (100 * formal.mip_gap) - 1) < 0.001);
        await expect(detail.getByRole("cell", {name: displayedGap, exact: true})).toBeVisible();
      }
    }
    await screenshot("04-result");
    function observation(r) {
      assert.equal(r.problem_type, miqp ? "MIQP" : "QP");
      assert.equal(r.solver_name, miqp ? "SCIP" : "HiGHS");
      assert.equal(r.equivalent_reformulation, miqp);
      assert.ok(r.solver_status === "optimal" || miqp && r.solver_status === "feasible");
      if (miqp) {
        assert.deepEqual(Object.keys(r.variable_values).sort(), ["online", "power"]);
        assert.equal(r.variable_values.online.online, 1);
        assert.ok(Math.abs(r.variable_values.power.power - 1.3) < 1e-4);
        assert.ok(Math.abs(r.objective_value - 0.05) < 1e-7);
        assert.equal(r.constraint_violation_summary.max_integrality_violation, 0);
      } else {
        assert.ok(Math.abs(r.objective_value) < 1e-8);
        assert.ok(Math.abs(r.variable_values.power.power - 3) < 1e-5);
        assert.ok(Math.abs(r.variable_values.reserve.reserve - 1) < 1e-5);
      }
      assert.ok(r.solution_evidence.max_constraint_violation < 1e-6);
      return {id: r.job_id, type: r.problem_type, solver: r.solver_name, version: r.solver_version,
        interface: r.solver_interface, status: r.solver_status, termination: r.termination_condition,
        objective: r.objective_value, variables: r.variable_values, residual: r.solution_evidence.max_constraint_violation,
        seconds: r.solve_time, best_bound: r.best_bound, gap: r.mip_gap, displayed_gap: r.metrics.gap,
        reformulated: r.equivalent_reformulation,
        commit: r.execution_environment.platform_commit, dirty: r.execution_environment.working_tree_modified};
    }
    const evidence = {model: draft.id, published_hash: published.content_hash, constraint, objective,
      trial: observation(trialResult), formal: observation(formal)};
    await fs.writeFile(path.join(output, "ui.json"), JSON.stringify(evidence, null, 2) + "\n");
    console.log(JSON.stringify(evidence));
  } catch (error) {
    console.error(page.url(), (await page.locator("body").innerText()).slice(-6200));
    await screenshot("failure");
    throw error;
  } finally {
    await browser.close();
  }
}
main().catch(e => {console.error(e); process.exitCode = 1;});
